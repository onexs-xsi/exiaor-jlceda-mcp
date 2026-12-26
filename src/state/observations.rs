//! Compare selected fields of existing page primitives, never infer execution.
//! Inputs are live SCH_PAGE snapshots, not revision logs. Only IDs, fixed
//! vocabulary and hashes of the two projections may leave the manifest builder.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use crate::{json_input::Unique, outputs::sha256};

const MAX_BYTES: usize = 48 * 1024;

fn text(v: &Value) -> Option<&str> {
    v.as_str().filter(|s| !s.trim().is_empty())
}

struct Page {
    id: String,
    rows: BTreeMap<String, (String, Value)>,
}

// Consume a complete JSON object before looking for ||. A string in either
// field can contain separators. Reject duplicate keys including escaped ones.
fn record(line: &str) -> Option<(Value, Value)> {
    let mut fields = serde_json::Deserializer::from_str(line).into_iter::<Unique>();
    let header = fields.next()?.ok()?.0;
    let payload = line[fields.byte_offset()..]
        .trim_start()
        .strip_prefix("||")?;
    let data = serde_json::from_str::<Unique>(payload).ok()?.0;
    data.is_object().then_some((header, data))
}

impl Page {
    fn parse(source: &str) -> Option<Self> {
        let (first, body) = source.split_once('\n')?;
        let (meta, head) = record(first.trim_end().strip_suffix('|')?)?;
        if meta["type"] != "DOCHEAD" || head["docType"] != "SCH_PAGE" {
            return None;
        }
        let mut rows = BTreeMap::new();
        let mut lines = body.trim_end().lines().peekable();
        while let Some(line) = lines.next() {
            let line = line.trim_end();
            if line.is_empty() {
                continue;
            }
            let (header, data) = record(match line.strip_suffix('|') {
                Some(row) => row,
                None if lines.peek().is_none() => line,
                None => return None,
            })?;
            let kind = text(&header["type"])?;
            if kind == "DOCHEAD" || kind == "DELETE_DOC" {
                return None;
            }
            let Some(id) = text(&header["id"]) else {
                if matches!(kind, "WIRE" | "COMPONENT" | "ATTR" | "LINE") {
                    return None;
                }
                continue;
            };
            if rows
                .insert(id.to_owned(), (kind.to_owned(), data))
                .is_some()
            {
                return None;
            }
        }
        Some(Self {
            id: text(&head["uuid"])?.to_owned(),
            rows,
        })
    }

    fn attr(&self, parent: &str, key: &str) -> Option<(&str, &Value)> {
        let mut matches = self.rows.iter().filter(|(_, (kind, data))| {
            kind == "ATTR" && data["parentId"] == parent && data["key"] == key
        });
        let (id, (_, data)) = matches.next()?;
        matches.next().is_none().then_some((id.as_str(), data))
    }

    fn path(&self, id: &str, data: &Value) -> Option<Value> {
        let mut lines = Vec::new();
        for (kind, d) in self.rows.values() {
            if kind == "LINE" && d["lineGroup"] == id {
                if lines.len() == 256 {
                    return None;
                }
                lines.push([
                    xy(&d["startX"], &d["startY"], true)?,
                    xy(&d["endX"], &d["endY"], true)?,
                ]);
            }
        }
        if !data["dots"].is_null() {
            let dots = data["dots"].as_array()?;
            if !dots.is_empty() && !lines.is_empty() {
                return None;
            }
            for path in dots {
                let points = flat_points(path, 2, 257)?;
                lines.extend(points.windows(2).map(|s| [s[0], s[1]]));
                if lines.len() > 256 {
                    return None;
                }
            }
        }
        segments(lines)
    }

