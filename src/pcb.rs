//! Read and edit the selected project's active PCB without navigating the editor.
pub mod audit;
mod change;
pub mod export;
pub mod write;
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, Info, Target},
    paging::Paging,
    schematic::invalid,
};

const INSPECT: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/pcb_source.js"),
    "\n",
    include_str!("editor/pcb_inspect.js")
);
const DRC: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/pcb_drc.js")
);

#[derive(Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Native counts, layers, named nets and the canvas origin relative to the API data origin, in mil.
    #[default]
    Summary,
    /// Native layer IDs, names, types, lock and display status.
    Layers,
    /// Native lines, arcs and polyline paths on board outline layer 11. Returns the bounds of all these primitives separately. Closure and cutout topology are unchecked.
    Outline,
    /// Placement coordinates (mil), rotation (degrees), layer and footprint. Side follows the layer. No mirror transform is inferred.
    Components,
    /// All native pads by default, including component pads. Restrict to one instance with component_id. shape is the raw native tuple with unverified units. default_pad_mil gives independently matched direct-pad dimensions when available.
    Pads,
    /// Straight line primitives on copper layers, with net, endpoints and width in mil.
    Tracks,
    /// Circular arc primitives on copper layers, with net, endpoints, width in mil and native sweep in degrees.
    Arcs,
    /// Native net names. Connectivity and routed length are not evaluated.
    Nets,
    /// Via centers, hole and outer diameters in mil, native via type and net.
    Vias,
    /// Defined copper pour region boundaries, priority and net. Does not recalculate pours or measure filled copper.
    Copper,
    /// Native text, position (mil), layer, rotation (degrees) and mirror state.
    Texts,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active PCB UUID from project.documents. A different tab is never activated.
    pcb_id: Option<String>,
    #[serde(default)]
    view: View,
    /// Exact primitive ID for outline, components, pads, tracks, arcs, vias, copper or texts.
    id: Option<String>,
    /// Exact native layer ID for layers, components, pads, tracks, arcs, copper or texts.
    layer: Option<u32>,
    /// Exact net for pads, tracks, arcs, nets, vias or copper. An empty string matches a native empty net.
    net: Option<String>,
    /// Exact designator in the components view.
    designator: Option<String>,
    /// In the pads view, read pads from this footprint instance instead of all pads.
    component_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Inspect {
    fn check(&self) -> Result<(), Problem> {
        use View::*;
        self.paging.check()?;
        if [&self.pcb_id, &self.id, &self.component_id, &self.designator]
            .into_iter()
            .flatten()
            .any(|x| x.trim().is_empty())
        {
            return Err(invalid(
                "Provide nonblank IDs and designator when specified.",
            ));
        }
        if (self.id.is_some() && matches!(self.view, Summary | Layers | Nets))
            || (self.layer.is_some() && matches!(self.view, Summary | Outline | Nets | Vias))
            || (self.net.is_some()
                && !matches!(self.view, Pads | Tracks | Arcs | Nets | Vias | Copper))
            || (self.component_id.is_some() && self.view != Pads)
            || (self.designator.is_some() && self.view != Components)
        {
            return Err(invalid(
                "Check eda_schema for the filters supported by this PCB view.",
            ));
        }
        Ok(())
    }
}

