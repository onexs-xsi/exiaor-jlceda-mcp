//! Read-only lookup in the desktop client's system device library.
use std::collections::{BTreeMap, BTreeSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    schematic::invalid,
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Search {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// System library keywords. Supply either query or codes.
    query: Option<String>,
    /// Exact LCSC part numbers, for example ["C25804"]. Supply up to 20, without duplicates.
    #[serde(default)]
    codes: Vec<String>,
    /// Up to 12 case-sensitive specification fields to compare. Missing values are null.
    #[serde(default)]
    attributes: Vec<String>,
    /// One-based native search page, keywords only.
    #[serde(default = "first")]
    #[schemars(range(min = 1))]
    page: u32,
    /// Keyword results per page, from 1 to 50. Exact codes return all system matches.
    #[serde(default = "size")]
    #[schemars(range(min = 1, max = 50))]
    page_size: u32,
}
fn first() -> u32 {
    1
}
fn size() -> u32 {
    10
}

pub(crate) fn part(code: &str) -> bool {
    code.strip_prefix('C')
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

pub(crate) fn check(data: &Value) -> Result<(), Problem> {
    if let Some(reason) = data["issue"].as_str() {
        return Err(match reason {
            "system_library_unavailable" => Problem {
                code: "library_unavailable",
                message: "System library unavailable in this window.",
            },
            "device_missing" => Problem {
                code: "device_missing",
                message: "No system device with this ID.",
            },
            "device_changed" => Problem {
                code: "part_mismatch",
                message: "The selected system device has a different supplier part number.",
            },
            "unknown_sub_part" => invalid("Select an exact sub_part from the returned list."),
            _ => INVALID_REPLY,
        });
    }
    Ok(())
}

impl Search {
    fn validate(&mut self) -> Result<(), Problem> {
        if self.query.is_some() != self.codes.is_empty()
            || self.query.as_ref().is_some_and(|s| s.trim().is_empty())
            || self.codes.len() > 20
            || self.attributes.len() > 12
            || self.attributes.iter().any(|s| s.trim().is_empty())
            || self.page == 0
            || !(1..=50).contains(&self.page_size)
            || (!self.codes.is_empty() && (self.page != first() || self.page_size != size()))
        {
            return Err(invalid(
                "Use one nonblank query with pagination, or 1 to 20 exact codes without pagination. Up to 12 spec fields.",
            ));
        }
        let mut seen = BTreeSet::new();
        for s in &mut self.codes {
            s.make_ascii_uppercase();
            if !part(s) || !seen.insert(s.as_str()) {
                return Err(invalid("Use distinct LCSC part numbers with C and digits."));
            }
        }
        Ok(())
    }
}
impl Action for Search {
    async fn run(mut self) -> Outcome {
        self.validate()?;
        let (editor, mut data) = editor::query(
            &self.target,
            include_str!("editor/parts_search.js"),
            json!(self),
        )
        .await?;
        check(&data)?;
        if !data["items"].is_array() || !data["missing"].is_array() {
            return Err(INVALID_REPLY);
        }
        data["editor"] = json!(editor);
        Ok(data)
    }
}

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Counts, unnumbered terminals, duplicate numbers and unmatched numbers.
    #[default]
    Summary,
    /// Local symbol coordinates and pin lengths in 10 mil, rotation in degrees.
    Pins,
    /// Local footprint pad positions and sizes in mil, rotation in degrees.
    Pads,
    /// Individual system library attribute key/value pairs.
    Attributes,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// System device ID returned by parts.search.
    device_id: String,
    /// Optional exact supplier part code. Reject a different part.
    expected_part: Option<String>,
    /// Exact symbol unit for a multi-unit device. Query summary for available units.
    sub_part: Option<String>,
    #[serde(default)]
    view: View,
    #[serde(flatten)]
    paging: Paging,
}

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

fn summary(data: &Value) -> Value {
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

impl Action for Inspect {
    async fn run(mut self) -> Outcome {
        self.paging.check()?;
        if let Some(code) = self.expected_part.as_mut() {
            code.make_ascii_uppercase();
        }
        if self.device_id.trim().is_empty()
            || self.expected_part.as_deref().is_some_and(|s| !part(s))
        {
            return Err(invalid(
                "Supply a system device ID and a valid expected_part if specified.",
            ));
        }
        let (editor, data) = editor::query(
            &self.target,
            include_str!("editor/parts_inspect.js"),
            json!(self),
        )
        .await?;
        check(&data)?;
        if data["details"]["id"] != self.device_id {
            return Err(INVALID_REPLY);
        }
        let mut result = match self.view {
            View::Summary => self.paging.rows(&[summary(&data)]),
            _ => {
                let key = match self.view {
                    View::Pins => "pins",
                    View::Pads => "pads",
                    View::Attributes => "attributes",
                    _ => unreachable!(),
                };
                let values=data[key].as_array().ok_or(Problem{code:"geometry_unavailable",message:"No native geometry available. Check the unit and associations in summary."})?;
                self.paging.rows(values)
            }
        };
        result["editor"] = json!(editor);
        result["device"] = data["details"].clone();
        result["view"] = json!(self.view);
        result["units"] = json!({"symbol":"10 mil","footprint":"mil","rotation":"deg"});
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn numbering_preserves_suffixes_and_reports_duplicates_and_empty_pads() {
        let data = json!({"pins":[{"number":"A1"},{"number":1},{"number":1}],"pads":[{"number":"1"},{"number":"A2"},{"number":""}]});
        let detail = &summary(&data)["number_comparison"];
        assert_eq!(detail["duplicate_pins"], json!(["1"]));
        assert_eq!(detail["pins_without_pad"], json!(["A1"]));
        assert_eq!(detail["pads_without_pin"], json!(["A2"]));
        assert_eq!(detail["unnumbered_pads"], 1);
        assert!(summary(&json!({"pads":[]}))["number_comparison"].is_null());
    }
    #[test]
    fn lookup_requires_an_explicit_search_mode_and_distinct_codes() {
        for mut v in [
            json!({}),
            json!({"codes":["bad"]}),
            json!({"query":"R","codes":["C1"]}),
            json!({"codes":["C1","c1"]}),
            json!({"codes":["C1"],"page":2}),
        ] {
            v["project"] = json!("test");
            assert!(
                serde_json::from_value::<Search>(v)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
        let mut v: Search =
            serde_json::from_value(json!({"project":"Demo","codes":["c1","C2"]})).unwrap();
        v.validate().unwrap();
        assert_eq!(v.codes, ["C1", "C2"]);
    }
}
