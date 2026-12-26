use super::{
    BTreeMap, Change, INVALID, LAYER, Log, MISMATCH, Problem, Record, Request, SCOPE, Value, board,
    json,
};

fn valid(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}
fn size(v: f64) -> bool {
    v > 0.0 && v < 9_007_199_254_740_992.0
}
fn flag(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        _ if v == 0 => Some(false),
        _ if v == 1 => Some(true),
        _ => None,
    }
}
fn coordinate(v: &Value) -> Result<f64, Problem> {
    v.as_f64()
        .filter(|x| x.abs() < 9_007_199_254_740_992.0)
        .ok_or(SCOPE)
}

fn active(layer: &Value, kind: &str) -> bool {
    layer["layerType"] == kind
        && flag(&layer["use"]) == Some(true)
        && flag(&layer["locked"]) == Some(false)
}

fn layers(rows: &[&Record], change: &Change) -> Result<(), Problem> {
    let mut declarations = BTreeMap::new();
    for &r in rows.iter().filter(|r| r.header["type"] == "LAYER") {
        let d = &r.data;
        let code = board::key(r, 2).and_then(|k| k[1].as_i64()).ok_or(LAYER)?;
        if d.get("layerId").is_some_and(|v| v != code) || declarations.insert(code, d).is_some() {
            return Err(LAYER);
        }
    }
    let enabled = |id: i64, ty: &str| declarations.get(&id).is_some_and(|d| active(d, ty));
    let ok = match change {
        Change::LineWidth { layer_id, .. } => match layer_id {
            1 => enabled(1, "TOP"),
            2 => enabled(2, "BOTTOM"),
            15..=46 => enabled(*layer_id, "SIGNAL"),
            _ => false,
        },
        Change::SilkText { layer_id, .. } => match layer_id {
            3 => enabled(3, "TOP_SILK"),
            4 => enabled(4, "BOT_SILK"),
            _ => false,
        },
        Change::ViaSize { .. } => {
            enabled(1, "TOP")
                && enabled(2, "BOTTOM")
                && declarations
                    .iter()
                    .all(|(&code, d)| match (code, d["layerType"].as_str()) {
                        (1, Some("TOP")) | (2, Some("BOTTOM")) => true,
                        (15..=46, Some("SIGNAL" | "PLANE")) => match flag(&d["use"]) {
                            Some(false) => true,
                            Some(true) => flag(&d["locked"]) == Some(false),
                            None => false,
                        },
                        (15..=46, _)
                        | (_, Some("SIGNAL" | "PLANE" | "TOP" | "BOTTOM"))
                        | (_, None) => false,
                        _ => true,
                    })
        }
    };
    if ok { Ok(()) } else { Err(LAYER) }
}

fn supported(d: &Value, kind: &str) -> bool {
    let common = ["partitionId", "groupId", "locked", "zIndex"];
    let allowed: &[&str] = match kind {
        "LINE" => &[
            "layerId", "netName", "startX", "startY", "endX", "endY", "width",
        ],
        "VIA" => &[
            "netName",
            "centerX",
            "centerY",
            "holeDiameter",
            "viaDiameter",
            "viaType",
            "topSolderExpansion",
            "bottomSolderExpansion",
            "unusedInnerLayers",
            "propagationDelay",
        ],
        "STRING" => &[
            "layerId",
            "x",
            "y",
            "text",
            "fontFamily",
            "fontSize",
            "strokeWidth",
            "bold",
            "italic",
            "origin",
            "angle",
            "reverse",
            "expansion",
            "mirror",
            "specialColor",
        ],
        _ => return false,
    };
    d["groupId"] == 0
        && d["partitionId"].is_null()
        && flag(&d["locked"]) == Some(false)
        && d.as_object().is_some_and(|obj| {
            obj.keys()
                .all(|k| common.contains(&k.as_str()) || allowed.contains(&k.as_str()))
        })
}

pub(super) const OWNERSHIP: Problem = Problem {
    code: "uncertain_board_ownership",
    message: "The ID may include a component prefix. Check file.board components and mappings, then file.records for the Footprint attribute, local IDs and footprintPrimitives lock. A unique, locked embedded footprint excluding this local ID is required.",
};

// Opaque fields may still contain direct references, including inside arrays or maps.
fn mentions(v: &Value, id: &str) -> bool {
    match v {
        Value::String(s) => s == id,
        Value::Array(a) => a.iter().any(|v| mentions(v, id)),
        Value::Object(o) => {
            possible_composite(v, id) || o.iter().any(|(k, v)| k == id || mentions(v, id))
        }
        _ => false,
    }
}

fn possible_composite(data: &Value, id: &str) -> bool {
    data["componentId"]
        .as_str()
        .and_then(|owner| id.strip_prefix(owner))
        .is_some_and(|local| {
            ["primitiveId", "padId", "localId"]
                .iter()
                .any(|key| data[*key] == local)
        })
}