    fn observe(&self, id: &str, kind: &str) -> Option<Value> {
        let (tag, d) = self.rows.get(id)?;
        match (kind, tag.as_str()) {
            ("designator", "COMPONENT") | ("wire_net", "WIRE") | ("marker_net", "COMPONENT") => {
                let key = if kind == "designator" {
                    "Designator"
                } else {
                    "NET"
                };
                let (attr, row) = self.attr(id, key)?;
                let value = row.get("value")?;
                if !(kind == "designator" && value.is_null()) {
                    text(value)?;
                }
                Some(json!({"attr":attr,"value":value}))
            }
            ("wire_path", "WIRE") => {
                let net = text(&self.attr(id, "NET")?.1["value"])?;
                Some(json!({"net":net,"segments":self.path(id,d)?}))
            }
            ("part_pose", "COMPONENT") => Some(json!({
                "at":xy(&d["x"],&d["y"],true)?,"rotation":number(&d["rotation"])?,
                "mirror":d["isMirror"].as_bool()?
            })),
            ("annotation", "ATTR") => {
                let parent = text(&d["parentId"])?;
                let key = text(&d["key"])?;
                let owner = self.rows.get(parent)?.0.as_str();
                if !matches!(
                    (owner, key),
                    ("WIRE", "NET") | ("COMPONENT", "Designator" | "Name")
                ) || self.attr(parent, key)?.0 != id
                {
                    return None;
                }
                let at = match (d.get("x")?, d.get("y")?) {
                    (Value::Null, Value::Null) => None,
                    (x, y) => Some(xy(x, y, true)?),
                };
                for key in ["keyVisible", "valueVisible"] {
                    if !d[key].is_null() && !d[key].is_boolean() {
                        return None;
                    }
                }
                let rotation = if d["rotation"].is_null() {
                    None
                } else {
                    Some(number(&d["rotation"])?)
                };
                Some(
                    json!({"parent":parent,"key":key,"value":text(&d["value"])?,"at":at,
                    "rotation":rotation,"key_visible":d["keyVisible"],"value_visible":d["valueVisible"]}),
                )
            }
            _ if !unbound(&d["parentId"]) || !unbound(&d["partId"]) => None,
            ("text", "TEXT") => Some(json!({"at":xy(&d["x"],&d["y"],true)?,
                "rotation":angle_or_zero(&d["rotation"])?,"value":text(&d["value"])?})),
            ("circle", "CIRCLE") => Some(json!({"at":xy(&d["centerX"],&d["centerY"],true)?,
                "radius":positive(&d["radius"])?})),
            ("rectangle", "RECT") if angle_or_zero(&d["rotation"])? == 0.0 => {
                let [x, y] = xy(&d["dotX1"], &d["dotY1"], true)?;
                let [u, v] = xy(&d["dotX2"], &d["dotY2"], true)?;
                if x == u || y == v {
                    return None;
                }
                Some(json!({"at":[x.min(u),y.max(v)],"width":(x-u).abs(),"height":(y-v).abs()}))
            }
            ("polygon", "POLY" | "POLYGON") if unbound(&d["lineGroup"]) => {
                Some(json!({"points":flat_points(&d["dots"],3,64)?}))
            }
            _ => None,
        }
    }
}

fn unbound(value: &Value) -> bool {
    value.is_null() || value == "" || value == 0
}

type Point = [f64; 2];

fn number(v: &Value) -> Option<f64> {
    let n = v.as_f64()?;
    (n.abs() <= 9_007_199_254_740_991.0).then_some(if n == 0.0 { 0.0 } else { n })
}

fn positive(v: &Value) -> Option<f64> {
    number(v).filter(|n| *n > 0.0)
}

fn angle_or_zero(v: &Value) -> Option<f64> {
    if v.is_null() { Some(0.0) } else { number(v) }
}

// The editor and the source use the same 10 mil unit but opposite Y axes.
fn xy(x: &Value, y: &Value, source: bool) -> Option<Point> {
    let y = number(y)?;
    Some([number(x)?, if source && y != 0.0 { -y } else { y }])
}

fn flat_points(v: &Value, min: usize, max: usize) -> Option<Vec<Point>> {
    let values = v.as_array()?;
    if !values.len().is_multiple_of(2) || !(min..=max).contains(&(values.len() / 2)) {
        return None;
    }
    values
        .as_chunks::<2>()
        .0
        .iter()
        .map(|p| xy(&p[0], &p[1], true))
        .collect()
}

fn points(v: &Value) -> Option<Vec<Point>> {
    v.as_array()?
        .iter()
        .map(|p| {
            let [x, y] = p.as_array()?.as_slice() else {
                return None;
            };
            xy(x, y, false)
        })
        .collect()
}

