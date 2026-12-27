use super::{Kind, Observation, Part, Pin, Scope, View};
use crate::paging::Paging;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
struct Index<'a> {
    refs: BTreeMap<&'a str, Vec<usize>>,
    uids: BTreeMap<&'a str, Vec<usize>>,
}
fn index(parts: &[Part]) -> Index<'_> {
    let mut out = Index::default();
    for (i, p) in parts.iter().enumerate() {
        if let Some(r) = p.designator.as_deref() {
            out.refs.entry(r).or_default().push(i);
        }
        if let Some(u) = p.unique_id.as_deref() {
            out.uids.entry(u).or_default().push(i);
        }
    }
    out
}
fn lookup<'a>(map: &'a BTreeMap<&str, Vec<usize>>, key: &Option<String>) -> &'a [usize] {
    key.as_deref()
        .and_then(|s| map.get(s))
        .map_or(&[], Vec::as_slice)
}
struct Report<'a> {
    view: View,
    designator: Option<&'a str>,
    net: Option<&'a str>,
    paging: &'a Paging,
    total: usize,
    items: Vec<Value>,
    counts: BTreeMap<&'static str, usize>,
}
impl Report<'_> {
    fn row(
        &mut self,
        kind: &str,
        status: &'static str,
        finding: bool,
        refs: [Option<&str>; 2],
        net_matches: bool,
        make: impl FnOnce() -> Value,
    ) {
        *self.counts.entry(status).or_default() += 1;
        if self.view == View::Findings && !finding
            || self.view == View::Components && kind != "component"
            || self.view == View::Terminals && kind == "component"
            || self.designator.is_some_and(|v| !refs.contains(&Some(v)))
            || self.net.is_some() && !net_matches
        {
            return;
        }
        if self.total >= self.paging.offset as usize
            && self.items.len() < self.paging.limit as usize
        {
            let mut row = make();
            row["kind"] = kind.into();
            row["status"] = status.into();
            row["finding"] = finding.into();
            row["schematic_designator"] = json!(refs[0]);
            row["pcb_designator"] = json!(refs[1]);
            self.items.push(row);
        }
        self.total += 1;
    }
}