fn check_page(data: &Value, pcb_id: Option<&str>, paging: &Paging) -> Result<(), Problem> {
    if let Some(issue) = data.get("issue") {
        return Err(match issue.as_str() {
            Some("no_active_pcb") => Problem {
                code: "no_active_pcb",
                message: "The requested project needs an active PCB editing tab.",
            },
            Some("pcb_changed") => Problem {
                code: "pcb_changed",
                message: "The active PCB or tab did not match throughout the request. Check project.documents.",
            },
            Some("component_missing") => Problem {
                code: "component_missing",
                message: "The active PCB has no matching component.",
            },
            Some("incomplete_drc") => Problem {
                code: "incomplete_drc",
                message: "The editor could not evaluate all PCB rules. A passing result is unavailable.",
            },
            _ => editor::INVALID_REPLY,
        });
    }
    let id = data["pcb"]["id"]
        .as_str()
        .filter(|id| !id.trim().is_empty())
        .ok_or(editor::INVALID_REPLY)?;
    if pcb_id.is_some_and(|expected| expected != id) {
        return Err(Problem {
            code: "pcb_changed",
            message: "The result belongs to a different PCB.",
        });
    }
    let total = data["total"].as_u64().ok_or(editor::INVALID_REPLY)?;
    let offset = u64::from(paging.offset);
    let count = total.saturating_sub(offset).min(u64::from(paging.limit));
    let end = offset + count;
    if data["offset"].as_u64() != Some(offset)
        || data["items"].as_array().map(Vec::len) != Some(count as usize)
        || data.get("next_offset") != Some(&json!((end < total).then_some(end)))
    {
        return Err(editor::INVALID_REPLY);
    }
    Ok(())
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.check()?;
        let (info, mut data) = editor::query(&self.target, INSPECT, json!(self)).await?;
        check_page(&data, self.pcb_id.as_deref(), &self.paging)?;
        if data["view"] != json!(self.view) {
            return Err(editor::INVALID_REPLY);
        }
        data["editor"] = json!(info);
        Ok(data)
    }
}

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum DrcMode {
    /// Run the editor's PCB rule check. This refreshes its last DRC result.
    #[default]
    Run,
    /// Read the editor's last result without rerunning checks. It may predate design changes.
    Last,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Drc {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active PCB UUID from project.documents.
    pcb_id: Option<String>,
    #[serde(default)]
    mode: DrcMode,
    #[serde(flatten)]
    paging: Paging,
}

impl Drc {
    fn result(&self, info: Info, mut data: Value) -> Outcome {
        check_page(&data, self.pcb_id.as_deref(), &self.paging)?;
        let failed = data["failed_rules"].as_u64().ok_or(editor::INVALID_REPLY)?;
        let reported = data["reported_violations"]
            .as_u64()
            .ok_or(editor::INVALID_REPLY)?;
        if data["mode"] != json!(self.mode) {
            return Err(editor::INVALID_REPLY);
        }
        let passed = match data["state"].as_str() {
            Some("passed") if failed == 0 && reported == 0 && data["total"] == 0 => Some(true),
            Some("failed") if failed == 0 => Some(false),
            Some("notChecked" | "checking" | "incomplete") => None,
            _ => return Err(editor::INVALID_REPLY),
        };
        data["passed"] = json!(passed);
        data["editor"] = json!(info);
        Ok(data)
    }
}

impl Action for Drc {
    async fn run(self) -> Outcome {
        self.paging.check()?;
        if self.pcb_id.as_ref().is_some_and(|id| id.trim().is_empty()) {
            return Err(invalid("Provide a nonblank pcb_id."));
        }
        let (info, data) = editor::query(&self.target, DRC, json!(self)).await?;
        self.result(info, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn inspect(mut args: Value) -> Inspect {
        args["project"] = json!("Demo");
        serde_json::from_value(args).unwrap()
    }
    fn info() -> Info {
        Info {
            session: "s".into(),
            editor_version: "1".into(),
            project: "Demo".into(),
            project_id: "project-1".into(),
            mode: "ONLINE".into(),
        }
    }
    #[test]
    fn filters_reject_invalid_views_and_preserve_an_empty_native_net() {
        for args in [
            json!({"view":"summary","id":"p"}),
            json!({"view":"outline","net":"A"}),
            json!({"view":"vias","layer":1}),
            json!({"view":"tracks","component_id":"c"}),
            json!({"view":"pads","designator":"U1"}),
            json!({"pcb_id":" "}),
            json!({"limit":101}),
        ] {
            assert_eq!(inspect(args).check().unwrap_err().code, "invalid_args");
        }
        let q = inspect(
            json!({"project_id":"pr","view":"pads","component_id":"c","net":"","layer":2,"limit":1}),
        );
        q.check().unwrap();
        let args = json!(q);
        assert_eq!(args["net"], "");
        assert!(args.get("project_id").is_none());
    }
    #[test]
    fn tab_and_pagination_mismatches_discard_the_rows() {
        let paging = Paging {
            offset: 2,
            limit: 1,
        };
        let mut data =
            json!({"pcb":{"id":"b"},"items":[{"id":"x"}],"offset":2,"total":4,"next_offset":3});
        check_page(&data, Some("b"), &paging).unwrap();
        assert_eq!(
            check_page(&data, Some("other"), &paging).unwrap_err().code,
            "pcb_changed"
        );
        data["next_offset"] = Value::Null;
        assert!(check_page(&data, None, &paging).is_err());
        data["issue"] = json!("no_active_pcb");
        assert_eq!(
            check_page(&data, None, &paging).unwrap_err().code,
            "no_active_pcb"
        );
    }
    #[test]
    fn a_cached_or_partial_check_cannot_imply_a_clean_design() {
        let q: Drc = serde_json::from_value(json!({"project":"Demo","mode":"last"})).unwrap();
        let mut data = json!({"mode":"last","state":"notChecked","pcb":{"id":"b"},"offset":0,"total":0,"items":[],"next_offset":null,"failed_rules":0,"reported_violations":0});
        assert!(q.result(info(), data.clone()).unwrap()["passed"].is_null());
        data["state"] = json!("passed");
        assert_eq!(q.result(info(), data.clone()).unwrap()["passed"], true);
        data["failed_rules"] = json!(1);
        assert!(q.result(info(), data.clone()).is_err());
        data["state"] = json!("incomplete");
        assert!(q.result(info(), data).unwrap()["passed"].is_null());
    }
}
