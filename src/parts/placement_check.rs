//! Read-only evidence about the specific instance registered by parts.place_apply.
mod pins;
mod report;
#[cfg(test)]
mod tests;

use super::{Action, INVALID_REPLY, Outcome, Problem, Target, editor, library, library_place};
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
    include_str!("../editor/page.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/drawing.js"),
    "\n",
    include_str!("../editor/library_create_scope.js"),
    "\n",
    include_str!("../editor/library_create_read.js"),
    "\n",
    include_str!("../editor/library_link_read.js"),
    "\n",
    include_str!("../editor/library_place.js"),
    "\n",
    include_str!("../editor/placement_check.js")
);

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Exact original project name.
    project: String,
    /// Original project UUID.
    project_id: String,
    /// Original window. Omission still requires the window recorded by placement.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Original schematic page, already active.
    page_id: String,
    /// Registered parts.place_apply plan ID with a recorded primitive_id. No replay or save.
    plan_id: String,
}
const RECORD: Problem = Problem {
    code: "placement_record_unavailable",
    message: "Use the original parts.place_apply record with a reported primitive_id, its project, window and active schematic page. Check operation.status. Never identify a missing ID by position or retry placement.",
};
const CHANGED: Problem = Problem {
    code: "placement_observation_changed",
    message: "The operation, active page or instance evidence changed while reading. Inspect the original page without replaying placement.",
};

fn hash(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    })
}
fn digest(v: &Value) -> String {
    sha256(v.to_string().as_bytes())
}
fn grid(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| {
        let twice = n * 2.;
        twice.fract() == 0. && twice >= i32::MIN as f64 && twice <= i32::MAX as f64
    })
}
async fn local(id: &str) -> Outcome {
    parse_plan(id)?;
    let status: Status = serde_json::from_value(json!({"plan_id":id})).map_err(|_| RECORD)?;
    status.run().await
}

