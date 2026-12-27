//! Local, verified DRC observations. Native reports and document source are never stored wholesale.
mod difference;
#[cfg(test)]
mod tests;
use crate::{
    catalog::{Access, Action, Outcome, Problem},
    editor::{INVALID_REPLY, Target},
    outputs,
    paging::Paging,
    schematic::invalid,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const FORMAT: &str = "jlceda_drc_observation_v1";
const MAX_BYTES: usize = 8 * 1024 * 1024;
const BAD: Problem = Problem {
    code: "invalid_drc_archive",
    message: "The selected JSON is not a bounded, internally consistent DRC observation archive.",
};
const HASH: Problem = Problem {
    code: "drc_archive_digest_mismatch",
    message: "The selected file does not match the supplied SHA-256. Verify the path and original capture receipt.",
};
fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn exact(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.len() <= 1024 && !s.chars().any(char::is_control)
}
fn text(s: &Option<String>) -> bool {
    s.as_deref().is_none_or(exact)
}
fn net(s: &Option<String>) -> bool {
    s.as_deref().is_none_or(|s| s.is_empty() || exact(s))
}
#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Document {
    Schematic {
        schematic_id: String,
        page_id: String,
    },
    Pcb {
        pcb_id: String,
    },
}
impl Document {
    fn scopes(&self) -> (&'static str, &'static str) {
        match self {
            Self::Schematic { .. } => ("current_schematic", "active_page_only"),
            Self::Pcb { .. } => ("active_pcb", "active_pcb"),
        }
    }
}
#[derive(Deserialize, Serialize)]
#[serde(tag = "method", rename_all = "snake_case", deny_unknown_fields)]
enum Native {
    SchematicStrictDetailsGateDetails {
        gate_passed: bool,
    },
    PcbFreshDetailedReadback {
        state: String,
        failed_rules: u64,
        reported_violations: u64,
        checked_at: Option<u64>,
    },
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Object {
    id: String,
    sheet: Option<String>,
    object_type: Option<String>,
    net: Option<String>,
    verified: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Row {
    rule: Option<String>,
    native_type: Option<String>,
    net: Option<String>,
    objects: Vec<Object>,
    objects_complete: bool,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    format: String,
    project_id: String,
    document: Document,
    editor_version: String,
    mode: String,
    captured_at: u64,
    source_revision: String,
    result_digest: String,
    batch_id: Option<String>,
    native: Native,
    native_scope: String,
    source_guard_scope: String,
    detail_count: usize,
    rows: Vec<Row>,
}
impl Archive {
    fn valid(&self) -> bool {
        let sch = matches!(self.document, Document::Schematic { .. });
        self.format == FORMAT
            && [self.project_id.as_str(), &self.editor_version, &self.mode]
                .into_iter()
                .all(exact)
            && self.document.scopes()
                == (self.native_scope.as_str(), self.source_guard_scope.as_str())
            && self.captured_at > 0
            && digest(&self.source_revision)
            && digest(&self.result_digest)
            && self.batch_id.as_deref().is_none_or(digest)
            && self.detail_count <= 32768
            && self.detail_count == self.rows.len()
            && match (&self.document, &self.native) {
                (
                    Document::Schematic {
                        schematic_id,
                        page_id,
                    },
                    Native::SchematicStrictDetailsGateDetails { .. },
                ) => {
                    exact(schematic_id)
                        && exact(page_id)
                        && self.batch_id.is_some()
                        && ((self.detail_count == 0)
                            == (self.result_digest == outputs::sha256(b"[]")))
                }
                (
                    Document::Pcb { pcb_id },
                    Native::PcbFreshDetailedReadback {
                        state,
                        failed_rules,
                        reported_violations,
                        checked_at,
                    },
                ) => {
                    exact(pcb_id)
                        && matches!(
                            state.as_str(),
                            "notChecked" | "checking" | "passed" | "failed" | "incomplete"
                        )
                        && *reported_violations <= 9_007_199_254_740_991
                        && *failed_rules <= 9_007_199_254_740_991
                        && checked_at.is_none_or(|v| v <= 9_007_199_254_740_991)
                        && self.batch_id.is_some() == checked_at.is_some_and(|n| n > 0)
                }
                _ => false,
            }
            && self.rows.iter().all(|r| {
                text(&r.rule)
                    && text(&r.native_type)
                    && net(&r.net)
                    && (sch || r.net.is_none())
                    && r.objects.len() <= (if sch { 64 } else { 2 })
                    && (!r.objects_complete
                        || !r.objects.is_empty() && r.objects.iter().all(|o| o.verified))
                    && r.objects.iter().all(|o| {
                        exact(&o.id)
                            && text(&o.sheet)
                            && text(&o.object_type)
                            && net(&o.net)
                            && if sch {
                                o.object_type.is_none()
                                    && o.net.is_none()
                                    && (!o.verified || o.sheet.is_some())
                            } else {
                                o.sheet.is_none()
                                    && if o.verified {
                                        matches!(
                                            o.object_type.as_deref(),
                                            Some(
                                                "LINE"
                                                    | "ARC"
                                                    | "CARC"
                                                    | "VIA"
                                                    | "PAD"
                                                    | "POLY"
                                                    | "POUR"
                                                    | "COMPONENT"
                                                    | "STRING"
                                                    | "FILL"
                                                    | "REGION"
                                            )
                                        )
                                    } else {
                                        o.object_type.is_none() && o.net.is_none()
                                    }
                            }
                    })
            })
    }
    fn complete(&self) -> bool {
        match &self.native {
            Native::SchematicStrictDetailsGateDetails { gate_passed } => {
                *gate_passed == (self.detail_count == 0)
            }
            Native::PcbFreshDetailedReadback {
                state,
                failed_rules,
                reported_violations,
                checked_at,
            } => {
                checked_at.is_some_and(|t| t > 0)
                    && *failed_rules == 0
                    && *reported_violations == self.detail_count as u64
                    && matches!(
                        (state.as_str(), self.detail_count),
                        ("passed", 0) | ("failed", 1..)
                    )
            }
        }
    }
    fn summary(&self) -> Value {
        json!({"document":self.document,"project_id":self.project_id,"editor_version":self.editor_version,"mode":self.mode,
            "captured_at":self.captured_at,"source_revision":self.source_revision,"result_digest":self.result_digest,
            "batch_id":self.batch_id,"native":self.native,"native_scope":self.native_scope,"source_guard_scope":self.source_guard_scope,
            "detail_count":self.detail_count,"comparison_complete":self.complete()})
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Capture {
    /// Exact visible project name.
    project: String,
    project_id: String,
    /// Optional exact editor.windows selector.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Capture strict native schematic DRC under this exact active page. Supply exactly one document selector.
    page_id: Option<String>,
    /// Refresh native PCB DRC for this exact active PCB. This changes the editor's DRC cache.
    pcb_id: Option<String>,
    /// New absolute local .json destination in an existing directory.
    output: PathBuf,
}
impl Action for Capture {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        if !exact(&self.project)
            || !exact(&self.project_id)
            || self.page_id.is_some() == self.pcb_id.is_some()
            || self.page_id.iter().chain(&self.pcb_id).any(|s| !exact(s))
        {
            return Err(invalid(
                "Supply the exact project name, project ID, and exactly one active page_id or pcb_id.",
            ));
        }
        let out = outputs::check_file(&self.output, "json")?;
        let target = Target {
            project: self.project,
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id,
        };
        let (mut r, doc, native) = if let Some(id) = self.page_id {
            let r = super::drc::capture(target, &id).await?;
            let parent = r["page"]["schematic_id"]
                .as_str()
                .ok_or(INVALID_REPLY)?
                .to_owned();
            let gate = r["gate_passed"].as_bool().ok_or(INVALID_REPLY)?;
            let document = Document::Schematic {
                schematic_id: parent,
                page_id: id,
            };
            (
                r,
                document,
                Native::SchematicStrictDetailsGateDetails { gate_passed: gate },
            )
        } else {
            let id = self.pcb_id.ok_or(INVALID_REPLY)?;
            let r = crate::pcb::capture_drc(target, &id).await?;
            let obs = Native::PcbFreshDetailedReadback {
                state: r["state"].as_str().ok_or(INVALID_REPLY)?.to_owned(),
                failed_rules: r["failed_rules"].as_u64().ok_or(INVALID_REPLY)?,
                reported_violations: r["reported_violations"].as_u64().ok_or(INVALID_REPLY)?,
                checked_at: r["checked_at"].as_u64(),
            };
            (r, Document::Pcb { pcb_id: id }, obs)
        };
        if r["editor"]["project_id"] != self.project_id
            || !r["next_offset"].is_null()
            || r["offset"] != 0
        {
            return Err(INVALID_REPLY);
        }
        let rows = serde_json::from_value(r["items"].take()).map_err(|_| INVALID_REPLY)?;
        let field = |s: &Value| s.as_str().map(str::to_owned).ok_or(INVALID_REPLY);
        let (native_scope, source_guard_scope) = doc.scopes();
        let archive = Archive {
            format: FORMAT.into(),
            project_id: self.project_id,
            document: doc,
            native,
            native_scope: native_scope.into(),
            source_guard_scope: source_guard_scope.into(),
            editor_version: field(&r["editor"]["editor_version"])?,
            mode: field(&r["editor"]["mode"])?,
            captured_at: crate::edit::epoch()?,
            source_revision: field(&r["archive_source_revision"])?,
            result_digest: field(&r["archive_result_digest"])?,
            batch_id: r["batch_id"].as_str().map(str::to_owned),
            detail_count: r["total"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or(INVALID_REPLY)?,
            rows,
        };
        if !archive.valid() {
            return Err(INVALID_REPLY);
        }
        let bytes = serde_json::to_vec(&archive).map_err(|_| INVALID_REPLY)?;
        if bytes.len() > MAX_BYTES {
            return Err(BAD);
        }
        let sha = outputs::publish(&out, &bytes)?;
        Ok(
            json!({"editor":r["editor"],"output":self.output,"sha256":sha,"bytes":bytes.len(),"archive":archive.summary(),
            "format":FORMAT,"file_verified":true,"design_saved":false,"design_modified":false}),
        )
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct FileRef {
    /// Absolute existing local JSON produced by review.drc_capture.
    path: PathBuf,
    /// SHA-256 from that capture's verified output receipt.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    sha256: String,
}
impl FileRef {
    fn read(&self) -> Result<Archive, Problem> {
        if !digest(&self.sha256)
            || !self
                .path
                .extension()
                .is_some_and(|e| e.eq_ignore_ascii_case("json"))
        {
            return Err(BAD);
        }
        let path = outputs::local::checked_leaf(Path::new(&self.path)).map_err(|_| BAD)?;
        let len = path.symlink_metadata().map_err(|_| BAD)?.len();
        if len == 0 || len > MAX_BYTES as u64 || !outputs::local::regular_file(&path, len) {
            return Err(BAD);
        }
        let file = fs::File::open(&path).map_err(|_| BAD)?;
        if !file.metadata().is_ok_and(|m| m.is_file() && m.len() == len) {
            return Err(BAD);
        }
        let mut bytes = Vec::with_capacity(len as usize);
        file.take(len + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| BAD)?;
        if bytes.len() as u64 != len || !outputs::local::regular_file(&path, len) {
            return Err(BAD);
        }
        if outputs::sha256(&bytes) != self.sha256 {
            return Err(HASH);
        }
        // Typed structs reject repeated and unknown fields without accumulating
        // an unrelated untyped JSON tree from an arbitrary selected file.
        let a: Archive = serde_json::from_slice(&bytes).map_err(|_| BAD)?;
        if !a.valid() {
            return Err(BAD);
        }
        Ok(a)
    }
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Status {
    Observed,
    Appeared,
    Persisted,
    Disappeared,
    Unknown,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Compare {
    current: FileRef,
    previous: Option<FileRef>,
    /// Exact native rule name.
    rule: Option<String>,
    /// Exact native object selector. Unverified object references remain unknown.
    object_id: Option<String>,
    /// Exact explicit net in the projected detail or identified board-source primitive.
    net: Option<String>,
    status: Option<Status>,
    /// Prior snapshot_id. Required beyond offset zero.
    expected_snapshot: Option<String>,
    #[serde(flatten)]
    page: Paging,
}
impl Action for Compare {
    async fn run(self) -> Outcome {
        self.page.check()?;
        if !text(&self.rule)
            || !text(&self.object_id)
            || !net(&self.net)
            || self
                .expected_snapshot
                .as_deref()
                .is_some_and(|s| !digest(s))
            || self.page.offset != 0 && self.expected_snapshot.is_none()
        {
            return Err(invalid(
                "Use exact filters and the previous snapshot_id for continuation.",
            ));
        }
        let current = self.current.read()?;
        let previous = self.previous.as_ref().map(FileRef::read).transpose()?;
        if previous.as_ref().is_some_and(|p| {
            p.project_id != current.project_id
                || p.document != current.document
                || p.editor_version != current.editor_version
                || p.mode != current.mode
        }) {
            return Err(Problem {
                code: "drc_archive_scope_mismatch",
                message: "Compare archives from the same project ID, active document, schematic parent (if applicable), editor version, mode and DRC method.",
            });
        }
        let before = self.previous.as_ref().map(|f| &f.sha256);
        let signature = outputs::sha256(
            json!([
                FORMAT,
                &self.current.sha256,
                before,
                &self.rule,
                &self.object_id,
                &self.net,
                &self.status
            ])
            .to_string()
            .as_bytes(),
        );
        if self
            .expected_snapshot
            .as_deref()
            .is_some_and(|s| s != signature)
        {
            return Err(Problem {
                code: "drc_archive_snapshot_changed",
                message: "The selected archives or filters changed. Start again at offset zero.",
            });
        }
        let mut r = difference::report(&current, previous.as_ref(), &self);
        r["current"] = current.summary();
        r["previous"] = json!(previous.as_ref().map(Archive::summary));
        r["current_sha256"] = json!(self.current.sha256);
        r["previous_sha256"] = json!(before);
        r["snapshot_id"] = json!(signature);
        r["change_scope"] = json!({"unit":"native_detail_with_exact_rule_and_object_set","design_saved":false,"design_modified":false,
            "fix_verified":false,"native_check_rerun":false,"file_digest_verified":true});
        Ok(r)
    }
}
