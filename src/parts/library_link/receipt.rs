use super::{Apply, Observed, digest, document_revision, hash, library};
use serde_json::{Value, json};

const OP: &str = "link_project_device";
const PHASES: [&str; 8] = [
    "prepare",
    "create_device",
    "device_id_missing",
    "device_id_conflict",
    "verify_device",
    "verify_assets",
    "verify_anchor",
    "complete",
];
const TARGET: [&str; 6] = [
    "project_id",
    "page_id",
    "window_id",
    "library_id",
    "symbol_id",
    "footprint_id",
];
const MATCH: [&str; 4] = [
    "inventory_sha256",
    "assets_sha256",
    "mapping_sha256",
    "terminal_count",
];

impl Apply {
    pub(super) fn intent(&self, s: &Observed, now: u64) -> Value {
        let q = &self.request;
        json!({"operation":OP,"save":false,"time_unix":now,"project_id":q.project_id,
            "window_id":s.editor.window_id(),"page_id":q.page_id,"tab_id":s.tab,"revision":s.revision,
            "library_id":q.library_id,"symbol_id":q.symbol_id,"footprint_id":q.footprint_id,
            "symbol_name_sha256":digest(&json!(q.symbol_name)),
            "footprint_name_sha256":digest(&json!(q.footprint_name)),
            "name_sha256":digest(&json!(q.name)),"inventory_sha256":s.inventory,
            "assets_sha256":s.assets,"mapping_sha256":digest(&s.mapping),
            "terminal_count":s.mapping.as_array().unwrap().len()})
    }

    pub(super) fn receipt(&self, intent: &Value, mapping: &Value, r: Value) -> Value {
        let phase = r["phase"]
            .as_str()
            .filter(|s| PHASES.contains(s))
            .unwrap_or("transport");
        let mut out = json!({"operation":OP,"plan_id":self.plan_id,"verified":false,"state":"unknown",
            "phase":phase,"saved":false,"independent_persistence_verified":false,"before_revision":intent["revision"]});
        for k in TARGET {
            out[k] = intent[k].clone();
        }
        if r["state"] == "rejected" && phase == "prepare" {
            out["state"] = json!("rejected");
            return out;
        }
        if r["device_id"].as_str().is_some_and(library::identifier)
            && r["device_id"] != intent["symbol_id"]
            && r["device_id"] != intent["footprint_id"]
        {
            out["device_id"] = r["device_id"].clone();
        }
        if r["state"] == "verified"
            && r["verified"] == true
            && phase == "complete"
            && r["name"] == self.request.name
            && r["library_id"] == intent["library_id"]
            && r["symbol_id"] == intent["symbol_id"]
            && r["footprint_id"] == intent["footprint_id"]
            && r["mapping"] == *mapping
            && let Some(revision) = r["after_source"]
                .as_str()
                .and_then(|raw| document_revision(raw, &self.request.page_id, "SCH_PAGE").ok())
        {
            let mut verified = out.clone();
            verified["state"] = json!("verified");
            verified["verified"] = json!(true);
            verified["after_revision"] = json!(revision);
            verified["mapping_sha256"] = json!(digest(&r["mapping"]));
            verified["terminal_count"] = json!(mapping.as_array().unwrap().len());
            verified["symbol_name"] = json!(self.request.symbol_name);
            verified["footprint_name"] = json!(self.request.footprint_name);
            for k in [
                "name",
                "inventory_sha256",
                "assets_sha256",
                "readback_sha256",
                "device_evidence",
            ] {
                verified[k] = r[k].clone();
            }
            if consistent(intent, &verified) {
                return verified;
            }
        }
        out["advice"] = json!(
            "Device creation may already have taken effect. Check the project library by name and returned ID plus operation.status. Do not retry or delete automatically."
        );
        out
    }
}

// Older records without either asset name are still readable. Placement
// requires both original names and their intent digests, without guessing.
fn names_bound(intent: &Value, result: &Value) -> bool {
    [
        ("symbol_name", "symbol_name_sha256"),
        ("footprint_name", "footprint_name_sha256"),
    ]
    .iter()
    .all(|&(name, sha)| {
        result[name]
            .as_str()
            .is_some_and(|s| library::text(s, 128) && s.trim() == s)
            && digest(&result[name]) == intent[sha]
    })
}

pub(crate) fn consistent(intent: &Value, result: &Value) -> bool {
    intent["operation"] == OP
        && result["operation"] == OP
        && intent["save"] == false
        && result["saved"] == false
        && result["independent_persistence_verified"] == false
        && result["state"] == "verified"
        && result["verified"] == true
        && result["phase"] == "complete"
        && intent["library_id"] == "project"
        && TARGET
            .iter()
            .chain(&MATCH)
            .all(|k| intent[*k] == result[*k])
        && [
            "window_id",
            "revision",
            "inventory_sha256",
            "assets_sha256",
            "mapping_sha256",
        ]
        .iter()
        .all(|k| hash(&intent[*k]))
        && hash(&result["readback_sha256"])
        && result["before_revision"] == intent["revision"]
        && result["after_revision"] == intent["revision"]
        && ["symbol_id", "footprint_id", "device_id"]
            .iter()
            .all(|k| result[*k].as_str().is_some_and(library::identifier))
        && result["device_id"] != result["symbol_id"]
        && result["device_id"] != result["footprint_id"]
        && result["symbol_id"] != result["footprint_id"]
        && result["name"]
            .as_str()
            .is_some_and(|s| library::text(s, 64))
        && digest(&result["name"]) == intent["name_sha256"]
        && (names_bound(intent, result)
            || intent.get("symbol_name_sha256").is_none()
                && intent.get("footprint_name_sha256").is_none()
                && result.get("symbol_name").is_none()
                && result.get("footprint_name").is_none())
        && result["terminal_count"]
            .as_u64()
            .is_some_and(|n| (1..=128).contains(&n))
        && matches!(
            result["device_evidence"].as_str(),
            Some("get" | "project_search")
        )
}
