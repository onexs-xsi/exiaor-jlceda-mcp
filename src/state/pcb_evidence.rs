//! Observations from two scoped PCB sources. They do not prove a particular
//! request ran, that its parameters were met, or that the document was saved.
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
};

use serde_json::{Value, json};

use super::{
    observations::record_with_payload,
    removal::{stable_header, valid_id},
};
use crate::{catalog::Outcome, outputs::sha256};

const MAX_SOURCE: usize = 16 * 1024 * 1024;
const MAX_ROWS: usize = 120_000;
const REMOVABLE: &[&str] = &["LINE", "ARC", "POLY", "STRING", "PAD", "VIA", "POUR"];

fn kinds(op: &str) -> &'static [&'static str] {
    match op {
        "add_graphic_line"
        | "add_graphic_arc"
        | "add_outline_rect"
        | "add_outline_polygon"
        | "resize_outline_rect" => &["POLY"],
        "add_text" | "modify_text" => &["STRING"],
        "add_npth_pad" | "modify_npth_pad" => &["PAD"],
        "add_via" | "modify_via" => &["VIA"],
        "add_track" | "modify_track" => &["LINE"],
        "add_pour_rect" | "add_pour_polygon" | "rebuild_pour" => &["POUR"],
        "move_component" => &["COMPONENT"],
        "move_designator" => &["ATTR"],
        "remove" => REMOVABLE,
        _ => &[],
    }
}

pub(crate) fn valid(m: &Value, operation: &Value) -> bool {
    let (Some(fields), Some(op), Some(kind)) =
        (m.as_object(), operation.as_str(), m["record_type"].as_str())
    else {
        return false;
    };
    if !kinds(op).contains(&kind)
        || fields.keys().any(|k| {
            !matches!(
                k.as_str(),
                "record_type" | "target_id" | "net_effect" | "net_sha256"
            )
        })
    {
        return false;
    }
    let target = fields.get("target_id");
    if op.starts_with("add_") {
        if target.is_some() {
            return false;
        }
    } else if !target.and_then(Value::as_str).is_some_and(valid_id) {
        return false;
    }
    let effect = fields.get("net_effect");
    let named = match effect.map(Value::as_str) {
        None => false,
        Some(Some("create_named")) if op == "add_via" => true,
        Some(Some("remove_unused_named")) if op == "remove" && kind == "VIA" => true,
        Some(Some("create_unassigned"))
            if matches!(op, "add_npth_pad" | "add_track" | "add_via") =>
        {
            false
        }
        Some(Some("remove_unused_unassigned"))
            if op == "remove" && matches!(kind, "PAD" | "LINE" | "VIA") =>
        {
            false
        }
        _ => return false,
    };
    if !named {
        return !fields.contains_key("net_sha256");
    }
    m["net_sha256"].as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

pub(super) fn recheck(dir: &Path, local: &Value, source: &str) -> Outcome {
    let intent = &local["intent"];
    if intent["document_type"] != "pcb"
        || kinds(intent["operation"].as_str().unwrap_or("")).is_empty()
    {
        return Ok(Value::Null);
    }
    let backup = super::records::verified_source(dir, intent)?;
    Ok(compare(intent, &local["result"], &backup, source))
}

fn initial() -> Value {
    json!({"target_id":null,"id_source":null,"record_type":null,"target_relation":"unverified",
        "target_layer_before":null,"target_layer_current":null,"derived_relation":null,"net_relation":null,
        "other_records_unchanged":null,"ticket_renumbering_only":null,"other_renumbered":null,
        "before_records":null,"current_records":null,"reason":null})
}

fn failure(mut view: Value, reason: &str) -> Value {
    view["reason"] = json!(reason);
    view
}

// Keep the raw payload and precise header tokens for comparisons. A user
// record may contain numbers which would alias after JSON floating-point parsing.
struct Row<'a> {
    line: &'a str,
    header: &'a str,
    payload: &'a str,
    ticket: Option<u64>,
    can_renumber: bool,
}
impl Row<'_> {
    fn same(&self, other: &Self, sequential: bool) -> bool {
        if self.line == other.line {
            return true;
        }
        if !sequential
            || self.ticket == other.ticket
            || !self.can_renumber
            || !other.can_renumber
            || self.payload != other.payload
        {
            return false;
        }
        let (Some(mut a), Some(mut b)) = (stable_header(self.header), stable_header(other.header))
        else {
            return false;
        };
        a.remove("ticket");
        b.remove("ticket");
        a == b
    }
}

