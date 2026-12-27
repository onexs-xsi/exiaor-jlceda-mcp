//! Project-embedded library records, in local symbol and footprint coordinates.
#[cfg(test)]
mod tests;
use super::{
    Action, Outcome, Paging, Problem, Project, WORKER,
    log::{Document, Record},
    matches,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};

#[derive(Deserialize, Serialize, Default, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Device links and number comparison across all symbol parts. Null means unavailable.
    #[default]
    Devices,
    /// Embedded symbol documents and pin number counts.
    Symbols,
    /// Embedded footprints and pad number counts. The canvas unit affects display only.
    Footprints,
    /// Symbol pin endpoints, lengths in 10 mil, rotations in degrees, and direct attributes.
    Pins,
    /// Footprint pad centers and nominal default pad sizes in mil, angles in degrees.
    Pads,
    /// Individual DEVICE META.attributes with source locations.
    Attributes,
    /// DEVICE model declaration. Only short ID tokens, plain titles and transforms with nine finite numbers are shown. No model lookup or fit check.
    Models,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Absolute path to a local .eprj3 index or its project directory.
    path: PathBuf,
    /// Defaults to devices. Only embedded documents are inspected.
    #[serde(default)]
    view: View,
    /// Exact source document UUID. Use the symbol ID for pins, footprint ID for pads, device ID for attributes and models.
    document_id: Option<String>,
    /// Exact trimmed pin or pad number as text, preserving leading zeroes. Pins and pads only.
    number: Option<String>,
    #[serde(flatten)]
    page: Paging,
}

fn source(r: &Record) -> Value {
    json!({"file":r.file,"line":r.line,"id":r.header["id"]})
}

pub(super) fn label(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        // A float may be a rounded out-of-range integer. Only integer tokens
        // retain an exact numeric identity, as in board PAD_NET records.
        Value::Number(n) if n.is_i64() || n.is_u64() => Some(n.to_string()),
        _ => None,
    }
}

fn optional_number(value: &Value) -> Result<Option<String>, ()> {
    match value {
        Value::Null => Ok(None),
        Value::String(s) if s.trim().is_empty() => Ok(None),
        _ => label(value).map(Some).ok_or(()),
    }
}

// A readable object can explicitly omit its number. A non-object PAD has
// no usable fields, so its number cannot be ruled out as a competing match.
pub(super) fn pad_number(data: &Value) -> Result<Option<String>, ()> {
    let pad = data.as_object().ok_or(())?;
    optional_number(pad.get("num").unwrap_or(&Value::Null))
}

fn pin_field(attrs: &[&Record], keys: [&str; 2], part: &Value) -> (Value, Value, bool) {
    let mut values = vec![];
    let mut sources = vec![];
    for r in attrs {
        if r.data["key"]
            .as_str()
            .is_some_and(|key| keys.contains(&key))
        {
            if r.data["partId"]
                .as_str()
                .is_some_and(|id| !id.is_empty() && part != id)
            {
                return (Value::Null, json!([source(r)]), true);
            }
            values.push(&r.data["value"]);
            sources.push(source(r));
        }
    }
    let first = values.first().copied().unwrap_or(&Value::Null);
    let ambiguous = values.iter().any(|v| *v != first);
    (
        if ambiguous {
            Value::Null
        } else {
            first.clone()
        },
        Value::Array(sources),
        ambiguous,
    )
}

