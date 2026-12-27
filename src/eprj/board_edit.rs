//! Resolve board revisions against one source log and publish only a fully reread copy.
pub mod batch;
mod target;
#[cfg(test)]
mod tests;

use super::{
    Action, Outcome, Problem, Project, WORKER, board, edit,
    log::{Log, Record, Status},
    source::{LIMIT, Snapshot, check_target},
};
use crate::{catalog::Access, outputs::sha256};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Use exact nonblank IDs and distinct values. Sizes are positive mil with diameter greater than hole. Net and text must be single-line strings of 1 to 512 UTF-8 bytes.",
};
const SCOPE: Problem = Problem {
    code: "unsupported_board_scope",
    message: "Require a conflict-free folder with no ignored files. Each target PCB must be live and contained in one .epcb2 source. Only standalone, ungrouped, explicitly unlocked primitives with supported fields can be revised.",
};
const STALE_SOURCE: Problem = Problem {
    code: "stale_source",
    message: "工程与指定的来源指纹不同。请重新读取 file.board 并核对原始值。",
};
const MISMATCH: Problem = Problem {
    code: "board_target_mismatch",
    message: "The requested board, primitive ID, type, original value, net or layer does not match one effective PCB record.",
};
const LAYER: Problem = Problem {
    code: "unsupported_board_layer",
    message: "Require unique enabled, unlocked LAYER declarations with matching numeric codes and layer types. A normal via requires both outer copper layers and all active inner copper layers unlocked.",
};

#[derive(Clone, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    /// Only the width of a named, straight PCB LINE on TOP (1), BOTTOM (2) or an inner SIGNAL layer (15 to 46).
    LineWidth {
        /// Exact layer code from file.board tracks.
        layer_id: i64,
        /// Exact nonblank netName, at most 512 UTF-8 bytes.
        net: String,
        /// Existing positive width in mil.
        old_width_mil: f64,
        /// Different positive width in mil.
        new_width_mil: f64,
    },
    /// Diameters of one standalone NORMAL via without a rule binding or hidden layers. Both sizes in mil.
    ViaSize {
        /// Exact nonblank netName, at most 512 UTF-8 bytes.
        net: String,
        /// Existing via diameter.
        old_diameter_mil: f64,
        /// Existing hole diameter.
        old_hole_mil: f64,
        /// New via diameter, greater than the new hole.
        new_diameter_mil: f64,
        /// New positive hole diameter.
        new_hole_mil: f64,
    },
    /// Plain, single-line STRING text on top or bottom silkscreen with a built-in font. No component attributes.
    SilkText {
        /// 3 for TOP_SILK or 4 for BOT_SILK.
        layer_id: i64,
        /// Exact text from file.records. Up to 512 UTF-8 bytes.
        old_text: String,
        /// Nonblank replacement. Up to 512 UTF-8 bytes.
        new_text: String,
    },
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Absolute local .eprj3 entry or its directory.
    path: PathBuf,
    /// New absolute directory outside the input with an existing unlinked parent.
    output_dir: PathBuf,
    /// Exact PCB document UUID from file.board, not a project board or footprint ID.
    document_id: String,
    /// Exact standalone board LINE, VIA or STRING ID. Supports 1 to 16 lowercase ASCII letters or digits.
    record_id: String,
    /// One supported change. Dimensions are in mil regardless of the canvas display unit.
    change: Change,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request returned by file.board_preview.
    request: Request,
    /// Matching ten-minute preview token.
    plan_id: String,
}

struct Plan {
    source: PathBuf,
    output: PathBuf,
    fingerprint: String,
    expected: String,
    files: BTreeMap<String, String>,
    revisions: Vec<Revision>,
}

struct Revision {
    details: Value,
    data: Value,
    header: Value,
}

// The shared log decoder already enforces unique keys on headers and data.
// The board editor additionally requires explicit layer types in this document.
fn check_context(log: &Log, row: &Record) -> Result<(), Problem> {
    if log.records.iter().any(|r| {
        r.file == row.file
            && r.document_id == row.document_id
            && r.status == Status::Effective
            && r.header["type"] == "LAYER"
            && r.data.get("layerType").is_none()
    }) {
        return Err(SCOPE);
    }
    Ok(())
}

