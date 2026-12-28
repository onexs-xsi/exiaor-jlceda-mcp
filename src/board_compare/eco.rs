//! One explicitly selected PCB reference or isolated pin assignment from a captured schematic.
mod eligibility;
pub(crate) mod evidence;
mod pad_net;
#[cfg(test)]
mod tests;

use super::*;
use crate::{
    catalog::Access,
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    editor::Info,
    state::{Lease, UNKNOWN},
};

const SCRIPT: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/pcb_source.js"),
    "\n",
    include_str!("../editor/pcb_netlist.js"),
    "\n",
    include_str!("../editor/board_compare_common.js"),
    "\n",
    include_str!("../board_compare/footprints.js"),
    "\n",
    include_str!("../editor/board_footprint_definition.js"),
    "\nconst readEcoObservation=async()=>{\n",
    include_str!("../editor/board_compare_pcb.js"),
    "\n};\n",
    include_str!("../editor/board_eco_pad.js"),
    "\n",
    include_str!("../editor/board_eco.js")
);

// A filtered pin list can omit the matching rename row. Only point to that
// prerequisite when the separate rename passes its full inventory checks.
// No pad change is inferred for a future designator.
fn pending_designator(row: &Value, parent: &Observation, pcb: &Observation) -> bool {
    let (Some(uid), Some(from), Some(to), Some(number)) = (
        row["schematic_unique_id"].as_str(),
        row["pcb_designator"].as_str(),
        row["schematic_designator"].as_str(),
        row["number"].as_str(),
    ) else {
        return false;
    };
    let e = &row["evidence"];
    let assignment = &e["pad_assignment"];
    let single = |sample: &Value, net: &Value| {
        net.as_str().is_some_and(exact)
            && sample["count"] == 1
            && sample["null_or_unknown_nets"] == 0
            && sample["other_net_names"] == 0
            && sample["nets"]
                .as_array()
                .is_some_and(|v| v.len() == 1 && v.first() == Some(net))
    };
    row["kind"] == "terminal"
        && row["category"] == "candidate"
        && row["pcb_unique_id"] == uid
        && from != to
        && exact(number)
        && row["schematic_value"] != row["pcb_value"]
        && e["matched_by"] == "unique_id_and_exact_pin_number"
        && assignment["status"] == "agrees"
        && assignment["number"] == number
        && assignment["net"] == row["pcb_value"]
        && single(&e["schematic_pins"], &row["schematic_value"])
        && single(&e["placed_pads"], &row["pcb_value"])
        && single(&e["pcb_declarations"], &row["pcb_value"])
        && eligibility::check(parent, pcb, uid, from, to).is_ok()
}

pub(super) fn handoff(page: &mut Value, parent: &Observation, pcb: &Observation) {
    let Some(items) = page["items"].as_array_mut() else {
        return;
    };
    let mut pads = None;
    for row in items {
        let change = match row["status"].as_str() {
            Some("reference_change_candidate") => eligibility::change(row),
            Some("pin_net_change_candidate") => {
                let Some(change) = pad_net::change(row) else {
                    if pending_designator(row, parent, pcb) {
                        row["evidence"]["eco"] = json!({"eligible":false,
                            "reason":"designator_change_pending","change":null,"requires_preview":true});
                    }
                    continue;
                };
                Some(change)
            }
            _ => continue,
        };
        let reason = match &change {
            None => Some("identity_unverified"),
            Some(Change::RenameDesignator {
                unique_id,
                from,
                to,
            }) => eligibility::check(parent, pcb, unique_id, from, to).err(),
            Some(c @ Change::ReassignPadNet { .. }) => pads
                .get_or_insert_with(|| pad_net::Index::new(parent, pcb))
                .check(c)
                .err(),
        };
        row["evidence"]["eco"] = json!({"eligible":reason.is_none(),"reason":reason,
            "change":change.filter(|_|reason.is_none()),"requires_preview":true});
    }
}

/// One explicit board-side change, from the present PCB value to the earlier schematic value.
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    RenameDesignator {
        /// Exact unique ID, explicitly present in the captured native netlist and on the PCB.
        unique_id: String,
        /// Current PCB designator. Exact, case sensitive.
        from: String,
        /// Unoccupied designator in the captured schematic for this unique ID.
        to: String,
    },
    /// One isolated component pad only. Both networks must already have a separate verified terminal on the PCB.
    ReassignPadNet {
        /// Exact unique ID from both sides of a pin_net_change_candidate.
        unique_id: String,
        /// Exact unchanged reference of the same schematic and PCB component.
        designator: String,
        /// Exact pin and pad number including leading zeroes. No whitespace, backslashes or quotes.
        number: String,
        /// Current nonempty PCB net (at most 128 UTF-8 bytes).
        from: String,
        /// Nonempty schematic net already present on the PCB (at most 128 UTF-8 bytes).
        to: String,
    },
}

