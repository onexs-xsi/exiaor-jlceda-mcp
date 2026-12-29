//! Live read-only queries to the paired EDA project.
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
};

const INVALID: Problem = Problem {
    code: "invalid_plugin_reply",
    message: "The plugin returned inconsistent project, drawing or object data.",
};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Page {
    project: Project,
    document: Document,
    components: Vec<Component>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    objects: Option<Vec<Object>>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    unavailable: Option<Vec<ObjectKind>>,
    component_check: ComponentCheck,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Project {
    pub(crate) id: String,
    pub(crate) name: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Document {
    id: String,
    name: String,
    kind: DocumentKind,
}

// An omitted category was not requested. Null must not appear to be a successful empty read.
fn supplied<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Object {
    id: String,
    kind: ObjectKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    net: Option<String>,
    #[serde(
        default,
        deserialize_with = "supplied",
        skip_serializing_if = "Option::is_none"
    )]
    layer: Option<u16>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum ObjectKind {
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
enum ComponentCheck {
    Stable,
    Unverified,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum DocumentKind {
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
struct Component {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    designator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    footprint: Option<String>,
    // Only set when a terminal search omitted non-matching pins.
    #[serde(skip_serializing_if = "Option::is_none")]
    pin_count: Option<usize>,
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

impl Page {
    fn validate(&self) -> Result<(), Problem> {
        if !self.project.valid() || !self.document.valid() {
            return Err(INVALID);
        }
        let mut ids = HashSet::new();
        for component in &self.components {
            let pins = component.pins.as_deref().unwrap_or_default();
            if !identifier(&component.id)
                || !ids.insert(&component.id)
                || component
                    .pin_count
                    .is_some_and(|n| pins.is_empty() || n <= pins.len())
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
                if missing.len() > kinds.len()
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

// The extension is contacted only inside a requested action. Nothing returned
// by the editor is retained between calls, including during pagination.
async fn request(payload: Value, expected_session: Option<&str>) -> Outcome {
    if expected_session.is_some_and(|id| !identifier(id)) {
        return Err(Problem {
            code: "invalid_args",
            message: "Use a session_id returned by the current plugin connection.",
        });
    }
    let session = expected_session.map(str::to_owned);
    #[cfg(test)]
    let test_dir = crate::desktop::TEST_DIR.try_with(Clone::clone).ok();
    tokio::task::spawn_blocking(move || {
        let send = || crate::plugin::request(payload, session.as_deref());
        #[cfg(test)]
        if let Some(dir) = test_dir {
            return crate::desktop::TEST_DIR.sync_scope(dir, send);
        }
        send()
    })
    .await
    .map_err(|_| Problem {
        code: "plugin_read_failed",
        message: "The plugin request did not finish.",
    })?
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProjectInfo {
    /// Require this exact live connection.
    session_id: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Documents {
    /// Require this exact live connection.
    session_id: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct ProjectReply {
    project: Project,
    session_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct DirectoryReply {
    project: Project,
    session_id: String,
    documents: Vec<Document>,
    active_document_id: Option<String>,
}

impl Project {
    pub(crate) fn valid(&self) -> bool {
        identifier(&self.id) && !self.name.trim().is_empty() && label(&self.name)
    }
}

impl Document {
    fn valid(&self) -> bool {
        identifier(&self.id) && !self.name.trim().is_empty() && label(&self.name)
    }
}

impl Action for ProjectInfo {
    async fn run(self) -> Outcome {
        let data = request(json!({"op":"project"}), self.session_id.as_deref()).await?;
        let reply: ProjectReply = serde_json::from_value(data).map_err(|_| INVALID)?;
        if !reply.project.valid() || !identifier(&reply.session_id) {
            return Err(INVALID);
        }
        Ok(json!(reply))
    }
}

impl Action for Documents {
    async fn run(self) -> Outcome {
        let data = request(json!({"op":"documents"}), self.session_id.as_deref()).await?;
        directory(data)
    }
}

fn directory(data: Value) -> Outcome {
    let reply: DirectoryReply = serde_json::from_value(data).map_err(|_| INVALID)?;
    let mut ids = HashSet::new();
    if !reply.project.valid()
        || !identifier(&reply.session_id)
        || reply
            .documents
            .iter()
            .any(|d| !d.valid() || !ids.insert(&d.id))
        || reply
            .active_document_id
            .as_ref()
            .is_some_and(|id| !ids.contains(id))
    {
        return Err(INVALID);
    }
    Ok(json!(reply))
}

#[derive(Clone, Copy, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Scope {
    Active,
    Project,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct Target {
    /// Active drawing by default. Use project to read all sheets and PCBs. Omit when supplying document_id.
    scope: Option<Scope>,
    /// Exact ID from plugin.documents. Reads this drawing only. Omit scope when using this option.
    document_id: Option<String>,
    /// Require this exact live connection.
    session_id: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct Continuation {
    /// Required when offset > 0. Repeat the previous revision and filters. Each page rereads EDA and checks the result.
    #[schemars(length(min = 64, max = 64))]
    revision: Option<String>,
}

impl Continuation {
    fn check(&self, paging: &Paging) -> Result<Option<&str>, Problem> {
        paging.check()?;
        if paging.offset > 0 && self.revision.is_none()
            || self.revision.as_deref().is_some_and(|s| {
                s.len() != 64
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Supply the revision returned for these filters before advancing the offset.",
            });
        }
        Ok(self.revision.as_deref())
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Overview {
    #[serde(flatten)]
    target: Target,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Search {
    /// Case-insensitive substring. Whole designator or component ID matches also list observed pins or pads.
    #[schemars(length(min = 1, max = 256))]
    query: String,
    /// Restrict matches to one field. Kind means primitive type, pin means pin or pad number.
    #[serde(default)]
    field: Field,
    /// Require a whole field match, ignoring case and outer whitespace.
    #[serde(default)]
    exact: bool,
    #[serde(flatten)]
    target: Target,
    #[serde(flatten)]
    continuation: Continuation,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Default, Clone, Copy, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Field {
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
    #[serde(flatten)]
    target: Target,
    #[serde(flatten)]
    continuation: Continuation,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Op {
    Overview,
    Search,
    Assess,
    Bom,
    Nets,
    Compare,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    session_id: String,
    project: Project,
    pages: Vec<Page>,
}

#[derive(Debug)]
struct Reading {
    op: Op,
    scope: &'static str,
    session_id: String,
    revision: String,
    pages: Vec<Page>,
}

struct Request {
    op: Op,
    scope: &'static str,
    payload: Value,
    session_id: Option<String>,
    // Group filters are applied after complete groups have been built locally.
    filter: Value,
}

impl Target {
    fn command(&self, op: Op) -> Result<Request, Problem> {
        let scope = match (self.scope, self.document_id.as_deref()) {
            (None | Some(Scope::Active), None) => "active",
            (Some(Scope::Project), None) => "project",
            (None, Some(id)) if identifier(id) => "document",
            _ => {
                return Err(Problem {
                    code: "invalid_args",
                    message: "Use scope active or project, or supply only an exact document_id from plugin.documents.",
                });
            }
        };
        let mut payload = json!({"op":op,"scope":scope});
        if let Some(id) = &self.document_id {
            payload["document_id"] = json!(id);
        }
        Ok(Request {
            op,
            scope,
            payload,
            session_id: self.session_id.clone(),
            filter: Value::Null,
        })
    }
}

impl Request {
    async fn read(self, expected: Option<&str>) -> Result<Reading, Problem> {
        let data = request(self.payload.clone(), self.session_id.as_deref()).await?;
        self.decode(data, expected)
    }

    fn decode(self, data: Value, expected: Option<&str>) -> Result<Reading, Problem> {
        let reply: Reply = serde_json::from_value(data).map_err(|_| INVALID)?;
        let mut seen = HashSet::new();
        if !identifier(&reply.session_id)
            || !reply.project.valid()
            || reply.pages.is_empty()
            || self.scope != "project" && reply.pages.len() != 1
        {
            return Err(INVALID);
        }
        let filtered_pins =
            self.op == Op::Search && matches!(self.payload["field"].as_str(), Some("pin" | "net"));
        for page in &reply.pages {
            page.validate()?;
            if page.project != reply.project
                || (!filtered_pins && page.components.iter().any(|c| c.pin_count.is_some()))
                || !seen.insert(&page.document.id)
                || self.payload["document_id"]
                    .as_str()
                    .is_some_and(|id| id != page.document.id)
            {
                return Err(INVALID);
            }
        }
        // Include the ordering as well as the operation, filters, connection
        // and data. Paging never splices together two different row sequences.
        let bytes =
            serde_json::to_vec(&(self.payload, self.filter, &reply)).map_err(|_| INVALID)?;
        let revision = crate::outputs::sha256(&bytes);
        if expected.is_some_and(|id| id != revision) {
            return Err(Problem {
                code: "stale_revision",
                message: "The connection, query or live data changed. Restart at offset 0 without revision.",
            });
        }
        Ok(Reading {
            op: self.op,
            scope: self.scope,
            session_id: reply.session_id,
            revision,
            pages: reply.pages,
        })
    }
}

impl Action for Overview {
    async fn run(self) -> Outcome {
        let read = self.target.command(Op::Overview)?.read(None).await?;
        Ok(describe(&read))
    }
}

impl Search {
    fn command(&self) -> Result<Request, Problem> {
        let mut req = self.target.command(Op::Search)?;
        req.payload["query"] = json!(needle(Some(&self.query))?);
        req.payload["field"] = json!(self.field);
        req.payload["exact"] = json!(self.exact);
        Ok(req)
    }
}

impl Action for Search {
    async fn run(self) -> Outcome {
        let read = self
            .command()?
            .read(self.continuation.check(&self.paging)?)
            .await?;
        Ok(query::render(&read, &self.paging, Some(&self)))
    }
}

impl Action for Assess {
    async fn run(self) -> Outcome {
        let read = self
            .target
            .command(Op::Assess)?
            .read(self.continuation.check(&self.paging)?)
            .await?;
        Ok(query::render(&read, &self.paging, None))
    }
}

fn needle(query: Option<&str>) -> Result<String, Problem> {
    let Some(s) = query else {
        return Ok(String::new());
    };
    if s.trim().is_empty() || s.chars().count() > 256 || s.chars().any(char::is_control) {
        return Err(Problem {
            code: "invalid_args",
            message: "Use a nonblank filter of at most 256 characters without control characters.",
        });
    }
    Ok(s.trim().to_lowercase())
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
            value["document_id"] = json!(page.document.id);
            value["document_name"] = json!(page.document.name);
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
