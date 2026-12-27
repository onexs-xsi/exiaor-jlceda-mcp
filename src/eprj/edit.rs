//! Preview one exact string substitution and append its revision to a verified project copy.
mod attribute;
mod output;
#[cfg(test)]
mod tests;
pub(super) use output::{UNVERIFIED, destination, publish, valid_relative, validate};

use super::{
    Action, Outcome, Problem, Project,
    log::{Log, Record, Status},
    source::{Snapshot, check_target},
};
use crate::{catalog::Access, outputs::sha256};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Use exact nonblank IDs, an attribute_key only for ATTR, and distinct old and new string values without NUL.",
};
const UNSUPPORTED: Problem = Problem {
    code: "unsupported_file_edit",
    message: "The source contains unrecognized files, conflicts, multiple sheet locations or an unsupported record. Nothing was written.",
};
const MISMATCH: Problem = Problem {
    code: "file_target_mismatch",
    message: "No unique live unlocked record matches the requested page, ID, attribute and original value.",
};
pub(super) const STALE: Problem = Problem {
    code: "stale_plan",
    message: "The request, paths, project fingerprint or preview time changed. Preview again.",
};
pub(super) const VALIDITY: u64 = 600;

#[derive(Clone, Copy, Serialize, Deserialize, schemars::JsonSchema, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Kind {
    Text,
    Attr,
}

#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Absolute local .eprj3 entry or project directory.
    pub(super) path: PathBuf,
    /// New absolute directory outside the source. Its parent must already exist.
    pub(super) output_dir: PathBuf,
    /// Exact live SCH_PAGE UUID.
    pub(super) document_id: String,
    /// Existing TEXT or ATTR. Only its string value is changed.
    pub(super) record_type: Kind,
    /// Exact outer log ID of the TEXT or ATTR, not its parent.
    pub(super) record_id: String,
    /// Exact ATTR key. Required only for ATTR.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) attribute_key: Option<String>,
    /// Exact existing string in data.value.
    pub(super) old_value: String,
    /// Replacement data.value. NET and Designator need 1 to 512 UTF-8 bytes without
    /// outer whitespace or controls. Use a distinct placement designator on this page.
    /// NET requires one unambiguous wire group. For pin impact use file.wiring_preview.
    pub(super) new_value: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Unmodified request returned by file.preview.
    request: Request,
    /// Matching plan_id, valid for ten minutes while the source and destination are unchanged.
    plan_id: String,
}

struct Plan {
    source: PathBuf,
    output: PathBuf,
    fingerprint: String,
    files: BTreeMap<String, String>,
    change: Value,
    data: Value,
}

pub(super) fn epoch() -> Result<u64, Problem> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| STALE)
}

pub(super) fn take_json(raw: &str) -> Result<(Value, &str), Problem> {
    let mut stream = serde_json::Deserializer::from_str(raw).into_iter::<Value>();
    let value = stream.next().and_then(Result::ok).ok_or(UNSUPPORTED)?;
    Ok((value, &raw[stream.byte_offset()..]))
}

// Locate an exact JSON token while preserving unknown fields and number spellings.
pub(super) fn member_range(raw: &str, key: &str) -> Result<std::ops::Range<usize>, Problem> {
    let mut rest = raw.trim_start().strip_prefix('{').ok_or(UNSUPPORTED)?;
    let mut fields = BTreeSet::new();
    let mut range = None;
    loop {
        let (name, tail) = take_json(rest)?;
        let token = tail
            .trim_start()
            .strip_prefix(':')
            .ok_or(UNSUPPORTED)?
            .trim_start();
        let (_, tail) = take_json(token)?;
        if name == key {
            range = Some(raw.len() - token.len()..raw.len() - tail.len());
        }
        if !fields.insert(name.as_str().ok_or(UNSUPPORTED)?.to_owned()) {
            return Err(UNSUPPORTED);
        }
        if tail.trim() == "}" {
            break;
        }
        rest = tail.trim_start().strip_prefix(',').ok_or(UNSUPPORTED)?;
    }
    range.ok_or(UNSUPPORTED)
}