impl Change {
    fn operation(&self) -> &'static str {
        match self {
            Self::RenameDesignator { .. } => evidence::OP,
            Self::ReassignPadNet { .. } => evidence::PAD_OP,
        }
    }

    fn scope(&self) -> &'static str {
        match self {
            Self::RenameDesignator { .. } => {
                "One designator on an existing PCB placement, from a prior schematic observation. No schematic, footprint, routing or pad reassignment. Check the target, text clearance and any newer schematic edits before confirmation."
            }
            Self::ReassignPadNet { .. } => {
                "Change the logical net of one existing component pad with no reported physical contacts, from an earlier schematic observation. No routing, DRC, component moves, schematic edits or explicit save. Review the original pin number, both nets and any newer schematic edits first."
            }
        }
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct EcoPreview {
    #[serde(flatten)]
    board: Board,
    /// Exact active PCB UUID under the logical board in the same visible window.
    pcb_id: String,
    /// Live local token from board.capture_schematic. The schematic is an earlier observation.
    capture_id: String,
    /// pcb_revision from the exact board.compare_netlist handoff. Required for reassign_pad_net.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_pcb_revision: Option<String>,
    /// Rename one reference or reassign one isolated pad to an existing network. No routing or footprint edits.
    change: Change,
    /// Omit or pass false. Only the in-editor PCB is modified by board.eco_apply.
    #[serde(default)]
    #[schemars(extend("const" = false))]
    save: bool,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct EcoApply {
    /// Entire request returned by board.eco_preview, unchanged.
    request: EcoPreview,
    /// Exact, single-use board.eco_preview plan ID after a human checked the intended change.
    plan_id: String,
}

struct Snapshot {
    info: Info,
    tab: String,
    source: String,
    revision: String,
    board_revision: String,
    before: Value,
    pcb: Value,
    guard: Value,
    read: Value,
    issued: u64,
    expires: u64,
    manifest: Value,
}

const UNSAFE: Problem = Problem {
    code: "eco_unverified",
    message: "Cannot prove a unique unlocked component, reference, source identity and unoccupied designator. Check board.compare_netlist view=changes, select the original PCB and capture again.",
};
const LIMIT: Problem = Problem {
    code: "eco_readback_limit",
    message: "The bounded ECO needs a PCB backup and an independent observation in one reply. Use a smaller board.",
};
const PAD_UNSAFE: Problem = Problem {
    code: "eco_pad_unverified",
    message: "Cannot verify an isolated, unlocked component pad with one exact owner, source assignment and two existing networks. Check the original board, physical contacts, PADS, source mapping and exact terminal number.",
};

impl Snapshot {
    fn check(&self, expiry: u64) -> Result<(), Problem> {
        let now = epoch()?;
        if self.issued > now || now >= self.expires || expiry > self.expires || expiry <= now {
            return Err(STALE);
        }
        Ok(())
    }
}

impl EcoPreview {
    fn validate(&self) -> Result<(), Problem> {
        if self
            .expected_pcb_revision
            .as_deref()
            .is_some_and(|s| !digest(s))
            || !exact(&self.pcb_id)
            || !cache::token(&self.capture_id)
            || self.save
        {
            return Err(invalid(
                "Specify the exact active PCB ID, a local schematic capture and save=false. ECO never saves.",
            ));
        }
        match &self.change {
            Change::RenameDesignator {
                unique_id,
                from,
                to,
            } if !eligibility::allowed(unique_id, from, to) => Err(invalid(
                "Use one exact unique ID and two distinct simple designators: ASCII letters followed by digits. No aliases or automatic numbering.",
            )),
            Change::ReassignPadNet { .. }
                if self.expected_pcb_revision.is_none() || !pad_net::allowed(&self.change) =>
            {
                Err(invalid(
                    "Set expected_pcb_revision to pcb_revision from the same board.compare_netlist changes page and supply exact UID, reference, pin number and two distinct named networks. Number and net names are each at most 128 UTF-8 bytes without whitespace, quotes or backslashes.",
                ))
            }
            _ => Ok(()),
        }
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let mut target = self.board.target()?;
        let (saved, issued, expires) = cache::load(&self.capture_id)?;
        if saved.project != self.board.project
            || saved.project_id != self.board.project_id
            || saved.board_id != self.board.board_id
            || target
                .window_id
                .as_ref()
                .is_some_and(|id| id != &saved.window_id)
        {
            return Err(invalid(
                "Use a schematic capture from this same window, project and logical board.",
            ));
        }
        target.window_id = Some(saved.window_id.clone());
        let is_pad = matches!(self.change, Change::ReassignPadNet { .. });
        let definitions = is_pad && saved.observation.project_definitions_requested;
        let unsafe_change = if is_pad { PAD_UNSAFE } else { UNSAFE };
        let input = json!({"board_id":saved.board_id,"schematic_id":saved.schematic_id,"page_id":saved.page_id,
            "check_project_footprints":definitions,
            "pcb_id":self.pcb_id,"change":self.change,"include_footprints":true,"include_pad_assignments":true});
        let (info, mut row) = editor::query(&target, SCRIPT, input.clone()).await?;
        if info.window_id() != saved.window_id {
            return Err(editor::CHANGED);
        }
        match row["issue"].as_str() {
            Some("eco_target") => return Err(unsafe_change),
            Some("eco_size") => return Err(LIMIT),
            _ => {}
        }
        let (board_revision, pcb) = unpack(
            &mut row,
            &saved.board_id,
            &saved.schematic_id,
            &saved.page_id,
            Some(&self.pcb_id),
        )?;
        if self
            .expected_pcb_revision
            .as_ref()
            .is_some_and(|rev| rev != &board_revision)
        {
            return Err(STALE);
        }
        if pcb.project_definitions_requested != definitions {
            return Err(INVALID_REPLY);
        }
        let (unique_id, reference, eligible) = match &self.change {
            Change::RenameDesignator {
                unique_id,
                from,
                to,
            } => (
                unique_id,
                from,
                eligibility::check(&saved.observation, &pcb, unique_id, from, to),
            ),
            Change::ReassignPadNet {
                unique_id,
                designator,
                ..
            } => (
                unique_id,
                designator,
                pad_net::check(&saved.observation, &pcb, &self.change),
            ),
        };
        if let Err(reason) = eligible {
            return Err(Problem {
                code: "eco_ineligible",
                message: reason,
            });
        }
        let Value::String(source) = row["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.pcb_id, "PCB")?;
        let before = row["before"].take();
        let tab = row["tab_id"]
            .as_str()
            .filter(|id| exact(id))
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let guard = row["guard"].take();
        if !guard.as_str().is_some_and(digest)
            || before["unique_id"] != *unique_id
            || before["designator"] != *reference
            || before["component_locked"] != false
            || before["attribute_locked"] != false
            || !before["other_evidence"].as_str().is_some_and(digest)
        {
            return Err(INVALID_REPLY);
        }
        let manifest = match &self.change {
            Change::RenameDesignator { from, to, .. } => {
                evidence::bind(&source, &self.pcb_id, &before, unique_id, from, to)
            }
            Change::ReassignPadNet { .. } => {
                evidence::bind_pad(&source, &self.pcb_id, &before, &self.change)
            }
        }
        .ok_or(unsafe_change)?;
        let read = json!({"input":input,"capture_revision":saved.revision,"capture_scope":saved.observation.scope,
            "capture_native_digest":saved.observation.native_digest,"board_observation_sha256":sha256(&serde_json::to_vec(&pcb).map_err(|_|INVALID_REPLY)?)});
        Ok(Snapshot {
            info,
            tab,
            source,
            revision,
            board_revision,
            before,
            pcb: row["pcb"].take(),
            guard,
            read,
            issued,
            expires,
            manifest,
        })
    }

    fn sign(&self, state: &Snapshot, expires: u64) -> String {
        let binding = json!([
            "board.eco_apply-v1",
            crate::VERSION,
            self,
            state.info.session,
            state.info.mode,
            state.info.editor_version,
            state.pcb,
            state.tab,
            state.revision,
            state.board_revision,
            state.guard,
            state.read,
            state.before,
            state.manifest,
            expires
        ]);
        crate::desktop::plan(expires, sha256(binding.to_string().as_bytes()))
    }
}

impl Action for EcoPreview {
    async fn run(self) -> Outcome {
        let state = self.inspect().await?;
        let expires = (epoch()? + VALID_SECONDS).min(state.expires);
        state.check(expires)?;
        Ok(
            json!({"applied":false,"saved":false,"editor":state.info,"pcb":state.pcb,"tab_id":state.tab,
            "request":self,"plan_id":self.sign(&state,expires),"expires_unix":expires,
            "operation":self.change.operation(),"before":state.before,"revision":state.revision,
            "pcb_revision":state.board_revision,"captured_at":state.issued,"capture_expires_at":state.expires,
            "schematic_revision":state.read["capture_revision"],"schematic_scope":state.read["capture_scope"],
            "schematic_id":state.read["input"]["schematic_id"],"page_id":state.read["input"]["page_id"],
            "schematic_live_verified":false,"simultaneous":false,"save_scope":"none",
            "scope":self.change.scope()}),
        )
    }
}

impl Action for EcoApply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        req.validate()?;
        let lease = Lease::acquire(&req.board.project_id, &self.plan_id)?;
        let state = req.inspect().await?;
        if req.sign(&state, expires) != self.plan_id {
            return Err(STALE);
        }
        state.check(expires)?;
        let mut target = req.board.target()?;
        target.window_id = Some(state.info.window_id());
        let mut payload = state.read["input"].clone();
        payload["dispatch"] = json!({"tab_id":state.tab,"expires":expires,"version":state.info.editor_version,
            "guard":state.guard,"before":state.before,"revision":state.board_revision});
        lease.begin(
            &state.source,
            json!({"time_unix":epoch()?,"operation":req.change.operation(),"save":false,
            "document_type":"pcb","project_id":req.board.project_id,"window_id":target.window_id,
            "tab_id":state.tab,"pcb_id":req.pcb_id,"revision":state.revision,
            "eco_manifest":state.manifest}),
        )?;
        let (raw, transport) =
            match editor::invoke_evidenced(&target, SCRIPT, payload, Some(&state.info)).await {
                Ok((_, v)) if v["pcb"]["id"] == req.pcb_id => (v, None),
                Ok(_) => (Value::Null, None),
                Err(failure) => (Value::Null, Some(failure.stage)),
            };
        let mut receipt = receipt(&self.plan_id, &req.pcb_id, &state, &raw, transport);
        receipt["project_id"] = json!(req.board.project_id);
        receipt["window_id"] = json!(target.window_id);
        lease.finish(&receipt)?;
        // Display-only handoff. Never add a nested caller object to the bounded local result.
        receipt["change"] = json!(req.change);
        match receipt["state"].as_str() {
            Some("verified") => Ok(receipt),
            Some("rejected") => Err(STALE),
            _ => Err(UNKNOWN),
        }
    }
}