fn measurements(pins: &[&Pin]) -> Value {
    let names: BTreeSet<_> = pins.iter().filter_map(|p| p.net.as_deref()).collect();
    json!({"count":pins.len(),"unknown_nets":pins.iter().filter(|p|p.net.is_none()).count(),
        "nets":names.iter().take(8).collect::<Vec<_>>(),"omitted_net_names":names.len().saturating_sub(8)})
}
fn unpaired_pins(out: &mut Report<'_>, p: &Part, schematic: bool) {
    let refs = if schematic {
        [p.designator.as_deref(), None]
    } else {
        [None, p.designator.as_deref()]
    };
    for pin in &p.pins {
        let hole = pin.kind == Kind::UnnumberedComponentHole;
        let status = if hole {
            "unnumbered_component_hole"
        } else {
            "terminal_owner_unpaired"
        };
        let net_matches = out.net.is_some() && out.net == pin.net.as_deref();
        out.row("terminal", status, !hole, refs, net_matches, || {
            json!({"origin":pin.kind,"number":pin.number,
            "net":pin.net,"owner_unique_id":p.unique_id})
        });
    }
}
fn compare_pins(out: &mut Report<'_>, s: &Part, b: &Part) {
    let refs = [s.designator.as_deref(), b.designator.as_deref()];
    let mut by_number: BTreeMap<&str, [Vec<&Pin>; 3]> = BTreeMap::new();
    for p in s.pins.iter().chain(&b.pins) {
        let origin = match p.kind {
            Kind::SchematicPin => 0,
            Kind::PadsTerminal => 1,
            _ => 2,
        };
        let Some(num) = p.number.as_deref().filter(|s| !s.trim().is_empty()) else {
            let status = if p.kind == Kind::UnnumberedComponentHole {
                "unnumbered_component_hole"
            } else if p.number.as_deref() == Some("") {
                "unnumbered_terminal"
            } else {
                "terminal_number_unknown"
            };
            let net_matches = out.net.is_some() && out.net == p.net.as_deref();
            out.row(
                "terminal",
                status,
                p.kind != Kind::UnnumberedComponentHole,
                refs,
                net_matches,
                || json!({"origin":p.kind,"number":p.number,"net":p.net}),
            );
            continue;
        };
        by_number.entry(num).or_default()[origin].push(p);
    }
    for (num, [schematic, declared, pads]) in by_number {
        let one = |v: &Vec<&Pin>| v.first().and_then(|p| p.net.as_deref()).map(str::to_owned);
        let (sn, dn, pn) = (one(&schematic), one(&declared), one(&pads));
        let status = if schematic.len() > 1 || declared.len() > 1 || pads.len() > 1 {
            "terminal_number_ambiguous"
        } else if !s.pins_known || !b.pins_known {
            "terminal_inventory_incomplete"
        } else if schematic.is_empty() {
            "number_not_observed_on_schematic"
        } else if pads.is_empty() {
            "no_placed_pad_observed"
        } else if sn.is_none() || pn.is_none() {
            "net_unknown"
        } else if declared.is_empty() && sn.as_deref() == Some("") && pn.as_deref() == Some("") {
            "no_named_net_observed"
        } else if declared.is_empty() {
            "no_pcb_declaration_observed"
        } else if dn.is_none() {
            "net_unknown"
        } else if dn != pn {
            "pcb_net_evidence_conflict"
        } else if sn != dn {
            "declared_net_differs"
        } else {
            "number_and_net_agree"
        };
        let matched = out.net.is_some_and(|n| {
            schematic
                .iter()
                .chain(&declared)
                .chain(&pads)
                .any(|p| p.net.as_deref() == Some(n))
        });
        out.row("terminal",status,!matches!(status,"no_named_net_observed"|"number_and_net_agree"),refs,matched,||json!({
            "number":num,"schematic":measurements(&schematic),"pcb_declarations":measurements(&declared),"placed_pads":measurements(&pads)
        }));
    }
}

