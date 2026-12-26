//! Compare exact symbol and footprint terminal labels without inferring assembly.
use std::collections::BTreeMap;

use serde_json::{Value, json};

fn numbers(rows: &[Value]) -> (BTreeMap<String, usize>, usize) {
    let mut result = BTreeMap::new();
    let mut missing = 0;
    for item in rows {
        let label = match &item["number"] {
            Value::String(s) => s.trim().to_string(),
            Value::Number(n) => n.to_string(),
            _ => String::new(),
        };
        if label.is_empty() {
            missing += 1;
        } else {
            *result.entry(label).or_default() += 1;
        }
    }
    (result, missing)
}

pub(crate) fn summary(data: &Value) -> Value {
    let pins = data["pins"].as_array();
    let pads = data["pads"].as_array();
    let mut row = json!({
        "pins":pins.map(Vec::len),"pads":pads.map(Vec::len),
        "symbol_box":data["symbol_box"],"footprint_box":data["footprint_box"],
        "number_comparison":null
    });
    if let (Some(pins), Some(pads)) = (pins, pads) {
        let (p, empty_pins) = numbers(pins);
        let (a, empty_pads) = numbers(pads);
        let repeated = |m: &BTreeMap<String, usize>| {
            m.iter()
                .filter(|(_, v)| **v > 1)
                .map(|(k, _)| k.clone())
                .collect::<Vec<_>>()
        };
        row["number_comparison"] = json!({
            "pins_without_pad":p.keys().filter(|k|!a.contains_key(*k)).collect::<Vec<_>>(),
            "pads_without_pin":a.keys().filter(|k|!p.contains_key(*k)).collect::<Vec<_>>(),
            "duplicate_pins":repeated(&p),"duplicate_pads":repeated(&a),
            "unnumbered_pins":empty_pins,"unnumbered_pads":empty_pads
        });
    }
    row
}
