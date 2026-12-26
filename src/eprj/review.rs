//! Schematic facts from resolved records. No geometry-based connectivity or variant evaluation.
#[cfg(test)]
mod tests;
use super::{
    Action, Outcome, Paging, Problem, Project, WORKER,
    log::{Record, Status},
    matches,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

#[derive(Deserialize, Serialize, Default, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Live SCH_PAGE documents, including pages without components.
    Pages,
    /// Effective text-ID COMPONENT records, including frames, flags and surviving records on conflicted pages.
    #[default]
    Components,
    /// Individual ATTR records, including attributes without a direct component parent.
    Attributes,
    /// One row per effective text-ID component. Explicit attributes override device META.attributes.
    /// No grouping, variant evaluation, stock lookup or BOM eligibility inference.
    Materials,
    /// WIRE and BUS names from NET attributes. Shared names do not prove connectivity.
    Nets,
    /// Repeated explicit designators across all pages, one row per occurrence. Check multipart devices.
    Duplicates,
    /// Sheet and schematic references and device, symbol and footprint UUIDs.
    References,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Review {
    /// Absolute path to a local .eprj3 index or its project directory.
    path: PathBuf,
    /// Select a derived schematic view. Defaults to components.
    #[serde(default)]
    view: View,
    /// Exact sheet UUID. Counts, duplicate checks and shared names use the entire project.
    document_id: Option<String>,
    /// Exact explicit designator for components, materials, duplicates or their direct attributes.
    /// Nonblank placement text up to 512 UTF-8 bytes, excluding control characters and data URIs.
    designator: Option<String>,
    /// Exact NET attribute for the nets view only.
    net: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.trim().is_empty())
}

pub(super) fn designator_text(value: &Value) -> Option<&str> {
    text(value).filter(|s| {
        s.len() <= 512
            && !s.chars().any(char::is_control)
            && s.trim_start()
                .get(..5)
                .is_none_or(|p| !p.eq_ignore_ascii_case("data:"))
    })
}

type Key<'a> = (&'a str, &'a str);
type Fields<'a> = BTreeMap<&'a str, Option<&'a Value>>;

#[derive(Default)]
pub(super) struct Index<'a> {
    pub(super) components: BTreeMap<Key<'a>, &'a Record>,
    wires: Vec<(Key<'a>, &'a Record)>,
    attributes: Vec<&'a Record>,
    fields: BTreeMap<Key<'a>, Fields<'a>>,
    devices: BTreeMap<&'a str, Option<&'a Value>>,
    ambiguous_parents: BTreeSet<Key<'a>>,
    skipped: usize,
}

impl<'a> Index<'a> {
    pub(super) fn build(project: &'a Project) -> Self {
        let mut index = Self::default();
        let mut owners = BTreeSet::new();
        for r in project.log.effective() {
            let doc = r.document_id.as_str();
            let kind = &r.header["type"];
            if r.doc_type == "DEVICE" && kind == "META" {
                index
                    .devices
                    .entry(doc)
                    .and_modify(|m| *m = None)
                    .or_insert(Some(&r.data["attributes"]));
            } else if r.doc_type == "SCH_PAGE" {
                if kind == "ATTR" {
                    index.attributes.push(r);
                    if let (Some(parent), Some(name)) =
                        (text(&r.data["parentId"]), text(&r.data["key"]))
                    {
                        let value = &r.data["value"];
                        // Competing values under different ATTR IDs cannot be ordered by ticket.
                        index
                            .fields
                            .entry((doc, parent))
                            .or_default()
                            .entry(name)
                            .and_modify(|prior| {
                                if *prior != Some(value) {
                                    *prior = None;
                                }
                            })
                            .or_insert(Some(value));
                    }
                } else if kind == "COMPONENT" || kind == "WIRE" || kind == "BUS" {
                    let Some(id) = text(&r.header["id"]) else {
                        index.skipped += 1;
                        continue;
                    };
                    if !owners.insert((doc, id)) {
                        index.ambiguous_parents.insert((doc, id));
                    }
                    if kind == "COMPONENT" {
                        index.components.insert((doc, id), r);
                    } else {
                        index.wires.push(((doc, id), r));
                    }
                }
            }
        }
        for r in &project.log.records {
            if r.status == Status::Conflict
                && r.doc_type == "SCH_PAGE"
                && r.header["type"] == "ATTR"
                && let (Some(parent), Some(name)) =
                    (text(&r.data["parentId"]), text(&r.data["key"]))
            {
                index
                    .fields
                    .entry((&r.document_id, parent))
                    .or_default()
                    .insert(name, None);
            }
        }
        for key in &index.ambiguous_parents {
            if let Some(fields) = index.fields.get_mut(key) {
                for value in fields.values_mut() {
                    *value = None;
                }
            }
        }
        index.wires.sort_by_key(|(key, _)| *key);
        index
            .attributes
            .sort_by_key(|r| (&r.document_id, r.header["id"].as_str()));
        index
    }

