//! Read-only comparison of the same schematic capture against two complete PCB projections.
use super::*;
use crate::{
    edit::{document_revision, epoch},
    editor::Info,
    state::board_reviews as baselines,
};
use std::collections::BTreeMap;

mod targets;
#[cfg(test)]
mod tests;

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
    "\nconst readReviewObservation=async()=>{\n",
    include_str!("../editor/board_compare_pcb.js"),
    "\n};\n",
    include_str!("../editor/board_eco_review.js")
);

const MISMATCH: Problem = Problem {
    code: "eco_baseline_changed",
    message: "The window, schematic capture, board membership, PCB tab or expected snapshot changed. Check the intended targets and start a new baseline if necessary.",
};
const EXPIRED: Problem = Problem {
    code: "eco_review_expired",
    message: "The schematic capture or ECO baseline has expired. Capture a new schematic and start a new baseline.",
};
const LARGE: Problem = Problem {
    code: "eco_review_size",
    message: "The complete change evidence exceeds the bounded review size. Use board.compare_netlist view=changes for paged inspection.",
};

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct EcoReview {
    #[serde(flatten)]
    board: Board,
    /// Exact active PCB UUID on this logical board.
    pcb_id: String,
    /// Still-live board.capture_schematic ID in this window and project.
    capture_id: String,
    /// Omit once to record a local baseline. Supply that exact ID on every comparison and continuation.
    #[serde(skip_serializing_if = "Option::is_none")]
    baseline_id: Option<String>,
    /// The current review snapshot_id, required with a positive offset. Omit to start a fresh comparison.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_snapshot: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Baseline {
    version: u8,
    capture_id: String,
    pcb_id: String,
    tab_id: String,
    tree_digest: String,
    revision: String,
    guard: String,
    snapshot_id: String,
    pub(crate) observed_at: u64,
    pub(crate) expires: u64,
    projection: Observation,
}
impl Baseline {
    pub(crate) fn valid(&self) -> bool {
        self.version == 1
            && exact(&self.pcb_id)
            && exact(&self.tab_id)
            && cache::token(&self.capture_id)
            && self.observed_at < self.expires
            && self.expires - self.observed_at <= cache::TTL
            && [
                &self.tree_digest,
                &self.revision,
                &self.guard,
                &self.snapshot_id,
            ]
            .iter()
            .all(|s| digest(s))
            && self.projection.valid(true)
    }
    fn matches(&self, live: &Baseline) -> bool {
        self.capture_id == live.capture_id
            && self.expires == live.expires
            && self.pcb_id == live.pcb_id
            && self.tab_id == live.tab_id
            && self.tree_digest == live.tree_digest
    }
}

// A continuation must also identify the old side of the comparison. Two
// different baselines can be compared against an identical current board.
fn page_snapshot(id: &str, observation: &str) -> String {
    sha256(format!("eco-review-page-v1:{id}:{observation}").as_bytes())
}

struct Reading {
    saved: Captured,
    baseline_id: Option<String>,
    baseline: Option<Baseline>,
    live: Baseline,
    issued: u64,
    info: Info,
    parent_count: u64,
    source: Option<String>,
}

