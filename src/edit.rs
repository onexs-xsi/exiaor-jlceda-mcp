//! Bind preview and execution to a single live schematic tab and revision.
use std::time::{SystemTime, UNIX_EPOCH};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Info, Target},
    outputs::sha256,
    schematic::{invalid, page_error},
};

const PREPARE: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/prepare.js")
);
pub(crate) const VALID_SECONDS: u64 = 600;

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Exact name of the project in the user-opened desktop window.
    project: String,
    /// Project ID from project.documents.
    project_id: String,
    /// Active schematic page ID from project.documents.
    page_id: String,
    /// Proposed change. Only one operation per preview.
    change: Change,
    /// Also save the native document, including other pending edits. Default false.
    #[serde(default)]
    save: bool,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    /// Create one text primitive. Coordinates in 10 mil, rotation defaults to zero.
    AddText { x: f64, y: f64, text: String },
    /// Replace only the content of an existing text primitive by exact ID.
    ReplaceText { id: String, text: String },
    /// Delete one text primitive by exact ID.
    RemoveText { id: String },
    /// Save the active native document, including pending edits. Requires save=true.
    SaveDocument,
}

struct Snapshot {
    info: Info,
    page: Value,
    tab: String,
    before: Value,
    revision: String,
    source: String,
    guard: String,
}

pub(crate) fn epoch() -> Result<u64, Problem> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| Problem {
            code: "clock_error",
            message: "Cannot obtain a reliable local timestamp.",
        })
}

// A new serialization of the same page changes three DOCHEAD metadata fields.
// Keep the full payload of every other line, including unknown records.
fn revision(source: &str, id: &str) -> Result<String, Problem> {
    document_revision(source, id, "SCH_PAGE")
}

pub(crate) fn document_revision(source: &str, id: &str, doc_type: &str) -> Result<String, Problem> {
    let (line, body) = source.split_once('\n').ok_or(INVALID_REPLY)?;
    let (outer, inner) = line
        .trim_end()
        .strip_suffix('|')
        .ok_or(INVALID_REPLY)?
        .split_once("||")
        .ok_or(INVALID_REPLY)?;
    let meta: Value = serde_json::from_str(outer).map_err(|_| INVALID_REPLY)?;
    let mut header: Value = serde_json::from_str(inner).map_err(|_| INVALID_REPLY)?;
    if meta["type"] != "DOCHEAD"
        || header["docType"] != doc_type
        || header["uuid"] != id
        || body.is_empty()
    {
        return Err(INVALID_REPLY);
    }
    let data = header.as_object_mut().ok_or(INVALID_REPLY)?;
    for key in ["client", "updateTime", "version"] {
        data.remove(key);
    }
    let normalized = format!("{meta}||{header}|\n{body}");
    Ok(sha256(normalized.as_bytes()))
}

impl Request {
    fn target(&self) -> Target {
        Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
        }
    }
    fn validate(&self) -> Result<(), Problem> {
        if self.page_id.trim().is_empty() {
            return Err(invalid("An exact page ID is required."));
        }
        match &self.change {
            Change::ReplaceText { id, .. } | Change::RemoveText { id } if id.trim().is_empty() => {
                return Err(invalid("Provide a text primitive ID."));
            }
            Change::SaveDocument if !self.save => {
                return Err(invalid("Use save=true to request saving the document."));
            }
            _ => {}
        }
        if let Change::AddText { text, .. } | Change::ReplaceText { text, .. } = &self.change
            && (text.trim().is_empty() || text.contains('\0'))
        {
            return Err(invalid(
                "Text must be nonblank and contain no NUL character.",
            ));
        }
        Ok(())
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(
            &self.target(),
            PREPARE,
            json!({"page_id":self.page_id,"change":self.change}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "text_missing" => Problem {
                    code: "text_missing",
                    message: "The active page has no text primitive with this ID.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "The active document source is not available.",
                },
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id {
            return Err(editor::CHANGED);
        }
        let revision = revision(data["source"].as_str().ok_or(INVALID_REPLY)?, &self.page_id)?;
        let tab = data["tab"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let Value::String(guard) = data["guard"].take() else {
            return Err(INVALID_REPLY);
        };
        Ok(Snapshot {
            source,
            guard,
            info,
            page: data["page"].take(),
            tab,
            before: data["before"].take(),
            revision,
        })
    }

    fn plan_id(&self, snapshot: &Snapshot, expires: u64) -> String {
        let payload = json!([
            crate::VERSION,
            self,
            snapshot.info.session,
            snapshot.info.mode,
            snapshot.info.editor_version,
            snapshot.tab,
            snapshot.page,
            snapshot.before,
            snapshot.revision,
            expires
        ]);
        format!("{expires}-{}", sha256(payload.to_string().as_bytes()))
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        let snapshot = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let id = self.plan_id(&snapshot, expires);
        Ok(
            json!({"editor":snapshot.info,"page":snapshot.page,"revision":snapshot.revision,
            "before":snapshot.before,"plan_id":id,"expires_unix":expires,"request":self,
            "units":{"xy":"10 mil","rotation":"deg"},"applied":false}),
        )
    }
}

const APPLY: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/apply.js")
);
pub(crate) const STALE: Problem = Problem {
    code: "stale_plan",
    message: "The proposed change, window, document or revision no longer matches. Preview again.",
};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request returned by schematic.preview, including the save choice.
    request: Request,
    /// Single-use plan ID from this preview. Expires after ten minutes.
    plan_id: String,
}

