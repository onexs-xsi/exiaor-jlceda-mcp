//! Native page creation, rename or explicit sibling order, bound to the entire sheet inventory.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    editor::{self, INVALID_REPLY, Info, Target},
    outputs::sha256,
    schematic::{invalid, page_error},
    state::{Lease, UNKNOWN},
};

macro_rules! sheet_script {
    ($operation:literal) => {
        concat!(
            include_str!("editor/page.js"),
            "\n",
            include_str!("editor/source_guard.js"),
            "\n",
            include_str!("editor/sheets_inventory.js"),
            "\n",
            include_str!($operation)
        )
    };
}

const PREVIEW: &str = sheet_script!("editor/sheets_preview.js");
const APPLY: &str = sheet_script!("editor/sheets_apply.js");

#[derive(Deserialize, Serialize, schemars::JsonSchema, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    /// Create one sibling in the active page's schematic. The editor opens
    /// a new tab and may assign a temporary name before the naming step.
    AddPage,
    /// Rename only the active page, keeping its UUID and parent schematic.
    RenamePage,
    /// Reorder all pages in the active schematic. Provide page_ids, omit name.
    ReorderPages,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(transform = crate::schema::page_policy)]
pub struct Preview {
    /// Exact project name in the user-opened editor window.
    project: String,
    /// Exact project UUID from project.documents.
    project_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact parent schematic ID of the active page.
    schematic_id: String,
    /// Exact currently active page ID, including for add_page.
    page_id: String,
    kind: Kind,
    /// New, unique page name within this schematic. No surrounding whitespace,
    /// control characters or file-name separators. Maximum 80 characters.
    #[schemars(length(min = 1, max = 80))]
    #[serde(default, skip_serializing_if = "String::is_empty")]
    name: String,
    /// For reorder_pages only. Complete ordered list of all page UUIDs in the active schematic, including the current one.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(length(min = 2, max = 256))]
    page_ids: Vec<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request returned by project.page_preview.
    request: Preview,
    /// Single-use preview ID. Expires in ten minutes.
    plan_id: String,
}

struct Snapshot {
    info: Info,
    page: Value,
    tab: String,
    source: String,
    guard: String,
    revision: String,
    list: Value,
    previous_order: Value,
    other_pages: Value,
    inventory_sha256: String,
    page_count: usize,
    schematic_page_count: usize,
}