fn references(r: &Record, id: &str) -> Result<bool, Problem> {
    let kind = r.header["type"].as_str().ok_or(SCOPE)?;
    if possible_composite(&r.data, id) {
        return Ok(true);
    }
    if let Some(fields) = r.data.as_object() {
        for (key, value) in fields {
            // Only literal strings with documented non-reference meanings are exempt.
            if value.is_string()
                && matches!(
                    (kind, key.as_str()),
                    ("STRING", "text" | "fontFamily")
                        | ("LAYER", "layerName")
                        | ("LINE" | "ARC" | "VIA" | "PAD" | "POLY", "netName")
                        | ("PAD_NET", "padNet")
                        | ("FOOTPRINT_NET", "net")
                )
            {
                continue;
            }
            if key == id || mentions(value, id) {
                return Ok(true);
            }
        }
    } else if mentions(&r.data, id) {
        return Ok(true);
    }
    if r.header.as_object().is_some_and(|obj| {
        obj.iter()
            .any(|(key, v)| !matches!(key.as_str(), "type" | "ticket" | "id") && mentions(v, id))
    }) {
        return Ok(true);
    }
    // PAD_NET and FOOTPRINT_NET store component and local IDs in the outer JSON array string.
    if matches!(kind, "PAD_NET" | "FOOTPRINT_NET") {
        let size = if kind == "PAD_NET" { 4 } else { 3 };
        let key = board::key(r, size).ok_or(SCOPE)?;
        let owner = key[1].as_str().filter(|v| valid(v)).ok_or(SCOPE)?;
        let local = key[size - 1].as_str().ok_or(SCOPE)?;
        return Ok(owner == id || id.strip_prefix(owner) == Some(local));
    }
    if let Some(raw) = r.header["id"]
        .as_str()
        .filter(|v| v.trim_start().starts_with('['))
        && !matches!(
            kind,
            "NET" | "LAYER" | "LAYER_PHYS" | "LAYER_FILL" | "PRIMITIVE"
        )
    {
        let key: Vec<Value> = serde_json::from_str(raw).map_err(|_| SCOPE)?;
        // An opaque keyed record may store an owner and local ID separately.
        return Ok(key.iter().any(|v| mentions(v, id))
            || id.char_indices().skip(1).any(|(i, _)| {
                let (owner, local) = id.split_at(i);
                key.iter().skip(1).any(|v| v == owner) && key.iter().skip(2).any(|v| v == local)
            }));
    }
    Ok(false)
}

// Composite IDs have no separator or fixed local length. A prefix alone cannot resolve
// ownership. Only rule it out against an unambiguous embedded, non-editable template.
fn check_prefix(
    log: &Log,
    rows: &[&Record],
    component: &Record,
    owner: &str,
    local: &str,
) -> Result<(), Problem> {
    let mut links = rows.iter().filter(|r| {
        r.header["type"] == "ATTR" && r.data["key"] == "Footprint" && r.data["parentId"] == owner
    });
    let fp = links
        .next()
        .and_then(|r| r.data["value"].as_str())
        .filter(|v| valid(v))
        .ok_or(OWNERSHIP)?;
    if !valid(owner)
        || links.next().is_some()
        || rows.iter().filter(|r| r.header["id"] == owner).count() != 1
        || flag(&component.data["footprintPrimitives"]) != Some(true)
        || log.docs.get(fp).is_none_or(|doc| {
            doc.doc_type != "FOOTPRINT" || doc.deleted != Some(false) || doc.conflicts != 0
        })
    {
        return Err(OWNERSHIP);
    }
    let mut metadata = 0;
    let mut geometry = false;
    for r in log.effective().filter(|r| r.document_id == fp) {
        if r.header["id"] == local {
            return Err(SCOPE);
        }
        match r.header["type"].as_str() {
            Some("META") => metadata += 1,
            Some("PAD" | "LINE" | "ARC" | "VIA" | "STRING" | "REGION" | "POLY" | "FILL") => {
                if r.header["id"].as_str().is_none_or(|s| !valid(s)) {
                    return Err(OWNERSHIP);
                }
                geometry = true;
            }
            _ => (),
        }
    }
    if metadata != 1 || !geometry {
        return Err(OWNERSHIP);
    }
    Ok(())
}

impl Request {
    pub(super) fn validate(&self) -> Result<(), Problem> {
        let ok = match &self.change {
            Change::LineWidth {
                net,
                old_width_mil: old,
                new_width_mil: new,
                ..
            } => valid(net) && size(*old) && size(*new) && old != new,
            Change::ViaSize {
                net,
                old_diameter_mil: od,
                old_hole_mil: oh,
                new_diameter_mil: nd,
                new_hole_mil: nh,
            } => {
                valid(net)
                    && size(*od)
                    && size(*oh)
                    && size(*nd)
                    && size(*nh)
                    && od > oh
                    && nd > nh
                    && (od != nd || oh != nh)
            }
            Change::SilkText {
                old_text, new_text, ..
            } => valid(old_text) && valid(new_text) && old_text != new_text,
        };
        if !valid(&self.document_id) || !valid(&self.record_id) || !ok {
            return Err(INVALID);
        }
        if self.record_id.len() > 16
            || !self
                .record_id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        {
            return Err(SCOPE);
        }
        Ok(())
    }

