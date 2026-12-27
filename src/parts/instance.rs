//! Compare a single live part with project-library geometry, without a candidate.
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    schematic::{invalid, page_error},
};

const QUERY: &str = concat!(
    include_str!("../editor/page.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/parts_instance.js")
);

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Counts for the active instance, selected symbol unit and project footprint.
    #[default]
    Summary,
    /// Live pins in page coordinates (10 mil).
    Pins,
    /// Project symbol pins in local coordinates (10 mil), only the placed unit.
    SymbolPins,
    /// Project footprint pads in local coordinates (mil), not board placements.
    Pads,
    /// Counts and unique IDs per exact trimmed number, preserving leading zeroes.
    Numbers,
    /// Direct instance ATTR records on the active page. Large and model values are omitted.
    Attributes,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Instance {
    /// Exact display name of the open project.
    project: String,
    /// Exact project UUID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active schematic page UUID.
    page_id: String,
    /// Ordinary component primitive ID on that page from schematic.page.
    id: String,
    #[serde(default)]
    view: View,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Default)]
pub(super) struct Terminals<'a> {
    total: Option<usize>,
    unnumbered: usize,
    pub(super) invalid: usize,
    ids: BTreeMap<&'a str, usize>,
    pub(super) groups: BTreeMap<&'a str, Vec<&'a Value>>,
}

impl<'a> Terminals<'a> {
    pub(super) fn read(value: &'a Value) -> Result<Self, Problem> {
        let mut index = Self::default();
        if value.is_null() {
            return Ok(index);
        }
        let rows = value.as_array().ok_or(INVALID_REPLY)?;
        index.total = Some(rows.len());
        for row in rows {
            if let Some(id) = row["id"].as_str().filter(|s| !s.trim().is_empty()) {
                *index.ids.entry(id).or_default() += 1;
            }
            match row["number_status"].as_str() {
                Some("unnumbered") => index.unnumbered += 1,
                Some("invalid") => index.invalid += 1,
                Some("present") => {
                    let n = row["number"]
                        .as_str()
                        .filter(|s| !s.trim().is_empty())
                        .ok_or(INVALID_REPLY)?;
                    index.groups.entry(n).or_default().push(row);
                }
                _ => return Err(INVALID_REPLY),
            }
        }
        Ok(index)
    }

    pub(super) fn counts(&self) -> Value {
        let Some(total) = self.total else {
            return Value::Null;
        };
        json!({"total":total,"distinct_numbers":self.groups.len(),
            "repeated_numbers":self.groups.values().filter(|r|r.len()>1).count(),
            "unnumbered":self.unnumbered,"invalid_numbers":self.invalid,
            "missing_or_repeated_ids":total-self.ids.values().filter(|&&n|n==1).count()})
    }

    pub(super) fn count(&self, n: &str) -> Option<usize> {
        self.total.map(|_| self.groups.get(n).map_or(0, Vec::len))
    }

    pub(super) fn unique(&self, n: &str) -> Option<&Value> {
        let [row] = self.groups.get(n)?.as_slice() else {
            return None;
        };
        (self.ids.get(row["id"].as_str()?) == Some(&1)).then_some(*row)
    }
}

fn same_position(part: &Value, live: &Value, pin: &Value) -> Option<bool> {
    let angle = part["rotation"].as_f64()?.rem_euclid(360.);
    let (x, y) = (pin["x"].as_f64()?, pin["y"].as_f64()?);
    let (x, y) = match angle {
        0. => (x, y),
        90. => (-y, x),
        180. => (-x, -y),
        270. => (y, -x),
        _ => return None,
    };
    let x = part["x"].as_f64()? + if part["mirror"].as_bool()? { -x } else { x };
    let y = part["y"].as_f64()? + y;
    let (u, v) = (live["x"].as_f64()?, live["y"].as_f64()?);
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    let scale = [x, y, u, v].into_iter().map(f64::abs).fold(1., f64::max);
    Some((x - u).hypot(y - v) <= 64. * f64::EPSILON * scale)
}