    pub(super) fn explicit(&self, key: Key, name: &str) -> Result<Option<&'a Value>, ()> {
        if self.ambiguous_parent(key) {
            return Err(());
        }
        match self.fields.get(&key).and_then(|m| m.get(name)) {
            Some(Some(value)) => Ok(Some(value)),
            Some(None) => Err(()),
            None => Ok(None),
        }
    }

    fn field(&self, key: Key, name: &str) -> Option<&'a Value> {
        self.fields.get(&key)?.get(name).copied().flatten()
    }

    fn designation(&self, key: Key) -> (&'static str, Option<&'a Value>) {
        match self.fields.get(&key).and_then(|m| m.get("Designator")) {
            None => ("absent", None),
            Some(None) => ("ambiguous", None),
            Some(Some(v)) if designator_text(v).is_some() => ("component", Some(*v)),
            Some(Some(_)) => ("invalid_designator", None),
        }
    }

    fn designator(&self, key: Key) -> Option<&'a str> {
        self.designation(key).1.and_then(Value::as_str)
    }

    pub(super) fn ambiguous_parent(&self, key: Key) -> bool {
        self.ambiguous_parents.contains(&key)
    }

    fn net(&self, key: Key) -> Option<&'a str> {
        self.field(key, "NET").and_then(text)
    }

    pub(super) fn parts(
        &self,
        project: &Project,
        key: Key,
        name: &str,
    ) -> (&'static str, Option<&'a Value>) {
        if name == "Designator" {
            return self.designation(key);
        }
        if let Some(value) = self.fields.get(&key).and_then(|m| m.get(name)) {
            return if value.is_none() {
                ("ambiguous", None)
            } else {
                ("component", *value)
            };
        }
        if name != "Device"
            && let Some(link) = self.fields.get(&key).and_then(|m| m.get("Device"))
        {
            // A tied META can remove every effective template row. Its absence cannot
            // establish that an inherited field was not specified.
            let Some(device) = link.and_then(text) else {
                return ("uncertain_device", None);
            };
            if project.log.docs.get(device).is_none_or(|doc| {
                doc.doc_type != "DEVICE" || doc.deleted != Some(false) || doc.conflicts > 0
            }) {
                return ("uncertain_device", None);
            }
            let Some(template) = self
                .devices
                .get(device)
                .copied()
                .flatten()
                .filter(|v| v.is_object())
            else {
                return ("uncertain_device", None);
            };
            if let Some(value) = template.get(name) {
                return ("device", Some(value));
            }
        }
        ("absent", None)
    }
}

