//! Guard a single native PCB edit with a source backup, a project lease and readback.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::change::{Change, Removable};
use crate::{
    catalog::{Access, Action, Outcome, Problem},
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    editor::{self, INVALID_REPLY, Info, Target},
    outputs::sha256,
    schematic::invalid,
    state::{Lease, UNKNOWN},
};

macro_rules! pcb_script {
    ($operation:literal) => {
        concat!(
            include_str!("../editor/desktop.js"),
            "\n",
            include_str!("../editor/tab_inventory.js"),
            "\n",
            include_str!("../editor/save_scope.js"),
            "\n",
            include_str!("../editor/pcb_guard.js"),
            "\n",
            include_str!("../editor/source_guard.js"),
            "\n",
            include_str!("../editor/pcb_source.js"),
            "\n",
            include_str!("../editor/pcb_rebuild.js"),
            "\n",
            include_str!("../editor/pcb_change.js"),
            "\n",
            include_str!("../editor/pcb_route_guard.js"),
            "\n",
            include_str!("../editor/pcb_placement.js"),
            "\n",
            include_str!("../editor/pcb_route_constraints.js"),
            "\n",
            include_str!($operation)
        )
    };
}

const PREPARE: &str = pcb_script!("../editor/pcb_prepare.js");
const APPLY: &str = pcb_script!("../editor/pcb_apply.js");

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Exact name of the selected visible desktop project.
    project: String,
    /// Optional window_id from editor.windows for this project name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact project UUID from project.documents.
    project_id: String,
    /// UUID of the currently active PCB editing document from project.documents.
    pcb_id: String,
    /// Optional exact source revision from a preceding PCB workflow or preview. Rechecked before preparing the plan and dispatching it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_revision: Option<String>,
    /// One PCB primitive change. Native distances are in mil.
    change: Change,
    /// Save the entire current PCB after verifying this edit, including any pending changes already present at preview. Defaults to false.
    #[serde(default)]
    save: bool,
}

struct Snapshot {
    info: Info,
    pcb: Value,
    tab: String,
    before: Value,
    source: String,
    revision: String,
    guard: String,
    save_evidence: Value,
    route_evidence: Value,
}

