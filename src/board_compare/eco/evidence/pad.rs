//! Verify the exact serialized PAD_NET edit against the original PCB backup.
//! The candidate source is used only for local comparison.
use super::*;

pub fn bind_pad(source: &str, pcb: &str, before: &Value, change: &Change) -> Option<Value> {
    let Change::ReassignPadNet {
        unique_id,
        designator,
        number,
        from,
        to,
    } = change
    else {
        return None;
    };
    if !pad_net::allowed(change)
        || before["pad_locked"] != false
        || before["contacts"] != 0
        || before["number"] != *number
        || before["net"] != *from
        || before["pads"]
            .as_u64()
            .is_none_or(|n| !(1..=30000).contains(&n))
    {
        return None;
    }
    let mut m = json!({"component_id":before["component_id"],"attribute_id":before["attribute_id"],
        "pad_id":before["pad_id"],"uid_sha256":sha256(unique_id.as_bytes()),
        "designator":designator,"number":number,"from":from,"to":to});
    m["expected_revision"] = json!(expected(source, pcb, &m)?);
    valid(&m).then_some(m)
}

pub(super) fn valid(m: &Value) -> bool {
    let Some(c) = m["component_id"].as_str() else {
        return false;
    };
    let Some(p) = m["pad_id"].as_str() else {
        return false;
    };
    if !m.as_object().is_some_and(|o| o.len() == 9)
        || !exact(c)
        || !exact(p)
        || !p.strip_prefix(c).is_some_and(exact)
        || !exact_id(&m["attribute_id"])
        || m["attribute_id"] == c
        || m["attribute_id"] == p
        || !m["expected_revision"].as_str().is_some_and(digest)
        || !m["uid_sha256"].as_str().is_some_and(digest)
    {
        return false;
    }
    let value = |k: &str| m[k].as_str().unwrap_or_default().to_owned();
    pad_net::allowed(&Change::ReassignPadNet {
        unique_id: "bound".into(),
        designator: value("designator"),
        number: value("number"),
        from: value("from"),
        to: value("to"),
    })
}

fn key(id: &Value) -> Option<(String, String, String)> {
    let parsed;
    let parts = if let Some(raw) = id.as_str() {
        parsed = serde_json::from_str::<Unique>(raw).ok()?.0;
        parsed.as_array()?
    } else {
        id.as_array()?
    };
    if parts.len() != 4 || parts[0] != "PAD_NET" {
        return None;
    }
    let number = match &parts[2] {
        Value::String(s) => s.clone(),
        n => n
            .as_u64()
            .filter(|&v| v <= 9_007_199_254_740_991)?
            .to_string(),
    };
    Some((
        parts[1].as_str()?.to_owned(),
        number,
        parts[3].as_str()?.to_owned(),
    ))
}

pub(super) fn expected(source: &str, pcb: &str, m: &Value) -> Option<String> {
    let (owner, pad, attr) = (
        m["component_id"].as_str()?,
        m["pad_id"].as_str()?,
        m["attribute_id"].as_str()?,
    );
    let (_, body) = source.split_once('\n')?;
    let mut lines = body.split_inclusive('\n').peekable();
    let mut offset = source.len() - body.len();
    let mut candidate = None;
    let mut count = 0;
    let (mut component, mut label) = (false, false);
    while let Some(raw) = lines.next() {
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
            Some(value) => value,
            None if lines.peek().is_none() => line,
            _ => return None,
        };
        let (h, data, payload) = record(line)?;
        let ty = h["type"].as_str()?;
        if ty == "DOCHEAD"
            || h["id"] == pad
            || (h["id"] == owner && ty != "COMPONENT")
            || (h["id"] == attr && ty != "ATTR")
        {
            return None;
        }
        match ty {
            "COMPONENT" => {
                let id = data["attrs"]["Unique ID"].as_str()?;
                let selected = h["id"] == owner;
                if selected != (sha256(id.as_bytes()) == m["uid_sha256"]) {
                    return None;
                }
                if selected {
                    // This operation keeps the reference unchanged. An inline
                    // duplicate must agree with the independent ATTR record.
                    let inline = &data["attrs"]["Designator"];
                    if component
                        || data["locked"] != false
                        || !(inline.is_null() || inline == "" || inline == &m["designator"])
                    {
                        return None;
                    }
                    component = true;
                }
            }
            "ATTR" => {
                let designation = data["parentId"] == owner && data["key"] == "Designator";
                if designation != (h["id"] == attr) {
                    return None;
                }
                if designation {
                    if label || data["locked"] != false || data["value"] != m["designator"] {
                        return None;
                    }
                    label = true;
                }
            }
            "PAD_NET" => {
                let (parent, number, local) = key(&h["id"])?;
                let this_pin = parent == owner && number == m["number"];
                if this_pin != (format!("{parent}{local}") == pad) {
                    return None;
                }
                if !this_pin {
                    continue;
                }
                if candidate.is_some()
                    || !exact(&local)
                    || data["padNet"] != m["from"]
                    || data.get("locked").is_some_and(|locked| locked != false)
                {
                    return None;
                }
                let new = serde_json::to_string(&m["to"]).ok()?;
                let range = token(payload, "padNet")?;
                // Prove that the byte range is the intended field value.
                let mut edited = payload.to_owned();
                edited.replace_range(range.clone(), &new);
                let mut wanted = data;
                wanted["padNet"] = m["to"].clone();
                if serde_json::from_str::<Unique>(&edited).ok()?.0 != wanted {
                    return None;
                }
                candidate = Some((
                    base + line.len() - payload.len() + range.start,
                    range.len(),
                    new,
                ));
            }
            _ => {}
        }
    }
    if !component || !label {
        return None;
    }
    let (index, len, new) = candidate?;
    let mut changed = source.to_owned();
    changed.replace_range(index..index + len, &new);
    document_revision(&changed, pcb, "PCB").ok()
}
