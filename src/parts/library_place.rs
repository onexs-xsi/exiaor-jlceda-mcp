//! Place one project-only definition verified by a local creation receipt.
mod evidence;
mod previous;
pub(crate) use evidence::consistent;
pub(super) use previous::same_previous;
#[cfg(test)]
mod tests;

use super::{Action, INVALID_REPLY, Outcome, Problem, Target, editor, invalid};
use crate::{
    catalog::Access,
    edit::{STALE, VALID_SECONDS, check_expiry, document_revision, epoch},
    outputs::sha256,
    state::{Lease, Status, parse_plan},
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

macro_rules! script {
    ($body:expr) => {
        concat!(
            include_str!("../editor/desktop.js"),
            "\n",
            include_str!("../editor/page.js"),
            "\n",
            include_str!("../editor/source_guard.js"),
            "\n",
            include_str!("../editor/page_evidence.js"),
            "\n",
            include_str!("../editor/drawing.js"),
            "\n",
            include_str!("../editor/item_evidence.js"),
            "\n",
            include_str!("../editor/library_create_scope.js"),
            "\n",
            include_str!("../editor/library_create_read.js"),
            "\n",
            include_str!("../editor/library_link_read.js"),
            "\n",
            include_str!("../editor/library_place.js"),
            "\n",
            $body
        )
    };
}
const PREVIEW: &str = script!("return inspectPlacement(false);");
const APPLY: &str = script!(include_str!("../editor/library_place_apply.js"));

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    /// Exact project name in the original user-opened editor window.
    project: String,
    /// Exact project UUID from the successful creation.
    project_id: String,
    /// Optional selector. Even when omitted, only the creation window is eligible.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active schematic page UUID for placement and backup.
    page_id: String,
    /// Local verified parts.create_apply or parts.link_apply plan ID. Does not authorize another library edit.
    creation_plan_id: String,
    /// Optional verified parts.place_apply from this creation and window. Checks its
    /// page backup and exact post-placement library and content before a new placement.
    #[serde(
        default,
        deserialize_with = "previous::plan_id",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String", extend("pattern" = "^[0-9]{1,20}-[a-f0-9]{64}$"))]
    previous_placement_plan_id: Option<String>,
    /// Origin X, in 10 mil units. Whole and exact half steps only.
    x: f64,
    /// Origin Y, in 10 mil units. Whole and exact half steps only.
    y: f64,
    /// Counterclockwise page rotation in degrees.
    #[serde(default)]
    #[schemars(transform=crate::schema::quarter_turn)]
    rotation: u16,
    /// Mirror the rotated symbol horizontally about its origin.
    #[serde(default)]
    mirror: bool,
    /// Require an unchanged page revision from an earlier same-page observation.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_revision: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request from parts.place_preview. Placement never calls save.
    request: Preview,
    /// New single-use placement plan ID, not the creation plan ID.
    plan_id: String,
}

struct Snapshot {
    info: editor::Info,
    target: Target,
    tab: String,
    source: String,
    guard: String,
    revision: String,
    binding: Value,
    pins: Value,
    designator: String,
    part: Option<String>,
}

fn digest(v: &Value) -> String {
    sha256(v.to_string().as_bytes())
}

// For each pin in exact ASCII number order, keep only its original row index.
// This lets a later, differently ordered getter reproduce the original digest
// without retaining pin labels or positions in the operation record.
pub(super) fn pin_order_v1(pins: &[Value]) -> Vec<usize> {
    let mut order: Vec<_> = (0..pins.len()).collect();
    order.sort_unstable_by_key(|&index| pins[index]["number"].as_str());
    order
}

pub(crate) fn pin_order(intent: &Value) -> Result<Option<Vec<usize>>, Problem> {
    let Some(order) = intent.get("pin_order_v1") else {
        return Ok(None);
    };
    let rows = order.as_array().ok_or(INVALID_REPLY)?;
    if !(1..=128).contains(&rows.len()) || intent["terminal_count"] != rows.len() {
        return Err(INVALID_REPLY);
    }
    let mut seen = [false; 128];
    let mut indices = Vec::with_capacity(rows.len());
    for row in rows {
        let index = row
            .as_u64()
            .filter(|&n| n < rows.len() as u64)
            .ok_or(INVALID_REPLY)? as usize;
        if seen[index] {
            return Err(INVALID_REPLY);
        }
        seen[index] = true;
        indices.push(index);
    }
    Ok(Some(indices))
}

