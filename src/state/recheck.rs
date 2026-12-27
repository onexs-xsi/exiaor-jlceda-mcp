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
    /// Original window_id from editor.windows. For save_schematic_id supply the verified current window instead.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Only for save_pages. Exact parent schematic UUID from project.documents.
    /// With an explicit current window_id, compare one backed-up active page even after reconnection.
    save_schematic_id: Option<String>,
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
    fn selected_backup<'a>(&self, intent: &'a Value) -> Result<&'a Value, Problem> {
        let Some(parent) = &self.save_schematic_id else {
            return Ok(intent);
        };
        if intent["operation"] != "save_pages"
            || parent.trim().is_empty()
            || self.window_id.is_none()
            || intent.get("save_schematic_id").is_some_and(|p| p != parent)
        {
            return Err(editor::CHANGED);
        }
        if intent["page_id"] == self.document_id {
            return Ok(intent);
        }
        intent["related_pages"]
            .as_array()
            .and_then(|pages| pages.iter().find(|p| p["id"] == self.document_id))
            .ok_or(editor::CHANGED)
    }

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
        if intent["project_id"] != self.project_id {
            return Err(editor::CHANGED);
        }
        if self.save_schematic_id.is_some() {
            self.selected_backup(intent)?;
            let target = Target {
                project: self.project.clone(),
                project_id: Some(self.project_id.clone()),
                window_id: self.window_id.clone(),
            };
            return Ok(target);
        }
        if recorded != &self.document_id {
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
        let selected = self.selected_backup(intent)?;
        let group = self.save_schematic_id.as_ref().map(|_| {
            std::iter::once(&intent["page_id"])
                .chain(
                    intent["related_pages"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .map(|p| &p["id"]),
                )
                .collect::<Vec<_>>()
        });
        let pcb = intent["document_type"] == "pcb";
        let kind = if pcb { "pcb" } else { "page" };
        let result = &local["result"];
        let tree_operation = crate::structure::is_operation(intent);
        let (info, mut current) = editor::query(
            &target,
            if tree_operation {
                crate::structure::RECHECK
            } else {
                LIVE
            },
            json!({"kind":kind,"document_id":self.document_id,
            "schematic_id":self.save_schematic_id.as_deref().or(intent["schematic_id"].as_str()),
            "group":group}),
        )
        .await?;
        if tree_operation
            && matches!(
                current["issue"].as_str(),
                Some("structure_changed" | "structure_ambiguous")
            )
        {
            return Err(Problem {
                code: "structure_changed",
                message: "Recheck needs two matching, complete inventories bound to this active drawing. Inspect project.documents before further edits.",
            });
        }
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
        let before = &selected["revision"];
        // Only the main page has an independently recorded post-save revision.
        let after = if intent["operation"] == "save_pages" && intent["page_id"] != self.document_id
        {
            &Value::Null
        } else {
            &result["after_revision"]
        };
        if !after.is_null()
            && !after.as_str().is_some_and(|s| {
                s.len() == 64
                    && s.bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            })
        {
            return Err(NOT_COMPARABLE);
        }
        let same_tab = selected["tab_id"]
            .as_str()
            .map(|id| current["document"]["tab_id"] == id);
        let structure = if tree_operation {
            if intent["window_id"] != info.window_id() || intent["project_id"] != info.project_id {
                return Err(editor::CHANGED);
            }
            Some(
                crate::structure::recheck::compare(intent, result, current["list"].take())
                    .ok_or(INVALID_REPLY)?,
            )
        } else {
            None
        };
        let sheet = match intent["operation"].as_str() {
            Some("save_pages") if group.is_some() => {
                let order = current["page_order"].as_array().ok_or(INVALID_REPLY)?;
                let members = group.as_ref().ok_or(INVALID_REPLY)?;
                if !members
                    .iter()
                    .all(|id| order.iter().filter(|p| p == id).count() == 1)
                {
                    return Err(editor::CHANGED);
                }
                json!({"save_schematic_id":self.save_schematic_id,
                    "parent_recorded":intent.get("save_schematic_id").is_some(),
                    "current_page_order":order,"backed_up_pages":members.len(),
                    "compared_page_id":self.document_id})
            }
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
        let removal = super::removal::recheck(&base.join(&self.plan_id), &local, &source)?;
        let pcb_evidence =
            super::pcb_evidence::recheck(&base.join(&self.plan_id), &local, &source)?;
        let eco_evidence = if intent["operation"] == crate::board_compare::eco::evidence::OP {
            let backup = super::records::verified_source(&base.join(&self.plan_id), intent)?;
            crate::board_compare::eco::evidence::observe(intent, &backup, &revision)
        } else {
            Value::Null
        };
        if status(&base, &self.plan_id)? != local {
            return Err(Problem {
                code: "receipt_changed",
                message: "The local receipt changed during the comparison. Check operation.status again.",
            });
        }
        Ok(json!({"plan_id":self.plan_id,
            "editor":info,"document":current["document"],
            "operation":intent["operation"],
            "recorded_state":local["state"],"recorded_saved":result["saved"],"backup_verified":true,
            "window_matches":intent["window_id"].as_str().map(|id|info.window_id()==id),
            "tab_matches":same_tab,"before_revision":before,"after_revision":after,
            "live_revision":revision,"source_relation":relation(&json!(revision),before,after),
            "sheet_evidence":sheet,
            "item_evidence":intent.get("item_manifest").map(|m|super::observations::compare(m,&source)),
            "replacement_evidence":replacement,
            "removal_evidence":removal,
            "pcb_evidence":pcb_evidence,
            "eco_evidence":eco_evidence,
            "structure_evidence":structure,
            "observed_at":current["observed_at"],"receipt_modified":false,
            "automatic_retry":false,"restored":false,"persistence_verified":false}))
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
    fn structural_scope_uses_the_backup_anchor_even_when_the_target_is_also_a_drawing() {
        let mut q: Recheck = serde_json::from_value(json!({"project":"Demo","project_id":"p",
            "document_id":"anchor","plan_id":"test"}))
        .unwrap();
        let mut local = json!({"state":"unknown","backup_verified":true,"recovery":{"revision_matches":true},
            "intent":{"project_id":"p","document_type":"pcb","pcb_id":"anchor","operation":"rename_pcb",
            "target_id":"subject","window_id":"d".repeat(64),"revision":"old"}});
        assert_eq!(q.target(&local).unwrap().window_id, Some("d".repeat(64)));
        q.document_id = "subject".into();
        assert!(matches!(q.target(&local), Err(editor::CHANGED)));
        q.document_id = "anchor".into();
        q.window_id = Some("a".repeat(64));
        assert!(matches!(q.target(&local), Err(editor::CHANGED)));
        q.window_id = None;
        q.save_schematic_id = Some("S".into());
        assert!(matches!(q.target(&local), Err(editor::CHANGED)));
        q.save_schematic_id = None;
        local["backup_verified"] = json!(false);
        assert!(matches!(q.target(&local), Err(NOT_COMPARABLE)));
        local["backup_verified"] = json!(true);
        local["recovery"]["revision_matches"] = json!(false);
        assert!(matches!(q.target(&local), Err(NOT_COMPARABLE)));
    }

    #[test]
    fn untrusted_or_unrelated_records_stop_before_connecting() {
        let mut r = Recheck {
            project: "Demo".into(),
            project_id: "P".into(),
            document_id: "page".into(),
            plan_id: "test".into(),
            window_id: None,
            save_schematic_id: None,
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
    #[test]
    fn group_recheck_requires_explicit_window_parent_and_backed_up_member() {
        let mut r: Recheck = serde_json::from_value(json!({"project":"Demo","project_id":"P",
            "window_id":"2".repeat(64),"document_id":"B","plan_id":"test"}))
        .unwrap();
        let mut local = json!({"state":"unknown","backup_verified":true,"recovery":{"revision_matches":true},
            "intent":{"operation":"save_pages","page_id":"A","window_id":"1".repeat(64),
            "project_id":"P","revision":"main","related_pages":[{"id":"B","revision":"sibling"}]}});
        assert!(r.target(&local).is_err());
        r.save_schematic_id = Some("S".into());
        assert_eq!(r.target(&local).unwrap().window_id, r.window_id);
        assert_eq!(
            r.selected_backup(&local["intent"]).unwrap()["revision"],
            "sibling"
        );
        local["intent"]["save_schematic_id"] = json!("other");
        assert!(r.target(&local).is_err());
        local["intent"]["save_schematic_id"] = json!("S");
        r.document_id = "C".into();
        assert!(r.target(&local).is_err());
        r.document_id = "A".into();
        assert!(r.target(&local).is_ok());
        local["intent"]["operation"] = json!("save_document");
        assert!(r.target(&local).is_err());
        local["intent"]["operation"] = json!("save_pages");
        r.window_id = None;
        assert!(r.target(&local).is_err());
    }
}
