//! Review admitted document snapshots. No operation here contacts the editor.
mod coverage;
mod query;
pub(crate) mod rollup;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, HashSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    paging::Paging,
    plugin::Page,
};

const INVALID: Problem = Problem {
    code: "invalid_snapshot",
    message: "Expected protocol 1, one document and bounded components and primitives with unique IDs.",
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Snapshot {
    protocol: u8,
    pub(crate) project: Project,
    pub(crate) document: Document,
    pub(crate) components: Vec<Component>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) objects: Option<Vec<Object>>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) unavailable: Option<Vec<ObjectKind>>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) component_check: Option<ComponentCheck>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Project {
    pub(crate) id: String,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Document {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) kind: DocumentKind,
}

// A missing primitive section denotes a legacy snapshot. Null is not an
// explicit inventory and must not be interpreted as an empty scan.
fn supplied<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Object {
    pub(crate) id: String,
    pub(crate) kind: ObjectKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) net: Option<String>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    pub(crate) layer: Option<u16>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ObjectKind {
    Wire,
    Netflag,
    Netport,
    Netlabel,
    Line,
    Arc,
    Via,
    Pour,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ComponentCheck {
    Stable,
    Unverified,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DocumentKind {
    Schematic,
    Pcb,
}

impl DocumentKind {
    fn primitives(self) -> [ObjectKind; 4] {
        use ObjectKind::*;
        match self {
            Self::Schematic => [Wire, Netflag, Netport, Netlabel],
            Self::Pcb => [Line, Arc, Via, Pour],
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Component {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    designator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    footprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pins: Option<Vec<Pin>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    number: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    net: Option<String>,
}

fn label(s: &str) -> bool {
    s.len() <= 1024
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

fn identifier(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.len() <= 256 && !s.chars().any(char::is_control)
}

impl Snapshot {
    pub(crate) fn validate(&self) -> Result<(), Problem> {
        if self.protocol != 1
            || !identifier(&self.project.id)
            || !identifier(&self.document.id)
            || [&self.project.name, &self.document.name]
                .iter()
                .any(|s| s.trim().is_empty() || !label(s))
            || self.components.len() > 10_000
        {
            return Err(INVALID);
        }
        let mut ids = HashSet::new();
        let mut remaining = 100_000_usize;
        for component in &self.components {
            let pins = component.pins.as_deref().unwrap_or_default();
            remaining = remaining.checked_sub(pins.len()).ok_or(INVALID)?;
            if !identifier(&component.id)
                || !ids.insert(&component.id)
                || [
                    &component.designator,
                    &component.name,
                    &component.value,
                    &component.footprint,
                ]
                .into_iter()
                .flatten()
                .any(|s| !label(s))
                || pins.iter().any(|p| {
                    p.number.trim().is_empty()
                        || !label(&p.number)
                        || p.net.as_deref().is_some_and(|s| !label(s))
                })
            {
                return Err(INVALID);
            }
        }
        match (&self.objects, &self.unavailable) {
            (None, None) => (),
            (Some(objects), Some(missing)) => {
                let kinds = self.document.kind.primitives();
                if objects.len() > 50_000
                    || missing.len() > kinds.len()
                    || missing.iter().any(|k| !kinds.contains(k))
                    || missing.iter().collect::<HashSet<_>>().len() != missing.len()
                    || objects.iter().any(|o| {
                        !kinds.contains(&o.kind)
                            || missing.contains(&o.kind)
                            || (o.layer.is_some()
                                && !matches!(
                                    o.kind,
                                    ObjectKind::Line | ObjectKind::Arc | ObjectKind::Pour
                                ))
                            || !identifier(&o.id)
                            || !ids.insert(&o.id)
                            || o.net.as_deref().is_some_and(|s| !label(s))
                    })
                {
                    return Err(INVALID);
                }
            }
            _ => return Err(INVALID),
        }
        Ok(())
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Overview {
    /// Exact document ID from documents. Omit to include all approved drawings.
    document_id: Option<String>,
    /// If present, require this exact approved collection.
    snapshot_id: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Search {
    /// Search a case-insensitive substring. Exact designator or component ID matches also list observed pins.
    #[schemars(length(min = 1, max = 256))]
    query: String,
    /// Restrict matches to one field. Kind means primitive type, pin means pin or pad number.
    #[serde(default)]
    field: Field,
    /// Require a whole field match, ignoring case and outer whitespace.
    #[serde(default)]
    exact: bool,
    /// Exact document ID from documents. Omit to search all approved drawings.
    document_id: Option<String>,
    /// Required for offset > 0. Repeat the same filters and the returned snapshot_id on subsequent pages.
    snapshot_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Default, Clone, Copy, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Field {
    #[default]
    All,
    Id,
    Designator,
    Name,
    Value,
    Footprint,
    Pin,
    Net,
    /// wire, netflag, netport, netlabel, line, arc, via or pour.
    Kind,
    /// Decimal layer number as returned by EDA.
    Layer,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Assess {
    /// Exact document ID from documents. Omit to check each approved drawing separately.
    document_id: Option<String>,
    /// Required for offset > 0. Repeat the same filters and the returned snapshot_id on subsequent pages.
    snapshot_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Action for Overview {
    async fn run(self) -> Outcome {
        let (pages, captured_at, id) = load(
            &Paging {
                offset: 0,
                limit: 1,
            },
            self.snapshot_id.as_deref(),
            self.document_id.as_deref(),
        )?;
        Ok(describe(&pages, captured_at, &id))
    }
}

impl Action for Search {
    async fn run(self) -> Outcome {
        if self.query.trim().is_empty()
            || self.query.chars().count() > 256
            || self.query.chars().any(char::is_control)
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use a nonblank query of at most 256 characters without control characters.",
            });
        }
        let (pages, captured_at, id) = load(
            &self.paging,
            self.snapshot_id.as_deref(),
            self.document_id.as_deref(),
        )?;
        Ok(query::render(
            &pages,
            captured_at,
            &id,
            &self.paging,
            Some(&self),
        ))
    }
}

impl Action for Assess {
    async fn run(self) -> Outcome {
        let (pages, captured_at, id) = load(
            &self.paging,
            self.snapshot_id.as_deref(),
            self.document_id.as_deref(),
        )?;
        Ok(query::render(&pages, captured_at, &id, &self.paging, None))
    }
}

fn load(
    paging: &Paging,
    expected: Option<&str>,
    document_id: Option<&str>,
) -> Result<(Vec<Page>, u64, String), Problem> {
    paging.check()?;
    if paging.offset > 0 && expected.is_none() {
        return Err(Problem {
            code: "invalid_args",
            message: "Provide the snapshot_id from the first page before advancing the offset.",
        });
    }
    let (pages, captured_at, id) = crate::plugin::snapshot()?;
    let selected = select(pages, &id, expected, document_id)?;
    Ok((selected, captured_at, id))
}

fn select(
    mut pages: Vec<Page>,
    id: &str,
    expected: Option<&str>,
    document_id: Option<&str>,
) -> Result<Vec<Page>, Problem> {
    if expected.is_some_and(|wanted| wanted != id) {
        return Err(Problem {
            code: "stale_snapshot",
            message: "The approved project data changed. Check plugin.overview and restart at offset 0.",
        });
    }
    let project = &pages.first().ok_or(INVALID)?.data.project;
    let mut seen = HashSet::new();
    if pages.iter().any(|p| {
        p.data.project.id != project.id
            || p.data.project.name != project.name
            || !seen.insert(&p.data.document.id)
    }) {
        return Err(INVALID);
    }
    if let Some(wanted) = document_id {
        pages.retain(|p| p.data.document.id == wanted);
        if pages.is_empty() {
            return Err(Problem {
                code: "unknown_document",
                message: "Use an exact document_id from plugin.overview for this set of drawings.",
            });
        }
    }
    Ok(pages)
}

use coverage::describe;

#[derive(Default, Serialize)]
struct Fields {
    present: usize,
    empty: usize,
    unknown: usize,
}

impl Fields {
    fn record(&mut self, field: &Option<String>) {
        match field.as_deref().map(str::trim) {
            None => self.unknown += 1,
            Some("") => self.empty += 1,
            Some(_) => self.present += 1,
        }
    }
}

type Occurrences = HashMap<String, usize>;

// Count all matches but materialize only the page. A single large component can
// otherwise repeat its full labels thousands of times for a pin number search.
struct Rows<'a> {
    paging: &'a Paging,
    total: usize,
    items: Vec<Value>,
}

impl<'a> Rows<'a> {
    fn new(paging: &'a Paging) -> Self {
        Self {
            paging,
            total: 0,
            items: Vec::new(),
        }
    }

    fn finish(self, result: &mut Value) {
        let end = self.paging.offset as usize + self.items.len();
        result["total"] = json!(self.total);
        result["offset"] = json!(self.paging.offset);
        result["next_offset"] = json!((end < self.total).then_some(end));
        result["items"] = Value::Array(self.items);
    }

    fn sourced(&mut self, page: &Page, row: impl FnOnce() -> Value) {
        self.push(|| {
            let mut value = row();
            value["document_id"] = json!(page.data.document.id);
            value["document_name"] = json!(page.data.document.name);
            value["captured_at"] = json!(page.captured_at);
            value
        });
    }

    fn push(&mut self, row: impl FnOnce() -> Value) {
        if self.total >= self.paging.offset as usize
            && self.items.len() < self.paging.limit as usize
        {
            self.items.push(row());
        }
        self.total += 1;
    }
}

impl Component {
    fn key(&self) -> Option<String> {
        self.designator
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
    }
}
