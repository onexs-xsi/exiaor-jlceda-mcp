use super::{
    BTreeMap, BTreeSet, Compare, LIMIT, Problem, Record, Section, Serialize, Side, Value, View,
    json, library, source, text,
};

const PIN_FIELDS: &[&str] = &["x", "y", "rotation", "length", "name"];
const PAD_FIELDS: &[&str] = &["x", "y", "rotation", "layer_id", "shape", "width", "height"];

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Axis {
    #[default]
    Unmarked,
    Up,
    Down,
    Unknown,
    Conflict,
}

impl Axis {
    fn include(self, data: &Value) -> Self {
        let direction = match data.get("yAxisDirection") {
            None if data.is_object() => return self,
            Some(v) if v == "up" => Self::Up,
            Some(v) if v == "down" => Self::Down,
            _ => Self::Unknown,
        };
        match (self, direction) {
            (Self::Unknown, _) | (_, Self::Unknown) => Self::Unknown,
            (Self::Unmarked, _) => direction,
            _ if self == direction => self,
            _ => Self::Conflict,
        }
    }
}

#[derive(Default)]
pub(super) struct Index {
    pub canvas_axis: Axis,
    pub available: bool,
    pub groups: BTreeMap<String, Vec<Value>>,
    pub total: usize,
    pub uncertain: usize,
    pub unnumbered_pads: usize,
}

fn numeric(v: &Value) -> Value {
    if v.as_f64()
        .is_some_and(|v| v.abs() < 9_007_199_254_740_992.0)
    {
        v.clone()
    } else {
        Value::Null
    }
}

fn fields(r: &Record, t: &Value, pin: bool, parts: &BTreeSet<&str>, canvas: Axis) -> Value {
    let d = &r.data;
    let mut row = json!({"source":source(r),"rotation":numeric(&t["rotation"]),
        "x":numeric(&t["x"]),"y":numeric(&t["y"]),"coordinate_status":t["coordinate_status"]});
    if pin {
        row["name"] = json!(text(&t["name"]));
        row["length"] = numeric(&t["length"]);
        row["part_id"] = json!(text(&t["part_id"]));
        row["part_resolved"] = json!(text(&t["part_id"]).is_some_and(|id| parts.contains(id)));
        let xy = d.get("x").is_some() || d.get("y").is_some();
        let dot = d.get("dotX").is_some() || d.get("dotY").is_some();
        let pos = d.get("positionX").is_some() || d.get("positionY").is_some();
        if (xy && (dot || pos)) || (dot && pos) {
            row["coordinate_status"] = json!("mixed_fields");
        } else {
            let frame = if xy {
                "xy"
            } else if dot {
                "dot"
            } else {
                "position"
            };
            match canvas.include(d) {
                Axis::Unmarked => row["frame"] = json!(frame),
                Axis::Up => row["frame"] = json!(format!("{frame}_up")),
                Axis::Down => row["frame"] = json!(format!("{frame}_down")),
                Axis::Unknown => row["coordinate_status"] = json!("unknown_axis"),
                Axis::Conflict => row["coordinate_status"] = json!("conflicting_axes"),
            }
        }
    } else {
        row["frame"] = json!("pad_center");
        row["layer_id"] = json!(t["layer_id"].as_i64());
        row["shape"] = json!(text(&t["shape"]));
        row["width"] = numeric(&t["width"]);
        row["height"] = numeric(&t["height"]);
        row["additional_geometry"] = json!(
            !d["hole"].is_null()
                || d.get("specialPad")
                    .is_some_and(|p| p.as_array().is_none_or(|v| !v.is_empty()))
        );
    }
    if row["coordinate_status"] != "present" || row["frame"].is_null() {
        row["x"] = Value::Null;
        row["y"] = Value::Null;
    }
    row
}

