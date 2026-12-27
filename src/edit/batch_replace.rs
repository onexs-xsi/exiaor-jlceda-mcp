//! Ordered same-page replacement. Receipts are bounded observations, never a resume token.
use super::{Problem, invalid};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

mod inspect;
pub use inspect::InspectBatch;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Target {
    /// Exact component primitive ID on the active page.
    id: String,
    /// Exact placed designator, e.g. R17. No wildcard or unassigned reference.
    designator: String,
    /// Observed supplier code on this exact instance.
    current_part: String,
}

fn identifier(id: &str) -> bool {
    id.trim() == id && crate::state::removal::valid_id(id)
}

pub(super) fn validate(
    targets: &[Target],
    device: &str,
    part: &str,
    save: bool,
) -> Result<(), Problem> {
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    if !save
        || !(2..=6).contains(&targets.len())
        || !identifier(device)
        || !crate::parts::part(part)
        || targets.iter().any(|t| {
            !identifier(&t.id)
                || !ids.insert(&t.id)
                || !identifier(&t.designator)
                || t.designator.contains('?')
                || !names.insert(t.designator.to_lowercase())
                || !crate::parts::part(&t.current_part)
                || t.current_part == part
        })
    {
        return Err(invalid(
            "Use save=true, 2 to 6 distinct primitive IDs and exact designators with current_part, and one system device_id with a different uppercase expected_part.",
        ));
    }
    Ok(())
}

pub(super) fn bound(targets: &[Target], device: &str, part: &str, before: &Value) -> bool {
    let candidate = &before["candidate"];
    candidate["device_id"] == device
        && candidate["part"] == part
        && candidate["pin_numbers"]
            .as_array()
            .is_some_and(|p| !p.is_empty())
        && before["targets"].as_array().is_some_and(|rows| {
            rows.len() == targets.len()
                && rows.iter().zip(targets).all(|(row, t)| {
                    let old = &row["instance"];
                    old["id"] == t.id
                        && old["designator"] == t.designator
                        && old["part"] == t.current_part
                        && old["pins"].as_array().is_some_and(|pins| !pins.is_empty())
                        && row["contacts"].is_array()
                        && row["routes"].is_array()
                })
        })
}

fn label(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| identifier(s))
}

