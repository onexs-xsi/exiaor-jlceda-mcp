//! Sheet-local topology from exact wire endpoints. Other contact evidence is kept separate.
mod components;
mod geometry;
#[cfg(test)]
mod tests;
mod wires;

use super::{Action, Outcome, Paging, Problem, Project, WORKER, log::Record, matches};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

const LIMIT: Problem = Problem {
    code: "connection_limit",
    message: "Geometry exceeds 2 million comparisons or 20000 evidence rows. Select one page or reduce its complexity.",
};

#[derive(Deserialize, Serialize, Default, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Endpoint-connected wire groups, keyed by document_id + group_id. Names never join groups.
    #[default]
    Nets,
    /// Resolved symbol pins with sheet positions, exact endpoint contacts and pad-number evidence.
    Pins,
    /// Wire segments with source positions and group IDs, including WIRE.dots and LINE.lineGroup.
    Segments,
    /// Shared endpoints, crossings, interior touches and overlaps. Interior contacts are not merged.
    Contacts,
    /// Missing or unsupported geometry, references, conflicts and ambiguous names.
    Issues,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Absolute .eprj3 index or project directory.
    path: PathBuf,
    /// Exact live SCH_PAGE UUID. Omit to inspect each page independently.
    document_id: Option<String>,
    /// Defaults to nets. Counts cover the selected pages before any row filters.
    #[serde(default)]
    view: View,
    /// Exact unambiguous group name for nets, segments or pins.
    net: Option<String>,
    /// Exact component designator for the pins view.
    designator: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

fn text(v: &Value) -> Option<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
}

type Attributes<'a> = BTreeMap<&'a str, BTreeMap<&'a str, Option<String>>>;

pub(super) struct Index<'a> {
    project: &'a Project,
    records: BTreeMap<&'a str, Vec<&'a Record>>,
    attrs: BTreeMap<&'a str, Attributes<'a>>,
    pads: BTreeMap<&'a str, BTreeMap<String, usize>>,
    templates: BTreeMap<&'a str, Option<&'a Value>>,
}

impl<'a> Index<'a> {
    pub(super) fn build(project: &'a Project) -> Self {
        let mut index = Self {
            project,
            records: BTreeMap::new(),
            attrs: BTreeMap::new(),
            pads: BTreeMap::new(),
            templates: BTreeMap::new(),
        };
        for r in project.log.effective() {
            let doc = r.document_id.as_str();
            index.records.entry(doc).or_default().push(r);
            let label = |v: &Value| {
                if v.is_number() {
                    Some(v.to_string())
                } else {
                    text(v).map(str::to_owned)
                }
            };
            match (
                r.doc_type.as_str(),
                r.header["type"].as_str().unwrap_or_default(),
            ) {
                ("SYMBOL" | "SCH_PAGE", "ATTR") => {
                    if let (Some(parent), Some(key)) =
                        (text(&r.data["parentId"]), text(&r.data["key"]))
                    {
                        if key == "NET" && r.data["value"] == "" {
                            continue;
                        }
                        let value = label(&r.data["value"]);
                        index
                            .attrs
                            .entry(doc)
                            .or_default()
                            .entry(parent)
                            .or_default()
                            .entry(key)
                            .and_modify(|prior| {
                                if *prior != value {
                                    *prior = None
                                }
                            })
                            .or_insert(value);
                    }
                }
                ("DEVICE", "META") => {
                    index
                        .templates
                        .entry(doc)
                        .and_modify(|v| *v = None)
                        .or_insert(Some(&r.data["attributes"]));
                }
                ("FOOTPRINT", "PAD") => {
                    if let Some(num) = label(&r.data["num"]) {
                        *index.pads.entry(doc).or_default().entry(num).or_default() += 1;
                    }
                }
                _ => {}
            }
        }
        for rows in index.records.values_mut() {
            rows.sort_by_key(|r| (r.header["type"].as_str(), r.header["id"].as_str()));
        }
        index
    }

    fn live(&self, id: &str, kind: &str) -> bool {
        self.project.log.docs.get(id).is_some_and(|doc| {
            doc.doc_type == kind && doc.deleted == Some(false) && doc.conflicts == 0
        })
    }

    fn rows(&self, doc: &str) -> &[&'a Record] {
        self.records.get(doc).map_or(&[], Vec::as_slice)
    }

    fn attr(&self, doc: &str, parent: &str, key: &str) -> Result<Option<&str>, ()> {
        match self
            .attrs
            .get(doc)
            .and_then(|a| a.get(parent))
            .and_then(|a| a.get(key))
        {
            Some(Some(v)) => Ok(Some(v)),
            Some(None) => Err(()),
            None => Ok(None),
        }
    }