#[derive(Default)]
struct Group<'a> {
    rows: Vec<Row<'a>>,
    uncertain: bool,
}
impl Group<'_> {
    fn relation(&self, other: &Self, sequential: bool) -> &'static str {
        if self.uncertain || other.uncertain {
            return "unverified";
        }
        match (self.rows.is_empty(), other.rows.is_empty()) {
            (true, true) => "absent_both",
            (true, false) => "added",
            (false, true) => "removed",
            (false, false)
                if self.rows.len() == other.rows.len()
                    && self
                        .rows
                        .iter()
                        .zip(&other.rows)
                        .all(|(a, b)| a.same(b, sequential)) =>
            {
                "unchanged"
            }
            _ => "changed",
        }
    }
}

struct Scope<'a> {
    pcb: &'a str,
    id: &'a str,
    op: &'a str,
    kind: Option<&'a str>,
    effect: Option<&'a str>,
    net_hash: Option<&'a str>,
}

impl Scope<'_> {
    fn net_matches(&self, name: &str) -> bool {
        match self.net_hash {
            Some(hash) => valid_id(name) && sha256(name.as_bytes()) == hash,
            None => self.effect.is_some() && name.is_empty(),
        }
    }
    fn kind_matches(&self, kind: &str) -> bool {
        self.kind.map_or_else(
            || {
                kinds(self.op).contains(&kind)
                    || matches!(
                        (self.op, kind),
                        ("add_graphic_line", "LINE") | ("add_graphic_arc", "ARC")
                    )
            },
            |bound| bound == kind,
        )
    }
}

struct Board<'a> {
    metadata: &'a str,
    stable: BTreeMap<String, &'a str>,
    count: usize,
    sequential: bool,
    target: Group<'a>,
    target_kind: Option<String>,
    layer: Option<u64>,
    target_net_matches: bool,
    derived: Group<'a>,
    net: Group<'a>,
    net_record: bool,
    selector: bool,
    peers: Vec<Row<'a>>,
}

fn positive_width(v: &Value) -> bool {
    v.as_f64().is_some_and(|n| n.is_finite() && n >= 0.)
}

// Validate the source representation before excluding a directly owned
// POURED record from the ordered neighbors. Never return its contour data.
fn path_ok(value: &Value) -> bool {
    fn contour(p: &[Value]) -> bool {
        if p.len() < 4 {
            return false;
        }
        let number = |v: &Value| v.as_f64().is_some_and(f64::is_finite);
        if matches!(p[0].as_str(), Some("R" | "CIRCLE")) {
            return (if p[0] == "R" {
                (6..=8).contains(&p.len()) && p[4].as_f64().is_some_and(|v| v > 0.)
            } else {
                (4..=5).contains(&p.len())
            }) && p[3].as_f64().is_some_and(|v| v > 0.)
                && p[1..].iter().all(number);
        }
        if !number(&p[0]) || !number(&p[1]) {
            return false;
        }
        let mut i = 2;
        while i < p.len() {
            let n = match p[i].as_str() {
                Some("L") => 2,
                Some("C") => 6,
                Some("ARC" | "CARC") => 3,
                _ => return false,
            };
            i += 1;
            let first = i;
            while i < p.len() && number(&p[i]) {
                i += 1
            }
            if i == first || !(i - first).is_multiple_of(n) {
                return false;
            }
        }
        true
    }
    let Some(paths) = value.as_array() else {
        return false;
    };
    if paths.is_empty() {
        return true;
    }
    if !paths[0].is_array() {
        return paths.len() <= 250000 && contour(paths);
    }
    let mut total = 0;
    paths.iter().all(|p| {
        p.as_array().is_some_and(|tokens| {
            total += tokens.len();
            total <= 250000 && contour(tokens)
        })
    })
}