// Native LINE order, direction and generated segment IDs can change. Keep
// exact vertices and reject repeated segments. Never infer electrical contacts.
fn segments(mut lines: Vec<[Point; 2]>) -> Option<Value> {
    if !(1..=256).contains(&lines.len()) {
        return None;
    }
    for line in &mut lines {
        let [a, b] = *line;
        if (a[0] == b[0]) == (a[1] == b[1]) {
            return None;
        }
        if a > b {
            line.reverse();
        }
    }
    lines.sort_by(|a, b| a.partial_cmp(b).expect("finite coordinates"));
    if lines.windows(2).any(|pair| pair[0] == pair[1]) {
        return None;
    }
    Some(json!(lines))
}

// The caller has already validated a typed change and checked its page.
// Derive the expected projection from that change, never from a later receipt.
fn target(mut fields: Value, kind: &str, edit: &Value) -> Option<Value> {
    match kind {
        "designator" => {
            let from = text(&edit["from"])?;
            // A native placeholder can be stored as an explicit JSON null.
            // This hashes null as observed, not an inferred reference string.
            if fields["value"] != from && !(fields["value"].is_null() && from.ends_with('?')) {
                return None;
            }
            fields["value"] = json!(text(&edit["to"])?);
        }
        "wire_net" | "marker_net" => {
            if fields["value"] != text(&edit["net"])? {
                return None;
            }
            fields["value"] = json!(text(&edit["new_net"])?);
        }
        "wire_path" => {
            if fields["net"] != text(&edit["net"])? {
                return None;
            }
            let path = points(&edit["points"])?;
            fields["segments"] = segments(path.windows(2).map(|s| [s[0], s[1]]).collect())?;
        }
        "annotation" => {
            if edit.get("x").is_some() || edit.get("y").is_some() {
                fields["at"] = json!(xy(&edit["x"], &edit["y"], false)?);
            }
            if let Some(rotation) = edit.get("rotation") {
                fields["rotation"] = json!(number(rotation)?);
            }
            for key in ["key_visible", "value_visible"] {
                if let Some(value) = edit.get(key) {
                    fields[key] = json!(value.as_bool()?);
                }
            }
        }
        "part_pose" | "text" => {
            fields["at"] = json!(xy(&edit["x"], &edit["y"], false)?);
            fields["rotation"] = json!(number(&edit["rotation"])?);
            if kind == "part_pose"
                && let Some(mirror) = edit.get("mirror")
            {
                fields["mirror"] = json!(mirror.as_bool()?);
            }
            if kind == "text"
                && let Some(value) = edit.get("text")
            {
                fields["value"] = json!(text(value)?);
            }
        }
        "circle" => {
            fields["at"] = json!(xy(&edit["x"], &edit["y"], false)?);
            fields["radius"] = json!(positive(&edit["radius"])?);
        }
        "rectangle" => {
            fields["at"] = json!(xy(&edit["x"], &edit["y"], false)?);
            fields["width"] = json!(positive(&edit["width"])?);
            fields["height"] = json!(positive(&edit["height"])?);
        }
        "polygon" => fields["points"] = json!(points(&edit["points"])?),
        _ => return None,
    }
    Some(fields)
}

fn fingerprint(page: &Page, id: &str, kind: &str, fields: &Value) -> String {
    sha256(json!([&page.id, id, kind, fields]).to_string().as_bytes())
}

