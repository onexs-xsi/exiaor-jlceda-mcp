//! Operation records contain identifiers and fingerprints, never a document body.
use super::{Apply, Snapshot, continuation, digest, document_revision, hash};
use crate::parts::library::identifier;
use serde_json::{Value, json};

const OP: &str = "create_project_device";
const IDS: [&str; 3] = ["symbol_id", "footprint_id", "device_id"];
const PHASES: &[&str] = &[
    "prepare",
    "create_symbol",
    "inspect_symbol",
    "write_symbol",
    "save_symbol",
    "verify_symbol",
    "create_footprint",
    "inspect_footprint",
    "write_footprint",
    "save_footprint",
    "verify_footprint",
    "bind_device",
    "verify_device",
    "verify_anchor",
    "complete",
    "transport",
];

// The host may have encountered an exception containing project data. Only
// persist known, content-free diagnostics. This is never a continuation key.
pub(in crate::parts) fn failure_step(value: &Value) -> Option<&str> {
    match value.as_str()? {
        step @ ("preflight"
        | "inventory"
        | "continuation"
        | "create_response"
        | "blank_template"
        | "open_canvas"
        | "canvas_template"
        | "write_response"
        | "canvas_source"
        | "save_response"
        | "saved_canvas_source"
        | "restore_page"
        | "project_metadata"
        | "project_source"
        | "project_geometry"
        | "device_association"
        | "readback_digest"
        | "page_anchor") => Some(step),
        _ => None,
    }
}

impl Apply {
    pub(super) fn intent(&self, s: &Snapshot, now: u64) -> Value {
        let r = &self.request;
        let mut intent = json!({"operation":OP,"time_unix":now,"save":false,"project_id":r.project_id,
            "window_id":s.info.window_id(),"page_id":r.page_id,"tab_id":s.tab,"revision":s.revision,
            "library_id":r.library_id,"inventory_sha256":s.inventory,"layout_sha256":digest(&s.layout),
            "definition_sha256":r.definition_hash(),
            "name_sha256":digest(&json!(r.name)),"terminal_count":r.terminals.len()});
        if let (Some(c), Some(id)) = (&s.continuation, &r.continue_plan_id) {
            c.bind_intent(&mut intent, id);
        }
        intent
    }

    pub(super) fn receipt(&self, intent: &Value, layout: &Value, reply: Value) -> Value {
        let phase = reply["phase"]
            .as_str()
            .filter(|s| PHASES.contains(s))
            .unwrap_or("transport");
        let mut result = json!({"plan_id":self.plan_id,"operation":OP,"page_id":intent["page_id"],
            "project_id":intent["project_id"],"window_id":intent["window_id"],
            "library_id":intent["library_id"],"before_revision":intent["revision"],
            "phase":phase,"state":"unknown","verified":false,"saved":false,
            "independent_persistence_verified":false});
        continuation::inherit(intent, &mut result);
        if reply["state"] == "rejected" && phase == "prepare" {
            result["state"] = json!("rejected");
            if let Some(step) = failure_step(&reply["failure_step"]) {
                result["failure_step"] = json!(step);
            }
            return result;
        }
        if IDS
            .iter()
            .any(|key| result.get(*key).is_some() && result[*key] != reply[*key])
        {
            result["phase"] = json!("transport");
            result["advice"] = json!(
                "The continuation did not confirm the previous object IDs. Check the original project library and operation.status. Do not replay."
            );
            return result;
        }
        for (i, key) in IDS.iter().enumerate() {
            if !reply[*key].as_str().is_some_and(identifier)
                || IDS[..i].iter().any(|k| reply[*k] == reply[*key])
            {
                break;
            }
            result[*key] = reply[*key].clone();
        }
        // A malformed trailing ID cannot be reinterpreted as a step that
        // never happened. Keep the trusted prefix only for manual inspection.
        if IDS.iter().any(|k| result.get(*k) != reply.get(*k))
            || (phase != "complete" && (reply["state"] != "unknown" || reply["verified"] != false))
        {
            result["phase"] = json!("transport");
        }
        if result["phase"] != "transport"
            && result["phase"] != "complete"
            && let Some(step) = failure_step(&reply["failure_step"])
        {
            result["failure_step"] = json!(step);
        }
        if reply.get("failure_step").is_none()
            && reply["verified"] == true
            && reply["state"] == "verified"
            && reply["layout"] == *layout
            && reply["name"] == self.request.name
            && reply["library_id"] == intent["library_id"]
            && let Some(after) = reply["after_source"]
                .as_str()
                .and_then(|raw| document_revision(raw, &self.request.page_id, "SCH_PAGE").ok())
        {
            let mut verified = result.clone();
            verified["name"] = reply["name"].clone();
            verified["device_evidence"] = reply["device_evidence"].clone();
            verified["terminal_count"] = json!(self.request.terminals.len());
            verified["layout_sha256"] = json!(digest(layout));
            verified["definition_sha256"] = intent["definition_sha256"].clone();
            verified["readback_sha256"] = reply["readback_sha256"].clone();
            verified["after_revision"] = json!(after);
            verified["verified"] = json!(true);
            verified["state"] = json!("verified");
            if consistent(intent, &verified) {
                return verified;
            }
        }
        result["advice"] = json!(
            "Creation may have stopped after a persistent change. Inspect the original project library by name and returned IDs. Do not replay, delete or recreate automatically."
        );
        result
    }
}

pub(crate) fn consistent(intent: &Value, result: &Value) -> bool {
    intent["operation"] == OP
        && result["operation"] == OP
        && intent["save"] == false
        && result["saved"] == false
        && result["independent_persistence_verified"] == false
        && intent["library_id"] == "project"
        && result["library_id"] == intent["library_id"]
        && result["page_id"] == intent["page_id"]
        && result["project_id"] == intent["project_id"]
        && result["window_id"] == intent["window_id"]
        && intent["window_id"].as_str().is_some_and(hash)
        && intent["inventory_sha256"].as_str().is_some_and(hash)
        && intent["layout_sha256"].as_str().is_some_and(hash)
        && result["layout_sha256"] == intent["layout_sha256"]
        && intent["definition_sha256"].as_str().is_some_and(hash)
        && result["definition_sha256"] == intent["definition_sha256"]
        && result["readback_sha256"].as_str().is_some_and(hash)
        && result["name"].is_string()
        && intent["name_sha256"] == digest(&result["name"])
        && result["terminal_count"]
            .as_u64()
            .is_some_and(|n| (1..=128).contains(&n))
        && result["terminal_count"] == intent["terminal_count"]
        && IDS.iter().enumerate().all(|(i, key)| {
            result[*key].as_str().is_some_and(identifier)
                && !IDS[..i].iter().any(|k| result[*k] == result[*key])
        })
        && result["before_revision"] == intent["revision"]
        && result["after_revision"] == intent["revision"]
        && matches!(
            result["device_evidence"].as_str(),
            Some("get" | "project_search")
        )
        && result["phase"] == "complete"
        && result.get("failure_step").is_none()
        && result["verified"] == true
        && result["state"] == "verified"
        && continuation::linked(intent, result)
}
