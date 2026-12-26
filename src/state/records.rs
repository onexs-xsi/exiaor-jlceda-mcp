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

// PCB comparison adds exactly three flags. No text or source fragments
// are permitted in this nested field.
fn pcb_delta(value: &Value) -> bool {
    value.as_object().is_some_and(|o| {
        o.len() == 3
            && [
                "initialized_unassigned_net",
                "removed_unused_unassigned_net",
                "sequential_tickets",
            ]
            .iter()
            .all(|&key| value[key].is_boolean())
            && !(value["initialized_unassigned_net"] == true
                && value["removed_unused_unassigned_net"] == true)
    })
}

fn metadata(dir: &Path, file: &str) -> Result<Option<Value>, Problem> {
    let Some(raw) = storage::read(&dir.join(file), MAX_METADATA)? else {
        return Ok(None);
    };
    let value: Value = serde_json::from_slice(&raw).map_err(|_| CORRUPT)?;
    // Keep receipts metadata-only even when a manually changed file has a
    // syntactically valid JSON payload. Never surface embedded source objects.
    if !value.as_object().is_some_and(|obj| {
        obj.iter().all(|(key, v)| {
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
                                Some("add_page" | "rename_page")
                            )
                            && intent["save"] == false
                    }
                    None => !matches!(
                        intent["operation"].as_str(),
                        Some("add_page" | "rename_page")
                    ),
                }
        }
    };
    target
        && text(&intent["project_id"])
        && text(&intent["operation"])
        && intent["time_unix"].is_u64()
        && intent["save"].is_boolean()
        && digest(&intent["revision"])
        && digest(&intent["backup_sha256"])
}

fn confirmed(intent: &Value, result: &Value) -> bool {
    if result["verified"] != true {
        return false;
    }
    if intent["schematic_id"].is_string() {
        let adding = intent["operation"] == "add_page";
        return text(&result["target_page_id"])
            && text(&result["name"])
            && (result["target_page_id"] != intent["page_id"]) == adding
            && result["opened_new_tab"] == adding;
    }
    result["saved"] == intent["save"]
        && (intent["document_type"] != "pcb"
            || (result["applied"] == true && text(&result["primitive_id"])))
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
        || result["before_revision"] != intent["revision"]
        || result["page_id"] != intent["page_id"]
        || result["pcb_id"] != intent["pcb_id"]
        || result["schematic_id"] != intent["schematic_id"]
    {
        return "corrupt";
    }
    let sheet = intent["schematic_id"].is_string();
    let pcb = intent["document_type"] == "pcb";
    match result["state"].as_str() {
        Some("verified") if confirmed(intent, result) => "verified",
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
                && (!pcb || result["applied"] == true) =>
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
        "partial" => "Inspect project.documents and the returned page ID before further edits.",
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
    let (key, kind) = if intent["document_type"] == "pcb" {
        ("pcb_id", "PCB")
    } else {
        ("page_id", "SCH_PAGE")
    };
    let revision = std::str::from_utf8(&bytes).ok().and_then(|source| {
        crate::edit::document_revision(source, intent[key].as_str()?, kind).ok()
    });
    Ok((
        "verified",
        Some(revision.is_some_and(|hash| intent["revision"] == hash)),
    ))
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
    let result = if state == "corrupt" {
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
        "intent":intent,"result":result,"state":state,"recovery":recovery(state,backup,revision_matches)}),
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
                let backup_present = matches!(check(&dir.join("before.txt"), false), Ok(true));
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
