//! Create a device association without creating or updating either definition.
mod receipt;
#[cfg(test)]
mod tests;
pub(crate) use receipt::consistent;

use super::{Action, INVALID_REPLY, Outcome, Problem, Target, editor, invalid, library, part};
use crate::{
    catalog::Access,
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    outputs::sha256,
    state::Lease,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

macro_rules! link_script {
    ($last:expr) => {
        concat!(
            include_str!("../editor/desktop.js"),
            "\n",
            include_str!("../editor/source_guard.js"),
            "\n",
            include_str!("../editor/library_create_scope.js"),
            "\n",
            include_str!("../editor/library_create_read.js"),
            "\n",
            include_str!("../editor/library_link_read.js"),
            "\n",
            include_str!("../editor/library_link.js"),
            "\n",
            $last
        )
    };
}
const PREVIEW: &str = link_script!("return previewLink();");
const WRITE: &str = link_script!(include_str!("../editor/library_link_apply.js"));

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    /// Open desktop project. Keep the same project window active.
    project: String,
    /// Exact project UUID. Never used as a library selector.
    project_id: String,
    /// Window ID from editor.windows for this project.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Active schematic page for revision checks and backup. No page edits.
    page_id: String,
    /// Only the current project worker selector "project".
    #[schemars(regex(pattern = "^project$"))]
    library_id: String,
    /// Exact UUID of a single-unit ordinary component symbol.
    #[schemars(regex(pattern = "^[A-Za-z0-9_-]{1,128}$"))]
    symbol_id: String,
    /// Exact existing symbol name. Must resolve uniquely in this project's symbol inventory.
    #[schemars(length(min = 1, max = 128))]
    symbol_name: String,
    /// Exact UUID of a footprint with one normal pad per pin.
    #[schemars(regex(pattern = "^[A-Za-z0-9_-]{1,128}$"))]
    footprint_id: String,
    /// Exact existing footprint name. Must resolve uniquely in this project's footprint inventory.
    #[schemars(length(min = 1, max = 128))]
    footprint_name: String,
    /// New device name, unique among this project's devices.
    #[schemars(length(min = 1, max = 64))]
    name: String,
    /// Designator template, e.g. J?.
    #[schemars(regex(pattern = "^[A-Z]{1,8}[?]$"))]
    designator: String,
    /// Optional declared supplier C-number, not looked up or verified.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(max = 32), regex(pattern = "^C[0-9]+$"))]
    supplier_part: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Unmodified request from parts.link_preview.
    request: Preview,
    /// Single-use ten-minute link plan, not a parts.create_preview plan.
    plan_id: String,
}

struct Observed {
    editor: editor::Info,
    page_source: String,
    tab: String,
    guard: String,
    revision: String,
    inventory: String,
    assets: String,
    mapping: Value,
}

fn digest(value: &Value) -> String {
    sha256(value.to_string().as_bytes())
}
fn hash(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    })
}

fn valid_mapping(rows: &Value) -> bool {
    let Some(rows) = rows.as_array() else {
        return false;
    };
    let mut numbers = BTreeSet::new();
    (1..=128).contains(&rows.len())
        && rows.iter().all(|row| {
            row.as_object().is_some_and(|m| m.len() == 5)
                && row["number"].as_str().is_some_and(|n| {
                    (1..=32).contains(&n.len())
                        && n.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                        && numbers.insert(n.to_ascii_uppercase())
                })
                && ["pin_x", "pin_y", "pad_x", "pad_y"]
                    .iter()
                    .all(|k| row[*k].as_f64().is_some_and(f64::is_finite))
        })
}

fn issue(code: &str) -> Problem {
    match code {
        "library_unavailable" => Problem {
            code: "library_unavailable",
            message: "Select the current project's 'project' library and active schematic page. The project worker and device creation API must be available.",
        },
        "device_name_taken" => Problem {
            code: "device_name_taken",
            message: "A device already uses this name. Check the existing device and earlier operation records before attempting another creation.",
        },
        "link_identity" => Problem {
            code: "link_identity",
            message: "Could not uniquely match both exact asset IDs, names, owners, source and single-unit metadata in the bounded project library. No fallback is allowed.",
        },
        "link_terminals" => Problem {
            code: "link_terminals",
            message: "Use 1 to 128 distinct numbered pins and matching normal pads. Source and geometry must agree on every ID and number. Check both definitions before linking.",
        },
        "link_changed" => Problem {
            code: "link_changed",
            message: "Project library, source or geometry changed between observations. Inspect the selected assets again.",
        },
        _ => editor::CHANGED,
    }
}

