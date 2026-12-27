//! Desktop project instances, scoped library reads and planned project-only creation.
mod binding;
mod compare;
mod filters;
mod instance;
mod library;
pub(crate) mod library_create;
pub(crate) mod library_link;
pub(crate) mod library_place;
pub(crate) mod library_recheck;
pub(crate) mod placement_check;
mod quantity;
mod select;
pub use binding::Binding;
pub use compare::Compare;
pub use instance::Instance;
pub use library::{Asset, Assets, Libraries};
pub use library_create::LibraryPattern;
pub use select::Select;

use std::collections::BTreeSet;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    schematic::invalid,
    terminals::summary,
};

const SEARCH: &str = concat!(
    include_str!("editor/parts_fields.js"),
    "\n",
    include_str!("editor/parts_public.js"),
    "\n",
    include_str!("editor/parts_search.js")
);
const INSPECT: &str = concat!(
    include_str!("editor/parts_fields.js"),
    "\n",
    include_str!("editor/parts_public.js"),
    "\n",
    include_str!("editor/parts_inspect.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(transform = search_modes)]
pub struct Search {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Nonblank system-library keywords. Supply one query or a nonempty codes list.
    query: Option<String>,
    /// Exact supplier codes, e.g. ["C25804"]. Case-insensitive C prefix; no duplicates after uppercasing.
    /// Omit query and pagination in this mode (page=1 and page_size=10 are also accepted).
    #[serde(default)]
    #[schemars(length(max = 20))]
    codes: Vec<String>,
    /// Up to 12 case-sensitive specification keys (1–128 characters, no surrounding spaces). Missing or omitted values are null.
    /// Omit credential, datasheet, URL and 3D model keys from both attributes and filters.
    #[serde(default)]
    #[schemars(length(max = 12))]
    attributes: Vec<String>,
    /// All criteria must match within this keyword page or exact code set. Filter keys are included in spec. Unknowns appear under screening, never as matches.
    #[serde(default, skip_serializing)]
    #[schemars(length(max = 12))]
    filters: Vec<filters::Filter>,
    /// One-based native search page, keywords only.
    #[serde(default = "first")]
    #[schemars(range(min = 1))]
    page: u32,
    /// Keyword results per page, from 1 to 50. Exact codes return all system matches.
    #[serde(default = "size")]
    #[schemars(range(min = 1, max = 50))]
    page_size: u32,
}

// Keep the generated top-level fields available to form clients. Serde treats
// omitted and null queries alike, and an omitted codes array defaults to [].
fn search_modes(schema: &mut schemars::Schema) {
    schema.insert(
        "oneOf".into(),
        json!([
            {"required":["query"], "properties":{
                "query":{"type":"string","pattern":r"\S"},
                "codes":{"maxItems":0}
            }},
            {"required":["codes"], "properties":{
                "query":{"type":"null"},
                "codes":{"minItems":1,"uniqueItems":true,"items":{"pattern":"^[Cc][0-9]+$"}},
                "page":{"const":first()}, "page_size":{"const":size()}
            }}
        ]),
    );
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

    fn projection(&self) -> Result<Vec<&str>, Problem> {
        let keys = filters::columns(&self.attributes, &self.filters);
        if keys.iter().any(|key| !compare::supported_key(key)) {
            return Err(invalid(
                "Use specification and filter keys of 1 to 128 characters without surrounding spaces. Omit credentials, URL, datasheet and 3D model fields.",
            ));
        }
        Ok(keys)
    }
}
impl Action for Search {
    async fn run(mut self) -> Outcome {
        self.validate()?;
        let criteria = filters::prepare(&self.filters)?;
        let mut input = json!(self);
        input["attributes"] = json!(self.projection()?);
        let (editor, mut data) = editor::query(&self.target, SEARCH, input).await?;
        check(&data)?;
        if !data["items"].is_array() || !data["missing"].is_array() {
            return Err(INVALID_REPLY);
        }
        filters::summarize(
            &mut data,
            &criteria,
            &self.attributes,
            !self.codes.is_empty(),
        )?;
        data["editor"] = json!(editor);
        Ok(data)
    }
}

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Counts and number comparison. Check device.symbol_geometry_status and
    /// device.footprint_geometry_status for absent or conflicting geometry.
    #[default]
    Summary,
    /// Local symbol coordinates and pin lengths in 10 mil, rotation in degrees.
    Pins,
    /// Local footprint pad positions and sizes in mil, rotation in degrees.
    Pads,
    /// Short scalar attributes only. Sensitive keys, model data and links are omitted.
    /// device.datasheet can contain a restricted HTTPS reference. Its content is never fetched.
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
        let (editor, data) = editor::query(&self.target, INSPECT, json!(self)).await?;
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
    fn search_rejects_private_attribute_and_filter_keys_before_contacting_the_library() {
        for key in [
            "API_key",
            "Data Sheet",
            "3D Model Transform",
            "token",
            "URL",
        ] {
            for input in [
                json!({"project":"p","query":"model","attributes":[key]}),
                json!({"project":"p","codes":["C1"],"filters":[{"key":key,"op":"eq","value":"v"}]}),
            ] {
                let search: Search = serde_json::from_value(input).unwrap();
                assert!(search.projection().is_err());
            }
        }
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
