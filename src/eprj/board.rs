//! Read PCB document evidence. Footprint primitives are never promoted to board geometry.
mod geometry;
mod links;
#[cfg(test)]
mod tests;

use super::{
    Action, Outcome, Paging, Problem, Project, WORKER,
    log::{Document, Record},
    matches,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

#[derive(
    Clone,
    Copy,
    Default,
    Deserialize,
    Serialize,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
enum View {
    /// PCB documents, including skipped conflicts. Counts exclude deleted documents.
    #[default]
    Boards,
    /// LAYER declarations and separate LAYER_PHYS records. Only physical zIndex describes stack order.
    Layers,
    /// BOARD paths, explicit outline polygons and outline-layer candidates. No closure or area validation.
    Outlines,
    /// Placements, embedded links and separate COMPONENT.attrs and DEVICE.META.attributes model declarations. No model loading or assembly checks.
    Components,
    /// Distinct names per board from NET settings and inspected primitive or mapping fields.
    Nets,
    /// LINE, ARC and POLY candidates on declared TOP, BOTTOM, SIGNAL or PLANE layers.
    Tracks,
    /// Board PAD records only. For footprint-local pads use file.library.
    Pads,
    /// Board VIA records only.
    Vias,
    /// Explicit PAD_NET and FOOTPRINT_NET keys with local target resolution.
    Mappings,
    /// Conflicts, incomplete references and unsupported fields encountered by this reader.
    Issues,
    /// Uninterpreted board records, including non-routing drawings. No raw payloads.
    Unknown,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Absolute .eprj3 index or project directory.
    path: PathBuf,
    /// Exact PCB document UUID, not the project board ID or footprint UUID.
    document_id: Option<String>,
    /// Defaults to boards. Never evaluates electrical connectivity or manufacturing rules.
    #[serde(default)]
    view: View,
    /// Exact name in nets, tracks, pads, vias or mappings.
    net: Option<String>,
    /// Exact numeric code in layers, outlines, components, tracks or pads.
    layer_id: Option<i64>,
    #[serde(flatten)]
    page: Paging,
}

fn label(v: &Value) -> Option<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
}
// Pad numbers alone may be JSON integers. A float can also be a parser's
// approximation of an out-of-range integer, so it cannot establish identity.
fn pad_number(v: &Value) -> Option<String> {
    match v {
        Value::Number(n) if n.is_i64() || n.is_u64() => Some(n.to_string()),
        _ => label(v).map(str::to_owned),
    }
}
fn number(v: &Value) -> Option<&Value> {
    v.is_number().then_some(v)
}
fn kind(r: &Record) -> &str {
    r.header["type"].as_str().expect("parsed record type")
}
fn source(r: &Record) -> Value {
    let id = &r.header["id"];
    json!({"document_id":r.document_id,"file":r.file,"line":r.line,"type":label(&r.header["type"]),
        "id":(id.is_number()||id.as_str().is_some_and(|s|s.len()<=2048)).then_some(id)})
}

// Composite IDs are JSON array strings, distinct from the normal primitive IDs.
pub(super) fn key(r: &Record, size: usize) -> Option<Vec<Value>> {
    let text = r.header["id"].as_str().filter(|s| s.len() <= 2048)?;
    let parts: Vec<Value> = serde_json::from_str(text).ok()?;
    (parts.len() == size && parts[0] == kind(r)).then_some(parts)
}

#[derive(Default)]
struct Names {
    settings: usize,
    tracks: usize,
    pads: usize,
    vias: usize,
    mappings: usize,
    first: Value,
}
type NetIndex = BTreeMap<String, Names>;
fn observe(nets: &mut NetIndex, name: Option<&str>, view: View, r: &Record) {
    if let Some(name) = name {
        let entry = nets.entry(name.to_owned()).or_insert_with(|| Names {
            first: source(r),
            ..Names::default()
        });
        match view {
            View::Nets => entry.settings += 1,
            View::Tracks => entry.tracks += 1,
            View::Pads => entry.pads += 1,
            View::Vias => entry.vias += 1,
            View::Mappings => entry.mappings += 1,
            _ => {}
        }
    }
}

