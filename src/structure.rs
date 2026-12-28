//! Desktop document tree edits. The active drawing is an identity and
//! backup anchor. A separate typed UUID selects the object being renamed.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    editor::{self, INVALID_REPLY, Info, Target},
    outputs::sha256,
    schematic::invalid,
    state::{Lease, UNKNOWN},
};

mod evidence;
use evidence::Tree;
pub(crate) use evidence::{consistent, is_operation, valid_intent};

macro_rules! script {
    ($operation:literal) => {
        concat!(
            include_str!("editor/desktop.js"),
            "\n",
            include_str!("editor/source_guard.js"),
            "\n",
            include_str!("editor/structure_inventory.js"),
            "\n",
            include_str!($operation)
        )
    };
}

const PREVIEW: &str = script!("editor/structure_preview.js");
const APPLY: &str = script!("editor/structure_apply.js");
pub(crate) const RECHECK: &str = concat!(
    script!("editor/structure_recheck.js"),
    "\nreturn observeStructure(async()=>{\n",
    include_str!("editor/recheck.js"),
    "\n});"
);

pub(crate) mod recheck;

#[derive(Deserialize, Serialize, schemars::JsonSchema, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Kind {
    /// Create a board with a new schematic and PCB. Omit target_id.
    AddBoard,
    /// Create a schematic without specifying a board. Default contents and a new board are possible.
    AddSchematic,
    /// Create a PCB without specifying a board. The editor may add a new board.
    AddPcb,
    /// Rename a uniquely identifiable board. Provide its board UUID in target_id.
    RenameBoard,
    /// Rename a non-reuse schematic. Provide its schematic UUID, not a page UUID.
    RenameSchematic,
    /// Rename a non-reuse PCB. Provide its PCB UUID in target_id.
    RenamePcb,
}

impl Kind {
    fn adding(self) -> bool {
        matches!(self, Self::AddBoard | Self::AddSchematic | Self::AddPcb)
    }

    fn item(self) -> &'static str {
        match self {
            Self::AddBoard | Self::RenameBoard => "board",
            Self::AddPcb | Self::RenamePcb => "pcb",
            Self::AddSchematic | Self::RenameSchematic => "schematic",
        }
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(transform = crate::schema::structure_policy)]
pub struct Preview {
    /// Exact open project name.
    project: String,
    /// Exact project UUID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Active page or PCB UUID from project.documents.active.id. Its source is backed up at apply.
    #[schemars(length(min = 1))]
    document_id: String,
    kind: Kind,
    /// Rename only. Exact board, schematic or PCB UUID from project.documents.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 1))]
    target_id: Option<String>,
    /// Unique new name within this item type. No surrounding spaces, trailing dot, control characters or reserved filename punctuation.
    #[schemars(length(min = 1, max = 80))]
    name: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request from project.structure_preview.
    request: Preview,
    /// Single-use desktop plan ID from the same preview. Expires after ten minutes.
    plan_id: String,
}

struct Snapshot {
    info: Info,
    tab: String,
    source: String,
    guard: String,
    revision: String,
    list: Tree,
    inventory_sha256: String,
}

fn usable(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}

fn valid_name(s: &str) -> bool {
    usable(s)
        && s.trim() == s
        && !s.ends_with('.')
        && s.chars().count() <= 80
        && !s.contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
}