fn hash(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}
fn half(n: f64) -> bool {
    let v = n * 2.0;
    v.fract() == 0.0 && v >= i32::MIN as f64 && v <= i32::MAX as f64
}
const CREATION: Problem = Problem {
    code: "creation_unverified",
    message: "Use a verified local parts.create_apply or parts.link_apply receipt and intact page backup from the same project window. A link receipt must bind both original asset names. Do not rerun creation.",
};
const ASSET: Problem = Problem {
    code: "created_device_changed",
    message: "Project-only device references, definition or terminal evidence no longer match the creation receipt. Inspect the project library before placement.",
};
const POSITION: Problem = Problem {
    code: "position_unavailable",
    message: "The origin or pin sites are occupied, outside the supported grid, or cannot be proved isolated. Review the active page and select a clear location.",
};

impl Preview {
    fn validate(&self) -> Result<(), Problem> {
        if !half(self.x)
            || !half(self.y)
            || !matches!(self.rotation, 0 | 90 | 180 | 270)
            || self.expected_revision.as_deref().is_some_and(|h| !hash(h))
            || [&self.project, &self.project_id, &self.page_id]
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 512 || s.chars().any(char::is_control))
        {
            return Err(invalid(
                "Use exact project and page IDs, coordinates on the half grid within signed 32-bit doubled values, and a quarter turn.",
            ));
        }
        parse_plan(&self.creation_plan_id)?;
        if let Some(id) = &self.previous_placement_plan_id {
            parse_plan(id)?;
            if id == &self.creation_plan_id {
                return Err(previous::UNVERIFIED);
            }
        }
        Ok(())
    }

    pub(super) fn binding(&self, record: &Value) -> Result<Value, Problem> {
        let prior = &record["result"];
        if record["state"] != "verified"
            || record["backup_verified"] != true
            || record["recovery"]["revision_matches"] != true
            || prior["plan_id"] != self.creation_plan_id
            || prior["project_id"] != self.project_id
            || self
                .window_id
                .as_deref()
                .is_some_and(|id| prior["window_id"] != id)
        {
            return Err(CREATION);
        }
        let mut binding = json!({"name":prior["name"],"library_id":"project","device_id":prior["device_id"],
            "symbol_id":prior["symbol_id"],"footprint_id":prior["footprint_id"],
            "readback_sha256":prior["readback_sha256"],"terminal_count":prior["terminal_count"],
            "window_id":prior["window_id"]});
        let intent = &record["intent"];
        if super::library_create::consistent(intent, prior) {
            binding["layout_sha256"] = prior["layout_sha256"].clone();
            binding["definition_sha256"] = prior["definition_sha256"].clone();
        } else if super::library_link::consistent(intent, prior)
            && prior["symbol_name"].is_string()
            && prior["footprint_name"].is_string()
        {
            for key in [
                "operation",
                "symbol_name",
                "footprint_name",
                "assets_sha256",
                "mapping_sha256",
            ] {
                binding[key] = prior[key].clone();
            }
        } else {
            return Err(CREATION);
        }
        Ok(binding)
    }

    fn input(&self, binding: &Value) -> Value {
        let mut input = json!(self);
        input
            .as_object_mut()
            .unwrap()
            .extend(binding.as_object().unwrap().clone());
        input
    }

    async fn local_binding(&self) -> Outcome {
        let status: Status = serde_json::from_value(json!({"plan_id":self.creation_plan_id}))
            .map_err(|_| CREATION)?;
        let mut binding = self.binding(&status.run().await?)?;
        if let Some(id) = self.previous_placement_plan_id.as_deref() {
            let prior: Status =
                serde_json::from_value(json!({"plan_id":id})).map_err(|_| previous::UNVERIFIED)?;
            let record = prior.run().await.map_err(|_| previous::UNVERIFIED)?;
            self.bind_previous(&mut binding, &record)?;
        }
        Ok(binding)
    }

    async fn inspect(&self) -> Result<Snapshot, Problem> {
        self.validate()?;
        let binding = self.local_binding().await?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: Some(binding["window_id"].as_str().ok_or(CREATION)?.to_owned()),
        };
        let (info, mut reply) = editor::query(&target, PREVIEW, self.input(&binding)).await?;
        if let Some(issue) = reply["issue"].as_str() {
            return Err(match issue {
                "created_device_changed" => ASSET,
                "position_unavailable" => POSITION,
                _ => editor::CHANGED,
            });
        }
        let same_definition = if binding["operation"] == "link_project_device" {
            &reply["assets_sha256"] == previous::assets(&binding)
                && digest(&reply["layout"]) == binding["mapping_sha256"]
        } else {
            digest(&reply["layout"]) == binding["layout_sha256"]
                && digest(&reply["definition"]) == binding["definition_sha256"]
        };
        if !same_definition
            || binding["window_id"] != info.window_id()
            || &reply["readback_sha256"] != previous::readback(&binding)
            || self.previous_placement_plan_id.is_some()
                && reply["library_content_sha256"] != binding["previous_library_content_sha256"]
        {
            return Err(ASSET);
        }
        let designator = reply["definition"][0].as_str().ok_or(ASSET)?.to_owned();
        let part = reply["definition"][1].as_str().map(str::to_owned);
        let pins = self.project(&reply["layout"], &binding)?;
        if pins != reply["pins"] {
            return Err(ASSET);
        }
        let Value::String(source) = reply["source"].take() else {
            return Err(INVALID_REPLY);
        };
        let revision = document_revision(&source, &self.page_id, "SCH_PAGE")?;
        if self
            .expected_revision
            .as_ref()
            .is_some_and(|r| r != &revision)
        {
            return Err(STALE);
        }
        let guard = reply["guard"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID_REPLY)?
            .to_owned();
        let tab = reply["tab"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .ok_or(INVALID_REPLY)?
            .to_owned();
        Ok(Snapshot {
            info,
            target,
            tab,
            source,
            guard,
            revision,
            binding,
            pins,
            designator,
            part,
        })
    }

    fn plan(&self, s: &Snapshot, expires: u64) -> String {
        let key = json!([
            "parts.place_apply",
            crate::VERSION,
            self,
            s.info,
            s.tab,
            s.revision,
            s.binding,
            s.pins,
            expires
        ]);
        crate::desktop::plan(expires, digest(&key))
    }
}

