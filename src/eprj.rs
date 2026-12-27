//! Local folder-format projects. No desktop editor is needed.
pub mod batch;
pub mod board;
pub mod board_edit;
pub mod compare_library;
pub mod connections;
pub mod create;
pub mod diff;
pub mod edit;
pub mod export;
pub mod library;
mod log;
pub mod manifest;
pub mod requirements;
pub mod review;
mod source;
#[cfg(test)]
mod tests;
pub mod wiring;

use crate::{
    catalog::{Action, Outcome, Problem},
    paging::Paging,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

use self::{log::Log, source::Snapshot};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Use nonblank filters. Document filters are unavailable in the files view.",
};
const INDEX: Problem = Problem {
    code: "invalid_project_index",
    message: "Expected an .eprj3 JSON index with format 'folder' and optional profile maps.",
};

struct Project {
    name: String,
    source: Snapshot,
    profile: Vec<Value>,
    log: Log,
}

impl Project {
    fn read(path: &Path) -> Result<Self, Problem> {
        Self::parse(Snapshot::read(path)?)
    }

    fn parse(source: Snapshot) -> Result<Self, Problem> {
        let raw = source.files[0].raw.trim_start_matches('\u{feff}');
        let index = crate::json_input::parse(raw.as_bytes()).ok_or(INDEX)?;
        if index["format"] != "folder" || index.get("profile").is_some_and(|p| !p.is_object()) {
            return Err(INDEX);
        }
        let name = index["name"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| Path::new(&source.files[0].file).file_stem()?.to_str())
            .ok_or(INDEX)?
            .to_owned();
        let mut profile = vec![];
        for (section, doc_type) in [
            ("boards", "BOARD"),
            ("schematics", "SCH"),
            ("sheets", "SCH_PAGE"),
            ("pcbs", "PCB"),
            ("panels", "PANEL"),
            ("simSchematics", "SIMULATION_SCH"),
            ("simulations", "SIMULATION"),
        ] {
            let Some(objects) = index["profile"].get(section) else {
                continue;
            };
            for (id, fields) in objects.as_object().ok_or(INDEX)? {
                if !fields.is_object() {
                    return Err(INDEX);
                }
                profile
                    .push(json!({"section":section,"doc_type":doc_type,"id":id,"fields":fields}));
            }
        }
        let log = Log::read(&source.files[1..])?;
        Ok(Self {
            name,
            source,
            profile,
            log,
        })
    }

    fn report(&self, mut page: Value) -> Value {
        let entry = &self.source.files[0].file;
        page["project"] = json!({
            "name": self.name,
            "entry":entry,"sha256":self.source.sha256,
            "files":self.source.files.len(),"ignored_entries":self.source.ignored,
            "documents":self.log.docs.len(),"log_rows":self.log.records.len(),
            "effective_records":self.log.effective().count(),
            "conflicts":self.log.docs.values().map(|d|d.conflicts).sum::<usize>()
        });
        page
    }
}

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// One row per document UUID, including embedded library data, conflicts and deletions.
    #[default]
    Documents,
    /// Board, schematic, sheet, PCB, panel and simulation declarations from the index.
    Profile,
    /// Recognized project files with relative paths, byte counts and SHA-256.
    Files,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Absolute path to a local .eprj3 index or its project directory with a single index.
    path: PathBuf,
    /// Defaults to documents. Profile declarations and source documents are independent views.
    #[serde(default)]
    view: View,
    /// Exact document type, e.g. SCH_PAGE, DEVICE, SYMBOL, PCB or BLOB. Unavailable for files.
    doc_type: Option<String>,
    /// Exact document UUID or profile key. Unavailable for files.
    document_id: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

fn matches(filter: &Option<String>, actual: &str) -> bool {
    filter.as_deref().is_none_or(|s| s == actual)
}