fn host_issue(issue: &str) -> Problem {
    match issue {
        "no_active_pcb" => Problem {
            code: "no_active_pcb",
            message: "The selected project needs an active PCB editing tab.",
        },
        "pcb_changed" => Problem {
            code: "pcb_changed",
            message: "The active PCB or tab changed. Check project.documents.",
        },
        "pcb_net_missing" => Problem {
            code: "pcb_net_missing",
            message: "The selected PCB has no matching named net.",
        },
        "pcb_net_exists" => Problem {
            code: "pcb_net_exists",
            message: "The named net already exists. To place a via on that net, omit create_named_net and preview again.",
        },
        "pcb_net_unverified" => Problem {
            code: "pcb_net_unverified",
            message: "The native net list and PCB source could not establish an unused exact name for this new net. Recheck pcb.inspect on the same PCB.",
        },
        "pcb_fill_unverified" => Problem {
            code: "pcb_fill_unverified",
            message: "The pour's native fill and serialized POURED ownership or bounded shape metadata could not be corroborated before rebuild.",
        },
        "pcb_track_split_risk" => Problem {
            code: "pcb_track_split_risk",
            message: "A same-layer line crosses, branches, overlaps, or shares an endpoint without a matching copper net, or the line inventory could not be verified. Check pcb.inspect before retrying.",
        },
        "pcb_via_center_occupied" => Problem {
            code: "pcb_via_center_occupied",
            message: "Another via already occupies the requested drill center. Inspect standalone and footprint vias before retrying.",
        },
        "pcb_via_centers_unverified" => Problem {
            code: "pcb_via_centers_unverified",
            message: "The PCB source and native via inventory could not establish whether the requested drill center is free. Inspect the current board before retrying.",
        },
        "pcb_route_uncertain" => Problem {
            code: "pcb_route_uncertain",
            message: "The current copper inventory or nearby geometry cannot corroborate this manual route step. Inspect pcb.route again before dispatch.",
        },
        "pcb_route_constraints" => Problem {
            code: "pcb_route_constraints",
            message: "An explicitly bound pad, its ownership, or the requested copper-edge gap could not be confirmed. Review the per-step route_constraints in pcb.route.",
        },
        "pcb_npth_diameter" => Problem {
            code: "pcb_npth_diameter",
            message: "Set a positive round NPTH diameter in mil, no larger than the unchanged round pad.",
        },
        "pcb_graphic_path" => Problem {
            code: "pcb_graphic_path",
            message: "The editor cannot represent this open line or signed arc as one exact path. For closed board outlines use add_outline_rect or add_outline_polygon.",
        },
        "pcb_graphic_exists" => Problem {
            code: "pcb_graphic_exists",
            message: "A matching arc or closed outline already appears on this layer. Review pcb.inspect drawing before adding another.",
        },
        "pcb_placement_limit" => Problem {
            code: "pcb_placement_limit",
            message: "The requested native bounding-box gap or rectangular outline margin is violated or could not be corroborated.",
        },
        "no_change" => Problem {
            code: "no_change",
            message: "This primitive already has the requested geometry. No edit or save is planned.",
        },
        "pcb_layer_unavailable" => Problem {
            code: "pcb_layer_unavailable",
            message: "Required layer information is missing, duplicated, disabled, locked or inconsistent. Through vias require both outer copper layers and unlocked active copper.",
        },
        "pcb_primitive_missing" => Problem {
            code: "pcb_primitive_missing",
            message: "The selected PCB has no matching primitive in this category.",
        },
        "pcb_primitive_type" => Problem {
            code: "pcb_primitive_type",
            message: "The primitive has a different type, layer or pad/via classification.",
        },
        "pcb_primitive_locked" => Problem {
            code: "pcb_primitive_locked",
            message: "The target primitive is locked or its lock state is unavailable.",
        },
        "pcb_ownership_unverified" => Problem {
            code: "pcb_ownership_unverified",
            message: "The existing object needs matching source and native evidence for its identity, ownership, layer, net and lock state. Check the active PCB before planning this change.",
        },
        "unsupported_change" => Problem {
            code: "unsupported_change",
            message: "The desktop API for this PCB operation is unavailable.",
        },
        "no_source" => Problem {
            code: "missing_source",
            message: "The desktop did not provide the PCB source required for backup.",
        },
        _ => INVALID_REPLY,
    }
}

