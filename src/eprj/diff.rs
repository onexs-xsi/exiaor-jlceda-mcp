//! Compare logical objects by typed identity. Physical file changes are a separate view.
mod revisions;
#[cfg(test)]
mod tests;
use super::{
    Action, Outcome, Paging, Problem, Project, WORKER,
    log::{Document, Record, Status},
    matches,
    source::Source,
    wiring::expected_source,
};
use crate::outputs::sha256;
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

#[derive(Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Resolved payload changes by document, type and typed ID, ignoring clocks, paths and history.
    #[default]
    Records,
    /// 支持的图页 META、文字、属性、导线、PCB 直线、过孔和文字的前后值。只显示选定的短标量字段。
    Revisions,
    /// Document identity, deletion state, title, parent and layout by relative file name.
    Documents,
    /// Declared profile entries, including their index metadata.
    Profile,
    /// Recognized file bytes by relative path. Includes history and formatting differences.
    Files,
    /// Competing highest-priority records on either side, including persistent ambiguities.
    Conflicts,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Compare {
    /// Before: absolute path to a local .eprj3 index or its project directory.
    path: PathBuf,
    /// After: absolute path to the second .eprj3 index or its project directory.
    other_path: PathBuf,
    /// 原件已识别文件的指纹，续查时传入前一次的 before.sha256。
    #[serde(default, deserialize_with = "expected_source")]
    #[schemars(with = "String", extend("pattern" = "^[0-9a-f]{64}$"))]
    expected_source_sha256: Option<String>,
    /// 对照工程已识别文件的指纹，续查时传入前一次的 after.sha256。
    #[serde(default, deserialize_with = "expected_source")]
    #[schemars(with = "String", extend("pattern" = "^[0-9a-f]{64}$"))]
    expected_other_sha256: Option<String>,
    /// Defaults to effective records. Summary totals ignore filters.
    #[serde(default)]
    view: View,
    /// Exact document UUID or profile key. Unavailable for files.
    document_id: Option<String>,
    /// Exact document type, e.g. SCH_PAGE or SYMBOL. Unavailable for files.
    doc_type: Option<String>,
    /// Exact record type, e.g. COMPONENT or ATTR. For records, revisions or conflicts.
    record_type: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Key<'a> {
    doc_type: &'a str,
    document_id: &'a str,
    record_type: &'a str,
    // Stringified JSON preserves the difference between e.g. 1 and "1".
    identity: String,
}

impl<'a> Key<'a> {
    fn doc(doc_type: &'a str, document_id: &'a str) -> Self {
        Self {
            doc_type,
            document_id,
            record_type: "",
            identity: String::new(),
        }
    }
    fn record(r: &'a Record) -> Self {
        let kind = r.header["type"].as_str().expect("log type");
        let identity = if kind == "DELETE_DOC" {
            String::new()
        } else {
            r.header["id"].to_string()
        };
        Self {
            doc_type: &r.doc_type,
            document_id: &r.document_id,
            record_type: kind,
            identity,
        }
    }
}

enum Item<'a> {
    Record(&'a Record),
    Doc(&'a Document),
    Profile(&'a Value),
    File(&'a Source),
    Conflict(Vec<&'a Record>),
}

fn evidence(r: &Record) -> Value {
    let bytes = serde_json::to_vec(&r.data).expect("JSON payload");
    json!({"file":r.file,"line":r.line,"data_sha256":sha256(&bytes),"data_bytes":bytes.len()})
}

impl Item<'_> {
    fn describe(&self) -> Value {
        match self {
            Self::Record(r) => evidence(r),
            Self::Doc(d) => {
                json!({"title":d.title,"parent_id":d.parent_id,"deleted":d.deleted,"files":d.files})
            }
            Self::Profile(p) => {
                json!({"section":p["section"],"fields_sha256":sha256(&serde_json::to_vec(&p["fields"]).expect("profile"))})
            }
            Self::File(f) => json!(f),
            Self::Conflict(rows) => json!(rows.iter().map(|r| evidence(r)).collect::<Vec<_>>()),
        }
    }
    fn differs(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Record(a), Self::Record(b)) => a.data != b.data,
            (Self::Doc(a), Self::Doc(b)) => {
                a.title != b.title
                    || a.parent_id != b.parent_id
                    || a.deleted != b.deleted
                    || a.files != b.files
            }
            (Self::File(a), Self::File(b)) => a.sha256 != b.sha256,
            (Self::Profile(a), Self::Profile(b)) => a != b,
            // Keep unresolved conflicts visible even when both sides have them.
            _ => true,
        }
    }
    fn payload(&self) -> Option<&Value> {
        match self {
            Self::Record(r) => Some(&r.data),
            Self::Profile(p) => Some(&p["fields"]),
            _ => None,
        }
    }
}

type Items<'a> = BTreeMap<Key<'a>, Item<'a>>;

fn collect(project: &Project, view: View) -> Items<'_> {
    let mut result = BTreeMap::new();
    match view {
        View::Records | View::Revisions => {
            for r in project.log.effective() {
                result.insert(Key::record(r), Item::Record(r));
            }
        }
        View::Conflicts => {
            for r in &project.log.records {
                if r.status == Status::Conflict
                    && let Item::Conflict(rows) = result
                        .entry(Key::record(r))
                        .or_insert_with(|| Item::Conflict(vec![]))
                {
                    rows.push(r);
                }
            }
        }
        View::Documents => {
            for d in project.log.docs.values() {
                result.insert(Key::doc(&d.doc_type, &d.id), Item::Doc(d));
            }
        }
        View::Profile => {
            for p in &project.profile {
                result.insert(
                    Key::doc(
                        p["doc_type"].as_str().expect("profile type"),
                        p["id"].as_str().expect("profile id"),
                    ),
                    Item::Profile(p),
                );
            }
        }
        View::Files => {
            for file in &project.source.files {
                result.insert(Key::doc("", &file.file), Item::File(file));
            }
        }
    }
    result
}

