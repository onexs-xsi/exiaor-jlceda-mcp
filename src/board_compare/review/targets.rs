//! Observe the original candidate's target independently of row transitions.
//! No projected observation certifies an import, a deletion or persistence.
use super::{AssignmentStatus, Kind, Observation, Part, Pin, changes::ChangeStatus, exact};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default, Serialize)]
pub(super) struct Totals {
    total: usize,
    matches: usize,
    unchanged: usize,
    differs: usize,
    unverified: usize,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum State {
    Matches,
    Unchanged,
    Differs,
    Unverified,
}
use State::*;

#[derive(Default, Serialize)]
struct Terminals {
    expected: usize,
    matches: usize,
    differs: usize,
    unverified: usize,
    extra: usize,
}

#[derive(Serialize)]
struct Observed {
    status: State,
    reason: &'static str,
    observed_value: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    terminals: Option<Terminals>,
}
fn observation(status: State, reason: &'static str, value: Value) -> Observed {
    Observed {
        status,
        reason,
        observed_value: value,
        terminals: None,
    }
}
fn unknown(reason: &'static str) -> Observed {
    observation(Unverified, reason, Value::Null)
}
fn value(matches: bool, unchanged: bool, current: Value) -> Observed {
    match (matches, unchanged) {
        (true, _) => observation(Matches, "target_value", current),
        (_, true) => observation(Unchanged, "baseline_value", current),
        _ => observation(Differs, "other_value", current),
    }
}

fn named(v: &Option<String>) -> Option<&str> {
    v.as_deref().filter(|s| exact(s) && s.trim() == *s)
}
struct Inventory<'a> {
    part: &'a Part,
    reference: &'a str,
    complete: bool,
    numbers: BTreeMap<&'a str, Vec<&'a Pin>>,
}
struct Side<'a> {
    by_uid: BTreeMap<&'a str, Option<Inventory<'a>>>,
    references: BTreeMap<String, Option<&'a str>>,
    complete: bool,
}
impl<'a> Side<'a> {
    fn new(o: &'a Observation) -> Self {
        let mut side = Self {
            by_uid: BTreeMap::new(),
            references: BTreeMap::new(),
            complete: o.omitted == 0,
        };
        for part in &o.parts {
            let uid = named(&part.unique_id);
            let reference = named(&part.designator);
            if let Some(r) = &part.designator {
                let owner = side
                    .references
                    .entry(r.trim().to_uppercase())
                    .and_modify(|v| *v = None)
                    .or_insert(uid);
                side.complete &= owner.is_some();
            }
            let Some(key) = part.unique_id.as_deref() else {
                side.complete = false;
                continue;
            };
            let reported = if o.scope == super::Scope::ActivePcbPadsAndPlacements {
                part.source_reference_agrees
            } else {
                part.uid_in_netlist
            };
            let identified = !part.identity_conflict && uid.is_some() && reported == Some(true);
            let item = reference.filter(|_| identified).map(|reference| {
                let mut numbers = BTreeMap::<_, Vec<_>>::new();
                let mut complete = part.pins_known;
                for pin in &part.pins {
                    if pin.kind == Kind::UnnumberedComponentHole {
                        continue;
                    }
                    if let Some(number) = named(&pin.number) {
                        numbers.entry(number).or_default().push(pin);
                    } else {
                        complete = false;
                    }
                }
                Inventory {
                    part,
                    reference,
                    complete,
                    numbers,
                }
            });
            let owner = side
                .by_uid
                .entry(key.trim())
                .and_modify(|v| *v = None)
                .or_insert(item);
            side.complete &= owner.is_some();
        }
        side
    }
    fn reference_ok(&self, r: &str, uid: &str) -> bool {
        self.references
            .get(&r.to_uppercase())
            .is_none_or(|v| *v == Some(uid))
    }
}

