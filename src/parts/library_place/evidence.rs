use super::{
    ASSET, Apply, POSITION, Preview, Problem, Snapshot, digest, document_revision, half, hash,
    parse_plan, previous,
};
use crate::parts::library::identifier;
use serde_json::{Value, json};
use std::collections::BTreeSet;

const OP: &str = "place_project_device";

fn safe(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        !s.is_empty() && s.trim() == s && s.len() <= 256 && !s.chars().any(char::is_control)
    })
}

fn coord(v: f64) -> Result<Value, Problem> {
    if !half(v) {
        return Err(POSITION);
    }
    // JSON.stringify represents 1.0 and -0 as integers.
    Ok(if v.fract() == 0.0 {
        json!(v as i32)
    } else {
        json!(v)
    })
}

impl Preview {
    pub(super) fn project(&self, layout: &Value, binding: &Value) -> Result<Value, Problem> {
        let locals = layout.as_array().ok_or(ASSET)?;
        if !(1..=128).contains(&locals.len()) || binding["terminal_count"] != locals.len() {
            return Err(ASSET);
        }
        let mut numbers = BTreeSet::new();
        let mut sites = BTreeSet::new();
        let linked = binding["operation"] == "link_project_device";
        let mut rows = vec![];
        for item in locals {
            let number = &item["number"];
            if !safe(number) || !numbers.insert(number.as_str()) {
                return Err(ASSET);
            }
            let offset = |key: &str| {
                if linked {
                    return item[key].as_f64().filter(|v| half(*v)).ok_or(POSITION);
                }
                item[key]
                    .as_i64()
                    .filter(|v| v.unsigned_abs() <= 15000)
                    .map(|v| v as f64)
                    .ok_or(ASSET)
            };
            let (x, y) = (offset("pin_x")?, offset("pin_y")?);
            if !sites.insert(((x * 2.0) as i32, (y * 2.0) as i32)) {
                return Err(POSITION);
            }
            let (u, v) = match self.rotation {
                0 => (x, y),
                90 => (-y, x),
                180 => (-x, -y),
                270 => (y, -x),
                _ => return Err(ASSET),
            };
            let left = coord(self.x + if self.mirror { -u } else { u })?;
            let top = coord(self.y + v)?;
            rows.push(json!({"number":number,"x":left,"y":top}));
        }
        Ok(Value::Array(rows))
    }
}

impl Apply {
    pub(super) fn intent(&self, s: &Snapshot, now: u64) -> Value {
        let r = &self.request;
        let mut intent = json!({"operation":OP,"save":false,"time_unix":now,"project_id":r.project_id,"page_id":r.page_id,
            "window_id":s.info.window_id(),"tab_id":s.tab,"revision":s.revision,
            "creation_plan_id":r.creation_plan_id,"library_id":"project","device_id":s.binding["device_id"],
            "symbol_id":s.binding["symbol_id"],"footprint_id":s.binding["footprint_id"],
            "readback_sha256":previous::readback(&s.binding),"pins_sha256":digest(&s.pins),
            "pin_order_v1":s.pins.as_array().map(|rows| super::pin_order_v1(rows)),
            "terminal_count":s.binding["terminal_count"],"designator_template":s.designator,
            "x":r.x,"y":r.y,"rotation":r.rotation,"mirror":r.mirror});
        if let Some(id) = &r.previous_placement_plan_id {
            intent["previous_placement_plan_id"] = json!(id);
            intent["creation_readback_sha256"] = s.binding["readback_sha256"].clone();
            for key in ["previous_receipt_sha256", "previous_library_content_sha256"] {
                intent[key] = s.binding[key].clone();
            }
        }
        if s.binding["operation"] == "link_project_device" {
            intent["assets_sha256"] = previous::assets(&s.binding).clone();
        }
        intent
    }

