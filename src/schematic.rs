//! Queries against the active schematic tab. The host script checks the tab twice.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, Target},
};

const READ_PAGE: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/read_page.js")
);

const PAGE_DETAILS: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/page_geometry.js"),
    "\n",
    include_str!("editor/page_details.js")
);

#[derive(Deserialize, Serialize, Default, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Page counts only. Parts exclude net flags and sheet frames.
    #[default]
    Summary,
    /// All component types, including frames and flags. Use type=part in results for devices.
    Components,
    /// Host wire objects with raw line coordinates in 10 mil units.
    Wires,
    /// Text, position, rotation and explicit font settings. Null styles are unspecified.
    Texts,
    /// Pins of one component, including no-connect flags. Requires component_id.
    Pins,
    /// Active net ports and flags. Exact id and net filters identify observed
    /// owner coordinates, orientation and one candidate endpoint wire_id.
    /// Coincidence does not establish a cross-page electrical connection.
    NetMarkers,
    /// Existing Designator, Name and NET labels of one parent. Includes exact
    /// native label IDs, position, rotation, visibility and source consistency.
    Annotations,
    /// Ordinary part pins with observed no-connect flags, coincident contacts
    /// and source marker evidence. Unknown flags stay null. No electrical verdict.
    NoConnect,
    /// Bounds for one page object by exact id. Reports the editor's box when
    /// available, otherwise observed geometry, limited anchors or an explicit gap.
    Bbox,
    /// Overlap candidates for an explicit rectangular area. Omits page frames.
    /// Coverage is reported. This read cannot certify fit, clearance or DRC.
    Placement,
    /// Named nets on this page's wires only, with counts of wire objects.
    Nets,
    /// Rectangles, circles, polygons and three-point arcs, including bound rectangles.
    Graphics,
    /// Selected primitive IDs on this page.
    Selection,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
enum AnnotationKey {
    Designator,
    Name,
    #[serde(rename = "NET")]
    Net,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PageQuery {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active page ID. Reject a different tab, never activate it.
    page_id: Option<String>,
    #[serde(default)]
    view: View,
    /// Read a stable native source revision for expected_revision in a later
    /// preview. The extra source reads can fail on large documents. Default false.
    #[serde(default)]
    include_revision: bool,
    /// Exact component ID. Required for pins. In no_connect it restricts inspection
    /// to one ordinary part and is required with a local pin id.
    component_id: Option<String>,
    /// Exact native ID within this view. Required for bbox. In pins and no_connect
    /// it identifies a pin within its component. In annotations it identifies the label.
    id: Option<String>,
    /// Exact part or wire ID for annotations. Required in that view only.
    parent_id: Option<String>,
    /// Exact optional annotation key for this parent. Other attributes are excluded.
    key: Option<AnnotationKey>,
    /// Optional no_connect filter. True lists marked pins, false lists unmarked
    /// pins. Omit for all native data including unknown flags.
    marked: Option<bool>,
    /// Required only for placement. [min_x,min_y,max_x,max_y] in 10 mil,
    /// using increasing editor coordinates. Use a box of positive area.
    bounds: Option<[i32; 4]>,
    /// Expand all four sides of placement bounds by this many 10 mil units.
    /// Default 0. Boundary contact counts.
    margin: Option<u32>,
    /// Exact designator in the components view.
    designator: Option<String>,
    /// Exact wire net name in the wires, nets or net_markers view.
    net: Option<String>,
    /// Include custom properties in the components view only.
    #[serde(default)]
    properties: bool,
    /// Number of matching rows to skip.
    #[serde(default)]
    offset: u32,
    /// Maximum number of rows, from 1 to 100.
    #[serde(default = "default_limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
}

fn default_limit() -> u32 {
    20
}

pub fn invalid(message: &'static str) -> Problem {
    Problem {
        code: "invalid_args",
        message,
    }
}

impl PageQuery {
    fn validate(&self) -> Result<(), Problem> {
        use View::*;
        if !(1..=100).contains(&self.limit)
            || [
                &self.page_id,
                &self.component_id,
                &self.parent_id,
                &self.id,
                &self.designator,
                &self.net,
            ]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Supply nonblank IDs or filters and a limit of 1 to 100.",
            ));
        }
        if self.view == Pins && self.component_id.is_none()
            || self.component_id.is_some() && !matches!(self.view, Pins | NoConnect)
            || self.view == NoConnect && self.id.is_some() && self.component_id.is_none()
        {
            return Err(invalid(
                "Use component_id for pins or no_connect. Pins and exact pin ID filters need the parent component.",
            ));
        }
        if self.parent_id.is_some() != (self.view == Annotations)
            || self.key.is_some() && self.view != Annotations
        {
            return Err(invalid(
                "Annotations require parent_id from components or wires. Use an optional exact key Designator, Name or NET.",
            ));
        }
        if self.view == Bbox && self.id.is_none() {
            return Err(invalid("Supply one exact page primitive id for bbox."));
        }
        if self.bounds.is_some() != (self.view == Placement)
            || self.margin.is_some() && self.view != Placement
            || self.bounds.is_some_and(|[x, y, u, v]| x >= u || y >= v)
        {
            return Err(invalid(
                "Use bounds [min_x,min_y,max_x,max_y] with positive area for placement only. Give a nonnegative margin if needed.",
            ));
        }
        if (self.id.is_some() && matches!(self.view, Summary | Nets | Placement))
            || (self.marked.is_some() && self.view != NoConnect)
            || ((self.designator.is_some() || self.properties) && self.view != Components)
            || (self.net.is_some() && !matches!(self.view, Wires | Nets | NetMarkers))
        {
            return Err(invalid(
                "This filter is unavailable for the selected view. Check eda_schema.",
            ));
        }
        Ok(())
    }
}