// Only a prefix may have been read back. Once an unconfirmed row has been
// observed, no later ID is trusted. All-unknown is reserved for lost replies.
pub(crate) fn valid_batch(result: &Value) -> bool {
    let Some(rows) = result["replacement_steps"].as_array() else {
        return false;
    };
    let Some(done) = result["confirmed_steps"].as_u64() else {
        return false;
    };
    if result["operation"] != "replace_parts"
        || !(2..=6).contains(&rows.len())
        || result["planned_steps"] != rows.len()
        || done > rows.len() as u64
    {
        return false;
    }
    let count = done as usize;
    let mut names = BTreeSet::new();
    let mut old = BTreeSet::new();
    let mut new = BTreeSet::new();
    let lost = result["phase"] == "transport";
    for (i, row) in rows.iter().enumerate() {
        let Some(previous) = label(&row["previous_primitive_id"]) else {
            return false;
        };
        let Some(designator) = label(&row["designator"]) else {
            return false;
        };
        if !row.as_object().is_some_and(|map| map.len() == 5)
            || !old.insert(previous)
            || designator.contains('?')
            || !names.insert(designator.to_lowercase())
            || row.get("primitive_id").is_none()
            || row.get("source_accepted").is_none()
        {
            return false;
        }
        let id = label(&row["primitive_id"]);
        let accepted = &row["source_accepted"];
        let state = row["state"].as_str();
        let empty = row["primitive_id"].is_null();
        let valid = if lost {
            state == Some("unknown") && empty && accepted.is_null()
        } else if i < count {
            state == Some("confirmed")
                && *accepted == true
                && id.is_some_and(|id| {
                    new.insert(id)
                        && (id == previous || rows.iter().all(|r| r["previous_primitive_id"] != id))
                })
        } else if state == Some("not_attempted") {
            empty && accepted.is_null()
        } else if i == count {
            match state {
                Some("rejected") => empty && *accepted == false,
                Some("unknown") => {
                    empty && accepted.is_null()
                        || *accepted == true && (empty || id.is_some_and(|s| !new.contains(s)))
                }
                _ => false,
            }
        } else {
            false
        };
        if !valid {
            return false;
        }
    }
    let first = if count == 0 {
        &Value::Null
    } else {
        &rows[0]["primitive_id"]
    };
    if &result["primitive_id"] != first || result["verified"] != (result["state"] == "verified") {
        return false;
    }
    match result["state"].as_str() {
        Some("verified") => {
            count == rows.len()
                && result["saved"] == true
                && result["phase"] == "after_save"
                && result["after_revision"].is_string()
                && result["after_revision"] != result["before_revision"]
        }
        Some("save_failed") => {
            count == rows.len() && result["saved"] == false && result["phase"] == "save"
        }
        Some("rejected") => {
            count == 0
                && result["saved"] == false
                && matches!(
                    rows[0]["state"].as_str(),
                    Some("rejected" | "not_attempted")
                )
        }
        Some("unknown") if lost => count == 0 && result["saved"].is_null(),
        Some("unknown") => match result["phase"].as_str() {
            Some("save") => count == rows.len() && result["saved"].is_null(),
            Some("after_save") => count == rows.len() && result["saved"] == true,
            Some("readback" | "dispatch" | "before_step" | "before_save") => {
                result["saved"] == false
            }
            _ => false,
        },
        _ => false,
    }
}