impl Request {
    fn validate(&self) -> Result<(), Problem> {
        if [&self.project, &self.project_id, &self.pcb_id]
            .into_iter()
            .any(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Provide an exact project name, project UUID and active PCB UUID.",
            ));
        }
        if self
            .expected_revision
            .as_deref()
            .is_some_and(|s| !super::pcb_digest(s))
        {
            return Err(invalid(
                "expected_revision must be a 64-character lowercase hexadecimal PCB source digest.",
            ));
        }
        self.change.validate()
    }

    fn target(&self) -> Target {
        Target {
            window_id: self.window_id.clone(),
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
        }
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(
            &self.target(),
            PREPARE,
            json!({
                "change":self.change,"pcb_id":self.pcb_id,"save":self.save
            }),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            if issue == "save_scope_changed" {
                return Err(editor::SCOPE_CHANGED);
            }
            return Err(host_issue(issue));
        }
        if data["pcb"]["id"] != self.pcb_id {
            return Err(editor::CHANGED);
        }
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.pcb_id, "PCB")?;
        if self
            .expected_revision
            .as_deref()
            .is_some_and(|r| r != revision)
        {
            return Err(STALE);
        }
        let Value::String(guard) = data["guard"].take() else {
            return Err(INVALID_REPLY);
        };
        let Value::String(tab) = data["tab"].take() else {
            return Err(INVALID_REPLY);
        };
        let before = data
            .get_mut("before")
            .map(Value::take)
            .ok_or(INVALID_REPLY)?;
        if tab.trim().is_empty() || guard.is_empty() {
            return Err(INVALID_REPLY);
        }
        if let Some(id) = self.change.target_id() {
            if before["id"] != id || before["locked"] != false {
                return Err(INVALID_REPLY);
            }
        } else if !before.is_null() {
            return Err(INVALID_REPLY);
        }
        if before.get("may_remove_unused_named_net").is_some()
            && last_via_net(&self.change, &before).is_none()
        {
            return Err(INVALID_REPLY);
        }
        let save_evidence = if self.save {
            let scope = editor::edit_scope(&info, &self.pcb_id, &mut data, &revision)?;
            if scope["binding"]["guard"] != guard || scope["binding"]["tab_id"] != tab {
                return Err(editor::SCOPE_CHANGED);
            }
            scope
        } else {
            Value::Null
        };
        let route_evidence = data["route_constraints"].take();
        let change = json!(self.change);
        if let Some(request) = change.get("route_constraints") {
            if route_evidence["met"] != true
                || !super::workflow::constraints_match(&route_evidence, request, &change["net"])
            {
                return Err(INVALID_REPLY);
            }
        } else if !route_evidence.is_null() {
            return Err(INVALID_REPLY);
        }
        Ok(Snapshot {
            route_evidence,
            save_evidence,
            info,
            pcb: data["pcb"].take(),
            tab,
            before,
            source,
            revision,
            guard,
        })
    }

    fn plan_id(&self, s: &Snapshot, expires: u64) -> String {
        let binding = json!([
            "pcb.apply",
            crate::VERSION,
            self,
            s.info.session,
            s.info.editor_version,
            s.info.mode,
            s.pcb,
            s.tab,
            s.revision,
            s.save_evidence["summary"]["scope_id"],
            s.before,
            expires
        ]);
        let binding = if s.route_evidence.is_null() {
            binding
        } else {
            json!([binding, s.route_evidence])
        };
        crate::desktop::plan(expires, sha256(binding.to_string().as_bytes()))
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        let snapshot = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let mut response = json!({"editor":snapshot.info,"pcb":snapshot.pcb,"before":snapshot.before,
            "revision":snapshot.revision,"plan_id":self.plan_id(&snapshot, expires),
            "expires_unix":expires,"request":self,"save_evidence":snapshot.save_evidence["summary"],"units":{"length":"mil","rotation":"degree"},
            "save_scope":if self.save {"entire_active_pcb_including_pending_edits"} else {"none"},
            "applied":false,"may_initialize_unassigned_net":self.change.may_initialize_unassigned_net()});
        if let Some(net) = self.change.new_net() {
            response["will_create_named_net"] = json!(net);
        }
        if let Some(net) = last_via_net(&self.change, &snapshot.before) {
            response["may_remove_unused_named_net"] = json!(net);
        }
        if !snapshot.route_evidence.is_null() {
            response["route_constraints"] = snapshot.route_evidence;
        }
        Ok(response)
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request from pcb.preview, including its save choice.
    request: Request,
    /// Single-use, time-limited ID returned by pcb.preview.
    plan_id: String,
}

fn confirmed_delta(data: &Value) -> Option<&Value> {
    checked_delta(data.get("delta")?)
}

fn last_via_net<'a>(change: &Change, before: &'a Value) -> Option<&'a str> {
    let Change::Remove {
        primitive: Removable::ThroughVia,
        id,
    } = change
    else {
        return None;
    };
    let name = before.get("may_remove_unused_named_net")?.as_str()?;
    (before["id"].as_str() == Some(id.as_str())
        && before["type"] == "Via"
        && before["via_type"] == 0
        && before["locked"] == false
        && before["scope"] == "direct_pcb"
        && before["net"] == name
        && !name.trim().is_empty()
        && name.len() <= 512
        && !name.chars().any(char::is_control))
    .then_some(name)
}