impl EcoReview {
    async fn observe(&self, need_source: bool) -> Result<Reading, Problem> {
        self.paging.check()?;
        if !exact(&self.pcb_id)
            || !cache::token(&self.capture_id)
            || self
                .expected_snapshot
                .as_deref()
                .is_some_and(|s| !digest(s))
            || (self.paging.offset > 0 && self.expected_snapshot.is_none())
            || (self.baseline_id.is_none() && (need_source || self.expected_snapshot.is_some()))
            || (need_source && self.paging.offset > 0)
        {
            return Err(invalid(
                "Use a live capture and an exact active PCB. Create a baseline at offset zero; continue with its baseline_id and the returned snapshot_id.",
            ));
        }
        let mut target = self.board.target()?;
        let (saved, issued, expires) = cache::load(&self.capture_id)?;
        if saved.project != self.board.project
            || saved.project_id != self.board.project_id
            || saved.board_id != self.board.board_id
            || target
                .window_id
                .as_ref()
                .is_some_and(|w| w != &saved.window_id)
        {
            return Err(MISMATCH);
        }
        target.window_id = Some(saved.window_id.clone());
        let baseline = self
            .baseline_id
            .as_deref()
            .map(baselines::load)
            .transpose()?;
        let expected = self
            .baseline_id
            .as_deref()
            .zip(self.expected_snapshot.as_deref());
        let stale = |reading: &Baseline| {
            expected.is_some_and(|(id, s)| s != page_snapshot(id, &reading.snapshot_id))
        };
        if baseline.as_ref().is_some_and(|b| {
            b.capture_id != self.capture_id
                || b.pcb_id != self.pcb_id
                || b.expires != expires
                || b.observed_at < issued
                || need_source && stale(b)
        }) {
            return Err(MISMATCH);
        }
        let input = json!({"board_id":saved.board_id,"schematic_id":saved.schematic_id,"page_id":saved.page_id,
            "check_project_footprints":saved.observation.project_definitions_requested,
            "pcb_id":self.pcb_id,"include_footprints":true,"include_pad_assignments":true,"need_source":need_source});
        let (info, mut row) = editor::query(&target, SCRIPT, input).await?;
        if info.window_id() != saved.window_id {
            return Err(editor::CHANGED);
        }
        let (revision, projection) = unpack(
            &mut row,
            &saved.board_id,
            &saved.schematic_id,
            &saved.page_id,
            Some(&self.pcb_id),
        )?;
        if projection.project_definitions_requested
            != saved.observation.project_definitions_requested
        {
            return Err(INVALID_REPLY);
        }
        let tab_id = row["tab_id"]
            .as_str()
            .filter(|x| exact(x))
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let guard = row["guard"]
            .as_str()
            .filter(|x| digest(x))
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let tree_digest = row["tree_digest"]
            .as_str()
            .filter(|x| digest(x))
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let parent_count = row["parent_count"]
            .as_u64()
            .filter(|n| (1..=8192).contains(n))
            .ok_or(INVALID_REPLY)?;
        let snapshot_id = sha256(
            &serde_json::to_vec(&(
                "eco-review-v1",
                crate::VERSION,
                &self.capture_id,
                &self.pcb_id,
                &tab_id,
                &tree_digest,
                &revision,
                &guard,
                &projection,
            ))
            .map_err(|_| INVALID_REPLY)?,
        );
        let observed_at = epoch()?;
        if observed_at < issued || observed_at >= expires {
            return Err(EXPIRED);
        }
        let live = Baseline {
            version: 1,
            capture_id: self.capture_id.clone(),
            pcb_id: self.pcb_id.clone(),
            tab_id,
            tree_digest,
            revision,
            guard,
            snapshot_id,
            observed_at,
            expires,
            projection,
        };
        if stale(&live)
            || baseline.as_ref().is_some_and(|b| {
                !b.matches(&live)
                    || b.observed_at > observed_at
                    || need_source && b.snapshot_id != live.snapshot_id
            })
        {
            return Err(MISMATCH);
        }
        let source = if need_source {
            let Value::String(s) = row["source"].take() else {
                return Err(INVALID_REPLY);
            };
            Some(s)
        } else {
            None
        };
        Ok(Reading {
            saved,
            baseline_id: self.baseline_id.clone(),
            baseline,
            live,
            issued,
            info,
            parent_count,
            source,
        })
    }
    fn report(&self, schematic: &Observation, pcb: &Observation) -> Result<Value, Problem> {
        // Compute decisions across the full board before paging. Reject an oversized
        // inventory rather than presenting a truncated prefix as a full comparison.
        let mut q = Compare {
            board: Board {
                project: self.board.project.clone(),
                project_id: self.board.project_id.clone(),
                board_id: self.board.board_id.clone(),
                window_id: self.board.window_id.clone(),
            },
            pcb_id: self.pcb_id.clone(),
            capture_id: self.capture_id.clone(),
            view: View::Changes,
            designator: None,
            net: None,
            change_category: None,
            change_status: None,
            expected_snapshot: None,
            paging: Paging {
                offset: 0,
                limit: 0,
            },
        };
        let count = changes::render(schematic, pcb, &q)["total"]
            .as_u64()
            .ok_or(INVALID_REPLY)?;
        if count > 8192 {
            return Err(LARGE);
        }
        q.paging.limit = count as u32;
        let result = changes::render(schematic, pcb, &q);
        if result["items"]
            .as_array()
            .is_none_or(|v| v.len() != count as usize)
        {
            return Err(INVALID_REPLY);
        }
        Ok(result)
    }
}