impl Preview {
    fn target(&self) -> Result<Target, Problem> {
        if self.library_id != "project"
            || !library::text(&self.project, 256)
            || !library::text(&self.project_id, 128)
            || !library::text(&self.page_id, 128)
            || !library::identifier(&self.symbol_id)
            || !library::identifier(&self.footprint_id)
            || self.symbol_id == self.footprint_id
            || [&self.symbol_name, &self.footprint_name]
                .iter()
                .any(|s| !library::text(s, 128) || s.trim() != s.as_str())
        {
            return Err(invalid(
                "Specify the exact active project and page, library_id=project, and both existing asset UUIDs and names.",
            ));
        }
        if !library::text(&self.name, 64)
            || self.name.trim() != self.name
            || self.name.ends_with('.')
            || self
                .name
                .contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            || !self.designator.strip_suffix('?').is_some_and(|prefix| {
                (1..=8).contains(&prefix.len()) && prefix.bytes().all(|b| b.is_ascii_uppercase())
            })
            || self
                .supplier_part
                .as_ref()
                .is_some_and(|s| s.len() > 32 || !part(s))
        {
            return Err(invalid(
                "Use a unique device name, an uppercase designator template such as J?, and only a known C-number if applicable.",
            ));
        }
        Ok(Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        })
    }

    async fn observe(&self, target: &Target) -> Result<Observed, Problem> {
        let (editor, mut r) = editor::query(target, PREVIEW, json!(self)).await?;
        if let Some(code) = r["issue"].as_str() {
            return Err(issue(code));
        }
        if r["library_id"] != self.library_id
            || r["symbol_id"] != self.symbol_id
            || r["footprint_id"] != self.footprint_id
            || !hash(&r["inventory_sha256"])
            || !hash(&r["assets_sha256"])
            || !valid_mapping(&r["mapping"])
        {
            return Err(INVALID_REPLY);
        }
        let Value::String(page_source) = r["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&page_source, &self.page_id, "SCH_PAGE")?;
        let get = |key: &str| {
            r[key]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .ok_or(INVALID_REPLY)
        };
        let tab = get("tab")?;
        if tab.len() > 512 {
            return Err(INVALID_REPLY);
        }
        Ok(Observed {
            editor,
            page_source,
            revision,
            tab,
            guard: get("guard")?,
            inventory: get("inventory_sha256")?,
            assets: get("assets_sha256")?,
            mapping: r["mapping"].take(),
        })
    }

    fn plan(&self, s: &Observed, expires: u64) -> String {
        let token = digest(&json!([
            "parts.link_apply",
            crate::VERSION,
            self,
            s.editor,
            s.tab,
            s.revision,
            s.inventory,
            s.assets,
            s.mapping,
            expires
        ]));
        crate::desktop::plan(expires, token)
    }
}

impl Action for Preview {
    async fn run(self) -> Outcome {
        let s = self.observe(&self.target()?).await?;
        let expires = epoch()? + VALID_SECONDS;
        Ok(
            json!({"editor":s.editor,"page_id":self.page_id,"library_id":self.library_id,
            "revision":s.revision,"inventory_sha256":s.inventory,"assets_sha256":s.assets,
            "mapping_sha256":digest(&s.mapping),"terminal_count":s.mapping.as_array().unwrap().len(),
            "mapping":s.mapping,"symbol_unit":"10 mil","footprint_unit":"mil","applied":false,
            "request":self,"plan_id":self.plan(&s,expires),"expires_unix":expires,
            "effects":"Create one project device with existing symbol and footprint links. The device can persist immediately. No definition updates, placement, explicit page save or automatic rollback. Only the active page is backed up."}),
        )
    }
}

impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let request = &self.request;
        let target = request.target()?;
        let lease = Lease::acquire(&request.project_id, &self.plan_id)?;
        let s = request.observe(&target).await?;
        if self.plan_id != request.plan(&s, expires) {
            return Err(STALE);
        }
        let mut input = json!(request);
        for (key, value) in [
            ("guard", &s.guard),
            ("tab", &s.tab),
            ("version", &s.editor.editor_version),
            ("inventory_sha256", &s.inventory),
            ("assets_sha256", &s.assets),
        ] {
            input[key] = json!(value);
        }
        input["expires"] = json!(expires);
        let intent = self.intent(&s, epoch()?);
        check_expiry(&self.plan_id)?;
        lease.begin(&s.page_source, intent.clone())?;
        let message = editor::invoke_bound(&target, WRITE, input, Some(&s.editor)).await;
        let result = self.receipt(
            &intent,
            &s.mapping,
            message.map(|(_, data)| data).unwrap_or(Value::Null),
        );
        lease.finish(&result)?;
        if result["state"] == "rejected" {
            return Err(STALE);
        }
        Ok(result)
    }
}
