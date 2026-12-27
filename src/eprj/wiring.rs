//! Append one named wire edit to a new folder project. Never open an editor or mutate the input.
pub(super) mod impact;
mod patch;
pub(super) use patch::Patch;
#[cfg(test)]
mod tests;

use super::{
    Action, Outcome, Problem, Project, connections, edit,
    log::Log,
    source::{Snapshot, check_target},
};
use crate::{catalog::Access, outputs::sha256};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Supply an exact page and wire ID where required, distinct endpoints, and nonblank net names up to 512 UTF-8 bytes without outer whitespace or control characters.",
};
const UNSUPPORTED: Problem = Problem {
    code: "unsupported_wiring",
    message: "The project needs recognized files without conflicts and one live SCH_PAGE at the end of a single .esch2 source. Use an unlocked single-segment wire with one direct NET attribute.",
};
const TARGET: Problem = Problem {
    code: "wire_target_mismatch",
    message: "The exact wire, line, or NET attribute could not be matched to the requested page and original name.",
};
const STALE_SOURCE: Problem = Problem {
    code: "stale_source",
    message: "The file project does not match the expected snapshot. Read file.connections again before previewing.",
};
const GEOMETRY: Problem = Problem {
    code: "uncertain_wiring",
    message: "The selected page has unresolved connection issues or this wire encounters coincident pins, interior contacts, overlaps, crossings or conflicting names. Inspect file.connections issues, contacts and pins on this page.",
};

#[derive(Clone, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Change {
    /// Add a single straight WIRE and LINE with a visible NET attribute at the first endpoint.
    #[serde(rename = "add_wire")]
    Add {
        /// [x,y] in 10 mil on the selected sheet. Positive Y points up.
        start: [i32; 2],
        /// [x,y] in 10 mil, different from start.
        end: [i32; 2],
        /// Nonblank explicit network name, at most 512 UTF-8 bytes.
        net: String,
    },
    /// Rename one existing direct NET attribute. No project-wide rename or wire rerouting.
    #[serde(rename = "rename_wire")]
    Rename {
        /// Exact wire_id from file.connections segments.
        wire_id: String,
        /// Exact current NET attribute value.
        old_net: String,
        /// Distinct nonblank name, at most 512 UTF-8 bytes.
        new_net: String,
    },
    /// Tombstone one WIRE, its only LINE and its sole NET attribute. Other dependents block removal.
    #[serde(rename = "remove_wire")]
    Remove {
        /// Exact wire_id from file.connections segments.
        wire_id: String,
        /// Exact current NET attribute value.
        old_net: String,
    },
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Existing absolute local .eprj3 index or its project directory.
    pub(super) path: PathBuf,
    /// New absolute directory outside the source, with an existing unlinked parent.
    pub(super) output_dir: PathBuf,
    /// Exact live schematic page UUID. Only the selected page's geometry is analyzed.
    pub(super) document_id: String,
    /// One named, single-segment wire operation. See connections for supported geometry.
    pub(super) change: Change,
    /// Optional project.sha256 from file.connections. Preview and write require this exact project snapshot.
    #[serde(
        default,
        deserialize_with = "expected_source",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String", extend("pattern" = "^[0-9a-f]{64}$"))]
    pub(super) expected_source_sha256: Option<String>,
}

// Only omission opts out. An explicit null must not silently drop the source check.
pub(super) fn expected_source<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<Option<String>, D::Error> {
    let hash = String::deserialize(value)?;
    if hash.len() != 64 || !hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(serde::de::Error::custom(
            "expected 64 lowercase hexadecimal digits",
        ));
    }
    Ok(Some(hash))
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Unmodified request returned by file.wiring_preview.
    request: Request,
    /// Plan ID from that preview. Expires after ten minutes.
    plan_id: String,
}

struct Plan {
    source: PathBuf,
    output: PathBuf,
    fingerprint: String,
    files: BTreeMap<String, String>,
    patch: patch::Patch,
    impact: Value,
    evidence: Value,
}

impl Plan {
    fn result(&self, request: &Request) -> Value {
        // The write receipt must identify the sheet even without the preview request.
        let mut change = json!(self.patch);
        change["document_id"] = json!(request.document_id);
        change["kind"] = json!(request.change)["kind"].clone();
        json!({"source_sha256":self.fingerprint,"change":change,"connections":self.impact,
            "units":"10 mil","scope":"One sheet, exact endpoints only. Pin changes include net, endpoint contact or group wire membership changes. Identify pins by document_id, component_id and pin_id together. No global name propagation, native netlist, DRC or electrical verification."})
    }
}

