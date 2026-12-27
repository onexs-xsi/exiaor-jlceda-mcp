//! One captured schematic designator -> one existing PCB component. No bulk import.
mod eligibility;
pub(crate) mod evidence;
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
    "\nconst readEcoObservation=async()=>{\n",
    include_str!("../editor/board_compare_pcb.js"),
    "\n};\n",
    include_str!("../editor/board_eco.js")
);

pub(super) fn handoff(page: &mut Value, parent: &Observation, pcb: &Observation) {
    let Some(items) = page["items"].as_array_mut() else {
        return;
    };
    for row in items {
        if row["status"] != "reference_change_candidate" {
            continue;
        }
        let change = eligibility::change(row);
        let reason = match &change {
            None => Some("identity_unverified"),
            Some(Change::RenameDesignator {
                unique_id,
                from,
                to,
            }) => eligibility::check(parent, pcb, unique_id, from, to).err(),
        };
        row["evidence"]["eco"] = json!({"eligible":reason.is_none(),"reason":reason,
            "change":change.filter(|_|reason.is_none()),"requires_preview":true});
    }
}

/// Explicitly selected pair from a reference_change_candidate, in PCB -> captured schematic order.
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
    /// Optional pcb_revision from the exact board.compare_netlist handoff.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_pcb_revision: Option<String>,
    /// Rename one existing PCB reference. No network, footprint or placement changes.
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
    /// Exact, single-use board.eco_preview plan ID after a human checked the intended rename.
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
        let Change::RenameDesignator {
            unique_id,
            from,
            to,
        } = &self.change;
        if !eligibility::allowed(unique_id, from, to) {
            return Err(invalid(
                "Use one exact unique ID and two distinct simple designators: ASCII letters followed by digits. No aliases or automatic numbering.",
            ));
        }
        Ok(())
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
        let input = json!({"board_id":saved.board_id,"schematic_id":saved.schematic_id,"page_id":saved.page_id,
            "pcb_id":self.pcb_id,"change":self.change,"include_footprints":true,"include_pad_assignments":true});
        let (info, mut row) = editor::query(&target, SCRIPT, input.clone()).await?;
        if info.window_id() != saved.window_id {
            return Err(editor::CHANGED);
        }
        match row["issue"].as_str() {
            Some("eco_target") => return Err(UNSAFE),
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
        let Change::RenameDesignator {
            unique_id,
            from,
            to,
        } = &self.change;
        if let Err(reason) = eligibility::check(&saved.observation, &pcb, unique_id, from, to) {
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
            || before["designator"] != *from
            || before["component_locked"] != false
            || before["attribute_locked"] != false
            || !before["other_evidence"].as_str().is_some_and(digest)
        {
            return Err(INVALID_REPLY);
        }
        let manifest =
            evidence::bind(&source, &self.pcb_id, &before, unique_id, from, to).ok_or(UNSAFE)?;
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
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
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
            "operation":evidence::OP,"before":state.before,"revision":state.revision,
            "pcb_revision":state.board_revision,"captured_at":state.issued,"capture_expires_at":state.expires,
            "schematic_revision":state.read["capture_revision"],"schematic_scope":state.read["capture_scope"],
            "schematic_id":state.read["input"]["schematic_id"],"page_id":state.read["input"]["page_id"],
            "schematic_live_verified":false,"simultaneous":false,"save_scope":"none",
            "scope":"One designator on an existing PCB placement, from a prior schematic observation. No schematic, footprint, routing or pad reassignment. Check the target, text clearance and any newer schematic edits before confirmation."}),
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
            json!({"time_unix":epoch()?,"operation":evidence::OP,"save":false,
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
    let phase = match row["phase"].as_str() {
        Some(s @ ("precondition" | "mutation" | "readback" | "complete")) => s,
        _ => "transport",
    };
    let revision = row["source"]
        .as_str()
        .and_then(|s| document_revision(s, pcb, "PCB").ok());
    let verified = transport.is_none()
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
    json!({"plan_id":plan,"operation":evidence::OP,"pcb_id":pcb,"state":status,
        "verified":verified,"accepted":row["accepted"].as_bool(),"applied":if verified{Some(true)}else if rejected{Some(false)}else{None},
        "phase":phase,"saved":false,"primitive_id":state.manifest["component_id"],
        "before_revision":state.revision,"after_revision":revision,
        "transport_stage":transport,"designator_verified":verified,"other_records_unchanged":verified.then_some(true),
        "schematic_live_verified":false,"independent_persistence_verified":false})
}