fn append(
    raw: &mut String,
    head: &Record,
    row: &Record,
    ticket: u64,
    replacements: &Value,
) -> Result<(), Problem> {
    let line = |n: usize| {
        raw.lines()
            .nth(n - 1)
            .map(|s| s.trim_start_matches('\u{feff}').trim())
            .ok_or(SCOPE)
    };
    let block = line(head.line)?;
    let original = line(row.line)?;
    let (_, rest) = edit::take_json(original).map_err(|_| SCOPE)?;
    let outer = edit::replace_member(
        &original[..original.len() - rest.len()],
        "ticket",
        &json!(ticket),
    )
    .map_err(|_| SCOPE)?;
    let raw_data = rest.trim_start().strip_prefix("||").ok_or(SCOPE)?.trim();
    let mut data = raw_data.strip_suffix('|').unwrap_or(raw_data).to_owned();
    for (key, value) in replacements.as_object().ok_or(SCOPE)? {
        data = edit::replace_member(&data, key, value).map_err(|_| SCOPE)?;
    }
    let newline = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    // Repeat the original owning header. Later blocks may belong to embedded library documents.
    let revision = format!("{block}{newline}{outer}||{data}|{newline}");
    let last = raw.trim_end();
    if !last.ends_with('|') || last.ends_with("||") && !last.ends_with("|||") {
        raw.insert(last.len(), '|');
    }
    if !raw.ends_with('\n') {
        raw.push_str(newline);
    }
    raw.push_str(&revision);
    Ok(())
}

impl Revision {
    fn verified(&self, request: &Request, log: &Log) -> bool {
        request.target(log).is_ok_and(|r| {
            r.header == self.header
                && r.data == self.data
                && self.details["file"] == r.file
                && self.details["new_line"] == r.line
        })
    }
}

impl Plan {
    fn prepare(requests: &[Request], expected_source: Option<&str>) -> Result<Self, Problem> {
        let first = requests.first().ok_or(INVALID)?;
        for request in requests {
            request.validate()?;
        }
        let root = if check_target(&first.path)?.is_dir() {
            &first.path
        } else {
            first.path.parent().ok_or(SCOPE)?
        };
        let output = edit::destination(&first.output_dir, Some(root))?;
        let source = root.canonicalize().map_err(|_| SCOPE)?;
        let mut project = Project::read(&first.path)?;
        let fingerprint = project.source.sha256.clone();
        if expected_source.is_some_and(|s| s != fingerprint) {
            return Err(STALE_SOURCE);
        }
        if project.source.ignored != 0 || project.log.docs.values().any(|d| d.conflicts > 0) {
            return Err(SCOPE);
        }
        if project.log.records.len() + requests.len() * 2 > 250_000 {
            return Err(LIMIT);
        }
        let last_ticket = project
            .log
            .records
            .iter()
            .filter_map(|r| r.header["ticket"].as_u64())
            .max()
            .filter(|n| *n <= 9_007_199_254_740_991 - requests.len() as u64)
            .ok_or(SCOPE)?;
        // Only append to the raw files. Every target, owner and old value
        // continues to resolve against the original effective records.
        let mut revisions = Vec::with_capacity(requests.len());
        for (index, request) in requests.iter().enumerate() {
            revisions.push(request.stage(&mut project, last_ticket + index as u64 + 1)?);
            if project
                .source
                .files
                .iter()
                .map(|s| s.raw.len())
                .sum::<usize>()
                > 64 * 1024 * 1024
            {
                return Err(LIMIT);
            }
        }
        drop(project.log);
        project.source.refresh();
        let simulated = Log::read(&project.source.files[1..])?;
        let files = project
            .source
            .files
            .into_iter()
            .map(|s| (s.file, s.raw))
            .collect();
        edit::validate(&files)?;
        let plan = Self {
            source,
            output,
            fingerprint,
            expected: project.source.sha256,
            files,
            revisions,
        };
        if !plan.verified(requests, &simulated) {
            return Err(SCOPE);
        }
        Ok(plan)
    }

