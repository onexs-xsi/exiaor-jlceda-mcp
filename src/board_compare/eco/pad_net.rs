//! Qualify one existing pad assignment from complete, unfiltered observations.
//! Host-side isolation, locks and live record identity still need their own checks.
use super::{AssignmentStatus, Change, Kind, Observation, Part, Scope, Value, exact};
use std::collections::{HashMap, HashSet};

fn key(s: &str) -> String {
    s.trim().to_uppercase()
}

fn identity(s: &str) -> bool {
    exact(s) && s.trim() == s
}

fn terminal(s: &str) -> bool {
    s.len() <= 128
        && exact(s)
        && !s
            .chars()
            .any(|c| c.is_whitespace() || matches!(c, '"' | '\\'))
}

pub(super) fn allowed(change: &Change) -> bool {
    let Change::ReassignPadNet {
        unique_id,
        designator,
        number,
        from,
        to,
    } = change
    else {
        return false;
    };
    identity(unique_id)
        && identity(designator)
        && terminal(number)
        && terminal(from)
        && terminal(to)
        && key(from) != key(to)
}

pub(super) fn change(row: &Value) -> Option<Change> {
    let unique_id = row["schematic_unique_id"].as_str()?;
    let designator = row["schematic_designator"].as_str()?;
    let number = row["number"].as_str()?;
    let from = row["pcb_value"].as_str()?;
    let to = row["schematic_value"].as_str()?;
    let evidence = &row["evidence"];
    let assignment = &evidence["pad_assignment"];
    if row["kind"] != "terminal"
        || row["category"] != "candidate"
        || row["status"] != "pin_net_change_candidate"
        || row["pcb_unique_id"] != unique_id
        || row["pcb_designator"] != designator
        || evidence["matched_by"] != "unique_id_and_exact_pin_number"
        || assignment["status"] != "agrees"
        || assignment["number"] != number
        || assignment["net"] != from
    {
        return None;
    }
    Some(Change::ReassignPadNet {
        unique_id: unique_id.into(),
        designator: designator.into(),
        number: number.into(),
        from: from.into(),
        to: to.into(),
    })
}

type Terminals<'a> = HashMap<&'a str, &'a str>;

// An empty declaration is not a named net. A schematic pin is direct evidence;
// a PCB witness needs a physical pad, its source PAD_NET and a PADS declaration.
fn terminals(part: &Part, pcb: bool) -> Option<Terminals<'_>> {
    if !part.pins_known {
        return None;
    }
    let mut seen = HashSet::new();
    let mut pins = HashMap::new();
    let mut declarations = HashMap::new();
    for pin in &part.pins {
        if pcb && pin.kind == Kind::UnnumberedComponentHole && pin.number.as_deref() == Some("") {
            continue;
        }
        let n = pin.number.as_deref().filter(|n| identity(n))?;
        if !seen.insert((pin.kind == Kind::PadsTerminal, key(n))) {
            return None;
        }
        let net = pin
            .net
            .as_deref()
            .filter(|name| terminal(n) && terminal(name));
        match (pcb, pin.kind) {
            (true, Kind::PadsTerminal) => {
                declarations.insert(n, net);
            }
            (true, Kind::PhysicalPad) => {
                let Some(a) = &pin.source_assignment else {
                    continue;
                };
                if a.number.as_deref().is_some_and(|raw| raw != n) {
                    return None;
                }
                if a.status == AssignmentStatus::Agrees
                    && a.valid(pin)
                    && let Some(net) = net
                {
                    pins.insert(n, net);
                }
            }
            (false, Kind::SchematicPin) => {
                if let Some(net) = net {
                    pins.insert(n, net);
                }
            }
            _ => return None,
        }
    }
    if pcb {
        pins.retain(|n, net| declarations.get(n) == Some(&Some(*net)));
    }
    Some(pins)
}

struct Owner<'a> {
    part: &'a Part,
    pins: Option<Terminals<'a>>,
}

type Owners<'a> = HashMap<&'a str, Owner<'a>>;