pub(super) fn terminal(r: &Record, attrs: &[&Record]) -> Value {
    let data = &r.data;
    let is_pin = r.doc_type == "SYMBOL";
    let mut item = json!({"document_id":r.document_id,"id":r.header["id"],"source":source(r)});
    let (number, sources, ambiguous) = if is_pin {
        let (name, from, uncertain) = pin_field(attrs, ["Pin Name", "NAME"], &data["partId"]);
        item["name"] = name;
        item["name_sources"] = from;
        item["name_ambiguous"] = json!(uncertain);
        item["part_id"] = data["partId"].clone();
        item["length"] = data["length"].clone();
        item["rotation"] = data["rotation"].clone();
        let (value, sources, ambiguous) =
            pin_field(attrs, ["Pin Number", "NUMBER"], &data["partId"]);
        (optional_number(&value), sources, ambiguous)
    } else {
        item["rotation"] = data["padAngle"].clone();
        item["layer_id"] = data["layerId"].clone();
        item["shape"] = data["defaultPad"]["padType"].clone();
        item["width"] = data["defaultPad"]["width"].clone();
        item["height"] = data["defaultPad"]["height"].clone();
        (pad_number(data), json!([source(r)]), false)
    };
    let (number, status) = match number {
        _ if ambiguous => (None, "ambiguous"),
        Ok(Some(n)) => (Some(n), "present"),
        Ok(None) => (None, "missing"),
        Err(()) => (None, "invalid"),
    };
    item["number_status"] = json!(status);
    item["number"] = json!(number);
    item["number_sources"] = sources;
    let pairs = if is_pin {
        item["y_axis_direction"] = data["yAxisDirection"].clone();
        &[("dotX", "dotY"), ("positionX", "positionY"), ("x", "y")][..]
    } else {
        &[("centerX", "centerY")][..]
    };
    let mut coordinates = None;
    let mut state = "missing";
    for &(x, y) in pairs {
        if data.get(x).is_none() && data.get(y).is_none() {
            continue;
        }
        if !data[x].is_number() || !data[y].is_number() {
            state = "invalid";
            break;
        }
        let pair = (&data[x], &data[y]);
        if coordinates.is_some_and(|p| p != pair) {
            state = "ambiguous";
            break;
        }
        coordinates = Some(pair);
        state = "present";
    }
    item["coordinate_status"] = json!(state);
    if let Some((x, y)) = coordinates
        && state == "present"
    {
        item["x"] = x.clone();
        item["y"] = y.clone();
    }
    item
}

struct Embedded<'a> {
    doc: &'a Document,
    status: &'static str,
    meta: Option<&'a Record>,
    terminals: Vec<Value>,
    display_unit: Value,
}

impl<'a> Embedded<'a> {
    fn new(doc: &'a Document, rows: &[&'a Record]) -> Self {
        let mut metas = rows.iter().copied().filter(|r| r.header["type"] == "META");
        let mut meta = metas.next();
        let status = if doc.deleted == Some(true) {
            "deleted"
        } else if doc.conflicts > 0 {
            "conflict"
        } else if metas.next().is_some() {
            meta = None;
            "ambiguous_metadata"
        } else if meta.is_none() {
            "missing_metadata"
        } else {
            "present"
        };
        let mut attrs = BTreeMap::<String, Vec<_>>::new();
        let mut display_unit = Value::Null;
        for &r in rows {
            if r.header["type"] == "ATTR" && !r.data["parentId"].is_null() {
                attrs
                    .entry(r.data["parentId"].to_string())
                    .or_default()
                    .push(r);
            } else if r.header["type"] == "CANVAS" {
                display_unit = r.data["unit"].clone();
            }
        }
        let mut terminals = vec![];
        for &r in rows {
            if (doc.doc_type == "SYMBOL" && r.header["type"] == "PIN")
                || (doc.doc_type == "FOOTPRINT" && r.header["type"] == "PAD")
            {
                let fields = attrs
                    .get(&r.header["id"].to_string())
                    .map_or(&[][..], Vec::as_slice);
                let mut item = terminal(r, fields);
                item["document_status"] = json!(status);
                terminals.push(item);
            }
        }
        terminals.sort_by_cached_key(|r| r["id"].to_string());
        Self {
            doc,
            status,
            meta,
            terminals,
            display_unit,
        }
    }

    fn base(&self) -> Value {
        json!({"id":self.doc.id,"title":self.doc.title,"files":self.doc.files,"status":self.status,
            "conflicts":self.doc.conflicts,"meta_source":self.meta.map(source)})
    }

    fn attributes(&self) -> &Value {
        self.meta
            .map(|r| &r.data["attributes"])
            .unwrap_or(&Value::Null)
    }

    fn counts(&self) -> Value {
        let mut row = self.base();
        let mut counts = BTreeMap::new();
        let mut missing = 0;
        let mut uncertain = 0;
        for terminal in &self.terminals {
            if let Some(number) = terminal["number"].as_str() {
                *counts.entry(number).or_insert(0usize) += 1;
            } else if terminal["number_status"] == "missing" {
                missing += 1;
            } else {
                uncertain += 1;
            }
        }
        row["display_unit"] = self.display_unit.clone();
        row["terminals"] = json!(self.terminals.len());
        row["unnumbered"] = json!(missing);
        row["uncertain_numbers"] = json!(uncertain);
        row["duplicate_numbers"] = json!(
            counts
                .into_iter()
                .filter(|(_, n)| *n > 1)
                .map(|(k, _)| k)
                .collect::<Vec<_>>()
        );
        row
    }

    fn uncertain_numbers(&self) -> bool {
        self.terminals
            .iter()
            .any(|r| r["number_status"] != "present" && r["number_status"] != "missing")
    }
}

