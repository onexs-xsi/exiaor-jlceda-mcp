//! Review native netlists without inferring connectivity from drawing geometry.
use std::collections::BTreeMap;

pub mod archive;
mod drc;
pub use drc::Drc;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    schematic::invalid,
};

const NATIVE: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/netlist.js")
);

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Review {
    #[serde(flatten)]
    target: Target,
    /// Optional exact active page ID for checking context. Native netlist scope may span pages.
    page_id: Option<String>,
    /// Defaults to summary.
    #[serde(default)]
    view: View,
    /// Exact designator. Only available for components and pins.
    designator: Option<String>,
    /// Exact net name. Only available for nets and pins.
    net: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Default, Deserialize, schemars::JsonSchema, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Counts and review indicators for the native netlist.
    #[default]
    Summary,
    /// Individual components, IDs, designators, BOM inclusion and part information.
    Components,
    /// Observed pin records. An explicit empty net is ""; an unknown net is null.
    Pins,
    /// Nonempty native net names and observed pin counts. See pin_coverage for missing evidence.
    Nets,
    /// Group included parts by sourcing data and footprint. Unidentified parts stay separate.
    Bom,
    /// Missing/duplicate designators, empty pin nets, single-pin nets and unknown BOM flags. Not DRC errors.
    Findings,
}

#[derive(Deserialize)]
struct Netlist {
    version: String,
    components: Vec<Component>,
}

#[derive(Deserialize, Serialize)]
struct Component {
    id: String,
    designator: Option<String>,
    #[serde(default)]
    name: String,
    #[serde(default)]
    footprint: String,
    #[serde(default)]
    manufacturer: String,
    #[serde(default)]
    manufacturer_part: String,
    #[serde(default)]
    supplier: String,
    #[serde(default)]
    supplier_part: String,
    #[serde(default)]
    bom: String,
    #[serde(skip_serializing)]
    pins: Option<Vec<Pin>>,
    #[serde(default, skip_serializing)]
    invalid_pin_entries: usize,
}

#[derive(Deserialize, Serialize)]
struct Pin {
    entry: Option<String>,
    number: Option<String>,
    #[serde(default)]
    name: String,
    net: Option<String>,
}

#[derive(PartialEq, Eq, PartialOrd, Ord, Serialize)]
struct Material<'a> {
    manufacturer: &'a str,
    manufacturer_part: &'a str,
    supplier: &'a str,
    supplier_part: &'a str,
    footprint: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    ungrouped_id: Option<&'a str>,
}

impl<'a> From<&'a Component> for Material<'a> {
    fn from(c: &'a Component) -> Self {
        let identified = !c.supplier_part.trim().is_empty()
            || (!c.manufacturer.trim().is_empty() && !c.manufacturer_part.trim().is_empty());
        Self {
            manufacturer: &c.manufacturer,
            manufacturer_part: &c.manufacturer_part,
            supplier: &c.supplier,
            supplier_part: &c.supplier_part,
            footprint: &c.footprint,
            ungrouped_id: (!identified).then_some(&c.id),
        }
    }
}