// Some inner-plane rows have no target. They remain ordinary protected peers.
// Err means this record's claimed/possible ownership cannot be corroborated.
fn owned_fill(h: &Value, b: &Value, id: &str) -> Result<bool, ()> {
    let key = h["id"].as_str().filter(|v| valid_id(v)).ok_or(())?;
    let grouped_key = json!(["POURED", id]).to_string();
    if let Some(children) = b.get("pourFill") {
        let pair = serde_json::from_str::<Vec<String>>(key).map_err(|_| ())?;
        let canonical = serde_json::to_string(&pair).map_err(|_| ())?;
        if pair.len() != 2 || pair[0] != "POURED" || !valid_id(&pair[1]) || key != canonical {
            return Err(());
        }
        if pair[1] != id {
            return if b["targetId"] == id {
                Err(())
            } else {
                Ok(false)
            };
        }
        if h.as_object().is_none_or(|m| {
            m.keys()
                .any(|k| !matches!(k.as_str(), "type" | "id" | "ticket"))
        }) || b.as_object().is_none_or(|m| m.len() != 1)
        {
            return Err(());
        }
        let children = children.as_array().ok_or(())?;
        if children.is_empty() {
            return Ok(true);
        }
        let child = &children[0];
        if children.len() == 1
            && child.as_object().is_some_and(|m| m.len() == 4)
            && child["id"]
                .as_str()
                .is_some_and(|v| valid_id(v) && v != id && v != key)
            && child["fill"].is_boolean()
            && positive_width(&child["strokeWidth"])
            && child["path"].as_array().is_some_and(|v| !v.is_empty())
            && path_ok(&child["path"])
        {
            return Ok(true);
        }
        return Err(());
    }
    if key == grouped_key || !b["targetId"].is_null() && !b["targetId"].is_string() {
        return Err(());
    }
    if b["targetId"] != id {
        return Ok(false);
    }
    if key == id
        || !(b["partitionId"].is_null() || b["partitionId"] == "")
        || !(b["fill"].is_boolean() || b["fill"] == 0 || b["fill"] == 1)
        || !positive_width(&b["strokeWidth"])
        || !path_ok(&b["path"])
    {
        return Err(());
    }
    Ok(true)
}

fn default_record(kind: &str, b: &Value, named: bool) -> bool {
    if kind == "NET" {
        return b
            == &json!({"netType":null,"specialColor":null,"retLine":true,"differentialName":null,"isPositiveNet":false,"equalLengthGroupName":null});
    }
    let rules = &b["ruleKeyValue"];
    (rules == &json!({}) || !named && rules == &json!({"NET_LENGTH_TOLERANCE":["default",null]}))
        && b["ruleOrder"]
            .as_u64()
            .is_some_and(|n| n <= 9_007_199_254_740_991)
        && b == &json!({"ruleOrder":b["ruleOrder"],"ruleKeyValue":rules,"copperValue":{},"innerPlaneValue":{},"parent":null})
}

fn net_key(h: &Value) -> Result<Option<String>, ()> {
    let kind = h["type"].as_str().ok_or(())?;
    let parsed;
    let raw = if let Some(s) = h["id"].as_str() {
        parsed = serde_json::from_str::<Value>(s).map_err(|_| ())?;
        &parsed
    } else {
        &h["id"]
    };
    let pair = raw.as_array().ok_or(())?;
    if pair.len() != 2 || pair[0] != kind {
        return Err(());
    }
    if kind == "NET" {
        return Ok(Some(pair[1].as_str().ok_or(())?.to_owned()));
    }
    let key = pair[1].as_array().ok_or(())?;
    if key.first().and_then(Value::as_str).is_none() {
        return Err(());
    }
    if key[0] != "NET" {
        return Ok(None);
    }
    if key.len() != 2 {
        return Err(());
    }
    Ok(Some(key[1].as_str().ok_or(())?.to_owned()))
}

