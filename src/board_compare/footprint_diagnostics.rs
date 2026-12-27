//! Ephemeral capture hints. The diagnostic is never part of an Observation,
//! a stored capture or any eligibility decision.
use super::{Observation, Scope};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const OBSERVED: &str = "observed";
const REASONS: [&str; 5] = [
    "uid_missing",
    "identity_conflict",
    "identity_ambiguous",
    "loaded_instance_not_found",
    "reference_unavailable",
];

fn example(label: &str) -> bool {
    let split = label.bytes().take_while(u8::is_ascii_alphabetic).count();
    (1..=16).contains(&split)
        && (1..=12).contains(&(label.len() - split))
        && label.as_bytes()[split..].iter().all(u8::is_ascii_digit)
}

pub(super) fn summarize(o: &Observation, codes: &str) -> Option<Value> {
    if codes.len() != o.parts.len() || o.parts.len() > 6000 {
        return None;
    }
    let mut examples = BTreeMap::from(REASONS.map(|key| (key, Vec::new())));
    let mut counts = BTreeMap::from(REASONS.map(|key| (key, 0usize)));
    counts.insert(OBSERVED, 0);
    for (p, code) in o.parts.iter().zip(codes.bytes()) {
        // A subset is admitted only after a unique loaded instance match.
        // A reported conflict can be a UID mismatch in either direction.
        if p.footprint.is_some() != (code == b'O')
            || o.scope != Scope::ProjectOrParentNetlist && !matches!(code, b'O' | b'R')
            || p.identity_conflict && code != b'C'
            || p.uid_in_netlist != Some(!p.identity_conflict && code != b'U')
        {
            return None;
        }
        let reason = match code {
            b'O' => OBSERVED,
            b'U' => "uid_missing",
            b'C' => "identity_conflict",
            b'A' => "identity_ambiguous",
            b'N' => "loaded_instance_not_found",
            b'R' => "reference_unavailable",
            _ => return None,
        };
        *counts.get_mut(reason)? += 1;
        // Take only conventional, short designators from the admitted netlist
        // row. Never include UIDs, names read from unrelated instances or raw
        // failure details. Counts include rows without a presentable example.
        if let Some(list) = examples.get_mut(reason)
            && list.len() < 4
            && let Some(label) = p.designator.as_deref()
            && example(label)
            && !list.contains(&label)
        {
            list.push(label);
        }
    }
    Some(json!({"included":o.parts.len(),"omitted":o.omitted,"counts":counts,"examples":examples}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_only_supply_bounded_conventional_netlist_designators() {
        let names = [
            "R1",
            "R1",
            "J001",
            "C22",
            "L9",
            "J123",
            "长名称",
            "dir/name",
            "A1234567890123",
            "R?",
        ];
        let rows:Vec<_>=names.iter().map(|label|json!({
            "designator":label,"unique_id":"private","uid_in_netlist":true,"identity_conflict":false,
            "pins_known":true,"pins":[] })).collect();
        let mut o: Observation =
            serde_json::from_value(json!({"scope":"project_or_parent_netlist",
            "parts":rows,"omitted":0,"detached":[],"native_digest":"0".repeat(64),
            "pads_part_table":null,"opaque_part_entries":0}))
            .unwrap();
        let codes = "N".repeat(names.len());
        let summary = summarize(&o, &codes).unwrap();
        assert_eq!(summary["counts"]["loaded_instance_not_found"], names.len());
        assert_eq!(
            summary["examples"]["loaded_instance_not_found"],
            json!(["R1", "J001", "C22", "L9"])
        );
        assert!(!summary.to_string().contains("private"));
        for label in &names[6..] {
            assert!(!example(label));
        }
        assert!(example("Abcdefghijklmnop123456789012"));
        assert!(!example("Abcdefghijklmnopq123"));
        for bad in ["N", "OOOOOOOOOO", "NNNNNNNNNU", "NNNNNNNNN?"] {
            assert!(summarize(&o, bad).is_none());
        }
        o.scope = Scope::LoadedParentUidSubset;
        o.omitted = 45;
        assert!(summarize(&o, &codes).is_none());
        assert_eq!(summarize(&o, "RRRRRRRRRR").unwrap()["omitted"], 45);
    }
}