pub fn page_error(issue: &str) -> Problem {
    match issue {
        "no_active_page" => Problem {
            code: "no_active_page",
            message: "An active schematic page in the selected project is required.",
        },
        "page_changed" => Problem {
            code: "page_changed",
            message: "The active page or tab does not match. Check project.documents.",
        },
        "component_missing" => Problem {
            code: "component_missing",
            message: "No matching component on the active page.",
        },
        "no_pin_data" => Problem {
            code: "no_pin_data",
            message: "The editor did not provide pins for this object.",
        },
        "annotation_parent_missing" => Problem {
            code: "annotation_parent_missing",
            message: "Choose exactly one ordinary part or wire on this page. Inspect components or wires, then supply that parent_id.",
        },
        "annotation_unavailable" => Problem {
            code: "annotation_unavailable",
            message: "Cannot enumerate native labels for this object. Inspect the selected parent and page in the editor.",
        },
        "inventory_changed" => Problem {
            code: "inventory_changed",
            message: "The active page changed during observation. Read the page again when stable.",
        },
        "inventory_unavailable" => Problem {
            code: "inventory_unavailable",
            message: "Cannot establish a stable native source or primitive list on this page.",
        },
        "inventory_too_large" => Problem {
            code: "inventory_too_large",
            message: "This query exceeds the page inspection budget. For pin checks, supply one component_id. For bounds, use bbox with one exact id.",
        },
        _ => editor::INVALID_REPLY,
    }
}

fn parse_response(info: editor::Info, mut data: Value) -> Outcome {
    if let Some(issue) = data.get("issue").and_then(Value::as_str) {
        return Err(page_error(issue));
    }
    if !data["page"]["id"].is_string() || !data["items"].is_array() || !data["total"].is_u64() {
        return Err(editor::INVALID_REPLY);
    }
    data["editor"] = json!(info);
    Ok(data)
}