fn issue(code: &str) -> Problem {
    match code {
        "structure_name_conflict" => Problem {
            code: "structure_name_conflict",
            message: "Choose a different name unique among items of that type, including case and normalized equivalents.",
        },
        "reuse_block" => Problem {
            code: "reuse_block",
            message: "A reuse block may also be affected. This action does not rename module symbols or linked documents.",
        },
        "invalid_structure_target" => {
            invalid("Select the exact target_id of the requested type from project.documents.")
        }
        "active_changed" | "no_source" => Problem {
            code: "missing_anchor",
            message: "Keep a page or PCB with readable source active. Use its exact document_id from project.documents.",
        },
        "structure_unavailable" => Problem {
            code: "structure_unavailable",
            message: "The editor does not expose the required creation or naming method.",
        },
        "structure_ambiguous" => Problem {
            code: "structure_ambiguous",
            message: "Board names, document identities or parent links cannot be verified unambiguously. Inspect project.documents.",
        },
        _ => editor::CHANGED,
    }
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
        if !usable(&self.project) || !usable(&self.project_id) || !usable(&self.document_id) {
            return Err(invalid(
                "Provide the exact project name, project_id and active page or PCB document_id.",
            ));
        }
        if self.kind.adding() == self.target_id.is_some()
            || self.target_id.as_deref().is_some_and(|id| !usable(id))
        {
            return Err(invalid(
                "Provide target_id only for renaming and omit it for creation.",
            ));
        }
        if !valid_name(&self.name) {
            return Err(invalid(
                "Use a unique name of 1 to 80 characters without surrounding spaces, a trailing dot, control characters or reserved filename punctuation.",
            ));
        }
        Ok(())
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let (info, mut data) = editor::query(&self.target(), PREVIEW, json!(self)).await?;
        if let Some(code) = data["issue"].as_str() {
            return Err(issue(code));
        }
        let list = Tree::parse(data["list"].take()).ok_or(INVALID_REPLY)?;
        let doc_type = match list.get(&self.document_id).map(|r| r.0.as_str()) {
            Some("page") => "SCH_PAGE",
            Some("pcb") => "PCB",
            _ => return Err(INVALID_REPLY),
        };
        if let Some(id) = &self.target_id
            && list
                .get(id)
                .is_none_or(|r| r.0 != self.kind.item() || r.4 || r.2 == self.name)
        {
            return Err(INVALID_REPLY);
        }
        let tab = data["tab"]
            .as_str()
            .filter(|s| usable(s))
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let Value::String(source) = data["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let Value::String(guard) = data["guard"].take() else {
            return Err(INVALID_REPLY);
        };
        Ok(Snapshot {
            info,
            tab,
            revision: document_revision(&source, &self.document_id, doc_type)?,
            source,
            guard,
            inventory_sha256: list.digest(),
            list,
        })
    }

    fn plan(&self, s: &Snapshot, expires: u64) -> String {
        let bound = json!([
            "project.structure_apply",
            crate::VERSION,
            self,
            s.info.session,
            s.info.editor_version,
            s.info.mode,
            s.tab,
            s.revision,
            s.inventory_sha256,
            expires
        ]);
        crate::desktop::plan(expires, sha256(bound.to_string().as_bytes()))
    }
}

impl Action for Preview {
    async fn run(self) -> Outcome {
        let s = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let effects = match self.kind {
            Kind::AddBoard => {
                "Creates a board with a new schematic and PCB. Default pages and an active tab change are possible. A separate naming step can fail after creation."
            }
            Kind::AddPcb | Kind::AddSchematic => {
                "Creates without specifying a board. The editor may create a board, default related documents or pages and change the active tab. Naming can fail after creation."
            }
            _ => {
                "Renames the selected item in the current project. The editor may persist tree metadata immediately. No explicit document save."
            }
        };
        Ok(
            json!({"editor":s.info,"active":s.list.item(&self.document_id),
            "target":self.target_id.as_deref().map(|id|s.list.item(id)),
            "revision":s.revision,"inventory_sha256":s.inventory_sha256,"request":self,
            "plan_id":self.plan(&s,expires),"expires_unix":expires,"effects":effects,"applied":false}),
        )
    }
}

impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let r = &self.request;
        r.validate()?;
        let lease = Lease::acquire(&r.project_id, &self.plan_id)?;
        let s = r.inspect().await?;
        if self.plan_id != r.plan(&s, expires) {
            return Err(STALE);
        }
        check_expiry(&self.plan_id)?;
        let mut input = json!(r);
        input["list"] = json!(s.list);
        input["guard"] = json!(s.guard);
        input["tab"] = json!(s.tab);
        input["version"] = json!(s.info.editor_version);
        input["expires"] = json!(expires);
        let intent = self.intent(&s, epoch()?);
        lease.begin(&s.source, intent.clone())?;
        let reply = editor::invoke_bound(&r.target(), APPLY, input, Some(&s.info)).await;
        let result = self.receipt(&s, &intent, reply.map(|(_, v)| v).unwrap_or(Value::Null));
        lease.finish(&result)?;
        match result["state"].as_str() {
            Some("verified") => Ok(result),
            Some("rejected") => Err(STALE),
            Some("partial") => Err(Problem {
                code: "structure_partial",
                message: "A new item ID was observed but the final name, links or tree could not be verified. Check operation.status and project.documents before any further edits. Do not repeat creation.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}

#[cfg(test)]
mod tests;
