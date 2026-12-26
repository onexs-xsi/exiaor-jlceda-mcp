//! Bind preview and execution to a single live schematic tab and revision.
mod drawing;
pub(crate) mod module;

use std::time::{SystemTime, UNIX_EPOCH};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Info, Target},
    outputs::sha256,
    schematic::{invalid, page_error},
};

const PREPARE: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/page_evidence.js"),
    "\n",
    include_str!("editor/drawing.js"),
    "\n",
    include_str!("editor/components.js"),
    "\n",
    include_str!("editor/replace_part.js"),
    "\n",
    include_str!("editor/prepare.js")
);
pub(crate) const VALID_SECONDS: u64 = 600;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Exact name of the project in the user-opened desktop window.
    project: String,
    /// Project ID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Active schematic page ID from project.documents.
    page_id: String,
    /// Proposed change. Only one operation per preview.
    change: Change,
    /// Also save the native document, including other pending edits. Default false.
    #[serde(default)]
    save: bool,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    /// Create one text primitive. Coordinates in 10 mil, rotation defaults to zero.
    AddText { x: f64, y: f64, text: String },
    /// Replace only the content of an existing text primitive by exact ID.
    ReplaceText { id: String, text: String },
    /// Delete one text primitive by exact ID.
    RemoveText { id: String },
    /// Place one exact system device at an unoccupied origin. Supply both IDs from parts.search. Coordinates in 10 mil.
    AddPart {
        device_id: String,
        expected_part: String,
        /// Exact unit name from parts.inspect. Required when more than one is available.
        sub_part: Option<String>,
        x: f64,
        y: f64,
        /// Counterclockwise quarter-turn angle in degrees, 0/90/180/270.
        #[serde(default)]
        rotation: u16,
        #[serde(default)]
        mirror: bool,
    },
    /// Replace one ordinary part through the native source API. Requires save=true.
    /// Only a single-unit candidate with matching footprint name and unique, coincident pins.
    /// The editor may change instance properties. Recheck the netlist and PCB after replacement.
    ReplacePart {
        /// Exact existing component primitive ID.
        id: String,
        /// Current supplier code from the placed component.
        current_part: String,
        /// New system device ID from parts.search.
        device_id: String,
        /// Exact new supplier code of that device.
        expected_part: String,
    },
    /// Change only the given fields of one part. Moving pins can change connections.
    UpdatePart {
        id: String,
        /// Supply x and y together in 10 mil.
        x: Option<f64>,
        y: Option<f64>,
        /// Degrees, 0/90/180/270.
        rotation: Option<u16>,
        mirror: Option<bool>,
        designator: Option<String>,
        name: Option<String>,
        bom: Option<bool>,
        pcb: Option<bool>,
        /// String fields for the component's otherProperty, for example Value. Omit managed keys.
        #[serde(default)]
        properties: std::collections::BTreeMap<String, String>,
    },
    /// Remove one ordinary part by primitive ID. Recheck connections and BOM after this change.
    RemovePart { id: String },
    /// Edit a wire, net port or graphic. See edit.kind for the operation.
    Drawing { edit: drawing::Drawing },
    /// Save the active native document, including pending edits. Requires save=true.
    SaveDocument,
}

struct Snapshot {
    info: Info,
    page: Value,
    tab: String,
    before: Value,
    revision: String,
    source: String,
    guard: String,
}

pub(crate) fn epoch() -> Result<u64, Problem> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| Problem {
            code: "clock_error",
            message: "Cannot obtain a reliable local timestamp.",
        })
}

// A new serialization of the same page changes three DOCHEAD metadata fields.
// Keep the full payload of every other line, including unknown records.
fn revision(source: &str, id: &str) -> Result<String, Problem> {
    document_revision(source, id, "SCH_PAGE")
}