impl Action for PageQuery {
    async fn run(self) -> Outcome {
        self.validate()?;
        let script = match self.view {
            View::Annotations
            | View::NoConnect
            | View::NetMarkers
            | View::Bbox
            | View::Placement => PAGE_DETAILS,
            _ => READ_PAGE,
        };
        let (info, mut data) = editor::query(&self.target, script, json!(self)).await?;
        editor::read_revision(&mut data, self.include_revision, "page", "SCH_PAGE")?;
        parse_response(info, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn requests_are_typed_and_keep_identity_out_of_the_filter() {
        let q:PageQuery=serde_json::from_value(json!({"project":"Demo","project_id":"p","page_id":"a","view":"components","designator":"R1"})).unwrap();
        q.validate().unwrap();
        let args = json!(q);
        assert!(args.get("project").is_none());
        assert_eq!(args["designator"], "R1");
        assert_eq!(args["limit"], 20);
        assert_eq!(q.target.project, "Demo");
    }
    #[test]
    fn unsupported_filter_combinations_do_not_return_misleading_empty_rows() {
        for mut args in [
            json!({"view":"components","net":"GND"}),
            json!({"view":"texts","properties":true}),
            json!({"view":"pins"}),
            json!({"view":"summary","id":"a"}),
            json!({"view":"wires","component_id":"a"}),
            json!({"page_id":" "}),
        ] {
            args["project"] = json!("Demo");
            let q: PageQuery = serde_json::from_value(args).unwrap();
            assert_eq!(q.validate().unwrap_err().code, "invalid_args");
        }
    }
    #[test]
    fn detailed_queries_need_their_own_identity_and_geometry() {
        let parse = |mut args: Value| {
            args["project"] = json!("Demo");
            serde_json::from_value::<PageQuery>(args)
        };
        for args in [
            json!({"view":"annotations","parent_id":"c","key":"Designator"}),
            json!({"view":"annotations","parent_id":"wire","key":"NET","id":"a"}),
            json!({"view":"no_connect","component_id":"c","id":"pin","marked":false}),
            json!({"view":"net_markers","id":"port","net":"SIGNAL"}),
            json!({"view":"no_connect","marked":true}),
            json!({"view":"bbox","id":"t"}),
            json!({"view":"placement","bounds":[-50,-10,45,80],"margin":2}),
        ] {
            let v = parse(args.clone()).unwrap();
            v.validate().unwrap();
            let echoed = json!(v);
            for (key, item) in args.as_object().unwrap() {
                assert_eq!(echoed[key.as_str()], *item);
            }
        }
        for args in [
            json!({"view":"annotations"}),
            json!({"view":"annotations","parent_id":" "}),
            json!({"view":"components","key":"Name"}),
            json!({"view":"texts","parent_id":"u"}),
            json!({"view":"no_connect","id":"local"}),
            json!({"view":"pins","component_id":"c","marked":false}),
            json!({"view":"bbox"}),
            json!({"view":"bbox","id":"t","margin":2}),
            json!({"view":"placement"}),
            json!({"view":"placement","bounds":[0,0,1,0]}),
            json!({"view":"placement","bounds":[1,2,0,3]}),
            json!({"view":"placement","bounds":[0,0,2,3],"id":"c"}),
        ] {
            assert_eq!(
                parse(args).unwrap().validate().unwrap_err().code,
                "invalid_args"
            );
        }
        for args in [
            json!({"view":"annotations","parent_id":"u","key":"Device"}),
            json!({"view":"placement","bounds":[0,0,1]}),
            json!({"view":"placement","bounds":[0,0,1,2],"margin":-1}),
        ] {
            assert!(parse(args).is_err());
        }
    }

    #[test]
    fn tab_changes_are_rejected_even_if_data_is_present() {
        let info = editor::Info {
            session: "user-session".into(),
            editor_version: "1".into(),
            project: "Demo".into(),
            project_id: "p".into(),
            mode: "ONLINE".into(),
        };
        let value = json!({"issue":"page_changed","items":[{"text":"wrong tab"}]});
        assert_eq!(
            parse_response(info, value).unwrap_err().code,
            "page_changed"
        );
    }
}