fn receipt(
    plan: &str,
    pcb: &str,
    state: &Snapshot,
    row: &Value,
    transport: Option<editor::TransportStage>,
) -> Value {
    let phase = row["phase"]
        .as_str()
        .filter(|s| matches!(*s, "precondition" | "mutation" | "readback" | "complete"))
        .unwrap_or("transport");
    let revision = row["source"]
        .as_str()
        .and_then(|s| document_revision(s, pcb, "PCB").ok());
    let is_pad = state.manifest.get("pad_id").is_some();
    let verified = transport.is_none()
        && (!is_pad
            || (row["pad_id"] == state.manifest["pad_id"]
                && row["number"] == state.manifest["number"]
                && row["net"] == state.manifest["to"]
                && row["contacts"] == 0))
        && phase == "complete"
        && row["state"] == "verified"
        && row["accepted"] == true
        && row["applied"] == true
        && row["saved"] == false
        && row["verified"] == true
        && row["tab_id"] == state.tab
        && row["other_evidence"] == state.before["other_evidence"]
        && revision
            .as_ref()
            .is_some_and(|hash| hash != &state.revision)
        && revision
            .as_ref()
            .is_some_and(|hash| state.manifest["expected_revision"] == hash.as_str());
    let rejected = transport.is_none()
        && phase == "precondition"
        && row["state"] == "rejected"
        && row["applied"] == false
        && row["accepted"] == false
        && row["verified"] == false;
    let status = if verified {
        "verified"
    } else if rejected {
        "rejected"
    } else {
        "unknown"
    };
    let mut result = json!({"plan_id":plan,"operation":if is_pad {evidence::PAD_OP}else{evidence::OP},"pcb_id":pcb,"state":status,
        "verified":verified,"accepted":row["accepted"].as_bool(),"applied":if verified{Some(true)}else if rejected{Some(false)}else{None},
        "phase":phase,"saved":false,"primitive_id":state.manifest["component_id"],
        "before_revision":state.revision,"after_revision":revision,
        "transport_stage":transport,"other_records_unchanged":verified.then_some(true),
        "schematic_live_verified":false,"independent_persistence_verified":false});
    if is_pad {
        result["pad_net_verified"] = json!(verified);
        result["pad_id"] = state.manifest["pad_id"].clone();
        result["number"] = state.manifest["number"].clone();
        if verified {
            result["net"] = state.manifest["to"].clone();
            result["contacts"] = json!(0);
        }
    } else {
        result["designator_verified"] = json!(verified);
    }
    result
}
