//! Compare two explicit library devices by terminal number and selected evidence, independent of log IDs.
mod fields;
mod terminals;
#[cfg(test)]
mod tests;

use super::{
    Action, Outcome, Paging, Problem, Project, WORKER, library,
    log::{Record, Status},
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Use exact nonblank DEVICE IDs. An optional number filter applies only to numbers, pins or pads.",
};
const LIMIT: Problem = Problem {
    code: "library_comparison_limit",
    message: "Each selected device is limited to 10000 attributes and 10000 terminals per linked document.",
};

#[derive(Default, Deserialize, Serialize, Clone, Copy, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Per-number pin and pad counts on both sides. All symbol parts are counted together.
    #[default]
    Numbers,
    /// Compare unique pin numbers, lengths and names. Positions and stored angles require matching coordinate fields and Y directions.
    Pins,
    /// Compare unique pad numbers, footprint-local centers, default shapes and nominal sizes.
    Pads,
    /// Bounded DEVICE META.attributes strings, excluding the three model keys.
    Attributes,
    /// Explicit model reference, title and nine raw transform parameters. No model loading.
    Models,
    /// Missing references, unsupported fields, uncertain and duplicate terminal numbers.
    Issues,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Compare {
    /// Absolute before .eprj3 entry or project directory.
    path: PathBuf,
    /// Exact before DEVICE UUID from file.library.
    device_id: String,
    /// Absolute after .eprj3 entry or project directory.
    other_path: PathBuf,
    /// Exact after DEVICE UUID from file.library.
    other_device_id: String,
    /// Defaults to numbers. IDs and source locations are evidence, not matching keys.
    #[serde(default)]
    view: View,
    /// Optional trimmed textual number, preserving leading zeroes. For numbers, pins and pads.
    number: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

fn text(v: &Value) -> Option<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
}
fn source(r: &Record) -> Value {
    let id = &r.header["id"];
    json!({"document_id":r.document_id,"file":r.file,"line":r.line,
        "id":(id.is_number()||text(id).is_some()).then_some(id)})
}

struct Section<'a> {
    status: &'static str,
    rows: Vec<&'a Record>,
    meta: Option<&'a Record>,
    canvas_conflict: bool,
}
impl<'a> Section<'a> {
    fn select(p: &'a Project, id: Option<&str>, kind: &str) -> Self {
        let unavailable = |status| Self {
            status,
            rows: vec![],
            meta: None,
            canvas_conflict: false,
        };
        let Some(id) = id else {
            return unavailable("missing_reference");
        };
        let Some(doc) = p.log.docs.get(id) else {
            return unavailable("missing_document");
        };
        if doc.doc_type != kind {
            return unavailable("wrong_document_type");
        }
        if doc.deleted == Some(true) {
            return unavailable("deleted");
        }
        // A conflict confined to symbol canvases invalidates the coordinate
        // frame but does not hide unrelated pin numbers, names or lengths.
        if doc.deleted.is_none()
            || (doc.conflicts > 0
                && (kind != "SYMBOL"
                    || p.log.records.iter().any(|r| {
                        r.document_id == id
                            && r.status == Status::Conflict
                            && r.header["type"] != "CANVAS"
                    })))
        {
            return unavailable("conflict");
        }
        let rows: Vec<_> = p.log.effective().filter(|r| r.document_id == id).collect();
        let mut metas = rows.iter().copied().filter(|r| r.header["type"] == "META");
        let Some(meta) = metas.next() else {
            return unavailable("missing_metadata");
        };
        if metas.next().is_some() {
            return unavailable("ambiguous_metadata");
        }
        Self {
            status: "present",
            rows,
            meta: Some(meta),
            canvas_conflict: doc.conflicts > 0,
        }
    }
}

struct Side {
    summary: Value,
    pins: terminals::Index,
    pads: terminals::Index,
    attrs: fields::Attributes,
    issues: Vec<Value>,
}