pub(crate) fn manifest(change: &Value, before: &str) -> Option<Value> {
    if change["kind"] != "drawing" {
        return None;
    }
    let edit = &change["edit"];
    let op = text(&edit["kind"])?;
    if !matches!(
        op,
        "renumber_parts"
            | "rename_net"
            | "adjust_annotations"
            | "move_connected_part"
            | "reroute_wire"
            | "update_graphics"
    ) {
        return None;
    }
    let page = Page::parse(before)?;
    let mut items = Vec::new();
    let mut add = |id: &str, kind: &str, spec: &Value| -> Option<()> {
        let fields = page.observe(id, kind)?;
        let old = fingerprint(&page, id, kind, &fields);
        let expected = target(fields, kind, spec)?;
        let new = fingerprint(&page, id, kind, &expected);
        items.push(json!({"id":id,"kind":kind,"before":old,"target":new}));
        Some(())
    };
    match op {
        "rename_net" => {
            for id in edit["wire_ids"].as_array()? {
                add(text(id)?, "wire_net", edit)?;
            }
            if let Some(markers) = edit.get("marker_ids") {
                for id in markers.as_array()? {
                    add(text(id)?, "marker_net", edit)?;
                }
            }
        }
        "move_connected_part" => {
            add(text(&edit["id"])?, "part_pose", edit)?;
            for route in edit["wires"].as_array()? {
                add(text(&route["id"])?, "wire_path", route)?;
            }
        }
        "reroute_wire" => add(text(&edit["id"])?, "wire_path", edit)?,
        _ => {
            for item in edit["items"].as_array()? {
                match op {
                    "renumber_parts" => add(text(&item["id"])?, "designator", item)?,
                    "adjust_annotations" => {
                        let (id, _) = page.attr(text(&item["parent_id"])?, text(&item["key"])?)?;
                        add(id, "annotation", item)?;
                    }
                    "update_graphics" => add(text(&item["id"])?, text(&item["shape"])?, item)?,
                    _ => return None,
                }
            }
        }
    }
    let result = json!({"version":1,"operation":op,"items":items});
    valid(&result, op).then_some(result)
}