fn target(project: &Project, expected: &str, id: Option<&str>) -> &'static str {
    let Some(id) = id else { return "unspecified" };
    match project.log.docs.get(id) {
        Some(doc) if doc.doc_type != expected => "wrong_type",
        Some(doc) if doc.deleted == Some(true) => "deleted",
        Some(doc) if doc.conflicts > 0 => "conflict",
        Some(_) => "present",
        None if project
            .profile
            .iter()
            .any(|r| r["id"] == id && r["doc_type"] == expected) =>
        {
            "profile_only"
        }
        None => "missing",
    }
}

fn location(r: &Record) -> Value {
    json!({"document_id":r.document_id,"id":r.header["id"],"file":r.file,"line":r.line})
}

impl Review {
    fn read(self) -> Outcome {
        use View::*;
        self.page.check()?;
        if [&self.document_id, &self.designator, &self.net]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty())
            || (self.designator.is_some()
                && !matches!(self.view, Components | Materials | Duplicates | Attributes))
            || (self.net.is_some() && self.view != Nets)
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use nonblank filters supported by the requested schematic view.",
            });
        }
        let project = Project::read(&self.path)?;
        let index = Index::build(&project);
        let pages: Vec<_> = project
            .log
            .docs
            .values()
            .filter(|d| d.doc_type == "SCH_PAGE" && d.deleted == Some(false))
            .collect();
        let mut counts = BTreeMap::new();
        let mut conflicted_components = 0usize;
        let mut ambiguous_components = 0usize;
        let mut unknown_designators = 0usize;
        for &key in index.components.keys() {
            if project.log.docs[key.0].conflicts > 0 {
                conflicted_components += 1;
            }
            if index.ambiguous_parent(key) {
                ambiguous_components += 1;
            }
            if let Some(name) = index.designator(key) {
                *counts.entry(name).or_insert(0usize) += 1;
            } else {
                unknown_designators += 1;
            }
        }
        let mut names = BTreeMap::<_, BTreeSet<_>>::new();
        for &(key, _) in &index.wires {
            if let Some(net) = index.net(key) {
                names.entry(net).or_default().insert(key.0);
            }
        }
        let accept_page = |id: &str| matches(&self.document_id, id);
        let accept_name = |designator: Option<&str>| {
            self.designator
                .as_deref()
                .is_none_or(|d| Some(d) == designator)
        };
        let mut rows = vec![];
        match self.view {
            Pages => {
                for d in &pages {
                    if accept_page(&d.id) {
                        rows.push(json!(d));
                    }
                }
            }
            Attributes => {
                for r in &index.attributes {
                    if !accept_page(&r.document_id) {
                        continue;
                    }
                    let parent = text(&r.data["parentId"]);
                    let key = (r.document_id.as_str(), parent.unwrap_or_default());
                    let designator = if index.components.contains_key(&key) {
                        index.designator(key)
                    } else {
                        None
                    };
                    if !accept_name(designator) {
                        continue;
                    }
                    let mut row = location(r);
                    row["parent_id"] = json!(parent);
                    row["designator"] = json!(designator);
                    row["key"] = r.data["key"].clone();
                    row["value"] = r.data["value"].clone();
                    rows.push(row);
                }
            }
            Nets => {
                for &(key, r) in &index.wires {
                    let net = index.net(key);
                    if !accept_page(key.0) || self.net.as_deref().is_some_and(|n| Some(n) != net) {
                        continue;
                    }
                    let mut row = location(r);
                    row["kind"] = r.header["type"].clone();
                    row["net"] = json!(net);
                    row["same_name_page_count"] = json!(net.map(|n| names[n].len()));
                    row["ambiguous"] = json!(
                        index
                            .fields
                            .get(&key)
                            .is_some_and(|fields| fields.get("NET") == Some(&None))
                    );
                    rows.push(row);
                }
            }
            Components | Materials | Duplicates | References => {
                if self.view == References {
                    for entry in &project.profile {
                        if entry["doc_type"] == "SCH_PAGE"
                            && let Some(id) = text(&entry["id"])
                            && accept_page(id)
                        {
                            rows.push(json!({"document_id":id,"source":"profile","target_type":"SCH_PAGE","target_id":id,
                                "status":target(&project,"SCH_PAGE",Some(id))}));
                        }
                    }
                    for d in &pages {
                        if !accept_page(&d.id) {
                            continue;
                        }
                        rows.push(json!({"document_id":d.id,"source":"META.schematic","target_type":"SCH","target_id":d.parent_id,
                            "status":target(&project,"SCH",d.parent_id.as_deref())}));
                    }
                }
                for (&key, r) in &index.components {
                    let designator = index.designator(key);
                    if !accept_page(key.0) || !accept_name(designator) {
                        continue;
                    }
                    let occurrences = designator.map(|name| counts[name]);
                    if self.view == Duplicates && occurrences.unwrap_or_default() < 2 {
                        continue;
                    }
                    let mut row = location(r);
                    row["designator"] = json!(designator);
                    row["designator_source"] = json!(index.designation(key).0);
                    row["ambiguous_parent"] = json!(index.ambiguous_parent(key));
                    row["page_conflicts"] = json!(project.log.docs[key.0].conflicts);
                    row["occurrences"] = json!(occurrences);
                    row["part_id"] = r.data["partId"].clone();
                    row["ambiguous_keys"] = json!(
                        index
                            .fields
                            .get(&key)
                            .into_iter()
                            .flatten()
                            .filter_map(|(name, v)| v.is_none().then_some(name))
                            .collect::<Vec<_>>()
                    );
                    if self.view == References {
                        for (name, kind) in [
                            ("Device", "DEVICE"),
                            ("Symbol", "SYMBOL"),
                            ("Footprint", "FOOTPRINT"),
                        ] {
                            let (source, value) = index.parts(&project, key, name);
                            let id = value.and_then(text);
                            let mut item = row.clone();
                            item["target_type"] = json!(kind);
                            item["target_id"] = json!(id);
                            item["source"] = json!(source);
                            item["status"] =
                                json!(if matches!(source, "ambiguous" | "uncertain_device") {
                                    source
                                } else {
                                    target(&project, kind, id)
                                });
                            rows.push(item);
                        }
                        continue;
                    }
                    let fields: &[&str] = if self.view == Materials {
                        &[
                            "Device",
                            "Symbol",
                            "Footprint",
                            "Name",
                            "Value",
                            "Manufacturer",
                            "Manufacturer Part",
                            "Supplier",
                            "Supplier Part",
                            "Add into BOM",
                        ]
                    } else {
                        &["Device", "Symbol", "Footprint"]
                    };
                    for &name in fields {
                        let (source, value) = index.parts(&project, key, name);
                        row["fields"][name] = json!(value);
                        row["sources"][name] = json!(source);
                    }
                    rows.push(row);
                }
            }
        }
        let mut result = self.page.rows(&rows);
        result["view"] = json!(self.view);
        result["summary"] = json!({
            "pages":pages.len(),"components":index.components.len(),"attributes":index.attributes.len(),
            "wires_and_buses":index.wires.len(),"net_names":names.len(),
            "duplicate_designators":counts.values().filter(|&&n|n>1).count(),
            "unsupported_object_ids":index.skipped,
            "ambiguous_parent_ids":index.ambiguous_parents.len(),
            "ambiguous_component_ids":ambiguous_components,
            "missing_or_unknown_designators":unknown_designators,
            "conflicted_pages":pages.iter().filter(|d|d.conflicts>0).count(),
            "components_on_conflicted_pages":conflicted_components,
            "components_on_unconflicted_pages":index.components.len()-conflicted_components,
            "scope":"Project counts include effective text-ID components on conflicted pages. File exports skip those pages. IDs shared by a component and wire or bus leave direct attributes ambiguous. Explicit designators and NET names do not establish assembly or electrical connectivity."
        });
        Ok(project.report(result))
    }
}

impl Action for Review {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