// Shared with the local operation receipt reader. Only these bounded metadata
// fields can be returned from a live reply or read back from disk.
pub(crate) fn checked_delta(delta: &Value) -> Option<&Value> {
    let initialized = delta["initialized_unassigned_net"].as_bool()?;
    let removed = delta["removed_unused_unassigned_net"].as_bool()?;
    let sequential = delta["sequential_tickets"].as_bool()?;
    let keys = delta.as_object()?.len();
    let fill = delta.get("rebuilt_fill");
    let shape_valid = if let Some(f) = fill {
        let valid_id = |v: &Value| {
            v.as_str().is_some_and(|s| {
                !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
            })
        };
        let previous = f.get("previous_id")?;
        let count = f["native_fill_count"].as_u64()?;
        let changed = f["derived_record_changed"].as_bool()?;
        keys == 4
            && !initialized
            && !removed
            && f.as_object()?.len() == 5
            && valid_id(&f["id"])
            && (previous.is_null() || valid_id(previous))
            && (previous == &f["id"] || changed)
            && count <= 1
            && f["source_path_nonempty"].as_bool()? == (count != 0)
    } else if let Some(primitive) = delta.get("graphic_primitive") {
        keys == 4 && !initialized && !removed && primitive == "graphic_polyline"
    } else if let Some(n) = delta
        .get("created_named_net")
        .or_else(|| delta.get("removed_unused_named_net"))
    {
        keys == 4
            && !initialized
            && !removed
            && sequential
            && n.as_str().is_some_and(|s| {
                !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
            })
    } else {
        keys == 3
    };
    (shape_valid && !(initialized && removed) && (sequential || !(initialized || removed)))
        .then_some(delta)
}

fn bound_result_state(data: &Value, req: &Request, before: &Value) -> &'static str {
    let result = result_state(data, req.save);
    if !matches!(result, "verified" | "save_failed") {
        return result;
    }
    if req
        .change
        .target_id()
        .is_some_and(|id| data["id"].as_str() != Some(id))
    {
        return "unknown";
    }
    let graphic = matches!(
        req.change,
        Change::AddGraphicLine { .. } | Change::AddGraphicArc { .. }
    );
    if data["delta"].get("graphic_primitive").is_some() != graphic {
        return "unknown";
    }
    let fill = data["delta"].get("rebuilt_fill");
    if data["delta"]
        .get("created_named_net")
        .and_then(Value::as_str)
        != req.change.new_net()
    {
        return "unknown";
    }
    if let Some(name) = data["delta"].get("removed_unused_named_net")
        && name.as_str() != last_via_net(&req.change, before)
    {
        return "unknown";
    }
    match &req.change {
        Change::RebuildPour { id, .. }
            if fill.is_some_and(|f| {
                f["id"].as_str() != Some(id.as_str())
                    && before.get("derived").is_some_and(|old| {
                        if old.is_null() {
                            f["previous_id"].is_null()
                        } else {
                            old.get("id") == f.get("previous_id")
                        }
                    })
            }) =>
        {
            result
        }
        Change::RebuildPour { .. } => "unknown",
        _ if fill.is_none() => result,
        _ => "unknown",
    }
}

fn result_state(data: &Value, save: bool) -> &'static str {
    match data["state"].as_str() {
        Some("verified")
            if data["id"].as_str().is_some_and(|s| !s.is_empty())
                && data["accepted"] == true
                && data["verified"] == true
                && data["applied"] == true
                && confirmed_delta(data).is_some()
                && data["phase"] == "complete"
                && data["saved"] == save =>
        {
            "verified"
        }
        Some("rejected")
            if data["accepted"] == false
                && data["applied"] == false
                && data["saved"] == false
                && data["verified"] == false
                && data["phase"] == "precondition" =>
        {
            "rejected"
        }
        Some("save_failed")
            if save
                && data["accepted"] == true
                && data["applied"] == true
                && confirmed_delta(data).is_some()
                && data["saved"] == false
                && data["verified"] == false
                && data["phase"] == "save" =>
        {
            "save_failed"
        }
        _ => "unknown",
    }
}

