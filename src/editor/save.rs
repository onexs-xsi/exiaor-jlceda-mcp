//! A save request is specific to one visible tab and one native source revision.
//! A host acknowledgement, a re-read of the open document and a re-open are
//! recorded separately. None implies an independent disk or sync check.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{INVALID_REPLY, Info, Target, invoke_bound, query, workspace::Bound};
use crate::{
    catalog::{Access, Action, Outcome, Problem},
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    outputs::sha256,
    schematic::invalid,
    state::{Lease, UNKNOWN},
};

macro_rules! save_script {
    ($operation:literal) => {
        concat!(
            include_str!("desktop.js"),
            "\n",
            include_str!("tab_inventory.js"),
            "\n",
            include_str!("source_guard.js"),
            "\n",
            include_str!("save_scope.js"),
            "\n",
            include_str!($operation)
        )
    };
}

mod group;
pub use group::{ReviewPages, SavePages};

const SCENE: &str = save_script!("scope_read.js");
const SAVE: &str = save_script!("save.js");

pub(crate) const SCOPE_CHANGED: Problem = Problem {
    code: "save_scope_changed",
    message: "The active tab, source or set of open documents changed. Review editor.save_scope again.",
};
pub(crate) const NOT_ISOLATED: Problem = Problem {
    code: "save_scope_conflict",
    message: "Cannot confirm an isolated save of this document. Review other open pages and unresolved tabs with editor.save_scope before editing.",
};

pub(crate) struct SaveSnapshot {
    pub info: Info,
    pub summary: Value,
    pub binding: Value,
    source: String,
    revision: String,
    scope_id: String,
}

impl SaveSnapshot {
    /// Explicit consent for a manufacturing command that can save more than
    /// just the current drawing. Never silently confirm unidentifiable tabs.
    pub fn confirm(&self, expected: Option<&str>) -> Result<(), Problem> {
        if self.summary["all_tabs_identified"] != true {
            return Err(NOT_ISOLATED);
        }
        match expected {
            None => Err(Problem {
                code: "save_scope_required",
                message: "This export can trigger a native save. Review editor.save_scope and pass scope_id as confirmed_scope.",
            }),
            Some(v) if v != self.scope_id => Err(SCOPE_CHANGED),
            Some(_) => Ok(()),
        }
    }
}

fn validate_id(value: &str) -> Result<(), Problem> {
    if value.trim().is_empty() || value.chars().any(char::is_control) || value.len() > 512 {
        return Err(invalid("Provide the exact active page or PCB document ID."));
    }
    Ok(())
}

fn nonblank(v: &Value) -> bool {
    v.as_str().is_some_and(|s| !s.trim().is_empty())
}

fn summarize(
    info: &Info,
    id: &str,
    data: &mut Value,
    revision: &str,
) -> Result<(Value, Value, String), Problem> {
    let mut summary = data.get_mut("summary").ok_or(INVALID_REPLY)?.take();
    let binding = data.get_mut("binding").ok_or(INVALID_REPLY)?.take();
    let active = &summary["active"];
    let required_type = match active["kind"].as_str() {
        Some("page") => "SCH_PAGE",
        Some("pcb") => "PCB",
        _ => return Err(INVALID_REPLY),
    };
    if active["id"] != id
        || active["active"] != true
        || !nonblank(&active["tab_id"])
        || binding["document_id"] != id
        || binding["doc_type"] != required_type
        || binding["version"] != info.editor_version
        || binding["tab_id"] != active["tab_id"]
        || !nonblank(&binding["tab_key"])
        || !nonblank(&binding["guard"])
        || summary["other_sources_verified"] != false
        || summary["unsaved_changes_known"] != false
    {
        return Err(INVALID_REPLY);
    }
    let rows = summary["open_documents"].as_array().ok_or(INVALID_REPLY)?;
    let mut tabs = std::collections::HashSet::new();
    let mut related = Vec::new();
    for row in rows {
        if !nonblank(&row["id"])
            || !nonblank(&row["tab_id"])
            || !nonblank(&row["name"])
            || !tabs.insert(row["tab_id"].as_str().ok_or(INVALID_REPLY)?)
            || !matches!(row["kind"].as_str(), Some("page" | "pcb"))
            || (row["kind"] == "page" && !nonblank(&row["schematic_id"]))
            || row["active"] != (row == active)
        {
            return Err(INVALID_REPLY);
        }
        let related_item = if active["kind"] == "page" {
            row["kind"] == "page" && row["schematic_id"] == active["schematic_id"]
        } else {
            row["id"] == id
        };
        if related_item {
            related.push(row);
        }
    }
    let unbound_pages = summary["unresolved_page_tabs"]
        .as_u64()
        .ok_or(INVALID_REPLY)?;
    let unbound_pcbs = summary["unresolved_pcb_tabs"]
        .as_u64()
        .ok_or(INVALID_REPLY)?;
    let duplicate = rows.iter().filter(|r| r["id"] == id).count() != 1;
    let isolated = !duplicate
        && related.len() == 1
        && if required_type == "SCH_PAGE" {
            unbound_pages == 0
        } else {
            unbound_pcbs == 0
        };
    if !rows.contains(active)
        || summary["related_documents"] != json!(related)
        || summary["isolated"] != isolated
        || summary["same_document_multiple_tabs"] != duplicate
        || summary["all_tabs_identified"] != (!duplicate && unbound_pages == 0 && unbound_pcbs == 0)
    {
        return Err(INVALID_REPLY);
    }
    let key = sha256(
        json!([
            "save_scope",
            crate::VERSION,
            info,
            revision,
            summary,
            binding["tab_key"]
        ])
        .to_string()
        .as_bytes(),
    );
    summary["scope_id"] = json!(key);
    summary["revision"] = json!(revision);
    summary["scope_basis"] = json!("visible_editing_tabs_and_active_source");
    Ok((summary, binding, key))
}

