//! Read-only comparison of a single removal against its verified page backup.
//! Never infer dispatch, causation, or persistence from the current page.
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use serde_json::{Value, json};

use super::observations::record_with_payload;
use crate::{catalog::Outcome, json_input::Unique};

fn supported(kind: &Value) -> bool {
    matches!(kind.as_str(), Some("remove_part" | "remove_text"))
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.trim().is_empty() && id.len() <= 512 && !id.chars().any(char::is_control)
}

fn primitive(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| valid_id(s))
}

pub(crate) fn manifest(change: &Value) -> Option<Value> {
    if !supported(&change["kind"]) {
        return None;
    }
    Some(json!({"kind":change["kind"],"primitive_id":primitive(&change["id"])?}))
}

pub(super) fn valid(m: &Value, operation: &Value) -> bool {
    supported(operation)
        && m.as_object().is_some_and(|o| o.len() == 2)
        && m["kind"] == *operation
        && primitive(&m["primitive_id"]).is_some()
}

pub(super) fn recheck(dir: &Path, local: &Value, source: &str) -> Outcome {
    let intent = &local["intent"];
    if !supported(&intent["operation"])
        || intent.get("document_type").is_some()
        || intent.get("schematic_id").is_some()
    {
        return Ok(Value::Null);
    }
    let before = super::records::verified_source(dir, intent)?;
    Ok(compare(intent, &local["result"], &before, source))
}

// A legacy result has already passed records::status's plan, page,
// operation and before-revision checks. Its ID is still only a candidate.
// A malformed or contradictory intent must never fall back to that result.
fn identity<'a>(
    intent: &'a Value,
    result: &'a Value,
) -> Result<(&'static str, &'a str), &'static str> {
    let bound = match intent.get("removal_manifest") {
        Some(m) if valid(m, &intent["operation"]) => primitive(&m["primitive_id"]),
        Some(_) => return Err("conflict"),
        None => None,
    };
    let original = intent.get("primitive_id").filter(|v| !v.is_null());
    let returned = result.get("primitive_id").filter(|v| !v.is_null());
    let (origin, id) = if let Some(id) = bound {
        ("intent", id)
    } else if let Some(old) = original {
        ("intent", primitive(old).ok_or("conflict")?)
    } else {
        ("result", returned.and_then(primitive).ok_or("missing")?)
    };
    if [original, returned].into_iter().flatten().any(|v| v != id) {
        return Err("conflict");
    }
    Ok((origin, id))
}

fn unavailable(origin: &str, reason: &str) -> Value {
    json!({"id_source":origin,"relation":"unverified","reason":reason,
        "target_present":null,"direct_attributes_before":null,"direct_attributes_remaining":null,
        "current_direct_attributes":null,"residual_references":null,
        "neighbors_unchanged":null,"ticket_compaction_only":null,"renumbered_records":null,
        "before_records":null,"current_records":null})
}

// Preserve original non-volatile JSON tokens, including unknown numbers which
// could collide if parsed as f64. Both complete objects passed Unique first.
pub(super) fn stable_header(payload: &str) -> Option<BTreeMap<String, &str>> {
    let mut rest = payload.trim().strip_prefix('{')?.trim_start();
    let mut fields = BTreeMap::new();
    while !rest.starts_with('}') {
        let mut keys = serde_json::Deserializer::from_str(rest).into_iter::<String>();
        let key = keys.next()?.ok()?;
        rest = rest[keys.byte_offset()..]
            .trim_start()
            .strip_prefix(':')?
            .trim_start();
        let mut values = serde_json::Deserializer::from_str(rest).into_iter::<Unique>();
        values.next()?.ok()?;
        let (raw, tail) = rest.split_at(values.byte_offset());
        if !matches!(key.as_str(), "client" | "updateTime" | "version") {
            fields.insert(key, raw);
        }
        rest = tail.trim_start();
        if let Some(next) = rest.strip_prefix(',') {
            rest = next.trim_start();
        }
    }
    Some(fields)
}

struct Row<'a> {
    line: &'a str,
    payload: &'a str,
    kind: String,
    id: Option<String>,
    ticket: Option<u64>,
    basic_header: bool,
    data: Value,
}

