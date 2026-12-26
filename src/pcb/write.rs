//! Guard a single native PCB edit with a source backup, a project lease and readback.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::change::Change;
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
            include_str!("../editor/pcb_guard.js"),
            "\n",
            include_str!("../editor/source_guard.js"),
            "\n",
            include_str!("../editor/pcb_source.js"),
            "\n",
            include_str!("../editor/pcb_change.js"),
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
    /// Exact project UUID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// UUID of the currently active PCB editing document from project.documents.
    pcb_id: String,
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
        "pcb_track_split_risk" => Problem {
            code: "pcb_track_split_risk",
            message: "Existing same-layer lines indicate a crossing, T-junction or overlap, or the line inventory could not be verified against both native views. Check pcb.inspect before retrying.",
        },
        "no_change" => Problem {
            code: "no_change",
            message: "This component already has the requested position and rotation. No edit or save is planned.",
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
            message: "Removal requires matching source and native attributes for a unique unlocked, ungrouped board primitive outside any partition. A pad must be an independent supported centered hole with no footprint owner.",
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
        self.change.validate()
    }

    fn target(&self) -> Target {
        Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        }
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(
            &self.target(),
            PREPARE,
            json!({
                "change":self.change,"pcb_id":self.pcb_id
            }),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(host_issue(issue));
        }
        if data["pcb"]["id"] != self.pcb_id {
            return Err(editor::CHANGED);
        }
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.pcb_id, "PCB")?;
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
        if let Change::Remove { id, .. } | Change::MoveComponent { id, .. } = &self.change {
            if before["id"] != *id || before["locked"] != false {
                return Err(INVALID_REPLY);
            }
        } else if !before.is_null() {
            return Err(INVALID_REPLY);
        }
        Ok(Snapshot {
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
            s.before,
            expires
        ]);
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        let snapshot = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        Ok(
            json!({"editor":snapshot.info,"pcb":snapshot.pcb,"before":snapshot.before,
            "revision":snapshot.revision,"plan_id":self.plan_id(&snapshot, expires),
            "expires_unix":expires,"request":self,"units":{"length":"mil","rotation":"degree"},
            "save_scope":if self.save {"entire_active_pcb_including_pending_edits"} else {"none"},
            "applied":false,"may_initialize_unassigned_net":self.change.may_initialize_unassigned_net()}),
        )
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
    let delta = data.get("delta")?;
    let initialized = delta["initialized_unassigned_net"].as_bool()?;
    let removed = delta["removed_unused_unassigned_net"].as_bool()?;
    let sequential = delta["sequential_tickets"].as_bool()?;
    (delta.as_object()?.len() == 3
        && !(initialized && removed)
        && (sequential || !(initialized || removed)))
        .then_some(delta)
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
            "pcb_id":req.pcb_id,"change":req.change,"save":req.save,"expires":expires,
            "version":snapshot.info.editor_version,"tab":snapshot.tab,"before":snapshot.before,"guard":snapshot.guard
        });
        check_expiry(&self.plan_id)?;
        let operation = json!(req.change)["kind"].clone();
        lease.begin(&snapshot.source, json!({
            "time_unix":epoch()?,"document_type":"pcb","project_id":req.project_id,"pcb_id":req.pcb_id,
            "revision":snapshot.revision,"operation":operation,"save":req.save
        }))?;
        let reply = editor::invoke_bound(&req.target(), APPLY, payload, Some(&snapshot.info)).await;
        let data = match reply {
            Ok((_, data)) if data["pcb"]["id"] == req.pcb_id => data,
            _ => Value::Null,
        };
        let state = result_state(&data, req.save);
        let receipt = json!({
            "plan_id":self.plan_id,"pcb_id":req.pcb_id,"state":state,"operation":operation,
            "primitive_id":data["id"],"accepted":data["accepted"],"applied":data["applied"],"saved":data["saved"],"verified":state=="verified",
            "phase":data["phase"],"source_delta":confirmed_delta(&data),"before_revision":snapshot.revision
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
        };
        let id = req.plan_id(&snap, 123);
        req.save = true;
        assert_ne!(id, req.plan_id(&snap, 123));
        req.save = false;
        snap.before["rotation"] = json!(5);
        assert_ne!(id, req.plan_id(&snap, 123));
    }
}