fn comparison(data: &Value) -> Result<(Value, Vec<Value>), Problem> {
    let read = |k: &str| Terminals::read(data.get(k).ok_or(INVALID_REPLY)?);
    let live = read("pins")?;
    let symbol = read("symbol_pins")?;
    let pads = read("pads")?;
    let sets = [&live, &symbol, &pads];
    let numbers: BTreeSet<_> = sets.iter().flat_map(|s| s.groups.keys().copied()).collect();
    let disagree = ["device", "symbol", "footprint"]
        .iter()
        .any(|&key| data["references"][key]["id_agreement"] == false);
    let mut statuses = BTreeMap::new();
    let mut rows = Vec::new();
    for n in numbers {
        let counts = sets.map(|index| index.count(n));
        let unique = sets.map(|index| index.unique(n));
        let position = unique[0]
            .zip(unique[1])
            .and_then(|(a, b)| same_position(&data["instance"], a, b));
        let status = if disagree {
            "reference_disagreement"
        } else if sets.iter().any(|s| s.invalid != 0) {
            "invalid_numbers"
        } else {
            match counts {
                [None, _, _] | [_, None, _] | [_, _, None] => "unavailable",
                [Some(0), Some(0), _] => "pad_only",
                [Some(0), _, _] => "no_live_pin",
                [_, Some(0), _] => "no_symbol_pin",
                [Some(2..), _, _] | [_, Some(2..), _] => "multiple_pins",
                [_, _, Some(0)] => "no_pad",
                [_, _, Some(2..)] => "multiple_pads",
                _ if unique.contains(&None) => "ambiguous_id",
                _ => "one_each",
            }
        };
        *statuses.entry(status).or_insert(0usize) += 1;
        let [pin_id, symbol_pin_id, pad_id] = unique.map(|row| row.map(|r| &r["id"]));
        rows.push(json!({"number":n,"status":status,"pins":counts[0],"symbol_pins":counts[1],"pads":counts[2],
            "pin_id":pin_id,"symbol_pin_id":symbol_pin_id,"pad_id":pad_id,"position_agrees":position}));
    }
    Ok((
        json!({"pins":live.counts(),"symbol_pins":symbol.counts(),"pads":pads.counts(),
        "numbers":rows.len(),"number_states":statuses,
        "different_positions":rows.iter().filter(|r|r["position_agrees"]==false).count(),
        "positions_unknown":rows.iter().filter(|r|r["position_agrees"].is_null()).count()}),
        rows,
    ))
}

fn footprint_evidence(link: &Value, library: &Value) -> bool {
    let id = |v: &Value| v.as_str().is_some_and(|s| !s.trim().is_empty());
    let attr = &link["page_attribute"];
    let page = &attr["id"];
    let live = &link["reported"]["id"];
    let (basis, lookup) = match (attr["status"].as_str(), id(page), id(live)) {
        (Some("present"), true, true) if page == live => ("page_and_getter", Some(page)),
        (Some("present"), true, true) => ("conflicting", None),
        (Some("present"), true, false) => ("page_attribute", Some(page)),
        (Some("empty" | "absent"), false, true) => ("getter_only", Some(live)),
        (Some("empty" | "absent" | "invalid" | "ambiguous"), false, _) => ("unavailable", None),
        _ => return false,
    };
    if link["association_basis"] != basis
        || link["lookup_id"] != json!(lookup)
        || link["id_agreement"] != json!((id(page) && id(live)).then_some(page == live))
    {
        return false;
    }
    let Some(item) = link.get("project_item") else {
        return false;
    };
    let verified = item.is_object()
        && lookup.is_some()
        && lookup == item.get("id")
        && id(library)
        && &item["library_id"] == library;
    if !item.is_null() && !verified {
        return false;
    }
    match (lookup, link["status"].as_str()) {
        (None, Some("identity_mismatch")) => basis == "conflicting",
        (None, Some("missing_reference")) => {
            matches!(attr["status"].as_str(), Some("empty" | "absent"))
        }
        (None, Some("invalid_reference")) => {
            matches!(attr["status"].as_str(), Some("invalid" | "ambiguous"))
        }
        (Some(_), Some("project_library_unavailable")) => !id(library),
        (Some(_), Some("present" | "invalid_geometry")) => verified,
        (Some(_), Some("unavailable" | "identity_mismatch")) => id(library),
        _ => false,
    }
}

