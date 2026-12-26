//! Materialize one native export on explicit request. Do not save the editor document.
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    outputs,
    schematic::{invalid, page_error},
};

const EXPORT: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/export.js")
);
const MAX_BYTES: usize = 10 * 1024 * 1024;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Format {
    /// Native drawing image.
    Png,
    /// Native vector drawing.
    Svg,
    /// Native BOM CSV. The original encoding is preserved.
    Csv,
    /// Native netlist JSON.
    Json,
}

impl Format {
    fn extension(&self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Svg => "svg",
            Self::Csv => "csv",
            Self::Json => "json",
        }
    }
    fn plausible(&self, data: &[u8]) -> bool {
        match self {
            Self::Png => {
                data.starts_with(b"\x89PNG\r\n\x1a\n") && data.ends_with(b"IEND\xaeB\x60\x82")
            }
            Self::Svg => std::str::from_utf8(data)
                .is_ok_and(|s| s.contains("<svg") && s.trim_end().ends_with("</svg>")),
            Self::Csv => {
                !data.is_empty()
                    && (data.starts_with(b"\xff\xfe") || std::str::from_utf8(data).is_ok())
            }
            Self::Json => serde_json::from_slice::<Value>(data).is_ok_and(|v| v.is_object()),
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Export {
    /// Exact display name of the currently open project.
    project: String,
    /// Exact project ID from editor.info or project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active schematic page ID from project.documents.
    page_id: String,
    /// PNG/SVG drawing or native BOM/netlist. CSV/JSON may include other pages of the schematic.
    format: Format,
    /// Absolute path for a new file with the matching extension. Parent directory must exist.
    output: PathBuf,
}

impl Action for Export {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        if self.page_id.trim().is_empty() {
            return Err(invalid("An exact active page_id is required."));
        }
        let path = outputs::check_file(&self.output, self.format.extension())?;
        let target = Target {
            project: self.project,
            project_id: Some(self.project_id),
            window_id: self.window_id.clone(),
        };
        let (info, data) = editor::query(
            &target,
            EXPORT,
            json!({"page_id":self.page_id,"format":self.format,"max_bytes":MAX_BYTES}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "no_file" => Problem {
                    code: "no_file",
                    message: "The desktop did not generate a file.",
                },
                "too_large" => Problem {
                    code: "too_large",
                    message: "Native file exceeds the 10 MiB export limit.",
                },
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id {
            return Err(editor::CHANGED);
        }
        let bytes = STANDARD
            .decode(data["encoded"].as_str().ok_or(INVALID_REPLY)?)
            .map_err(|_| INVALID_REPLY)?;
        if data["size"] != bytes.len() || bytes.len() > MAX_BYTES || !self.format.plausible(&bytes)
        {
            return Err(INVALID_REPLY);
        }
        publish(&self.output, &path, self.format.extension(), &bytes,
            json!({"editor":info,"page":data["page"]}))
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

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_native_format_before_publishing() {
        assert!(!Format::Png.plausible(b"not an image"));
        assert!(!Format::Svg.plausible(b"<svg>"));
        assert!(Format::Svg.plausible(b"<svg></svg>"));
        assert!(Format::Json.plausible(b"{}"));
        assert!(!Format::Json.plausible(b"[1]"));
        assert!(Format::Csv.plausible(b"\xff\xfeA\x00"));
    }
}
