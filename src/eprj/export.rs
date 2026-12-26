//! Publish derived schematic materials or sheet-local connection evidence outside a folder project.
mod materials;
#[cfg(test)]
mod tests;

use super::{Action, Outcome, Problem, Project, WORKER, connections, edit, source};
use crate::{catalog::Access, outputs};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{self, Write},
    path::{Path, PathBuf},
};

const LIMIT: Problem = Problem {
    code: "export_limit",
    message: "The derived schematic export exceeds its 32 MiB output limit. Select an individual page.",
};
const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Choose project scope without document_id, or page scope with an exact nonblank live schematic page UUID.",
};
const CHANGED: Problem = Problem {
    code: "source_changed",
    message: "The recognized local source snapshot changed before publication. Request a new export.",
};
#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Format {
    /// UTF-8 BOM CSV with one detail row per effective text-ID COMPONENT on selected pages, with individual attribute origins. Unsafe identity fields prevent publication. Assembly variants and BOM eligibility are not evaluated.
    MaterialsCsv,
    /// UTF-8 JSON containing selected sheets' geometric groups, segments, pins, contacts, issues and source locations. Sheets with unsupported axes are skipped. Crossings and shared net names do not join groups.
    ConnectionsJson,
}
#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Scope {
    Project,
    Page,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Export {
    /// Absolute local folder-format .eprj3 index or its project directory.
    path: PathBuf,
    /// Project skips deleted, unresolved and conflicted pages. Page selects one exact live page. Both require at least one eligible page.
    scope: Scope,
    /// Required only for page scope. Use a live SCH_PAGE UUID from file.inspect.
    document_id: Option<String>,
    format: Format,
    /// New absolute .csv or .json file outside the source directory. Its parent must exist.
    output: PathBuf,
}

