//! Read immutable local metadata. Only a single-ID status call reads backup bytes.
use super::*;
use crate::paging::Paging;

const CORRUPT: Problem = Problem {
    code: "invalid_record",
    message: "An operation record is incomplete or inconsistent. Check the local record and the live document before further edits.",
};

// Native intents and results contain only metadata. A full desktop source is
// already bounded by editor::invoke_bound's reply size.
const MAX_METADATA: u64 = 64 * 1024;
const MAX_SOURCE: u64 = 16 * 1024 * 1024;

// Apply the same bounded metadata schema as the PCB writer; source paths
// and geometry are never receipt fields.
fn pcb_delta(value: &Value) -> bool {
    crate::pcb::write::checked_delta(value).is_some()
}

fn metadata(dir: &Path, file: &str) -> Result<Option<Value>, Problem> {
    let Some(raw) = storage::read(&dir.join(file), MAX_METADATA)? else {
        return Ok(None);
    };
    let value = crate::json_input::parse(&raw).ok_or(CORRUPT)?;
    // Keep receipts metadata-only even when a manually changed file has a
    // syntactically valid JSON payload. Never surface embedded source objects.
    if !value.as_object().is_some_and(|obj| {
        obj.iter().all(|(key, v)| {
            if matches!(key.as_str(), "previous_order" | "requested_order") && !v.is_null() {
                return file == "intent.json"
                    && value["operation"] == "reorder_pages"
                    && page_ids(v);
            }
            if key == "eco_manifest" {
                return file == "intent.json" && crate::board_compare::eco::evidence::valid(&value);
            }
            if key == "pin_order_v1" {
                return file == "intent.json"
                    && value["operation"] == "place_project_device"
                    && digest(&value["pins_sha256"])
                    && matches!(crate::parts::library_place::pin_order(&value), Ok(Some(_)));
            }
            if key == "pcb_manifest" {
                return file == "intent.json"
                    && value["document_type"] == "pcb"
                    && text(&value["pcb_id"])
                    && super::pcb_evidence::valid(v, &value["operation"]);
            }
            if key == "item_manifest" {
                return file == "intent.json"
                    && !value["document_type"].is_string()
                    && value["operation"]
                        .as_str()
                        .is_some_and(|op| super::observations::valid(v, op));
            }
            if key == "removal_manifest" {
                return file == "intent.json"
                    && value.get("document_type").is_none()
                    && value.get("schematic_id").is_none()
                    && super::removal::valid(v, &value["operation"]);
            }
            if key == "replacement_manifest" {
                return file == "intent.json"
                    && value.get("document_type").is_none()
                    && value["operation"] == "replace_part"
                    && value["save"] == true
                    && digest(&value["window_id"])
                    && text(&value["tab_id"])
                    && super::replacement::valid(v);
            }
            if key == "primitive_ids" {
                return file == "result.json"
                    && value["operation"] == "add_graphics"
                    && created_graphics(&value);
            }
            if key == "replacement_steps" {
                return file == "result.json"
                    && value["operation"] == "replace_parts"
                    && crate::edit::valid_batch(&value);
            }
            if key == "related_pages" {
                return file == "intent.json"
                    && value["operation"] == "save_pages"
                    && related_pages(&value);
            }
            if key == "source_delta" && !v.is_null() {
                return file == "result.json" && text(&value["pcb_id"]) && pcb_delta(v);
            }
            v.is_null()
                || v.is_boolean()
                || v.is_number()
                || v.as_str().is_some_and(|s| s.len() <= 2048)
        })
    }) {
        return Err(CORRUPT);
    }
    Ok(Some(value))
}

fn text(v: &Value) -> bool {
    v.as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control))
}

fn digest(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    })
}

fn page_ids(value: &Value) -> bool {
    value.as_array().is_some_and(|a| {
        let mut seen = std::collections::HashSet::new();
        (2..=256).contains(&a.len())
            && a.iter().all(|v| {
                v.as_str().is_some_and(|id| {
                    !id.is_empty()
                        && id.len() <= 96
                        && id
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
                        && seen.insert(id)
                })
            })
    })
}