impl Request {
    pub(super) fn validate(&self) -> Result<(), Problem> {
        let valid = |s: &str| {
            !s.is_empty() && s.len() <= 512 && s.trim() == s && !s.chars().any(char::is_control)
        };
        let ok = match &self.change {
            Change::Add { start, end, net } => start != end && valid(net),
            Change::Rename {
                wire_id,
                old_net,
                new_net,
            } => valid(wire_id) && valid(old_net) && valid(new_net) && old_net != new_net,
            Change::Remove { wire_id, old_net } => valid(wire_id) && valid(old_net),
        };
        if !valid(&self.document_id) || !ok {
            return Err(INVALID);
        }
        Ok(())
    }

    fn prepare(&self) -> Result<Plan, Problem> {
        self.validate()?;
        let root = if check_target(&self.path)?.is_dir() {
            &self.path
        } else {
            self.path.parent().ok_or(INVALID)?
        };
        let output = edit::destination(&self.output_dir, Some(root))?;
        let source = root.canonicalize().map_err(|_| UNSUPPORTED)?;
        let mut project = Project::read(&self.path)?;
        if let Some(expected) = &self.expected_source_sha256
            && expected != &project.source.sha256
        {
            return Err(STALE_SOURCE);
        }
        if project.source.ignored != 0 || project.log.docs.values().any(|d| d.conflicts != 0) {
            return Err(UNSUPPORTED);
        }
        let patch = patch::Patch::build(self, &project)?;
        let before = impact::analyze(&project, &self.document_id, &patch.wire_id)?;
        patch.check(&project, &self.document_id, &before, false)?;
        let file = project
            .source
            .files
            .iter_mut()
            .find(|f| f.file == patch.file)
            .ok_or(UNSUPPORTED)?;
        patch.append(&mut file.raw);
        project.log = Log::read(&project.source.files[1..])?;
        let after = impact::analyze(&project, &self.document_id, &patch.wire_id)?;
        patch.check(&project, &self.document_id, &after, true)?;
        let impact = impact::difference(&before, &after, &patch.wire_id)?;
        let evidence = impact::evidence(&after, &patch.wire_id);
        let files = project
            .source
            .files
            .into_iter()
            .map(|s| (s.file, s.raw))
            .collect();
        edit::validate(&files)?;
        Ok(Plan {
            source,
            output,
            fingerprint: project.source.sha256,
            files,
            patch,
            impact,
            evidence,
        })
    }

    fn plan_id(&self, plan: &Plan, expires: u64) -> String {
        let changed_sha = sha256(plan.files[&plan.patch.file].as_bytes());
        let binding = json!([
            "file.wiring_preview",
            crate::VERSION,
            self,
            plan.source,
            plan.output,
            plan.fingerprint,
            changed_sha,
            plan.evidence,
            expires
        ]);
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
    }

    fn preview(self) -> Outcome {
        let plan = self.prepare()?;
        let expires = edit::epoch()? + edit::VALIDITY;
        let mut result = plan.result(&self);
        result["plan_id"] = json!(self.plan_id(&plan, expires));
        result["request"] = json!(self);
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
        let plan = request.prepare()?;
        if request.plan_id(&plan, expires) != self.plan_id {
            return Err(edit::STALE);
        }
        let unchanged = || {
            Snapshot::read(&request.path)
                .is_ok_and(|s| s.sha256 == plan.fingerprint && s.ignored == 0)
        };
        if !unchanged()
            || edit::destination(&request.output_dir, Some(&plan.source))? != plan.output
            || edit::epoch()? >= expires
        {
            return Err(edit::STALE);
        }
        let project = edit::publish(&plan.output, &plan.files)?;
        let report = impact::analyze(&project, &request.document_id, &plan.patch.wire_id)
            .map_err(|_| edit::UNVERIFIED)?;
        if plan
            .patch
            .check(&project, &request.document_id, &report, true)
            .is_err()
            || impact::evidence(&report, &plan.patch.wire_id) != plan.evidence
            || !unchanged()
        {
            return Err(edit::UNVERIFIED);
        }
        let mut result = plan.result(request);
        result["plan_id"] = json!(self.plan_id);
        result["output_dir"] = json!(request.output_dir);
        result["entry"] = json!(project.source.files[0].file);
        result["output_sha256"] = json!(project.source.sha256);
        result["applied"] = json!(true);
        result["verified"] = json!(true);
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
