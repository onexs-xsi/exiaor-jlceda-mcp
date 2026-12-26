use super::{
    BTreeMap, NetIndex, Record, Report, Value, View, json, key, kind, label, number, observe,
    pad_number, source,
};

type Layers<'a> = BTreeMap<i64, Option<&'a str>>;
fn flag(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        _ if v == 1 => Some(true),
        _ if v == 0 => Some(false),
        _ => None,
    }
}

pub(super) fn layers<'a>(rows: &[&'a Record], out: &mut Report) -> Layers<'a> {
    let mut layers = Layers::new();
    let mut physical = BTreeMap::new();
    for &r in rows
        .iter()
        .filter(|r| matches!(kind(r), "LAYER" | "LAYER_PHYS"))
    {
        let d = &r.data;
        let Some(id) = key(r, 2).and_then(|k| k[1].as_i64()) else {
            out.issue(r, "invalid_layer_key");
            out.push(View::Unknown, source(r));
            continue;
        };
        let mut row = source(r);
        row["layer_id"] = json!(id);
        if kind(r) == "LAYER" {
            let layer_type = label(&d["layerType"]);
            row["layer_type"] = json!(layer_type);
            row["name"] = json!(label(&d["layerName"]));
            row["enabled"] = json!(flag(&d["use"]));
            row["visible"] = json!(flag(&d["show"]));
            let mismatch = d.get("layerId").is_some_and(|v| v != id)
                || match id {
                    1 => layer_type != Some("TOP"),
                    2 => layer_type != Some("BOTTOM"),
                    11 => layer_type != Some("OUTLINE"),
                    12 => layer_type != Some("MULTI"),
                    _ => matches!(layer_type, Some("TOP" | "BOTTOM" | "OUTLINE" | "MULTI")),
                };
            if mismatch || layer_type.is_none() || layers.contains_key(&id) {
                out.issue(r, "ambiguous_layer_declaration");
                layers.insert(id, None);
            } else {
                layers.insert(id, layer_type);
            }
        } else {
            row["stack_index"] = json!(number(&d["zIndex"]));
            row["material"] = json!(label(&d["material"]));
            row["thickness_raw"] = json!(number(&d["thickness"]));
            if physical.insert(id, r).is_some()
                || row["stack_index"].is_null()
                || row["thickness_raw"].is_null()
            {
                out.issue(r, "ambiguous_or_incomplete_physical_layer");
            }
        }
        out.push(View::Layers, row);
    }
    for (id, r) in physical {
        if layers.get(&id).copied().flatten().is_none() {
            out.issue(r, "unresolved_physical_layer");
        }
    }
    layers
}

fn xy(d: &Value, x: &str, y: &str) -> Value {
    if d[x].is_number() && d[y].is_number() {
        json!([d[x], d[y]])
    } else {
        Value::Null
    }
}

// Preserve raw path tokens only when bounded. Never flatten holes or assume that paths close.
fn path(r: &Record, row: &mut Value, out: &mut Report) {
    let raw = &r.data["path"];
    let tokens = |v: &Value| {
        v.as_array()
            .filter(|a| {
                a.len() >= 4
                    && a.iter()
                        .all(|s| s.is_number() || s.as_str().is_some_and(|t| t.len() <= 16))
            })
            .map(Vec::len)
    };
    let size = if kind(r) == "BOARD" {
        if r.header["id"] != "BOARD" {
            out.issue(r, "invalid_board_singleton_id");
        }
        raw.as_array()
            .filter(|a| !a.is_empty())
            .and_then(|p| p.iter().map(tokens).sum::<Option<usize>>())
    } else {
        tokens(raw)
    };
    row["path_tokens"] = json!(size);
    match size {
        Some(n) if n <= 96 => row["raw_path"] = raw.clone(),
        Some(_) => row["path_omitted"] = json!(true),
        None => out.issue(r, "unsupported_or_empty_path"),
    }
}

pub(super) fn inspect(r: &Record, layers: &Layers, out: &mut Report, nets: &mut NetIndex) -> View {
    use View::*;
    let d = &r.data;
    let mut row = source(r);
    let layer = d["layerId"].as_i64();
    let layer_type = layer.and_then(|id| layers.get(&id).copied().flatten());
    if !matches!(kind(r), "VIA" | "BOARD") {
        row["layer_id"] = json!(layer);
        row["layer_type"] = json!(layer_type);
        if layer_type.is_none() {
            out.issue(r, "unresolved_layer");
        }
    }
    let view = match kind(r) {
        "BOARD" => {
            row["evidence"] = json!("board_path_record");
            path(r, &mut row, out);
            Outlines
        }
        "VIA" => {
            row["center"] = xy(d, "centerX", "centerY");
            row["diameter"] = json!(number(&d["viaDiameter"]));
            row["hole_diameter"] = json!(number(&d["holeDiameter"]));
            row["via_type"] = json!(label(&d["viaType"]));
            if row["center"].is_null()
                || row["diameter"].is_null()
                || row["hole_diameter"].is_null()
            {
                out.issue(r, "incomplete_via_geometry");
            }
            Vias
        }
        "PAD" => {
            row["number"] = json!(pad_number(&d["num"]));
            row["number_status"] = json!(if !row["number"].is_null() {
                "present"
            } else if d["num"].is_null() || d["num"].as_str().is_some_and(|s| s.trim().is_empty()) {
                "missing"
            } else {
                "invalid"
            });
            row["center"] = xy(d, "centerX", "centerY");
            row["angle"] = json!(number(&d["padAngle"]));
            row["shape"] = json!(label(&d["defaultPad"]["padType"]));
            row["width"] = json!(number(&d["defaultPad"]["width"]));
            row["height"] = json!(number(&d["defaultPad"]["height"]));
            row["plated"] = json!(flag(&d["plated"]));
            if row["center"].is_null() || row["shape"].is_null() {
                out.issue(r, "incomplete_pad_geometry");
            }
            Pads
        }
        _ => {
            let view = if kind(r) == "POLY" && d["polyType"] == "BOARD_OUTLINE" {
                row["evidence"] = json!("explicit_outline_polygon");
                Outlines
            } else if layer_type == Some("OUTLINE") || layer == Some(11) && layer_type.is_none() {
                row["evidence"] = json!("outline_layer_candidate");
                Outlines
            } else if matches!(layer_type, Some("TOP" | "BOTTOM" | "SIGNAL" | "PLANE")) {
                Tracks
            } else {
                out.push(Unknown, row);
                return Unknown;
            };
            row["width"] = json!(number(&d["width"]));
            if kind(r) == "POLY" {
                path(r, &mut row, out);
            } else {
                row["start"] = xy(d, "startX", "startY");
                row["end"] = xy(d, "endX", "endY");
                if kind(r) == "ARC" {
                    row["angle"] = json!(number(&d["angle"]));
                    row["arc_type"] = json!(label(&d["arcType"]));
                }
                if row["start"].is_null()
                    || row["end"].is_null()
                    || row["width"].is_null()
                    || kind(r) == "ARC" && row["angle"].is_null()
                {
                    out.issue(r, "incomplete_segment_geometry");
                }
            }
            view
        }
    };
    if matches!(view, Tracks | Vias | Pads) {
        let name = label(&d["netName"]);
        if name.is_none() && d["netName"] != "" {
            out.issue(r, "unsupported_net_name");
        }
        row["net"] = json!(name);
        observe(nets, name, view, r);
    }
    out.push(view, row);
    view
}
