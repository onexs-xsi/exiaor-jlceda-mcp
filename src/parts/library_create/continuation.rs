//! A continuation can advance an observed checkpoint. It cannot retry a write
//! whose dispatch may already have happened or change a completed definition.
use super::{Action, Apply, Preview, Problem, Snapshot, check_expiry, digest, hash, sha256};
use crate::{
    outputs::{local::destination, publish},
    parts::library::identifier,
    state::{Status, parse_plan},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

pub(super) const UNSAFE: Problem = Problem {
    code: "library_continuation_unverified",
    message: "Use the original incomplete creation plan, unchanged design and active page. A missing, completed, conflicting or uncertain checkpoint cannot authorize another write. Inspect operation.status and the project library.",
};
const TAKEN: Problem = Problem {
    code: "library_continuation_consumed",
    message: "This checkpoint is already reserved or cannot be claimed. Inspect the later plan and project library. Do not replay the earlier creation.",
};
const CURRENT: Problem = Problem {
    code: "library_continuation_record",
    message: "The new plan's local intent or page backup could not be confirmed. No library change was requested. Inspect both operation records before continuing.",
};
const IDS: [&str; 3] = ["symbol_id", "footprint_id", "device_id"];

// Explicit null must never silently turn a continuation into a new creation.
pub(super) fn plan_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

// The same final verify_symbol / verify_footprint steps run again after
// device binding. The exact prefix of returned IDs governs what is left.
fn stage(phase: &str, count: usize) -> Option<u8> {
    Some(match (phase, count) {
        ("inspect_symbol", 1) => 1,
        ("verify_symbol", 1) => 2,
        ("inspect_footprint", 2) => 3,
        ("verify_symbol" | "verify_footprint", 2) => 4,
        ("verify_symbol" | "verify_footprint" | "verify_device", 3) => 5,
        _ => return None,
    })
}

fn prefix(value: &Value) -> Option<Value> {
    let mut ids = json!({});
    let mut count = 0;
    for (i, key) in IDS.iter().enumerate() {
        if let Some(id) = value.get(*key) {
            if count != i
                || !id.as_str().is_some_and(identifier)
                || IDS[..i].iter().any(|k| value[*k] == *id)
            {
                return None;
            }
            ids[*key] = id.clone();
            count += 1;
        }
    }
    Some(ids)
}

pub(super) struct Continuation {
    marker: PathBuf,
    pub(super) record_hash: String,
    pub(super) scope: Value,
    pub(super) window: String,
    pub(super) tab: String,
    pub(super) revision: String,
    pub(super) inventory: String,
    pub(super) proof: String,
}

async fn local_status(id: &str) -> Result<Value, Problem> {
    parse_plan(id)?;
    let status: Status = serde_json::from_value(json!({"plan_id":id})).map_err(|_| UNSAFE)?;
    status.run().await
}

impl Preview {
    pub(super) fn definition_hash(&self) -> String {
        digest(&json!([
            self.designator,
            self.supplier_part,
            self.body_width,
            self.body_height
        ]))
    }

    pub(super) async fn continuation(
        &self,
        layout: &Value,
    ) -> Result<Option<Continuation>, Problem> {
        let Some(id) = self.continue_plan_id.as_deref() else {
            return Ok(None);
        };
        let prior = local_status(id).await?;
        let dir = Path::new(prior["record"].as_str().ok_or(UNSAFE)?);
        if dir.file_name().and_then(|s| s.to_str()) != Some(id) {
            return Err(UNSAFE);
        }
        let scope = self.check_previous(layout, &prior).ok_or(UNSAFE)?;
        // The record path came from operation.status, never from the caller.
        let marker = destination(&dir.join("continuation.json")).map_err(|_| TAKEN)?;
        let intent = &prior["intent"];
        let key = |k: &str| intent[k].as_str().map(str::to_owned).ok_or(UNSAFE);
        let record_hash = digest(&json!([intent, prior["result"]]));
        Ok(Some(Continuation {
            marker,
            scope,
            record_hash,
            window: key("window_id")?,
            tab: key("tab_id")?,
            inventory: key("inventory_sha256")?,
            revision: key("revision")?,
            proof: String::new(),
        }))
    }

    pub(super) fn check_previous(&self, layout: &Value, prior: &Value) -> Option<Value> {
        let id = self.continue_plan_id.as_deref()?;
        let i = &prior["intent"];
        let r = &prior["result"];
        if prior["plan_id"] != id
            || prior["backup_verified"] != true
            || prior["recovery"]["revision_matches"] != true
            || prior["state"] != "unknown"
            || r["plan_id"] != id
            || r["state"] != "unknown"
            || r["verified"] != false
            || i["operation"] != "create_project_device"
            || r["operation"] != i["operation"]
            || i["save"] != false
            || r["saved"] != false
            || r["independent_persistence_verified"] != false
            || r.get("after_revision").is_some()
            || r["before_revision"] != i["revision"]
            || i["project_id"] != self.project_id
            || i["page_id"] != self.page_id
            || i["library_id"] != "project"
            || self
                .window_id
                .as_deref()
                .is_some_and(|w| i["window_id"] != w)
            || i["tab_id"].as_str().is_none_or(|tab| tab.trim().is_empty())
            || ["project_id", "page_id", "library_id", "window_id"]
                .iter()
                .any(|k| r[*k] != i[*k])
            || ["window_id", "revision", "inventory_sha256"]
                .iter()
                .any(|k| !i[*k].as_str().is_some_and(hash))
            || i["terminal_count"] != self.terminals.len()
            || i["name_sha256"] != digest(&json!(self.name))
            || i["definition_sha256"] != self.definition_hash()
            || i["layout_sha256"] != digest(layout)
        {
            return None;
        }
        let phase = r["phase"].as_str()?;
        let created = prefix(r)?;
        let step = stage(phase, created.as_object()?.len())?;
        // A later interrupted attempt must prove forward progress. A second
        // copy of the same checkpoint is not a new permission to act.
        if !linked(i, r)
            || i.get("continue_plan_id").is_some()
                && step
                    <= stage(
                        i["continued_from_phase"].as_str()?,
                        i["continued_count"].as_u64()? as usize,
                    )?
        {
            return None;
        }
        let pending_source = match step {
            1 => Some("symbol"),
            3 => Some("footprint"),
            _ => None,
        };
        Some(json!({"phase":phase,"created":created,"pending_source":pending_source}))
    }
}

impl Apply {
    pub(super) async fn claim_continuation(
        &self,
        s: &Snapshot,
        intent: &Value,
    ) -> Result<(), Problem> {
        let Some(c) = &s.continuation else {
            return Ok(());
        };
        // Both status calls re-read the source backup and validate its revision.
        let current = local_status(&self.plan_id).await.map_err(|_| CURRENT)?;
        let mut expected = intent.clone();
        expected["backup_sha256"] = json!(sha256(s.source.as_bytes()));
        if current["state"] != "pending_or_unknown"
            || !current["result"].is_null()
            || current["backup_verified"] != true
            || current["recovery"]["revision_matches"] != true
            || current["intent"] != expected
            || current["plan_id"] != self.plan_id
        {
            return Err(CURRENT);
        }
        let original = self.request.continuation(&s.layout).await?.ok_or(UNSAFE)?;
        if original.marker != c.marker
            || original.record_hash != c.record_hash
            || original.scope != c.scope
        {
            return Err(UNSAFE);
        }
        check_expiry(&self.plan_id)?;
        c.claim(&self.plan_id)
    }
}

impl Continuation {
    pub(super) fn claim(&self, plan: &str) -> Result<(), Problem> {
        // Publish once under the original operation. The project lease alone
        // cannot stop two separately approved previews from running in turn.
        publish(&self.marker, json!({"plan_id":plan}).to_string().as_bytes()).map_err(|_| TAKEN)?;
        Ok(())
    }

    pub(super) fn bind_intent(&self, intent: &mut Value, id: &str) {
        intent["continue_plan_id"] = json!(id);
        intent["continued_from_phase"] = self.scope["phase"].clone();
        intent["continuation_sha256"] = json!(self.proof);
        intent["continued_record_sha256"] = json!(self.record_hash);
        let ids = &self.scope["created"];
        intent["continued_count"] = json!(ids.as_object().unwrap().len());
        for key in IDS {
            if let Some(id) = ids.get(key) {
                intent[format!("continued_{key}")] = id.clone();
            }
        }
    }
}

// Intents contain only scalar metadata. Never let a host reply substitute
// another asset for an ID already known before this continuation.
pub(super) fn linked(i: &Value, r: &Value) -> bool {
    let Some(id) = i.get("continue_plan_id") else {
        return r.get("continue_plan_id").is_none()
            && r.get("continued_from_phase").is_none()
            && i.get("continued_from_phase").is_none()
            && i.get("continued_count").is_none();
    };
    let Some(n) = i["continued_count"]
        .as_u64()
        .filter(|n| (1..=3).contains(n))
    else {
        return false;
    };
    id.as_str().is_some_and(|s| parse_plan(s).is_ok())
        && *id != r["plan_id"]
        && r["continue_plan_id"] == *id
        && r["continued_from_phase"] == i["continued_from_phase"]
        && i["continuation_sha256"].as_str().is_some_and(hash)
        && i["continued_record_sha256"].as_str().is_some_and(hash)
        && i["continued_from_phase"]
            .as_str()
            .is_some_and(|p| stage(p, n as usize).is_some())
        && IDS.iter().enumerate().all(|(j, key)| {
            let known = i.get(format!("continued_{key}"));
            if j >= n as usize {
                known.is_none()
            } else {
                known == r.get(*key) && known.is_some_and(|v| v.as_str().is_some_and(identifier))
            }
        })
}

pub(super) fn inherit(intent: &Value, result: &mut Value) {
    if let Some(id) = intent.get("continue_plan_id") {
        result["continue_plan_id"] = id.clone();
        result["continued_from_phase"] = intent["continued_from_phase"].clone();
        for key in IDS {
            if let Some(id) = intent.get(format!("continued_{key}")) {
                result[key] = id.clone();
            }
        }
    }
}

#[cfg(test)]
#[test]
fn one_reservation_per_predecessor_and_no_inherited_id_substitution() {
    let dir = tempfile::tempdir().unwrap();
    let prior = format!("1000-{}", "a".repeat(64));
    let next = format!("1001-{}", "b".repeat(64));
    let c = Continuation {
        marker: dir.path().join("continuation.json"),
        record_hash: "c".repeat(64),
        scope: json!({"phase":"inspect_symbol","created":{"symbol_id":"sym"},"pending_source":"symbol"}),
        window: "d".repeat(64),
        tab: "t".into(),
        revision: "e".repeat(64),
        inventory: "f".repeat(64),
        proof: "1".repeat(64),
    };
    let mut intent = json!({});
    c.bind_intent(&mut intent, &prior);
    let mut r = json!({"plan_id":next});
    inherit(&intent, &mut r);
    assert!(linked(&intent, &r));
    r["symbol_id"] = json!("different");
    assert!(!linked(&intent, &r));
    c.claim(&next).unwrap();
    assert_eq!(c.claim(&format!("1002-{}", "e".repeat(64))), Err(TAKEN));
    let marker = std::fs::read(&c.marker).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&marker).unwrap(),
        json!({"plan_id":next})
    );
}