pub(crate) fn document_revision(source: &str, id: &str, doc_type: &str) -> Result<String, Problem> {
    let (line, body) = source.split_once('\n').ok_or(INVALID_REPLY)?;
    // Read a complete metadata object: a JSON string may itself contain ||.
    let line = line
        .trim_end_matches([' ', '\t', '\r'])
        .strip_suffix('|')
        .ok_or(INVALID_REPLY)?;
    let mut fields =
        serde_json::Deserializer::from_str(line).into_iter::<crate::json_input::Unique>();
    let meta = fields.next().and_then(Result::ok).ok_or(INVALID_REPLY)?.0;
    let inner = line[fields.byte_offset()..]
        .trim_start_matches([' ', '\t', '\r'])
        .strip_prefix("||")
        .ok_or(INVALID_REPLY)?;
    let mut header = serde_json::from_str::<crate::json_input::Unique>(inner)
        .map_err(|_| INVALID_REPLY)?
        .0;
    if meta["type"] != "DOCHEAD"
        || header["docType"] != doc_type
        || header["uuid"] != id
        || id.trim().is_empty()
        || body.trim().is_empty()
    {
        return Err(INVALID_REPLY);
    }
    let data = header.as_object_mut().ok_or(INVALID_REPLY)?;
    for key in ["client", "updateTime", "version"] {
        data.remove(key);
    }
    let normalized = format!("{meta}||{header}|\n{body}");
    Ok(sha256(normalized.as_bytes()))
}