    fn verified(&self, requests: &[Request], log: &Log) -> bool {
        !log.docs.values().any(|d| d.conflicts != 0)
            && self.revisions.len() == requests.len()
            && self
                .revisions
                .iter()
                .zip(requests)
                .all(|(r, req)| r.verified(req, log))
    }

    fn publish(&self, requests: &[Request], expires: u64) -> Result<Project, Problem> {
        let request = requests.first().ok_or(INVALID)?;
        let unchanged = || {
            Snapshot::read(&request.path)
                .is_ok_and(|s| s.sha256 == self.fingerprint && s.ignored == 0)
        };
        if !unchanged()
            || edit::destination(&request.output_dir, Some(&self.source))? != self.output
            || edit::epoch()? >= expires
        {
            return Err(edit::STALE);
        }
        let project = edit::publish(&self.output, &self.files)?;
        if project.source.sha256 != self.expected
            || !self.verified(requests, &project.log)
            || !unchanged()
        {
            return Err(edit::UNVERIFIED);
        }
        Ok(project)
    }

    fn result(&self) -> Value {
        json!({"source_sha256":self.fingerprint,"change":self.revisions[0].details,"units":"mil",
            "scope":"One board-level record only. No rerouting, copper refill, text rendering, editor, electrical, clearance or manufacturing validation."})
    }
}

impl Request {
    fn stage(&self, project: &mut Project, ticket: u64) -> Result<Revision, Problem> {
        let row = self.target(&project.log)?;
        let head = project
            .log
            .records
            .iter()
            .rfind(|r| r.status == Status::Header && r.file == row.file && r.line < row.line)
            .ok_or(SCOPE)?;
        let (mut details, replacements) = self.replacements(row)?;
        let mut header = row.header.clone();
        header["ticket"] = json!(ticket);
        let mut data = row.data.clone();
        let mut before = json!({});
        for (key, value) in replacements.as_object().ok_or(SCOPE)? {
            before[key] = data[key].clone();
            data[key] = value.clone();
        }
        let file = project
            .source
            .files
            .iter_mut()
            .find(|s| s.file == row.file)
            .ok_or(SCOPE)?;
        check_context(&project.log, row)?;
        append(&mut file.raw, head, row, ticket, &replacements)?;
        details["before"] = before;
        details["after"] = replacements;
        details["old_ticket"] = row.header["ticket"].clone();
        details["new_ticket"] = json!(ticket);
        details["new_line"] = json!(file.raw.lines().count());
        Ok(Revision {
            details,
            data,
            header,
        })
    }
    fn plan_id(&self, plan: &Plan, expires: u64) -> String {
        let binding = json!([
            "file.board_preview",
            crate::VERSION,
            self,
            plan.source,
            plan.output,
            plan.fingerprint,
            plan.revisions[0].details,
            expires
        ]);
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
    }
    fn preview(self) -> Outcome {
        let plan = Plan::prepare(std::slice::from_ref(&self), None)?;
        let expires = edit::epoch()? + edit::VALIDITY;
        let mut result = plan.result();
        result["request"] = json!(self);
        result["plan_id"] = json!(self.plan_id(&plan, expires));
        result["expires_unix"] = json!(expires);
        result["applied"] = json!(false);
        Ok(result)
    }
}

impl Apply {
    fn apply(self) -> Outcome {
        let expires = crate::state::parse_plan(&self.plan_id)?;
        let now = edit::epoch()?;
        if expires <= now || expires > now + edit::VALIDITY {
            return Err(edit::STALE);
        }
        let request = &self.request;
        let requests = std::slice::from_ref(request);
        let plan = Plan::prepare(requests, None)?;
        if request.plan_id(&plan, expires) != self.plan_id {
            return Err(edit::STALE);
        }
        let project = plan.publish(requests, expires)?;
        let mut result = plan.result();
        result["applied"] = json!(true);
        result["verified"] = json!(true);
        result["plan_id"] = json!(self.plan_id);
        result["entry"] = json!(project.source.files[0].file);
        result["output_dir"] = json!(request.output_dir);
        result["output_sha256"] = json!(project.source.sha256);
        Ok(result)
    }
}
impl Action for Request {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.preview())
            .await
            .map_err(|_| WORKER)?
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