fn owners<'a>(o: &'a Observation, pcb: bool, blocked: &HashSet<String>) -> Owners<'a> {
    let mut ids = HashMap::new();
    let mut labels = HashMap::new();
    for part in &o.parts {
        if let Some(uid) = &part.unique_id {
            *ids.entry(key(uid)).or_insert(0usize) += 1;
        }
        if let Some(label) = &part.designator {
            *labels.entry(key(label)).or_insert(0usize) += 1;
        }
    }
    let mut owners = HashMap::new();
    for part in &o.parts {
        let (Some(uid), Some(label)) = (part.unique_id.as_deref(), part.designator.as_deref())
        else {
            continue;
        };
        if !identity(uid)
            || !identity(label)
            || part.identity_conflict
            || ids.get(&key(uid)) != Some(&1)
            || labels.get(&key(label)) != Some(&1)
            || blocked.contains(&key(label))
        {
            continue;
        }
        owners.insert(
            uid,
            Owner {
                part,
                pins: terminals(part, pcb),
            },
        );
    }
    owners
}

// Built at most once for all visible handoffs. No eligibility decision relies
// on a page, a designator filter or the order of the host observations.
pub(super) struct Index<'a> {
    scope: Result<(), &'static str>,
    schematic: Owners<'a>,
    pcb: Owners<'a>,
    definitions: bool,
    names: HashMap<String, &'a str>,
    anchors: HashMap<&'a str, usize>,
}

impl<'a> Index<'a> {
    pub(super) fn new(s: &'a Observation, b: &'a Observation) -> Self {
        let mut scope = Ok(());
        let mut blocked = HashSet::new();
        if b.scope != Scope::ActivePcbPadsAndPlacements
            || b.omitted != 0
            || b.pads_part_table != Some(true)
            || b.opaque_part_entries != 0
        {
            scope = Err("pads_reference_unverified");
        }
        for d in &b.detached {
            if matches!(
                d.reason.as_str(),
                "empty_signal" | "unnumbered_board_hole" | "board_pad_without_component"
            ) {
                continue;
            }
            if let Some(label) = d.designator.as_deref().filter(|v| exact(v)) {
                blocked.insert(key(label));
            } else {
                scope = Err("pads_reference_unverified");
            }
        }
        if s.scope == Scope::ActivePcbPadsAndPlacements || s.omitted != 0 || !s.detached.is_empty()
        {
            scope = Err("schematic_scope_incomplete");
        }
        let schematic = owners(s, false, &HashSet::new());
        let pcb = owners(b, true, &blocked);
        let mut names = HashMap::new();
        // Include even untrusted or detached net labels in collision detection,
        // never in the count of independently corroborated PCB terminals.
        let mut observe = |v: Option<&'a str>| {
            if let Some(name) = v.filter(|v| !v.trim().is_empty()) {
                let slot = names.entry(key(name)).or_insert(name);
                if *slot != name {
                    *slot = "";
                }
            }
        };
        for pin in s.parts.iter().chain(&b.parts).flat_map(|part| &part.pins) {
            observe(pin.net.as_deref());
            observe(
                pin.source_assignment
                    .as_ref()
                    .and_then(|a| a.net.as_deref()),
            );
        }
        for row in &b.detached {
            observe(row.net.as_deref());
        }
        let mut anchors = HashMap::new();
        for owner in pcb.values() {
            if owner.part.source_reference_agrees == Some(true)
                && let Some(pins) = &owner.pins
            {
                for &net in pins.values() {
                    *anchors.entry(net).or_insert(0) += 1;
                }
            }
        }
        Self {
            scope,
            schematic,
            pcb,
            definitions: s.project_definitions_requested || b.project_definitions_requested,
            names,
            anchors,
        }
    }

    pub(super) fn check(&self, change: &Change) -> Result<(), &'static str> {
        if !allowed(change) {
            return Err("pad_net_format");
        }
        self.scope?;
        let Change::ReassignPadNet {
            unique_id,
            designator,
            number,
            from,
            to,
        } = change
        else {
            return Err("pad_net_format");
        };
        let target = |p: &&Owner<'_>| p.part.designator.as_deref() == Some(designator.as_str());
        let a = self
            .schematic
            .get(unique_id.as_str())
            .filter(target)
            .ok_or("schematic_identity_or_reference_collision")?;
        let z = self
            .pcb
            .get(unique_id.as_str())
            .filter(target)
            .ok_or("pcb_identity_or_reference_collision")?;
        if a.part.uid_in_netlist != Some(true) {
            return Err("netlist_uid_required");
        }
        if z.part.source_reference_agrees != Some(true) {
            return Err("designator_source_unverified");
        }
        let (left, right) = a
            .part
            .footprint
            .as_ref()
            .zip(z.part.footprint.as_ref())
            .ok_or("footprint_unobserved")?;
        if left.id != right.id || !identity(&left.id) {
            return Err("footprint_id_conflict");
        }
        if self.definitions
            && (!left
                .project_definition_sha256
                .as_deref()
                .is_some_and(super::digest)
                || left.project_definition_sha256 != right.project_definition_sha256)
        {
            return Err("footprint_definition_unverified");
        }
        let (sch, pads) = a
            .pins
            .as_ref()
            .zip(z.pins.as_ref())
            .ok_or("pin_inventory_incomplete")?;
        if sch.get(number.as_str()) != Some(&to.as_str()) {
            return Err("schematic_pin_net_unverified");
        }
        if pads.get(number.as_str()) != Some(&from.as_str()) {
            return Err("pad_assignment_unverified");
        }
        if [from, to]
            .iter()
            .any(|net| self.names.get(&key(net)) != Some(&net.as_str()))
        {
            return Err("net_name_ambiguous");
        }
        // The selected pad already contributes one verified source anchor.
        if self.anchors.get(from.as_str()).copied().unwrap_or_default() < 2 {
            return Err("source_net_anchor_missing");
        }
        if !self.anchors.contains_key(to.as_str()) {
            return Err("target_net_anchor_missing");
        }
        Ok(())
    }
}

