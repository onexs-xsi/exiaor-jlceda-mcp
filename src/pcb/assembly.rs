//! Compare placed board components with exact references observed in BOM and placement tables.
mod package;
mod table;
#[cfg(test)]
mod tests;
mod workbook;

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    outputs::{self, local},
    paging::Paging,
    schematic::invalid,
};
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const LIMIT: usize = 20000;
const MAX_BYTES: usize = 3 * 1024 * 1024;
const SOURCE: Problem = Problem {
    code: "assembly_source",
    message: "The active board or its source changed or could not be verified. Repeat the read on the selected PCB.",
};
const TABLE: Problem = Problem {
    code: "assembly_table",
    message: "Use a native BOM or millimetre placement table with recognized columns and consistent records.",
};
const LOCAL: Problem = Problem {
    code: "assembly_input",
    message: "Supply one matching absolute local .csv or .xlsx path per table (up to 3 MiB each). Do not use redirected files or directories.",
};
const WORKBOOK: Problem = Problem {
    code: "assembly_workbook",
    message: "Use an original, single-sheet BOM or pick-and-place XLSX without formulas or external relationships. The package, worksheet or expansion limit check failed.",
};
const STALE: Problem = Problem {
    code: "assembly_snapshot_changed",
    message: "The project, active board, component evidence, table bytes, source selection or filter changed. Start again at offset zero.",
};
const SCRIPT: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../export/transfer.js"),
    "\n",
    include_str!("../editor/pcb_assembly.js")
);

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
enum View {
    Summary,
    #[default]
    Items,
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Status {
    Matched,
    Missing,
    Duplicate,
    SideConflict,
    Excluded,
    Unknown,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Exact project in an already open user window.
    project: String,
    project_id: String,
    /// Exact active PCB UUID.
    pcb_id: String,
    /// Optional window_id from editor.windows for this project.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Absolute path to an existing native BOM CSV, up to 3 MiB. Excludes bom_xlsx.
    bom_csv: Option<PathBuf>,
    /// Absolute path to an original single-sheet BOM XLSX, up to 3 MiB. Excludes bom_csv.
    bom_xlsx: Option<PathBuf>,
    /// Absolute path to an existing millimetre placement CSV, up to 3 MiB. Excludes placement_xlsx.
    placement_csv: Option<PathBuf>,
    /// Absolute path to an original single-sheet millimetre placement XLSX, up to 3 MiB. Excludes placement_csv.
    placement_xlsx: Option<PathBuf>,
    #[serde(default)]
    view: View,
    /// Select rows by their primary status. All reasons remain on each row.
    status: Option<Status>,
    /// Exact case-sensitive designator.
    designator: Option<String>,
    /// Bind a later page to the snapshot_id from the first response.
    expected_snapshot: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

#[derive(Deserialize, Serialize)]
struct Observed {
    id: String,
    designator: Option<String>,
    side: Option<String>,
    in_bom: Option<bool>,
    evidence: String,
}
fn bounded(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.len() <= 1024 && !s.chars().any(char::is_control)
}
fn hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn selected<'a>(
    csv: Option<&'a Path>,
    xlsx: Option<&'a Path>,
) -> Result<Option<&'a Path>, Problem> {
    let (path, ext) = match (csv, xlsx) {
        (None, None) => return Ok(None),
        (Some(path), None) => (path, "csv"),
        (None, Some(path)) => (path, "xlsx"),
        (Some(_), Some(_)) => return Err(LOCAL),
    };
    if !path.is_absolute()
        || !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case(ext))
    {
        return Err(LOCAL);
    }
    Ok(Some(path))
}

fn input(path: &Path) -> Result<Vec<u8>, Problem> {
    let resolved = local::checked_leaf(path).map_err(|_| LOCAL)?;
    let size = resolved.symlink_metadata().map_err(|_| LOCAL)?.len();
    if size == 0 || size > MAX_BYTES as u64 || !local::regular_file(&resolved, size) {
        return Err(LOCAL);
    }
    let file = fs::File::open(&resolved).map_err(|_| LOCAL)?;
    if !file
        .metadata()
        .is_ok_and(|m| m.is_file() && m.len() == size)
    {
        return Err(LOCAL);
    }
    let mut bytes = Vec::with_capacity(size as usize);
    file.take(size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| LOCAL)?;
    if bytes.len() as u64 != size || !local::regular_file(&resolved, size) {
        return Err(LOCAL);
    }
    Ok(bytes)
}