fn created_graphics(result: &Value) -> bool {
    let Some(ids) = result["primitive_ids"].as_array() else {
        return false;
    };
    let Some(count) = result["planned_steps"]
        .as_u64()
        .filter(|n| (1..=32).contains(n))
    else {
        return false;
    };
    ids.len() <= count as usize
        && result["confirmed_steps"] == ids.len()
        && ids
            .iter()
            .enumerate()
            .all(|(i, id)| text(id) && !ids[..i].contains(id))
        && ids.first().unwrap_or(&Value::Null) == &result["primitive_id"]
        && (result["verified"] != true || ids.len() == count as usize)
}

fn related_pages(intent: &Value) -> bool {
    let Some(rows) = intent["related_pages"].as_array() else {
        return false;
    };
    let mut ids = std::collections::HashSet::from([&intent["page_id"]]);
    let mut tabs = std::collections::HashSet::from([&intent["tab_id"]]);
    (1..=11).contains(&rows.len())
        && rows.iter().all(|p| {
            p.as_object().is_some_and(|m| m.len() == 4)
                && text(&p["id"])
                && text(&p["tab_id"])
                && digest(&p["revision"])
                && digest(&p["backup_sha256"])
                && ids.insert(&p["id"])
                && tabs.insert(&p["tab_id"])
        })
}

fn matching_order(intent: &Value) -> bool {
    let before = &intent["previous_order"];
    let wanted = &intent["requested_order"];
    if intent["operation"] != "reorder_pages" {
        return before.is_null() && wanted.is_null();
    }
    if !page_ids(before) || !page_ids(wanted) || before == wanted {
        return false;
    }
    let before = before.as_array().unwrap();
    let wanted = wanted.as_array().unwrap();
    before.len() == wanted.len()
        && before.contains(&intent["page_id"])
        && wanted.iter().all(|id| before.contains(id))
}

fn save_only(intent: &Value) -> bool {
    matches!(
        intent["operation"].as_str(),
        Some("save_active" | "save_close" | "save_reopen")
    )
}

fn valid_intent(intent: &Value) -> bool {
    let target = match intent.get("document_type") {
        Some(tag) => {
            tag == "pcb"
                && text(&intent["pcb_id"])
                && intent.get("page_id").is_none()
                && intent.get("schematic_id").is_none()
        }
        None => {
            text(&intent["page_id"])
                && intent.get("pcb_id").is_none()
                && match intent.get("schematic_id") {
                    Some(parent) => {
                        text(parent)
                            && digest(&intent["inventory_sha256"])
                            && matches!(
                                intent["operation"].as_str(),
                                Some("add_page" | "rename_page" | "reorder_pages")
                            )
                            && intent["save"] == false
                    }
                    None => !matches!(
                        intent["operation"].as_str(),
                        Some("add_page" | "rename_page" | "reorder_pages")
                    ),
                }
        }
    };
    target
        && (intent["operation"] != crate::board_compare::eco::evidence::OP
            || crate::board_compare::eco::evidence::valid(intent))
        && (!crate::structure::is_operation(intent) || crate::structure::valid_intent(intent))
        && matching_order(intent)
        && (intent["operation"] != "replace_parts"
            || (intent["save"] == true
                && text(&intent["page_id"])
                && text(&intent["tab_id"])
                && digest(&intent["window_id"])
                && intent.get("document_type").is_none()
                && intent.get("schematic_id").is_none()))
        && intent
            .get("save_schematic_id")
            .is_none_or(|p| intent["operation"] == "save_pages" && text(p))
        && (intent["operation"] != "save_pages"
            || intent["save"] == true
                && digest(&intent["scope_id"])
                && digest(&intent["window_id"])
                && text(&intent["tab_id"])
                && text(&intent["page_id"])
                && related_pages(intent))
        && (!save_only(intent)
            || (intent["save"] == true
                && digest(&intent["scope_id"])
                && digest(&intent["window_id"])
                && text(&intent["tab_id"])))
        && text(&intent["project_id"])
        && text(&intent["operation"])
        && intent["time_unix"].is_u64()
        && intent["save"].is_boolean()
        && digest(&intent["revision"])
        && digest(&intent["backup_sha256"])
}