impl Inspect {
    fn placement<'a>(&self, status: &'a Value) -> Result<&'a str, Problem> {
        let i = &status["intent"];
        let r = &status["result"];
        let previous = i["creation_plan_id"].as_str().ok_or(RECORD)?;
        if !library::text(&self.project, 256)
            || !library::text(&self.project_id, 128)
            || !library::text(&self.page_id, 128)
            || status["plan_id"] != self.plan_id
            || r["plan_id"] != self.plan_id
            || previous == self.plan_id
            || parse_plan(previous).is_err()
            || i["operation"] != "place_project_device"
            || library_place::pin_order(i).is_err()
            || !library_place::same_previous(i, r)
            || i["save"] != false
            || i["library_id"] != "project"
            || i["project_id"] != self.project_id
            || i["page_id"] != self.page_id
            || self
                .window_id
                .as_ref()
                .is_some_and(|w| i["window_id"] != *w)
            || !i["tab_id"].as_str().is_some_and(|s| library::text(s, 512))
            || !["window_id", "revision", "readback_sha256", "pins_sha256"]
                .iter()
                .all(|k| hash(&i[*k]))
            || !["device_id", "symbol_id", "footprint_id"]
                .iter()
                .all(|k| i[*k].as_str().is_some_and(library::identifier))
            || !i["terminal_count"]
                .as_u64()
                .is_some_and(|n| (1..=128).contains(&n))
            || !i["designator_template"]
                .as_str()
                .and_then(|s| s.strip_suffix('?'))
                .is_some_and(|s| {
                    (1..=8).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_uppercase())
                })
            || !grid(&i["x"])
            || !grid(&i["y"])
            || !matches!(i["rotation"].as_u64(), Some(0 | 90 | 180 | 270))
            || !i["mirror"].is_boolean()
            || !r["primitive_id"]
                .as_str()
                .is_some_and(|s| library::text(s, 256) && s.trim() == s)
            || r["state"] != status["state"]
            || r["before_revision"] != i["revision"]
            || r["saved"] != false
            || r["independent_persistence_verified"] != false
            || [
                "operation",
                "project_id",
                "page_id",
                "window_id",
                "creation_plan_id",
                "library_id",
                "device_id",
                "symbol_id",
                "footprint_id",
            ]
            .iter()
            .any(|k| r[*k] != i[*k])
        {
            return Err(RECORD);
        }
        match r["state"].as_str() {
            Some("verified") if library_place::consistent(i, r) => {}
            Some("unknown")
                if r["verified"] == false
                    && matches!(
                        r["phase"].as_str(),
                        Some("place" | "readback" | "complete" | "transport")
                    ) => {}
            _ => return Err(RECORD),
        }
        Ok(previous)
    }

    fn input(&self, status: &Value, upstream: &Value) -> Outcome {
        self.placement(status)?;
        let i = &status["intent"];
        let r = &status["result"];
        let mut q = json!({"library_id":"project","page_id":self.page_id,"tab":i["tab_id"],
            "primitive_id":r["primitive_id"],"device_id":i["device_id"],"symbol_id":i["symbol_id"],
            "footprint_id":i["footprint_id"],"x":i["x"],"y":i["y"],"rotation":i["rotation"],
            "mirror":i["mirror"],"terminal_count":i["terminal_count"],"designator_template":i["designator_template"]});
        if r["state"] == "verified" {
            if r["unique_id"] != "" {
                q["uid_sha256"] = json!(digest(&r["unique_id"]));
            }
            if r["designator_pending"] == false {
                q["designator"] = r["designator"].clone();
            }
        }
        let preview:library_place::Preview=serde_json::from_value(json!({
            "project":self.project,"project_id":self.project_id,"window_id":i["window_id"],"page_id":self.page_id,
            "creation_plan_id":i["creation_plan_id"],"x":i["x"],"y":i["y"],"rotation":i["rotation"],"mirror":i["mirror"]
        })).map_err(|_|RECORD)?;
        if let Ok(binding) = preview.binding(upstream) {
            // The original definition is still the reference for names and
            // layout. A repeat's pre-dispatch hash describes the later envelope.
            if ["device_id", "symbol_id", "footprint_id", "terminal_count"]
                .iter()
                .any(|k| binding[*k] != i[*k])
                || i.get("creation_readback_sha256")
                    .unwrap_or(&i["readback_sha256"])
                    != &binding["readback_sha256"]
            {
                return Err(RECORD);
            }
            q.as_object_mut()
                .unwrap()
                .extend(binding.as_object().unwrap().clone());
        }
        Ok(q)
    }
}
impl Action for Inspect {
    async fn run(self) -> Outcome {
        let status = local(&self.plan_id).await?;
        let previous = self.placement(&status)?;
        // A missing upstream backup may prevent the library read. It must not
        // erase the observed instance, or authorize looking up an alternate ID.
        let upstream = local(previous).await.ok();
        let q = self.input(&status, upstream.as_ref().unwrap_or(&Value::Null))?;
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
        let (editor, mut data) = editor::query(&target, SCRIPT, q.clone()).await?;
        if data["issue"].is_string()
            || status["intent"]["window_id"] != editor.window_id()
            || local(&self.plan_id).await? != status
            || local(previous).await.ok() != upstream
        {
            return Err(CHANGED);
        }
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.page_id, "SCH_PAGE")?;
        let mut out = report::summarize(&status, &q, &data)?;
        if let Some(id) = status["intent"].get("previous_placement_plan_id") {
            out["previous_placement_plan_id"] = id.clone();
        }
        out["editor"] = json!(editor);
        out["revision"] = json!(revision);
        out["page_changed_since_before"] = json!(status["intent"]["revision"] != revision);
        out["page_matches_after"] = if status["state"] == "verified" {
            json!(status["result"]["after_revision"] == revision)
        } else {
            Value::Null
        };
        Ok(out)
    }
}
