//! Read-only, exact-number evidence for two existing project assets.
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    Action, INVALID_REPLY, Outcome, Paging, Problem, editor, invalid,
    library::{Libraries, check, identifier, text},
};

const SCRIPT: &str = concat!(
    include_str!("../editor/parts_fields.js"),
    "\n",
    include_str!("../editor/parts_binding.js")
);

#[derive(Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Scope {
    /// Require both metadata owners to equal the selected project library.
    #[default]
    ProjectAssets,
    /// Compare two observations of terminal numbers using only the official "project" worker.
    /// Metadata may report other owners. This does not verify an asset binding.
    ProjectGeometry,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Binding {
    #[serde(flatten)]
    target: Libraries,
    /// Exact project library_id from parts.libraries. System and other libraries are excluded.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    library_id: String,
    #[serde(default)]
    scope: Scope,
    /// Existing component symbol UUID in this project library, from parts.assets.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    symbol_id: String,
    /// Existing footprint UUID in the same project library.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    footprint_id: String,
    /// Exact complete set of declared units from parts.asset. Required for multi-unit symbols.
    /// Up to 32 unique, nonblank unit names without surrounding spaces. Omit for the unnamed default.
    #[schemars(length(max = 32))]
    sub_parts: Option<Vec<String>>,
    /// Optional digest from a previous page. Reject changed terminal evidence rather than mixing pages.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_mapping_sha256: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Binding {
    fn validate(&self) -> Result<(), Problem> {
        self.paging.check()?;
        if self.scope == Scope::ProjectGeometry && self.library_id != "project" {
            return Err(invalid(
                "project_geometry requires the official project library marker 'project'.",
            ));
        }
        if ![&self.library_id, &self.symbol_id, &self.footprint_id]
            .iter()
            .all(|s| identifier(s))
        {
            return Err(invalid(
                "Supply exact project library_id, symbol_id and footprint_id from parts.libraries and parts.assets.",
            ));
        }
        if let Some(names) = &self.sub_parts {
            check_units(names)?;
        }
        if self.expected_mapping_sha256.as_deref().is_some_and(|s| {
            s.len() != 64
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
        }) {
            return Err(invalid(
                "Use the entire lowercase mapping_sha256 from an earlier page.",
            ));
        }
        Ok(())
    }

    fn input(&self) -> Value {
        json!({"op":"binding","library_id":self.library_id,"asset_type":"binding",
            "symbol_id":self.symbol_id,"footprint_id":self.footprint_id,"sub_parts":self.sub_parts,"scope":self.scope})
    }

    fn report(&self, mut data: Value, window_id: &str) -> Outcome {
        match data["issue"].as_str() {
            Some("binding_changed") => {
                return Err(Problem {
                    code: "binding_changed",
                    message: "Two project-worker observations differed. Start again at offset zero and recheck the asset IDs and units.",
                });
            }
            Some("library_unavailable") => {
                return Err(Problem {
                    code: "library_unavailable",
                    message: "Use the current project's available library_id from parts.libraries.",
                });
            }
            Some("component_symbol_required") => {
                return Err(invalid(
                    "Choose an ordinary component symbol (type 2) from the project library.",
                ));
            }
            Some("binding_too_large") => {
                return Err(invalid(
                    "The binding check requires a complete set of up to 4096 symbol pins and 10000 footprint pads.",
                ));
            }
            Some("unit_unresolved") => {
                return Err(invalid(
                    "Use parts.asset summary and provide the complete unique sub_parts set. Every requested unit must be confirmed by the host.",
                ));
            }
            _ => check(&data, &self.input())?,
        }
        if data["role"] != "project"
            || data["scope"] != json!(self.scope)
            || data["symbol_id"] != self.symbol_id
            || data["footprint_id"] != self.footprint_id
        {
            return Err(INVALID_REPLY);
        }
        let observations = if self.scope == Scope::ProjectGeometry {
            2
        } else {
            1
        };
        let owners: [String; 2] =
            serde_json::from_value(data["metadata_owners"].take()).map_err(|_| INVALID_REPLY)?;
        if data["observation_count"] != observations
            || owners.iter().any(|owner| !identifier(owner))
            || (self.scope == Scope::ProjectAssets
                && owners.iter().any(|owner| owner != &self.library_id))
            || (self.scope == Scope::ProjectGeometry && self.library_id != "project")
        {
            return Err(INVALID_REPLY);
        }
        let units: Vec<String> =
            serde_json::from_value(data["sub_parts"].take()).map_err(|_| INVALID_REPLY)?;
        if check_units(&units).is_err()
            || (self.sub_parts.is_some() || units.len() > 1)
                && !self.sub_parts.as_ref().is_some_and(|names| {
                    names.len() == units.len() && units.iter().all(|u| names.contains(u))
                })
        {
            return Err(INVALID_REPLY);
        }
        let geometry_owners: Vec<bool> =
            serde_json::from_value(data["geometry_owner_reported"].take())
                .map_err(|_| INVALID_REPLY)?;
        if geometry_owners.len() != units.len().max(1) + 1 {
            return Err(INVALID_REPLY);
        }
        // Exclude the capture time and paging options. This is a digest of the
        // observation, not a project revision or a token authorizing an edit.
        let rows = data["items"].take();
        let digest = crate::outputs::sha256(
            &serde_json::to_vec(&json!([
                self.target.target()?.project_id,
                window_id,
                self.library_id,
                self.scope,
                owners,
                geometry_owners,
                self.symbol_id,
                self.footprint_id,
                units,
                rows
            ]))
            .map_err(|_| INVALID_REPLY)?,
        );
        if self
            .expected_mapping_sha256
            .as_ref()
            .is_some_and(|s| s != &digest)
        {
            return Err(Problem {
                code: "binding_changed",
                message: "The observed binding changed. Start again at offset zero without the previous expected_mapping_sha256.",
            });
        }
        let mut result = classify(rows, units.len().max(1), &self.paging)?;
        result["source"] = json!("project");
        result["library_id"] = json!(self.library_id);
        result["symbol_id"] = json!(self.symbol_id);
        result["footprint_id"] = json!(self.footprint_id);
        result["sub_parts"] = json!(units);
        result["mapping_sha256"] = json!(digest);
        result["observed_at"] = data["observed_at"].take();
        result["scope"] = json!(self.scope);
        result["observation_count"] = json!(observations);
        result["metadata"] = json!({"symbol_library_match":owners[0]==self.library_id,
            "footprint_library_match":owners[1]==self.library_id});
        result["association_verified"] = json!(false);
        result["scope_note"] = json!(
            "Exact pin/pad labels across all declared symbol units and one footprint. No device created. No check of electrical meaning, geometry, fit, or host support for writing a binding."
        );
        Ok(result)
    }
}