// Keep a legacy receipt readable without treating omitted observations as
// proof. A contradictory response is handled separately as corrupt.
fn missing_save_evidence(intent: &Value, result: &Value) -> Option<&'static str> {
    if result["state"] != "verified" {
        return None;
    }
    let fields: &[&str] = if intent["operation"] == "save_pages" {
        &[
            "dispatched",
            "transport_error",
            "active_restored",
            "verified_pages",
        ]
    } else if save_only(intent) {
        &[
            "active_tab_after",
            "source_verified_before_close",
            "closed",
            "reopened",
        ]
    } else {
        return None;
    };
    fields
        .iter()
        .copied()
        .chain([
            "verified",
            "host_accepted",
            "saved",
            "after_revision",
            "phase",
            "scope_id",
            "independent_persistence_verified",
        ])
        .find(|key| result.get(*key).is_none())
}

// Newly recorded PCB operations bind the original object and any optional
// net side effect. Older entries have no manifest and retain their own scope.
fn confirmed_pcb(intent: &Value, result: &Value) -> bool {
    if result["applied"] != true || !text(&result["primitive_id"]) {
        return false;
    }
    let Some(manifest) = intent.get("pcb_manifest") else {
        return true;
    };
    let delta = &result["source_delta"];
    if result["accepted"] != true
        || result["phase"] != "complete"
        || !digest(&result["after_revision"])
        || !pcb_delta(delta)
        || manifest
            .get("target_id")
            .is_some_and(|id| id != &result["primitive_id"])
        || matches!(
            intent["operation"].as_str(),
            Some("add_graphic_line" | "add_graphic_arc")
        ) != delta.get("graphic_primitive").is_some()
        || (intent["operation"] == "rebuild_pour") != delta.get("rebuilt_fill").is_some()
    {
        return false;
    }
    let effect = manifest["net_effect"].as_str();
    if let Some(name) = delta.get("created_named_net").and_then(Value::as_str) {
        return effect == Some("create_named") && manifest["net_sha256"] == sha256(name.as_bytes());
    }
    if let Some(name) = delta
        .get("removed_unused_named_net")
        .and_then(Value::as_str)
    {
        return effect == Some("remove_unused_named")
            && manifest["net_sha256"] == sha256(name.as_bytes());
    }
    effect != Some("create_named")
        && (delta["initialized_unassigned_net"] != true || effect == Some("create_unassigned"))
        && (delta["removed_unused_unassigned_net"] != true
            || effect == Some("remove_unused_unassigned"))
}

fn confirmed(intent: &Value, result: &Value) -> bool {
    if result["verified"] != true {
        return false;
    }
    if intent["operation"] == "create_project_device" {
        return crate::parts::library_create::consistent(intent, result);
    }
    if intent["operation"] == "link_project_device" {
        return crate::parts::library_link::consistent(intent, result);
    }
    if intent["operation"] == "place_project_device" {
        return crate::parts::library_place::consistent(intent, result);
    }
    if intent["operation"] == crate::board_compare::eco::evidence::OP {
        return crate::board_compare::eco::evidence::confirmed(intent, result);
    }
    if crate::structure::is_operation(intent) {
        return crate::structure::consistent(intent, result);
    }
    if intent["schematic_id"].is_string() {
        let adding = intent["operation"] == "add_page";
        if intent["operation"] == "reorder_pages" {
            let Some(order) = intent["requested_order"].as_array() else {
                return false;
            };
            if result["ordered_pages"] != order.len()
                || result["order_sha256"]
                    != sha256(intent["requested_order"].to_string().as_bytes())
            {
                return false;
            }
        }
        return text(&result["target_page_id"])
            && text(&result["name"])
            && (result["target_page_id"] != intent["page_id"]) == adding
            && result["opened_new_tab"] == adding;
    }
    if intent["operation"] == "save_pages" {
        let n = intent["related_pages"].as_array().map_or(0, Vec::len) + 1;
        return result["dispatched"] == true
            && result["transport_error"].is_null()
            && result["transport_stage"].is_null()
            && result["saved"] == true
            && result["host_accepted"] == true
            && result["phase"] == "complete"
            && result["scope_id"] == intent["scope_id"]
            && result["after_revision"] == intent["revision"]
            && result["independent_persistence_verified"] == false
            && result["verified_pages"] == n
            && result["active_restored"] == true;
    }
    if intent["operation"] == "add_graphics" && !created_graphics(result) {
        return false;
    }
    if save_only(intent) {
        let reopen = intent["operation"] == "save_reopen";
        let close = reopen || intent["operation"] == "save_close";
        return result["saved"] == true
            && result["host_accepted"] == true
            && result["closed"] == close
            && result["reopened"] == reopen
            && match intent["operation"].as_str() {
                Some("save_active") => result["active_tab_after"] == intent["tab_id"],
                Some("save_close") => result["active_tab_after"].is_null(),
                Some("save_reopen") => text(&result["active_tab_after"]),
                _ => false,
            }
            && result["phase"] == "complete"
            && result["scope_id"] == intent["scope_id"]
            && result["source_verified_before_close"] == true
            && result["after_revision"] == intent["revision"]
            && result["independent_persistence_verified"] == false;
    }
    result["saved"] == intent["save"]
        && (intent["document_type"] != "pcb" || confirmed_pcb(intent, result))
}