type Index<'a> = BTreeMap<&'a str, Embedded<'a>>;

fn device(d: &Embedded, index: &Index, project: &Project) -> Value {
    let attrs = d.attributes();
    let mut row = d.base();
    row["attributes_available"] = json!(attrs.is_object());
    row["supplier_part"] = attrs["Supplier Part"].clone();
    row["manufacturer_part"] = attrs["Manufacturer Part"].clone();
    let link = |field: &str, kind: &str| {
        let value = &attrs[field];
        let id = value.as_str().filter(|s| !s.trim().is_empty());
        let target = id
            .and_then(|s| index.get(s))
            .filter(|t| t.doc.doc_type == kind);
        let status = if d.status != "present" || !attrs.is_object() {
            "unavailable"
        } else if let Some(t) = target {
            t.status
        } else if let Some(id) = id {
            if project.log.docs.contains_key(id) {
                "wrong_type"
            } else {
                "missing"
            }
        } else if value.is_null() || value.is_string() {
            "unspecified"
        } else {
            "invalid"
        };
        (
            json!({"id":id,"status":status,"terminals":target.map(|t|t.terminals.len())}),
            target,
        )
    };
    let (symbol, pins) = link("Symbol", "SYMBOL");
    let (footprint, pads) = link("Footprint", "FOOTPRINT");
    row["symbol"] = symbol;
    row["footprint"] = footprint;
    if let Some(a) = pads.filter(|a| a.status == "present") {
        row["footprint"]["unnumbered"] = json!(
            a.terminals
                .iter()
                .filter(|t| t["number_status"] == "missing")
                .count()
        );
    }
    row["number_comparison"] = Value::Null;
    let comparison = match (pins, pads) {
        _ if d.status != "present" || !attrs.is_object() => "unavailable_device",
        (Some(p), Some(a)) if p.status == "present" && a.status == "present" => {
            if p.terminals.is_empty() || a.terminals.is_empty() {
                "no_terminals"
            } else if p.uncertain_numbers() || a.uncertain_numbers() {
                "uncertain_numbers"
            } else if a.terminals.iter().all(|t| t["number_status"] == "missing") {
                "no_numbered_pads"
            } else {
                let values = |doc: &Embedded| {
                    doc.terminals
                        .iter()
                        .map(|t| json!({"number":t["number"]}))
                        .collect::<Vec<_>>()
                };
                let data = json!({"pins":values(p),"pads":values(a)});
                row["number_comparison"] =
                    crate::terminals::summary(&data)["number_comparison"].take();
                "compared"
            }
        }
        _ => "unresolved_reference",
    };
    row["comparison_status"] = json!(comparison);
    row
}

pub(super) fn model_values(s: &str) -> Option<[f64; 9]> {
    if s.len() > 512 {
        return None;
    }
    let mut input = s.split(',');
    let mut values = [0.0; 9];
    for item in &mut values {
        *item = input
            .next()?
            .trim()
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite())?;
    }
    input.next().is_none().then_some(values)
}

fn transform_format(value: &Value) -> &'static str {
    match value {
        Value::Null => "absent",
        Value::String(s) if s.len() > 512 => "value_omitted",
        Value::String(s) if s.trim().is_empty() => "absent",
        Value::String(s) if s.trim_start().starts_with("v2:") => "unsupported_matrix",
        Value::String(s) => {
            if model_values(s).is_some() {
                "nine_numbers"
            } else {
                "invalid"
            }
        }
        _ => "unknown_format",
    }
}

fn model_text(value: &Value, allowed: fn(&str) -> bool) -> (&'static str, Option<&str>) {
    match value {
        Value::Null => ("absent", None),
        Value::String(s) if s.len() > 64 => ("value_omitted", None),
        Value::String(s) if s.trim().is_empty() => ("absent", None),
        Value::String(s) if allowed(s) => ("declared", Some(s)),
        Value::String(_) => ("value_omitted", None),
        _ => ("invalid", None),
    }
}

// Share a bounded declaration across library and placement summaries. A model
// token gives no evidence of a reachable resource or a usable transformation.
pub(super) fn set_model_declaration(row: &mut Value, attrs: &Value) {
    let (status, id) = model_text(&attrs["3D Model"], |s| {
        s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && s.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    });
    row["model_id"] = json!(id);
    row["model_status"] = json!(status);
    row["transform_format"] = json!(transform_format(&attrs["3D Model Transform"]));
}