pub(super) fn replace_member(raw: &str, key: &str, value: &Value) -> Result<String, Problem> {
    let mut result = raw.to_owned();
    result.replace_range(member_range(raw, key)?, &value.to_string());
    Ok(result)
}

pub(super) fn append(
    raw: &mut String,
    head: &Record,
    row: &Record,
    ticket: u64,
    key: &str,
    value: &Value,
) -> Result<(), Problem> {
    let line = |n: usize| {
        raw.lines()
            .nth(n - 1)
            .map(|s| s.trim_start_matches('\u{feff}').trim())
            .ok_or(UNSUPPORTED)
    };
    let doc = line(head.line)?;
    let original = line(row.line)?;
    let (_, rest) = take_json(original)?;
    let outer = &original[..original.len() - rest.len()];
    let inner = rest
        .trim_start()
        .strip_prefix("||")
        .ok_or(UNSUPPORTED)?
        .trim();
    let inner = inner.strip_suffix('|').unwrap_or(inner);
    let outer = replace_member(outer, "ticket", &json!(ticket))?;
    let inner = replace_member(inner, key, value)?;
    let newline = if raw.contains("\r\n") { "\r\n" } else { "\n" };
    let revision = format!("{doc}{newline}{outer}||{inner}|{newline}");
    let last = raw.trim_end();
    // Only the final physical record may omit its trailing pipe, including an empty tombstone.
    if !last.ends_with('|') || (last.ends_with("||") && !last.ends_with("|||")) {
        raw.insert(last.len(), '|');
    }
    if !raw.ends_with('\n') {
        raw.push_str(newline);
    }
    raw.push_str(&revision);
    Ok(())
}

impl Request {
    fn target(&self, log: &Log) -> Result<usize, Problem> {
        let kind = json!(self.record_type);
        log.records
            .iter()
            .position(|r| {
                r.status == Status::Effective
                    && r.document_id == self.document_id
                    && r.doc_type == "SCH_PAGE"
                    && r.header["type"] == kind
                    && r.header["id"] == self.record_id
            })
            .ok_or(MISMATCH)
    }

    fn validate(&self) -> Result<(), Problem> {
        if self.document_id.trim().is_empty()
            || self.record_id.trim().is_empty()
            || (self.record_type == Kind::Attr) != self.attribute_key.is_some()
            || self
                .attribute_key
                .as_ref()
                .is_some_and(|k| k.trim().is_empty())
            || self.old_value == self.new_value
            || self.old_value.contains('\0')
            || self.new_value.contains('\0')
        {
            return Err(INVALID);
        }
        Ok(())
    }

    fn prepare(&self) -> Result<Plan, Problem> {
        self.validate()?;
        let source = if check_target(&self.path)?.is_dir() {
            &self.path
        } else {
            self.path.parent().ok_or(INVALID)?
        };
        let output = destination(&self.output_dir, Some(source))?;
        let source = source.canonicalize().map_err(|_| UNSUPPORTED)?;
        let mut project = Project::read(&self.path)?;
        if project.log.records.len() + 2 > 250_000 {
            return Err(super::source::LIMIT);
        }
        if project.source.ignored != 0 || project.log.docs.values().any(|d| d.conflicts > 0) {
            return Err(UNSUPPORTED);
        }
        let ticket = project
            .log
            .records
            .iter()
            .filter_map(|r| r.header["ticket"].as_u64())
            .max()
            .filter(|n| *n < 9_007_199_254_740_991)
            .ok_or(UNSUPPORTED)?
            + 1;
        let (change, data) = self.stage(&mut project, ticket)?;
        let files = project
            .source
            .files
            .into_iter()
            .map(|f| (f.file, f.raw))
            .collect();
        output::validate(&files)?;
        Ok(Plan {
            source,
            output,
            fingerprint: project.source.sha256,
            files,
            change,
            data,
        })
    }

