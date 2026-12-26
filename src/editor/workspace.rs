//! Navigation and selection affect editor UI state only. Keep them separate
//! from document previews, receipts and saves. Every change names the project
//! UUID and runs under the same local project lock as document edits.
use std::collections::HashSet;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{INVALID_REPLY, Info, Target, invoke_bound, query, windows};
use crate::{
    catalog::{Access, Action, Outcome, Problem},
    outputs::sha256,
    paging::Paging,
    schematic::invalid,
    state::project_lock,
};

macro_rules! desktop {
    ($($file:literal),+ $(,)?) => {
        concat!(include_str!("desktop.js"),"\n",$(include_str!($file),"\n",)+)
    }
}
const TABS: &str = desktop!("tab_inventory.js", "tabs.js");
const NAVIGATE: &str = desktop!("tab_inventory.js", "navigate.js");
const SELECTION: &str = desktop!("current_document.js", "selection.js", "selection_read.js");
const VIEW: &str = desktop!(
    "source_guard.js",
    "current_document.js",
    "selection.js",
    "view.js"
);

const TABS_CHANGED: Problem = Problem {
    code: "tabs_changed",
    message: "The open tabs or active document could not be confirmed. Read editor.tabs again.",
};
const ACTIVE_CHANGED: Problem = Problem {
    code: "active_changed",
    message: "Check the exact active schematic page or PCB and its tab ID with editor.tabs.",
};
const VIEW_UNKNOWN: Problem = Problem {
    code: "ui_outcome_unknown",
    message: "The editor may already have changed the view. Check editor.tabs or editor.selection before any further action.",
};
const SELECTION_CHANGED: Problem = Problem {
    code: "selection_changed",
    message: "The active tab or selected set changed. Read editor.selection again.",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Bound {
    /// Exact project name in an open user window.
    pub project: String,
    /// Exact project UUID from editor.info.
    pub project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_id: Option<String>,
}

impl Bound {
    pub fn target(&self) -> Result<Target, Problem> {
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        windows::valid(&target)?;
        Ok(target)
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Tabs {
    #[serde(flatten)]
    target: Target,
    /// Require the same editor window, tab list and active document as a previous page.
    expected_revision: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

fn problem(value: &Value) -> Result<(), Problem> {
    match value.get("issue").and_then(Value::as_str) {
        None if value.is_object() && value.get("issue").is_none() => Ok(()),
        Some("tabs_changed") => Err(TABS_CHANGED),
        Some("active_changed") => Err(ACTIVE_CHANGED),
        Some("tab_conflict") => Err(Problem {
            code: "tab_conflict",
            message: "Use a tab_id shown for this exact document by editor.tabs.",
        }),
        Some("document_missing") => Err(Problem {
            code: "document_missing",
            message: "Select an existing page or PCB in this project using project.documents.",
        }),
        Some("primitive_missing") => Err(Problem {
            code: "primitive_missing",
            message: "Each selected ID must have exactly one identifiable primitive record in the active page or PCB.",
        }),
        Some("nothing_selected") => Err(Problem {
            code: "nothing_selected",
            message: "Select at least one primitive before fitting the view to the selection.",
        }),
        Some("selection_changed") => Err(SELECTION_CHANGED),
        Some("selection_unavailable") => Err(Problem {
            code: "selection_unavailable",
            message: "Could not read a complete set of selected primitive IDs.",
        }),
        _ => Err(INVALID_REPLY),
    }
}

fn tabs_revision(info: &Info, data: &Value) -> Result<String, Problem> {
    let binding = data["binding"].as_str().ok_or(INVALID_REPLY)?;
    Ok(sha256(json!([info, binding]).to_string().as_bytes()))
}

fn check_revision(expected: Option<&str>) -> Result<(), Problem> {
    if let Some(s) = expected
        && (s.len() != 64
            || !s
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()))
    {
        return Err(invalid(
            "Use the complete lowercase revision returned by editor.tabs.",
        ));
    }
    Ok(())
}

impl Action for Tabs {
    async fn run(self) -> Outcome {
        self.paging.check()?;
        check_revision(self.expected_revision.as_deref())?;
        let (info, mut data) = query(&self.target, TABS, json!({})).await?;
        problem(&data)?;
        let revision = tabs_revision(&info, &data)?;
        if self
            .expected_revision
            .as_ref()
            .is_some_and(|r| r != &revision)
        {
            return Err(TABS_CHANGED);
        }
        let mut result = self
            .paging
            .rows(data["items"].as_array().ok_or(INVALID_REPLY)?);
        for key in ["active", "unresolved_page_tabs", "unresolved_pcb_tabs"] {
            result[key] = data.get_mut(key).ok_or(INVALID_REPLY)?.take();
        }
        result["editor"] = json!(info);
        result["revision"] = json!(revision);
        Ok(result)
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
enum Navigation {
    /// Activate an existing page or PCB tab. Never opens a missing tab.
    ActivateTab {
        /// Exact tab ID for document_id from editor.tabs.
        tab_id: String,
    },
    /// Activate the only known matching tab, otherwise ask EDA to open the
    /// specified page or PCB in this project. No shell, project or file opens.
    OpenDocument,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Navigate {
    #[serde(flatten)]
    bound: Bound,
    /// Exact page or PCB UUID in this open project from project.documents.
    document_id: String,
    /// If provided, require the tab revision shown by editor.tabs.
    expected_revision: Option<String>,
    change: Navigation,
}

fn check_document(id: Option<&str>, tab_id: Option<&str>) -> Result<(), Problem> {
    if [id, tab_id]
        .into_iter()
        .flatten()
        .any(|v| v.trim().is_empty() || v.len() > 512 || v.chars().any(char::is_control))
    {
        return Err(invalid(
            "Use the complete document and tab IDs from the selected project.",
        ));
    }
    Ok(())
}

async fn ui_action(
    target: &Target,
    script: &'static str,
    payload: Value,
    binding: Option<&Info>,
) -> Outcome {
    let (info, mut data) = invoke_bound(target, script, payload, binding)
        .await
        .map_err(|error| {
            if matches!(
                error.code,
                "invalid_target"
                    | "invalid_window"
                    | "no_matching_window"
                    | "ambiguous_window"
                    | "cli_unavailable"
            ) {
                error
            } else {
                VIEW_UNKNOWN
            }
        })?;
    problem(&data)?;
    if !matches!(
        (data["state"].as_str(), data["verified"].as_bool()),
        (Some("verified"), Some(true)) | (Some("unknown"), Some(false))
    ) {
        return Err(VIEW_UNKNOWN);
    }
    data["editor"] = json!(info);
    Ok(data)
}

impl Action for Navigate {
    const ACCESS: Access = Access::Write;

    async fn run(self) -> Outcome {
        let target = self.bound.target()?;
        let tab_id = match &self.change {
            Navigation::ActivateTab { tab_id } => Some(tab_id.as_str()),
            Navigation::OpenDocument => None,
        };
        check_document(Some(&self.document_id), tab_id)?;
        check_revision(self.expected_revision.as_deref())?;
        let _lock = project_lock(&self.bound.project_id)?;
        let (info, data) = query(&target, TABS, json!({"document_id":self.document_id})).await?;
        problem(&data)?;
        let revision = tabs_revision(&info, &data)?;
        if self.expected_revision.is_some_and(|r| r != revision) {
            return Err(TABS_CHANGED);
        }
        if data["requested"]["id"] != self.document_id {
            return Err(INVALID_REPLY);
        }
        let payload =
            json!({"change":self.change,"document":data["requested"],"binding":data["binding"]});
        ui_action(&target, NAVIGATE, payload, Some(&info)).await
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    #[serde(flatten)]
    target: Target,
    /// Optional exact active page or PCB UUID. Does not switch tabs.
    document_id: Option<String>,
    /// Optional exact active tab ID.
    tab_id: Option<String>,
    /// Previous complete selection, as an unordered array of up to 4096 unique primitive IDs.
    /// If omitted, a wait uses the selection at the start of this call.
    #[schemars(length(max = 4096))]
    previous_ids: Option<Vec<String>>,
    /// Wait for a different selected set for at most this many milliseconds.
    /// Zero reads immediately. A timeout still returns the observed set.
    #[serde(default)]
    #[schemars(range(max = 8000))]
    wait_ms: u32,
    /// Require a previously returned selection_id when continuing a large set.
    expected_selection: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

fn check_ids(ids: &mut [String], min: usize, max: usize) -> Result<(), Problem> {
    if !(min..=max).contains(&ids.len())
        || ids
            .iter()
            .any(|v| v.trim().is_empty() || v.len() > 512 || v.chars().any(char::is_control))
    {
        return Err(invalid(
            "Check the size of the set and provide complete nonblank primitive IDs.",
        ));
    }
    ids.sort();
    if ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(invalid(
            "Every primitive ID in the selection must be unique.",
        ));
    }
    Ok(())
}

impl Action for Selection {
    async fn run(mut self) -> Outcome {
        self.paging.check()?;
        check_document(self.document_id.as_deref(), self.tab_id.as_deref())?;
        if self.wait_ms > 8000
            || self.wait_ms > 0 && (self.paging.offset != 0 || self.expected_selection.is_some())
        {
            return Err(invalid(
                "Use wait_ms from 0 to 8000 on the first page only, without expected_selection.",
            ));
        }
        if let Some(ids) = &mut self.previous_ids {
            check_ids(ids, 0, 4096)?;
        }
        let payload = json!({"document_id":self.document_id,"tab_id":self.tab_id,
            "previous_ids":self.previous_ids,"wait_ms":self.wait_ms});
        let (info, mut data) = query(&self.target, SELECTION, payload).await?;
        problem(&data)?;
        let ids = data.get_mut("ids").ok_or(INVALID_REPLY)?.take();
        let rows = ids.as_array().ok_or(INVALID_REPLY)?;
        let mut unique = HashSet::new();
        if !data["document"]["id"].is_string()
            || !data["document"]["tab_id"].is_string()
            || rows.iter().any(|v| {
                v.as_str()
                    .is_none_or(|id| id.trim().is_empty() || !unique.insert(id))
            })
        {
            return Err(INVALID_REPLY);
        }
        let key = sha256(json!([info, data["document"], rows]).to_string().as_bytes());
        if self.expected_selection.is_some_and(|s| s != key) {
            return Err(SELECTION_CHANGED);
        }
        let mut result = self.paging.rows(rows);
        for key in [
            "document",
            "units",
            "cursor",
            "cursor_status",
            "changed",
            "timed_out",
            "samples",
            "observed_ms",
        ] {
            result[key] = data.get_mut(key).ok_or(INVALID_REPLY)?.take();
        }
        result["editor"] = json!(info);
        result["selection_id"] = json!(key);
        Ok(result)
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
enum ViewChange {
    /// Replace the entire selection. EDA may clear the old set before selecting.
    SetSelection {
        /// 1 to 100 different primitive IDs present in the active source.
        #[schemars(length(min = 1, max = 100))]
        ids: Vec<String>,
        /// After the exact set is observed, also fit the view to it.
        #[serde(default)]
        zoom: bool,
    },
    /// Clear the existing selection. Does not edit the design.
    ClearSelection,
    /// Fit all primitives in this editing tab.
    FitAll,
    /// Fit the view to the nonempty current selection.
    FitSelection,
    /// Fit a rectangular region. Use 10 mil per unit on a page and mil on a PCB.
    FitRegion {
        left: f64,
        right: f64,
        top: f64,
        bottom: f64,
    },
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct View {
    #[serde(flatten)]
    bound: Bound,
    /// Exact active page or PCB UUID.
    document_id: String,
    /// Optional exact active tab ID.
    tab_id: Option<String>,
    /// Optional precondition. Use [] to require no selection.
    #[schemars(length(max = 4096))]
    expected_ids: Option<Vec<String>>,
    change: ViewChange,
}

impl Action for View {
    const ACCESS: Access = Access::Write;
    async fn run(mut self) -> Outcome {
        let target = self.bound.target()?;
        check_document(Some(&self.document_id), self.tab_id.as_deref())?;
        if let Some(ids) = &mut self.expected_ids {
            check_ids(ids, 0, 4096)?;
        }
        match &mut self.change {
            ViewChange::SetSelection { ids, .. } => check_ids(ids, 1, 100)?,
            ViewChange::FitRegion {
                left,
                right,
                top,
                bottom,
            } if *left >= *right
                || *top == *bottom
                || [*left, *right, *top, *bottom]
                    .into_iter()
                    .any(|n| !n.is_finite() || n.abs() > 1e8) =>
            {
                return Err(invalid(
                    "Use left < right, distinct Y coordinates and finite viewport coordinates within +/-100000000.",
                ));
            }
            _ => (),
        }
        let _lock = project_lock(&self.bound.project_id)?;
        let payload = json!({"document_id":self.document_id,"tab_id":self.tab_id,"change":self.change,"expected_ids":self.expected_ids});
        ui_action(&target, VIEW, payload, None).await
    }
}