fn check_units(names: &[String]) -> Result<(), Problem> {
    let mut distinct = BTreeSet::new();
    if names.len() > 32
        || names
            .iter()
            .any(|s| !text(s, 160) || s.trim() != s || !distinct.insert(s))
    {
        return Err(invalid(
            "Specify the complete set of up to 32 distinct nonblank unit names without surrounding spaces.",
        ));
    }
    Ok(())
}

impl Action for Binding {
    async fn run(self) -> Outcome {
        self.validate()?;
        let target = self.target.target()?;
        let (info, data) = editor::query(&target, SCRIPT, self.input()).await?;
        let mut result = self.report(data, &info.window_id())?;
        result["editor"] = json!(info);
        Ok(result)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    unit: Option<usize>,
    index: usize,
    id: Option<String>,
    number: Option<String>,
    state: String,
    role: String,
}

#[derive(Default)]
struct Group<'a> {
    pins: Vec<&'a Entry>,
    pads: Vec<&'a Entry>,
}

type IdCounts<'a> = BTreeMap<(Option<usize>, &'a str), usize>;

impl Entry {
    fn unique(&self, counts: &IdCounts<'_>) -> bool {
        self.id
            .as_deref()
            .is_some_and(|id| counts.get(&(self.unit, id)) == Some(&1))
    }

    fn standalone(&self) -> Option<&'static str> {
        // Mechanical candidates and test pads are not assumed to be signal
        // terminals, including when the library happens to number them.
        match self.role.as_str() {
            "mechanical_candidate" => Some("mechanical_candidate"),
            "test" => Some("test_pad"),
            "marker" => Some("marker"),
            "unknown" => Some("unknown_pad"),
            _ => match (self.unit.is_some(), self.state.as_str()) {
                (_, "present") => None,
                (true, "compound") => Some("compound_pin"),
                (false, "compound") => Some("compound_pad"),
                (true, "unnumbered") => Some("unnumbered_pin"),
                (false, "unnumbered") => Some("unnumbered_pad"),
                (true, _) => Some("invalid_pin"),
                (false, _) => Some("invalid_pad"),
            },
        }
    }

    fn validate(&self, units: &mut [usize], pads: &mut usize) -> Result<(), Problem> {
        let next = match (self.unit, self.role.as_str()) {
            (Some(i), "pin") => units.get_mut(i).ok_or(INVALID_REPLY)?,
            (None, "pad" | "test" | "marker" | "mechanical_candidate" | "unknown") => pads,
            _ => return Err(INVALID_REPLY),
        };
        if *next != self.index
            || self.id.as_deref().is_some_and(|v| !text(v, 160))
            || !match self.state.as_str() {
                "present" | "compound" => self
                    .number
                    .as_deref()
                    .is_some_and(|v| text(v, 160) && v.trim() == v),
                "unnumbered" | "invalid" => self.number.is_none(),
                _ => false,
            }
        {
            return Err(INVALID_REPLY);
        }
        *next += 1;
        Ok(())
    }
}