impl Instance {
    fn report(&self, data: Value) -> Outcome {
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "part_missing" => Problem {
                    code: "part_missing",
                    message: "The active page has no ordinary part with that primitive ID.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "Cannot verify the active page source.",
                },
                "instance_changed" => Problem {
                    code: "instance_changed",
                    message: "The source, part or project library changed during inspection. Read the instance again.",
                },
                "instance_incomplete" => Problem {
                    code: "instance_incomplete",
                    message: "The page source does not identify one matching live instance. Check the active page and component ID.",
                },
                "instance_size" => Problem {
                    code: "instance_size",
                    message: "This instance exceeds the supported pin, pad or attribute count.",
                },
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id || data["instance"]["id"] != self.id {
            return Err(editor::CHANGED);
        }
        if !data["observed_at"].is_string()
            || !data["attributes"].is_array()
            || !data["references"]["device"]["status"].is_string()
            || !footprint_evidence(
                &data["references"]["footprint"],
                &data["project_library_id"],
            )
        {
            return Err(INVALID_REPLY);
        }
        for (kind, rows) in [("symbol", "symbol_pins"), ("footprint", "pads")] {
            let link = &data["references"][kind];
            if !link["status"].is_string()
                || (link["status"] == "present") != data[rows].is_array()
                || (data[rows].is_array()
                    && (!link["lookup_id"].is_string() || !data["project_library_id"].is_string()))
            {
                return Err(INVALID_REPLY);
            }
        }
        let (summary, numbers) = comparison(&data)?;
        let values = match self.view {
            View::Summary => Some(std::slice::from_ref(&summary)),
            View::Numbers => ["pins", "symbol_pins", "pads"]
                .iter()
                .any(|&k| data[k].is_array())
                .then_some(numbers.as_slice()),
            View::Pins => data["pins"].as_array().map(Vec::as_slice),
            View::SymbolPins => data["symbol_pins"].as_array().map(Vec::as_slice),
            View::Pads => data["pads"].as_array().map(Vec::as_slice),
            View::Attributes => data["attributes"].as_array().map(Vec::as_slice),
        };
        let mut out = self.paging.rows(values.unwrap_or_default());
        out["available"] = json!(values.is_some());
        out["summary"] = summary;
        out["view"] = json!(self.view);
        out["units"] =
            json!({"pins":"10 mil","symbol_pins":"10 mil","pads":"mil","rotation":"deg"});
        for key in [
            "page",
            "instance",
            "references",
            "project_library_id",
            "project_device",
            "observed_at",
        ] {
            out[key] = data[key].clone();
        }
        out["scope"] = json!(
            "Active page and current project library only. Reported library pairs do not identify a verified original source. Device defaults are not substituted for instance references. Counts cover the placed unit only. one_each describes observed numbers, not connectivity or fit. Position compares live pins to projected symbol points for quarter turns only. No saves or external library queries."
        );
        Ok(out)
    }
}

impl Action for Instance {
    async fn run(self) -> Outcome {
        self.paging.check()?;
        if [&self.project, &self.project_id, &self.page_id, &self.id]
            .iter()
            .any(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Supply the exact project name, project ID, active page ID and component ID.",
            ));
        }
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, data) =
            editor::query(&target, QUERY, json!({"page_id":self.page_id,"id":self.id})).await?;
        let mut result = self.report(data)?;
        result["editor"] = json!(info);
        Ok(result)
    }
}