impl<'a> Board<'a> {
    fn parse(src: &'a str, scope: &Scope<'_>) -> Option<Self> {
        if src.len() > MAX_SOURCE {
            return None;
        }
        let (first, body) = src.split_once('\n')?;
        let first = first.trim_end().strip_suffix('|')?;
        let (meta, h, payload) = record_with_payload(first)?;
        if meta["type"] != "DOCHEAD" || h["docType"] != "PCB" || h["uuid"] != scope.pcb {
            return None;
        }
        let mut out = Self {
            metadata: &first[..first.len() - payload.len()],
            stable: stable_header(payload)?,
            count: 0,
            sequential: true,
            target: Group::default(),
            target_kind: None,
            layer: None,
            target_net_matches: true,
            derived: Group::default(),
            net: Group::default(),
            net_record: false,
            selector: false,
            peers: Vec::new(),
        };
        let mut lines = body.trim_end().lines().peekable();
        let mut fill_ids = HashSet::new();
        while let Some(line) = lines.next() {
            let line = line.trim_end();
            if line.is_empty() {
                continue;
            }
            let line = match line.strip_suffix('|') {
                Some(row) => row,
                None if lines.peek().is_none() => line,
                None => return None,
            };
            if out.count >= MAX_ROWS {
                return None;
            }
            let (header, data, payload) = record_with_payload(line)?;
            let kind = header["type"].as_str()?;
            if !valid_id(kind) || matches!(kind, "DOCHEAD" | "DELETE_DOC") {
                return None;
            }
            out.count += 1;
            let ticket = header["ticket"].as_u64();
            out.sequential &= ticket == Some(out.count as u64);
            let head = line[..line.len() - payload.len()]
                .strip_suffix("||")?
                .trim_end();
            let simple = header
                .as_object()?
                .keys()
                .all(|k| matches!(k.as_str(), "type" | "id" | "ticket"));
            let row = Row {
                line,
                header: head,
                payload,
                ticket,
                can_renumber: simple && ticket.is_some(),
            };
            if header["id"] == scope.id {
                if out.target_kind.is_some() || !scope.kind_matches(kind) {
                    out.target.uncertain = true
                }
                out.target_kind = Some(kind.to_owned());
                out.layer = data["layerId"].as_u64();
                if scope.effect.is_some() {
                    let n = match data.get("netName") {
                        Some(Value::Null) => Some(""),
                        Some(v) => v.as_str(),
                        None => None,
                    };
                    out.target_net_matches &= n.is_some_and(|name| scope.net_matches(name));
                }
                out.target.rows.push(row);
                continue;
            }
            if kind == "POURED"
                && (scope.op == "rebuild_pour"
                    || scope.op == "remove" && scope.kind.is_none_or(|k| k == "POUR"))
            {
                if payload.len() > 8 * 1024 * 1024
                    || fill_ids.len() >= 30000
                    || !header["id"]
                        .as_str()
                        .is_some_and(|id| valid_id(id) && fill_ids.insert(id.to_owned()))
                {
                    out.derived.uncertain = true;
                    out.peers.push(row);
                    continue;
                }
                match owned_fill(&header, &data, scope.id) {
                    Ok(true) => {
                        out.derived.uncertain |= !out.derived.rows.is_empty();
                        out.derived.rows.push(row);
                        continue;
                    }
                    Err(()) => out.derived.uncertain = true,
                    Ok(false) => {}
                }
            }
            if scope.effect.is_some() && matches!(kind, "NET" | "RULE_SELECTOR") {
                match net_key(&header) {
                    Ok(Some(name)) if scope.net_matches(&name) => {
                        let seen = if kind == "NET" {
                            &mut out.net_record
                        } else {
                            &mut out.selector
                        };
                        out.net.uncertain |= *seen
                            || !simple
                            || scope.net_hash.is_some() && !header["id"].is_string()
                            || !default_record(kind, &data, scope.net_hash.is_some());
                        *seen = true;
                        out.net.rows.push(row);
                        continue;
                    }
                    Err(()) => out.net.uncertain = true,
                    _ => {}
                }
            }
            out.peers.push(row);
        }
        out.net.uncertain |= out.net_record != out.selector || !out.target_net_matches;
        (out.count > 0).then_some(out)
    }
}