    fn template(&self, device: &str, key: &str) -> Option<&str> {
        text(&self.templates.get(device)?.as_ref()?[key])
    }
    fn pad_count(&self, fp: &str, n: &str) -> usize {
        self.pads
            .get(fp)
            .and_then(|pads| pads.get(n))
            .copied()
            .unwrap_or_default()
    }
}

#[derive(Default)]
pub(super) struct Report {
    pages: usize,
    comparisons: usize,
    rows: usize,
    pub(super) nets: Vec<Value>,
    pub(super) pins: Vec<Value>,
    pub(super) segments: Vec<Value>,
    pub(super) contacts: Vec<Value>,
    pub(super) issues: Vec<Value>,
}

impl Report {
    fn charge(&mut self, n: usize) -> Result<(), Problem> {
        self.comparisons = self.comparisons.saturating_add(n);
        if self.comparisons > 2_000_000 {
            return Err(LIMIT);
        }
        Ok(())
    }
    fn reserve(&mut self) -> Result<(), Problem> {
        self.rows += 1;
        if self.rows > 20_000 {
            return Err(LIMIT);
        }
        Ok(())
    }
    fn issue(&mut self, doc: &str, id: &str, reason: &str) -> Result<(), Problem> {
        self.reserve()?;
        self.issues
            .push(json!({"document_id":doc,"id":id,"reason":reason}));
        Ok(())
    }
    fn contact(&mut self, doc: &str, mut row: Value) -> Result<(), Problem> {
        self.reserve()?;
        row["document_id"] = json!(doc);
        self.contacts.push(row);
        Ok(())
    }
    pub(super) fn analyze(index: &Index, filter: &Option<String>) -> Result<Self, Problem> {
        let mut result = Self::default();
        for d in index.project.log.docs.values().filter(|d| {
            d.doc_type == "SCH_PAGE" && d.deleted != Some(true) && matches(filter, &d.id)
        }) {
            result.pages += 1;
            if d.conflicts > 0 {
                result.issue(&d.id, &d.id, "page_log_conflict_skipped")?;
                continue;
            }
            let pins = components::resolve(index, &d.id, &mut result)?;
            wires::analyze(index, &d.id, pins, &mut result)?;
        }
        if result.pages == 0 && filter.is_some() {
            return Err(Problem {
                code: "page_not_found",
                message: "The specified schematic page is absent or deleted.",
            });
        }
        let mut counts = BTreeMap::<String, usize>::new();
        for row in &result.nets {
            if let Some(net) = text(&row["net"]) {
                *counts.entry(net.to_owned()).or_default() += 1;
            }
        }
        for row in &mut result.nets {
            row["same_name_groups"] = json!(text(&row["net"]).map(|net| counts[net]));
        }
        Ok(result)
    }
}

impl Inspect {
    fn read(self) -> Outcome {
        use View::*;
        self.page.check()?;
        if [&self.document_id, &self.net, &self.designator]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty())
            || (self.net.is_some() && !matches!(self.view, Nets | Pins | Segments))
            || (self.designator.is_some() && self.view != Pins)
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use nonblank filters valid for this connection view.",
            });
        }
        let project = Project::read(&self.path)?;
        let report = Report::analyze(&Index::build(&project), &self.document_id)?;
        let rows = match self.view {
            Nets => &report.nets,
            Pins => &report.pins,
            Segments => &report.segments,
            Contacts => &report.contacts,
            Issues => &report.issues,
        };
        let selected: Vec<_> = rows
            .iter()
            .filter(|r| {
                self.net.as_ref().is_none_or(|n| r["net"] == *n)
                    && self
                        .designator
                        .as_ref()
                        .is_none_or(|s| r["designator"] == *s)
            })
            .collect();
        let mut result = self.page.rows(&selected);
        result["view"] = json!(self.view);
        result["units"] = json!({"coordinates":"10 mil","rotation":"deg"});
        result["summary"] = json!({"pages":report.pages,"groups":report.nets.len(),"pins":report.pins.len(),
            "segments":report.segments.len(),"contacts":report.contacts.len(),"issues":report.issues.len(),
            "pins_without_endpoint":report.pins.iter().filter(|r|r["group_id"].is_null()).count(),
            "scope":"Geometry evidence only. See issues and contacts before interpreting names. No electrical or editor verification."});
        result["rules"] = json!([
            "Sheet-local exact endpoints only. Group IDs are local to one document and snapshot.",
            "Y up. Rotate counterclockwise in quarter turns, mirror across Y, then translate. Coordinates up to three decimals.",
            "Interior contacts, crossings, overlapping spans, shared names and disconnected lines of one WIRE do not create joins.",
            "No bus, global, hierarchical, implicit pin, variant or junction expansion."
        ]);
        Ok(project.report(result))
    }
}
impl Action for Inspect {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
