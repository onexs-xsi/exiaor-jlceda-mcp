//! One new component definition, restricted to the active project's library.
mod continuation;
mod design;
mod evidence;
pub(crate) use evidence::consistent;
pub(super) use evidence::failure_step;
mod pattern;
pub use pattern::LibraryPattern;
#[cfg(test)]
mod tests;

use super::{Action, INVALID_REPLY, Outcome, Problem, Target, editor, invalid};
use crate::{
    catalog::Access,
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    outputs::sha256,
    state::Lease,
};
use design::Terminal;
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

macro_rules! script {
    ($body:expr) => {
        concat!(
            include_str!("../editor/desktop.js"),
            "\n",
            include_str!("../editor/source_guard.js"),
            "\n",
            include_str!("../editor/library_create_scope.js"),
            "\n",
            include_str!("../editor/library_create_read.js"),
            "\n",
            include_str!("../editor/library_create_source.js"),
            "\n",
            $body
        )
    };
}
const PREVIEW: &str = script!("return inspectLibrary();");
const APPLY: &str = script!(concat!(
    include_str!("../editor/library_create_canvas.js"),
    "\n",
    include_str!("../editor/library_create_apply.js")
));

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    /// Exact open project name.
    project: String,
    /// Current project UUID from project.documents.
    project_id: String,
    /// Window selector from editor.windows.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Active schematic page for identity checks and source backup. No placement or page save.
    page_id: String,
    /// Exact current project library selector from parts.libraries. Never a source library or project UUID.
    #[schemars(regex(pattern = "^project$"))]
    library_id: String,
    /// One new name, unique across the project's symbols, footprints and devices.
    #[schemars(length(min = 1, max = 64))]
    name: String,
    /// Reference prefix with one question mark, e.g. U? or LED?.
    #[schemars(regex(pattern = "^[A-Z]{1,8}[?]$"))]
    designator: String,
    /// Optional known supplier C-number. No catalogue verification is performed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(max = 32), regex(pattern = "^C[0-9]+$"))]
    supplier_part: Option<String>,
    /// Even width of the centred symbol rectangle in 10 mil units.
    #[schemars(range(min = 2, max = 10000))]
    body_width: i32,
    /// Even height of the centred symbol rectangle in 10 mil units.
    #[schemars(range(min = 2, max = 10000))]
    body_height: i32,
    /// Outward connection length on both sides, in 10 mil units.
    #[schemars(range(min = 1, max = 10000))]
    pin_length: i32,
    /// One symbol pin and one top-layer rectangular SMD pad per unique number.
    #[schemars(length(min = 1, max = 128))]
    terminals: Vec<Terminal>,
    /// Exact prior interrupted creation plan ID. Requires the unchanged original design,
    /// project, window, page and local backup. No replay of already dispatched writes.
    #[serde(
        default,
        deserialize_with = "continuation::plan_id",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String", extend("pattern" = "^[0-9]{1,20}-[a-f0-9]{64}$"))]
    continue_plan_id: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Unmodified normalized request from parts.create_preview.
    request: Preview,
    /// Single-use desktop plan from the same preview. Expires after ten minutes.
    plan_id: String,
}

struct Snapshot {
    info: editor::Info,
    tab: String,
    guard: String,
    source: String,
    revision: String,
    inventory: String,
    layout: Value,
    continuation: Option<continuation::Continuation>,
}

fn digest(value: &Value) -> String {
    sha256(value.to_string().as_bytes())
}

fn hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn issue(code: &str) -> Problem {
    match code {
        "library_unavailable" => Problem {
            code: "library_unavailable",
            message: "Use the current project's exact 'project' selector. Explicit symbol, footprint and device creation, lookup and source APIs are required.",
        },
        "library_conflict" => Problem {
            code: "library_conflict",
            message: "A symbol, footprint or device already has this name. Check for a previous partial creation before continuing.",
        },
        "library_inventory" => Problem {
            code: "library_inventory",
            message: "The project library could not supply a bounded, repeatable inventory of names and IDs.",
        },
        "library_anchor" => Problem {
            code: "library_anchor",
            message: "Keep the specified schematic page active in the selected project with stable readable source.",
        },
        "library_continuation" | "library_continuation_unverified" => continuation::UNSAFE,
        _ => editor::CHANGED,
    }
}

