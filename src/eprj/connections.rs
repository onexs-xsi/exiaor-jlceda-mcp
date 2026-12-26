//! Sheet-local topology from exact wire endpoints. Other contact evidence is kept separate.
mod components;
mod geometry;
#[cfg(test)]
mod tests;
mod wires;
pub(super) use geometry::placed_pin;

use super::{
    Action, Outcome, Paging, Problem, Project, WORKER, library, log::Record, matches, review,
};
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
    /// WIRE.dots and LINE.lineGroup geometry. net is the endpoint group name.
    /// direct_net requires one supported direct NET attribute. wire_segment_count
    /// counts resolved segments of that wire on this sheet before filtering.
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

#[derive(Default)]
struct PadNumbers {
    counts: BTreeMap<String, usize>,
    invalid: bool,
}

impl PadNumbers {
    fn observe(&mut self, data: &Value) {
        match library::pad_number(data) {
            Ok(Some(n)) => *self.counts.entry(n).or_default() += 1,
            Ok(None) => (),
            Err(()) => self.invalid = true,
        }
    }

    fn mapping(&self, number: &str) -> &'static str {
        match self.counts.get(number).copied().unwrap_or_default() {
            2.. => "multiple_pads",
            _ if self.invalid || self.counts.is_empty() => "unavailable",
            1 => "number_match",
            _ => "missing_pad",
        }
    }
}

pub(super) struct Index<'a> {
    project: &'a Project,
    records: BTreeMap<&'a str, Vec<&'a Record>>,
    fields: review::Index<'a>,
    pins: BTreeMap<(&'a str, &'a str), Value>,
    pads: BTreeMap<&'a str, PadNumbers>,
}

impl<'a> Index<'a> {
    pub(super) fn build(project: &'a Project) -> Self {
        let mut index = Self {
            project,
            records: BTreeMap::new(),
            fields: review::Index::build(project),
            pins: BTreeMap::new(),
            pads: BTreeMap::new(),
        };
        let mut fields = BTreeMap::<(&str, &str), Vec<_>>::new();
        for r in project.log.effective() {
            let doc = r.document_id.as_str();
            index.records.entry(doc).or_default().push(r);
            match (
                r.doc_type.as_str(),
                r.header["type"].as_str().unwrap_or_default(),
            ) {
                ("SYMBOL", "ATTR") => {
                    if let Some(parent) = text(&r.data["parentId"]) {
                        fields.entry((doc, parent)).or_default().push(r);
                    }
                }
                ("FOOTPRINT", "PAD") => {
                    index.pads.entry(doc).or_default().observe(&r.data);
                }
                _ => {}
            }
        }
        for (&doc, rows) in &mut index.records {
            for pin in rows
                .iter()
                .filter(|r| r.doc_type == "SYMBOL" && r.header["type"] == "PIN")
            {
                if let Some(id) = text(&pin.header["id"]) {
                    let attrs = fields.get(&(doc, id)).map_or(&[][..], Vec::as_slice);
                    index.pins.insert((doc, id), library::terminal(pin, attrs));
                }
            }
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
        let value = if matches!(key, "Symbol" | "Footprint" | "Designator" | "Device") {
            match self.fields.parts(self.project, (doc, parent), key) {
                ("absent", _) => None,
                (_, Some(value)) => Some(value),
                _ => return Err(()),
            }
        } else {
            self.fields.explicit((doc, parent), key)?
        };
        match value {
            None => Ok(None),
            Some(v) if key == "NET" && v == "" => Ok(None),
            Some(v) => text(v).map(Some).ok_or(()),
        }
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
            if d.deleted.is_none() {
                result.issue(&d.id, &d.id, "unknown_document_state")?;
                continue;
            }
            if index.rows(&d.id).iter().any(|r| {
                matches!(
                    r.header["type"].as_str(),
                    Some("CANVAS" | "COMPONENT" | "WIRE" | "LINE")
                ) && !geometry::local_axis(&r.data)
            }) {
                result.issue(&d.id, &d.id, "unsupported_sheet_axis")?;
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
            "Segment net is a group name. direct_net requires a unique supported direct NET on this wire. wire_segment_count includes all resolved segments of that wire on this page. Neither field guarantees editability.",
            "Local file coordinates assume Y up when unmarked. Explicit down or unknown axes are not joined. Rotate counterclockwise in quarter turns, mirror across Y, then translate. Coordinates up to three decimals.",
            "Interior contacts, crossings, overlapping spans, shared names and disconnected lines of one WIRE do not create joins.",
            "Pin rows require a position. Duplicate numbers include unpositioned pins in the selected symbol unit. Blank pad numbers are ignored. Without readable numbered pads or with invalid numbers, a unique match or missing pad cannot be established. Multiple pads with one number do not imply a footprint defect.",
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
