//! Bind preview and execution to a single live schematic tab and revision.
mod batch_replace;
pub(crate) mod connections;
pub(crate) use batch_replace::{InspectBatch, valid_batch};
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
    include_str!("editor/desktop.js"),
    "\n",
    include_str!("editor/tab_inventory.js"),
    "\n",
    include_str!("editor/save_scope.js"),
    "\n",
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/page_evidence.js"),
    "\n",
    include_str!("editor/drawing.js"),
    "\n",
    include_str!("editor/connected.js"),
    "\n",
    include_str!("editor/artwork.js"),
    "\n",
    include_str!("editor/item_evidence.js"),
    "\n",
    include_str!("editor/components.js"),
    "\n",
    include_str!("editor/replace_part.js"),
    "\n",
    include_str!("editor/edit_replace_parts.js"),
    "\nif(query.change?.kind==='replace_parts') return readPage(()=>previewReplacements(query.change));\n",
    include_str!("editor/prepare.js")
);
pub(crate) const VALID_SECONDS: u64 = 600;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(transform = crate::schema::save_policy)]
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
    /// Optional revision from schematic.page, editor.save_scope or a prior preview.
    /// Refuse to plan or apply the edit if this document revision has changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_revision: Option<String>,
    /// Proposed change. Only one operation per preview.
    change: Change,
    /// Save all pending document edits. Required true for replace_part, replace_parts and save_document, otherwise defaults to false.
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
    /// Place an exact device at an unoccupied origin in 10 mil units. Defaults
    /// to the system device from parts.search. Project assets require library_id.
    AddPart {
        /// Exact device ID from parts.search or the selected project library's parts.asset.
        device_id: String,
        /// Omit for a system device. Otherwise use the exact current project
        /// library_id from parts.libraries. No aliases or external library references.
        #[serde(
            default,
            deserialize_with = "placement_library",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String", extend("pattern" = "^[a-zA-Z0-9_-]{1,128}$"))]
        library_id: Option<String>,
        /// Exact uppercase supplier code of the selected device.
        expected_part: String,
        /// Exact unit name from parts.inspect or parts.asset. Required when more than one is available.
        sub_part: Option<String>,
        x: f64,
        y: f64,
        /// Counterclockwise quarter-turn angle in degrees, 0/90/180/270.
        #[serde(default)]
        #[schemars(transform = crate::schema::quarter_turn)]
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
    /// Replace 2 to 6 explicitly selected ordinary parts on the active page with
    /// one single-unit system device. Requires save=true. Fields may be reset.
    /// Sequential, not atomic. Check individual steps on interruption. Never replay.
    ReplaceParts {
        /// Exact target system device ID from parts.search.
        device_id: String,
        /// Exact target supplier code, distinct from each current_part.
        expected_part: String,
        /// Dispatch order. IDs and designators must both be distinct.
        #[schemars(length(min = 2, max = 6))]
        targets: Vec<batch_replace::Target>,
    },
    /// Change only the given fields of one part. Moving pins can change connections.
    UpdatePart {
        id: String,
        /// Supply x and y together in 10 mil.
        x: Option<f64>,
        y: Option<f64>,
        /// Degrees, 0/90/180/270.
        #[schemars(transform = crate::schema::quarter_turn)]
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
    /// One wire, part and routes, port, label group or graphic edit. See edit.kind.
    /// Grouped edits are sequential. Check operation.status and the active page
    /// after any interruption before preparing another plan.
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
    save_evidence: Value,
}

// A supplied null must not silently switch a project placement to the system library.
fn placement_library<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

fn placement_id(value: &str) -> bool {
    (1..=128).contains(&value.len())
        && value
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || matches!(v, b'_' | b'-'))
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
        if self.expected_revision.as_deref().is_some_and(|s| {
            s.len() != 64
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }) {
            return Err(invalid(
                "expected_revision must be a lowercase 64-digit hexadecimal page revision.",
            ));
        }
        match &self.change {
            Change::ReplaceText { id, .. } if id.trim().is_empty() => {
                return Err(invalid("Provide a text primitive ID."));
            }
            Change::AddPart {
                device_id,
                library_id,
                expected_part,
                sub_part,
                rotation,
                ..
            } => {
                if library_id
                    .as_deref()
                    .is_some_and(|lib| !placement_id(lib) || !placement_id(device_id))
                {
                    return Err(invalid(
                        "Use exact library_id and device_id values from the current project library.",
                    ));
                }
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
            Change::ReplaceParts {
                targets,
                device_id,
                expected_part,
            } => batch_replace::validate(targets, device_id, expected_part, self.save)?,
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
            Change::RemovePart { id } | Change::RemoveText { id }
                if !crate::state::removal::valid_id(id) =>
            {
                return Err(invalid(
                    "Removal requires an exact primitive ID of up to 512 bytes with no control characters.",
                ));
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

    fn part_issue(&self, data: &Value) -> Problem {
        // Placement accepts a unit selector. Native replacement takes a device
        // name and library only, so a multi-unit candidate cannot be selected.
        if matches!(
            &self.change,
            Change::ReplacePart { .. } | Change::ReplaceParts { .. }
        ) && data["issue"] == "unknown_sub_part"
        {
            return invalid(
                "Native replacement requires a single-unit system device. Check parts.inspect and choose a different candidate.",
            );
        }
        crate::parts::check(data).err().unwrap_or(INVALID_REPLY)
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(
            &self.target(),
            PREPARE,
            json!({"page_id":self.page_id,"change":self.change,"save":self.save}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "save_scope_changed" => editor::SCOPE_CHANGED,
                "project_library_unavailable" => Problem {
                    code: "project_library_unavailable",
                    message: "Choose the exact current project library_id from parts.libraries. Both project and system libraries must resolve distinctly. Omit library_id only for a system device.",
                },
                "project_device_unverified" => Problem {
                    code: "project_device_unverified",
                    message: "Check parts.asset for an exact project device, supplier code, ordinary symbol, selected unit, footprint and terminals. All three assets must report this same project library. A geometry-only lookup cannot authorize placement.",
                },
                "text_missing" => Problem {
                    code: "text_missing",
                    message: "The active page has no text primitive with this ID.",
                },
                "device_changed"
                | "device_missing"
                | "system_library_unavailable"
                | "unknown_sub_part" => self.part_issue(&data),
                "missing_symbol" => Problem {
                    code: "missing_symbol",
                    message: "Select a system device and unit with available symbol geometry, pins and resolvable system associations.",
                },
                "part_missing" => Problem {
                    code: "part_missing",
                    message: "No ordinary part with this ID on the active page.",
                },
                "no_change" => Problem {
                    code: "no_change",
                    message: "The selected object already has the requested values. No edit or save is planned.",
                },
                "item_source_conflict" => Problem {
                    code: "item_source_conflict",
                    message: "The selected item is locked, ambiguous or inconsistent with the active page source. Read the page again before editing.",
                },
                "part_pose_contact" => Problem {
                    code: "part_pose_contact",
                    message: "Cannot confirm that the moving pins are free at their old and proposed positions. Inspect placed pins and wires. Use move_connected_part with the attached wire IDs and paths for a connected move.",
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
                "replacement_batch" => Problem {
                    code: "replacement_batch",
                    message: "Check each primitive ID, designator and current supplier code. Use distinct references on one stable active page and one single-unit candidate. No replacement dispatched.",
                },
                "replacement_conflict" => Problem {
                    code: "replacement_conflict",
                    message: "Cannot reconcile the active part and native source or resolve a unique system device. Check the designator, IDs and original code. No-connect pins and uncertain wire geometry are unsupported.",
                },
                "replacement_geometry" => Problem {
                    code: "replacement_geometry",
                    message: "Candidate footprint label or numbered pin positions differ. Review schematic.substitution.",
                },
                "replacement_original_units" => Problem {
                    code: "replacement_original_units",
                    message: "On a multi-page schematic, the placed original device and its exact symbol must both identify a single unit in the current project or system library. Review its unit and library references before replacing it.",
                },
                "replacement_sibling_scope" => Problem {
                    code: "replacement_sibling_scope",
                    message: "Cannot exclude another placement of this reference on sibling pages. Check schematic.interfaces for shared designators and Unique IDs, ambiguous page names or unavailable sources. The automatic check supports up to 24 sibling pages.",
                },
                "wire_missing" => Problem {
                    code: "wire_missing",
                    message: "No unique native wire with this ID on the active page.",
                },
                "wire_conflict" => Problem {
                    code: "wire_conflict",
                    message: "Use an isolated wire. A port must land at one free endpoint with exactly the requested net.",
                },
                "pin_route_conflict" => Problem {
                    code: "pin_route_conflict",
                    message: "Select two unique, free pins on the whole or half grid (10 mil units) on distinct parts of one single-page schematic. Check for markers, duplicate pin numbers, existing net names and route obstacles. Use first_axis or integer absolute bends for a diagonal pair.",
                },
                "pin_mismatch" => Problem {
                    code: "pin_mismatch",
                    message: "Declare exactly the connected part and pin IDs, one per endpoint. Do not touch no-connect pins.",
                },
                "pin_flag_conflict" => Problem {
                    code: "pin_flag_conflict",
                    message: "Use one ordinary, isolated pin with exact ID and number, a reported opposite no-connect state and consistent native marker evidence. Inspect pins and schematic.audit first.",
                },
                "reference_conflict" => Problem {
                    code: "reference_conflict",
                    message: "Use a single-page schematic, ordinary parts, exact current references and unused destinations. Resolve duplicate designators before numbering.",
                },
                "artwork_conflict" => Problem {
                    code: "artwork_conflict",
                    message: "Check the standalone shape APIs for creation, unlocked page graphic IDs for edits or an existing parent and key per label. Check dimensions, visibility, page bindings and changed values.",
                },
                "connection_unavailable" => Problem {
                    code: "connection_unavailable",
                    message: "Cannot reconcile page source, live parts, wire segments and pin data. Inspect the active page, named wires and geometry.",
                },
                "connection_conflict" => Problem {
                    code: "connection_conflict",
                    message: "Declare every connected wire. Use isolated orthogonal paths with the original pin contacts and no new intersections. A mirror change requires matching system symbol geometry. Review schematic.audit.",
                },
                "net_scope" => Problem {
                    code: "net_scope",
                    message: "List every explicit wire and matching port or flag in one single-page schematic. Recheck free endpoints, native marker setters, ambiguous labels and the unused destination before editing.",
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
        if let Change::AddPart {
            library_id: Some(library),
            device_id,
            expected_part,
            sub_part,
            ..
        } = &self.change
        {
            let before = &data["before"];
            if before["library_id"].as_str() != Some(library.as_str())
                || before["device_id"].as_str() != Some(device_id.as_str())
                || before["part"].as_str() != Some(expected_part.as_str())
                || sub_part.as_deref().is_some_and(|s| before["unit"] != s)
                || !["symbol_id", "footprint_id"]
                    .iter()
                    .all(|k| before[*k].as_str().is_some_and(placement_id))
                || !before["project_evidence_sha256"].as_str().is_some_and(|s| {
                    s.len() == 64 && s.bytes().all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
                })
                || !before["pin_numbers"].as_array().is_some_and(|pins| {
                    (1..=512).contains(&pins.len())
                        && pins
                            .iter()
                            .all(|n| n.as_str().is_some_and(|s| !s.trim().is_empty()))
                })
            {
                return Err(INVALID_REPLY);
            }
        }
        if let Change::ReplaceParts {
            targets,
            device_id,
            expected_part,
        } = &self.change
            && !batch_replace::bound(targets, device_id, expected_part, &data["before"])
        {
            return Err(INVALID_REPLY);
        }
        if let Change::Drawing { edit } = &self.change
            && !edit.check_anchors(&data["before"])
        {
            return Err(INVALID_REPLY);
        }
        let revision = revision(data["source"].as_str().ok_or(INVALID_REPLY)?, &self.page_id)?;
        if self
            .expected_revision
            .as_deref()
            .is_some_and(|requested| requested != revision)
        {
            return Err(Problem {
                code: "revision_changed",
                message: "The page differs from expected_revision. Inspect the page again before making a new plan.",
            });
        }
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
        let save_evidence = if self.save {
            let scope = editor::edit_scope(&info, &self.page_id, &mut data, &revision)?;
            if scope["binding"]["guard"] != guard || scope["binding"]["tab_id"] != tab {
                return Err(editor::SCOPE_CHANGED);
            }
            scope
        } else {
            Value::Null
        };
        Ok(Snapshot {
            save_evidence,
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
            snapshot.save_evidence["summary"]["scope_id"],
            expires
        ]);
        crate::desktop::plan(expires, sha256(payload.to_string().as_bytes()))
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        let snapshot = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let id = self.plan_id(&snapshot, expires);
        Ok(
            json!({"editor":snapshot.info,"page":snapshot.page,"revision":snapshot.revision,
            "before":snapshot.before,"plan_id":id,"expires_unix":expires,"request":self,"save_evidence":snapshot.save_evidence["summary"],
            "units":{"xy":"10 mil","rotation":"deg"},"applied":false}),
        )
    }
}

const APPLY: &str = concat!(
    include_str!("editor/page_commit.js"),
    "\n",
    include_str!("editor/desktop.js"),
    "\n",
    include_str!("editor/tab_inventory.js"),
    "\n",
    include_str!("editor/save_scope.js"),
    "\n",
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/page_evidence.js"),
    "\n",
    include_str!("editor/drawing.js"),
    "\n",
    include_str!("editor/connected.js"),
    "\n",
    include_str!("editor/artwork.js"),
    "\n",
    include_str!("editor/item_evidence.js"),
    "\n",
    include_str!("editor/components.js"),
    "\n",
    include_str!("editor/replace_part.js"),
    "\n",
    include_str!("editor/edit_replace_parts.js"),
    "\nif(query.change?.kind==='replace_parts') return readPage(()=>applyReplacements(query.change),true);\n",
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

// A creation batch has no preassigned primitive IDs. Only publish the prefix
// confirmed by both host observations, including when dispatch was interrupted.
fn confirmed_graphics(status: &Value, count: usize) -> Option<&[Value]> {
    let ids = status["primitive_ids"].as_array()?;
    if ids.len() > count
        || status["planned_steps"].as_u64() != Some(count as u64)
        || status["confirmed_steps"].as_u64() != Some(ids.len() as u64)
        || ids.first().is_some_and(|first| *first != status["id"])
        || ids.iter().enumerate().any(|(i, id)| {
            !id.as_str().is_some_and(|s| !s.trim().is_empty()) || ids[..i].contains(id)
        })
    {
        return None;
    }
    Some(ids)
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
        _ => after.is_some_and(|value| value != before),
    };
    if matches!(
        change,
        Change::AddPart {
            library_id: Some(_),
            ..
        }
    ) && status["state"] == "verified"
        && !matches!(
            status["project_footprint_source"].as_str(),
            Some("present" | "empty" | "absent")
        )
    {
        return "unknown";
    }
    if let Change::Drawing { edit } = change
        && let Some((id, count)) = edit.group()
        && status["state"] == "verified"
        && (status["id"].as_str() != Some(id)
            || status["planned_steps"].as_u64() != Some(count as u64)
            || status["confirmed_steps"].as_u64() != Some(count as u64))
    {
        return "unknown";
    }
    if let Change::Drawing {
        edit: drawing::Drawing::AddGraphics { items },
    } = change
        && status["state"] == "verified"
        && confirmed_graphics(status, items.len()).is_none_or(|ids| ids.len() != items.len())
    {
        return "unknown";
    }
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
            "save":req.save,"save_binding":snapshot.save_evidence["binding"],"version":snapshot.info.editor_version,"expires":expires,
            "replacement":if matches!(&req.change,Change::ReplacePart{..} | Change::ReplaceParts{..}){Some(&snapshot.before)}else{None},
            "drawing_before":if matches!(&req.change,Change::Drawing{..}){Some(&snapshot.before)}else{None},
            "part_binding": {
                "device_id": snapshot.before["device_id"], "part":snapshot.before["part"],
                "unit": snapshot.before["unit"], "library_id":snapshot.before["library_id"],
                "symbol_id":snapshot.before["symbol_id"],"footprint_id":snapshot.before["footprint_id"],
                "project_evidence_sha256":snapshot.before["project_evidence_sha256"],
                "pin_numbers":snapshot.before["pin_numbers"],
                "symbol":snapshot.before["symbol"],"footprint":snapshot.before["footprint"],
                "model":snapshot.before["model"],"manufacturer":snapshot.before["manufacturer"],
                "name":snapshot.before["name"]
            }
        });
        let mut intent = json!({
            "time_unix":epoch()?,"window_id":snapshot.info.window_id(),"tab_id":snapshot.tab,
            "scope_id":snapshot.save_evidence["summary"]["scope_id"],"operation":operation,"save":req.save,
            "revision":snapshot.revision,"page_id":req.page_id,"project_id":req.project_id
        });
        if let Some(items) =
            crate::state::observations::manifest(&payload["change"], &snapshot.source)
        {
            intent["item_manifest"] = items;
        }
        if let Some(summary) =
            crate::state::replacement::manifest(&payload["change"], &snapshot.before)
        {
            intent["replacement_manifest"] = summary;
        }
        if let Some(summary) = crate::state::removal::manifest(&payload["change"]) {
            intent["removal_manifest"] = summary;
        }
        check_expiry(&self.plan_id)?;
        lease.begin(&snapshot.source, intent)?;
        let reply = editor::invoke_bound(&req.target(), APPLY, payload, Some(&snapshot.info)).await;
        let status = match reply {
            Ok((_, v)) if v["page"]["id"] == req.page_id => v,
            _ => json!({"state":"unknown"}),
        };
        let after = status["source"]
            .as_str()
            .and_then(|s| revision(s, &req.page_id).ok());
        if let Change::ReplaceParts { targets, .. } = &req.change {
            let result = batch_replace::receipt(
                targets,
                &self.plan_id,
                &req.page_id,
                &snapshot.revision,
                after.as_deref(),
                &status,
            );
            lease.finish(&result)?;
            return Ok(result);
        }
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
        if let Change::Drawing { edit } = &req.change
            && let Some((id, count)) = edit.group()
        {
            result["primitive_id"] = json!(id);
            result["planned_steps"] = json!(count);
            if let Some(done) = status["confirmed_steps"]
                .as_u64()
                .filter(|n| *n <= count as u64)
            {
                result["confirmed_steps"] = json!(done);
            }
        }
        if let Change::Drawing {
            edit: drawing::Drawing::AddGraphics { items },
        } = &req.change
        {
            result["planned_steps"] = json!(items.len());
            result["primitive_id"] = Value::Null;
            if let Some(ids) = confirmed_graphics(&status, items.len()) {
                result["primitive_id"] = ids.first().cloned().unwrap_or(Value::Null);
                result["confirmed_steps"] = json!(ids.len());
                result["primitive_ids"] = json!(ids);
            }
        }
        if let Change::ReplacePart { id, .. } = &req.change {
            result["previous_primitive_id"] = json!(id);
            result["source_accepted"] = status["source_accepted"].clone();
        }
        if state == "verified"
            && matches!(
                &req.change,
                Change::AddPart {
                    library_id: Some(_),
                    ..
                }
            )
        {
            result["project_footprint_source"] = status["project_footprint_source"].clone();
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
    fn creation_receipts_only_confirm_unique_observed_ids_in_order() {
        let change: Change = serde_json::from_value(json!({"kind":"drawing","edit":{
            "kind":"add_graphics","items":[
                {"shape":"circle","x":1,"y":1,"radius":4},
                {"shape":"text","x":1,"y":1,"text":"A","rotation":0}
            ]
        }}))
        .unwrap();
        let mut status = json!({"state":"verified","saved":false,"applied":true,"verified":true,
            "phase":"readback","id":"a","confirmed_steps":2,"planned_steps":2,"primitive_ids":["a","b"]});
        let state = |s: &Value| result_state(s, false, &change, "before", Some("after"));
        assert_eq!(state(&status), "verified");
        for ids in [
            json!(["a", "a"]),
            json!(["b", "a"]),
            json!(["a", ""]),
            json!(["a"]),
        ] {
            status["primitive_ids"] = ids;
            assert_eq!(state(&status), "unknown");
        }
        status["confirmed_steps"] = json!(1);
        assert_eq!(state(&status), "unknown");
        assert_eq!(confirmed_graphics(&status, 2).unwrap(), &[json!("a")]);
    }

    #[test]
    fn grouped_edits_need_the_reviewed_id_and_the_complete_step_count() {
        let change: Change = serde_json::from_value(json!({"kind":"drawing","edit":{
            "kind":"rename_net","net":"A","new_net":"B","wire_ids":["a","b"]
        }}))
        .unwrap();
        let mut status = json!({"state":"verified","saved":false,"applied":true,"verified":true,
            "phase":"readback","id":"a","confirmed_steps":2,"planned_steps":2});
        let state = |s: &Value| result_state(s, false, &change, "before", Some("after"));
        assert_eq!(state(&status), "verified");
        for field in ["planned_steps", "confirmed_steps", "id"] {
            let mut bad = status.clone();
            bad[field] = json!(1);
            assert_eq!(state(&bad), "unknown");
        }
        status["id"] = json!("b");
        assert_eq!(state(&status), "unknown");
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
            save_evidence: Value::Null,
        };
        let original = req.plan_id(&snap, 100);
        assert!(json!(req).get("expected_revision").is_none());
        req.expected_revision = Some("a".repeat(64));
        req.validate().unwrap();
        assert_ne!(req.plan_id(&snap, 100), original);
        req.expected_revision = Some("A".repeat(64));
        assert!(req.validate().is_err());
        req.expected_revision = None;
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
    fn project_placement_requires_explicit_identity_and_footprint_evidence() {
        let input = json!({"project":"demo","project_id":"id","page_id":"p","change":{
            "kind":"add_part","device_id":"dev","expected_part":"C1","x":10,"y":-20
        }});
        let system = serde_json::from_value::<Request>(input.clone()).unwrap();
        assert!(json!(system)["change"].get("library_id").is_none());
        for invalid in [
            Value::Null,
            json!(""),
            json!(" proj"),
            json!("user/other"),
            json!(5),
        ] {
            let mut bad = input.clone();
            bad["change"]["library_id"] = invalid;
            assert!(!serde_json::from_value::<Request>(bad).is_ok_and(|q| q.validate().is_ok()));
        }
        let mut project = input;
        project["change"]["library_id"] = json!("project");
        let request = serde_json::from_value::<Request>(project).unwrap();
        assert!(request.validate().is_ok());
        assert_eq!(json!(request)["change"]["library_id"], "project");
        let mut status = json!({"state":"verified","id":"r","saved":false,"phase":"readback","verified":true,"applied":true});
        let state =
            |change: &Change, s: &Value| result_state(s, false, change, "before", Some("after"));
        assert_eq!(state(&system.change, &status), "verified");
        assert_eq!(state(&request.change, &status), "unknown");
        for value in ["present", "empty", "absent"] {
            status["project_footprint_source"] = json!(value);
            assert_eq!(state(&request.change, &status), "verified");
        }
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
    fn only_placement_can_resolve_a_multi_unit_candidate_with_sub_part() {
        let issue = json!({"issue":"unknown_sub_part"});
        let mut input = json!({"project":"demo","project_id":"id","page_id":"p","save":true,
            "change":{"kind":"replace_part","id":"r","device_id":"d","current_part":"C1","expected_part":"C2"}});
        let replace: Request = serde_json::from_value(input.clone()).unwrap();
        let problem = replace.part_issue(&issue);
        assert_eq!(problem.code, "invalid_args");
        assert!(problem.message.contains("single-unit"));
        assert!(!problem.message.contains("sub_part"));
        input["change"]["sub_part"] = json!("A");
        assert!(serde_json::from_value::<Request>(input.clone()).is_err());

        input["change"] =
            json!({"kind":"add_part","device_id":"d","expected_part":"C2","x":0,"y":0});
        let place: Request = serde_json::from_value(input).unwrap();
        assert!(place.part_issue(&issue).message.contains("sub_part"));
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
