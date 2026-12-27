//! Publish one checked native file. Some host generators may also save edits.
mod formats;
pub(crate) mod transfer;
pub(crate) use formats::workbook;
#[cfg(test)]
mod tests;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    outputs,
    schematic::{invalid, page_error},
};

const EXPORT: &str = concat!(
    include_str!("editor/desktop.js"),
    "\n",
    include_str!("editor/tab_inventory.js"),
    "\n",
    include_str!("editor/save_scope.js"),
    "\n",
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("export/workbook.js"),
    "\n",
    include_str!("export/transfer.js"),
    "\n",
    include_str!("editor/export.js")
);
const MAX_BYTES: usize = 10 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Format {
    /// Native drawing. An explicit page or schematic scope requires confirmed_scope.
    Png,
    /// Native vector drawing. Requires confirmed_scope.
    Svg,
    /// Native PDF if the current editor supports scoped drawing export. Requires confirmed_scope.
    Pdf,
    /// Native BOM CSV. The original encoding is preserved.
    Csv,
    /// Native BOM workbook. Checks ZIP integrity and worksheet links, not cell contents.
    Xlsx,
    /// Native JLCEDA netlist. Requires confirmed_scope.
    Json,
}

#[derive(Clone, Copy, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Scope {
    Page,
    Schematic,
}

struct Plan {
    scope: &'static str,
    basis: &'static str,
    method: &'static str,
}

impl Plan {
    fn guarded(&self) -> bool {
        matches!(
            self.method,
            "getExportDocumentFile" | "getSvgFile" | "getNetlistFile"
        )
    }
}