impl Side {
    fn read(path: &Path, id: &str, side: &str) -> Result<Self, Problem> {
        let p = Project::read(path)?;
        let device = Section::select(&p, Some(id), "DEVICE");
        let attrs = device
            .meta
            .map(|m| &m.data["attributes"])
            .filter(|a| a.is_object());
        let attrs_status = if device.status != "present" {
            device.status
        } else if attrs.is_none() {
            "missing_attributes"
        } else {
            "present"
        };
        let mut issues = Vec::new();
        if attrs_status != "present" {
            issues.push(json!({"document_id":id,"kind":"device","reason":attrs_status}));
        }
        let mut summary = json!({"sha256":p.source.sha256,"device_id":id,"status":attrs_status,
            "source":device.meta.map(source),"ignored_entries":p.source.ignored});
        let mut read = |field: &str, kind: &str, pin: bool| -> Result<terminals::Index, Problem> {
            let key = if pin { "symbol" } else { "footprint" };
            let reference = attrs.and_then(|a| text(&a[field]));
            let doc = Section::select(&p, reference, kind);
            let status = if attrs.is_none() {
                "device_unavailable"
            } else if reference.is_none()
                && attrs.is_some_and(|a| {
                    !a[field].is_null() && a[field].as_str().is_none_or(|s| !s.trim().is_empty())
                })
            {
                "invalid_reference"
            } else {
                doc.status
            };
            if status != "present" {
                issues.push(json!({"kind":key,"document_id":reference,"reason":status}));
            }
            let index = terminals::Index::read(&doc, pin, &mut issues)?;
            summary[key] = json!({"id":reference,"status":status,"source":doc.meta.map(source),
                "terminal_count":(status=="present").then_some(index.total),"distinct_numbers":index.available.then_some(index.groups.len()),
                "duplicate_numbers":index.available.then(||index.groups.values().filter(|v|v.len()>1).count()),
                "uncertain_numbers":index.available.then_some(index.uncertain)});
            if pin && status == "present" {
                summary[key]["canvas_axis"] = json!(index.canvas_axis);
            } else if !pin && status == "present" {
                summary[key]["unnumbered"] = json!(index.unnumbered_pads);
            }
            Ok(index)
        };
        let pins = read("Symbol", "SYMBOL", true)?;
        let pads = read("Footprint", "FOOTPRINT", false)?;
        let attrs = fields::Attributes::read(attrs, &mut issues)?;
        for issue in &mut issues {
            issue["side"] = json!(side);
        }
        summary["issues"] = json!(issues.len());
        Ok(Self {
            summary,
            pins,
            pads,
            attrs,
            issues,
        })
    }
}

impl Compare {
    fn read(self) -> Outcome {
        self.page.check()?;
        if [&self.device_id, &self.other_device_id]
            .iter()
            .any(|s| s.trim().is_empty() || s.len() > 512)
            || self.number.as_ref().is_some_and(|s| {
                s.trim().is_empty() || !matches!(self.view, View::Numbers | View::Pins | View::Pads)
            })
        {
            return Err(INVALID);
        }
        let before = Side::read(&self.path, &self.device_id, "before")?;
        let after = Side::read(&self.other_path, &self.other_device_id, "after")?;
        let mut result = match self.view {
            View::Issues => self.page.rows(
                &before
                    .issues
                    .iter()
                    .chain(&after.issues)
                    .collect::<Vec<_>>(),
            ),
            View::Models | View::Attributes => fields::compare(&self, &before.attrs, &after.attrs),
            _ => terminals::compare(&self, &before, &after),
        };
        result["view"] = json!(self.view);
        result["before"] = before.summary;
        result["after"] = after.summary;
        result["units"] = json!({"pins":"10 mil","pads":"mil","stored_rotation":"deg",
            "model_size_offset":"raw file parameters","model_rotation":"deg"});
        result["scope"] = json!(
            "Selected embedded DEVICE attributes and local terminal fields only. Trimmed numbers preserve leading zeroes. Unnumbered pads are listed separately in issues and excluded from numbered comparisons. Matching numbered rows do not prove complete correspondence. Pin counts span all parts. Unmarked pin frames assume Y up. Compare raw coordinates and rotation only for matching fields and resolved CANVAS/PIN axes. No part alignment, board placement, full pad stack, external model, assembly or compatibility verification."
        );
        Ok(result)
    }
}
impl Action for Compare {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