impl Row<'_> {
    fn belongs_to(&self, ids: &BTreeSet<&str>) -> bool {
        self.id.as_deref().is_some_and(|id| ids.contains(id))
    }

    fn references(&self, ids: &BTreeSet<&str>) -> bool {
        ["parentId", "lineGroup", "partId"]
            .iter()
            .any(|k| self.data[*k].as_str().is_some_and(|id| ids.contains(id)))
    }

    fn unlocked(&self) -> bool {
        ["locked", "isLocked"].iter().all(|k| {
            let value = &self.data[*k];
            value.is_null() || value == false || value == 0
        }) && (self.data["groupId"] == ""
            || self.data["groupId"].is_null()
            || self.data["groupId"] == 0)
    }

    fn compressed_to(&self, current: &Self) -> bool {
        self.basic_header
            && current.basic_header
            && self.id.is_some()
            && self.id == current.id
            && self.kind == current.kind
            && self.ticket > current.ticket
            && self.payload == current.payload
    }
}

fn empty(v: &Value) -> bool {
    v.is_null() || v == "" || v == false || v == 0
}

struct Page<'a> {
    meta: &'a str,
    stable: BTreeMap<String, &'a str>,
    rows: Vec<Row<'a>>,
    numbered: bool,
}

impl<'a> Page<'a> {
    fn parse(source: &'a str, page_id: &str) -> Option<Self> {
        let (first, body) = source.split_once('\n')?;
        let first = first.trim_end().strip_suffix('|')?;
        let (outer, head, payload) = record_with_payload(first)?;
        if outer["type"] != "DOCHEAD" || head["docType"] != "SCH_PAGE" || head["uuid"] != page_id {
            return None;
        }
        let meta = &first[..first.len() - payload.len()];
        let stable = stable_header(payload)?;
        let mut rows = Vec::new();
        let mut numbered = true;
        let mut seen = BTreeSet::new();
        let mut lines = body.trim_end().lines().peekable();
        while let Some(line) = lines.next() {
            let line = line.trim_end();
            if line.is_empty() {
                continue;
            }
            let row = match line.strip_suffix('|') {
                Some(raw) => raw,
                None if lines.peek().is_none() => line,
                None => return None,
            };
            let (header, mut data, payload) = record_with_payload(row)?;
            let kind = header["type"].as_str()?.trim();
            if kind.is_empty()
                || kind == "DOCHEAD"
                || kind == "DELETE_DOC"
                || header["type"] != kind
            {
                return None;
            }
            let id = match &header["id"] {
                Value::String(s) if !s.trim().is_empty() && seen.insert(s.clone()) => {
                    Some(s.clone())
                }
                Value::Null if !matches!(kind, "COMPONENT" | "TEXT" | "ATTR" | "WIRE" | "LINE") => {
                    None
                }
                _ => return None,
            };
            // Preserve the exact serialized row by reference, but retain only
            // the decoded ownership and identity fields needed below.
            data.as_object_mut()?.retain(|k, _| {
                matches!(
                    k.as_str(),
                    "parentId"
                        | "partId"
                        | "lineGroup"
                        | "locked"
                        | "isLocked"
                        | "groupId"
                        | "key"
                        | "value"
                        | "x"
                        | "y"
                )
            });
            let ticket = header["ticket"].as_u64();
            numbered &= ticket == Some(rows.len() as u64 + 1);
            rows.push(Row {
                line: row,
                payload,
                kind: kind.to_owned(),
                id,
                ticket,
                basic_header: header.as_object()?.len() == 3,
                data,
            });
        }
        (!rows.is_empty()).then_some(Self {
            meta,
            stable,
            rows,
            numbered,
        })
    }

