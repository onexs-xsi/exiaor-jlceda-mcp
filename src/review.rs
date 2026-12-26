//! Review native netlists without inferring connectivity from drawing geometry.
use std::collections::BTreeMap;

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
const DRC: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/drc.js")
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
    /// Individual pins with their actual native net name, which may be empty.
    Pins,
    /// Nonempty names and connected pin counts.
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
    designator: String,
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
    pins: Vec<Pin>,
}

#[derive(Deserialize, Serialize)]
struct Pin {
    number: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    net: String,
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
        let mut materials = BTreeMap::<Material, Vec<&str>>::new();
        let mut total_pins = 0;
        let mut unassigned = 0;
        let mut rows = Vec::new();
        let mut findings = Vec::new();
        for c in &list.components {
            let wanted = self.designator.as_ref().is_none_or(|x| x == &c.designator);
            if c.designator.trim().is_empty() {
                findings.push(json!({"issue":"empty_designator","id":c.id}));
            } else {
                *refs.entry(&c.designator).or_default() += 1;
            }
            match c.bom.as_str() {
                "yes" => materials.entry(c.into()).or_default().push(&c.designator),
                "no" => {}
                _ => findings.push(json!({"issue":"unknown_bom_flag","designator":c.designator})),
            }
            if self.view == View::Components && wanted {
                rows.push(json!(c));
            }
            for pin in &c.pins {
                total_pins += 1;
                if pin.net.trim().is_empty() {
                    unassigned += 1;
                    findings.push(json!({"issue":"pin_without_net","designator":c.designator,"number":pin.number}));
                } else {
                    *nets.entry(&pin.net).or_default() += 1;
                }
                if self.view == View::Pins
                    && wanted
                    && self.net.as_ref().is_none_or(|n| n == &pin.net)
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
        for (net, count) in &nets {
            if *count == 1 {
                findings.push(json!({"issue":"single_pin_net","net":net}));
            }
            if self.view == View::Nets && self.net.as_deref().is_none_or(|s| s == *net) {
                rows.push(json!({"net":net,"pins":count}));
            }
        }
        let summary = json!({
            "components":list.components.len(),"pins":total_pins,"pins_without_net":unassigned,
            "nets":nets.len(),"bom_groups":materials.len(),"bom_parts":materials.values().map(Vec::len).sum::<usize>(),
            "review_items":findings.len()
        });
        match self.view {
            View::Summary => rows.push(summary),
            View::Findings => rows = findings,
            View::Bom => {
                for (material, mut names) in materials {
                    names.sort_unstable();
                    rows.push(
                        json!({"material":material,"quantity":names.len(),"designators":names}),
                    );
                }
            }
            _ => {}
        }
        let mut result = self.paging.rows(&rows);
        result["view"] = json!(self.view);
        result["netlist_version"] = json!(list.version);
        result
    }
}

fn check_context(data: &Value) -> Result<(), crate::catalog::Problem> {
    match data.get("issue").and_then(Value::as_str) {
        Some("project_changed") => Err(editor::CHANGED),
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

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Drc {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active page ID. The native DRC scope is the current schematic.
    page_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Action for Drc {
    async fn run(self) -> Outcome {
        self.paging.check()?;
        if self.page_id.as_ref().is_some_and(|p| p.trim().is_empty()) {
            return Err(invalid("page_id must be nonblank."));
        }
        let (info, mut data) = editor::query(&self.target, DRC, json!(self)).await?;
        check_context(&data)?;
        if !data["passed"].is_boolean() || !data["items"].is_array() || !data["total"].is_u64() {
            return Err(INVALID_REPLY);
        }
        data["editor"] = json!(info);
        Ok(data)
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
}