fn overview(report: &Value) -> Value {
    json!({"total":report["total"],"categories":report["unfiltered_category_counts"],
      "statuses":report["unfiltered_status_counts"],"change_scope":report["change_scope"]})
}

#[derive(Default, Serialize)]
struct Totals {
    remaining: usize,
    added: usize,
    disappeared: usize,
}

// Compare complete evidence, not just the designator or the network. Ambiguous,
// duplicate and sampled rows retain their multiplicity and uncertainty.
fn difference(
    old: &mut Value,
    current: &mut Value,
    paging: &Paging,
    mut targets: Option<targets::Index<'_>>,
) -> Result<(Totals, Value), Problem> {
    let mut counts = BTreeMap::<String, ([usize; 2], Option<Value>)>::new();
    let mut used = 0usize;
    for (index, report) in [old, current].into_iter().enumerate() {
        let Value::Array(items) = report["items"].take() else {
            return Err(INVALID_REPLY);
        };
        for row in items {
            let key = serde_json::to_string(&row).map_err(|_| INVALID_REPLY)?;
            used += key.len();
            if used > 24 * 1024 * 1024 {
                return Err(LARGE);
            }
            let (multiplicity, target) = counts.entry(key).or_default();
            multiplicity[index] += 1;
            // Count once per original candidate before paging. The observed
            // target is not part of the serialized row used for transitions.
            if index == 0
                && row["category"] == "candidate"
                && let Some(index) = targets.as_mut()
            {
                *target = Some(index.observe(&row));
            }
        }
    }
    let mut totals = Totals::default();
    let mut items = Vec::new();
    let mut total = 0usize;
    let mut page_bytes = 0usize;
    for (row, ([start, now], target)) in counts {
        let stable = start.min(now);
        totals.remaining += stable;
        totals.added += now - stable;
        totals.disappeared += start - stable;
        for (transition, n) in [
            ("remaining", stable),
            ("added", now - stable),
            ("disappeared", start - stable),
        ] {
            for _ in 0..n {
                if total >= paging.offset as usize && items.len() < paging.limit as usize {
                    page_bytes += row.len() + 48;
                    let observation = target.as_ref().filter(|_| transition != "added");
                    if let Some(value) = observation {
                        page_bytes += value.to_string().len() + 24;
                    }
                    if page_bytes > 1024 * 1024 {
                        return Err(invalid(
                            "Review evidence on this page is too large. Lower limit and keep the same offset and snapshot.",
                        ));
                    }
                    let mut item: Value = serde_json::from_str(&row).map_err(|_| INVALID_REPLY)?;
                    item["transition"] = json!(transition);
                    if let Some(value) = observation {
                        item["target_observation"] = value.clone();
                    }
                    items.push(item);
                }
                total += 1;
            }
        }
    }
    let end = paging.offset as usize + items.len();
    Ok((
        totals,
        json!({"total":total,"offset":paging.offset,"next_offset":(end<total).then_some(end),"items":items,
            "target_observations":targets.map(|t| t.totals)}),
    ))
}

// New components have no PCB peers, so they never enter the paired terminal
// comparison. Inspect only the exact addition candidates of the full report,
// before the baseline difference is computed or paginated.
#[derive(Default, Serialize)]
struct NewComponentTerminals {
    candidates: usize,
    unverified_components: usize,
    missing_inventories: usize,
    empty_inventories: usize,
    pin_observations: usize,
    invalid_numbers: usize,
    duplicate_number_rows: usize,
    unknown_nets: usize,
    explicit_unassigned: usize,
}