pub(super) fn render(
    s: &Observation,
    b: &Observation,
    view: View,
    designator: Option<&str>,
    net: Option<&str>,
    paging: &Paging,
) -> Value {
    let si = index(&s.parts);
    let bi = index(&b.parts);
    let mut claimed = BTreeSet::new();
    let mut out = Report {
        view,
        designator,
        net,
        paging,
        total: 0,
        items: Vec::new(),
        counts: BTreeMap::new(),
    };
    for (i, p) in s.parts.iter().enumerate() {
        let rs = lookup(&si.refs, &p.designator);
        let rb = lookup(&bi.refs, &p.designator);
        let us = lookup(&si.uids, &p.unique_id);
        let ub = lookup(&bi.uids, &p.unique_id);
        let mut matched = None;
        let status = if p.identity_conflict {
            "schematic_identity_conflict"
        } else if us.len() > 1 || ub.len() > 1 || rs.len() > 1 || rb.len() > 1 {
            "identity_ambiguous"
        } else if ub
            .iter()
            .chain(rb)
            .any(|idx| b.parts[*idx].identity_conflict)
        {
            "identity_conflict"
        } else if let [idx] = ub {
            let other = &b.parts[*idx];
            // rb covers the schematic reference only. PADS uses the PCB's
            // current reference, which may be shared after a rename.
            if lookup(&bi.refs, &other.designator).len() > 1 {
                "identity_ambiguous"
            } else if !rb.is_empty() && rb != ub
                || lookup(&si.refs, &other.designator)
                    .first()
                    .is_some_and(|j| *j != i)
            {
                "identity_conflict"
            } else {
                matched = Some(*idx);
                if p.designator != other.designator {
                    "uid_matches_reference_differs"
                } else if p.designator.is_none() {
                    "uid_matches_reference_unknown"
                } else {
                    "uid_and_reference_agree"
                }
            }
        } else if let [idx] = rb {
            let other = &b.parts[*idx];
            if p.unique_id.is_some() && other.unique_id.is_some()
                || !lookup(&si.uids, &other.unique_id).is_empty()
            {
                "identity_conflict"
            } else {
                matched = Some(*idx);
                "reference_match_uid_unverified"
            }
        } else if p.unique_id.is_none() && p.designator.is_none() {
            "component_identity_unknown"
        } else {
            "component_not_observed_on_pcb"
        };
        let actual = matched
            .or(if let [idx] = rb { Some(*idx) } else { None })
            .map(|idx| &b.parts[idx]);
        let refs = [
            p.designator.as_deref(),
            actual.and_then(|p| p.designator.as_deref()),
        ];
        out.row("component",status,status!="uid_and_reference_agree",refs,false,||json!({"schematic_unique_id":p.unique_id,
            "pcb_unique_id":actual.and_then(|p|p.unique_id.as_ref()),"schematic_ref_count":rs.len(),"pcb_ref_count":rb.len(),
            "schematic_uid_count":us.len(),"pcb_uid_count":ub.len(),"terminal_pairing":matched.is_some()}));
        if let Some(idx) = matched {
            claimed.insert(idx);
            compare_pins(&mut out, p, &b.parts[idx]);
        } else {
            unpaired_pins(&mut out, p, true);
        }
    }
    for (_, p) in b
        .parts
        .iter()
        .enumerate()
        .filter(|(i, _)| !claimed.contains(i))
    {
        let has = (!lookup(&si.uids, &p.unique_id).is_empty())
            || (!lookup(&si.refs, &p.designator).is_empty());
        let status = if p.identity_conflict {
            "identity_conflict"
        } else if has {
            "pcb_component_unpaired"
        } else if lookup(&bi.refs, &p.designator).len() > 1
            || lookup(&bi.uids, &p.unique_id).len() > 1
        {
            "identity_ambiguous"
        } else if p.unique_id.is_none() && p.designator.is_none() {
            "component_identity_unknown"
        } else if s.scope == Scope::LoadedParentUidSubset {
            "component_outside_captured_subset_or_absent"
        } else {
            "component_not_observed_on_schematic"
        };
        out.row(
            "component",
            status,
            true,
            [None, p.designator.as_deref()],
            false,
            || json!({"pcb_unique_id":p.unique_id,"terminal_pairing":false}),
        );
        unpaired_pins(&mut out, p, false);
    }
    for d in &b.detached {
        let status = match d.reason.as_str() {
            "unnumbered_board_hole" => "unnumbered_board_hole",
            "empty_signal" => "empty_signal",
            "pad_owner_unverified" => "pad_owner_unverified",
            "opaque_terminal" => "opaque_terminal",
            "ambiguous_terminal_owner" => "ambiguous_terminal_owner",
            "unplaced_terminal_owner" => "unplaced_terminal_owner",
            "pads_part_ref_repeated" => "pads_part_ref_repeated",
            "pads_part_without_placement" => "pads_part_without_placement",
            "placement_not_listed_in_part_table" => "placement_not_listed_in_part_table",
            _ => "board_pad_without_component",
        };
        let kind = if matches!(
            status,
            "pads_part_ref_repeated"
                | "pads_part_without_placement"
                | "placement_not_listed_in_part_table"
        ) {
            "component"
        } else {
            "pcb_observation"
        };
        let matched = net.is_some() && d.net.as_deref() == net;
        out.row(
            kind,
            status,
            !matches!(status, "unnumbered_board_hole" | "empty_signal"),
            [None, d.designator.as_deref()],
            matched,
            || json!({"number":d.number,"net":d.net}),
        );
    }
    let end = paging.offset as usize + out.items.len();
    json!({"total":out.total,"offset":paging.offset,"next_offset":(end<out.total).then_some(end),
        "items":out.items,"unfiltered_status_counts":out.counts})
}