pub(crate) fn check_expiry(plan_id: &str) -> Result<u64, Problem> {
    let expires = crate::state::parse_plan(plan_id)?;
    let now = epoch()?;
    if expires <= now || expires > now + VALID_SECONDS {
        return Err(Problem {
            code: "expired_plan",
            message: "The preview has expired or its time is invalid. Preview again.",
        });
    }
    Ok(expires)
}

impl Action for Apply {
    const ACCESS: crate::catalog::Access = crate::catalog::Access::Write;
    async fn run(self) -> Outcome {
        use crate::state::{Lease, UNKNOWN};
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        req.validate()?;
        let lease = Lease::acquire(&req.project_id, &self.plan_id)?;
        let snapshot = req.inspect().await?;
        if req.plan_id(&snapshot, expires) != self.plan_id {
            return Err(STALE);
        }
        check_expiry(&self.plan_id)?;
        let operation = json!(req.change)["kind"].clone();
        let payload = json!({
            "change":req.change,"page_id":req.page_id,"tab":snapshot.tab,"guard":snapshot.guard,
            "save":req.save,"version":snapshot.info.editor_version,"expires":expires
        });
        lease.begin(
            &snapshot.source,
            json!({
                "time_unix":epoch()?,"operation":operation,"save":req.save,
                "revision":snapshot.revision,"page_id":req.page_id,"project_id":req.project_id
            }),
        )?;
        let reply = editor::invoke_bound(&req.target(), APPLY, payload, Some(&snapshot.info)).await;
        let status = match reply {
            Ok((_, v)) if v["page"]["id"] == req.page_id => v,
            _ => json!({"state":"unknown"}),
        };
        let mut state = status["state"].as_str().unwrap_or("unknown");
        if state == "verified"
            && (status["verified"] != true
                || status["applied"] != true
                || status["saved"] != req.save)
        {
            state = "unknown";
        }
        let result = json!({
            "plan_id":self.plan_id,"page_id":req.page_id,"state":state,
            "primitive_id":status["id"],"verified":status["verified"],"saved":status["saved"],
            "before_revision":snapshot.revision,"operation":operation
        });
        lease.finish(&result)?;
        match state {
            "verified" => Ok(result),
            "rejected" => Err(STALE),
            "save_failed" => Err(Problem {
                code: "save_failed",
                message: "The native save failed. Inspect the live page and operation.status. Do not repeat the edit.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(time: u64, id: &str, content: &str) -> String {
        format!(
            "{}||{}|\n{}",
            json!({"type":"DOCHEAD"}),
            json!({"docType":"SCH_PAGE","uuid":id,"client":time.to_string(),"version":time.to_string(),"updateTime":time,"editVersion":2}),
            content
        )
    }
    #[test]
    fn source_comparison_preserves_unknown_records_and_ignores_only_volatile_header_fields() {
        let a = sample(1, "p", "中文||A");
        let b = sample(2, "p", "中文||A");
        let c = sample(1, "p", "中文||B");
        assert_eq!(revision(&a, "p").unwrap(), revision(&b, "p").unwrap());
        assert_ne!(revision(&a, "p").unwrap(), revision(&c, "p").unwrap());
        assert_eq!(revision(&a, "other"), Err(INVALID_REPLY));
        assert!(revision("malformed", "p").is_err());
    }
    #[test]
    fn plan_binds_the_exact_operation_and_entire_session_context() {
        let mut req: Request =
            serde_json::from_value(json!({"project":"Demo","project_id":"p","page_id":"a",
            "change":{"kind":"add_text","text":"x","x":12,"y":32}}))
            .unwrap();
        let mut snap = Snapshot {
            info: Info {
                session: "one".into(),
                project: "Demo".into(),
                project_id: "p".into(),
                mode: "ONLINE".into(),
                editor_version: "4".into(),
            },
            page: json!({"id":"a"}),
            tab: "tab".into(),
            before: Value::Null,
            revision: "src".into(),
            source: "raw".into(),
            guard: "stamp".into(),
        };
        let original = req.plan_id(&snap, 100);
        req.save = true;
        assert_ne!(original, req.plan_id(&snap, 100));
        req.save = false;
        assert_ne!(original, req.plan_id(&snap, 101));
        snap.info.session = "two".into();
        assert_ne!(original, req.plan_id(&snap, 100));
        assert!(json!(snap.info).get("session").is_none());
    }
    #[test]
    fn native_revisions_bind_both_document_type_and_id() {
        let body = sample(1, "pcb", "content").replace("SCH_PAGE", "PCB");
        assert!(document_revision(&body, "pcb", "PCB").is_ok());
        assert_eq!(document_revision(&body, "other", "PCB"), Err(INVALID_REPLY));
        assert_eq!(revision(&body, "pcb"), Err(INVALID_REPLY));
        assert!(
            check_expiry("1-0000000000000000000000000000000000000000000000000000000000000000")
                .is_err()
        );
    }

    #[test]
    fn save_and_delete_are_explicit() {
        let mut req: Request =
            serde_json::from_value(json!({"project":"Demo","project_id":"p","page_id":"a",
          "change":{"kind":"save_document"}}))
            .unwrap();
        assert!(req.validate().is_err());
        req.save = true;
        req.validate().unwrap();
        req.change = Change::RemoveText { id: " ".into() };
        assert!(req.validate().is_err());
    }
}