fn new_component_terminals(s: &Observation, report: &Value) -> NewComponentTerminals {
    use std::collections::BTreeSet;
    let mut counts = NewComponentTerminals::default();
    let status = json!(changes::ChangeStatus::ComponentAddCandidate);
    let mut additions = BTreeSet::new();
    for row in report["items"].as_array().into_iter().flatten() {
        if row["status"] == status {
            counts.candidates += 1;
            if let Some(uid) = row["schematic_unique_id"].as_str() {
                additions.insert(uid);
            }
        }
    }
    counts.unverified_components = counts.candidates;
    for part in &s.parts {
        if !part
            .unique_id
            .as_deref()
            .is_some_and(|uid| additions.remove(uid))
        {
            continue;
        }
        if !part.pins_known {
            counts.missing_inventories += 1;
            continue;
        }
        if part.pins.is_empty() {
            // An empty list alone cannot identify an intentionally pinless part.
            counts.empty_inventories += 1;
            continue;
        }
        let mut numbers = BTreeSet::new();
        let mut complete = true;
        counts.pin_observations += part.pins.len();
        for pin in &part.pins {
            match pin.number.as_deref() {
                Some(n) if exact(n) && n.trim() == n => {
                    if !numbers.insert(n) {
                        counts.duplicate_number_rows += 1;
                        complete = false;
                    }
                }
                _ => {
                    counts.invalid_numbers += 1;
                    complete = false;
                }
            }
            match pin.net.as_deref() {
                Some("") => counts.explicit_unassigned += 1,
                Some(net) if exact(net) => {}
                _ => {
                    counts.unknown_nets += 1;
                    complete = false;
                }
            }
        }
        if complete {
            counts.unverified_components -= 1;
        }
    }
    counts
}

fn evidence_summary(saved: &Captured, live: &Baseline, parents: u64, report: &Value) -> Value {
    let scope = &report["change_scope"];
    let s = &saved.observation;
    let b = &live.projection;
    let unresolved = |field: &str| {
        report["unfiltered_category_counts"][field]
            .as_u64()
            .unwrap_or(0)
    };
    let mut gaps = Vec::new();
    let additions = new_component_terminals(s, report);
    if s.parts.is_empty() {
        gaps.push("schematic_inventory_empty");
    }
    if additions.unverified_components != 0 {
        gaps.push("new_component_terminals_unverified");
    }
    if parents != 1 {
        gaps.push("multiple_parent_schematics");
    }
    match s.scope {
        Scope::ProjectOrParentNetlist => {}
        Scope::SinglePageParentInventoryVerified => gaps.push("schematic_inventory_only"),
        _ => gaps.push("schematic_subset"),
    }
    if s.omitted != 0 {
        gaps.push("schematic_omitted");
    }
    if b.pads_part_table != Some(true) {
        gaps.push("pads_part_table_unavailable");
    }
    if b.opaque_part_entries != 0 {
        gaps.push("opaque_pads_entries");
    }
    if unresolved("ambiguous") > 0 {
        gaps.push("ambiguous_rows");
    }
    if unresolved("unknown") > 0 {
        gaps.push("unknown_rows");
    }
    if s.parts.iter().chain(&b.parts).any(|p| !p.pins_known) {
        gaps.push("terminal_inventory_missing");
    }
    if s.parts
        .iter()
        .chain(&b.parts)
        .any(|p| p.footprint.is_none())
    {
        gaps.push("footprint_reference_missing");
    }
    if s.parts.iter().chain(&b.parts).any(|p| {
        p.identity_conflict
            || p.unique_id.as_deref().is_none_or(|id| !exact(id))
            || p.designator.as_deref().is_none_or(|id| !exact(id))
    }) || s.parts.iter().any(|p| p.uid_in_netlist != Some(true))
        || b.parts
            .iter()
            .any(|p| p.source_reference_agrees != Some(true))
    {
        gaps.push("part_identity_unverified");
    }
    json!({"total":report["total"],"categories":report["unfiltered_category_counts"],
        "statuses":report["unfiltered_status_counts"],"change_scope":scope,
        "parent_count":parents,"schematic_coverage":s.counts(),"pcb_coverage":b.counts(),
        "new_component_terminals":additions,
        "gaps":gaps,"schematic_live_verified":false,"electrical_verified":false,
        "simultaneous":false,"routed_copper_compared":false,"native_change_set_verified":false})
}
fn check_time(from: u64, expires: u64) -> Result<(), Problem> {
    let now = epoch()?;
    if now < from || now >= expires {
        Err(EXPIRED)
    } else {
        Ok(())
    }
}