fn digest(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

pub(crate) fn valid(manifest: &Value, operation: &str) -> bool {
    let Some(items) = manifest["items"].as_array() else {
        return false;
    };
    if manifest["version"] != 1
        || manifest["operation"] != operation
        || manifest.as_object().is_none_or(|m| m.len() != 3)
        || !(1..=64).contains(&items.len())
    {
        return false;
    }
    let mut seen = BTreeSet::new();
    let mut kinds = Vec::new();
    for item in items {
        let (Some(id), Some(kind)) = (text(&item["id"]), text(&item["kind"])) else {
            return false;
        };
        if item.as_object().is_none_or(|m| m.len() != 4)
            || id.len() > 512
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
            || id == "."
            || id == ".."
            || !seen.insert(id)
            || !digest(&item["before"])
            || !digest(&item["target"])
            || item["before"] == item["target"]
        {
            return false;
        }
        kinds.push(kind);
    }
    let n = kinds.len();
    let allowed = match operation {
        "renumber_parts" => n <= 32 && kinds.iter().all(|k| *k == "designator"),
        "adjust_annotations" => n <= 32 && kinds.iter().all(|k| *k == "annotation"),
        "update_graphics" => {
            n <= 32
                && kinds
                    .iter()
                    .all(|k| matches!(*k, "text" | "rectangle" | "circle" | "polygon"))
        }
        "rename_net" => {
            let wires = kinds.iter().position(|k| *k != "wire_net").unwrap_or(n);
            (1..=32).contains(&wires)
                && n - wires <= 32
                && kinds[wires..].iter().all(|k| *k == "marker_net")
        }
        "move_connected_part" => {
            (2..=17).contains(&n)
                && kinds[0] == "part_pose"
                && kinds[1..].iter().all(|k| *k == "wire_path")
        }
        "reroute_wire" => kinds == ["wire_path"],
        _ => false,
    };
    allowed && manifest.to_string().len() <= MAX_BYTES
}

pub(crate) fn compare(manifest: &Value, live: &str) -> Value {
    let Some(op) = text(&manifest["operation"]) else {
        return Value::Null;
    };
    if !valid(manifest, op) {
        return Value::Null;
    }
    let page = Page::parse(live);
    let names = ["matches_target", "matches_before", "other", "unknown"];
    let mut counts = [0usize; 4];
    let mut items = Vec::new();
    for item in manifest["items"].as_array().unwrap() {
        let id = item["id"].as_str().unwrap();
        let kind = item["kind"].as_str().unwrap();
        let observed = page.as_ref().and_then(|page| {
            page.observe(id, kind)
                .map(|fields| fingerprint(page, id, kind, &fields))
        });
        let index = match observed {
            Some(hash) if item["target"] == hash => 0,
            Some(hash) if item["before"] == hash => 1,
            Some(_) => 2,
            None => 3,
        };
        counts[index] += 1;
        items.push(json!({"id":id,"kind":kind,"relation":names[index]}));
    }
    let mut totals = json!({});
    for (key, n) in names.into_iter().zip(counts) {
        totals[key] = json!(n);
    }
    json!({"items":items,"counts":totals})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(rows: &[(&str, &str, Value)]) -> String {
        let mut lines = vec![
            r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page","title":"A||B"}"#.to_owned(),
        ];
        for (tag, id, data) in rows {
            lines.push(format!("{}||{data}", json!({"type":tag,"id":id})));
        }
        lines.join("|\r\n")
    }

    fn plan(edit: Value, source: &str) -> Value {
        manifest(&json!({"kind":"drawing","edit":edit}), source).unwrap()
    }

    #[test]
    fn designator_observations_after_interruption_never_expose_requested_values() {
        let mut rows = [
            ("COMPONENT", "a", json!({})),
            ("COMPONENT", "b", json!({})),
            ("COMPONENT", "c", json!({})),
            ("COMPONENT", "d", json!({})),
            (
                "ATTR",
                "a.1",
                json!({"parentId":"a","key":"Designator","value":null}),
            ),
            (
                "ATTR",
                "b.1",
                json!({"parentId":"b","key":"Designator","value":"R2"}),
            ),
            (
                "ATTR",
                "c.1",
                json!({"parentId":"c","key":"Designator","value":"R3"}),
            ),
            (
                "ATTR",
                "d.1",
                json!({"parentId":"d","key":"Designator","value":"R4"}),
            ),
        ];
        let before = page(&rows);
        let manifest = plan(
            json!({"kind":"renumber_parts","items":[
                {"id":"a","from":"R?","to":"R11"},{"id":"b","from":"R2","to":"R12"},
                {"id":"c","from":"R3","to":"R13"},{"id":"d","from":"R4","to":"R14"}
            ]}),
            &before,
        );
        assert!(!manifest.to_string().contains("R11"));
        rows[4].2["value"] = json!("R11");
        rows[6].2["value"] = json!("R9");
        let evidence = compare(&manifest, &page(&rows[..7]));
        assert_eq!(
            evidence["counts"],
            json!({"matches_before":1,"matches_target":1,"other":1,"unknown":1})
        );
        assert_eq!(evidence["items"][3]["relation"], "unknown");
        assert_eq!(
            compare(
                &manifest,
                &before.replace(r#""value":null"#, r#""value":"R11","\u0076alue":null"#)
            )["counts"]["unknown"],
            4
        );
        assert!(!valid(&manifest, "rename_net"));
        for (key, value) in [
            ("id", json!("../private")),
            ("before", json!("short")),
            ("extra", json!("untrusted")),
        ] {
            let mut changed = manifest.clone();
            changed["items"][0][key] = value;
            assert!(!valid(&changed, "renumber_parts"));
            assert!(compare(&changed, &before).is_null());
        }
    }

    #[test]
    fn net_rename_matches_each_owner_and_refuses_ambiguous_attributes() {
        let mut rows = vec![
            ("WIRE", "w", json!({})),
            ("COMPONENT", "flag", json!({})),
            (
                "ATTR",
                "a",
                json!({"parentId":"w","key":"NET","value":"INPUT"}),
            ),
            (
                "ATTR",
                "b",
                json!({"parentId":"flag","key":"NET","value":"INPUT"}),
            ),
        ];
        let edit = json!({"kind":"rename_net","wire_ids":["w"],"marker_ids":["flag"],"net":"INPUT","new_net":"ENABLE"});
        let record = plan(edit.clone(), &page(&rows));
        rows[2].2["value"] = json!("ENABLE");
        let evidence = compare(&record, &page(&rows));
        assert_eq!(evidence["items"][0]["relation"], "matches_target");
        assert_eq!(
            evidence["items"][1],
            json!({"kind":"marker_net","id":"flag","relation":"matches_before"})
        );
        rows.push(("ATTR", "extra", rows[3].2.clone()));
        assert_eq!(compare(&record, &page(&rows))["counts"]["unknown"], 1);
        rows[2].2["value"] = json!("INPUT");
        assert!(manifest(&json!({"kind":"drawing","edit":edit}), &page(&rows)).is_none());
    }

    #[test]
    fn pose_and_routes_use_source_y_mirror_and_direction_independent_segments() {
        let mut rows = vec![
            (
                "COMPONENT",
                "u",
                json!({"x":2,"y":0,"rotation":0,"isMirror":false}),
            ),
            ("WIRE", "w", json!({"dots":[]})),
            (
                "ATTR",
                "n",
                json!({"key":"NET","parentId":"w","value":"VCC"}),
            ),
            (
                "LINE",
                "l",
                json!({"lineGroup":"w","startX":2,"startY":0,"endX":8,"endY":0}),
            ),
        ];
        let route = json!({"id":"w","net":"VCC","points":[[2,5],[8,5],[8,0]]});
        let record = plan(
            json!({"kind":"move_connected_part","id":"u","x":2,"y":5,
            "rotation":90,"mirror":true,"wires":[route]}),
            &page(&rows),
        );
        let reroute = plan(
            json!({"kind":"reroute_wire","id":"w","net":"VCC",
            "points":[[2,0],[2,5],[8,5],[8,0]]}),
            &page(&rows),
        );
        rows.pop();
        rows[1].2["dots"] = json!([[8, 0, 8, -5, 2, -5, 2, 0]]);
        assert_eq!(
            compare(&reroute, &page(&rows))["counts"]["matches_target"],
            1
        );
        rows[1].2["dots"] = json!([[8, 0, 8, -5], [2, -5, 8, -5]]);
        rows[0].2 = json!({"x":2,"y":-5,"rotation":90,"isMirror":false});
        assert_eq!(compare(&record, &page(&rows))["counts"]["other"], 1);
        rows[0].2["isMirror"] = json!(true);
        assert_eq!(
            compare(&record, &page(&rows))["counts"]["matches_target"],
            2
        );
        rows.push((
            "LINE",
            "l",
            json!({"lineGroup":"w","startX":2,"startY":-5,"endX":8,"endY":-5}),
        ));
        assert_eq!(compare(&record, &page(&rows))["counts"]["unknown"], 1);
    }

    #[test]
    fn artwork_uses_explicit_fields_and_keeps_text_out_of_receipts() {
        let mut rows = [
            ("COMPONENT", "u", json!({})),
            (
                "ATTR",
                "a",
                json!({"parentId":"u","key":"Name","value":"保留","x":1,"y":-1,"keyVisible":false}),
            ),
            ("TEXT", "t", json!({"value":"旧||文字","x":0,"y":3})),
            (
                "RECT",
                "r",
                json!({"dotX1":1,"dotY1":1,"dotX2":2,"dotY2":2}),
            ),
            ("CIRCLE", "c", json!({"centerX":1,"centerY":-1,"radius":1})),
            ("POLY", "p", json!({"dots":[0,0,2,3,4,0]})),
        ];
        let source = page(&rows);
        let label = plan(
            json!({"kind":"adjust_annotations","items":[{"parent_id":"u","key":"Name","key_visible":true}]}),
            &source,
        );
        let art = plan(
            json!({"kind":"update_graphics","items":[
                {"id":"t","shape":"text","x":1,"y":3,"rotation":90,"text":"新文字"},
                {"id":"r","shape":"rectangle","x":5,"y":6,"width":4,"height":8},
                {"id":"c","shape":"circle","x":2,"y":4,"radius":6},
                {"id":"p","shape":"polygon","points":[[1,2],[3,4],[5,1]]}
            ]}),
            &source,
        );
        assert!(!art.to_string().contains("文字"));
        rows[1].2["keyVisible"] = json!(true);
        rows[2].2 = json!({"value":"新文字","x":1,"y":-3,"rotation":90});
        rows[3].2 = json!({"dotX1":9,"dotY1":2,"dotX2":5,"dotY2":-6});
        rows[4].2 = json!({"centerX":2,"centerY":-4,"radius":6});
        rows[5].2["dots"] = json!([1, -2, 3, -4, 5, -1]);
        let live = page(&rows);
        assert_eq!(compare(&label, &live)["counts"]["matches_target"], 1);
        assert_eq!(compare(&art, &live)["counts"]["matches_target"], 4);
        rows[1].2["value"] = json!("另一个");
        assert_eq!(compare(&label, &page(&rows))["counts"]["other"], 1);
    }
}
