//! Read-only interpretation of two bounded observations. Identity collisions stay grouped.
use super::{
    AssignmentStatus, ChangeCategory, Compare, Footprint, Kind, Observation, Part, Pin, Scope,
    exact,
};
use rmcp::schemars;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

// The editor projects the typed item's owner as a bounded ID. Only its digest
// is kept in the capture; a restored capture already contains that digest.
pub(super) fn owner_digest<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    let value = Option::<Value>::deserialize(d)?;
    match value {
        None => Ok(None),
        Some(Value::String(hash)) if super::digest(&hash) => Ok(Some(hash)),
        Some(Value::Object(fields)) if fields.len() == 1 => {
            let id = fields
                .get("reported_id")
                .and_then(Value::as_str)
                .filter(|s| {
                    (1..=128).contains(&s.len())
                        && s.bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
                });
            id.map(|s| Some(super::sha256(s.as_bytes())))
                .ok_or_else(|| serde::de::Error::custom("invalid footprint metadata owner"))
        }
        _ => Err(serde::de::Error::custom(
            "invalid footprint metadata evidence",
        )),
    }
}

fn public_footprint(fp: Option<&Footprint>) -> Value {
    let Some(fp) = fp else {
        return Value::Null;
    };
    let mut value = json!({"id":fp.id,"library_id":fp.library_id});
    if let Some(verified) = fp.project_reference_verified {
        value["project_reference_verified"] = json!(verified);
    }
    value
}

#[derive(Serialize)]
struct AliasEvidence {
    same_asset_id: bool,
    project_marker_side: &'static str,
    metadata_state: &'static str,
    metadata_observations: Option<u8>,
    project_definition_state: &'static str,
    association_verified: bool,
}

#[derive(Serialize)]
struct AliasSummary {
    pairs: usize,
    same_asset_id: usize,
    project_marker_side: BTreeMap<&'static str, usize>,
    metadata_state: BTreeMap<&'static str, usize>,
    project_definition_state: BTreeMap<&'static str, usize>,
}

impl Default for AliasSummary {
    fn default() -> Self {
        Self {
            pairs: 0,
            same_asset_id: 0,
            project_definition_state: BTreeMap::from([
                ("matches", 0),
                ("differs", 0),
                ("not_compared", 0),
            ]),
            project_marker_side: BTreeMap::from([("schematic", 0), ("pcb", 0), ("neither", 0)]),
            metadata_state: BTreeMap::from([
                ("matches_other_reference", 0),
                ("owner_differs", 0),
                ("unverified", 0),
                ("not_applicable", 0),
            ]),
        }
    }
}

impl AliasSummary {
    fn observe(&mut self, sch: &Footprint, pcb: &Footprint) -> AliasEvidence {
        let same_asset_id = sch.id == pcb.id;
        let (side, pair) = if sch.library_id == "project" {
            ("schematic", Some((sch, pcb)))
        } else if pcb.library_id == "project" {
            ("pcb", Some((pcb, sch)))
        } else {
            ("neither", None)
        };
        let (state, observations) = match pair.filter(|_| same_asset_id) {
            None => ("not_applicable", None),
            Some((alias, other)) => match &alias.project_metadata_owner_sha256 {
                None => ("unverified", None),
                Some(owner) if *owner == super::sha256(other.library_id.as_bytes()) => {
                    ("matches_other_reference", Some(2))
                }
                Some(_) => ("owner_differs", Some(2)),
            },
        };
        let project_definition_state = match sch
            .project_definition_sha256
            .as_ref()
            .zip(pcb.project_definition_sha256.as_ref())
            .filter(|_| same_asset_id)
        {
            Some((a, b)) if a == b => "matches",
            Some(_) => "differs",
            None => "not_compared",
        };
        self.pairs += 1;
        self.same_asset_id += usize::from(same_asset_id);
        *self.project_marker_side.entry(side).or_default() += 1;
        *self.metadata_state.entry(state).or_default() += 1;
        *self
            .project_definition_state
            .entry(project_definition_state)
            .or_default() += 1;
        AliasEvidence {
            same_asset_id,
            project_marker_side: side,
            metadata_state: state,
            metadata_observations: observations,
            project_definition_state,
            association_verified: false,
        }
    }
}