fn result_state(id: &str, intent: &Value, result: &Value) -> &'static str {
    if !valid_intent(intent) {
        return "corrupt";
    }
    if result.is_null() {
        return "pending_or_unknown";
    }
    if result["plan_id"] != id
        || result["operation"] != intent["operation"]
        || (intent["operation"] == crate::board_compare::native::OP
            && !crate::board_compare::native::consistent(intent, result))
        || (intent["operation"] == "replace_parts" && !crate::edit::valid_batch(result))
        || result["before_revision"] != intent["revision"]
        || result["page_id"] != intent["page_id"]
        || result["pcb_id"] != intent["pcb_id"]
        || result["schematic_id"] != intent["schematic_id"]
    {
        return "corrupt";
    }
    // A failed transport never supplies trusted script flags. Older lost
    // replies used host_accepted=false even though no host answer was known.
    if intent["operation"] == "save_pages"
        && !result["transport_stage"].is_null()
        && (!matches!(
            result["transport_stage"].as_str(),
            Some("not_attempted" | "no_confirmed_reply" | "reply_unbound")
        ) || !text(&result["transport_error"])
            || result["state"] != "unknown"
            || !result["dispatched"].is_null()
            || !result["host_accepted"].is_null()
            || !result["saved"].is_null()
            || !result["verified_pages"].is_null()
            || !result["active_restored"].is_null()
            || !result["after_revision"].is_null())
    {
        return "corrupt";
    }
    if intent["operation"] == "save_pages"
        && (result["saved"] == true
            && (result["dispatched"] == false
                || result["host_accepted"] == false
                || !result["transport_error"].is_null())
            || result["host_accepted"] == true && result["saved"] != true
            || !result["transport_error"].is_null() && result["state"] != "unknown"
            || result["state"] == "save_failed" && result["dispatched"] != true
            || result["state"] == "rejected" && result["dispatched"] != false)
    {
        return "corrupt";
    }
    let sheet = intent["schematic_id"].is_string();
    let pcb = intent["document_type"] == "pcb";
    match result["state"].as_str() {
        Some("verified") if missing_save_evidence(intent, result).is_some() => "unknown",
        Some("verified") if confirmed(intent, result) => "verified",
        Some("partial")
            if crate::structure::is_operation(intent)
                && crate::structure::consistent(intent, result) =>
        {
            "partial"
        }
        Some("partial")
            if sheet
                && intent["operation"] == "add_page"
                && result["verified"] == false
                && text(&result["target_page_id"])
                && result["target_page_id"] != intent["page_id"] =>
        {
            "partial"
        }
        Some("rejected")
            if result["applied"] != true
                && result["saved"] != true
                && result["verified"] != true =>
        {
            "rejected"
        }
        Some("save_failed")
            if !sheet
                && result["verified"] != true
                && intent["save"] == true
                && result["saved"] == false
                && (!pcb || save_only(intent) || result["applied"] == true) =>
        {
            "save_failed"
        }
        Some("unknown") if result["verified"] != true => "unknown",
        _ => "corrupt",
    }
}