fn table_bytes(
    file: Option<&Path>,
    captured: Option<Vec<u8>>,
    encoded: &Value,
) -> Result<Vec<u8>, Problem> {
    if let (Some(path), Some(bytes)) = (file, captured) {
        if !encoded.is_null() {
            return Err(INVALID_REPLY);
        }
        if bytes != input(path)? {
            return Err(STALE);
        }
        return Ok(bytes);
    }
    let s = encoded
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= MAX_BYTES.div_ceil(3) * 4)
        .ok_or(INVALID_REPLY)?;
    STANDARD
        .decode(s)
        .ok()
        .filter(|b| !b.is_empty() && b.len() <= MAX_BYTES)
        .ok_or(INVALID_REPLY)
}

// A large response is a single compressed observation. The active PCB is
// attached by readPcb only after its final identity check and cannot be
// supplied or replaced by the inner JSON.
fn observation(mut reply: Value) -> Result<Value, Problem> {
    if reply.get("bundle").is_none() {
        return Ok(reply);
    }
    let invalid = Problem {
        code: "assembly_transfer",
        message: "The compressed inventory and native tables could not be verified as one observation. No comparison was produced.",
    };
    if reply.as_object().is_none_or(|o| o.len() != 2)
        || !reply["pcb"].is_object()
        || reply["bundle"]["transfer"]["method"] != "zlib_base64"
    {
        return Err(invalid);
    }
    let (bytes, _) = crate::export::transfer::decode(&mut reply["bundle"], 16 * 1024 * 1024)
        .map_err(|_| invalid)?;
    let mut result: Value = serde_json::from_slice(&bytes).map_err(|_| invalid)?;
    let keys = ["tab", "parts", "bom", "placement", "revision"];
    let body = result.as_object_mut().ok_or(invalid)?;
    if body.len() != keys.len() || !keys.iter().all(|key| body.contains_key(*key)) {
        return Err(invalid);
    }
    body.insert("pcb".to_owned(), reply["pcb"].take());
    Ok(result)
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.page.check()?;
        if ![&self.project, &self.project_id, &self.pcb_id]
            .into_iter()
            .all(|s| bounded(s))
            || self.designator.as_deref().is_some_and(|s| !bounded(s))
            || self.expected_snapshot.as_deref().is_some_and(|s| !hash(s))
            || self.page.offset != 0 && self.expected_snapshot.is_none()
            || self.view == View::Summary
                && (self.page.offset != 0 || self.status.is_some() || self.designator.is_some())
        {
            return Err(invalid(
                "Use exact project and board identities, item filters only in items view, and expected_snapshot for every continuation.",
            ));
        }
        let bom_path = selected(self.bom_csv.as_deref(), self.bom_xlsx.as_deref())?;
        let cpl_path = selected(
            self.placement_csv.as_deref(),
            self.placement_xlsx.as_deref(),
        )?;
        let local_bom = bom_path.map(input).transpose()?;
        let local_placement = cpl_path.map(input).transpose()?;
        let target = Target {
            project: self.project,
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id,
        };
        let (info, raw) = editor::query(
            &target,
            SCRIPT,
            json!({"pcb_id":self.pcb_id,"max_bytes":MAX_BYTES,
            "native_bom":bom_path.is_none(),"native_placement":cpl_path.is_none()}),
        )
        .await?;
        if let Some(issue) = raw.get("issue") {
            return Err(match issue.as_str() {
                Some("no_active_pcb" | "pcb_changed") => editor::CHANGED,
                Some("assembly_source") => SOURCE,
                Some("assembly_table") => TABLE,
                Some("transfer_too_large") => Problem {
                    code: "assembly_too_large",
                    message: "The combined inventory and native tables exceed the desktop reply limit after compression. Select an existing native BOM or placement table for this board and retry.",
                },
                Some("transfer_unavailable") => Problem {
                    code: "assembly_transfer",
                    message: "The desktop could not compress this combined observation. Retry with an existing native table for this board.",
                },
                Some("assembly_inventory" | "assembly_observation") => Problem {
                    code: "assembly_inventory",
                    message: "The desktop could not supply a bounded, stable component inventory and board source.",
                },
                _ => INVALID_REPLY,
            });
        }
        let raw = observation(raw)?;
        let rev = raw["revision"]
            .as_str()
            .filter(|s| hash(s))
            .ok_or(INVALID_REPLY)?;
        let tab = raw["tab"]
            .as_str()
            .filter(|s| bounded(s))
            .ok_or(INVALID_REPLY)?;
        if raw["pcb"]["id"] != self.pcb_id || info.project_id != self.project_id {
            return Err(editor::CHANGED);
        }
        let parts: Vec<Observed> =
            serde_json::from_value(raw["parts"].clone()).map_err(|_| INVALID_REPLY)?;
        let mut ids = HashSet::new();
        if parts.len() > LIMIT
            || parts.iter().any(|p| {
                !bounded(&p.id)
                    || !ids.insert(&p.id)
                    || p.designator.as_deref().is_some_and(|s| !bounded(s))
                    || !matches!(p.side.as_deref(), None | Some("top" | "bottom"))
                    || !matches!(
                        p.evidence.as_str(),
                        "id_and_designator"
                            | "getter_only"
                            | "source_only"
                            | "unassigned_designator"
                            | "designator_unverified"
                    )
                    || (p.evidence == "id_and_designator") != p.designator.is_some()
                    || matches!(p.evidence.as_str(), "getter_only" | "source_only")
                        && (p.in_bom.is_some() || p.side.is_some())
            })
        {
            return Err(INVALID_REPLY);
        }
        let bom = table_bytes(bom_path, local_bom, &raw["bom"])?;
        let placement = table_bytes(cpl_path, local_placement, &raw["placement"])?;
        let mut tables = table::Tables::board(&parts);
        let mut source = json!({"pcb_revision":rev,"component_getters_repeated":true});
        for (name, data, path, is_placement, xlsx) in [
            ("bom", &bom, bom_path, false, self.bom_xlsx.is_some()),
            (
                "placement",
                &placement,
                cpl_path,
                true,
                self.placement_xlsx.is_some(),
            ),
        ] {
            let mut meta = if xlsx {
                let rows = workbook::rows(data).ok_or(WORKBOOK)?;
                tables.read_rows(rows, is_placement)?
            } else {
                tables.read(data, is_placement)?
            };
            meta["format"] = json!(if xlsx { "xlsx" } else { "csv" });
            meta["origin"] = json!(match (path, xlsx) {
                (Some(_), true) => "user_selected_xlsx",
                (Some(_), false) => "user_selected_csv",
                _ => "native_active_pcb",
            });
            meta["active_board_capture"] = json!(path.is_none());
            meta["sha256"] = json!(outputs::sha256(data));
            source[name] = meta;
        }
        let snapshot = outputs::sha256(
            &serde_json::to_vec(&json!([
                info.window_id(),
                self.project_id,
                self.pcb_id,
                tab,
                source,
                parts,
                bom_path,
                cpl_path,
                self.view,
                self.status,
                self.designator
            ]))
            .map_err(|_| INVALID_REPLY)?,
        );
        if self
            .expected_snapshot
            .as_deref()
            .is_some_and(|s| s != snapshot)
        {
            return Err(STALE);
        }
        let (mut rows, summary) = tables.report(&parts);
        if self.view == View::Items {
            let status = json!(self.status);
            rows.retain(|r| {
                (status.is_null() || r["status"] == status)
                    && self
                        .designator
                        .as_deref()
                        .is_none_or(|s| r["designator"] == s)
            });
        } else {
            rows.clear();
        }
        let mut result = self.page.rows(&rows);
        result["editor"] = json!(info);
        result["pcb"] = raw["pcb"].clone();
        result["source"] = source;
        result["summary"] = summary;
        result["view"] = json!(self.view);
        result["snapshot_id"] = json!(snapshot);
        Ok(result)
    }
}