#[derive(Default)]
struct Buffer(Vec<u8>);
impl Write for Buffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if self.0.len().saturating_add(bytes.len()) > 32 * 1024 * 1024 {
            return Err(io::Error::other("export size limit"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
struct Selection<'a> {
    pages: BTreeSet<&'a str>,
    inventory: Vec<Value>,
}
impl<'a> Selection<'a> {
    fn new(project: &'a Project, request: &Export) -> Result<Self, Problem> {
        let mut pages = BTreeSet::new();
        let mut inventory = Vec::new();
        let matches = |id: &str| request.document_id.as_deref().is_none_or(|p| p == id);
        for d in project
            .log
            .docs
            .values()
            .filter(|d| d.doc_type == "SCH_PAGE" && matches(&d.id))
        {
            let status = match (d.deleted, d.conflicts) {
                (Some(true), _) => "deleted",
                (_, n) if n > 0 => "conflict_skipped",
                (Some(false), _) => {
                    pages.insert(d.id.as_str());
                    "selected"
                }
                _ => "unknown_document_state",
            };
            inventory.push(json!({"document_id":d.id,"status":status,"conflicts":d.conflicts}));
        }
        for row in project
            .profile
            .iter()
            .filter(|r| r["doc_type"] == "SCH_PAGE")
        {
            if let Some(id) = row["id"].as_str()
                && matches(id)
                && project
                    .log
                    .docs
                    .get(id)
                    .is_none_or(|d| d.doc_type != "SCH_PAGE")
            {
                let reason = if project.log.docs.contains_key(id) {
                    "wrong_type"
                } else {
                    "profile_only"
                };
                inventory.push(
                    json!({"document_id":id,"status":"profile_only_or_wrong_type","reason":reason}),
                );
            }
        }
        if pages.is_empty() {
            return Err(Problem {
                code: "page_unavailable",
                message: "The requested scope has no live conflict-free schematic pages. No file was published.",
            });
        }
        Ok(Self { pages, inventory })
    }

    fn account_for_sheet_axes(&mut self, report: &connections::Report) -> Result<(), Problem> {
        // Use the analyzer's whole-sheet skip. Individual pin or symbol issues
        // do not disqualify the sheet, and an empty supported sheet is valid.
        let skipped: BTreeSet<_> = report
            .issues
            .iter()
            .filter(|issue| issue["reason"] == "unsupported_sheet_axis")
            .filter_map(|issue| issue["document_id"].as_str())
            .collect();
        for row in &mut self.inventory {
            if let Some(id) = row["document_id"].as_str()
                && skipped.contains(id)
                && self.pages.remove(id)
            {
                row["status"] = json!("unsupported_sheet_axis");
            }
        }
        if self.pages.is_empty() {
            return Err(Problem {
                code: "page_unavailable",
                message: "All otherwise eligible schematic pages have unsupported coordinate axes. No connections file was published.",
            });
        }
        Ok(())
    }

    fn coverage(&self, mut coverage: Value) -> Value {
        let mut counts = BTreeMap::from([
            ("deleted", 0usize),
            ("conflict_skipped", 0),
            ("profile_only", 0),
            ("wrong_type", 0),
            ("unknown_document_state", 0),
        ]);
        for row in &self.inventory {
            if row["status"] != "selected" {
                let reason = row["reason"]
                    .as_str()
                    .or_else(|| row["status"].as_str())
                    .unwrap_or("unknown_document_state");
                *counts.entry(reason).or_default() += 1;
            }
        }
        coverage["omitted_pages_by_reason"] = json!(counts);
        coverage
    }
}

impl Export {
    fn destination(&self, root: &Path) -> Result<PathBuf, Problem> {
        let ext = match self.format {
            Format::MaterialsCsv => "csv",
            Format::ConnectionsJson => "json",
        };
        let file = outputs::check_file(&self.output, ext)?;
        let outside = edit::destination(&self.output, Some(root))?;
        if file != outside {
            return Err(outputs::INVALID_PATH);
        }
        Ok(file)
    }
    fn read(self) -> Outcome {
        match (self.scope, self.document_id.as_deref()) {
            (Scope::Project, None) => (),
            (Scope::Page, Some(s)) if !s.trim().is_empty() => (),
            _ => return Err(INVALID),
        }
        let meta = source::check_target(&self.path)?;
        let root = if meta.is_dir() {
            self.path.as_path()
        } else {
            self.path.parent().ok_or(INVALID)?
        };
        let path = self.destination(root)?;
        let project = Project::read(&self.path)?;
        let mut select = Selection::new(&project, &self)?;
        let identification = project.report(json!({}))["project"].clone();
        let mut bytes = Buffer::default();
        let coverage = match self.format {
            Format::MaterialsCsv => {
                select.coverage(materials::write(&project, &select, &mut bytes)?)
            }
            Format::ConnectionsJson => {
                let report = connections::Report::analyze(
                    &connections::Index::build(&project),
                    &self.document_id,
                )?;
                select.account_for_sheet_axes(&report)?;
                let coverage = select.coverage(json!({"groups":report.nets.len(),"segments":report.segments.len(),"pins":report.pins.len(),
                    "contacts":report.contacts.len(),"issues":report.issues.len(),"basis":"Exact sheet-local wire endpoints. Group IDs and segment/pin indices are scoped to the document and source snapshot.",
                    "coordinates":"Sheet positions and symbol-local pin coordinates use 10 mil units. Unmarked axes assume Y up. Unsupported sheet axes exclude that page from geometry. PCB and footprint offsets are not included.",
                    "excluded":["bus, global and hierarchical connectivity","implicit pins","variant evaluation","electrical or PCB netlist verification"],
                    "contact_evidence":"Crossings, interior touches, overlaps and name matches do not join groups."}));
                #[derive(Serialize)]
                struct ConnectionsFile<'a> {
                    format: &'static str,
                    project: &'a Value,
                    scope: Scope,
                    pages: &'a [Value],
                    units: Value,
                    coverage: &'a Value,
                    groups: Vec<Value>,
                    segments: Vec<Value>,
                    pins: Vec<Value>,
                    contacts: Vec<Value>,
                    issues: Vec<Value>,
                }
                let artifact = ConnectionsFile {
                    format: "schematic_connections",
                    project: &identification,
                    scope: self.scope,
                    pages: &select.inventory,
                    units: json!({"coordinates":"10 mil","rotation":"degree"}),
                    coverage: &coverage,
                    groups: report.nets,
                    segments: report.segments,
                    pins: report.pins,
                    contacts: report.contacts,
                    issues: report.issues,
                };
                serde_json::to_writer_pretty(&mut bytes, &artifact).map_err(|_| LIMIT)?;
                bytes.write_all(b"\n").map_err(|_| LIMIT)?;
                coverage
            }
        };
        let current = source::Snapshot::read(&self.path)?;
        if current.sha256 != project.source.sha256 || current.ignored != project.source.ignored {
            return Err(CHANGED);
        }
        if self.destination(root)? != path {
            return Err(outputs::INVALID_PATH);
        }
        let hash = outputs::publish(&path, &bytes.0)?;
        Ok(
            json!({"project":identification,"scope":self.scope,"document_id":self.document_id,"format":self.format,
            "output":path,"bytes":bytes.0.len(),"sha256":hash,"source_snapshot_rechecked":true,"readback_verified":true,
            "selected_pages":select.pages.len(),"omitted_pages":select.inventory.iter().filter(|v|v["status"]!="selected").count(),
            "coverage":coverage}),
        )
    }
}
impl Action for Export {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