pub(crate) async fn save_snapshot(
    target: &Target,
    document_id: &str,
) -> Result<SaveSnapshot, Problem> {
    validate_id(document_id)?;
    let (info, mut data) = query(target, SCENE, json!({"document_id":document_id})).await?;
    if data["issue"].is_string() {
        return Err(SCOPE_CHANGED);
    }
    let source = match data.get_mut("source").ok_or(INVALID_REPLY)?.take() {
        Value::String(source) => source,
        _ => return Err(INVALID_REPLY),
    };
    let revision = document_revision(
        &source,
        document_id,
        data["binding"]["doc_type"].as_str().ok_or(INVALID_REPLY)?,
    )?;
    let (summary, binding, scope_id) = summarize(&info, document_id, &mut data, &revision)?;
    Ok(SaveSnapshot {
        info,
        summary,
        binding,
        source,
        revision,
        scope_id,
    })
}

// Regular document edits collect this evidence in their existing preflight
// call. Recheck it just before the mutation and again before the native save.
pub(crate) fn edit_scope(
    info: &Info,
    document_id: &str,
    data: &mut Value,
    revision: &str,
) -> Result<Value, Problem> {
    let (summary, binding, _) = summarize(info, document_id, data, revision)?;
    if summary["isolated"] != true {
        return Err(NOT_ISOLATED);
    }
    Ok(json!({"summary":summary,"binding":binding}))
}

#[derive(Clone, Copy, Default, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum AfterSave {
    /// Save, check the source again, and leave the tab open.
    #[default]
    Stay,
    /// After unchanged readback, close the named tab, reopen the same document
    /// in this project and compare its native source revision again.
    Reopen,
    /// After unchanged readback, close the named tab and check the open list.
    Close,
}