impl Request {
    fn target(&self) -> Target {
        Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        }
    }
    fn validate(&self) -> Result<(), Problem> {
        if self.page_id.trim().is_empty() {
            return Err(invalid("An exact page ID is required."));
        }
        match &self.change {
            Change::ReplaceText { id, .. } | Change::RemoveText { id } if id.trim().is_empty() => {
                return Err(invalid("Provide a text primitive ID."));
            }
            Change::AddPart {
                device_id,
                expected_part,
                sub_part,
                rotation,
                ..
            } => {
                if device_id.trim().is_empty()
                    || !crate::parts::part(expected_part)
                    || sub_part.as_deref().is_some_and(|s| s.trim().is_empty())
                    || !matches!(rotation, 0 | 90 | 180 | 270)
                {
                    return Err(invalid(
                        "Specify device_id, an exact uppercase supplier code and a quarter-turn rotation.",
                    ));
                }
            }
            Change::ReplacePart {
                id,
                current_part,
                device_id,
                expected_part,
            } => {
                if !self.save
                    || id.trim().is_empty()
                    || device_id.trim().is_empty()
                    || current_part == expected_part
                    || !crate::parts::part(current_part)
                    || !crate::parts::part(expected_part)
                {
                    return Err(invalid(
                        "Use save=true, a primitive ID, a new device ID and two distinct uppercase supplier codes.",
                    ));
                }
            }
            Change::UpdatePart {
                id,
                x,
                y,
                rotation,
                mirror,
                designator,
                name,
                bom,
                pcb,
                properties,
            } => {
                if id.trim().is_empty()
                    || x.is_some() != y.is_some()
                    || rotation.is_some_and(|a| !matches!(a, 0 | 90 | 180 | 270))
                    || [designator, name]
                        .into_iter()
                        .flatten()
                        .any(|s| s.trim().is_empty() || s.contains('\0'))
                    || properties.iter().any(|(k, v)| {
                        k.trim().is_empty()
                            || k.contains('\0')
                            || v.contains('\0')
                            || matches!(
                                k.trim().to_ascii_lowercase().as_str(),
                                "__proto__"
                                    | "prototype"
                                    | "constructor"
                                    | "name"
                                    | "designator"
                                    | "device"
                                    | "symbol"
                                    | "footprint"
                                    | "3d model"
                                    | "3d model transform"
                                    | "unique id"
                                    | "supplier"
                                    | "supplier part"
                                    | "manufacturer"
                                    | "manufacturer part"
                                    | "add into bom"
                                    | "convert to pcb"
                                    | "net"
                            )
                    })
                    || (x.is_none()
                        && rotation.is_none()
                        && mirror.is_none()
                        && designator.is_none()
                        && name.is_none()
                        && bom.is_none()
                        && pcb.is_none()
                        && properties.is_empty())
                {
                    return Err(invalid(
                        "Supply an exact part ID and at least one property to change. Use an x/y pair, quarter turns and unmanaged string attributes.",
                    ));
                }
            }
            Change::RemovePart { id } if id.trim().is_empty() => {
                return Err(invalid("An exact part primitive ID is required."));
            }
            Change::Drawing { edit } => edit.validate()?,
            Change::SaveDocument if !self.save => {
                return Err(invalid("Use save=true to request saving the document."));
            }
            _ => {}
        }
        if let Change::AddText { text, .. } | Change::ReplaceText { text, .. } = &self.change
            && (text.trim().is_empty() || text.contains('\0'))
        {
            return Err(invalid(
                "Text must be nonblank and contain no NUL character.",
            ));
        }
        Ok(())
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(
            &self.target(),
            PREPARE,
            json!({"page_id":self.page_id,"change":self.change}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "text_missing" => Problem {
                    code: "text_missing",
                    message: "The active page has no text primitive with this ID.",
                },
                "device_changed"
                | "device_missing"
                | "system_library_unavailable"
                | "unknown_sub_part" => crate::parts::check(&data).unwrap_err(),
                "missing_symbol" => Problem {
                    code: "missing_symbol",
                    message: "Select a system device and unit with available symbol geometry, pins and resolvable system associations.",
                },
                "part_missing" => Problem {
                    code: "part_missing",
                    message: "No ordinary part with this ID on the active page.",
                },
                "property_conflict" => Problem {
                    code: "property_conflict",
                    message: "Cannot preserve every existing custom field in a string attribute update.",
                },
                "designator_used" => Problem {
                    code: "designator_used",
                    message: "Another part on the active page has this designator.",
                },
                "position_unavailable" => Problem {
                    code: "position_unavailable",
                    message: "Cannot confirm the placement origin is empty in both the live component list and page source. Check the active page before another placement.",
                },
                "replacement_conflict" => Problem {
                    code: "replacement_conflict",
                    message: "Cannot reconcile the active part and native source or resolve a unique system device. Check the designator, IDs and original code. No-connect pins and uncertain wire geometry are unsupported.",
                },
                "replacement_geometry" => Problem {
                    code: "replacement_geometry",
                    message: "Candidate footprint label or numbered pin positions differ. Review schematic.substitution.",
                },
                "wire_missing" => Problem {
                    code: "wire_missing",
                    message: "No unique native wire with this ID on the active page.",
                },
                "wire_conflict" => Problem {
                    code: "wire_conflict",
                    message: "Use an isolated wire. A port must land at one free endpoint with exactly the requested net.",
                },
                "pin_mismatch" => Problem {
                    code: "pin_mismatch",
                    message: "Declare exactly the connected part and pin IDs, one per endpoint. Do not touch no-connect pins.",
                },
                "drawing_unavailable" => Problem {
                    code: "drawing_unavailable",
                    message: "Cannot verify the primitive API or geometry. Check that the page has at most 2000 parts and the target wire has at most 256 segments.",
                },
                "drawing_conflict" => Problem {
                    code: "drawing_conflict",
                    message: "Select the exact net port or an unbound graphic on the active page.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "The active document source is not available.",
                },
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id {
            return Err(editor::CHANGED);
        }
        let revision = revision(data["source"].as_str().ok_or(INVALID_REPLY)?, &self.page_id)?;
        let tab = data["tab"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let Value::String(guard) = data["guard"].take() else {
            return Err(INVALID_REPLY);
        };
        Ok(Snapshot {
            source,
            guard,
            info,
            page: data["page"].take(),
            tab,
            before: data["before"].take(),
            revision,
        })
    }

    fn plan_id(&self, snapshot: &Snapshot, expires: u64) -> String {
        let payload = json!([
            crate::VERSION,
            self,
            snapshot.info.session,
            snapshot.info.mode,
            snapshot.info.editor_version,
            snapshot.tab,
            snapshot.page,
            snapshot.before,
            snapshot.revision,
            expires
        ]);
        format!("{expires}-{}", sha256(payload.to_string().as_bytes()))
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        let snapshot = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let id = self.plan_id(&snapshot, expires);
        Ok(
            json!({"editor":snapshot.info,"page":snapshot.page,"revision":snapshot.revision,
            "before":snapshot.before,"plan_id":id,"expires_unix":expires,"request":self,
            "units":{"xy":"10 mil","rotation":"deg"},"applied":false}),
        )
    }
}

const APPLY: &str = concat!(
    include_str!("editor/page_commit.js"),
    "\n",
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/page_evidence.js"),
    "\n",
    include_str!("editor/drawing.js"),
    "\n",
    include_str!("editor/components.js"),
    "\n",
    include_str!("editor/replace_part.js"),
    "\n",
    include_str!("editor/apply.js")
);
pub(crate) const STALE: Problem = Problem {
    code: "stale_plan",
    message: "The proposed change, window, document or revision no longer matches. Preview again.",
};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request from schematic.preview or the current schematic.module step, including save.
    request: Request,
    /// Single-use plan ID from this preview. Expires after ten minutes.
    plan_id: String,
}

pub(crate) fn check_expiry(plan_id: &str) -> Result<u64, Problem> {
    let expires = crate::state::parse_plan(plan_id)?;
    let now = epoch()?;
    if expires <= now || expires > now + VALID_SECONDS {
        return Err(Problem {
            code: "expired_plan",
            message: "The preview has expired or its time is invalid. Preview again.",
        });
    }
    Ok(expires)
}

fn result_state(
    status: &Value,
    save: bool,
    change: &Change,
    before: &str,
    after: Option<&str>,
) -> &'static str {
    let save_only = matches!(change, Change::SaveDocument);
    let revision_matches = match change {
        Change::SaveDocument => after == Some(before),
        Change::UpdatePart { .. }
        | Change::ReplaceText { .. }
        | Change::Drawing {
            edit: drawing::Drawing::RenameWire { .. },
        } => after.is_some(),
        _ => after.is_some_and(|value| value != before),
    };
    match status["state"].as_str() {
        Some("verified")
            if revision_matches
                && (save_only || status["id"].as_str().is_some_and(|v| !v.is_empty()))
                && status["verified"] == true
                && status["applied"] == true
                && status["saved"] == save
                && status["phase"] == if save { "after_save" } else { "readback" } =>
        {
            "verified"
        }
        Some("rejected")
            if status["verified"] == false
                && status["applied"] == false
                && status["saved"] == false =>
        {
            "rejected"
        }
        Some("save_failed")
            if save
                && status["phase"] == "save"
                && status["saved"] == false
                && status["verified"] == false =>
        {
            "save_failed"
        }
        _ => "unknown",
    }
}