pub(super) struct Index<'a> {
    schematic: Side<'a>,
    board: Side<'a>,
    incomplete_board: bool,
    uncertain: BTreeSet<String>,
    definitions: bool,
    pub(super) totals: Totals,
}
impl<'a> Index<'a> {
    pub(super) fn new(s: &'a Observation, b: &'a Observation) -> Self {
        let mut incomplete_board = b.opaque_part_entries != 0 || b.pads_part_table != Some(true);
        let mut uncertain = BTreeSet::new();
        for d in &b.detached {
            if matches!(
                d.reason.as_str(),
                "unnumbered_board_hole" | "board_pad_without_component" | "empty_signal"
            ) {
                continue;
            }
            if let Some(r) = named(&d.designator) {
                uncertain.insert(r.to_uppercase());
            } else {
                incomplete_board = true;
            }
        }
        Self {
            schematic: Side::new(s),
            board: Side::new(b),
            incomplete_board,
            uncertain,
            definitions: s.project_definitions_requested || b.project_definitions_requested,
            totals: Totals::default(),
        }
    }
    pub(super) fn observe(&mut self, row: &Value) -> Value {
        let item = self
            .evaluate(row)
            .unwrap_or_else(|| unknown("identity_unverified"));
        self.totals.total += 1;
        match item.status {
            Matches => self.totals.matches += 1,
            Unchanged => self.totals.unchanged += 1,
            Differs => self.totals.differs += 1,
            Unverified => self.totals.unverified += 1,
        }
        json!(item)
    }
    fn evaluate(&self, row: &Value) -> Option<Observed> {
        use ChangeStatus::*;
        let role: ChangeStatus = serde_json::from_value(row["status"].clone()).ok()?;
        let uid = row[if role == ComponentExtraCandidate {
            "pcb_unique_id"
        } else {
            "schematic_unique_id"
        }]
        .as_str()?;
        let owns = |r: &str| self.schematic.reference_ok(r, uid) && self.board.reference_ok(r, uid);
        let current = self.board.by_uid.get(uid);
        if role == ComponentExtraCandidate {
            let Some(item) = current else {
                return Some(unknown("component_unobserved"));
            };
            let item = item.as_ref()?;
            if !owns(item.reference) {
                return None;
            }
            return Some(if row["pcb_designator"] == item.reference {
                observation(Unchanged, "component_still_present", json!(item.reference))
            } else {
                observation(Differs, "other_value", json!(item.reference))
            });
        }
        let s = self.schematic.by_uid.get(uid)?.as_ref()?;
        if !owns(s.reference) || row["schematic_designator"] != s.reference {
            return None;
        }
        let Some(item) = current else {
            return Some(
                if role == ComponentAddCandidate
                    && self.board.complete
                    && !self.incomplete_board
                    && !self.uncertain.contains(&s.reference.to_uppercase())
                {
                    observation(Unchanged, "component_still_absent", Value::Null)
                } else {
                    unknown("component_unobserved")
                },
            );
        };
        let b = item.as_ref()?;
        if !owns(b.reference) {
            return None;
        }
        let reference = json!(b.reference);
        let ready = s.complete
            && b.complete
            && !self.incomplete_board
            && !self.uncertain.contains(&b.reference.to_uppercase());
        Some(match role {
            ReferenceChangeCandidate => value(
                s.reference == b.reference,
                row["pcb_value"] == b.reference,
                reference,
            ),
            PinNetChangeCandidate => {
                let number = row["number"].as_str()?;
                match ready.then(|| terminal(s, b, number)).flatten() {
                    Some((wanted, now)) => {
                        value(wanted == now, row["pcb_value"] == now, json!(now))
                    }
                    None => unknown("terminals_unverified"),
                }
            }
            FootprintReferenceChangeCandidate => match self.footprint(s, b) {
                None => unknown("footprint_unverified"),
                Some((target, f)) => value(
                    target,
                    row["pcb_value"]["id"] == f.id
                        && row["pcb_value"]["library_id"] == f.library_id,
                    json!({"id":f.id,"library_id":f.library_id}),
                ),
            },
            ComponentAddCandidate => {
                let terminals = counts(s, b, ready);
                let (status, reason) = match self.footprint(s, b) {
                    _ if s.reference != b.reference => (Differs, "other_value"),
                    None => (Unverified, "footprint_unverified"),
                    Some((false, _)) => (Differs, "footprint_differs"),
                    _ if !ready
                        || terminals.expected == 0
                        || terminals.unverified != 0
                        || terminals.extra != 0 =>
                    {
                        (Unverified, "terminals_unverified")
                    }
                    _ if terminals.differs != 0 => (Differs, "terminals_differ"),
                    _ => (Matches, "component_matches"),
                };
                let mut observed = observation(status, reason, reference);
                observed.terminals = Some(terminals);
                observed
            }
            _ => return None,
        })
    }
    fn footprint<'b>(
        &self,
        s: &Inventory,
        b: &Inventory<'b>,
    ) -> Option<(bool, &'b super::Footprint)> {
        let (a, z) = (s.part.footprint.as_ref()?, b.part.footprint.as_ref()?);
        if a.library_id != z.library_id
            || a.project_reference_verified != Some(true)
            || z.project_reference_verified != Some(true)
        {
            return None;
        }
        if self.definitions
            && a.id == z.id
            && (a.project_definition_sha256.is_none()
                || a.project_definition_sha256 != z.project_definition_sha256)
        {
            return None;
        }
        Some((a.id == z.id, z))
    }
}

// Exact identifiers only: never merge 01 and 1. A numbered terminal needs
// one physical pad, its independent PAD_NET assignment, and a PADS declaration.
// An explicit open pin and pad can both have an empty net and no PADS signal.
fn terminal<'a>(s: &Inventory<'a>, b: &Inventory<'a>, n: &str) -> Option<(&'a str, &'a str)> {
    let [pin] = s.numbers.get(n)?.as_slice() else {
        return None;
    };
    let wanted = pin.net.as_deref()?;
    let (pad, declaration) = match b.numbers.get(n)?.as_slice() {
        [p] if p.kind == Kind::PhysicalPad => (*p, None),
        [p, d] if p.kind == Kind::PhysicalPad && d.kind == Kind::PadsTerminal => (*p, Some(*d)),
        [d, p] if p.kind == Kind::PhysicalPad && d.kind == Kind::PadsTerminal => (*p, Some(*d)),
        _ => return None,
    };
    let net = pad.net.as_deref()?;
    let source = pad.source_assignment.as_ref()?;
    if source.status != AssignmentStatus::Agrees
        || !source.valid(pad)
        || wanted.trim() != wanted
        || net.trim() != net
    {
        return None;
    }
    match declaration {
        Some(d) if d.net.as_deref() == Some(net) => Some((wanted, net)),
        None if wanted.is_empty() && net.is_empty() => Some((wanted, net)),
        _ => None,
    }
}

fn counts(s: &Inventory, b: &Inventory, ready: bool) -> Terminals {
    let mut stats = Terminals {
        expected: s.part.pins.len(),
        extra: b
            .numbers
            .keys()
            .filter(|n| !s.numbers.contains_key(**n))
            .count(),
        ..Terminals::default()
    };
    if ready {
        for number in s.numbers.keys() {
            if let Some((wanted, now)) = terminal(s, b, number) {
                if wanted == now {
                    stats.matches += 1;
                } else {
                    stats.differs += 1;
                }
            }
        }
    }
    stats.unverified = stats.expected - stats.matches - stats.differs;
    stats
}