impl Review {
    fn check(&self) -> Result<(), crate::catalog::Problem> {
        self.paging.check()?;
        if [&self.page_id, &self.net, &self.designator]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty())
            || (self.designator.is_some() && !matches!(self.view, View::Components | View::Pins))
            || (self.net.is_some() && !matches!(self.view, View::Nets | View::Pins))
        {
            return Err(invalid(
                "Supply nonblank filters and check the available views for each filter.",
            ));
        }
        Ok(())
    }

    fn analyze(&self, list: &Netlist) -> Value {
        let mut refs = BTreeMap::<&str, usize>::new();
        let mut nets = BTreeMap::<&str, usize>::new();
        let mut materials = BTreeMap::<Material, Vec<(Option<&str>, &str)>>::new();
        let mut total_pins = 0;
        let mut unassigned = 0;
        let mut unknown_pin_nets = 0;
        let mut pins_without_number = 0;
        let mut missing_pin_maps = 0;
        let mut invalid_pin_entries = 0;
        let mut rows = Vec::new();
        let mut findings = Vec::new();
        for c in &list.components {
            let designator = c.designator.as_deref();
            let wanted = self
                .designator
                .as_deref()
                .is_none_or(|s| Some(s) == designator);
            if let Some(s) = designator.filter(|s| !s.trim().is_empty()) {
                *refs.entry(s).or_default() += 1;
            } else {
                findings
                    .push(json!({"issue":"empty_designator","id":c.id,"designator":designator}));
            }
            match c.bom.as_str() {
                "yes" => materials
                    .entry(c.into())
                    .or_default()
                    .push((designator, &c.id)),
                "no" => {}
                _ => findings
                    .push(json!({"issue":"unknown_bom_flag","id":c.id,"designator":designator})),
            }
            if self.view == View::Components && wanted {
                let mut row = json!(c);
                row["pin_map_present"] = json!(c.pins.is_some());
                row["observed_pins"] = json!(c.pins.as_ref().map(Vec::len));
                row["invalid_pin_entries"] = json!(c.invalid_pin_entries);
                rows.push(row);
            }
            invalid_pin_entries += c.invalid_pin_entries;
            if c.invalid_pin_entries != 0 {
                findings.push(json!({"issue":"invalid_pin_entries","id":c.id,"designator":designator,"count":c.invalid_pin_entries}));
            }
            let Some(pins) = &c.pins else {
                missing_pin_maps += 1;
                findings.push(json!({"issue":"missing_pin_map","id":c.id,"designator":designator}));
                continue;
            };
            for pin in pins {
                total_pins += 1;
                if pin.number.as_deref().is_none_or(|s| s.trim().is_empty()) {
                    pins_without_number += 1;
                    findings.push(json!({"issue":"pin_number_unavailable","id":c.id,"designator":designator,"entry":pin.entry}));
                }
                match pin.net.as_deref() {
                    Some("") => {
                        unassigned += 1;
                        findings.push(json!({"issue":"pin_without_net","id":c.id,"designator":designator,"entry":pin.entry,"number":pin.number}));
                    }
                    Some(s) => *nets.entry(s).or_default() += 1,
                    None => {
                        unknown_pin_nets += 1;
                        findings.push(json!({"issue":"pin_net_unknown","id":c.id,"designator":designator,"entry":pin.entry,"number":pin.number}));
                    }
                }
                if self.view == View::Pins
                    && wanted
                    && self
                        .net
                        .as_deref()
                        .is_none_or(|n| Some(n) == pin.net.as_deref())
                {
                    rows.push(json!({"component_id":c.id,"designator":c.designator,"pin":pin}));
                }
            }
        }
        for (designator, count) in refs {
            if count > 1 {
                findings.push(
                    json!({"issue":"repeated_designator","designator":designator,"count":count}),
                );
            }
        }
        let pin_inventory_complete =
            missing_pin_maps == 0 && invalid_pin_entries == 0 && pins_without_number == 0;
        let net_counts_complete = pin_inventory_complete && unknown_pin_nets == 0;
        for (net, count) in &nets {
            if *count == 1 {
                let issue = if net_counts_complete {
                    "single_pin_net"
                } else {
                    "one_observed_pin_on_net"
                };
                findings.push(json!({"issue":issue,"net":net}));
            }
            if self.view == View::Nets && self.net.as_deref().is_none_or(|s| s == *net) {
                rows.push(json!({"net":net,"pins":count}));
            }
        }
        let summary = json!({
            "components":list.components.len(),"pins":total_pins,"pins_without_net":unassigned,
            "unknown_pin_nets":unknown_pin_nets,"missing_pin_maps":missing_pin_maps,"invalid_pin_entries":invalid_pin_entries,
            "nets":nets.len(),"bom_groups":materials.len(),"bom_parts":materials.values().map(Vec::len).sum::<usize>(),
            "review_items":findings.len()
        });
        match self.view {
            View::Summary => rows.push(summary),
            View::Findings => rows = findings,
            View::Bom => {
                for (material, mut members) in materials {
                    members.sort_unstable();
                    let (names, ids): (Vec<_>, Vec<_>) = members.into_iter().unzip();
                    rows.push(
                        json!({"material":material,"quantity":names.len(),"designators":names,"component_ids":ids}),
                    );
                }
            }
            _ => {}
        }
        let mut result = self.paging.rows(&rows);
        result["view"] = json!(self.view);
        result["netlist_version"] = json!(list.version);
        result["pin_coverage"] = json!({"scope":"native_component_records","observed_pins":total_pins,
            "missing_pin_maps":missing_pin_maps,"invalid_pin_entries":invalid_pin_entries,"pins_without_number":pins_without_number,"unknown_pin_nets":unknown_pin_nets,
            "pin_inventory_complete":pin_inventory_complete,"net_counts_complete":net_counts_complete});
        result
    }
}

fn check_context(data: &Value) -> Result<(), crate::catalog::Problem> {
    match data.get("issue").and_then(Value::as_str) {
        Some("project_changed") => Err(editor::CHANGED),
        Some("invalid_netlist") => Err(crate::catalog::Problem {
            code: "invalid_netlist",
            message: "The editor did not return a native schematic netlist with a component map.",
        }),
        Some(issue) => Err(crate::schematic::page_error(issue)),
        None if data["page"]["id"].is_string() => Ok(()),
        _ => Err(INVALID_REPLY),
    }
}

