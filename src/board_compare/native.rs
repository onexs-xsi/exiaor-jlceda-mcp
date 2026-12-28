//! A checked request to open the editor's native whole-board schematic import.
use super::{
    review::{self, EcoReview, Verified},
    *,
};
use crate::{
    catalog::Access,
    edit::{STALE, VALID_SECONDS, check_expiry, epoch},
    state::Lease,
};

pub(crate) const OP: &str = "native_eco_import";
const NEEDS_RECHECK: Problem = Problem {
    code: "eco_schematic_recheck_required",
    message: "After creating the PCB baseline, return to the same open schematic tab and capture again in a later second. Both still-live captures must have identical source revision, netlist projection and identities. Then activate the original PCB tab.",
};
const INCOMPLETE: Problem = Problem {
    code: "eco_import_scope_unverified",
    message: "A native whole-board import requires a single schematic in the project, a complete ECO baseline with at least one candidate and no unresolved evidence. Inspect board.eco_review; no import has been requested.",
};
const UNAVAILABLE: Problem = Problem {
    code: "eco_import_unavailable",
    message: "The same active PCB, its source and sole parent or the native non-forced import API could not be confirmed.",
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
    include_str!("footprints.js"),
    "\n",
    include_str!("../editor/board_footprint_definition.js"),
    "\nconst readReviewObservation=async()=>{\n",
    include_str!("../editor/board_compare_pcb.js"),
    "\n};\nconst readImportObservation=async()=>{\n",
    include_str!("../editor/board_eco_review.js"),
    "\n};\n",
    include_str!("../editor/board_eco_native.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct NativePreview {
    #[serde(flatten)]
    board: Board,
    /// Current PCB UUID, in the original baseline tab.
    pcb_id: String,
    /// First still-live schematic capture, used by the baseline.
    capture_id: String,
    /// Exact baseline_id created on the target PCB by board.eco_review.
    baseline_id: String,
    /// Exact unchanged baseline snapshot_id.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_snapshot: String,
    /// Separate capture from the same schematic page, made after the baseline in a later second.
    schematic_recheck_capture_id: String,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct NativeApply {
    /// Entire original board.import_preview request. Manually review the native import UI if shown.
    request: NativePreview,
    /// Single-use unexpired plan ID. Only a non-forced native call may be dispatched.
    plan_id: String,
}
struct Checked {
    v: Verified,
    rechecked: u64,
    sch_revision: String,
}
fn repeat_matches(
    first: &Captured,
    second: &Captured,
    baseline: u64,
    repeated: u64,
    expires: u64,
) -> Result<bool, Problem> {
    let bytes = |c: &Captured| serde_json::to_vec(c).map_err(|_| INVALID_REPLY);
    Ok(repeated > baseline
        && repeated < expires
        && first.tab_id.as_deref().is_some_and(exact)
        && first.tab_id == second.tab_id
        && bytes(first)? == bytes(second)?)
}
impl NativePreview {
    fn validate(&self) -> Result<(), Problem> {
        self.board.target()?;
        if !exact(&self.pcb_id)
            || !cache::token(&self.capture_id)
            || !cache::token(&self.schematic_recheck_capture_id)
            || self
                .baseline_id
                .strip_prefix("eco-")
                .is_none_or(|s| crate::state::parse_plan(s).is_err())
            || !digest(&self.expected_snapshot)
        {
            return Err(invalid(
                "Supply the exact active board, original and repeat capture IDs, baseline and snapshot.",
            ));
        }
        if self.capture_id == self.schematic_recheck_capture_id {
            return Err(NEEDS_RECHECK);
        }
        Ok(())
    }
    async fn check(&self, capability: bool) -> Result<Checked, Problem> {
        self.validate()?;
        let mut args = json!(self);
        args.as_object_mut()
            .ok_or(INVALID_REPLY)?
            .remove("schematic_recheck_capture_id");
        let input: EcoReview = serde_json::from_value(args).map_err(|_| INVALID_REPLY)?;
        let v = review::verify(&input).await?;
        if v.summary["parent_count"] != 1
            || v.summary["gaps"].as_array().is_none_or(|g| !g.is_empty())
            || v.summary["categories"]["candidate"].as_u64().unwrap_or(0) == 0
            || v.summary["schematic_live_verified"] != false
            || v.summary["native_change_set_verified"] != false
        {
            return Err(INCOMPLETE);
        }
        let (first, start, expires) = cache::load(&self.capture_id)?;
        let (second, rechecked, recheck_expires) = cache::load(&self.schematic_recheck_capture_id)?;
        if start != v.captured_at
            || expires != v.expires_at
            || v.baseline_at < start
            || recheck_expires < expires
            || first.schematic_id != v.schematic_id
            || first.page_id != v.page_id
            || first.window_id != v.info.window_id()
            || first.board_id != v.board_id
            || first.project_id != self.board.project_id
            || first.project != self.board.project
            || !repeat_matches(&first, &second, v.baseline_at, rechecked, expires)?
        {
            return Err(NEEDS_RECHECK);
        }
        let c = Checked {
            v,
            rechecked,
            sch_revision: first.revision,
        };
        if capability {
            let (_, r) = editor::invoke_bound(
                &c.target(self)?,
                SCRIPT,
                c.payload("available", c.v.expires_at),
                Some(&c.v.info),
            )
            .await?;
            if !c.bound(&r) || r["phase"] != "available" || r["dispatched"] != false {
                return Err(UNAVAILABLE);
            }
        }
        c.time(c.v.expires_at)?;
        Ok(c)
    }
    fn sign(&self, c: &Checked, expires: u64) -> String {
        let v = &c.v;
        let binding = json!([
            OP,
            crate::VERSION,
            self,
            v.info.session,
            v.info.mode,
            v.info.editor_version,
            v.tab_id,
            v.board_id,
            v.pcb_id,
            v.schematic_id,
            v.page_id,
            v.capture_id,
            v.baseline_id,
            v.snapshot_id,
            v.guard,
            v.revision,
            v.pcb_revision,
            v.summary,
            v.baseline_at,
            c.rechecked,
            c.sch_revision,
            expires
        ]);
        crate::desktop::plan(expires, sha256(binding.to_string().as_bytes()))
    }
}
impl Checked {
    fn target(&self, request: &NativePreview) -> Result<Target, Problem> {
        let mut target = request.board.target()?;
        target.window_id = Some(self.v.info.window_id());
        Ok(target)
    }
    fn time(&self, expires: u64) -> Result<(), Problem> {
        let now = epoch()?;
        if now < self.rechecked || now >= expires || expires > self.v.expires_at {
            return Err(STALE);
        }
        Ok(())
    }
    fn payload(&self, mode: &str, expires: u64) -> Value {
        let v = &self.v;
        json!({"mode":mode,"version":v.info.editor_version,"board_id":v.board_id,"pcb_id":v.pcb_id,
            "schematic_id":v.schematic_id,"page_id":v.page_id,"tab_id":v.tab_id,"guard":v.guard,
            "include_footprints":true,"include_pad_assignments":true,"pcb_revision":v.pcb_revision,
            "check_project_footprints":v.summary["schematic_coverage"]["project_definitions_requested"]==true,
            "not_before":self.rechecked,"expires":expires})
    }
    fn bound(&self, r: &Value) -> bool {
        r["pcb_id"] == self.v.pcb_id
            && r["tab_id"] == self.v.tab_id
            && r["parent_id"] == self.v.schematic_id
    }
}
impl Action for NativePreview {
    async fn run(self) -> Outcome {
        let c = self.check(true).await?;
        let v = &c.v;
        let expires = (epoch()? + VALID_SECONDS).min(v.expires_at);
        c.time(expires)?;
        Ok(
            json!({"operation":OP,"state":"preview","editor":v.info,"request":self,
            "plan_id":self.sign(&c,expires),"expires_unix":expires,"board_id":v.board_id,"pcb_id":v.pcb_id,
            "tab_id":v.tab_id,"schematic_id":v.schematic_id,"page_id":v.page_id,"snapshot_id":v.snapshot_id,
            "captured_at":v.captured_at,"baseline_at":v.baseline_at,"schematic_rechecked_at":c.rechecked,
            "capture_expires_at":v.expires_at,"schematic_revision":c.sch_revision,"pcb_revision":v.pcb_revision,
            "revision":v.revision,"summary":v.summary,"scope":"native_whole_board","force":false,
            "schematic_live_verified":false,"native_change_set_verified":false,"simultaneous":false,
            "dispatched":false,"applied":false,"saved":false,"save_scope":"none"}),
        )
    }
}

impl Action for NativeApply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        req.validate()?;
        let lease = Lease::acquire(&req.board.project_id, &self.plan_id)?;
        let c = req.check(false).await?;
        if req.sign(&c, expires) != self.plan_id {
            return Err(STALE);
        }
        let v = &c.v;
        let target = c.target(req)?;
        let payload = c.payload("dispatch", expires);
        c.time(expires)?;
        let intent = json!({"operation":OP,"time_unix":epoch()?,"save":false,"document_type":"pcb",
            "project_id":req.board.project_id,"window_id":target.window_id,"pcb_id":v.pcb_id,"tab_id":v.tab_id,
            "board_id":v.board_id,"native_parent_id":v.schematic_id,"capture_id":v.capture_id,
            "baseline_id":v.baseline_id,"schematic_recheck_capture_id":req.schematic_recheck_capture_id,
            "snapshot_id":v.snapshot_id,"revision":v.revision,"pcb_revision":v.pcb_revision});
        lease.begin(&v.source, intent.clone())?;
        let (r, stage) = match editor::invoke_evidenced(&target, SCRIPT, payload, Some(&v.info))
            .await
        {
            Ok((_, r)) if c.bound(&r) => (r, None),
            // These two exact, session-bound replies can only come from
            // pcb_guard.js, before the native import function is reached.
            Ok((_, r))
                if r == json!({"issue":"no_active_pcb"}) || r == json!({"issue":"pcb_changed"}) =>
            {
                (json!({"phase":"precondition","dispatched":false}), None)
            }
            Ok(_) => (Value::Null, Some(editor::TransportStage::ReplyUnbound)),
            Err(f) => (Value::Null, Some(f.stage)),
        };
        let receipt = record(&self.plan_id, &intent, &r, stage);
        lease.finish(&receipt)?;
        Ok(receipt)
    }
}

