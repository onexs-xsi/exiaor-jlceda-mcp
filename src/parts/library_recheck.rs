//! Inspect a recorded project-library creation without advancing it.
mod evidence;
#[cfg(test)]
mod tests;

use super::{Action, INVALID_REPLY, Outcome, Problem, Target, editor, library};
use crate::{
    edit::document_revision,
    outputs::sha256,
    state::{Status, parse_plan},
};
use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};

const SCRIPT: &str = concat!(
    include_str!("../editor/desktop.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/parts_fields.js"),
    "\n",
    include_str!("../editor/library_create_scope.js"),
    "\n",
    include_str!("../editor/library_create_read.js"),
    "\n",
    include_str!("../editor/library_create_source.js"),
    "\n",
    include_str!("../editor/library_link_read.js"),
    "\n",
    include_str!("../editor/library_recheck.js")
);

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Exact name of the original project in its user-opened desktop window.
    project: String,
    /// Exact original project UUID.
    project_id: String,
    /// Optional selector. The operation record always binds the original window.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// The original schematic page must already be active. Revision changes are reported.
    page_id: String,
    /// Local parts.create_apply or parts.link_apply plan ID with a recorded intent. No replay, recovery or placement authorization.
    plan_id: String,
}

const RECORD: Problem = Problem {
    code: "creation_record_unavailable",
    message: "Use a registered project device creation or link plan from this project, original page and window. No other operation or contradictory record can be inspected here.",
};
const CHANGED: Problem = Problem {
    code: "creation_observation_changed",
    message: "The local operation, selected library evidence or active page changed during observation. Recheck the original operation without replaying it.",
};
const KINDS: [&str; 3] = ["symbol", "footprint", "device"];

fn digest(v: &Value) -> String {
    sha256(v.to_string().as_bytes())
}
fn hash(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    })
}

impl Inspect {
    async fn status(&self) -> Outcome {
        parse_plan(&self.plan_id)?;
        let status: Status =
            serde_json::from_value(json!({"plan_id":self.plan_id})).map_err(|_| RECORD)?;
        status.run().await
    }

    // Keep paths, editor identities other than the selected window, complete
    // records and source backups out of the request sent to the project worker.
    fn input(&self, status: &Value) -> Outcome {
        let i = &status["intent"];
        let r = &status["result"];
        let linked = i["operation"] == "link_project_device";
        if !library::text(&self.project, 256)
            || !library::text(&self.page_id, 128)
            || !library::text(&self.project_id, 128)
            || status["plan_id"] != self.plan_id
            || !(linked || i["operation"] == "create_project_device")
            || i["save"] != false
            || i["library_id"] != "project"
            || i["project_id"] != self.project_id
            || i["page_id"] != self.page_id
            || self
                .window_id
                .as_ref()
                .is_some_and(|w| i["window_id"] != *w)
            || !["name_sha256", "revision", "window_id", "inventory_sha256"]
                .iter()
                .all(|k| hash(&i[*k]))
            || !i["terminal_count"]
                .as_u64()
                .is_some_and(|n| (1..=128).contains(&n))
            || if linked {
                !hash(&i["assets_sha256"]) || !hash(&i["mapping_sha256"])
            } else {
                !hash(&i["layout_sha256"]) || !hash(&i["definition_sha256"])
            }
        {
            return Err(RECORD);
        }
        if r.is_null() {
            if status["state"] != "pending_or_unknown" {
                return Err(RECORD);
            }
        } else {
            if r["plan_id"] != self.plan_id
                || r["state"] != status["state"]
                || [
                    "operation",
                    "project_id",
                    "page_id",
                    "window_id",
                    "library_id",
                ]
                .iter()
                .any(|k| r[*k] != i[*k])
                || r["before_revision"] != i["revision"]
                || r["saved"] != false
            {
                return Err(RECORD);
            }
            match status["state"].as_str() {
                Some("verified")
                    if super::library_create::consistent(i, r)
                        || super::library_link::consistent(i, r) => {}
                Some("unknown" | "rejected") if r["verified"] == false => {}
                _ => return Err(RECORD),
            }
        }
        let mut seen = std::collections::BTreeSet::new();
        let mut expected = json!({});
        for kind in KINDS {
            let field = format!("{kind}_id");
            let baseline = if linked && kind == "device" {
                None
            } else if linked {
                i.get(&field)
            } else {
                i.get(format!("continued_{field}"))
            };
            let reported = r.get(&field);
            if baseline.is_some() && !r.is_null() && reported != baseline
                || linked && kind != "device" && baseline.is_none()
            {
                return Err(RECORD);
            }
            let id = reported.or(baseline);
            if let Some(id) = id {
                let value = id
                    .as_str()
                    .filter(|s| library::identifier(s))
                    .ok_or(RECORD)?;
                if !seen.insert(value) {
                    return Err(RECORD);
                }
            } else if kind != "device"
                && ["footprint_id", "device_id"]
                    .iter()
                    .any(|k| r.get(*k).is_some())
            {
                return Err(RECORD);
            }
            let name_hash = if linked && kind != "device" {
                &i[format!("{kind}_name_sha256")]
            } else {
                &i["name_sha256"]
            };
            if !name_hash.is_null() && !hash(name_hash) {
                return Err(RECORD);
            }
            expected[kind] = json!({"id":id,"name_sha256":name_hash});
        }
        Ok(
            json!({"library_id":"project","page_id":self.page_id,"linked":linked,"expected":expected}),
        )
    }
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        let status = self.status().await?;
        let input = self.input(&status)?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: Some(
                status["intent"]["window_id"]
                    .as_str()
                    .ok_or(RECORD)?
                    .to_owned(),
            ),
        };
        let (info, mut data) = editor::query(&target, SCRIPT, input.clone()).await?;
        match data["issue"].as_str() {
            Some("observation_changed") => return Err(CHANGED),
            Some("library_anchor") => return Err(editor::CHANGED),
            Some(_) => return Err(INVALID_REPLY),
            None => {}
        }
        if status["intent"]["window_id"] != info.window_id() || self.status().await? != status {
            return Err(CHANGED);
        }
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.page_id, "SCH_PAGE")?;
        let mut report = evidence::report(&status, &input, &data)?;
        report["editor"] = json!(info);
        report["page_revision_matches"] = json!(status["intent"]["revision"] == revision);
        report["revision"] = json!(revision);
        Ok(report)
    }
}