impl Action for Review {
    async fn run(self) -> Outcome {
        self.check()?;
        let (info, data) =
            editor::query(&self.target, NATIVE, json!({"page_id":self.page_id})).await?;
        check_context(&data)?;
        let page = data["page"].clone();
        let list: Netlist = serde_json::from_value(data).map_err(|_| INVALID_REPLY)?;
        let mut result = self.analyze(&list);
        result["page"] = page;
        result["editor"] = json!(info);
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Netlist {
        serde_json::from_value(json!({"version":"2","components":[
          {"id":"one","designator":"R1","supplier_part":"C1","footprint":"0603","bom":"yes","pins":[{"number":"1","net":"A"},{"number":"2","net":""}]},
          {"id":"two","designator":"R2","supplier_part":"C1","footprint":"0603","bom":"yes","pins":[{"number":"1","net":"A"}]},
          {"id":"three","designator":"R2","supplier_part":"C1","footprint":"0402","bom":"yes","pins":[{"number":"3","net":"B"}]},
          {"id":"four","designator":"R4","bom":"yes","pins":[]},
          {"id":"five","designator":"R5","bom":"yes","pins":[]},
          {"id":"six","designator":"R6","bom":"no","pins":[]}
        ]})).unwrap()
    }
    fn request(view: &str) -> Review {
        serde_json::from_value(json!({"project":"Demo","view":view})).unwrap()
    }
    #[test]
    fn bom_preserves_unidentified_parts_and_distinct_packages() {
        let result = request("bom").analyze(&sample());
        assert_eq!(result["total"], 4);
        assert!(
            result["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["designators"] == json!(["R1", "R2"]))
        );
        assert_eq!(
            request("summary").analyze(&sample())["items"][0]["bom_parts"],
            5
        );
    }
    #[test]
    fn native_pins_filter_by_net_and_designator() {
        let mut q = request("pins");
        q.net = Some("A".into());
        assert_eq!(q.analyze(&sample())["total"], 2);
        q.designator = Some("R1".into());
        let row = q.analyze(&sample());
        assert_eq!(row["total"], 1);
        assert_eq!(row["items"][0]["pin"]["number"], "1");
        q.view = View::Summary;
        assert!(q.check().is_err());
    }
    #[test]
    fn netlist_observations_do_not_claim_a_drc_result() {
        let points = request("findings").analyze(&sample());
        assert_eq!(points["total"], 3);
        assert!(points.get("passed").is_none());
        assert_eq!(points["items"][0]["issue"], "pin_without_net");
    }

    #[test]
    fn incomplete_pin_data_keeps_independent_bom_evidence() {
        let list = serde_json::from_value(json!({"version":"2","components":[
            {"id":"a","bom":"yes","supplier_part":"C1","pins":null},
            {"id":"b","bom":"yes","supplier_part":"C1","designator":"U1","pins":[
                {"entry":"n","number":"01","net":"A"},{"entry":"u","number":"2"},
                {"entry":"e","number":"3","net":""},{"entry":"x","net":null}
            ],"invalid_pin_entries":2},
            {"id":"c","designator":"U2","bom":"no","pins":[]}
        ]}))
        .unwrap();
        let summary = request("summary").analyze(&list);
        let counts = &summary["items"][0];
        assert_eq!(counts["pins"], 4);
        assert_eq!(counts["pins_without_net"], 1);
        assert_eq!(counts["unknown_pin_nets"], 2);
        assert_eq!(counts["nets"], 1);
        assert_eq!(counts["bom_parts"], 2);
        let coverage = &summary["pin_coverage"];
        assert_eq!(coverage["missing_pin_maps"], 1);
        assert_eq!(coverage["invalid_pin_entries"], 2);
        assert_eq!(coverage["pins_without_number"], 1);
        assert_eq!(coverage["pin_inventory_complete"], false);
        assert_eq!(coverage["net_counts_complete"], false);
        let bom = request("bom").analyze(&list);
        assert_eq!(bom["items"][0]["quantity"], 2);
        assert_eq!(bom["items"][0]["designators"], json!([null, "U1"]));
        assert_eq!(bom["items"][0]["component_ids"], json!(["a", "b"]));
        let components = request("components").analyze(&list);
        assert_eq!(components["items"][0]["pin_map_present"], false);
        assert!(components["items"][0]["observed_pins"].is_null());
        assert_eq!(components["items"][2]["pin_map_present"], true);
        assert_eq!(components["items"][2]["observed_pins"], 0);
        let findings = request("findings").analyze(&list);
        let issues: Vec<_> = findings["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|r| r["issue"].as_str())
            .collect();
        assert!(issues.contains(&"one_observed_pin_on_net"));
        assert!(!issues.contains(&"single_pin_net"));
        let mut pins = request("pins");
        pins.net = Some("A".into());
        let filtered = pins.analyze(&list);
        assert_eq!(filtered["total"], 1);
        assert_eq!(filtered["items"][0]["pin"]["number"], "01");
        assert_eq!(&filtered["pin_coverage"], coverage);
    }

    #[test]
    fn explicit_empty_map_and_missing_net_have_different_coverage() {
        let list = serde_json::from_value(json!({"version":"2","components":[
            {"id":"a","designator":"R1","bom":"no","pins":[]},
            {"id":"b","designator":"U1","bom":"no","pins":[{"number":"1"}]}
        ]}))
        .unwrap();
        let summary = request("summary").analyze(&list);
        assert_eq!(summary["pin_coverage"]["pin_inventory_complete"], true);
        assert_eq!(summary["pin_coverage"]["net_counts_complete"], false);
        assert_eq!(summary["items"][0]["pins_without_net"], 0);
        let full = request("summary").analyze(&sample());
        assert_eq!(full["pin_coverage"]["net_counts_complete"], true);
    }
}
