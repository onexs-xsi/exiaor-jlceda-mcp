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
    include_str!("editor/read_page.js")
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
    /// Text primitive contents and positions.
    Texts,
    /// Pins of one component, including no-connect flags. Requires component_id.
    Pins,
    /// Named nets on this page's wires only, with counts of wire objects.
    Nets,
    /// Graphic rectangles, circles and polygons on the active page, including bound rectangles.
    Graphics,
    /// Selected primitive IDs on this page.
    Selection,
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
    /// Primitive ID from the components view. Required only for pins.
    component_id: Option<String>,
    /// Exact primitive ID for components, pins, wires, texts, graphics or selection.
    id: Option<String>,
    /// Exact designator in the components view.
    designator: Option<String>,
    /// Exact wire net name in the wires or nets view.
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
        if self.component_id.is_some() != (self.view == Pins) {
            return Err(invalid(
                "Use component_id only with pins. Every pins query needs one.",
            ));
        }
        if (self.id.is_some() && matches!(self.view, Summary | Nets))
            || ((self.designator.is_some() || self.properties) && self.view != Components)
            || (self.net.is_some() && !matches!(self.view, Wires | Nets))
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
        let (info, data) = editor::query(&self.target, READ_PAGE, json!(self)).await?;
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