impl Preview {
    fn target(&self, prior: Option<&continuation::Continuation>) -> Target {
        Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: prior
                .map(|c| c.window.clone())
                .or_else(|| self.window_id.clone()),
        }
    }

    async fn inspect(&self, layout: Value) -> Result<Snapshot, Problem> {
        let mut continuation = self.continuation(&layout).await?;
        let mut input = json!(self);
        if let Some(c) = &continuation {
            input["continuation"] = c.scope.clone();
            input["layout"] = layout.clone();
            input["inventory_sha256"] = json!(c.inventory);
        }
        let (info, mut reply) =
            editor::query(&self.target(continuation.as_ref()), PREVIEW, input).await?;
        if let Some(code) = reply["issue"].as_str() {
            return Err(issue(code));
        }
        let get = |key: &str| {
            reply[key]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .ok_or(INVALID_REPLY)
        };
        let tab = get("tab")?;
        let guard = get("guard")?;
        let inventory = get("inventory_sha256")?;
        if tab.len() > 512 || !hash(&inventory) || reply["library_id"] != self.library_id {
            return Err(INVALID_REPLY);
        }
        let Value::String(source) = reply["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.page_id, "SCH_PAGE")?;
        if let Some(c) = &mut continuation {
            if c.window != info.window_id()
                || c.tab != tab
                || c.revision != revision
                || c.inventory != inventory
            {
                return Err(continuation::UNSAFE);
            }
            c.proof = reply["continuation_sha256"]
                .as_str()
                .filter(|s| hash(s))
                .ok_or(continuation::UNSAFE)?
                .to_owned();
        }
        Ok(Snapshot {
            info,
            tab,
            guard,
            source,
            revision,
            inventory,
            layout,
            continuation,
        })
    }

    fn plan(&self, s: &Snapshot, expires: u64) -> String {
        let mut binding = json!([
            "parts.create_apply",
            crate::VERSION,
            self,
            s.info,
            s.tab,
            s.revision,
            s.inventory,
            s.layout,
            expires
        ]);
        if let Some(c) = &s.continuation {
            binding
                .as_array_mut()
                .unwrap()
                .push(json!([c.scope, c.proof, c.record_hash]));
        }
        crate::desktop::plan(expires, digest(&binding))
    }
}

impl Action for Preview {
    async fn run(self) -> Outcome {
        let snapshot = self.inspect(self.layout()?).await?;
        let expires = epoch()? + VALID_SECONDS;
        let mut result = json!({
            "editor":snapshot.info,"page_id":self.page_id,"library_id":self.library_id,
            "revision":snapshot.revision,"inventory_sha256":snapshot.inventory,
            "request":self,"plan_id":self.plan(&snapshot,expires),"expires_unix":expires,"applied":false,
            "layout":snapshot.layout,"symbol_unit":"10 mil","footprint_unit":"mil",
            "effects":"Creates a symbol, top-copper SMD footprint and device. Opens the new project-library tabs, writes each verified empty drawing, requests its save and returns to the original page when safe. Tabs can stay open. Each step may persist. Only the original page is backed up. No explicit page save, placement, rollback or automatic retry."
        });
        if let Some(c) = &snapshot.continuation {
            result["continuation"] = c.scope.clone();
            result["continuation_sha256"] = json!(c.proof);
            result["effects"] = json!(
                "Rechecks the listed IDs. Only an undispatched blank drawing or a not-yet-created object can be written. Opens and saves the corresponding project-library tabs and returns to the original page when safe. Tabs can stay open. Each step may persist. No rollback, placement, page save or automatic retry."
            );
        }
        Ok(result)
    }
}

impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let r = &self.request;
        let layout = r.layout()?;
        let lease = Lease::acquire(&r.project_id, &self.plan_id)?;
        let snapshot = r.inspect(layout).await?;
        if r.plan(&snapshot, expires) != self.plan_id {
            return Err(STALE);
        }
        let mut input = json!(r);
        input["tab"] = json!(snapshot.tab);
        input["guard"] = json!(snapshot.guard);
        input["version"] = json!(snapshot.info.editor_version);
        input["inventory_sha256"] = json!(snapshot.inventory);
        input["layout"] = json!(snapshot.layout);
        input["expires"] = json!(expires);
        if let Some(c) = &snapshot.continuation {
            input["continuation"] = c.scope.clone();
            input["continuation_sha256"] = json!(c.proof);
        }
        check_expiry(&self.plan_id)?;
        let intent = self.intent(&snapshot, epoch()?);
        lease.begin(&snapshot.source, intent.clone())?;
        if let Err(error) = self.claim_continuation(&snapshot, &intent).await {
            let rejected = self.receipt(
                &intent,
                &snapshot.layout,
                json!({"phase":"prepare","state":"rejected"}),
            );
            lease.finish(&rejected)?;
            return Err(error);
        }
        let target = r.target(snapshot.continuation.as_ref());
        let reply = editor::invoke_bound(&target, APPLY, input, Some(&snapshot.info)).await;
        let result = self.receipt(
            &intent,
            &snapshot.layout,
            reply.map(|(_, data)| data).unwrap_or(Value::Null),
        );
        lease.finish(&result)?;
        if result["state"] == "rejected" {
            return Err(STALE);
        }
        Ok(result)
    }
}