impl Format {
    fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Svg => "svg",
            Self::Pdf => "pdf",
            Self::Csv => "csv",
            Self::Xlsx => "xlsx",
            Self::Json => "json",
        }
    }

    fn plan(self, scope: Option<Scope>) -> Result<Plan, Problem> {
        let (scope, basis, method) = match (self, scope) {
            (Self::Png, None) => ("native", "host_default", "getPngFile"),
            (Self::Svg, None) => ("native", "host_default", "getSvgFile"),
            (Self::Png | Self::Svg | Self::Pdf, chosen) => (
                if matches!(chosen, Some(Scope::Schematic)) {
                    "schematic"
                } else {
                    "page"
                },
                "explicit",
                "getExportDocumentFile",
            ),
            (_, Some(Scope::Page)) => {
                return Err(invalid(
                    "A page-only BOM or netlist is not supported. Select schematic scope.",
                ));
            }
            (Self::Csv | Self::Xlsx, _) => ("schematic", "schematic_context", "getBomFile"),
            (Self::Json, _) => ("schematic", "schematic_context", "getNetlistFile"),
        };
        Ok(Plan {
            scope,
            basis,
            method,
        })
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Destination {
    /// Exact display name of the currently open project.
    project: String,
    /// Exact project ID from editor.info or project.documents.
    pub(crate) project_id: String,
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active schematic page ID from project.documents.
    page_id: String,
    /// Optional exact parent schematic UUID. A different parent stops the export.
    schematic_id: Option<String>,
    /// Absolute path for a new file with the matching extension. Parent directory must exist.
    pub(crate) output: PathBuf,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Export {
    #[serde(flatten)]
    destination: Destination,
    /// Drawings accept page or schematic. PDF defaults to page. Omit for host-default PNG/SVG. BOM and netlist require schematic context and have no page selector.
    scope: Option<Scope>,
    /// For PDF, SVG, JSON or explicitly scoped PNG only. After reviewing editor.save_scope, supply its exact scope_id to allow a possible native save of pending edits.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    confirmed_scope: Option<String>,
    /// Write one generated file. Multi-file drawing archives cannot be published as a single drawing.
    format: Format,
}

const UNEXPECTED: Problem = Problem {
    code: "unexpected_format",
    message: "Native bytes were missing or inconsistent with the requested format. No file published. The editor may have saved pending edits. Check before retrying.",
};

fn issue(reason: &str) -> Problem {
    let (code, message) = match reason {
        "save_scope_changed" => return editor::SCOPE_CHANGED,
        "schematic_mismatch" => (
            "schematic_mismatch",
            "The active page belongs to a different or unknown schematic.",
        ),
        "export_unsupported" => (
            "export_unsupported",
            "The running editor does not expose this export method. No alternative format or scope was requested.",
        ),
        "export_context_unavailable" => (
            "export_context_unavailable",
            "Cannot verify active page source, parent schematic or page list.",
        ),
        "export_revision_changed" => (
            "export_revision_changed",
            "The source, page inventory or save context changed. No file was published. Check the live documents for a possible native save.",
        ),
        "export_failed" => (
            "export_failed",
            "Native export failed. No file published. The editor may have saved pending edits. Check the affected documents before retrying.",
        ),
        "drawing_archive" => (
            "drawing_archive",
            "The host returned an archive where a single drawing was required. No file published. Check pending edits for a possible native save before considering page scope.",
        ),
        "no_file" => (
            "no_file",
            "The host returned no usable file. No file published. Check the editor for a possible native save before retrying.",
        ),
        "too_large" => (
            "too_large",
            "Native file exceeds the 10 MiB export limit. No file published. Check the editor for a possible native save before reducing the scope.",
        ),
        "transfer_too_large" => (
            "transfer_too_large",
            "The compressed export exceeds the desktop CLI reply budget. No file published. Check the editor for a possible native save.",
        ),
        "transfer_unavailable" => (
            "transfer_unavailable",
            "The desktop could not compress this file. No file published. Check the editor for a possible native save.",
        ),
        "transfer_mismatch" => (
            "transfer_mismatch",
            "Compressed data, size or checksum verification failed. No file published. Check the editor for a possible native save.",
        ),
        "invalid_file" => return UNEXPECTED,
        _ => return page_error(reason),
    };
    Problem { code, message }
}

// Only call this for the export invocation itself. An unbound reply must
// not be interpreted as evidence of a particular page, file or save.
fn transport_failure(err: editor::InvocationFailure) -> Problem {
    let message = match err.stage {
        editor::TransportStage::NotAttempted => return err.problem,
        editor::TransportStage::NoConfirmedReply => {
            "Desktop export invocation started without a verifiable reply. No file published. Check the editor for a possible native save before retrying."
        }
        editor::TransportStage::ReplyUnbound => {
            "The desktop reply could not be bound to the requested target. No file published. Check the active project and pending edits for a possible native save before retrying."
        }
    };
    Problem {
        message,
        ..err.problem
    }
}

// Retain the existing machine-readable output codes. A failed readback needs
// a different next step from a refusal to publish to an occupied name.
pub(crate) fn publication_failure(problem: Problem) -> Problem {
    let message = match problem.code {
        "output_exists" => {
            "The destination became occupied after native export. No overwrite attempted. Check the editor for a possible save before selecting another path."
        }
        "invalid_output" => {
            "The output location changed or became invalid after native export. No file published. Check the editor for a possible save before retrying."
        }
        "verify_failed" => {
            "The output was published after native export but readback failed. Inspect the destination and check the editor for a possible save. Do not replay this call."
        }
        _ => {
            "Publication failed after native export. Check permissions, space, destination and possible editor save before retrying."
        }
    };
    Problem { message, ..problem }
}

impl Destination {
    pub(crate) fn validate(&self) -> Result<(), Problem> {
        if [&self.project, &self.project_id, &self.page_id]
            .iter()
            .any(|v| v.trim().is_empty())
            || self
                .schematic_id
                .as_ref()
                .is_some_and(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Supply an exact project name, project ID, active page ID and a nonblank schematic ID if specified.",
            ));
        }
        Ok(())
    }

    // Report holds the same project lock and publishes only its derived file.
    // Never publish the intermediate netlist or use the report path for it.
    pub(crate) async fn netlist(
        self,
        confirmed_scope: String,
    ) -> Result<(Vec<u8>, Value), Problem> {
        let export = Export {
            destination: self,
            scope: Some(Scope::Schematic),
            format: Format::Json,
            confirmed_scope: Some(confirmed_scope),
        };
        let plan = export.validate()?;
        export.capture(&plan).await
    }
}

impl Export {
    fn validate(&self) -> Result<Plan, Problem> {
        self.destination.validate()?;
        let plan = self.format.plan(self.scope)?;
        if self.confirmed_scope.as_ref().is_some_and(|id| {
            id.len() != 64
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        }) {
            return Err(invalid(
                "Use the exact lowercase scope_id from editor.save_scope.",
            ));
        }
        if plan.guarded() && self.confirmed_scope.is_none() {
            return Err(Problem {
                code: "save_scope_required",
                message: "This export can trigger a native save. Review editor.save_scope and pass scope_id as confirmed_scope.",
            });
        }
        if !plan.guarded() && self.confirmed_scope.is_some() {
            return Err(invalid(
                "Omit confirmed_scope for native default PNG or BOM exports.",
            ));
        }
        Ok(plan)
    }