impl AfterSave {
    fn operation(self) -> &'static str {
        match self {
            Self::Stay => "save_active",
            Self::Reopen => "save_reopen",
            Self::Close => "save_close",
        }
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SaveScope {
    #[serde(flatten)]
    bound: Bound,
    /// Exact active page or PCB UUID. This preview does not change or save it.
    document_id: String,
    /// Action after a future successful save. Defaults to stay. Reopen and close
    /// require an explicit plan and may change focus.
    #[serde(default)]
    after_save: AfterSave,
}

impl SaveScope {
    fn plan_id(&self, scene: &SaveSnapshot, expires: u64) -> String {
        let digest = sha256(
            json!(["editor.save", crate::VERSION, self, scene.scope_id, expires])
                .to_string()
                .as_bytes(),
        );
        crate::desktop::plan(expires, digest)
    }
    fn usable(&self, s: &SaveSnapshot) -> bool {
        s.summary["isolated"] == true
            && (self.after_save == AfterSave::Stay || s.summary["all_tabs_identified"] == true)
    }
}

impl Action for SaveScope {
    async fn run(self) -> Outcome {
        let s = save_snapshot(&self.bound.target()?, &self.document_id).await?;
        let mut result = s.summary.clone();
        let eligible = self.usable(&s);
        let expires = epoch()? + VALID_SECONDS;
        result["editor"] = json!(s.info);
        result["can_save"] = json!(eligible);
        result["review_request"] = json!(group::offer(&s));
        let mut reasons = Vec::new();
        if s.summary["same_document_multiple_tabs"] == true {
            reasons.push("duplicate_document");
        }
        if s.summary["related_documents"]
            .as_array()
            .is_some_and(|r| r.len() > 1)
        {
            reasons.push("multiple_related_tabs");
        }
        let page = s.summary["active"]["kind"] == "page";
        if (page || self.after_save != AfterSave::Stay) && s.summary["unresolved_page_tabs"] != 0 {
            reasons.push("unresolved_page_tabs");
        }
        if (!page || self.after_save != AfterSave::Stay) && s.summary["unresolved_pcb_tabs"] != 0 {
            reasons.push("unresolved_pcb_tabs");
        }
        result["single_save_blockers"] = json!(reasons);
        result["can_confirm_export_scope"] = s.summary["all_tabs_identified"].clone();
        result["after_save"] = json!(self.after_save);
        result["plan_id"] = json!(eligible.then(|| self.plan_id(&s, expires)));
        result["request"] = json!(eligible.then_some(&self));
        result["expires_unix"] = json!(eligible.then_some(expires));
        result["applied"] = json!(false);
        result["effect"] = json!(if !eligible {
            "The save is not isolated. Inspect related documents and unresolved tabs."
        } else {
            match self.after_save {
                AfterSave::Stay => {
                    "Save every pending edit in the active document and read it back."
                }
                AfterSave::Reopen => {
                    "Save every pending edit. After unchanged readback, close this tab and reopen the same document to compare its source."
                }
                AfterSave::Close => {
                    "Save every pending edit. After unchanged readback, close only this tab."
                }
            }
        });
        Ok(result)
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Save {
    /// Exact request from editor.save_scope. Review all pending edits before applying.
    request: SaveScope,
    /// Single-use plan from the same preview. Valid for ten minutes.
    plan_id: String,
}

fn save_receipt(id: &str, action: AfterSave, scene: &SaveSnapshot, mut detail: Value) -> Value {
    let active = &scene.summary["active"];
    let doc = active["id"].as_str().unwrap_or_default();
    let expected_type = if active["kind"] == "page" {
        "SCH_PAGE"
    } else {
        "PCB"
    };
    let source = detail
        .get_mut("source")
        .map(Value::take)
        .unwrap_or(Value::Null);
    let after = source
        .as_str()
        .and_then(|s| document_revision(s, doc, expected_type).ok());
    let state = match detail["state"].as_str() {
        Some("verified")
            if detail["phase"] == "complete"
                && detail["saved"] == true
                && detail["host_accepted"] == true
                && detail["source_verified_before_close"] == true
                && detail["closed"] == (action != AfterSave::Stay)
                && detail["reopened"] == (action == AfterSave::Reopen)
                && (match action {
                    AfterSave::Stay => detail["tab_id"] == active["tab_id"],
                    AfterSave::Close => detail["tab_id"].is_null(),
                    AfterSave::Reopen => nonblank(&detail["tab_id"]),
                })
                && after.as_ref() == Some(&scene.revision) =>
        {
            "verified"
        }
        Some("rejected") if detail["saved"] == false && detail["phase"] == "precondition" => {
            "rejected"
        }
        Some("save_failed") if detail["saved"] == false && detail["phase"] == "save" => {
            "save_failed"
        }
        _ => "unknown",
    };
    let mut r = json!({"plan_id":id,"operation":action.operation(),"state":state,"phase":detail["phase"],
        "saved":detail["saved"],"closed":detail["closed"],"reopened":detail["reopened"],
        "verified":state=="verified","before_revision":scene.revision,"after_revision":after,
        "scope_id":scene.scope_id,"source_verified_before_close":detail["source_verified_before_close"],
        "host_accepted":detail["host_accepted"],"active_tab_after":detail["tab_id"],
        "independent_persistence_verified":false});
    r[if expected_type == "PCB" {
        "pcb_id"
    } else {
        "page_id"
    }] = json!(doc);
    r
}

impl Action for Save {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        let target = req.bound.target()?;
        let lease = Lease::acquire(&req.bound.project_id, &self.plan_id)?;
        let scene = save_snapshot(&target, &req.document_id).await?;
        if req.plan_id(&scene, expires) != self.plan_id || !req.usable(&scene) {
            return Err(STALE);
        }
        let active = &scene.summary["active"];
        let mut intent = json!({"project_id":req.bound.project_id,"window_id":scene.info.window_id(),
            "tab_id":active["tab_id"],"save":true,"operation":req.after_save.operation(),
            "time_unix":epoch()?,"revision":scene.revision,"scope_id":scene.scope_id});
        if active["kind"] == "page" {
            intent["page_id"] = json!(req.document_id);
        } else {
            intent["document_type"] = json!("pcb");
            intent["pcb_id"] = json!(req.document_id);
        }
        let others: Vec<_> = scene.summary["open_documents"]
            .as_array()
            .ok_or(INVALID_REPLY)?
            .iter()
            .filter(|r| r["active"] == false)
            .collect();
        let kind = if req.after_save == AfterSave::Stay {
            "save"
        } else {
            req.after_save.operation()
        };
        let payload = json!({"document_id":req.document_id,"document":active,"binding":scene.binding,
            "kind":kind,"expires":expires,"others":others});
        check_expiry(&self.plan_id)?;
        lease.begin(&scene.source, intent)?;
        let status = invoke_bound(&target, SAVE, payload, Some(&scene.info))
            .await
            .map(|(_, v)| v)
            .unwrap_or(Value::Null);
        let receipt = save_receipt(&self.plan_id, req.after_save, &scene, status);
        lease.finish(&receipt)?;
        match receipt["state"].as_str() {
            Some("verified") => Ok(receipt),
            Some("rejected") => Err(STALE),
            Some("save_failed") => Err(Problem {
                code: "save_failed",
                message: "The native save did not succeed. No close was requested. Check operation.status and the current tab.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}