#[derive(Default)]
struct Owners<'a> {
    sch: Vec<&'a Part>,
    pcb: Vec<&'a Part>,
}
fn named(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| exact(s))
}

// Union by either exact identifier so crossed refs, repeated UIDs and
// multi-unit aliases form one ambiguous group, never several proposed edits.
fn groups<'a>(s: &'a Observation, b: &'a Observation) -> Vec<Owners<'a>> {
    fn root(par: &mut [usize], mut i: usize) -> usize {
        while i != par[i] {
            par[i] = par[par[i]];
            i = par[i];
        }
        i
    }
    let n = s.parts.len() + b.parts.len();
    let mut par: Vec<_> = (0..n).collect();
    let mut seen = BTreeMap::new();
    for (i, p) in s.parts.iter().chain(&b.parts).enumerate() {
        for (role, field) in [(0, &p.unique_id), (1, &p.designator)] {
            if let Some(k) = named(field)
                && let Some(old) = seen.insert((role, k), i)
            {
                let a = root(&mut par, i);
                let b = root(&mut par, old);
                par[a.max(b)] = a.min(b);
            }
        }
    }
    let mut out: BTreeMap<usize, Owners> = BTreeMap::new();
    for (i, p) in s.parts.iter().chain(&b.parts).enumerate() {
        let g = out.entry(root(&mut par, i)).or_default();
        if i < s.parts.len() {
            g.sch.push(p);
        } else {
            g.pcb.push(p);
        }
    }
    out.into_values().collect()
}
fn one<'a>(parts: &[&'a Part]) -> Option<&'a Part> {
    match parts {
        [p] => Some(p),
        _ => None,
    }
}
// One vocabulary for the request schema, row status and unfiltered counts.
#[derive(
    Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub(super) enum ChangeStatus {
    ComponentAddCandidate,
    ComponentExtraCandidate,
    ReferenceChangeCandidate,
    FootprintReferenceChangeCandidate,
    PinNetChangeCandidate,
    PartScopeIncomplete,
    ComponentIdentityAmbiguous,
    ReferenceMatchesDifferentUids,
    UidPairUnverified,
    ComponentAbsenceUnverified,
    ReferenceUnverified,
    FootprintNamespaceDiffers,
    FootprintOwnerUnverified,
    FootprintUnobserved,
    PcbPadAssignmentConflict,
    PcbPadAssignmentUnverified,
    PinInventoryIncomplete,
    PinNumberAmbiguous,
    PinChangeUnverified,
    PinOrPlacedPadUnobserved,
    PinNetUnknown,
    PcbDeclarationUnverified,
    PcbNetEvidenceConflict,
    UnassociatedPcbEvidence,
}

