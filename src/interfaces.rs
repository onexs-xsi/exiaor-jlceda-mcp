//! Read named interfaces, repeated component identities and page-addressed source observations.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, Target},
    paging::Paging,
    schematic::{invalid, page_error},
};

const QUERY: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/interfaces.js")
);

#[derive(Clone, Copy, Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Inventory and counts for components returned by the loaded-page API.
    #[default]
    Summary,
    /// Pages listed under the current parent schematic, including pages with unknown load state.
    Pages,
    /// Exact network names of ports, flags and off-page connectors, grouped by reported name.
    NetNames,
    /// Individual ports, flags and off-page connectors, including unnamed markers.
    Markers,
    /// Exact designator groups, including evidence for possible multiple units and collisions.
    Designators,
    /// Nonblank unique IDs grouped by the designators and units that use them.
    Aliases,
    /// Individual ordinary component instances returned by the loaded-page API.
    Parts,
    /// Resolve an exact id or designator in the source of each paginated sibling page. With target_page alone, probe one page by paginated loaded ordinary component IDs.
    Source,
    /// Pins from one exact page and source component selector, in native units of 10 mil.
    SourcePins,
    /// Reported source property names and values for one exact page and component selector.
    SourceProperties,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Exact name of the project in the visible desktop window.
    project: String,
    /// Exact project UUID.
    project_id: String,
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact currently active schematic page UUID. Other pages are never opened.
    page_id: String,
    #[serde(default)]
    view: View,
    /// Exact net name for net_names or markers.
    net: Option<String>,
    /// Exact component primitive ID for markers, parts or source views. IDs can recur across pages.
    id: Option<String>,
    /// Exact ordinary component designator for designators, parts or source views.
    designator: Option<String>,
    /// Exact placed component unique ID for aliases or parts.
    unique_id: Option<String>,
    /// Exact sibling page name for pages or source views, including the current page.
    target_page: Option<String>,
    /// Restrict net_names, designators or aliases to groups with multiple occurrences.
    #[serde(default)]
    repeated_only: bool,
    #[serde(flatten)]
    paging: Paging,
}

impl Inspect {
    fn validate(&self) -> Result<(), Problem> {
        self.paging.check()?;
        let source = matches!(
            self.view,
            View::Source | View::SourcePins | View::SourceProperties
        );
        let detailed = matches!(self.view, View::SourcePins | View::SourceProperties);
        if [&self.project, &self.project_id, &self.page_id]
            .iter()
            .any(|s| s.trim().is_empty())
            || [
                &self.net,
                &self.id,
                &self.designator,
                &self.unique_id,
                &self.target_page,
            ]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Project name, project/page UUIDs and supplied selectors must be nonblank.",
            ));
        }
        if (self.net.is_some() && !matches!(self.view, View::NetNames | View::Markers))
            || (self.id.is_some() && !(source || matches!(self.view, View::Markers | View::Parts)))
            || (self.designator.is_some()
                && !(source || matches!(self.view, View::Parts | View::Designators)))
            || (self.unique_id.is_some() && !matches!(self.view, View::Aliases | View::Parts))
            || (self.target_page.is_some() && !(source || matches!(self.view, View::Pages)))
            || (self.repeated_only
                && !matches!(
                    self.view,
                    View::NetNames | View::Designators | View::Aliases
                ))
        {
            return Err(invalid(
                "One or more filters do not apply to the requested interfaces view.",
            ));
        }
        if source
            && ((self.id.is_some() && self.designator.is_some())
                || (self.id.is_none()
                    && self.designator.is_none()
                    && (detailed || self.target_page.is_none()))
                || (detailed && self.target_page.is_none()))
        {
            return Err(invalid(
                "Source reads take one exact id or designator. Pin/property detail also requires target_page. Source with target_page alone probes loaded component IDs.",
            ));
        }
        Ok(())
    }
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.validate()?;
        let target = Target {
            project: self.project,
            project_id: Some(self.project_id),
            window_id: self.window_id.clone(),
        };
        let (info,mut data)=editor::query(&target,QUERY,json!({"page_id":self.page_id,"view":self.view,"id":self.id,
            "designator":self.designator,"unique_id":self.unique_id,"net":self.net,"target_page":self.target_page,
            "repeated_only":self.repeated_only,"offset":self.paging.offset,"limit":self.paging.limit})).await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "tree_changed" => editor::CHANGED,
                "interfaces_size" => Problem {
                    code: "interfaces_size",
                    message: "The native interface inventory exceeded the bounded read size.",
                },
                "page_missing" => Problem {
                    code: "page_missing",
                    message: "No page with that exact name belongs to the active parent schematic.",
                },
                "invalid_data" => editor::INVALID_REPLY,
                other => page_error(other),
            });
        }
        if data["page"]["id"] != self.page_id
            || !data["schematic"]["id"].is_string()
            || data["schematic"]["id"] != data["page"]["schematic_id"]
            || !data["items"].is_array()
        {
            return Err(editor::INVALID_REPLY);
        }
        data["editor"] = json!(info);
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    fn valid(fields: Value) -> bool {
        let mut q = json!({"project":"Sample","project_id":"project-id","page_id":"page-id"});
        q.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        serde_json::from_value::<Inspect>(q).is_ok_and(|q| q.validate().is_ok())
    }
    #[test]
    fn source_selectors_are_explicit_and_page_scoped() {
        assert!(valid(json!({"view":"source","id":"e1"})));
        assert!(valid(json!({"view":"source","target_page":"Sheet 1"})));
        assert!(valid(
            json!({"view":"source_pins","designator":"R1","target_page":"Sheet 2"})
        ));
        assert!(!valid(json!({"view":"source","id":"e1","designator":"R1"})));
        assert!(!valid(json!({"view":"source_properties","id":"e1"})));
        assert!(!valid(json!({"view":"source"})));
    }
    #[test]
    fn inventory_filters_match_the_view() {
        assert!(valid(
            json!({"view":"net_names","net":"CLK","repeated_only":true})
        ));
        assert!(valid(
            json!({"view":"parts","designator":"U1","unique_id":"unit-group"})
        ));
        assert!(!valid(json!({"view":"markers","designator":"R1"})));
        assert!(!valid(json!({"view":"aliases","target_page":"Sheet 1"})));
    }
}