impl Inspect {
    fn read(self) -> Outcome {
        self.page.check()?;
        if [&self.doc_type, &self.document_id]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty() || matches!(self.view, View::Files))
        {
            return Err(INVALID);
        }
        let project = Project::read(&self.path)?;
        let accept =
            |kind: &str, id: &str| matches(&self.doc_type, kind) && matches(&self.document_id, id);
        let mut page = match self.view {
            View::Documents => self.page.rows(
                &project
                    .log
                    .docs
                    .values()
                    .filter(|doc| accept(&doc.doc_type, &doc.id))
                    .collect::<Vec<_>>(),
            ),
            View::Profile => self.page.rows(
                &project
                    .profile
                    .iter()
                    .filter(|row| {
                        accept(
                            row["doc_type"].as_str().unwrap_or_default(),
                            row["id"].as_str().unwrap_or_default(),
                        )
                    })
                    .collect::<Vec<_>>(),
            ),
            View::Files => self.page.rows(&project.source.files),
        };
        page["view"] = json!(self.view);
        Ok(project.report(page))
    }
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}

const WORKER: Problem = Problem {
    code: "project_read_failed",
    message: "The project reader did not finish.",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(untagged)]
enum RecordId {
    Text(String),
    Integer(i64),
    Unsigned(u64),
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Records {
    /// Absolute path to a local .eprj3 index or its project directory with a single index.
    path: PathBuf,
    /// Exact document UUID. Omit to include all documents.
    document_id: Option<String>,
    /// Exact DOCHEAD type, e.g. SCH_PAGE, DEVICE, SYMBOL or BLOB.
    doc_type: Option<String>,
    /// Exact log type, e.g. COMPONENT, ATTR, WIRE or META. DOCHEAD requires history.
    record_type: Option<String>,
    /// Exact outer ID as a JSON string or integer. Numeric and textual IDs are distinct.
    record_id: Option<RecordId>,
    /// Exact data.parentId, e.g. a component's ID to read its attributes.
    parent_id: Option<String>,
    /// Include all physical records in file/line order, including headers, conflicts and deletions.
    /// Defaults to false (only resolved, live records).
    #[serde(default)]
    history: bool,
    /// Include data above 16 KiB of compact JSON. Requires document_id and limit=1.
    /// By default such data is null with data_omitted, data_bytes and data_sha256.
    #[serde(default)]
    include_large_data: bool,
    #[serde(flatten)]
    page: Paging,
}

impl Records {
    fn read(self) -> Outcome {
        self.page.check()?;
        if self.include_large_data && (self.document_id.is_none() || self.page.limit != 1) {
            return Err(Problem {
                code: "invalid_args",
                message: "Include large data only for an exact document_id and limit=1.",
            });
        }
        if [
            &self.doc_type,
            &self.document_id,
            &self.record_type,
            &self.parent_id,
        ]
        .into_iter()
        .flatten()
        .any(|s| s.trim().is_empty())
        {
            return Err(INVALID);
        }
        let id = self.record_id.map(|id| json!(id));
        let project = Project::read(&self.path)?;
        let rows: Vec<_> = project
            .log
            .records
            .iter()
            .filter(|r| {
                (self.history || r.status == log::Status::Effective)
                    && matches(&self.doc_type, &r.doc_type)
                    && matches(&self.document_id, &r.document_id)
                    && self
                        .record_type
                        .as_ref()
                        .is_none_or(|v| r.header["type"] == *v)
                    && self
                        .parent_id
                        .as_ref()
                        .is_none_or(|v| r.data["parentId"] == *v)
                    && id.as_ref().is_none_or(|v| r.header["id"] == *v)
            })
            .collect();
        let mut page = self.page.rows(&rows);
        let items = page["items"].as_array_mut().expect("paged rows");
        for (item, row) in items
            .iter_mut()
            .zip(rows.into_iter().skip(self.page.offset as usize))
        {
            if !self.include_large_data {
                let bytes = serde_json::to_vec(&row.data).expect("JSON value");
                if bytes.len() > 16 * 1024 {
                    item["data"] = Value::Null;
                    item["data_omitted"] = json!(true);
                    item["data_bytes"] = json!(bytes.len());
                    item["data_sha256"] = json!(crate::outputs::sha256(&bytes));
                    continue;
                }
            }
            item["data"] = row.data.clone();
        }
        page["history"] = json!(self.history);
        Ok(project.report(page))
    }
}

impl Action for Records {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