struct Report<'a> {
    q: &'a Compare,
    items: Vec<Value>,
    total: usize,
    counts: BTreeMap<ChangeStatus, usize>,
    categories: BTreeMap<&'static str, usize>,
}
struct Subject<'a> {
    sch_ref: Option<&'a str>,
    pcb_ref: Option<&'a str>,
    sch_uid: Option<&'a str>,
    pcb_uid: Option<&'a str>,
    ref_matches: bool,
}
impl<'a> Subject<'a> {
    fn from(g: &Owners<'a>, filter: Option<&str>) -> Self {
        let s = one(&g.sch);
        let b = one(&g.pcb);
        Self {
            sch_ref: s.and_then(|p| named(&p.designator)),
            pcb_ref: b.and_then(|p| named(&p.designator)),
            sch_uid: s.and_then(|p| named(&p.unique_id)),
            pcb_uid: b.and_then(|p| named(&p.unique_id)),
            ref_matches: filter.is_none_or(|f| {
                g.sch
                    .iter()
                    .chain(&g.pcb)
                    .any(|p| named(&p.designator) == Some(f))
            }),
        }
    }
}
// Only terminal-level rows can carry a pin number or match a net filter.
enum RowKind<'a> {
    Coverage,
    Component,
    Terminal(Option<&'a str>, bool),
    PcbObservation(Option<&'a str>, bool),
}

impl Report<'_> {
    fn row(
        &mut self,
        id: &Subject,
        kind: RowKind<'_>,
        category: &'static str,
        status: ChangeStatus,
        fields: impl FnOnce() -> (Value, Value, Value),
    ) {
        let (kind, num, net_match) = match kind {
            RowKind::Coverage => ("coverage", None, false),
            RowKind::Component => ("component", None, false),
            RowKind::Terminal(number, hit) => ("terminal", number, hit),
            RowKind::PcbObservation(number, hit) => ("pcb_observation", number, hit),
        };
        *self.counts.entry(status).or_default() += 1;
        *self.categories.entry(category).or_default() += 1;
        let category_match = match self.q.change_category {
            None => true,
            Some(ChangeCategory::Candidate) => category == "candidate",
            Some(ChangeCategory::Unknown) => category == "unknown",
            Some(ChangeCategory::Ambiguous) => category == "ambiguous",
        };
        if !category_match
            || self.q.change_status.is_some_and(|filter| filter != status)
            || !id.ref_matches
            || self.q.net.is_some() && !net_match
        {
            return;
        }
        if self.total >= self.q.paging.offset as usize
            && self.items.len() < self.q.paging.limit as usize
        {
            let (schematic, pcb, evidence) = fields();
            self.items.push(json!({"kind":kind,"category":category,"status":status,"number":num,
                "schematic_designator":id.sch_ref,"pcb_designator":id.pcb_ref,"schematic_unique_id":id.sch_uid,"pcb_unique_id":id.pcb_uid,
                "schematic_value":schematic,"pcb_value":pcb,"evidence":evidence}));
        }
        self.total += 1;
    }
}
fn references(ps: &[&Part]) -> Value {
    json!({"count":ps.len(),"examples":ps.iter().take(4).map(|p|json!({"unique_id":p.unique_id,"designator":p.designator})).collect::<Vec<_>>(),
        "examples_omitted":ps.len().saturating_sub(4)})
}
fn net(p: &Pin) -> Option<&str> {
    p.net
        .as_deref()
        .filter(|v| v.is_empty() || !v.trim().is_empty())
}
fn sampled(ps: &[&Pin]) -> Value {
    let nets: BTreeSet<_> = ps.iter().filter_map(|p| net(p)).collect();
    json!({"count":ps.len(),"null_or_unknown_nets":ps.iter().filter(|p|net(p).is_none()).count(),
        "nets":nets.iter().take(4).collect::<Vec<_>>(),"other_net_names":nets.len().saturating_sub(4)})
}
// Count the same decisions that produce the change rows, including agreements
// that do not produce a row. A number group is local to a single paired UID.
#[derive(Default, serde::Serialize)]
struct TerminalEvidence {
    number_groups: usize,
    paired_terminals: usize,
    net_agree: usize,
    net_differ: usize,
    unverified: usize,
    both_empty: usize,
    unknown_number_observations: usize,
    incomplete_inventories: usize,
}
impl TerminalEvidence {
    fn add(&mut self, part: &Self) {
        self.number_groups += part.number_groups;
        self.paired_terminals += part.paired_terminals;
        self.net_agree += part.net_agree;
        self.net_differ += part.net_differ;
        self.unverified += part.unverified;
        self.both_empty += part.both_empty;
        self.unknown_number_observations += part.unknown_number_observations;
        self.incomplete_inventories += part.incomplete_inventories;
    }
}
fn terminals(
    out: &mut Report,
    id: &Subject,
    s: &Part,
    b: &Part,
    opaque_pads: bool,
) -> TerminalEvidence {
    let mut numbers: BTreeMap<&str, [Vec<&Pin>; 3]> = BTreeMap::new();
    let mut unknown = [0usize; 3];
    let mut unknown_filter = false;
    for p in s.pins.iter().chain(&b.pins) {
        let side = match p.kind {
            Kind::SchematicPin => 0,
            Kind::PhysicalPad => 1,
            Kind::PadsTerminal => 2,
            Kind::UnnumberedComponentHole => continue,
        };
        if let Some(n) = named(&p.number) {
            numbers.entry(n).or_default()[side].push(p);
        } else {
            unknown[side] += 1;
            unknown_filter |= out.q.net.as_deref().is_some_and(|v| net(p) == Some(v));
        }
    }
    let incomplete =
        !s.pins_known || !b.pins_known || unknown.iter().any(|n| *n != 0) || opaque_pads;
    let mut summary = TerminalEvidence {
        number_groups: numbers.len(),
        unknown_number_observations: unknown.iter().sum(),
        incomplete_inventories: usize::from(incomplete),
        ..TerminalEvidence::default()
    };
    if incomplete {
        out.row(id,RowKind::Terminal(None,unknown_filter),"unknown",ChangeStatus::PinInventoryIncomplete,||
            (Value::Null,Value::Null,json!({"schematic_inventory":s.pins_known,"pcb_inventory":b.pins_known,
                "unnumbered_or_unknown":{"schematic":unknown[0],"physical":unknown[1],"pads":unknown[2]},"unassigned_declaration_evidence":opaque_pads})));
    }
    for (n, [sch, pads, decl]) in numbers {
        if sch.len() == 1 && pads.len() == 1 {
            summary.paired_terminals += 1;
        }
        let hits = out.q.net.as_deref().is_some_and(|v| {
            sch.iter().chain(&pads).chain(&decl).any(|p| {
                net(p) == Some(v)
                    || p.source_assignment.as_ref().and_then(|a| a.net.as_deref()) == Some(v)
            })
        });
        let first = |pins: &[&Pin]| pins.first().and_then(|p| net(p)).map(str::to_owned);
        let (expected, physical, declared) = (first(&sch), first(&pads), first(&decl));
        let both_empty = physical.as_deref() == Some("") && expected == physical;
        let assignment = match pads.as_slice() {
            [p] => p.source_assignment.as_ref(),
            _ => None,
        };
        let source = assignment.map(|a| a.status);
        let (cat, status) = if sch.len() > 1
            || pads.len() > 1
            || decl.len() > 1
            || source == Some(AssignmentStatus::Ambiguous)
        {
            ("ambiguous", ChangeStatus::PinNumberAmbiguous)
        } else if matches!(
            source,
            Some(
                AssignmentStatus::OwnerConflict
                    | AssignmentStatus::NumberConflict
                    | AssignmentStatus::NetConflict
            )
        ) {
            ("ambiguous", ChangeStatus::PcbPadAssignmentConflict)
        } else if incomplete {
            ("unknown", ChangeStatus::PinChangeUnverified)
        } else if sch.is_empty() || pads.is_empty() {
            ("unknown", ChangeStatus::PinOrPlacedPadUnobserved)
        } else if expected.is_none() || physical.is_none() {
            ("unknown", ChangeStatus::PinNetUnknown)
        } else if declared.is_some() && declared != physical {
            ("ambiguous", ChangeStatus::PcbNetEvidenceConflict)
        } else if source != Some(AssignmentStatus::Agrees) {
            ("unknown", ChangeStatus::PcbPadAssignmentUnverified)
        } else if declared.is_none() && (!decl.is_empty() || !both_empty) {
            ("unknown", ChangeStatus::PcbDeclarationUnverified)
        } else if expected == physical {
            summary.net_agree += 1;
            summary.both_empty += usize::from(both_empty);
            continue;
        } else {
            summary.net_differ += 1;
            ("candidate", ChangeStatus::PinNetChangeCandidate)
        };
        if cat != "candidate" {
            summary.unverified += 1;
        }
        out.row(id,RowKind::Terminal(Some(n),hits),cat,status,||(json!(expected),json!(physical),json!({
            "schematic_pins":sampled(&sch),"placed_pads":sampled(&pads),"pcb_declarations":sampled(&decl),
            "pad_assignment":assignment,"matched_by":"unique_id_and_exact_pin_number"})));
    }
    summary
}