struct Report<'a> {
    query: &'a Inspect,
    counts: BTreeMap<View, usize>,
    items: Vec<Value>,
    total: usize,
}
impl Report<'_> {
    // Keep only one requested page even on dense boards.
    fn push(&mut self, view: View, value: Value) {
        self.push_with(view, value, |_| {});
    }
    fn push_with(&mut self, view: View, mut value: Value, enrich: impl FnOnce(&mut Value)) {
        *self.counts.entry(view).or_default() += 1;
        if self.query.view != view
            || self.query.net.as_ref().is_some_and(|n| value["net"] != *n)
            || self
                .query
                .layer_id
                .is_some_and(|id| value["layer_id"] != id)
        {
            return;
        }
        if self.total >= self.query.page.offset as usize
            && self.items.len() < self.query.page.limit as usize
        {
            enrich(&mut value);
            self.items.push(value);
        }
        self.total += 1;
    }
    fn issue(&mut self, r: &Record, reason: &str) {
        let mut row = source(r);
        row["reason"] = json!(reason);
        self.push(View::Issues, row);
    }
    fn scan(&mut self, doc: &Document, rows: &[&Record], library: &links::Library) {
        let conflicts = doc.conflicts != 0 || doc.deleted.is_none();
        self.push(View::Boards,json!({"document_id":doc.id,"title":doc.title.as_deref().filter(|s|s.len()<=512),
            "effective_records":doc.effective_records,"files":doc.files.len(),"conflicts":doc.conflicts,"skipped":conflicts}));
        if conflicts {
            self.push(
                View::Issues,
                json!({"document_id":doc.id,"reason":"pcb_log_conflict_skipped"}),
            );
            return;
        }
        let mut nets = NetIndex::new();
        let layers = geometry::layers(rows, self);
        let links = links::Index::build(rows, self);
        let mut declared = false;
        let mut outlines = false;
        for &r in rows {
            match kind(r) {
                "LAYER" | "LAYER_PHYS" | "ATTR" | "META" => (),
                "NET" => {
                    let parts = key(r, 2);
                    if let Some(name) = parts.as_ref().and_then(|k| label(&k[1])) {
                        observe(&mut nets, Some(name), View::Nets, r);
                    } else {
                        self.issue(r, "invalid_net_key");
                    }
                }
                "COMPONENT" => {
                    if r.data["layerId"]
                        .as_i64()
                        .and_then(|id| layers.get(&id))
                        .copied()
                        .flatten()
                        .is_none()
                    {
                        self.issue(r, "unresolved_component_layer");
                    }
                    links.component(r, library, self);
                }
                "PAD_NET" | "FOOTPRINT_NET" => links.mapping(r, library, self, &mut nets),
                "BOARD" | "LINE" | "ARC" | "POLY" | "PAD" | "VIA" => {
                    let view = geometry::inspect(r, &layers, self, &mut nets);
                    outlines |= view == View::Outlines;
                    declared |= kind(r) == "BOARD" && r.header["id"] == "BOARD";
                }
                _ => self.push(View::Unknown, source(r)),
            }
        }
        if !outlines {
            self.push(
                View::Issues,
                json!({"document_id":doc.id,"reason":"no_recognized_outline_record"}),
            );
        }
        if !declared && outlines {
            self.push(
                View::Issues,
                json!({"document_id":doc.id,"reason":"outline_candidates_only"}),
            );
        }
        for (net, n) in nets {
            if n.settings > 1 {
                self.push(
                    View::Issues,
                    json!({"document_id":doc.id,"reason":"duplicate_net_settings","net":net}),
                );
            }
            self.push(View::Nets,json!({"document_id":doc.id,"net":net,"settings":n.settings,
                "tracks":n.tracks,"vias":n.vias,"pads":n.pads,"mappings":n.mappings,"first_source":n.first}));
        }
    }
}

impl Inspect {
    fn read(self) -> Outcome {
        use View::*;
        self.page.check()?;
        if self
            .document_id
            .as_ref()
            .is_some_and(|v| v.trim().is_empty())
            || self.net.as_ref().is_some_and(|v| {
                v.trim().is_empty() || !matches!(self.view, Nets | Tracks | Pads | Vias | Mappings)
            })
            || self.layer_id.is_some()
                && !matches!(self.view, Layers | Outlines | Components | Tracks | Pads)
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use nonblank exact PCB filters supported by the selected view.",
            });
        }
        let project = Project::read(&self.path)?;
        let mut report = Report {
            query: &self,
            items: vec![],
            total: 0,
            counts: BTreeMap::new(),
        };
        let mut records = BTreeMap::<&str, Vec<&Record>>::new();
        for r in project
            .log
            .effective()
            .filter(|r| r.doc_type == "PCB" && matches(&self.document_id, &r.document_id))
        {
            records.entry(&r.document_id).or_default().push(r);
        }
        let library = links::Library::new(&project, self.view == Components);
        for doc in project.log.docs.values().filter(|d| {
            d.doc_type == "PCB" && d.deleted != Some(true) && matches(&self.document_id, &d.id)
        }) {
            let rows = records.get(doc.id.as_str()).map_or(&[][..], Vec::as_slice);
            report.scan(doc, rows, &library);
        }
        if self.document_id.is_some() && !report.counts.contains_key(&Boards) {
            return Err(Problem {
                code: "pcb_not_found",
                message: "The requested PCB document is absent or deleted.",
            });
        }
        for item in project.profile.iter().filter(|p| p["doc_type"] == "PCB") {
            let Some(id) = label(&item["id"]).filter(|id| matches(&self.document_id, id)) else {
                continue;
            };
            if project
                .log
                .docs
                .get(id)
                .is_none_or(|doc| doc.doc_type != "PCB" || doc.deleted == Some(true))
            {
                report.push(
                    Issues,
                    json!({"document_id":id,"reason":"unresolved_profile_pcb"}),
                );
            }
        }
        for view in [
            Boards, Layers, Outlines, Components, Nets, Tracks, Pads, Vias, Mappings, Issues,
            Unknown,
        ] {
            report.counts.entry(view).or_default();
        }
        let end = self.page.offset as usize + report.items.len();
        let mut page = json!({"view":self.view,"summary":report.counts,"total":report.total,"offset":self.page.offset,
            "items":report.items,"next_offset":(end<report.total).then_some(end),
            "units":{"coordinates":"mil","lengths":"mil","angles":"deg CCW","thickness_raw":"0.1 mm"},
            "scope":"Effective PCB records only. Counts precede net and layer filters. Layer and route candidates, path tokens and name references do not establish a closed outline, physical connectivity, DRC or manufacturability. Footprint geometry stays local."});
        if self.view == Components {
            page["model_scope"] = json!(
                "Compare COMPONENT.attrs and linked DEVICE META.attributes by exact ID only (1-64 ASCII letters, digits, hyphens or underscores, starting with a letter or digit). Single-sided declarations remain unverified. nine_numbers indicates syntax only. No override selection, model lookup, transform evaluation or assembly check."
            );
        }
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