fn compare(intent: &Value, result: &Value, backup: &str, current: &str) -> Value {
    let mut view = initial();
    let op = intent["operation"].as_str().unwrap_or("");
    let m = intent.get("pcb_manifest");
    if m.is_some_and(|m| !valid(m, &intent["operation"])) {
        return failure(view, "invalid_manifest");
    }
    let planned = m.and_then(|v| v["target_id"].as_str());
    let returned = result.get("primitive_id").filter(|v| !v.is_null());
    if returned
        .is_some_and(|v| !v.as_str().is_some_and(valid_id) || planned.is_some_and(|id| v != id))
    {
        return failure(view, "conflicting_target_id");
    }
    let (id, origin) = match (planned, returned.and_then(Value::as_str)) {
        (Some(id), _) => (id, "intent"),
        (None, Some(id)) if result["accepted"] == true => (id, "result"),
        _ => return failure(view, "missing_target_id"),
    };
    view["target_id"] = json!(id);
    view["id_source"] = json!(origin);
    let kind = m.and_then(|v| v["record_type"].as_str());
    let scope = Scope {
        pcb: intent["pcb_id"].as_str().unwrap_or(""),
        id,
        op,
        kind,
        effect: m.and_then(|v| v["net_effect"].as_str()),
        net_hash: m.and_then(|v| v["net_sha256"].as_str()),
    };
    let Some(a) = Board::parse(backup, &scope) else {
        return failure(view, "backup_source_unavailable");
    };
    let Some(b) = Board::parse(current, &scope) else {
        return failure(view, "current_source_unavailable");
    };
    view["before_records"] = json!(a.count);
    view["current_records"] = json!(b.count);
    if a.target.uncertain
        || b.target.uncertain
        || a.target_kind.is_some() && b.target_kind.is_some() && a.target_kind != b.target_kind
    {
        return failure(view, "ambiguous_target");
    }
    let fixed = kinds(op);
    let record_type = kind
        .or(a.target_kind.as_deref())
        .or(b.target_kind.as_deref())
        .or_else(|| {
            (fixed.len() == 1 && !matches!(op, "add_graphic_line" | "add_graphic_arc"))
                .then(|| fixed[0])
        });
    let Some(record_type) = record_type else {
        return failure(view, "ambiguous_record_type");
    };
    view["record_type"] = json!(record_type);
    let seq = a.sequential && b.sequential;
    view["target_relation"] = json!(a.target.relation(&b.target, seq));
    view["target_layer_before"] = json!(a.layer);
    view["target_layer_current"] = json!(b.layer);
    if record_type == "POUR" && matches!(op, "rebuild_pour" | "remove") {
        view["derived_relation"] = json!(a.derived.relation(&b.derived, seq));
    } else if !a.derived.rows.is_empty() || !b.derived.rows.is_empty() {
        return failure(view, "derived_scope_unverified");
    }
    if scope.effect.is_some() {
        view["net_relation"] = json!(a.net.relation(&b.net, seq))
    }
    if view["derived_relation"] == "unverified" {
        return failure(view, "derived_scope_unverified");
    }
    if view["net_relation"] == "unverified" {
        return failure(view, "net_scope_unverified");
    }
    let same = a.metadata == b.metadata
        && a.stable == b.stable
        && a.peers.len() == b.peers.len()
        && a.peers.iter().zip(&b.peers).all(|(x, y)| x.same(y, seq));
    view["other_records_unchanged"] = json!(same);
    if same {
        let moved = a
            .peers
            .iter()
            .zip(&b.peers)
            .filter(|(x, y)| x.line != y.line)
            .count();
        view["other_renumbered"] = json!(moved);
        view["ticket_renumbering_only"] = json!(moved > 0);
    } else {
        view["ticket_renumbering_only"] = json!(false)
    }
    view
}

#[cfg(test)]
mod tests;