fn row(key: &Key, left: Option<&Item>, right: Option<&Item>, view: View) -> Value {
    let change = match (view, left, right) {
        (View::Conflicts, None, _) => "new_conflict",
        (View::Conflicts, _, None) => "no_longer_conflicted",
        (View::Conflicts, _, _) => "unresolved",
        (_, None, _) => "added",
        (_, _, None) => "removed",
        _ => "modified",
    };
    let mut result = json!({"change":change,"before":left.map(Item::describe),"after":right.map(Item::describe)});
    if view != View::Files {
        result["document_id"] = json!(key.document_id);
        result["doc_type"] = json!(key.doc_type);
    }
    if !key.record_type.is_empty() {
        result["record_type"] = json!(key.record_type);
        result["record_id"] = serde_json::from_str(&key.identity).unwrap_or(Value::Null);
    }
    if let (Some(a), Some(b)) = (left.and_then(Item::payload), right.and_then(Item::payload))
        && let (Some(a), Some(b)) = (a.as_object(), b.as_object())
    {
        let keys = a
            .keys()
            .chain(b.keys())
            .filter(|key| a.get(*key) != b.get(*key))
            .collect::<BTreeSet<_>>();
        result["changed_fields"] = json!(keys);
    }
    result
}

impl Compare {
    fn read(self) -> Outcome {
        use View::*;
        self.page.check()?;
        if [&self.document_id, &self.doc_type, &self.record_type]
            .into_iter()
            .flatten()
            .any(|s| s.trim().is_empty())
            || (self.view == Files && (self.document_id.is_some() || self.doc_type.is_some()))
            || (self.record_type.is_some() && !matches!(self.view, Records | Revisions | Conflicts))
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use nonblank document and record filters supported by the selected comparison view.",
            });
        }
        let before = Project::read(&self.path)?;
        let after = Project::read(&self.other_path)?;
        if self
            .expected_source_sha256
            .is_some_and(|hash| hash != before.source.sha256)
            || self
                .expected_other_sha256
                .is_some_and(|hash| hash != after.source.sha256)
        {
            return Err(Problem {
                code: "stale_source",
                message: "至少一份工程与指定的来源指纹不符。请重新读取两份工程，从第一页开始比较。",
            });
        }
        let blocked: BTreeSet<_> = [&before, &after]
            .into_iter()
            .flat_map(|p| &p.log.records)
            .filter(|r| r.status == Status::Conflict)
            .map(Key::record)
            .collect();
        let mut summary = json!({"scope":"Resolved JSON payloads. No unit conversion, electrical comparison or checks of ignored files."});
        let mut rows = Vec::new();
        let mut total = 0;
        let mut projected = 0;
        // Revisions is a bounded projection of the same resolved changes, not
        // another pass over the project. Only materialize the requested page.
        for view in [Records, Documents, Profile, Files, Conflicts] {
            let a = collect(&before, view);
            let b = collect(&after, view);
            let mut count = 0usize;
            for key in a.keys().chain(b.keys()).collect::<BTreeSet<_>>() {
                if view == Records
                    && (blocked.contains(key)
                        || [&before, &after].iter().any(|p| {
                            p.log
                                .docs
                                .get(key.document_id)
                                .is_some_and(|d| d.deleted.is_none())
                        }))
                {
                    continue;
                }
                let left = a.get(key);
                let right = b.get(key);
                if let (Some(l), Some(r)) = (left, right)
                    && !l.differs(r)
                {
                    continue;
                }
                count += 1;
                let revision = if view == Records {
                    revisions::spec(key)
                } else {
                    None
                };
                projected += usize::from(revision.is_some());
                if (view == self.view || (self.view == Revisions && revision.is_some()))
                    && matches(&self.document_id, key.document_id)
                    && matches(&self.doc_type, key.doc_type)
                    && matches(&self.record_type, key.record_type)
                {
                    if total >= self.page.offset as usize && rows.len() < self.page.limit as usize {
                        rows.push(if self.view == Revisions {
                            revision
                                .expect("supported record")
                                .row(key, left, right, &before, &after)
                        } else {
                            row(key, left, right, view)
                        });
                    }
                    total += 1;
                }
            }
            summary[json!(view).as_str().expect("view")] = json!(count);
            if view == Records {
                summary["revisions"] = json!(projected);
                summary["unprojected_records"] = json!(count - projected);
            }
        }
        let offset = total.min(self.page.offset as usize);
        let next = offset + rows.len();
        let mut page = json!({"total":total,"offset":offset,"items":rows,"next_offset":(next<total).then_some(next)});
        page["view"] = json!(self.view);
        page["before"] = before.report(json!({}))["project"].take();
        page["after"] = after.report(json!({}))["project"].take();
        if self.view == Revisions {
            revisions::scope(&mut page);
        }
        page["summary"] = summary;
        Ok(page)
    }
}

impl Action for Compare {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