    pub(super) fn receipt(&self, intent: &Value, reply: Value) -> Value {
        let phase = reply["phase"]
            .as_str()
            .filter(|s| matches!(*s, "prepare" | "place" | "readback" | "complete"))
            .unwrap_or("transport");
        let mut result = json!({"operation":OP,"plan_id":self.plan_id,"phase":phase,
            "state":"unknown","verified":false,"saved":false,"independent_persistence_verified":false,
            "before_revision":intent["revision"]});
        for key in [
            "project_id",
            "window_id",
            "page_id",
            "creation_plan_id",
            "library_id",
            "device_id",
            "symbol_id",
            "footprint_id",
        ] {
            result[key] = intent[key].clone();
        }
        for key in previous::REFERENCE {
            if let Some(value) = intent.get(key) {
                result[key] = value.clone();
            }
        }
        if reply["state"] == "rejected" && phase == "prepare" {
            result["state"] = json!("rejected");
            return result;
        }
        if safe(&reply["primitive_id"]) {
            result["primitive_id"] = reply["primitive_id"].clone();
        }
        if reply["verified"] == true
            && reply["state"] == "verified"
            && phase == "complete"
            && let Some(revision) = reply["source"].as_str().and_then(|source| {
                document_revision(source, &self.request.page_id, "SCH_PAGE").ok()
            })
            && let Some(pins) = reply["pins"].as_array()
        {
            let mut verified = result.clone();
            verified["state"] = json!("verified");
            verified["verified"] = json!(true);
            verified["after_revision"] = json!(revision);
            verified["pins_sha256"] = json!(digest(&reply["pins"]));
            verified["terminal_count"] = json!(pins.len());
            if let Some(assets) = reply.get("post_assets_sha256") {
                verified["post_assets_sha256"] = assets.clone();
            }
            for key in [
                "unique_id",
                "designator",
                "footprint_source",
                "readback_sha256",
                "post_library_sha256",
                "library_content_sha256",
                "reference_evidence",
            ] {
                verified[key] = reply[key].clone();
            }
            verified["uid_pending"] = json!(reply["unique_id"] == "");
            verified["designator_pending"] =
                json!(reply["designator"] == intent["designator_template"]);
            if consistent(intent, &verified) {
                return verified;
            }
        }
        result["advice"] = json!(
            "Inspect the active page and local operation record before any further edit. Do not replay placement or recreate the device."
        );
        result
    }
}

pub(crate) fn consistent(intent: &Value, result: &Value) -> bool {
    let template = intent["designator_template"]
        .as_str()
        .and_then(|s| s.strip_suffix('?'));
    let suffix = template
        .filter(|s| (1..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase()))
        .and_then(|s| result["designator"].as_str()?.strip_prefix(s));
    intent["operation"] == OP
        && super::pin_order(intent).is_ok()
        && previous::same_previous(intent, result)
        && match (
            intent.get("assets_sha256"),
            result.get("post_assets_sha256"),
        ) {
            (None, None) => true,
            (Some(before), Some(after)) => {
                before.as_str().is_some_and(hash) && after.as_str().is_some_and(hash)
            }
            _ => false,
        }
        && result["operation"] == OP
        && intent["save"] == false
        && result["state"] == "verified"
        && result["phase"] == "complete"
        && result["verified"] == true
        && result["saved"] == false
        && result["independent_persistence_verified"] == false
        && result["library_content_sha256"].as_str().is_some_and(hash)
        && result["post_library_sha256"].as_str().is_some_and(hash)
        && matches!(
            result["reference_evidence"].as_str(),
            Some("qualified_refs" | "project_attributes")
        )
        && safe(&result["primitive_id"])
        && safe(&result["designator"])
        && (result["unique_id"] == "" || safe(&result["unique_id"]))
        && result["uid_pending"] == (result["unique_id"] == "")
        && result["designator_pending"] == (suffix == Some("?"))
        && suffix
            .is_some_and(|s| s == "?" || !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        && matches!(
            result["footprint_source"].as_str(),
            Some("present" | "empty" | "absent")
        )
        && intent["library_id"] == "project"
        && intent["creation_plan_id"]
            .as_str()
            .is_some_and(|s| parse_plan(s).is_ok())
        && result["plan_id"]
            .as_str()
            .is_some_and(|s| parse_plan(s).is_ok())
        && intent["creation_plan_id"] != result["plan_id"]
        && ["device_id", "symbol_id", "footprint_id"]
            .iter()
            .all(|k| intent[*k].as_str().is_some_and(identifier))
        && ["revision", "window_id", "readback_sha256", "pins_sha256"]
            .iter()
            .all(|k| intent[*k].as_str().is_some_and(hash))
        && [
            "project_id",
            "window_id",
            "page_id",
            "creation_plan_id",
            "library_id",
            "device_id",
            "symbol_id",
            "footprint_id",
            "readback_sha256",
            "pins_sha256",
            "terminal_count",
        ]
        .iter()
        .all(|k| result[*k] == intent[*k])
        && intent["terminal_count"]
            .as_u64()
            .is_some_and(|n| (1..=128).contains(&n))
        && result["before_revision"] == intent["revision"]
        && result["after_revision"].as_str().is_some_and(hash)
        && result["before_revision"] != result["after_revision"]
}