impl Index {
    pub(super) fn read(doc: &Section, pin: bool, issues: &mut Vec<Value>) -> Result<Self, Problem> {
        if doc.status != "present" {
            return Ok(Self::default());
        }
        let kind = if pin { "PIN" } else { "PAD" };
        let mut index = Self::default();
        let mut attrs = BTreeMap::<String, Vec<&Record>>::new();
        let mut parts = BTreeSet::new();
        for &r in &doc.rows {
            if pin && r.header["type"] == "CANVAS" {
                index.canvas_axis = index.canvas_axis.include(&r.data);
            }
            if pin && r.header["type"] == "ATTR" && !r.data["parentId"].is_null() {
                attrs
                    .entry(r.data["parentId"].to_string())
                    .or_default()
                    .push(r);
            }
            if r.header["type"] == "PART"
                && let Some(id) = text(&r.header["id"])
            {
                parts.insert(id);
            }
        }
        if doc.canvas_conflict {
            index.canvas_axis = Axis::Conflict;
        }
        for &r in doc.rows.iter().filter(|r| r.header["type"] == kind) {
            index.total += 1;
            if index.total > 10_000 {
                return Err(LIMIT);
            }
            let related = attrs
                .get(&r.header["id"].to_string())
                .map_or(&[][..], Vec::as_slice);
            let t = library::terminal(r, related);
            let Some(number) = text(&t["number"]) else {
                if !pin && t["number_status"] == "missing" {
                    index.unnumbered_pads += 1;
                    issues.push(json!({"kind":kind,"source":source(r),"reason":"unnumbered_pad","number_status":"missing"}));
                    continue;
                }
                index.uncertain += 1;
                issues.push(json!({"kind":kind,"source":source(r),"reason":"unavailable_number",
                    "number_status":if t["number_status"]=="present"{json!("oversized")}else{t["number_status"].clone()}}));
                continue;
            };
            let data = fields(r, &t, pin, &parts, index.canvas_axis);
            let names = if pin { PIN_FIELDS } else { PAD_FIELDS };
            let missing: Vec<_> = names
                .iter()
                .copied()
                .filter(|k| data[*k].is_null())
                .collect();
            if !missing.is_empty()
                || data["part_resolved"] == false
                || data["additional_geometry"] == true
            {
                issues.push(json!({"kind":kind,"source":source(r),"number":number,"reason":"limited_terminal_evidence",
                    "missing_fields":missing,"coordinate_status":data["coordinate_status"],
                    "part_resolved":data["part_resolved"],"additional_geometry":data["additional_geometry"]}));
            }
            index
                .groups
                .entry(number.to_owned())
                .or_default()
                .push(data);
        }
        index.available = index.total != 0;
        if !index.available {
            issues.push(json!({"kind":kind,"reason":"no_terminals","source":doc.meta.map(source)}));
        }
        for (number, group) in index.groups.iter().filter(|(_, v)| v.len() > 1) {
            for terminal in group {
                issues.push(json!({"kind":kind,"number":number,"source":terminal["source"],"reason":"duplicate_number","count":group.len()}));
            }
        }
        Ok(index)
    }
    fn count(&self, n: &str) -> Option<usize> {
        self.available
            .then(|| self.groups.get(n).map_or(0, Vec::len))
    }
    fn unique(&self, n: &str) -> Option<&Value> {
        self.groups.get(n).filter(|v| v.len() == 1).map(|v| &v[0])
    }
    fn complete(&self) -> bool {
        self.available && self.uncertain == 0 && !self.groups.is_empty()
    }
}

fn numbers(n: &str, s: &Side) -> Value {
    let pins = s.pins.count(n);
    let pads = s.pads.count(n);
    let status = if pins.is_some_and(|n| n > 1) || pads.is_some_and(|n| n > 1) {
        "duplicate"
    } else if !s.pins.complete() || !s.pads.complete() {
        "uncertain"
    } else {
        match (pins, pads) {
            (Some(1), Some(1)) => "one_each",
            (Some(1), _) => "pin_only",
            (_, Some(1)) => "pad_only",
            _ => "absent",
        }
    };
    json!({"pins":pins,"pads":pads,"status":status})
}

// Keep the original frame labels in the result. Only the comparison treats
// unmarked coordinates as Y up, matching the file connection reader.
fn comparable_frame(row: &Value) -> Option<&str> {
    row["frame"]
        .as_str()
        .map(|frame| frame.trim_end_matches("_up"))
}

fn pair(n: &str, a: &Index, b: &Index, pin: bool) -> Value {
    let left = a.unique(n);
    let right = b.unique(n);
    let mut changed = Vec::new();
    let mut unknown = Vec::new();
    let status = if a.count(n).is_some_and(|c| c > 1) || b.count(n).is_some_and(|c| c > 1) {
        "duplicate"
    } else if !a.complete() || !b.complete() {
        "uncertain"
    } else if let (Some(x), Some(y)) = (left, right) {
        let same_frame =
            comparable_frame(x).is_some_and(|frame| Some(frame) == comparable_frame(y));
        for &key in if pin { PIN_FIELDS } else { PAD_FIELDS } {
            if x[key].is_null()
                || y[key].is_null()
                || !same_frame && matches!(key, "x" | "y" | "rotation")
            {
                unknown.push(key);
            } else if x[key] != y[key]
                && (!x[key].is_number() || x[key].as_f64() != y[key].as_f64())
            {
                changed.push(key);
            }
        }
        if !changed.is_empty() {
            "changed"
        } else if !unknown.is_empty()
            || x["part_resolved"] == false
            || y["part_resolved"] == false
            || x["additional_geometry"] == true
            || y["additional_geometry"] == true
        {
            "uncertain"
        } else {
            "same_fields"
        }
    } else if left.is_some() {
        "before_only"
    } else {
        "after_only"
    };
    json!({"number":n,"before_count":a.count(n),"after_count":b.count(n),"before":left,"after":right,
        "status":status,"changed_fields":changed,"unknown_fields":unknown})
}

pub(super) fn compare(query: &Compare, a: &Side, b: &Side) -> Value {
    let mut all = BTreeSet::<&String>::new();
    if query.view != View::Pads {
        all.extend(a.pins.groups.keys().chain(b.pins.groups.keys()));
    }
    if query.view != View::Pins {
        all.extend(a.pads.groups.keys().chain(b.pads.groups.keys()));
    }
    let keys = all
        .into_iter()
        .filter(|n| query.number.as_ref().is_none_or(|v| n.as_str() == v.trim()))
        .collect::<Vec<_>>();
    let mut page = query.page.rows(&keys);
    for row in page["items"].as_array_mut().expect("page") {
        let n = row.as_str().expect("number");
        *row = match query.view {
            View::Pins => pair(n, &a.pins, &b.pins, true),
            View::Pads => pair(n, &a.pads, &b.pads, false),
            _ => {
                let before = numbers(n, a);
                let after = numbers(n, b);
                let known = a.pins.complete()
                    && a.pads.complete()
                    && b.pins.complete()
                    && b.pads.complete();
                json!({"number":n,"before":before,"after":after,"counts_changed":known.then_some(before!=after)})
            }
        };
    }
    page
}