fn cancellation(dir: &Path, id: &str) -> Result<Option<Value>, Problem> {
    let Some(row) = metadata(dir, "cancel.json")? else {
        return Ok(None);
    };
    let expiry = parse_plan(id)?;
    if row["plan_id"] != id
        || row["state"] != "cancelled"
        || row["expires_unix"] != expiry
        || row["time_unix"].as_u64().is_none_or(|s| s >= expiry)
        || row["scope"] != "local_desktop_plan_id"
        || row["project_verified"] != false
        || check(&dir.join("intent.json"), false)?
        || check(&dir.join("result.json"), false)?
        || check(&dir.join("before.txt"), false)?
    {
        return Err(CORRUPT);
    }
    Ok(Some(row))
}

fn recovery(state: &str, backup: &str, revision_matches: Option<bool>) -> Value {
    let advice = match state {
        "cancelled" => "A local ID reservation blocked dispatch. No project was authenticated.",
        "verified" => {
            "The recorded host readback succeeded at execution time. Re-read the live document to check its current state."
        }
        "rejected" => {
            "The recorded host check rejected the change. Start a fresh preview if still needed."
        }
        "partial" => "Inspect project.documents and the returned target ID before further edits.",
        "save_failed" => "Check the current edits and native save state in the original window.",
        "corrupt" => {
            "Inconsistent local metadata. Check the original document and operation directory."
        }
        _ => {
            "The effect is uncertain or still in progress. Inspect the original window and document first."
        }
    };
    json!({"backup":backup,"revision_matches":revision_matches,"advice":advice,
        "host_checked":false,"automatic_retry":false,"restored":false})
}

fn check_backup(dir: &Path, intent: &Value) -> Result<(&'static str, Option<bool>), Problem> {
    let Some(bytes) = storage::read(&dir.join("before.txt"), MAX_SOURCE)? else {
        return Ok(("missing", None));
    };
    if !digest(&intent["backup_sha256"]) {
        return Ok(("unconfirmed", None));
    }
    if intent["backup_sha256"] != sha256(&bytes) {
        return Ok(("mismatch", Some(false)));
    }
    if intent["operation"] == "save_pages" {
        if !related_pages(intent) {
            return Ok(("unconfirmed", None));
        }
        for (i, row) in intent["related_pages"]
            .as_array()
            .ok_or(CORRUPT)?
            .iter()
            .enumerate()
        {
            let Some(bytes) = storage::read(&dir.join(format!("related-{i}.txt")), MAX_SOURCE)?
            else {
                return Ok(("missing", None));
            };
            let revision = std::str::from_utf8(&bytes).ok().and_then(|s| {
                crate::edit::document_revision(s, row["id"].as_str()?, "SCH_PAGE").ok()
            });
            if row["backup_sha256"] != sha256(&bytes)
                || revision.as_deref() != row["revision"].as_str()
            {
                return Ok(("mismatch", Some(false)));
            }
        }
    }
    Ok(("verified", Some(revision_matches(&bytes, intent))))
}

fn revision_matches(bytes: &[u8], intent: &Value) -> bool {
    let (key, kind) = if intent["document_type"] == "pcb" {
        ("pcb_id", "PCB")
    } else {
        ("page_id", "SCH_PAGE")
    };
    std::str::from_utf8(bytes)
        .ok()
        .and_then(|source| crate::edit::document_revision(source, intent[key].as_str()?, kind).ok())
        .is_some_and(|hash| intent["revision"] == hash)
}

