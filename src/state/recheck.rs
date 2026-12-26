//! Read both immutable local evidence and a freshly scoped editor snapshot.
//! In particular, matching a pre-edit source does not prove non-execution.
use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{parse_plan, root, status};
use crate::{
    catalog::{Action, Outcome, Problem},
    edit::document_revision,
    editor::{self, INVALID_REPLY, Target},
    schematic::invalid,
};

const LIVE: &str = concat!(
    include_str!("../editor/desktop.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/recheck.js")
);
const NOT_COMPARABLE: Problem = Problem {
    code: "record_not_comparable",
    message: "Check operation.status. A valid local document intent and verified pre-edit backup are required.",
};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Recheck {
    /// Exact visible project name.
    project: String,
    /// Exact project UUID. Must match the local operation.
    project_id: String,
    /// Optional window_id from editor.windows. The original window is required
    /// if the operation recorded one.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active page or PCB UUID, as recorded in operation.status.
    document_id: String,
    /// Plan ID from the original desktop operation.
    plan_id: String,
}

fn relation(live: &Value, before: &Value, after: &Value) -> &'static str {
    match (before == live, !after.is_null() && live == after) {
        (true, true) => "matches_both",
        (true, false) => "matches_before",
        (false, true) => "matches_recorded_after",
        (false, false) if after.is_null() => "differs_from_before",
        (false, false) => "differs_from_both",
    }
}

impl Recheck {
    fn target(&self, local: &Value) -> Result<Target, Problem> {
        let intent = &local["intent"];
        let recorded = if intent["document_type"] == "pcb" {
            &intent["pcb_id"]
        } else {
            &intent["page_id"]
        };
        if local["state"] == "corrupt"
            || local["state"] == "cancelled"
            || local["backup_verified"] != true
            || local["recovery"]["revision_matches"] != true
            || !intent["revision"].is_string()
        {
            return Err(NOT_COMPARABLE);
        }
        if intent["project_id"] != self.project_id || recorded != &self.document_id {
            return Err(editor::CHANGED);
        }
        let saved = intent["window_id"].as_str();
        if self
            .window_id
            .as_deref()
            .zip(saved)
            .is_some_and(|(a, b)| a != b)
        {
            return Err(editor::CHANGED);
        }
        Ok(Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: saved.map(str::to_owned).or_else(|| self.window_id.clone()),
        })
    }
}

impl Action for Recheck {
    async fn run(self) -> Outcome {
        parse_plan(&self.plan_id)?;
        if [&self.project, &self.project_id, &self.document_id]
            .iter()
            .any(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Provide the exact project name, project UUID and active page or PCB UUID.",
            ));
        }
        let base = root()?;
        let local = status(&base, &self.plan_id)?;
        let target = self.target(&local)?;
        let intent = &local["intent"];
        let pcb = intent["document_type"] == "pcb";
        let kind = if pcb { "pcb" } else { "page" };
        let result = &local["result"];
        let (info, mut current) = editor::query(
            &target,
            LIVE,
            json!({"kind":kind,"document_id":self.document_id,
            "schematic_id":intent["schematic_id"]}),
        )
        .await?;
        if current["issue"].is_string()
            || current["document"]["id"] != self.document_id
            || current["document"]["kind"] != kind
            || !current["document"]["tab_id"].is_string()
        {
            return Err(Problem {
                code: "active_changed",
                message: "Recheck needs a stable active tab for this exact document. It does not switch or open tabs.",
            });
        }
        let Value::String(source) = current["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(
            &source,
            &self.document_id,
            if pcb { "PCB" } else { "SCH_PAGE" },
        )?;
        let before = &intent["revision"];
        let after = &result["after_revision"];
        if !after.is_null()
            && !after.as_str().is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            })
        {
            return Err(NOT_COMPARABLE);
        }
        let same_tab = intent["tab_id"]
            .as_str()
            .map(|id| current["document"]["tab_id"] == id);
        let sheet = match intent["operation"].as_str() {
            Some("reorder_pages") => {
                json!({"order":relation(&current["page_order"],&intent["previous_order"],&intent["requested_order"])})
            }
            Some("rename_page") => {
                json!({"matches_recorded_name":result["name"].as_str().map(|n|current["document"]["name"]==n)})
            }
            Some("add_page") => {
                json!({"recorded_new_page_present":result["target_page_id"].as_str().and_then(|id|
                current["page_order"].as_array().map(|ids|ids.iter().any(|x|x==id)))})
            }
            _ => Value::Null,
        };
        let replacement = super::replacement::recheck(
            &local,
            &target,
            &info,
            &current["document"],
            &source,
            &revision,
        )
        .await;
        if status(&base, &self.plan_id)? != local {
            return Err(Problem {
                code: "receipt_changed",
                message: "The local receipt changed during the comparison. Check operation.status again.",
            });
        }
        Ok(
            json!({"plan_id":self.plan_id,"editor":info,"document":current["document"],"operation":intent["operation"],
            "recorded_state":local["state"],"recorded_saved":result["saved"],"backup_verified":true,
            "window_matches":intent["window_id"].as_str().map(|id|info.window_id()==id),
            "tab_matches":same_tab,"before_revision":before,"after_revision":after,
            "live_revision":revision,"source_relation":relation(&json!(revision),before,after),
            "sheet_evidence":sheet,
            "item_evidence":intent.get("item_manifest").map(|m|super::observations::compare(m,&source)),
            "replacement_evidence":replacement,
            "observed_at":current["observed_at"],"receipt_modified":false,
            "automatic_retry":false,"restored":false,"persistence_verified":false}),
        )
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compare_snapshots_without_inferring_success_or_failure() {
        let a = json!("old");
        let b = json!("new");
        let c = json!("other");
        assert_eq!(relation(&a, &a, &a), "matches_both");
        assert_eq!(relation(&a, &a, &b), "matches_before");
        assert_eq!(relation(&b, &a, &b), "matches_recorded_after");
        assert_eq!(relation(&c, &a, &b), "differs_from_both");
        assert_eq!(relation(&b, &a, &Value::Null), "differs_from_before");
    }
    #[test]
    fn untrusted_or_unrelated_records_stop_before_connecting() {
        let mut r = Recheck {
            project: "Demo".into(),
            project_id: "P".into(),
            document_id: "page".into(),
            plan_id: "test".into(),
            window_id: None,
        };
        let saved = "1".repeat(64);
        let mut local = json!({"state":"unknown","backup_verified":true,"recovery":{"revision_matches":true},
            "intent":{"project_id":"P","page_id":"page","revision":"old","window_id":saved}});
        assert_eq!(r.target(&local).unwrap().window_id, Some(saved));
        r.window_id = Some("2".repeat(64));
        assert!(matches!(r.target(&local), Err(editor::CHANGED)));
        r.window_id = None;
        local["intent"]["project_id"] = json!("other");
        assert!(matches!(r.target(&local), Err(editor::CHANGED)));
        local["state"] = json!("corrupt");
        assert!(matches!(r.target(&local), Err(NOT_COMPARABLE)));
    }
}