pub(super) fn receipt(
    targets: &[Target],
    plan_id: &str,
    page_id: &str,
    before: &str,
    after: Option<&str>,
    reply: &Value,
) -> Value {
    let mut result = json!({
        "operation":"replace_parts","page_id":page_id,"plan_id":plan_id,"before_revision":before,
        "after_revision":after,"planned_steps":targets.len(),"confirmed_steps":reply["confirmed_steps"],
        "primitive_id":reply["id"],"state":reply["state"],"verified":reply["verified"],
        "phase":reply["phase"],"saved":reply["saved"],"replacement_steps":reply["replacement_steps"]
    });
    let bound = result["replacement_steps"].as_array().is_some_and(|rows| {
        rows.len() == targets.len()
            && rows.iter().zip(targets).all(|(row, t)| {
                row["previous_primitive_id"] == t.id && row["designator"] == t.designator
            })
    });
    if !bound
        || reply["planned_steps"] != targets.len()
        || reply["state"] == "verified" && reply["applied"] != true
        || !valid_batch(&result)
    {
        // A transport timeout, changed window or malformed receipt proves no
        // prefix. It also cannot prove that any target was left alone.
        let steps: Vec<_> = targets
            .iter()
            .map(|t| {
                json!({
                    "previous_primitive_id":t.id,"designator":t.designator,"primitive_id":null,
                    "state":"unknown","source_accepted":null
                })
            })
            .collect();
        result["replacement_steps"] = json!(steps);
        result["confirmed_steps"] = json!(0);
        result["primitive_id"] = Value::Null;
        result["state"] = json!("unknown");
        result["verified"] = json!(false);
        result["saved"] = Value::Null;
        result["phase"] = json!("transport");
        result["after_revision"] = Value::Null;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::edit::{Change, Request};

    fn example() -> Value {
        json!({"project":"P","project_id":"p","page_id":"s","save":true,
        "change":{"kind":"replace_parts","device_id":"new","expected_part":"C3","targets":[
            {"id":"r","current_part":"C1","designator":"R1"},
            {"id":"s","current_part":"C2","designator":"R2"}
        ]}})
    }

    #[test]
    fn explicit_save_and_distinct_exact_replacement_targets_are_mandatory() {
        let valid = |input: Value| {
            serde_json::from_value::<Request>(input).is_ok_and(|request| request.validate().is_ok())
        };
        assert!(valid(example()));
        for (path, bad) in [
            ("/save", json!(false)),
            ("/change/expected_part", json!("C1")),
            ("/change/device_id", json!(" ")),
            ("/change/targets/1/id", json!("r")),
            ("/change/targets/1/current_part", json!("c2")),
            ("/change/targets/1/designator", json!("r1")),
            ("/change/targets/1/designator", json!("R?")),
        ] {
            let mut request = example();
            *request.pointer_mut(path).unwrap() = bad;
            assert!(!valid(request), "{path}");
        }
        for n in [0, 1, 6, 7] {
            let mut req = example();
            req["change"]["targets"] = (0..n)
                .map(|i| {
                    json!({
                        "id":format!("p{i}"),"designator":format!("R{i}"),"current_part":"C1"
                    })
                })
                .collect();
            assert_eq!(valid(req), n == 6);
        }
    }

    #[test]
    fn corrupted_or_reordered_receipts_never_assert_a_verified_batch() {
        let Change::ReplaceParts { targets, .. } =
            serde_json::from_value(example()["change"].clone()).unwrap()
        else {
            unreachable!()
        };
        let steps = json!([
            {"previous_primitive_id":"r","primitive_id":"a","designator":"R1","state":"confirmed","source_accepted":true},
            {"previous_primitive_id":"s","primitive_id":"b","designator":"R2","state":"confirmed","source_accepted":true}
        ]);
        let mut ok = json!({"id":"a","state":"verified","phase":"after_save","saved":true,
            "verified":true,"applied":true,"confirmed_steps":2,"planned_steps":2,"replacement_steps":steps});
        let check = |s: &Value, after| receipt(&targets, "plan", "s", "before", after, s);
        assert_eq!(check(&ok, Some("after"))["state"], "verified");
        for after in [Some("before"), None] {
            assert_eq!(check(&ok, after)["state"], "unknown");
        }
        for (path, bad) in [
            ("/replacement_steps/0/designator", json!("R2")),
            ("/replacement_steps/1/previous_primitive_id", json!("x")),
            ("/replacement_steps/1/primitive_id", json!("a")),
            ("/replacement_steps/1/source_accepted", json!(false)),
            ("/replacement_steps/1/state", json!("unknown")),
            ("/confirmed_steps", json!(1)),
            ("/phase", json!("readback")),
            ("/saved", json!(false)),
            ("/applied", json!(false)),
        ] {
            let mut changed = ok.clone();
            *changed.pointer_mut(path).unwrap() = bad;
            let out = check(&changed, Some("after"));
            assert_eq!(out["state"], "unknown", "{path}");
            assert!(valid_batch(&out));
            assert!(
                out["replacement_steps"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|r| r["state"] == "unknown")
            );
        }
        ok["replacement_steps"][1] = json!({"previous_primitive_id":"s","primitive_id":null,
            "designator":"R2","state":"rejected","source_accepted":false});
        ok["phase"] = json!("dispatch");
        ok["state"] = json!("unknown");
        ok["saved"] = json!(false);
        ok["verified"] = json!(false);
        ok["confirmed_steps"] = json!(1);
        let prefix = check(&ok, None);
        assert!(valid_batch(&prefix));
        assert_eq!(prefix["replacement_steps"], ok["replacement_steps"]);
        assert_eq!(prefix["confirmed_steps"], 1);
        assert_eq!(prefix["primitive_id"], "a");
        let mut injected = prefix;
        injected["replacement_steps"][0]["source"] = json!("private");
        assert!(!valid_batch(&injected));
        let lost = check(&json!({"state":"unknown"}), None);
        assert!(valid_batch(&lost));
        assert!(lost["saved"].is_null());
        assert!(lost["replacement_steps"][0]["source_accepted"].is_null());
    }
}