// Recheck compares the exact bytes it verified. The earlier status call
// deliberately returns no source, so do not trust a later read on its own.
pub(super) fn verified_source(dir: &Path, intent: &Value) -> Result<String, Problem> {
    let bytes = storage::read(&dir.join("before.txt"), MAX_SOURCE)?.ok_or(CORRUPT)?;
    if intent["backup_sha256"] != sha256(&bytes) || !revision_matches(&bytes, intent) {
        return Err(CORRUPT);
    }
    String::from_utf8(bytes).map_err(|_| CORRUPT)
}

pub(super) fn status(base: &Path, id: &str) -> Outcome {
    parse_plan(id)?;
    let dir = base.join(id);
    if !check(&dir, true)? {
        return Err(Problem {
            code: "no_record",
            message: "No local operation record for this plan ID. Check the server's state directory.",
        });
    }
    if let Some(cancelled) = cancellation(&dir, id)? {
        return Ok(
            json!({"plan_id":id,"record":dir,"intent":null,"result":cancelled,
            "state":"cancelled","backup_verified":false,"recovery":recovery("cancelled","not_applicable",None)}),
        );
    }
    let intent = metadata(&dir, "intent.json")?.unwrap_or(Value::Null);
    let result = metadata(&dir, "result.json")?.unwrap_or(Value::Null);
    let state = if intent.is_null() && result.is_null() {
        "pending_or_unknown"
    } else {
        result_state(id, &intent, &result)
    };
    let (backup, revision_matches) = check_backup(&dir, &intent)?;
    // Never echo untrusted or contradictory receipt fields as a successful
    // outcome. The record still exists and remains single-use.
    let mut advice = recovery(state, backup, revision_matches);
    let missing = if state == "unknown" {
        missing_save_evidence(&intent, &result)
    } else {
        None
    };
    if let Some(field) = missing {
        advice["missing_save_field"] = json!(field);
    }
    let result = if state == "corrupt" || missing.is_some() {
        Value::Null
    } else {
        result
    };
    let intent = if valid_intent(&intent) {
        intent
    } else {
        Value::Null
    };
    Ok(
        json!({"plan_id":id,"record":dir,"backup_verified":backup=="verified",
        "intent":intent,"result":result,"state":state,"recovery":advice}),
    )
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct History {
    /// Exact, case-sensitive project UUID. Only records with a matching local
    /// intent are attributable. Check ID-only cancellations with operation.status.
    /// Newest starts first. Results are local metadata, not live editor checks.
    project_id: String,
    #[serde(flatten)]
    pub(super) paging: Paging,
}

impl History {
    pub(super) fn read(&self, base: &Path) -> Outcome {
        self.paging.check()?;
        if self.project_id.trim().is_empty() {
            return Err(Problem {
                code: "invalid_args",
                message: "Provide the exact project_id from project.documents.",
            });
        }
        let mut incomplete = false;
        let mut rows = Vec::new();
        if check(base, true)? {
            for entry in fs::read_dir(base).map_err(|_| IO_ERROR)? {
                let Ok(entry) = entry else {
                    incomplete = true;
                    continue;
                };
                let Some(id) = entry.file_name().to_str().map(str::to_owned) else {
                    continue;
                };
                if parse_plan(&id).is_err() {
                    continue;
                }
                let dir = entry.path();
                if !matches!(check(&dir, true), Ok(true)) {
                    incomplete = true;
                    continue;
                }
                let Ok(Some(intent)) = metadata(&dir, "intent.json") else {
                    if !matches!(cancellation(&dir, &id), Ok(Some(_))) {
                        incomplete = true;
                    }
                    continue;
                };
                if !text(&intent["project_id"]) {
                    incomplete = true;
                    continue;
                }
                if intent["project_id"] != self.project_id {
                    continue;
                }
                let backup_present = matches!(check(&dir.join("before.txt"), false), Ok(true))
                    && (intent["operation"] != "save_pages"
                        || related_pages(&intent)
                            && intent["related_pages"].as_array().is_some_and(|pages| {
                                (0..pages.len()).all(|i| {
                                    matches!(
                                        check(&dir.join(format!("related-{i}.txt")), false),
                                        Ok(true)
                                    )
                                })
                            }));
                incomplete |= !backup_present;
                let result = metadata(&dir, "result.json");
                let (state, receipt) = match result {
                    Ok(result) if matches!(check(&dir.join("cancel.json"), false), Ok(false)) => {
                        let receipt = result.unwrap_or(Value::Null);
                        (result_state(&id, &intent, &receipt), receipt)
                    }
                    _ => ("corrupt", Value::Null),
                };
                let time = intent["time_unix"].as_u64();
                let mut row = json!({"plan_id":id,"time_unix":time,"state":state,
                    "verified":state=="verified","backup_present":backup_present});
                if state == "corrupt" {
                    incomplete = true;
                } else {
                    row["operation"] = intent["operation"].clone();
                    row["page_id"] = intent["page_id"].clone();
                    row["pcb_id"] = intent["pcb_id"].clone();
                    if text(&receipt["target_page_id"]) {
                        row["target_page_id"] = receipt["target_page_id"].clone();
                    }
                }
                rows.push((time, id, row));
            }
        }
        rows.sort_unstable_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
        let items: Vec<_> = rows.into_iter().map(|(_, _, row)| row).collect();
        let mut result = self.paging.rows(&items);
        result["project_id"] = json!(self.project_id);
        result["incomplete"] = json!(incomplete);
        Ok(result)
    }
}

impl Action for History {
    async fn run(self) -> Outcome {
        self.read(&root()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_placement_intents_may_store_a_bounded_pin_permutation() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let mut row = json!({"operation":"place_project_device","terminal_count":3,
            "pins_sha256":sha256(b"pins"),"pin_order_v1":[0,2,1]});
        let put = |file: &str, data: &Value| {
            std::fs::write(dir.join(file), serde_json::to_vec(data).unwrap()).unwrap();
            metadata(dir, file)
        };
        assert_eq!(put("intent.json", &row).unwrap().as_ref(), Some(&row));
        assert!(put("result.json", &row).is_err());
        row["operation"] = json!("add_page");
        assert!(put("intent.json", &row).is_err());
        row["operation"] = json!("place_project_device");
        row["pin_order_v1"] = json!([0, 0, 2]);
        assert!(put("intent.json", &row).is_err());
    }

    #[test]
    fn pcb_receipts_bind_the_original_id_and_reported_network_effect() {
        let mut intent = json!({"operation":"remove","pcb_manifest":{"record_type":"VIA","target_id":"v",
            "net_effect":"remove_unused_named","net_sha256":sha256(b"SIG")}});
        let mut result = json!({"applied":true,"accepted":true,"primitive_id":"v","phase":"complete",
            "after_revision":"0".repeat(64),"source_delta":{"sequential_tickets":true,
            "initialized_unassigned_net":false,"removed_unused_unassigned_net":false,"removed_unused_named_net":"SIG"}});
        assert!(confirmed_pcb(&intent, &result));
        result["primitive_id"] = json!("different");
        assert!(!confirmed_pcb(&intent, &result));
        result["primitive_id"] = json!("v");
        result["source_delta"]["removed_unused_named_net"] = json!("OTHER");
        assert!(!confirmed_pcb(&intent, &result));
        result["source_delta"]
            .as_object_mut()
            .unwrap()
            .remove("removed_unused_named_net");
        assert!(confirmed_pcb(&intent, &result)); // A last via may leave its network intact.
        intent["pcb_manifest"]["net_effect"] = json!("create_named");
        assert!(!confirmed_pcb(&intent, &result));
    }

    fn group() -> (Value, Value) {
        let digest = "a".repeat(64);
        let intent = json!({"operation":"save_pages","time_unix":1,"project_id":"P","save":true,
            "page_id":"A","scope_id":digest,"tab_id":"main","revision":digest,
            "backup_sha256":digest,"window_id":digest,
            "related_pages":[{"id":"B","tab_id":"sibling","revision":digest,"backup_sha256":digest}]});
        let result = json!({"state":"verified","operation":"save_pages","page_id":"A","phase":"complete",
            "plan_id":"plan","scope_id":digest,"before_revision":digest,"after_revision":digest,
            "verified":true,"host_accepted":true,"saved":true,"dispatched":true,"transport_error":null,
            "active_restored":true,"independent_persistence_verified":false,"verified_pages":2});
        (intent, result)
    }

    #[test]
    fn group_save_requires_both_transport_and_host_evidence() {
        let (mut intent, result) = group();
        // Older intents lack the parent UUID, but can still identify their receipt.
        assert_eq!(result_state("plan", &intent, &result), "verified");
        intent["save_schematic_id"] = json!("S");
        assert_eq!(result_state("plan", &intent, &result), "verified");
        for (key, value) in [
            ("transport_error", json!("cli_timeout")),
            ("transport_stage", json!("reply_unbound")),
            ("dispatched", json!(false)),
            ("verified_pages", json!(1)),
            ("active_restored", json!(false)),
            ("host_accepted", json!(false)),
            ("independent_persistence_verified", json!(true)),
            ("scope_id", json!("different")),
            ("after_revision", json!("different")),
        ] {
            let mut changed = result.clone();
            changed[key] = value;
            assert_eq!(result_state("plan", &intent, &changed), "corrupt", "{key}");
        }
        for key in [
            "dispatched",
            "transport_error",
            "host_accepted",
            "active_restored",
            "verified_pages",
        ] {
            let mut older = result.clone();
            older.as_object_mut().unwrap().remove(key);
            assert_eq!(result_state("plan", &intent, &older), "unknown");
            assert_eq!(missing_save_evidence(&intent, &older), Some(key));
        }
        let mut unknown = result;
        unknown["verified"] = json!(false);
        unknown["state"] = json!("unknown");
        unknown["phase"] = json!("readback");
        unknown["active_restored"] = Value::Null;
        unknown["verified_pages"] = Value::Null;
        assert_eq!(result_state("plan", &intent, &unknown), "unknown");
    }

    #[test]
    fn transport_stage_is_never_host_evidence() {
        let (intent, mut receipt) = group();
        for k in [
            "active_restored",
            "after_revision",
            "verified_pages",
            "saved",
            "dispatched",
            "host_accepted",
        ] {
            receipt[k] = Value::Null;
        }
        receipt["state"] = json!("unknown");
        receipt["phase"] = Value::Null;
        receipt["verified"] = json!(false);
        receipt["transport_error"] = json!("target_mismatch");
        for stage in ["reply_unbound", "no_confirmed_reply", "not_attempted"] {
            receipt["transport_stage"] = json!(stage);
            assert_eq!(result_state("plan", &intent, &receipt), "unknown");
            for key in ["saved", "host_accepted", "active_restored", "dispatched"] {
                let mut forged = receipt.clone();
                forged[key] = json!(true);
                assert_eq!(result_state("plan", &intent, &forged), "corrupt");
            }
        }
        receipt["transport_stage"] = json!("foreign");
        assert_eq!(result_state("plan", &intent, &receipt), "corrupt");
    }

    #[test]
    fn single_document_save_requires_the_tab_evidence_for_the_selected_action() {
        let (mut intent, mut receipt) = group();
        intent.as_object_mut().unwrap().remove("related_pages");
        let fields = receipt.as_object_mut().unwrap();
        for key in [
            "verified_pages",
            "dispatched",
            "transport_error",
            "active_restored",
        ] {
            fields.remove(key);
        }
        receipt["source_verified_before_close"] = json!(true);
        for (op, closed, reopened, tab) in [
            ("save_active", false, false, json!("main")),
            ("save_close", true, false, Value::Null),
            ("save_reopen", true, true, json!("new")),
        ] {
            intent["operation"] = json!(op);
            receipt["operation"] = json!(op);
            receipt["closed"] = json!(closed);
            receipt["reopened"] = json!(reopened);
            receipt["active_tab_after"] = tab;
            assert_eq!(result_state("plan", &intent, &receipt), "verified");
            receipt["active_tab_after"] = if reopened {
                Value::Null
            } else {
                json!("different")
            };
            assert_eq!(result_state("plan", &intent, &receipt), "corrupt");
            receipt.as_object_mut().unwrap().remove("active_tab_after");
            assert_eq!(result_state("plan", &intent, &receipt), "unknown");
        }
    }
}