impl Group<'_> {
    fn status(&self, counts: &IdCounts<'_>, pin_gaps: bool, pad_gaps: bool) -> &'static str {
        match (self.pins.len(), self.pads.len()) {
            (2.., 2..) => "multiple_both",
            (2.., _) => "multiple_pins",
            (_, 2..) => "multiple_pads",
            (1, 0) if !pad_gaps => "missing_pad",
            (0, 1) if !pin_gaps => "missing_pin",
            (1, 1) if self.pins[0].unique(counts) && self.pads[0].unique(counts) => "matched",
            _ => "unknown",
        }
    }
}

fn page_entry(number: Option<&str>, status: &str, group: &Group<'_>, ids: &IdCounts<'_>) -> Value {
    let sample = |entries: &[&Entry]| {
        entries
            .iter()
            .take(4)
            .map(|e| {
                json!({"unit":e.unit,"index":e.index,"id":e.id,"unique_id":e.unique(ids),
           "role":e.role,"number_status":e.state})
            })
            .collect::<Vec<_>>()
    };
    json!({"number":number,"status":status,"pin_count":group.pins.len(),"pad_count":group.pads.len(),
        "pins":sample(&group.pins),"pads":sample(&group.pads),
        "omitted_pins":group.pins.len().saturating_sub(4),"omitted_pads":group.pads.len().saturating_sub(4)})
}

fn classify(rows: Value, unit_count: usize, paging: &Paging) -> Outcome {
    let entries: Vec<Entry> = serde_json::from_value(rows).map_err(|_| INVALID_REPLY)?;
    let mut units = vec![0usize; unit_count];
    let mut pad_count = 0usize;
    let mut ids = IdCounts::new();
    let mut groups = BTreeMap::<&str, Group<'_>>::new();
    let mut extras = Vec::new();
    for entry in &entries {
        entry.validate(&mut units, &mut pad_count)?;
        if let Some(id) = entry.id.as_deref() {
            *ids.entry((entry.unit, id)).or_default() += 1;
        }
        if let Some(reason) = entry.standalone() {
            extras.push((reason, entry));
            continue;
        }
        let group = groups
            .entry(entry.number.as_deref().ok_or(INVALID_REPLY)?)
            .or_default();
        if entry.unit.is_some() {
            group.pins.push(entry);
        } else {
            group.pads.push(entry);
        }
    }
    let pin_count = entries.len() - pad_count;
    if pin_count > 4096 || pad_count > 10000 {
        return Err(INVALID_REPLY);
    }
    let empty_units = units.iter().filter(|&&n| n == 0).count();
    let pin_gaps = empty_units > 0 || extras.iter().any(|(_, e)| e.unit.is_some());
    let pad_gaps = pad_count == 0 || extras.iter().any(|(_, e)| e.unit.is_none());
    let mut states = BTreeMap::<&str, usize>::new();
    let mut conflicts = 0usize;
    let mut matched = 0usize;
    let mut items = Vec::new();
    let total = groups.len() + extras.len();
    let mut add = |number: Option<&str>, status: &'static str, group: &Group<'_>, index: usize| {
        *states.entry(status).or_default() += 1;
        match status {
            "matched" => matched += 1,
            "missing_pin" | "missing_pad" | "multiple_pins" | "multiple_pads" | "multiple_both" => {
                conflicts += 1
            }
            _ => {}
        }
        if index >= paging.offset as usize && items.len() < paging.limit as usize {
            items.push(page_entry(number, status, group, &ids));
        }
    };
    for (index, (number, group)) in groups.iter().enumerate() {
        add(
            Some(number),
            group.status(&ids, pin_gaps, pad_gaps),
            group,
            index,
        );
    }
    for (i, (reason, entry)) in extras.into_iter().enumerate() {
        let mut group = Group::default();
        if entry.unit.is_some() {
            group.pins.push(entry);
        } else {
            group.pads.push(entry);
        }
        add(entry.number.as_deref(), reason, &group, groups.len() + i);
    }
    let complete = matched > 0 && matched == total && empty_units == 0;
    let status = if conflicts > 0 {
        "conflict"
    } else if complete {
        "matched"
    } else {
        "unknown"
    };
    let start = (paging.offset as usize).min(total);
    let end = start + items.len();
    Ok(
        json!({"status":status,"summary":{"pins":pin_count,"pads":pad_count,"pins_by_unit":units,
        "number_groups":groups.len(),"empty_units":empty_units,"matched":matched,"conflicts":conflicts,
        "unknown":total-conflicts-matched,"states":states,
        "missing_or_repeated_ids":entries.iter().filter(|e|!e.unique(&ids)).count()},
        "offset":paging.offset,"total":total,"items":items,"next_offset":(end<total).then_some(end)}),
    )
}
