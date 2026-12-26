//! Create a folder project with one schematic, page text and named single-segment wires.
pub mod design;
#[cfg(test)]
mod tests;
use super::{Action, Outcome, Problem, Project, edit};
use crate::{catalog::Access, outputs::sha256};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const TTL: u64 = 600;
pub(super) const MAX_LABEL_BYTES: usize = 512;
const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Use distinct page titles, safe names, nonblank text and distinct wire endpoints. Net names require 1 to 512 UTF-8 bytes without outer whitespace or control characters.",
};
const NET_CONFLICT: Problem = Problem {
    code: "conflicting_net_names",
    message: "Wires sharing an exact endpoint on one page need the same explicit net name. Check the start and end coordinates and names on that page.",
};
const STALE: Problem = Problem {
    code: "stale_plan",
    message: "The creation preview expired or the request or destination changed. Preview again.",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// New absolute project directory. Its last component names the project and .eprj3 entry.
    /// The parent must exist and may not contain links.
    output_dir: PathBuf,
    /// One schematic name, also used for its logical board. No PCB is generated.
    schematic: String,
    /// Ordered pages. Unique titles are used as filenames. Coordinates are integers in 10 mil, Y up.
    pages: Vec<Page>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Page {
    /// Nonblank file stem. Titles must be distinct even when compared without case.
    title: String,
    #[serde(default)]
    texts: Vec<Text>,
    #[serde(default)]
    wires: Vec<Wire>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Text {
    /// Text anchor X in 10 mil.
    x: i32,
    /// Text anchor Y in 10 mil.
    y: i32,
    /// Nonblank text, preserved literally in the record.
    value: String,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Wire {
    /// [x,y] in 10 mil, also the NET label anchor.
    start: [i32; 2],
    /// [x,y] in 10 mil, distinct from start.
    end: [i32; 2],
    /// Explicit NET value, 1 to 512 UTF-8 bytes without outer whitespace or control characters.
    /// Wires sharing an endpoint on this page must agree. A shared name alone does not verify connectivity.
    net: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request returned by file.create_preview.
    request: Request,
    /// Matching creation plan, valid for ten minutes.
    plan_id: String,
}

#[derive(Serialize)]
struct WireIds {
    wire_id: String,
    line_id: String,
    attribute_id: String,
}
#[derive(Serialize)]
struct PageIds {
    title: String,
    document_id: String,
    text_ids: Vec<String>,
    wires: Vec<WireIds>,
}

struct Plan {
    id: String,
    output: PathBuf,
    entry: String,
    board: String,
    schematic: String,
    pages: Vec<PageIds>,
    files: BTreeMap<String, String>,
}

fn epoch() -> Result<u64, Problem> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| STALE)
}

fn document(kind: &str, id: &str, client: &str, ms: u64) -> Vec<String> {
    let head = json!({"type":"DOCHEAD"});
    let data = json!({"docType":kind,"uuid":id,"client":client,"version":ms.to_string(),
        "updateTime":ms,"editVersion":"2.3.0","user":{}});
    vec![format!("{head}||{data}")]
}

fn record(lines: &mut Vec<String>, kind: &str, id: &str, body: Value) {
    let header = json!({"type":kind,"id":id,"ticket":lines.len()});
    lines.push(format!("{header}||{body}"));
}

fn valid_text(s: &str) -> bool {
    !s.trim().is_empty() && !s.contains('\0')
}
fn valid_title(s: &str) -> bool {
    valid_text(s)
        && s.trim() == s
        && !s.contains(['\\', '/'])
        && !s.ends_with('.')
        && s.encode_utf16().count() <= 249
}

impl Request {
    fn prepare(&self, expires: u64) -> Result<Plan, Problem> {
        let output = edit::destination(&self.output_dir, None)?;
        let name = output.file_name().and_then(|s| s.to_str()).ok_or(INVALID)?;
        let mut titles = BTreeSet::new();
        if !valid_title(name)
            || !valid_title(&self.schematic)
            || self.pages.is_empty()
            || self.pages.iter().any(|p| {
                !valid_title(&p.title)
                    || !titles.insert(p.title.to_uppercase())
                    || p.texts.iter().any(|t| !valid_text(&t.value))
                    || p.wires.iter().any(|w| {
                        w.start == w.end
                            || w.net.is_empty()
                            || w.net.len() > MAX_LABEL_BYTES
                            || w.net.trim() != w.net
                            || w.net.chars().any(char::is_control)
                    })
            })
        {
            return Err(INVALID);
        }
        let entries = 2 + self
            .pages
            .iter()
            .map(|p| 3 + p.texts.len() + 3 * p.wires.len())
            .sum::<usize>();
        if self.pages.len() + 5 > 8192 || entries > 250_000 {
            return Err(super::source::LIMIT);
        }
        // Every generated segment has an explicit name. Agreement at both
        // ends therefore also covers a chain of shared endpoints on this page.
        for page in &self.pages {
            let mut names = BTreeMap::new();
            for wire in &page.wires {
                for point in [wire.start, wire.end] {
                    if names
                        .insert(point, &wire.net)
                        .is_some_and(|name| name != &wire.net)
                    {
                        return Err(NET_CONFLICT);
                    }
                }
            }
        }
        let ms = (expires - TTL) * 1000;
        let entry = format!("{name}.eprj3");
        let mut files = BTreeMap::new();
        // Stable 16-hex identities for a named project, page and object slot. No personal IDs.
        let mut seen = BTreeSet::new();
        let mut id = |page: &str, kind: &str, slot: usize| {
            let seed = json!([name, self.schematic, page, kind, slot]);
            let key = sha256(seed.to_string().as_bytes())[..16].to_owned();
            seen.insert(key.clone()).then_some(key).ok_or(INVALID)
        };
        let client = id("", "writer", 0)?;
        let board = id("", "board", 0)?;
        let schematic = id("", "schematic", 0)?;
        let mut profile = json!({"boards":{},"schematics":{},"sheets":{},"pcbs":{},"panels":{},
            "blockSymbols":{},"simSchematics":{},"simulations":{}});
        profile["boards"][&board] = json!({"uuid":board,"title":self.schematic,"zIndex":1});
        profile["schematics"][&schematic] = json!({"uuid":schematic,"name":self.schematic,"board":board,
            "source":"","version":ms.to_string(),"updateTime":ms});
        let mut cfg = document("SCH", &schematic, &client, ms);
        record(
            &mut cfg,
            "META",
            "META",
            json!({"title":self.schematic,"board":board,"source":"","zIndex":1}),
        );
        let folder = format!("sch/{}", self.schematic);
        files.insert(format!("{folder}/{}.ecfg", self.schematic), cfg.join("|\n"));
        files.insert(format!("{folder}/{}.evar", self.schematic), String::new());

        let mut pages = Vec::new();
        for (number, page) in self.pages.iter().enumerate() {
            let title = page.title.clone();
            let document_id = id(&title, "page", 0)?;
            profile["sheets"][&document_id] = json!({"uuid":document_id,"title":title,"schematic_uuid":schematic,
                "source":"","zIndex":number+1,"version":ms.to_string(),"updateTime":ms});
            let mut lines = document("SCH_PAGE", &document_id, &client, ms);
            record(
                &mut lines,
                "CANVAS",
                "CANVAS",
                json!({"originX":0,"originY":0}),
            );
            record(
                &mut lines,
                "META",
                "META",
                json!({"title":title,"schematic":schematic,"source":"","zIndex":number+1}),
            );
            let mut text_ids = vec![];
            for (n, t) in page.texts.iter().enumerate() {
                let text_id = id(&title, "text", n)?;
                record(
                    &mut lines,
                    "TEXT",
                    &text_id,
                    json!({"value":t.value,"x":t.x,"y":t.y,"rotation":0,
                    "zIndex":n+1,"groupId":"","locked":false,"fontSize":10,"fontFamily":null,
                    "color":null,"fillColor":null,"align":null,"fontWeight":null,"underline":null,"italic":null}),
                );
                text_ids.push(text_id);
            }
            let mut wires = vec![];
            for (n, w) in page.wires.iter().enumerate() {
                let wire_id = id(&title, "wire", n)?;
                let line_id = id(&title, "line", n)?;
                let attribute_id = id(&title, "net", n)?;
                let [x, y] = w.start;
                let [end_x, end_y] = w.end;
                let z = page.texts.len() + n + 1;
                record(&mut lines, "WIRE", &wire_id, json!({"zIndex":z}));
                record(
                    &mut lines,
                    "LINE",
                    &line_id,
                    json!({"lineGroup":wire_id,"startX":x,"startY":y,
                    "endX":end_x,"endY":end_y,"strokeWidth":null,"strokeColor":null,"strokeStyle":null,
                    "fillStyle":null,"fillColor":null}),
                );
                record(
                    &mut lines,
                    "ATTR",
                    &attribute_id,
                    json!({"key":"NET","value":w.net,"parentId":wire_id,
                    "keyVisible":false,"valueVisible":true,"x":x,"y":y,"rotation":0,"zIndex":z,
                    "fontFamily":null,"fontSize":null,"color":null,"fillColor":null,"align":null,
                    "fontWeight":null,"underline":null,"italic":null,"strikeout":null}),
                );
                wires.push(WireIds {
                    wire_id,
                    line_id,
                    attribute_id,
                });
            }
            files.insert(format!("{folder}/{title}.esch2"), lines.join("|\n"));
            pages.push(PageIds {
                title,
                document_id,
                text_ids,
                wires,
            });
        }
        let index = json!({"format":"folder","name":name,"profile":profile,"pcb_count":0,"config":{"defaultSheet":"","settings":{}}});
        files.insert(
            entry.clone(),
            serde_json::to_string_pretty(&index).expect("JSON index"),
        );
        edit::validate(&files)?;
        let binding = json!(["file.create_preview", crate::VERSION, self, output, expires]);
        let id = format!("{expires}-{}", sha256(binding.to_string().as_bytes()));
        Ok(Plan {
            id,
            output,
            entry,
            board,
            schematic,
            pages,
            files,
        })
    }

    fn preview(self) -> Outcome {
        let expires = epoch()? + TTL;
        let plan = self.prepare(expires)?;
        let mut result = plan.summary();
        result["request"] = json!(self);
        result["expires_unix"] = json!(expires);
        result["applied"] = json!(false);
        Ok(result)
    }
}

impl Plan {
    fn summary(&self) -> Value {
        json!({"plan_id":self.id,"entry":self.entry,"board_id":self.board,"schematic_id":self.schematic,
            "pages":self.pages,"units":"10 mil","scope":"Folder format only. No editor, assembly or electrical validation."})
    }
    fn verified(&self, request: &Request, p: &Project) -> bool {
        self.verified_pages(request, p, 0, &BTreeMap::new())
    }
    fn verified_pages(
        &self,
        request: &Request,
        p: &Project,
        extra_documents: usize,
        extra_records: &BTreeMap<&str, usize>,
    ) -> bool {
        let profile: BTreeMap<_, _> = p
            .profile
            .iter()
            .map(|v| (v["id"].as_str().unwrap_or_default(), &v["fields"]))
            .collect();
        let docs = &p.log.docs;
        if profile.len() != self.pages.len() + 2
            || docs.len() != self.pages.len() + 1 + extra_documents
            || !profile.contains_key(self.board.as_str())
            || !profile
                .get(self.schematic.as_str())
                .is_some_and(|v| v["board"] == self.board && v["name"] == request.schematic)
            || !docs
                .get(&self.schematic)
                .is_some_and(|d| d.doc_type == "SCH" && d.parent_id.as_ref() == Some(&self.board))
        {
            return false;
        }
        let records: BTreeMap<_, _> = p
            .log
            .effective()
            .filter(|r| r.doc_type == "SCH_PAGE")
            .map(|r| {
                (
                    (
                        r.document_id.as_str(),
                        r.header["id"].as_str().unwrap_or_default(),
                    ),
                    r,
                )
            })
            .collect();
        for (num, (page, ids)) in request.pages.iter().zip(&self.pages).enumerate() {
            let doc_id = ids.document_id.as_str();
            if !profile.get(doc_id).is_some_and(|v| {
                v["schematic_uuid"] == self.schematic
                    && v["uuid"] == doc_id
                    && v["title"] == page.title
                    && v["zIndex"] == num + 1
            }) || !docs.get(doc_id).is_some_and(|d| {
                d.doc_type == "SCH_PAGE"
                    && d.title.as_ref() == Some(&page.title)
                    && d.parent_id.as_ref() == Some(&self.schematic)
                    && d.conflicts == 0
                    && d.deleted == Some(false)
                    && d.effective_records
                        == 2 + page.texts.len()
                            + 3 * page.wires.len()
                            + extra_records.get(doc_id).copied().unwrap_or(0)
            }) {
                return false;
            }
            let has = |kind: &str, key: &str, fields: Value| {
                records.get(&(doc_id, key)).is_some_and(|row| {
                    row.header["type"] == kind
                        && fields
                            .as_object()
                            .expect("verification fields")
                            .iter()
                            .all(|(k, v)| row.data.get(k) == Some(v))
                })
            };
            for (t, key) in page.texts.iter().zip(&ids.text_ids) {
                if !has("TEXT", key, json!({"value":t.value,"x":t.x,"y":t.y})) {
                    return false;
                }
            }
            for (w, keys) in page.wires.iter().zip(&ids.wires) {
                if !has("WIRE", &keys.wire_id, json!({}))
                    || !has(
                        "LINE",
                        &keys.line_id,
                        json!({"lineGroup":keys.wire_id,"startX":w.start[0],"startY":w.start[1],"endX":w.end[0],"endY":w.end[1]}),
                    )
                    || !has(
                        "ATTR",
                        &keys.attribute_id,
                        json!({"key":"NET","value":w.net,"parentId":keys.wire_id,"valueVisible":true,"x":w.start[0],"y":w.start[1]}),
                    )
                {
                    return false;
                }
            }
        }
        true
    }
}

impl Apply {
    fn apply(self) -> Outcome {
        let expires = crate::state::parse_plan(&self.plan_id)?;
        let now = epoch()?;
        if expires <= now || expires > now + TTL {
            return Err(STALE);
        }
        let plan = self.request.prepare(expires)?;
        if plan.id != self.plan_id || epoch()? >= expires {
            return Err(STALE);
        }
        let project = edit::publish(&plan.output, &plan.files)?;
        if !plan.verified(&self.request, &project) {
            return Err(edit::UNVERIFIED);
        }
        let mut result = plan.summary();
        result["applied"] = json!(true);
        result["verified"] = json!(true);
        result["output_dir"] = json!(self.request.output_dir);
        result["output_sha256"] = json!(project.source.sha256);
        Ok(result)
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.preview())
            .await
            .map_err(|_| super::WORKER)?
    }
}
impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.apply())
            .await
            .map_err(|_| edit::UNVERIFIED)?
    }
}