pub(super) fn check(s: &Observation, b: &Observation, change: &Change) -> Result<(), &'static str> {
    Index::new(s, b).check(change)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board_compare::{Compare, changes};
    use serde_json::json;

    fn fixture() -> (Observation, Observation, Change) {
        let mut pins = Vec::new();
        for (number, net) in [("01", "VCC"), ("1", "VCC"), ("2", "GND")] {
            pins.push(json!({"kind":"physical_pad","number":number,"net":net,
                "source_assignment":{"status":"agrees","number":number,"net":net}}));
            pins.push(json!({"kind":"pads_terminal","number":number,"net":net}));
        }
        let s:Observation = serde_json::from_value(json!({
            "scope":"loaded_parent_uid_subset","omitted":0,"native_digest":"a".repeat(64),
            "opaque_part_entries":0,"detached":[],
            "parts":[{"designator":"J2","unique_id":"elem","identity_conflict":false,
                "pins_known":true,"uid_in_netlist":true,"footprint":{"library_id":"source","id":"pkg"},
                "pins":[{"kind":"schematic_pin","number":"01","net":"GND"},
                        {"kind":"schematic_pin","number":"1","net":"VCC"},
                        {"kind":"schematic_pin","number":"2","net":"GND"}]}]
        })).unwrap();
        let b:Observation = serde_json::from_value(json!({
            "scope":"active_pcb_pads_and_placements","omitted":0,"native_digest":"b".repeat(64),
            "opaque_part_entries":0,"pads_part_table":true,"detached":[],
            "parts":[{"designator":"J2","unique_id":"elem","identity_conflict":false,
                "pins_known":true,"source_reference_agrees":true,"footprint":{"library_id":"project","id":"pkg"},
                "pins":pins}]
        })).unwrap();
        assert!(s.valid(false) && b.valid(true));
        let change = Change::ReassignPadNet {
            unique_id: "elem".into(),
            designator: "J2".into(),
            number: "01".into(),
            from: "VCC".into(),
            to: "GND".into(),
        };
        (s, b, change)
    }

    #[test]
    fn exact_change_row_survives_filtering_but_collisions_anywhere_still_block() {
        let (mut s, mut b, c) = fixture();
        let query: Compare =
            serde_json::from_value(json!({"project":"A","project_id":"p","board_id":"b",
            "pcb_id":"pcb","capture_id":"token","view":"changes","limit":1,
            "change_status":"pin_net_change_candidate","designator":"J2"}))
            .unwrap();
        let mut row = changes::render(&s, &b, &query)["items"][0].take();
        let selected = change(&row).unwrap();
        assert_eq!(json!(selected), json!(c));
        assert!(Index::new(&s, &b).check(&selected).is_ok());
        row["evidence"]["pad_assignment"]["number"] = json!("1");
        assert!(change(&row).is_none());
        s.omitted = 1;
        assert_eq!(check(&s, &b, &c), Err("schematic_scope_incomplete"));
        s.omitted = 0;
        s.parts[0].uid_in_netlist = Some(false);
        assert_eq!(check(&s, &b, &c), Err("netlist_uid_required"));
        s.parts[0].uid_in_netlist = Some(true);
        b.parts[0].source_reference_agrees = Some(false);
        assert_eq!(check(&s, &b, &c), Err("designator_source_unverified"));
        b.parts[0].source_reference_agrees = Some(true);
        b.parts.push(
            serde_json::from_value(json!({"designator":" j2","unique_id":"other",
            "identity_conflict":false,"pins_known":true,"pins":[]}))
            .unwrap(),
        );
        assert_eq!(
            check(&s, &b, &c),
            Err("pcb_identity_or_reference_collision")
        );
        b.parts[1].designator = Some("J3".into());
        b.parts[1].unique_id = Some("ELEM".into());
        assert!(check(&s, &b, &c).is_err());
    }

    #[test]
    fn the_selected_pad_cannot_anchor_either_net_on_its_own() {
        for (i, why) in [
            (2, "source_net_anchor_missing"),
            (4, "target_net_anchor_missing"),
        ] {
            let (s, mut b, c) = fixture();
            b.parts[0].pins[i].source_assignment = None;
            assert_eq!(check(&s, &b, &c), Err(why));
            b.parts[0].pins.remove(i);
            assert_eq!(check(&s, &b, &c), Err(why));
        }
        let (s, mut b, c) = fixture();
        b.parts[0].pins[1].net = Some("GND".into());
        assert_eq!(check(&s, &b, &c), Err("pad_assignment_unverified"));
        b.parts[0].pins[1].net = Some("VCC".into());
        b.parts[0].pins[0].source_assignment.as_mut().unwrap().net = Some("GND".into());
        assert!(check(&s, &b, &c).is_err());
        b.parts[0].pins[0].source_assignment.as_mut().unwrap().net = Some("VCC".into());
        b.parts[0].pins[2].number = Some("01".into());
        assert_eq!(check(&s, &b, &c), Err("pin_inventory_incomplete"));
    }

    #[test]
    fn same_asset_number_requires_both_project_definitions_when_requested() {
        let (mut s, mut b, c) = fixture();
        s.project_definitions_requested = true;
        s.parts[0]
            .footprint
            .as_mut()
            .unwrap()
            .project_definition_sha256 = Some("1".repeat(64));
        assert_eq!(check(&s, &b, &c), Err("footprint_definition_unverified"));
        b.project_definitions_requested = true;
        let fp = |b: &mut Observation, h: &str| {
            b.parts[0]
                .footprint
                .as_mut()
                .unwrap()
                .project_definition_sha256 = Some(h.repeat(64));
        };
        fp(&mut b, "2");
        assert!(check(&s, &b, &c).is_err());
        fp(&mut b, "1");
        assert!(check(&s, &b, &c).is_ok());
        b.parts[0].footprint.as_mut().unwrap().id = "other".into();
        assert_eq!(check(&s, &b, &c), Err("footprint_id_conflict"));
    }

    #[test]
    fn reject_ambiguous_names_and_detached_or_unknown_owners() {
        let (s, mut b, c) = fixture();
        for value in ["", "vcc", "A B", "N\\1", "A\"1", "\tSIG", &"界".repeat(43)] {
            let mut v = json!(c);
            v["to"] = json!(value);
            assert!(!allowed(&serde_json::from_value(v).unwrap()));
        }
        b.detached
            .push(serde_json::from_value(json!({"reason":"empty_signal","net":"gnd "})).unwrap());
        assert_eq!(check(&s, &b, &c), Err("net_name_ambiguous"));
        b.detached[0].reason = "opaque_terminal".into();
        assert_eq!(check(&s, &b, &c), Err("pads_reference_unverified"));
    }
}