impl Action for Preview {
    async fn run(self) -> Outcome {
        let s = self.inspect().await?;
        let expires = epoch()? + VALID_SECONDS;
        let mut out = json!({"editor":s.info,"page_id":self.page_id,"revision":s.revision,"request":self,
            "plan_id":self.plan(&s,expires),"expires_unix":expires,"applied":false,
            "device":s.binding,"designator_template":s.designator,"supplier_part":s.part,
            "pins":s.pins,"units":{"xy":"10 mil","rotation":"deg"},
            "effects":"Places one existing project-library device on the active page. No explicit save, library edit, wiring or clearance check."});
        if let Some(id) = self.previous_placement_plan_id {
            out["previous_placement_plan_id"] = json!(id);
        }
        Ok(out)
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
        let mut input = r.input(&s.binding);
        input["tab"] = json!(s.tab);
        input["guard"] = json!(s.guard);
        input["version"] = json!(s.info.editor_version);
        input["expires"] = json!(expires);
        input["pins"] = s.pins.clone();
        // The live inventory read can take time. Recheck both local receipts
        // and their backups before claiming a fresh single-use placement.
        if r.previous_placement_plan_id.is_some() && r.local_binding().await? != s.binding {
            return Err(STALE);
        }
        check_expiry(&self.plan_id)?;
        let intent = self.intent(&s, epoch()?);
        lease.begin(&s.source, intent.clone())?;
        let reply = editor::invoke_bound(&s.target, APPLY, input, Some(&s.info)).await;
        let result = self.receipt(&intent, reply.map(|(_, v)| v).unwrap_or(Value::Null));
        lease.finish(&result)?;
        if result["state"] == "rejected" {
            return Err(STALE);
        }
        Ok(result)
    }
}