    // Append to the in-memory source but leave the original effective log unchanged.
    // Batch steps must all match the same pre-edit records.
    pub(super) fn stage(
        &self,
        project: &mut Project,
        ticket: u64,
    ) -> Result<(Value, Value), Problem> {
        self.validate()?;
        let index = self.target(&project.log)?;
        let row = &project.log.records[index];
        if project.log.docs[&self.document_id].files.len() != 1
            || !row.file.to_ascii_lowercase().ends_with(".esch2")
        {
            return Err(UNSUPPORTED);
        }
        if row.data["value"] != self.old_value
            || !matches!(&row.data["locked"], Value::Null | Value::Bool(false))
                && row.data["locked"] != 0
        {
            return Err(MISMATCH);
        }
        if let Some(key) = &self.attribute_key
            && (row.data["key"] != *key
                || project.log.effective().any(|other| {
                    other.document_id == self.document_id
                        && other.header["type"] == "ATTR"
                        && other.header["id"] != self.record_id
                        && other.data["parentId"] == row.data["parentId"]
                        && other.data["key"] == *key
                }))
        {
            return Err(MISMATCH);
        }
        // Only the selected object's string value changes. Evaluate that proposed
        // state in memory before appending a revision to the untouched source bytes.
        project.log.records[index].data["value"] = json!(self.new_value);
        let row = &project.log.records[index];
        attribute::check(project, row)?;
        let head = project
            .log
            .records
            .iter()
            .rev()
            .find(|r| r.file == row.file && r.line < row.line && r.status == Status::Header)
            .ok_or(UNSUPPORTED)?;
        let data = row.data.clone();
        let change = json!({"file":row.file,"line":row.line,"old_ticket":row.header["ticket"],"new_ticket":ticket,
            "before":self.old_value,"after":self.new_value,"parent_id":row.data["parentId"]});
        let file = project
            .source
            .files
            .iter_mut()
            .find(|f| f.file == row.file)
            .ok_or(UNSUPPORTED)?;
        append(&mut file.raw, head, row, ticket, "value", &data["value"])?;
        project.log.records[index].data["value"] = json!(self.old_value);
        Ok((change, data))
    }

    pub(super) fn verify(
        &self,
        output: &Project,
        change: &Value,
        data: &Value,
    ) -> Result<(), Problem> {
        let index = self.target(&output.log)?;
        let row = &output.log.records[index];
        if row.data != *data
            || row.header["ticket"] != change["new_ticket"]
            || row.file != change["file"]
        {
            return Err(MISMATCH);
        }
        attribute::check(output, row)
    }

    fn plan_id(&self, plan: &Plan, expires: u64) -> String {
        let binding = json!([
            "file.preview",
            crate::VERSION,
            self,
            plan.source,
            plan.output,
            plan.fingerprint,
            plan.change,
            expires
        ]);
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
    }

    fn preview(self) -> Outcome {
        let plan = self.prepare()?;
        let expires = epoch()? + VALIDITY;
        Ok(
            json!({"plan_id":self.plan_id(&plan,expires),"request":self,"expires_unix":expires,
            "source_sha256":plan.fingerprint,"change":plan.change,"applied":false}),
        )
    }
}

impl Apply {
    fn apply(self) -> Outcome {
        let expires = crate::state::parse_plan(&self.plan_id)?;
        let now = epoch()?;
        if expires <= now || expires > now + VALIDITY {
            return Err(STALE);
        }
        let request = &self.request;
        let plan = request.prepare()?;
        if request.plan_id(&plan, expires) != self.plan_id {
            return Err(STALE);
        }
        let check = Snapshot::read(&request.path)?;
        if check.sha256 != plan.fingerprint
            || check.ignored != 0
            || destination(&request.output_dir, Some(&plan.source))? != plan.output
            || epoch()? >= expires
        {
            return Err(STALE);
        }
        drop(check);
        let output = publish(&plan.output, &plan.files)?;
        request
            .verify(&output, &plan.change, &plan.data)
            .map_err(|_| UNVERIFIED)?;
        let source = Snapshot::read(&request.path).map_err(|_| UNVERIFIED)?;
        if source.sha256 != plan.fingerprint || source.ignored != 0 {
            return Err(UNVERIFIED);
        }
        Ok(
            json!({"plan_id":self.plan_id,"change":plan.change,"source_sha256":plan.fingerprint,
            "output_dir":request.output_dir,"entry":output.source.files[0].file,"output_sha256":output.source.sha256,
            "applied":true,"verified":true}),
        )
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
            .map_err(|_| UNVERIFIED)?
    }
}