fn model(d: &Embedded) -> Value {
    let mut row = d.base();
    let attrs = d.attributes();
    if d.status == "present" && attrs.is_object() {
        set_model_declaration(&mut row, attrs);
        let (status, title) = model_text(&attrs["3D Model Title"], |s| {
            s.starts_with(char::is_alphanumeric)
                && s.chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '(' | ')'))
        });
        row["model_title"] = json!(title);
        row["model_title_status"] = json!(status);
    } else {
        row["model_id"] = Value::Null;
        row["model_status"] = json!("unavailable");
        row["model_title"] = Value::Null;
        row["model_title_status"] = json!("unavailable");
        row["transform_format"] = json!("unavailable");
    }
    row["transform"] = if row["transform_format"] == "nine_numbers" {
        attrs["3D Model Transform"].clone()
    } else {
        Value::Null
    };
    row["geometry_checked"] = json!(false);
    let values = row["transform"].as_str().and_then(model_values);
    row["raw_parameters"] = json!(values);
    row["nonpositive_size_slots"] = json!(values.map(|v| {
        (0..3)
            .filter(|&i| v[i] <= 0.)
            .map(|i| i + 1)
            .collect::<Vec<_>>()
    }));
    row["rotation_order_verified"] = json!(false);
    row["assembly_verified"] = json!(false);
    row
}

impl Inspect {
    fn read(self) -> Outcome {
        use View::*;
        self.page.check()?;
        if self
            .document_id
            .as_deref()
            .is_some_and(|s| s.trim().is_empty())
            || self
                .number
                .as_deref()
                .is_some_and(|n| n.trim().is_empty() || !matches!(self.view, Pins | Pads))
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use nonblank document IDs and number filters only on pins or pads.",
            });
        }
        let project = Project::read(&self.path)?;
        let mut groups = BTreeMap::<_, Vec<_>>::new();
        for r in project
            .log
            .effective()
            .filter(|r| matches!(r.doc_type.as_str(), "DEVICE" | "SYMBOL" | "FOOTPRINT"))
        {
            groups.entry(r.document_id.as_str()).or_default().push(r);
        }
        let mut index = Index::new();
        for d in project
            .log
            .docs
            .values()
            .filter(|d| matches!(d.doc_type.as_str(), "DEVICE" | "SYMBOL" | "FOOTPRINT"))
        {
            let id = d.id.as_str();
            index.insert(
                id,
                Embedded::new(d, groups.get(id).map_or(&[], Vec::as_slice)),
            );
        }
        let mut rows = vec![];
        for (&id, d) in &index {
            if !matches(&self.document_id, id) {
                continue;
            }
            match (&self.view, d.doc.doc_type.as_str()) {
                (Devices, "DEVICE") => rows.push(json!(id)),
                (Models, "DEVICE") => rows.push(model(d)),
                (Attributes, "DEVICE") => {
                    if let Some(attrs) = d.attributes().as_object() {
                        for (key, value) in attrs {
                            rows.push(json!({"document_id":id,"key":key,"value":value,"status":d.status,"source":d.meta.map(source)}));
                        }
                    }
                }
                (Symbols, "SYMBOL") | (Footprints, "FOOTPRINT") => rows.push(d.counts()),
                (Pins, "SYMBOL") | (Pads, "FOOTPRINT") => {
                    for t in &d.terminals {
                        if self
                            .number
                            .as_deref()
                            .is_none_or(|n| t["number"] == n.trim())
                        {
                            rows.push(t.clone());
                        }
                    }
                }
                _ => {}
            }
        }
        let count = |kind: &str| index.values().filter(|d| d.doc.doc_type == kind).count();
        let mut result = self.page.rows(&rows);
        // Many devices can reference the same large terminal lists. Compare only the requested page.
        if self.view == Devices {
            for item in result["items"].as_array_mut().expect("paged devices") {
                let id = item.as_str().expect("device ID");
                *item = device(&index[id], &index, &project);
            }
        }
        result["view"] = json!(self.view);
        result["units"] = json!({"pins":"10 mil","pads":"mil","rotation":"deg"});
        result["summary"] = json!({"devices":count("DEVICE"),"symbols":count("SYMBOL"),"footprints":count("FOOTPRINT"),
            "scope":"Embedded documents including deletion and conflict status. All symbol parts together. Terminal numbers use trimmed text or exact JSON integers. Unnumbered pads are counted separately without inferring their purpose. Number matches do not prove a complete mapping, assembly or model fit."});
        Ok(project.report(result))
    }
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
