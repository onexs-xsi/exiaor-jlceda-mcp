use super::{INVALID_REPLY, Outcome, digest, grid, library_place};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

// Project only the three fields covered by the original placement digest.
// The component getter can return a different pin order from the definition.
fn points(value: &Value, expected: bool) -> Result<Vec<Value>, super::Problem> {
    let mut ids = BTreeSet::new();
    let mut out = vec![];
    let rows = value
        .as_array()
        .filter(|a| a.len() <= 128)
        .ok_or(INVALID_REPLY)?;
    for row in rows {
        let n = row["number"].as_str().ok_or(INVALID_REPLY)?;
        if !(1..=32).contains(&n.len())
            || !n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            || !ids.insert(n.to_ascii_uppercase())
            || !["x", "y"]
                .iter()
                .all(|k| row[*k].is_number() && (!expected || grid(&row[*k])))
        {
            return Err(INVALID_REPLY);
        }
        out.push(json!({"number":n,"x":row["x"],"y":row["y"]}));
    }
    Ok(out)
}

pub(super) fn evidence(intent: &Value, data: &Value) -> Outcome {
    let wanted = intent["pins_sha256"].as_str().ok_or(INVALID_REPLY)?;
    let order = library_place::pin_order(intent)?;
    let count = intent["terminal_count"].as_u64().ok_or(INVALID_REPLY)? as usize;
    let quality = &data["quality"];
    let observed = &data["count"];
    let actual = if quality == "observed" {
        let values = points(&data["pins"], false)?;
        if observed.as_u64() != Some(values.len() as u64) {
            return Err(INVALID_REPLY);
        }
        Some(values)
    } else {
        let valid = match quality.as_str() {
            Some("unavailable") => observed.is_null(),
            Some("ambiguous") => observed.as_u64().is_some_and(|n| (1..=128).contains(&n)),
            Some("too_many") => observed.as_u64().is_some_and(|n| n > 128),
            _ => false,
        };
        if !valid || !data["pins"].is_null() {
            return Err(INVALID_REPLY);
        }
        None
    };
    let mut expected = None;
    let projected = &data["library"]["pins"];
    if !projected.is_null() {
        let values = points(projected, true)?;
        if count == values.len() && wanted == digest(&json!(values)) {
            if order
                .as_ref()
                .is_some_and(|o| *o != library_place::pin_order_v1(&values))
            {
                return Err(INVALID_REPLY);
            }
            expected = Some(values);
        }
    }
    // A full direct digest match proves the points even when the library has
    // since changed. An unordered mismatch, by itself, does not disprove them.
    if expected.is_none()
        && let Some(rows) = &actual
        && count == rows.len()
    {
        if let Some(order) = order {
            let mut restored = vec![Value::Null; count];
            for (target, source) in order.into_iter().zip(library_place::pin_order_v1(rows)) {
                restored[target] = rows[source].clone();
            }
            if wanted == digest(&json!(restored)) {
                expected = Some(restored);
            }
        } else if wanted == digest(&json!(rows)) {
            expected = Some(rows.clone());
        } else {
            // Older intents contain only the ordered digest.
            let mut sorted = rows.clone();
            sorted.sort_by(|a, b| a["number"].as_str().cmp(&b["number"].as_str()));
            if wanted == digest(&json!(sorted)) {
                expected = Some(sorted);
            }
        }
    }
    let mut by_number = BTreeMap::new();
    for p in actual.iter().flatten() {
        by_number.insert(p["number"].as_str().unwrap(), p);
    }
    let mut items = Vec::new();
    let mut ordered = vec![];
    for e in expected.iter().flatten() {
        let key = e["number"].as_str().unwrap();
        let p = by_number.remove(key).unwrap_or(&Value::Null);
        if !p.is_null() {
            ordered.push(p);
        }
        let status = if actual.is_none() {
            "unknown"
        } else if e == p {
            "matches"
        } else {
            "differs"
        };
        items.push(json!({"number":key,"expected_x":e["x"],"expected_y":e["y"],
            "observed_x":p["x"],"observed_y":p["y"],"status":status}));
    }
    for (key, p) in by_number {
        ordered.push(p);
        let status = if expected.is_some() {
            "differs"
        } else {
            "unknown"
        };
        items.push(json!({"number":key,"expected_x":null,"expected_y":null,
            "observed_x":p["x"],"observed_y":p["y"],"status":status}));
    }
    let observed_digest = (expected.is_some() && actual.is_some()).then(|| digest(&json!(ordered)));
    let status = if observed_digest
        .as_ref()
        .is_some_and(|s| wanted == s.as_str())
    {
        "matches"
    } else if observed_digest.is_some()
        || (actual.is_some() && observed.as_u64() != Some(count as u64))
        || quality == "too_many"
    {
        "differs"
    } else {
        "unknown"
    };
    Ok(
        json!({"items":items,"pins":status,"pins_sha256":observed_digest,"observed_count":observed,
        "expected_pins_sha256":wanted,"terminal_count":count,"pin_quality":quality}),
    )
}
