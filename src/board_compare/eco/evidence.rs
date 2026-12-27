//! Recompute the expected PCB revision from the backup itself. The exact native
//! bytes of all peers, including pad assignments, must remain untouched.
use super::*;
use crate::json_input::Unique;

pub(crate) const OP: &str = "eco_designator";

fn record(line: &str) -> Option<(Value, Value, &str)> {
    let mut stream = serde_json::Deserializer::from_str(line).into_iter::<Unique>();
    let meta = stream.next()?.ok()?.0;
    let raw = line[stream.byte_offset()..]
        .trim_start()
        .strip_prefix("||")?;
    let value = serde_json::from_str::<Unique>(raw).ok()?.0;
    Some((meta, value, raw))
}

// A conservative byte-level patch for comparison only. Never send serialized
// source back to the host. Do not mask a second field with the same text.
fn expected(
    source: &str,
    id: &str,
    owner: &str,
    attr: &str,
    uid_sha256: &str,
    from: &str,
    to: &str,
) -> Option<String> {
    let (_, body) = source.split_once('\n')?;
    let mut offset = source.len() - body.len();
    let mut component = false;
    let mut label = None;
    let mut iter = body.split_inclusive('\n').peekable();
    let mut count = 0;
    while let Some(raw) = iter.next() {
        let base = offset;
        offset += raw.len();
        let line = raw.trim_end();
        if line.is_empty() {
            continue;
        }
        count += 1;
        if count > 120_000 {
            return None;
        }
        let line = match line.strip_suffix('|') {
            Some(s) => s,
            None if iter.peek().is_none() => line,
            _ => return None,
        };
        let (meta, data, payload) = record(line)?;
        let ty = meta["type"].as_str()?;
        if ty == "DOCHEAD" {
            return None;
        }
        if ty == "COMPONENT" {
            let attrs = data["attrs"].as_object()?;
            let same = meta["id"] == owner;
            if (sha256(attrs.get("Unique ID")?.as_str()?.as_bytes()) == uid_sha256) != same {
                return None;
            }
            if same {
                if component || data["locked"] != false || attrs.contains_key("Designator") {
                    return None;
                }
                component = true;
            }
        }
        if ty == "ATTR" && data["key"] == "Designator" {
            let current = data["value"].as_str()?;
            if data["parentId"] != owner {
                if current.trim().eq_ignore_ascii_case(from)
                    || current.trim().eq_ignore_ascii_case(to)
                {
                    return None;
                }
                continue;
            }
            if label.is_some() || meta["id"] != attr || current != from || data["locked"] != false {
                return None;
            }
            // Reference tokens contain only ASCII letters and digits. Accept exactly
            // one literal occurrence and prove it is the Designator value.
            let old = format!("\"{from}\"");
            let mut hits = payload.match_indices(old.as_str());
            let pos = hits.next()?.0;
            if hits.next().is_some() {
                return None;
            }
            let mut edited = payload.to_owned();
            edited.replace_range(pos + 1..pos + 1 + from.len(), to);
            let mut wanted = data;
            wanted["value"] = json!(to);
            if serde_json::from_str::<Unique>(&edited).ok()?.0 != wanted {
                return None;
            }
            label = Some(base + line.len() - payload.len() + pos + 1);
        } else if meta["id"] == attr || meta["id"] == owner && ty != "COMPONENT" {
            return None;
        }
    }
    let start = label?;
    if !component {
        return None;
    }
    let mut edited = source.to_owned();
    edited.replace_range(start..start + from.len(), to);
    document_revision(&edited, id, "PCB").ok()
}

pub(super) fn bind(
    source: &str,
    pcb: &str,
    before: &Value,
    uid: &str,
    from: &str,
    to: &str,
) -> Option<Value> {
    let part = before["component_id"].as_str().filter(|s| exact(s))?;
    let label = before["attribute_id"].as_str().filter(|s| exact(s))?;
    if part == label {
        return None;
    }
    let expected = expected(source, pcb, part, label, &sha256(uid.as_bytes()), from, to)?;
    Some(
        json!({"component_id":part,"attribute_id":label,"uid_sha256":sha256(uid.as_bytes()),
        "from":from,"to":to,"expected_revision":expected}),
    )
}

pub(crate) fn valid(intent: &Value) -> bool {
    let m = &intent["eco_manifest"];
    let pair = m["from"].as_str().zip(m["to"].as_str());
    intent["operation"] == OP
        && intent["document_type"] == "pcb"
        && intent["save"] == false
        && intent.get("pcb_manifest").is_none()
        && m.as_object().is_some_and(|r| r.len() == 6)
        && exact_id(&m["component_id"])
        && exact_id(&m["attribute_id"])
        && m["component_id"] != m["attribute_id"]
        && m["uid_sha256"].as_str().is_some_and(digest)
        && pair.is_some_and(|(a, b)| eligibility::allowed("uid", a, b))
        && m["expected_revision"].as_str().is_some_and(digest)
        && m["expected_revision"] != intent["revision"]
}
fn exact_id(v: &Value) -> bool {
    v.as_str().is_some_and(exact)
}

pub(crate) fn confirmed(intent: &Value, result: &Value) -> bool {
    let m = &intent["eco_manifest"];
    valid(intent)
        && result["accepted"] == true
        && result["applied"] == true
        && result["saved"] == false
        && result["phase"] == "complete"
        && result["primitive_id"] == m["component_id"]
        && result["after_revision"] == m["expected_revision"]
        && result["designator_verified"] == true
        && result["other_records_unchanged"] == true
        && result["transport_stage"].is_null()
}

/// Compare the exact expected in-memory revision with the current document.
/// This also works without a result.json after dispatch was interrupted.
pub(crate) fn observe(intent: &Value, backup: &str, live: &str) -> Value {
    let m = &intent["eco_manifest"];
    let stamp = || {
        expected(
            backup,
            intent["pcb_id"].as_str()?,
            m["component_id"].as_str()?,
            m["attribute_id"].as_str()?,
            m["uid_sha256"].as_str()?,
            m["from"].as_str()?,
            m["to"].as_str()?,
        )
    };
    if !valid(intent) || !stamp().is_some_and(|value| value == m["expected_revision"]) {
        return json!({"relation":"unverified","backup_change_bound":false});
    }
    let relation = if m["expected_revision"] == live {
        "matches_requested_designator_only"
    } else if intent["revision"] == live {
        "matches_original"
    } else {
        "other_or_additional_edits"
    };
    json!({"relation":relation,"backup_change_bound":true,
        "getter_rechecked":false,"dispatch_proven":false,"persistence_verified":false})
}