impl Action for Apply {
    const ACCESS: crate::catalog::Access = crate::catalog::Access::Write;
    async fn run(self) -> Outcome {
        use crate::state::{Lease, UNKNOWN};
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        req.validate()?;
        let lease = Lease::acquire(&req.project_id, &self.plan_id)?;
        let snapshot = req.inspect().await?;
        if req.plan_id(&snapshot, expires) != self.plan_id {
            return Err(STALE);
        }
        check_expiry(&self.plan_id)?;
        let operation = match &req.change {
            Change::Drawing { edit } => json!(edit)["kind"].clone(),
            other => json!(other)["kind"].clone(),
        };
        let payload = json!({
            "change":req.change,"page_id":req.page_id,"tab":snapshot.tab,"guard":snapshot.guard,
            "save":req.save,"version":snapshot.info.editor_version,"expires":expires,
            "replacement":if matches!(&req.change,Change::ReplacePart{..}){Some(&snapshot.before)}else{None},
            "drawing_before":if matches!(&req.change,Change::Drawing{..}){Some(&snapshot.before)}else{None},
            "part_binding": {
                "device_id": snapshot.before["device_id"], "part":snapshot.before["part"],
                "unit": snapshot.before["unit"], "library_id":snapshot.before["library_id"],
                "symbol_id":snapshot.before["symbol_id"],"footprint_id":snapshot.before["footprint_id"],
                "pin_numbers":snapshot.before["pin_numbers"],
                "symbol":snapshot.before["symbol"],"footprint":snapshot.before["footprint"],
                "model":snapshot.before["model"],"manufacturer":snapshot.before["manufacturer"],
                "name":snapshot.before["name"]
            }
        });
        lease.begin(
            &snapshot.source,
            json!({
                "time_unix":epoch()?,"operation":operation,"save":req.save,
                "revision":snapshot.revision,"page_id":req.page_id,"project_id":req.project_id
            }),
        )?;
        let reply = editor::invoke_bound(&req.target(), APPLY, payload, Some(&snapshot.info)).await;
        let status = match reply {
            Ok((_, v)) if v["page"]["id"] == req.page_id => v,
            _ => json!({"state":"unknown"}),
        };
        let after = status["source"]
            .as_str()
            .and_then(|s| revision(s, &req.page_id).ok());
        let state = result_state(
            &status,
            req.save,
            &req.change,
            &snapshot.revision,
            after.as_deref(),
        );
        let mut result = json!({
            "plan_id":self.plan_id,"page_id":req.page_id,"state":state,
            "primitive_id":status["id"],"verified":state=="verified","saved":status["saved"],
            "before_revision":snapshot.revision,"after_revision":after,"phase":status["phase"],"operation":operation
        });
        if let Change::ReplacePart { id, .. } = &req.change {
            result["previous_primitive_id"] = json!(id);
            result["source_accepted"] = status["source_accepted"].clone();
        }
        lease.finish(&result)?;
        match state {
            "verified" => Ok(result),
            "rejected" if status["declined"] == true => Err(Problem {
                code: "replacement_rejected",
                message: "The editor declined the replacement. Review the original part and candidate before another preview.",
            }),
            "rejected" => Err(STALE),
            "save_failed" => Err(Problem {
                code: "save_failed",
                message: "The native save failed. Inspect the live page and operation.status. Do not repeat the edit.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(time: u64, id: &str, content: &str) -> String {
        format!(
            "{}||{}|\n{}",
            json!({"type":"DOCHEAD"}),
            json!({"docType":"SCH_PAGE","uuid":id,"client":time.to_string(),"version":time.to_string(),"updateTime":time,"editVersion":2}),
            content
        )
    }
    #[test]
    fn document_and_host_evidence_must_agree_before_marking_an_edit_verified() {
        let mut status = json!({"state":"verified","saved":true,"applied":true,"verified":true,"id":"new","phase":"after_save"});
        let state = |s: &Value, save_only: bool, after: Option<&str>| {
            let change = if save_only {
                Change::SaveDocument
            } else {
                Change::AddText {
                    x: 10.0,
                    y: 20.0,
                    text: "label".to_string(),
                }
            };
            result_state(s, true, &change, "original", after)
        };
        assert_eq!(state(&status, false, Some("original")), "unknown");
        assert_eq!(state(&status, false, Some("fresh")), "verified");
        assert_eq!(state(&status, false, None), "unknown");
        assert_eq!(state(&status, true, Some("fresh")), "unknown");
        status["id"] = Value::Null;
        assert_eq!(state(&status, true, Some("original")), "verified");
        assert_eq!(state(&status, false, Some("fresh")), "unknown");
        status["saved"] = Value::Null;
        assert_eq!(state(&status, true, Some("original")), "unknown");
        status["state"] = json!("save_failed");
        assert_eq!(state(&status, true, None), "unknown");
        status = json!({"state":"save_failed","phase":"save","saved":false,"verified":false});
        assert_eq!(state(&status, true, None), "save_failed");
    }
    #[test]
    fn source_comparison_preserves_unknown_records_and_ignores_only_volatile_header_fields() {
        let a = sample(1, "p", "中文||A");
        let b = sample(2, "p", "中文||A");
        let c = sample(1, "p", "中文||B");
        assert_eq!(revision(&a, "p").unwrap(), revision(&b, "p").unwrap());
        assert_ne!(revision(&a, "p").unwrap(), revision(&c, "p").unwrap());
        assert_eq!(revision(&a, "other"), Err(INVALID_REPLY));
        assert!(revision("malformed", "p").is_err());
    }
    #[test]
    fn native_headers_require_a_complete_record_and_an_unambiguous_identity() {
        let head = r#"{"type":"DOCHEAD","note":"left\"||right"}||{"docType":"SCH_PAGE","uuid":"p","title":"图页||A"}"#;
        let good = format!("{head}|\ncontent");
        let digest = revision(&good, "p").unwrap();
        assert_eq!(
            revision(&format!("{head}|\r\ncontent"), "p").unwrap(),
            digest
        );
        assert_ne!(
            revision(&format!("{head}|\ncontent\n"), "p").unwrap(),
            digest
        );
        for raw in [
            format!("{head}X\ncontent"),
            format!("{head}\ncontent"),
            format!("{head}||\ncontent"),
            format!("{head}|"),
            format!("{head}|\n"),
            format!("{head}|\r\n \r\n"),
            format!("\u{feff}{good}"),
            good.replace("SCH_PAGE", "PCB"),
            good.replace("DOCHEAD", "HEADER"),
            good.replace(r#""uuid":"p""#, r#""uuid":"other","uu\u0069d":"p""#),
            good.replace(r#""type":"DOCHEAD""#, r#""type":"WIRE","type":"DOCHEAD""#),
        ] {
            assert_eq!(revision(&raw, "p"), Err(INVALID_REPLY));
        }
    }

    #[test]
    fn plan_binds_the_exact_operation_and_entire_session_context() {
        let mut req: Request =
            serde_json::from_value(json!({"project":"Demo","project_id":"p","page_id":"a",
            "change":{"kind":"add_text","text":"x","x":12,"y":32}}))
            .unwrap();
        let mut snap = Snapshot {
            info: Info {
                session: "one".into(),
                project: "Demo".into(),
                project_id: "p".into(),
                mode: "ONLINE".into(),
                editor_version: "4".into(),
            },
            page: json!({"id":"a"}),
            tab: "tab".into(),
            before: Value::Null,
            revision: "src".into(),
            source: "raw".into(),
            guard: "stamp".into(),
        };
        let original = req.plan_id(&snap, 100);
        assert!(json!(req).get("window_id").is_none());
        req.window_id = Some("1".repeat(64));
        assert_eq!(req.target().window_id, req.window_id);
        assert_ne!(original, req.plan_id(&snap, 100));
        req.window_id = None;
        req.save = true;
        assert_ne!(original, req.plan_id(&snap, 100));
        req.save = false;
        assert_ne!(original, req.plan_id(&snap, 101));
        snap.info.session = "two".into();
        assert_ne!(original, req.plan_id(&snap, 100));
        assert!(json!(snap.info).get("session").is_none());
    }
    #[test]
    fn native_revisions_bind_both_document_type_and_id() {
        let body = sample(1, "pcb", "content").replace("SCH_PAGE", "PCB");
        assert!(document_revision(&body, "pcb", "PCB").is_ok());
        assert_eq!(document_revision(&body, "other", "PCB"), Err(INVALID_REPLY));
        assert_eq!(revision(&body, "pcb"), Err(INVALID_REPLY));
        assert!(
            check_expiry("1-0000000000000000000000000000000000000000000000000000000000000000")
                .is_err()
        );
    }

    #[test]
    fn component_placement_requires_an_exact_part_and_orthogonal_rotation() {
        let valid = |change: Value| {
            let input = json!({"project":"demo","project_id":"id","page_id":"p","change":change});
            serde_json::from_value::<Request>(input).is_ok_and(|q| q.validate().is_ok())
        };
        let mut change =
            json!({"kind":"add_part","device_id":"dev","expected_part":"C1","x":10,"y":-20});
        assert!(valid(change.clone()));
        change["rotation"] = json!(45);
        assert!(!valid(change.clone()));
        change["rotation"] = json!(90);
        change["expected_part"] = json!("bad");
        assert!(!valid(change));
        assert!(!valid(json!({"kind":"remove_part","id":""})));
    }

    #[test]
    fn part_updates_require_pairs_and_cannot_change_managed_fields() {
        let mut input = json!({"project":"demo","project_id":"id","page_id":"p","change":{"kind":"update_part","id":"r"}});
        let valid = |v: &Value| {
            serde_json::from_value::<Request>(v.clone()).is_ok_and(|q| q.validate().is_ok())
        };
        assert!(!valid(&input));
        input["change"]["x"] = json!(0);
        assert!(!valid(&input));
        input["change"]["y"] = json!(5);
        input["change"]["properties"] = json!({"Value":"1k"});
        assert!(valid(&input));
        for key in [
            "__proto__",
            "constructor",
            "Supplier Part",
            "Footprint",
            "symbol",
            "Manufacturer",
        ] {
            input["change"]["properties"] = json!({(key):"value"});
            assert!(!valid(&input));
        }
    }
    #[test]
    fn replacement_needs_a_distinct_part_and_explicit_save() {
        let mut input = json!({"project":"demo","project_id":"id","page_id":"p",
            "change":{"kind":"replace_part","id":"r","device_id":"d","current_part":"C1","expected_part":"C2"}});
        let valid = |v: &Value| {
            serde_json::from_value::<Request>(v.clone()).is_ok_and(|req| req.validate().is_ok())
        };
        assert!(!valid(&input));
        input["save"] = json!(true);
        assert!(valid(&input));
        for code in ["C1", "c2", "C", ""] {
            input["change"]["expected_part"] = json!(code);
            assert!(!valid(&input));
        }
    }
    #[test]
    fn save_and_delete_are_explicit() {
        let mut req: Request =
            serde_json::from_value(json!({"project":"Demo","project_id":"p","page_id":"a",
          "change":{"kind":"save_document"}}))
            .unwrap();
        assert!(req.validate().is_err());
        req.save = true;
        req.validate().unwrap();
        req.change = Change::RemoveText { id: " ".into() };
        assert!(req.validate().is_err());
    }
}