impl Action for EcoReview {
    async fn run(self) -> Outcome {
        let current = self.observe(false).await?;
        let live = &current.live;
        let s = &current.saved;
        let mut report = self.report(&s.observation, &live.projection)?;
        let summary = evidence_summary(s, live, current.parent_count, &report);
        let old = current.baseline.as_ref().unwrap_or(live);
        let same = old.snapshot_id == live.snapshot_id;
        let mut before = if same {
            report.clone()
        } else {
            self.report(&s.observation, &old.projection)?
        };
        let previous = overview(&before);
        // Establishing a baseline is a single observation, not a recheck.
        let targets = current
            .baseline
            .as_ref()
            .map(|_| targets::Index::new(&s.observation, &live.projection));
        let (transitions, mut page) = difference(&mut before, &mut report, &self.paging, targets)?;
        page["transitions"] = json!(transitions);
        report = page;
        let id = match &current.baseline_id {
            Some(v) => v.clone(),
            None => baselines::store(live)?,
        };
        check_time(live.observed_at, live.expires)?;
        let mut reply = json!({"editor":current.info,"board_id":s.board_id,"pcb_id":live.pcb_id,
            "tab_id":live.tab_id,"schematic_id":s.schematic_id,"page_id":s.page_id,"capture_id":live.capture_id,"baseline_id":id,
            "baseline_created":current.baseline.is_none(),"captured_at":current.issued,"expires_at":live.expires,
            "baseline_at":old.observed_at,"observed_at":live.observed_at,
            "baseline_snapshot_id":page_snapshot(&id,&old.snapshot_id),"snapshot_id":page_snapshot(&id,&live.snapshot_id),
            "schematic_revision":s.revision,"baseline_pcb_revision":old.revision,"pcb_revision":live.revision,
            "pcb_source_changed":old.revision!=live.revision,"observation_changed":!same,
            "baseline_summary":previous,"summary":summary,"applied":false,"saved":false,
            "resolution_verified":false,"schematic_live_verified":false,"simultaneous":false,
            "scope":"Change evidence against one earlier schematic capture. A disappeared row may reflect weaker evidence or changed identity; it does not prove resolution, routing, native import, persistence or electrical correctness."});
        reply
            .as_object_mut()
            .ok_or(INVALID_REPLY)?
            .append(report.as_object_mut().ok_or(INVALID_REPLY)?);
        Ok(reply)
    }
}

/// Strict dispatch precondition. Never create a baseline, infer confirmation or open a dialog here.
pub(crate) struct Verified {
    pub info: Info,
    pub summary: Value,
    pub snapshot_id: String,
    pub capture_id: String,
    pub schematic_id: String,
    pub page_id: String,
    pub pcb_id: String,
    pub tab_id: String,
    pub board_id: String,
    pub captured_at: u64,
    pub baseline_at: u64,
    pub expires_at: u64,
    pub source: String,
    pub guard: Value,
    pub revision: String,
    pub pcb_revision: String,
    pub baseline_id: String,
}

pub(crate) async fn verify(input: &EcoReview) -> Result<Verified, Problem> {
    let reading = input.observe(true).await?;
    let baseline_at = reading.baseline.as_ref().ok_or(MISMATCH)?.observed_at;
    let live = reading.live;
    let saved = reading.saved;
    let report = input.report(&saved.observation, &live.projection)?;
    let summary = evidence_summary(&saved, &live, reading.parent_count, &report);
    let source = reading.source.ok_or(INVALID_REPLY)?;
    let revision = document_revision(&source, &live.pcb_id, "PCB")?;
    check_time(live.observed_at, live.expires)?;
    Ok(Verified {
        info: reading.info,
        summary,
        snapshot_id: page_snapshot(
            reading.baseline_id.as_deref().ok_or(MISMATCH)?,
            &live.snapshot_id,
        ),
        capture_id: live.capture_id,
        schematic_id: saved.schematic_id,
        page_id: saved.page_id,
        pcb_id: live.pcb_id,
        tab_id: live.tab_id,
        board_id: saved.board_id,
        captured_at: reading.issued,
        baseline_at,
        expires_at: live.expires,
        source,
        guard: json!(live.guard),
        revision,
        pcb_revision: live.revision,
        baseline_id: reading.baseline_id.ok_or(MISMATCH)?,
    })
}