pub(super) fn render(s: &Observation, b: &Observation, q: &Compare) -> Value {
    let mut out = Report {
        q,
        items: vec![],
        total: 0,
        counts: BTreeMap::new(),
        categories: BTreeMap::new(),
    };
    let subset = s.scope == Scope::LoadedParentUidSubset || s.omitted > 0;
    let uid_complete = |o: &Observation| {
        o.parts
            .iter()
            .all(|p| !p.identity_conflict && named(&p.unique_id).is_some())
    };
    let sch_complete =
        uid_complete(s) && s.parts.iter().all(|p| p.uid_in_netlist == Some(true)) && !subset;
    let pcb_complete = uid_complete(b);
    let global_opaque = b
        .detached
        .iter()
        .any(|d| d.reason == "opaque_terminal" && named(&d.designator).is_none());
    let uncertain_refs: BTreeSet<_> = b
        .detached
        .iter()
        .filter(|d| {
            matches!(
                d.reason.as_str(),
                "pad_owner_unverified"
                    | "opaque_terminal"
                    | "ambiguous_terminal_owner"
                    | "pads_part_ref_repeated"
                    | "placement_not_listed_in_part_table"
            )
        })
        .filter_map(|d| named(&d.designator))
        .collect();
    let empty = Owners::default();
    let scope = Subject::from(&empty, q.designator.as_deref());
    let subset_only =
        subset && s.omitted == 0 && b.opaque_part_entries == 0 && b.pads_part_table == Some(true);
    if subset || b.opaque_part_entries > 0 || b.pads_part_table != Some(true) {
        out.row(&scope,RowKind::Coverage,"unknown",ChangeStatus::PartScopeIncomplete,||(Value::Null,Value::Null,json!({
            "schematic_subset":subset,"schematic_omitted":s.omitted,"opaque_pads_part_entries":b.opaque_part_entries,
            "pads_part_table_present":b.pads_part_table,"subset_only":subset_only})));
    }
    let mut paired_components = 0usize;
    let mut terminal_evidence = TerminalEvidence::default();
    let mut footprint_alias = AliasSummary::default();
    for g in groups(s, b) {
        let id = Subject::from(&g, q.designator.as_deref());
        let collision = g.sch.len() > 1
            || g.pcb.len() > 1
            || g.sch.iter().chain(&g.pcb).any(|p| p.identity_conflict);
        let (a, z) = (one(&g.sch), one(&g.pcb));
        let direct_uid = a.is_some_and(|p| p.uid_in_netlist == Some(true));
        let pair = !collision
            && direct_uid
            && z.is_some()
            && id.sch_uid.is_some()
            && id.sch_uid == id.pcb_uid;
        if !pair {
            let (category, status) = if collision {
                ("ambiguous", ChangeStatus::ComponentIdentityAmbiguous)
            } else if a.is_some() && z.is_some() {
                if direct_uid
                    && id.sch_uid.is_some()
                    && id.pcb_uid.is_some()
                    && id.sch_uid != id.pcb_uid
                {
                    ("ambiguous", ChangeStatus::ReferenceMatchesDifferentUids)
                } else {
                    ("unknown", ChangeStatus::UidPairUnverified)
                }
            } else if direct_uid && id.sch_ref.is_some() && id.sch_uid.is_some() && pcb_complete {
                ("candidate", ChangeStatus::ComponentAddCandidate)
            } else if z.is_some() && id.pcb_ref.is_some() && id.pcb_uid.is_some() && sch_complete {
                ("candidate", ChangeStatus::ComponentExtraCandidate)
            } else {
                ("unknown", ChangeStatus::ComponentAbsenceUnverified)
            };
            out.row(&id,RowKind::Component,category,status,||(references(&g.sch),references(&g.pcb),json!({
                "opposite_uid_coverage_complete":if a.is_some()&&g.pcb.is_empty(){Some(pcb_complete)}
                    else if z.is_some()&&g.sch.is_empty(){Some(sch_complete)}else{None},
                "schematic_uid_in_netlist":a.and_then(|p|p.uid_in_netlist),
                "intended_pcb_population_verified":false})));
            continue;
        }
        let (a, z) = (a.unwrap(), z.unwrap());
        paired_components += 1;
        if id.sch_ref.is_none() || id.pcb_ref.is_none() || id.sch_ref != id.pcb_ref {
            let (cat, status) = if id.sch_ref.is_some()
                && id.pcb_ref.is_some()
                && z.source_reference_agrees == Some(true)
            {
                ("candidate", ChangeStatus::ReferenceChangeCandidate)
            } else {
                ("unknown", ChangeStatus::ReferenceUnverified)
            };
            out.row(&id,RowKind::Component,cat,status,||(json!(id.sch_ref),json!(id.pcb_ref),
                json!({"matched_by":"unique_id","pcb_source_reference_agrees":z.source_reference_agrees})));
        }
        let owners_proven = a
            .footprint
            .as_ref()
            .zip(z.footprint.as_ref())
            .is_some_and(|(a, b)| {
                a.project_reference_verified == Some(true)
                    && b.project_reference_verified == Some(true)
                    && a.library_id == b.library_id
            });
        let mut namespace_slot = None;
        if !owners_proven
            || a.footprint.as_ref().map(|f| &f.id) != z.footprint.as_ref().map(|f| &f.id)
        {
            let (cat, status) = match (&a.footprint, &z.footprint) {
                (Some(_), Some(_)) if owners_proven => {
                    ("candidate", ChangeStatus::FootprintReferenceChangeCandidate)
                }
                (Some(a), Some(b)) if a.library_id != b.library_id => {
                    ("unknown", ChangeStatus::FootprintNamespaceDiffers)
                }
                (Some(_), Some(_)) => ("unknown", ChangeStatus::FootprintOwnerUnverified),
                _ => ("unknown", ChangeStatus::FootprintUnobserved),
            };
            let alias = a
                .footprint
                .as_ref()
                .zip(z.footprint.as_ref())
                .filter(|(sch, pcb)| sch.library_id != pcb.library_id)
                .map(|(sch, pcb)| footprint_alias.observe(sch, pcb));
            let slot = out.items.len();
            out.row(&id, RowKind::Component, cat, status, || {
                let mut evidence = json!({"matched_by":"unique_id","geometry_compared":false});
                if let Some(alias) = alias {
                    evidence["footprint_alias"] = json!(alias);
                }
                (
                    public_footprint(a.footprint.as_ref()),
                    public_footprint(z.footprint.as_ref()),
                    evidence,
                )
            });
            if status == ChangeStatus::FootprintNamespaceDiffers && out.items.len() > slot {
                namespace_slot = Some(slot);
            }
        }
        let evidence = terminals(
            &mut out,
            &id,
            a,
            z,
            global_opaque || id.pcb_ref.is_none_or(|r| uncertain_refs.contains(r)),
        );
        terminal_evidence.add(&evidence);
        // Preserve row order and pagination; enrich only a visible namespace row.
        if let Some(slot) = namespace_slot {
            let row = &mut out.items[slot]["evidence"];
            row["same_designator"] = json!(id.sch_ref.zip(id.pcb_ref).map(|(x, y)| x == y));
            row["terminal_evidence"] = json!(evidence);
        }
    }
    for d in &b.detached {
        if matches!(d.reason.as_str(), "empty_signal" | "unnumbered_board_hole") {
            continue;
        }
        let id = Subject {
            sch_ref: None,
            sch_uid: None,
            pcb_uid: None,
            pcb_ref: named(&d.designator),
            ref_matches: q
                .designator
                .as_deref()
                .is_none_or(|v| named(&d.designator) == Some(v)),
        };
        let ambiguous = matches!(
            d.reason.as_str(),
            "ambiguous_terminal_owner" | "pads_part_ref_repeated"
        );
        out.row(
            &id,
            RowKind::PcbObservation(
                named(&d.number),
                q.net
                    .as_deref()
                    .is_some_and(|v| d.net.as_deref() == Some(v)),
            ),
            if ambiguous { "ambiguous" } else { "unknown" },
            ChangeStatus::UnassociatedPcbEvidence,
            || (Value::Null, json!(d.net), json!({"native_reason":d.reason})),
        );
    }
    let end = q.paging.offset as usize + out.items.len();
    let holes = b
        .parts
        .iter()
        .flat_map(|p| &p.pins)
        .filter(|p| p.kind == Kind::UnnumberedComponentHole)
        .count()
        + b.detached
            .iter()
            .filter(|p| p.reason == "unnumbered_board_hole")
            .count();
    json!({"total":out.total,"offset":q.paging.offset,"next_offset":(end<out.total).then_some(end),
        "items":out.items,"unfiltered_status_counts":out.counts,"unfiltered_category_counts":out.categories,
        "change_scope":{"direction":"schematic_to_pcb","applied":false,"saved":false,"executable":false,
            "schematic_subset":subset,"schematic_omitted":s.omitted,"pads_part_table_present":b.pads_part_table,
            "opaque_pads_part_entries":b.opaque_part_entries,"subset_only":subset_only,
            "paired_components":paired_components,"unpaired_schematic_components":s.parts.len()-paired_components,
            "unpaired_pcb_components":b.parts.len()-paired_components,"terminal_evidence":terminal_evidence,"footprint_alias":footprint_alias,
            "footprint_geometry_compared":false,"unnumbered_mounting_holes_excluded":holes,"routed_copper_compared":false}})
}