    fn verify_scope(&self, plan: &Plan, data: &Value) -> Outcome {
        let origin = &self.destination;
        if let Some(reason) = data["issue"].as_str() {
            return Err(issue(reason));
        }
        let parent = data["schematic_id"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or(INVALID_REPLY)?;
        if data["page"]["id"] != origin.page_id
            || data["page"]["schematic_id"] != parent
            || origin.schematic_id.as_ref().is_some_and(|s| s != parent)
        {
            return Err(editor::CHANGED);
        }
        let pages = data["schematic_page_ids"].as_array().ok_or(INVALID_REPLY)?;
        let mut ids = BTreeSet::new();
        for id in pages {
            let id = id
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or(INVALID_REPLY)?;
            if !ids.insert(id) {
                return Err(INVALID_REPLY);
            }
        }
        let stable = &data["source_stability"];
        if !ids.contains(origin.page_id.as_str())
            || data["scope"] != plan.scope
            || data["method"] != plan.method
            || stable["body_equal"] != true
            || stable["canonical_header_equal"] != true
            || stable["inventory_equal"] != true
        {
            return Err(INVALID_REPLY);
        }
        Ok(match plan.scope {
            "page" => json!([origin.page_id]),
            "schematic" => json!(pages),
            _ => Value::Null,
        })
    }

    async fn capture(&self, plan: &Plan) -> Result<(Vec<u8>, Value), Problem> {
        let origin = &self.destination;
        let target = Target {
            project: origin.project.clone(),
            project_id: Some(origin.project_id.clone()),
            window_id: origin.window_id.clone(),
        };
        let snapshot = if plan.guarded() {
            let scope = editor::save_snapshot(&target, &origin.page_id).await?;
            scope.confirm(self.confirmed_scope.as_deref())?;
            if scope.summary["active"]["kind"] != "page" {
                return Err(page_error("no_active_page"));
            }
            Some(scope)
        } else {
            None
        };
        let (info,mut data)=editor::invoke_evidenced(
            &target,
            EXPORT,
            json!({"page_id":origin.page_id,"schematic_id":origin.schematic_id,"scope":plan.scope,
                "format":self.format,"max_bytes":MAX_BYTES,"save_binding":snapshot.as_ref().map(|s|&s.binding)}),
            snapshot.as_ref().map(|s|&s.info),
        ).await.map_err(transport_failure)?;
        let page_ids = self.verify_scope(plan, &data).map_err(|err| {
            if err==INVALID_REPLY { UNEXPECTED }
            else if err==editor::CHANGED {
                Problem { message: "Could not bind the returned file to this page and parent. No file published. Check the editor for a possible native save before retrying.", ..err }
            } else { err }
        })?;
        let (bytes, transfer) = transfer::decode(&mut data, MAX_BYTES).map_err(|err| {
            if err.code == "transfer_mismatch" {
                issue("transfer_mismatch")
            } else {
                UNEXPECTED
            }
        })?;
        let check = self
            .format
            .check(&bytes, &data["content"], &origin.project_id)
            .ok_or(UNEXPECTED)?;
        Ok((
            bytes,
            json!({"editor":info,"page":data["page"],"format_check":check,"transfer":transfer,
            "scope":plan.scope,"scope_basis":plan.basis,"schematic_id":data["schematic_id"],
            "page_ids":page_ids,"coverage_verified":false,"source_stability":data["source_stability"],
            "save_scope":snapshot.map(|s|s.summary),
            "save_effect":{"confirmation_required":plan.guarded(),"explicit_save_requested":false,
                "host_saved":null,"other_sources_verified":false}}),
        ))
    }
}

impl Action for Export {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let plan = self.validate()?;
        let output = &self.destination.output;
        let path = outputs::check_file(output, self.format.extension())?;
        let _lock = crate::state::project_lock(&self.destination.project_id)?;
        let (bytes, result) = self.capture(&plan).await?;
        publish(output, &path, self.format.extension(), &bytes, result).map_err(publication_failure)
    }
}

pub(crate) fn publish(
    output: &Path,
    path: &Path,
    extension: &str,
    bytes: &[u8],
    mut result: Value,
) -> Outcome {
    if outputs::check_file(output, extension)? != path {
        return Err(outputs::INVALID_PATH);
    }
    let hash = outputs::publish(path, bytes)?;
    result["format"] = json!(extension);
    result["output"] = json!(output);
    result["bytes"] = json!(bytes.len());
    result["sha256"] = json!(hash);
    result["verified"] = json!(true);
    Ok(result)
}