    pub(super) fn target<'a>(&self, log: &'a Log) -> Result<&'a Record, Problem> {
        let doc = log
            .docs
            .get(&self.document_id)
            .filter(|d| d.doc_type == "PCB" && d.deleted == Some(false))
            .ok_or(MISMATCH)?;
        if doc.files.len() != 1 || doc.conflicts > 0 {
            return Err(SCOPE);
        }
        let rows: Vec<_> = log
            .effective()
            .filter(|r| r.document_id == self.document_id)
            .collect();
        let mut matches = rows
            .iter()
            .copied()
            .filter(|r| r.header["id"] == self.record_id);
        let row = matches.next().ok_or(MISMATCH)?;
        let (kind, layer, net) = match &self.change {
            Change::LineWidth { layer_id, net, .. } => ("LINE", Some(*layer_id), Some(net)),
            Change::ViaSize { net, .. } => ("VIA", None, Some(net)),
            Change::SilkText { layer_id, .. } => ("STRING", Some(*layer_id), None),
        };
        let d = &row.data;
        if row.header["type"] != kind
            || layer.is_some_and(|id| d["layerId"] != id)
            || net.is_some_and(|s| d["netName"] != *s)
        {
            return Err(MISMATCH);
        }
        if matches.next().is_some()
            || !row.file.starts_with("pcb/")
            || !row.file.to_ascii_lowercase().ends_with(".epcb2")
            || !supported(d, kind)
            || !row.header.as_object().is_some_and(|h| {
                h.keys()
                    .all(|k| matches!(k.as_str(), "id" | "type" | "ticket"))
            })
        {
            return Err(SCOPE);
        }
        for &other in &rows {
            if row.line == other.line {
                continue;
            }
            if references(other, &self.record_id)? {
                return Err(SCOPE);
            }
            if let Some(owner) = other.header["id"].as_str()
                && let Some(local) = self.record_id.strip_prefix(owner)
            {
                match other.header["type"].as_str() {
                    Some("COMPONENT") => check_prefix(log, &rows, other, owner, local)?,
                    Some("POLY" | "REGION") => return Err(SCOPE),
                    _ => (),
                }
            }
        }
        layers(&rows, &self.change)?;
        Ok(row)
    }

    pub(super) fn replacements(&self, r: &Record) -> Result<(Value, Value), Problem> {
        let d = &r.data;
        let mut details = json!({"document_id":self.document_id,"record_id":self.record_id,
            "record_type":r.header["type"],"file":r.file,"line":r.line});
        let changes = match &self.change {
            Change::LineWidth {
                layer_id,
                net,
                old_width_mil,
                new_width_mil,
            } => {
                let start = [coordinate(&d["startX"])?, coordinate(&d["startY"])?];
                let end = [coordinate(&d["endX"])?, coordinate(&d["endY"])?];
                if (start[0] - end[0]).hypot(start[1] - end[1]) < 0.1 {
                    return Err(SCOPE);
                }
                if d["width"].as_f64() != Some(*old_width_mil) {
                    return Err(MISMATCH);
                }
                details["kind"] = json!("line_width");
                details["layer_id"] = json!(layer_id);
                details["net"] = json!(net);
                details["start"] = json!([d["startX"], d["startY"]]);
                details["end"] = json!([d["endX"], d["endY"]]);
                json!({"width":new_width_mil})
            }
            Change::ViaSize {
                net,
                old_diameter_mil,
                old_hole_mil,
                new_diameter_mil,
                new_hole_mil,
            } => {
                coordinate(&d["centerX"])?;
                coordinate(&d["centerY"])?;
                if d["viaType"] != "NORMAL"
                    || d.get("unusedInnerLayers")
                        .is_some_and(|v| v.as_array().is_none_or(|a| !a.is_empty()))
                {
                    return Err(SCOPE);
                }
                if d["holeDiameter"].as_f64() != Some(*old_hole_mil)
                    || d["viaDiameter"].as_f64() != Some(*old_diameter_mil)
                {
                    return Err(MISMATCH);
                }
                details["kind"] = json!("via_size");
                details["net"] = json!(net);
                details["center"] = json!([d["centerX"], d["centerY"]]);
                let mut sizes = json!({});
                if old_diameter_mil != new_diameter_mil {
                    sizes["viaDiameter"] = json!(new_diameter_mil);
                }
                if old_hole_mil != new_hole_mil {
                    sizes["holeDiameter"] = json!(new_hole_mil);
                }
                sizes
            }
            Change::SilkText {
                layer_id,
                old_text,
                new_text,
            } => {
                coordinate(&d["x"])?;
                coordinate(&d["y"])?;
                if !matches!(
                    d["fontFamily"].as_str(),
                    Some("default" | "default2" | "Serif" | "Sans Serif")
                ) || d["fontSize"].as_f64().is_none_or(|n| n < 1.0)
                {
                    return Err(SCOPE);
                }
                if d["text"] != *old_text {
                    return Err(MISMATCH);
                }
                details["kind"] = json!("silk_text");
                details["layer_id"] = json!(layer_id);
                details["anchor"] = json!([d["x"], d["y"]]);
                json!({"text":new_text})
            }
        };
        Ok((details, changes))
    }
}