mod receipt;
pub(crate) use receipt::consistent;
use receipt::record;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeat_requires_a_later_live_capture_of_the_same_page_source_and_full_projection() {
        let h = "a".repeat(64);
        let raw = json!({"project":"demo","project_id":"p","window_id":h,"board_id":"b","page_id":"q",
            "schematic_id":"s","tab_id":"schematic_tab","revision":h,"observation":{"scope":"project_or_parent_netlist","omitted":0,
              "parts":[],"detached":[],"native_digest":h,"pads_part_table":null,"opaque_part_entries":0}});
        let parse = |v: Value| serde_json::from_value::<Captured>(v).unwrap();
        let first = parse(raw.clone());
        assert!(repeat_matches(&first, &first, 10, 11, 20).unwrap());
        assert!(!repeat_matches(&first, &first, 10, 10, 20).unwrap());
        assert!(!repeat_matches(&first, &first, 10, 20, 20).unwrap());
        let mut old = raw.clone();
        old.as_object_mut().unwrap().remove("tab_id");
        let old = parse(old);
        assert!(!repeat_matches(&old, &old, 10, 11, 20).unwrap());
        let mut empty = raw.clone();
        empty["tab_id"] = json!(" ");
        let empty = parse(empty);
        assert!(!repeat_matches(&empty, &empty, 10, 11, 20).unwrap());
        for key in [
            "project_id",
            "board_id",
            "tab_id",
            "window_id",
            "schematic_id",
            "page_id",
            "revision",
        ] {
            let mut other = raw.clone();
            other[key] = json!("different");
            assert!(!repeat_matches(&first, &parse(other), 10, 11, 20).unwrap());
        }
        let mut other = raw;
        other["observation"]["native_digest"] = json!("b".repeat(64));
        assert!(!repeat_matches(&first, &parse(other), 10, 11, 20).unwrap());
    }
}