    // Check ordinary component identity and ownership in the verified backup.
    // A marker is also a COMPONENT. Never classify it by row type alone.
    fn removal_set<'p>(&'p self, operation: &str, id: &'p str) -> Option<BTreeSet<&'p str>> {
        let target = self.rows.iter().find(|row| row.id.as_deref() == Some(id))?;
        let d = &target.data;
        if !target.unlocked() || !empty(&d["parentId"]) || !empty(&d["lineGroup"]) {
            return None;
        }
        let part = operation == "remove_part";
        if part {
            if target.kind != "COMPONENT" {
                return None;
            }
        } else if target.kind != "TEXT"
            || !empty(&d["partId"])
            || !d["value"].is_string()
            || !d["x"].is_number()
            || !d["y"].is_number()
        {
            return None;
        }
        let mut owned = BTreeSet::from([id]);
        let mut required = BTreeMap::new();
        for row in self.rows.iter().filter(|row| row.data["parentId"] == id) {
            if !part
                || row.kind != "ATTR"
                || !row.unlocked()
                || !empty(&row.data["lineGroup"])
                || !empty(&row.data["partId"])
            {
                return None;
            }
            let key = row.data["key"].as_str()?;
            if matches!(key, "Device" | "Symbol" | "Unique ID" | "Designator")
                && required.insert(key, row.data.get("value")?).is_some()
            {
                return None;
            }
            owned.insert(row.id.as_deref()?);
        }
        if part {
            // An untouched placement can have an explicit null designator.
            // Do not synthesize its getter label or any virtual attributes.
            let uid = required.get("Unique ID")?.as_str()?;
            let designator = required.get("Designator")?;
            if ["Device", "Symbol"].iter().any(|k| {
                required
                    .get(k)
                    .and_then(|v| v.as_str())
                    .is_none_or(|s| s.trim().is_empty())
            }) || (!uid.is_empty() && uid.trim().is_empty())
                || !(uid.is_empty() && designator.is_null()
                    || designator.as_str().is_some_and(|v| !v.trim().is_empty()))
            {
                return None;
            }
        }
        if self
            .rows
            .iter()
            .any(|r| !r.belongs_to(&owned) && r.references(&owned))
        {
            return None;
        }
        Some(owned)
    }
}

// Compare the entire ordered complement, including unidentified records.
// Only a complete 1..N series in both snapshots can prove ticket compaction.
// Compare raw payloads, not rounded coordinates or a projection of known fields.
fn neighbors(
    before: &Page<'_>,
    current: &Page<'_>,
    owned: &BTreeSet<&str>,
    gone: bool,
) -> Option<usize> {
    if before.meta != current.meta || before.stable != current.stable {
        return None;
    }
    let compact = gone && before.numbered && current.numbered;
    let mut old = before.rows.iter().filter(|r| !r.belongs_to(owned));
    let mut changed = 0;
    for row in current.rows.iter().filter(|r| !r.belongs_to(owned)) {
        let prior = old.next()?;
        if row.line != prior.line {
            if !compact || !prior.compressed_to(row) {
                return None;
            }
            changed += 1;
        }
    }
    old.next().is_none().then_some(changed)
}

fn compare(intent: &Value, result: &Value, before: &str, current: &str) -> Value {
    let (origin, id) = match identity(intent, result) {
        Ok(pair) => pair,
        Err(reason) => return unavailable(reason, reason),
    };
    let Some(page_id) = intent["page_id"].as_str() else {
        return unavailable(origin, "page_missing");
    };
    let Some(old) = Page::parse(before, page_id) else {
        return unavailable(origin, "backup_ambiguous");
    };
    let Some(owned) = old.removal_set(intent["operation"].as_str().unwrap_or_default(), id) else {
        return unavailable(origin, "target_or_ownership_mismatch");
    };
    let Some(live) = Page::parse(current, page_id) else {
        return unavailable(origin, "current_ambiguous");
    };
    let present = live.rows.iter().any(|r| r.id.as_deref() == Some(id));
    let remaining =
        live.rows.iter().filter(|r| r.belongs_to(&owned)).count() - usize::from(present);
    let direct = live
        .rows
        .iter()
        .filter(|r| r.kind == "ATTR" && r.data["parentId"] == id)
        .count();
    let refs = live
        .rows
        .iter()
        .filter(|r| !r.belongs_to(&owned) && r.references(&owned))
        .count();
    let gone = !present && remaining == 0 && refs == 0;
    let compacted = neighbors(&old, &live, &owned, gone);
    let relation = if present {
        "target_present"
    } else if !gone {
        "residual"
    } else {
        match compacted {
            Some(0) => "removed_only",
            Some(_) => "removed_with_ticket_compaction",
            None => "neighbors_changed",
        }
    };
    json!({"id_source":origin,"relation":relation,"reason":null,
        "target_present":present,"direct_attributes_before":owned.len()-1,
        "direct_attributes_remaining":remaining,"current_direct_attributes":direct,
        "residual_references":refs,"neighbors_unchanged":compacted==Some(0),
        "ticket_compaction_only":compacted.is_some_and(|n|n>0),"renumbered_records":compacted,
        "before_records":old.rows.len(),"current_records":live.rows.len()})
}

#[cfg(test)]
mod tests;