// Store a narrow selector alongside the pre-edit backup. Geometry, text,
// user-provided arguments and raw net names are not needed for source rechecks.
fn pcb_manifest(change: &Change, before: &Value) -> Value {
    use Change::*;
    let record = match change {
        AddGraphicLine { .. }
        | AddGraphicArc { .. }
        | AddOutlineRect { .. }
        | AddOutlinePolygon { .. }
        | ResizeOutlineRect { .. } => "POLY",
        AddText { .. } | ModifyText { .. } => "STRING",
        AddNpthPad { .. } | ModifyNpthPad { .. } => "PAD",
        AddTrack { .. } | ModifyTrack { .. } => "LINE",
        AddVia { .. } | ModifyVia { .. } => "VIA",
        AddPourRect { .. } | AddPourPolygon { .. } | RebuildPour { .. } => "POUR",
        MoveComponent { .. } => "COMPONENT",
        MoveDesignator { .. } => "ATTR",
        Remove { primitive, .. } => match primitive {
            Removable::GraphicPolyline | Removable::OutlinePolyline => "POLY",
            Removable::GraphicLine | Removable::CopperLine => "LINE",
            Removable::GraphicArc => "ARC",
            Removable::SilkscreenText => "STRING",
            Removable::NpthPad => "PAD",
            Removable::ThroughVia => "VIA",
            Removable::CopperPour => "POUR",
        },
    };
    let mut value = json!({"record_type":record});
    if let Some(id) = change.target_id() {
        value["target_id"] = json!(id);
    }
    if let Some(name) = change.new_net() {
        value["net_effect"] = json!("create_named");
        value["net_sha256"] = json!(sha256(name.as_bytes()));
    } else if let Some(name) = last_via_net(change, before) {
        value["net_effect"] = json!("remove_unused_named");
        value["net_sha256"] = json!(sha256(name.as_bytes()));
    } else if change.may_initialize_unassigned_net() {
        value["net_effect"] = json!("create_unassigned");
    } else if matches!(
        change,
        Remove {
            primitive: Removable::NpthPad | Removable::ThroughVia | Removable::CopperLine,
            ..
        }
    ) && before["net"] == ""
        && before["may_remove_unused_unassigned_net"] == true
    {
        value["net_effect"] = json!("remove_unused_unassigned");
    }
    value
}

impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        req.validate()?;
        let lease = Lease::acquire(&req.project_id, &self.plan_id)?;
        let snapshot = req.inspect().await?;
        if req.plan_id(&snapshot, expires) != self.plan_id {
            return Err(STALE);
        }
        let payload = json!({
            "pcb_id":req.pcb_id,"change":req.change,"save":req.save,"save_binding":snapshot.save_evidence["binding"],"expires":expires,
            "version":snapshot.info.editor_version,"tab":snapshot.tab,"before":snapshot.before,"guard":snapshot.guard,
            "route_constraints":snapshot.route_evidence
        });
        check_expiry(&self.plan_id)?;
        let operation = json!(req.change)["kind"].clone();
        let manifest = pcb_manifest(&req.change, &snapshot.before);
        if !crate::state::pcb_evidence::valid(&manifest, &operation) {
            return Err(INVALID_REPLY);
        }
        lease.begin(&snapshot.source, json!({
            "time_unix":epoch()?,"window_id":snapshot.info.window_id(),"tab_id":snapshot.tab,
                "scope_id":snapshot.save_evidence["summary"]["scope_id"],"document_type":"pcb","project_id":req.project_id,"pcb_id":req.pcb_id,
            "revision":snapshot.revision,"operation":operation,"save":req.save,"pcb_manifest":manifest
        }))?;
        let reply = editor::invoke_bound(&req.target(), APPLY, payload, Some(&snapshot.info)).await;
        let data = match reply {
            Ok((_, data)) if data["pcb"]["id"] == req.pcb_id => data,
            _ => Value::Null,
        };
        let after_revision = data["source"]
            .as_str()
            .and_then(|s| document_revision(s, &req.pcb_id, "PCB").ok());
        let state = match bound_result_state(&data, req, &snapshot.before) {
            "verified" if after_revision.is_none() => "unknown",
            state => state,
        };
        let delta = confirmed_delta(&data).filter(|d| {
            state == "verified"
                || (d.get("created_named_net").is_none()
                    && d.get("removed_unused_named_net").is_none())
        });
        let receipt = json!({
            "plan_id":self.plan_id,"pcb_id":req.pcb_id,"state":state,"operation":operation,
            "primitive_id":data["id"],"accepted":data["accepted"],"applied":data["applied"],"saved":data["saved"],"verified":state=="verified",
            "phase":data["phase"],"source_delta":delta,"before_revision":snapshot.revision,
            "after_revision":after_revision
        });
        lease.finish(&receipt)?;
        match state {
            "verified" => Ok(receipt),
            "rejected" => Err(STALE),
            "save_failed" => Err(Problem {
                code: "save_failed",
                message: "The PCB edit was read back but the native save failed. Inspect operation.status and the active PCB before any further edit.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_missing_acknowledgement_cannot_become_a_verified_pcb_edit() {
        let delta = json!({"initialized_unassigned_net":false,"removed_unused_unassigned_net":false,"sequential_tickets":false});
        let mut data = json!({"state":"verified","phase":"complete","accepted":true,"verified":true,"saved":false,"applied":true,"id":"p","delta":delta});
        assert_eq!(result_state(&data, false), "verified");
        assert_eq!(result_state(&data, true), "unknown");
        let contradictory = json!({"state":"save_failed","phase":"save","accepted":true,"applied":true,"saved":false,"verified":true});
        assert_eq!(result_state(&contradictory, true), "unknown");
        data["accepted"] = Value::Null;
        assert_eq!(result_state(&data, false), "unknown");
        data["accepted"] = json!(true);
        data["id"] = Value::Null;
        assert_eq!(result_state(&data, false), "unknown");
        assert_eq!(
            result_state(
                &json!({"state":"rejected","applied":true,"saved":false}),
                false
            ),
            "unknown"
        );
        assert_eq!(
            result_state(
                &json!({"state":"save_failed","phase":"save","accepted":true,"applied":true,"saved":false,"verified":false,"delta":delta}),
                true
            ),
            "save_failed"
        );
    }
    #[test]
    fn pcb_source_selectors_exclude_geometry_and_bind_exact_network_scope() {
        let sample = [
            (
                json!({"kind":"add_graphic_line","layer":11,"start":{"x":1,"y":2},"end":{"x":3,"y":4},"line_width":3}),
                Value::Null,
                json!({"record_type":"POLY"}),
            ),
            (
                json!({"kind":"add_track","layer":1,"net":"","start":{"x":1,"y":2},"end":{"x":3,"y":4},"line_width":5}),
                Value::Null,
                json!({"record_type":"LINE","net_effect":"create_unassigned"}),
            ),
            (
                json!({"kind":"rebuild_pour","id":"p","layer":1,"net":"GND"}),
                json!({"id":"p"}),
                json!({"record_type":"POUR","target_id":"p"}),
            ),
            (
                json!({"kind":"remove","primitive":"through_via","id":"v"}),
                json!({"id":"v","scope":"direct_pcb","type":"Via","locked":false,"via_type":0,"net":"模拟","may_remove_unused_named_net":"模拟"}),
                json!({"record_type":"VIA","target_id":"v","net_effect":"remove_unused_named","net_sha256":sha256("模拟".as_bytes())}),
            ),
            (
                json!({"kind":"add_via","at":{"x":141,"y":20},"diameter":18,"hole_diameter":9,"net":"模拟","create_named_net":true}),
                Value::Null,
                json!({"record_type":"VIA","net_effect":"create_named","net_sha256":sha256("模拟".as_bytes())}),
            ),
            (
                json!({"kind":"remove","primitive":"npth_pad","id":"n"}),
                json!({"id":"n","net":"","may_remove_unused_unassigned_net":true}),
                json!({"record_type":"PAD","target_id":"n","net_effect":"remove_unused_unassigned"}),
            ),
        ];
        for (input, before, expected) in sample {
            let change: Change = serde_json::from_value(input.clone()).unwrap();
            let selector = pcb_manifest(&change, &before);
            assert_eq!(selector, expected);
            assert!(crate::state::pcb_evidence::valid(&selector, &input["kind"]));
        }
    }

    #[test]
    fn named_net_evidence_is_bound_to_the_explicit_via_request() {
        let parse = |n: &str, create: bool| -> Request {
            serde_json::from_value(json!({"project":"example","project_id":"p","pcb_id":"b",
                 "change":{"kind":"add_via","net":n,"at":{"x":10,"y":15},"diameter":20,
                           "hole_diameter":10,"create_named_net":create}}))
            .unwrap()
        };
        let explicit = parse("网络 1", true);
        let existing = parse("网络 1", false);
        assert!(explicit.validate().is_ok());
        assert!(parse("", true).validate().is_err());
        assert!(parse("a\nb", true).validate().is_err());
        assert!(parse(&"网".repeat(171), true).validate().is_err());
        let serialized = serde_json::to_value(&existing).unwrap();
        assert!(serialized["change"].get("create_named_net").is_none());
        let base = json!({"state":"verified","phase":"complete","id":"v","accepted":true,
            "applied":true,"saved":false,"verified":true,"delta":{"initialized_unassigned_net":false,
            "removed_unused_unassigned_net":false,"sequential_tickets":true}});
        assert_eq!(
            bound_result_state(&base, &explicit, &Value::Null),
            "unknown"
        );
        assert_eq!(
            bound_result_state(&base, &existing, &Value::Null),
            "verified"
        );
        let mut observed = base.clone();
        observed["delta"]["created_named_net"] = json!("网络 1");
        assert_eq!(
            bound_result_state(&observed, &explicit, &Value::Null),
            "verified"
        );
        assert_eq!(
            bound_result_state(&observed, &existing, &Value::Null),
            "unknown"
        );
        assert_eq!(
            bound_result_state(&observed, &parse("different", true), &Value::Null),
            "unknown"
        );
        for (k, v) in [
            ("sequential_tickets", json!(false)),
            ("initialized_unassigned_net", json!(true)),
            ("removed_unused_unassigned_net", json!(true)),
            ("created_named_net", json!("")),
        ] {
            let mut invalid = observed.clone();
            invalid["delta"][k] = v;
            assert!(confirmed_delta(&invalid).is_none());
        }
    }
    #[test]
    fn named_net_cleanup_requires_the_bound_sole_via_and_is_optional() {
        let req: Request =
            serde_json::from_value(json!({"project":"example","project_id":"p","pcb_id":"b",
            "change":{"kind":"remove","primitive":"through_via","id":"v"}}))
            .unwrap();
        let before = json!({"id":"v","net":"SIG","may_remove_unused_named_net":"SIG","type":"Via",
            "via_type":0,"scope":"direct_pcb","locked":false});
        let mut data = json!({"state":"verified","phase":"complete","accepted":true,"applied":true,
            "saved":false,"verified":true,"id":"v","delta":{"initialized_unassigned_net":false,
            "removed_unused_unassigned_net":false,"sequential_tickets":true}});
        assert_eq!(bound_result_state(&data, &req, &before), "verified");
        data["delta"]["removed_unused_named_net"] = json!("SIG");
        assert_eq!(bound_result_state(&data, &req, &before), "verified");
        for (k, v) in [
            ("may_remove_unused_named_net", Value::Null),
            ("net", json!("different")),
            ("type", json!("Pad")),
            ("scope", json!("footprint")),
            ("locked", json!(true)),
        ] {
            let mut bad = before.clone();
            bad[k] = v;
            assert_eq!(bound_result_state(&data, &req, &bad), "unknown");
        }
        data["delta"]["created_named_net"] = json!("SIG");
        assert!(confirmed_delta(&data).is_none());
    }
    #[test]
    fn rebuilding_requires_bound_native_fill_and_serialized_scope() {
        let req: Request =
            serde_json::from_value(json!({"project":"example","project_id":"p","pcb_id":"b",
            "change":{"kind":"rebuild_pour","id":"border","net":"G","layer":1}}))
            .unwrap();
        let before = json!({"id":"border","derived":null});
        let fill = json!({"id":"island","previous_id":null,"native_fill_count":1,"source_path_nonempty":true,
            "derived_record_changed":true});
        let mut data = json!({"state":"verified","phase":"complete","id":"border","accepted":true,"applied":true,
            "verified":true,"saved":false,"delta":{"initialized_unassigned_net":false,
            "removed_unused_unassigned_net":false,"sequential_tickets":true}});
        assert_eq!(bound_result_state(&data, &req, &before), "unknown");
        data["delta"]["rebuilt_fill"] = fill.clone();
        assert_eq!(bound_result_state(&data, &req, &before), "verified");
        for (k, x) in [
            ("id", json!("border")),
            ("previous_id", json!("different")),
            ("native_fill_count", json!(0)),
            ("source_path_nonempty", Value::Null),
            ("derived_record_changed", json!(false)),
        ] {
            data["delta"]["rebuilt_fill"] = fill.clone();
            data["delta"]["rebuilt_fill"][k] = x;
            assert_eq!(bound_result_state(&data, &req, &before), "unknown");
        }
    }
    #[test]
    fn applied_pcb_outcomes_require_complete_consistent_delta_evidence() {
        let valid = json!({"initialized_unassigned_net":false,"removed_unused_unassigned_net":false,"sequential_tickets":true});
        for (state, phase, save, verified) in [
            ("verified", "complete", false, true),
            ("save_failed", "save", true, false),
        ] {
            let mut reply = json!({"state":state,"id":"p","phase":phase,"saved":false,"verified":verified,"accepted":true,"applied":true});
            assert_eq!(result_state(&reply, save), "unknown");
            for removed in [
                "initialized_unassigned_net",
                "removed_unused_unassigned_net",
                "sequential_tickets",
            ] {
                reply["delta"] = valid.clone();
                reply["delta"].as_object_mut().unwrap().remove(removed);
                assert_eq!(result_state(&reply, save), "unknown");
            }
            for (key, value) in [
                ("extra", json!(false)),
                ("sequential_tickets", Value::Null),
                ("initialized_unassigned_net", json!(0)),
                ("removed_unused_unassigned_net", json!("true")),
            ] {
                reply["delta"] = valid.clone();
                reply["delta"][key] = value;
                assert_eq!(result_state(&reply, save), "unknown");
            }
            for (added, removed, sequential, accepted) in [
                (false, false, false, true),
                (false, false, true, true),
                (true, false, true, true),
                (false, true, true, true),
                (true, true, true, false),
                (true, false, false, false),
                (false, true, false, false),
                (true, true, false, false),
            ] {
                reply["delta"] = json!({"initialized_unassigned_net":added,"removed_unused_unassigned_net":removed,"sequential_tickets":sequential});
                assert_eq!(
                    result_state(&reply, save),
                    if accepted { state } else { "unknown" }
                );
            }
        }
    }
    #[test]
    fn moving_an_instance_and_saving_require_the_matching_preview() {
        let mut req: Request = serde_json::from_value(
            json!({"project":"Demo","project_id":"project","pcb_id":"board",
            "change":{"kind":"move_component","id":"part","at":{"x":0,"y":10},"rotation":90}}),
        )
        .unwrap();
        let mut snap = Snapshot {
            info: Info {
                session: "s".into(),
                editor_version: "v".into(),
                project: "Demo".into(),
                project_id: "project".into(),
                mode: "ONLINE".into(),
            },
            pcb: json!({"id":"board"}),
            tab: "t".into(),
            before: json!({"id":"part","rotation":0}),
            source: "body".into(),
            revision: "rev".into(),
            guard: "stamp".into(),
            save_evidence: Value::Null,
            route_evidence: Value::Null,
        };
        let id = req.plan_id(&snap, 123);
        req.save = true;
        assert_ne!(id, req.plan_id(&snap, 123));
        req.save = false;
        snap.before["rotation"] = json!(5);
        assert_ne!(id, req.plan_id(&snap, 123));
    }
}
