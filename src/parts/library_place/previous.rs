//! Optional bridge between two independently planned placements. The creation
//! receipt stays authoritative for names, IDs, layout and the original hashes.
use super::{Preview, Problem, consistent, digest, hash, parse_plan};
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) const UNVERIFIED: Problem = Problem {
    code: "previous_placement_unverified",
    message: "Use a verified parts.place_apply plan from this creation and project window with an intact local page backup. A placement_status observation cannot replace a successful receipt. Do not replay placement.",
};

pub(super) fn plan_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

pub(super) fn readback(binding: &Value) -> &Value {
    binding
        .get("previous_post_library_sha256")
        .unwrap_or(&binding["readback_sha256"])
}

pub(super) fn assets(binding: &Value) -> &Value {
    binding
        .get("previous_post_assets_sha256")
        .unwrap_or(&binding["assets_sha256"])
}

pub(super) const REFERENCE: [&str; 3] = [
    "previous_placement_plan_id",
    "previous_receipt_sha256",
    "creation_readback_sha256",
];

// A status observation can describe an unknown placement. It must still use
// the same creation and predecessor as its own intent, without promoting it.
pub(in crate::parts) fn same_previous(intent: &Value, result: &Value) -> bool {
    if REFERENCE.iter().any(|k| intent.get(*k) != result.get(*k)) {
        return false;
    }
    let Some(id) = intent.get("previous_placement_plan_id") else {
        return intent.get("previous_receipt_sha256").is_none()
            && intent.get("creation_readback_sha256").is_none()
            && intent.get("previous_library_content_sha256").is_none();
    };
    id.as_str().is_some_and(|s| parse_plan(s).is_ok())
        && id != &intent["creation_plan_id"]
        && id != &result["plan_id"]
        && [
            "previous_receipt_sha256",
            "creation_readback_sha256",
            "previous_library_content_sha256",
        ]
        .iter()
        .all(|k| intent[*k].as_str().is_some_and(hash))
        && (result["state"] != "verified"
            || result["library_content_sha256"] == intent["previous_library_content_sha256"])
}

impl Preview {
    // The previous page may differ from the current target. Its own revision
    // and backup must verify independently. Never use its tab as a selector.
    pub(super) fn bind_previous(&self, binding: &mut Value, status: &Value) -> Result<(), Problem> {
        let id = self
            .previous_placement_plan_id
            .as_deref()
            .ok_or(UNVERIFIED)?;
        let (i, r) = (&status["intent"], &status["result"]);
        if status["plan_id"] != id
            || r["plan_id"] != id
            || status["state"] != "verified"
            || status["backup_verified"] != true
            || status["recovery"]["revision_matches"] != true
            || !consistent(i, r)
            || i["creation_plan_id"] != self.creation_plan_id
            || i["project_id"] != self.project_id
            || i.get("creation_readback_sha256")
                .unwrap_or(&i["readback_sha256"])
                != &binding["readback_sha256"]
            || [
                "window_id",
                "library_id",
                "device_id",
                "symbol_id",
                "footprint_id",
                "terminal_count",
            ]
            .iter()
            .any(|k| i[*k] != binding[*k])
        {
            return Err(UNVERIFIED);
        }
        if binding["operation"] == "link_project_device" {
            // Old receipts lack a separate post-placement asset digest. They
            // can only be reused against the unaltered original asset proof.
            let valid_assets = match i.get("previous_placement_plan_id") {
                Some(_) => i.get("assets_sha256").is_some(),
                None => i
                    .get("assets_sha256")
                    .is_none_or(|v| v == &binding["assets_sha256"]),
            };
            if !valid_assets {
                return Err(UNVERIFIED);
            }
            binding["previous_post_assets_sha256"] = r
                .get("post_assets_sha256")
                .unwrap_or(&binding["assets_sha256"])
                .clone();
        } else if i.get("assets_sha256").is_some() || r.get("post_assets_sha256").is_some() {
            return Err(UNVERIFIED);
        }
        // Include immutable metadata (including backup SHA), never a local
        // path or recovery advice. Preview and dispatch recompute this proof.
        binding["previous_receipt_sha256"] = json!(digest(&json!([i, r])));
        binding["previous_post_library_sha256"] = r["post_library_sha256"].clone();
        binding["previous_library_content_sha256"] = r["library_content_sha256"].clone();
        Ok(())
    }
}