impl Preview {
    fn target(&self) -> Target {
        Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        }
    }

    fn validate(&self) -> Result<(), Problem> {
        if [
            &self.project,
            &self.project_id,
            &self.schematic_id,
            &self.page_id,
        ]
        .iter()
        .any(|v| v.trim().is_empty())
        {
            return Err(invalid(
                "Provide the exact open project, project ID, schematic ID and active page ID.",
            ));
        }
        if self.kind == Kind::ReorderPages {
            let mut seen = std::collections::HashSet::new();
            if !self.name.is_empty()
                || !(2..=256).contains(&self.page_ids.len())
                || !self.page_ids.contains(&self.page_id)
                || self.page_ids.iter().any(|id| {
                    id.is_empty()
                        || id.len() > 96
                        || !id
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
                        || !seen.insert(id)
                })
            {
                return Err(invalid(
                    "Omit name and provide 2 to 256 unique page_ids, including the active page, in the complete intended order.",
                ));
            }
            return Ok(());
        }
        if !self.page_ids.is_empty() {
            return Err(invalid("Use page_ids only with reorder_pages."));
        }
        if self.name.is_empty()
            || self.name.trim() != self.name
            || self.name.ends_with('.')
            || self.name.chars().count() > 80
            || self
                .name
                .chars()
                .any(|c| c.is_control() || r#"\/:*?"<>|"#.contains(c))
        {
            return Err(invalid(
                "Use a unique name of 1 to 80 characters without surrounding spaces, a trailing dot, control characters or reserved filename punctuation.",
            ));
        }
        Ok(())
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(&self.target(), PREVIEW, json!(self)).await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "invalid_order" => invalid(
                    "Provide every page under the active schematic exactly once, in a different order. Check project.documents.",
                ),
                "page_name_conflict" => Problem {
                    code: "page_name_conflict",
                    message: "Choose a unique name within the active schematic, including case and normalized equivalents.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "No active page source available.",
                },
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id || data["page"]["schematic_id"] != self.schematic_id {
            return Err(editor::CHANGED);
        }
        let list = data["list"].take();
        let rows = list.as_array().ok_or(INVALID_REPLY)?;
        let page_count = rows.iter().filter(|row| row[0] == "page").count();
        let schematic_page_count = rows
            .iter()
            .filter(|r| r[0] == "page" && r[3] == self.schematic_id)
            .count();
        if !rows.iter().any(|row| {
            row[0] == "page"
                && row[1] == self.page_id
                && row[2] == data["page"]["name"]
                && row[3] == self.schematic_id
        }) || !rows
            .iter()
            .any(|row| row[0] == "schematic" && row[1] == self.schematic_id)
        {
            return Err(INVALID_REPLY);
        }
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let Value::String(guard) = data["guard"].take() else {
            return Err(INVALID_REPLY);
        };
        let tab = data["tab"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let previous_order = data["previous_order"].take();
        let other_pages = data["other_pages"].take();
        if self.kind == Kind::ReorderPages {
            let ids = previous_order.as_array().ok_or(INVALID_REPLY)?;
            if ids.len() != self.page_ids.len()
                || previous_order == json!(self.page_ids)
                || !other_pages.is_array()
                || !self.page_ids.iter().all(|id| {
                    ids.iter().any(|v| v == id)
                        && rows.iter().any(|r| {
                            r[0] == "page" && r[1] == id.as_str() && r[3] == self.schematic_id
                        })
                })
                || schematic_page_count != ids.len()
            {
                return Err(INVALID_REPLY);
            }
        }
        Ok(Snapshot {
            info,
            tab,
            page: data["page"].take(),
            revision: document_revision(&source, &self.page_id, "SCH_PAGE")?,
            source,
            guard,
            inventory_sha256: sha256(
                json!([list, previous_order, other_pages])
                    .to_string()
                    .as_bytes(),
            ),
            previous_order,
            other_pages,
            list,
            page_count,
            schematic_page_count,
        })
    }

    fn plan(&self, s: &Snapshot, expires: u64) -> String {
        let payload = json!([
            "project.page_apply",
            crate::VERSION,
            self,
            s.info.session,
            s.info.editor_version,
            s.info.mode,
            s.tab,
            s.page,
            s.revision,
            s.inventory_sha256,
            expires
        ]);
        crate::desktop::plan(expires, sha256(payload.to_string().as_bytes()))
    }
}

impl Action for Preview {
    async fn run(self) -> Outcome {
        let s = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let effects = if self.kind == Kind::ReorderPages {
            "Reorders every page under the active schematic. Preserves page IDs, names and the active tab. Does not save page contents."
        } else if self.kind == Kind::AddPage {
            "Creates one page under this schematic and opens its tab. Naming is a separate host step. A failure may leave a newly created page."
        } else {
            "Renames the active page by ID. The page retains its parent and ID."
        };
        Ok(json!({"editor":s.info,"page":s.page,"revision":s.revision,
            "inventory_sha256":s.inventory_sha256,"page_count":s.page_count,
            "project_page_count":s.page_count,"schematic_page_count":s.schematic_page_count,
            "plan_id":self.plan(&s,expires),"expires_unix":expires,"request":self,
            "effects":effects,"applied":false,"previous_order":s.previous_order}))
    }
}

impl Apply {
    fn receipt(&self, s: &Snapshot, reply: Value) -> Value {
        let r = &self.request;
        let adding = r.kind == Kind::AddPage;
        let reorder = r.kind == Kind::ReorderPages;
        let name = if reorder {
            s.page["name"].clone()
        } else {
            json!(r.name)
        };
        let target = reply["id"].as_str().filter(|id| {
            !id.trim().is_empty()
                && if adding {
                    s.list
                        .as_array()
                        .is_some_and(|rows| rows.iter().all(|row| row[1] != *id))
                } else {
                    *id == r.page_id
                }
        });
        let state = match reply["state"].as_str() {
            Some("verified")
                if target.is_some()
                    && reply["verified"] == true
                    && reply["name"] == name
                    && (!reorder || reply["page_ids"] == json!(r.page_ids))
                    && reply["schematic_id"] == r.schematic_id
                    && reply["opened_new_tab"] == adding =>
            {
                "verified"
            }
            Some("rejected") | Some("page_changed") => "rejected",
            Some("partial") if adding && target.is_some() => "partial",
            _ => "unknown",
        };
        json!({"plan_id":self.plan_id,"operation":r.kind,"page_id":r.page_id,
            "schematic_id":r.schematic_id,"target_page_id":target,"name":name,
            "order_sha256":(reorder && state=="verified").then(||sha256(json!(r.page_ids).to_string().as_bytes())),
            "ordered_pages":reorder.then_some(r.page_ids.len()),
            "state":state,"verified":state=="verified","opened_new_tab":reply["opened_new_tab"],
            "before_revision":s.revision})
    }
}

impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let req = &self.request;
        req.validate()?;
        let lease = Lease::acquire(&req.project_id, &self.plan_id)?;
        let s = req.inspect().await?;
        if self.plan_id != req.plan(&s, expires) {
            return Err(STALE);
        }
        check_expiry(&self.plan_id)?;
        let input = json!({"kind":req.kind,"name":req.name,"page_id":req.page_id,
            "schematic_id":req.schematic_id,"tab":s.tab,"guard":s.guard,
            "list":s.list,"version":s.info.editor_version,"expires":expires,
            "page_ids":req.page_ids,"previous_order":s.previous_order,"other_pages":s.other_pages});
        lease.begin(
            &s.source,
            json!({
                "time_unix":epoch()?,"operation":req.kind,"project_id":req.project_id,
                "page_id":req.page_id,"schematic_id":req.schematic_id,
                "revision":s.revision,"inventory_sha256":s.inventory_sha256,"save":false,
                "window_id":s.info.window_id(),"previous_order":s.previous_order,
                "requested_order":(req.kind==Kind::ReorderPages).then_some(&req.page_ids)
            }),
        )?;
        let reply = editor::invoke_bound(&req.target(), APPLY, input, Some(&s.info)).await;
        let result = self.receipt(&s, reply.map(|(_, v)| v).unwrap_or(Value::Null));
        lease.finish(&result)?;
        match result["state"].as_str() {
            Some("verified") => Ok(result),
            Some("rejected") => Err(STALE),
            Some("partial") => Err(Problem {
                code: "page_partial",
                message: "The editor returned a new page ID. Its final name, tab or page list is unconfirmed. Inspect operation.status and project.documents. Do not replay this plan.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> Preview {
        Preview {
            project: "Demo".into(),
            project_id: "project".into(),
            window_id: None,
            page_id: "page".into(),
            schematic_id: "sch".into(),
            name: "New page".into(),
            page_ids: Vec::new(),
            kind: Kind::AddPage,
        }
    }

    fn snapshot() -> Snapshot {
        Snapshot {
            info: Info {
                session: "window".into(),
                editor_version: "1".into(),
                mode: "ONLINE".into(),
                project: "Demo".into(),
                project_id: "project".into(),
            },
            page: json!({"id":"page","schematic_id":"sch","name":"Old"}),
            tab: "tab".into(),
            source: "source".into(),
            guard: "guard".into(),
            revision: "revision".into(),
            list: json!([
                ["page", "page", "Old", "sch"],
                ["schematic", "sch", "Main", "board"]
            ]),
            inventory_sha256: "inventory".into(),
            previous_order: Value::Null,
            other_pages: Value::Null,
            page_count: 1,
            schematic_page_count: 1,
        }
    }

    #[test]
    fn reject_invalid_names_and_unknown_operations() {
        let mut r = request();
        for name in [
            "",
            "  ",
            " leading",
            "trailing ",
            "a/b",
            "a\\b",
            "a\nb",
            "..",
            "NUL\0",
        ] {
            r.name = name.into();
            assert!(r.validate().is_err());
        }
        r.name = "供电页".into();
        r.validate().unwrap();
        let mut args = json!(r);
        args["kind"] = json!("delete_page");
        assert!(serde_json::from_value::<Preview>(args.clone()).is_err());
        args["kind"] = json!("rename_page");
        args["save"] = json!(true);
        assert!(serde_json::from_value::<Preview>(args).is_err());
    }

    #[test]
    fn plan_covers_inventory_tab_source_parent_name_and_operation() {
        let mut r = request();
        let mut s = snapshot();
        let plan = r.plan(&s, 100);
        s.inventory_sha256.push('x');
        assert_ne!(plan, r.plan(&s, 100));
        s = snapshot();
        s.revision.push('x');
        assert_ne!(plan, r.plan(&s, 100));
        s = snapshot();
        s.tab.push('x');
        assert_ne!(plan, r.plan(&s, 100));
        for key in ["schematic_id", "name", "page_id", "project_id"] {
            let mut args = json!(r);
            args[key] = json!("changed");
            let other = serde_json::from_value::<Preview>(args).unwrap();
            assert_ne!(plan, other.plan(&snapshot(), 100));
        }
        r.kind = Kind::RenamePage;
        assert_ne!(plan, r.plan(&snapshot(), 100));
    }

    #[test]
    fn only_an_exact_native_result_can_report_verified() {
        let mut apply = Apply {
            request: request(),
            plan_id: "test".into(),
        };
        let s = snapshot();
        let mut success = json!({"state":"verified","id":"new","name":"New page",
            "schematic_id":"sch","verified":true,"opened_new_tab":true});
        assert_eq!(apply.receipt(&s, success.clone())["state"], "verified");
        for (key, value) in [
            ("id", json!("page")),
            ("name", json!("Other")),
            ("schematic_id", json!("other")),
            ("opened_new_tab", json!(false)),
            ("verified", json!(false)),
        ] {
            let mut malformed = success.clone();
            malformed[key] = value;
            assert_eq!(apply.receipt(&s, malformed)["state"], "unknown");
        }
        let partial = json!({"state":"partial","id":"new"});
        assert_eq!(apply.receipt(&s, partial)["state"], "partial");
        apply.request.kind = Kind::RenamePage;
        success["opened_new_tab"] = json!(false);
        assert_eq!(apply.receipt(&s, success.clone())["state"], "unknown");
        success["id"] = json!("page");
        assert_eq!(apply.receipt(&s, success)["state"], "verified");
    }
}
