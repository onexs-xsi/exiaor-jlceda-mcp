//! One project-local rectangular symbol with a matching, unconnected top-side SMD footprint.
#[cfg(test)]
mod tests;
use super::{
    Access, Action, MAX_LABEL_BYTES, Outcome, Plan, Problem, Project, STALE, TTL, document, edit,
    epoch, record, sha256,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Use an existing page title, a name, a value and an ASCII letter-plus-digit designator up to 512 bytes. Supply positive even body dimensions, positive pin length and 1 to 1024 unique terminals with distinct side positions and separated pads.",
};

#[derive(
    Deserialize, Serialize, schemars::JsonSchema, Clone, Copy, PartialEq, Eq, Ord, PartialOrd,
)]
#[serde(rename_all = "snake_case")]
enum Side {
    Left,
    Right,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Terminal {
    /// Unique number shared by this pin and its corresponding pad. Leading zeroes are significant.
    number: String,
    /// Pin name.
    name: String,
    /// Body side. Pins extend horizontally outward from the rectangle.
    side: Side,
    /// Y relative to the symbol center, in 10 mil. Strictly inside its top and bottom edges.
    pin_y: i32,
    /// Pad center X in footprint-local mil.
    pad_x: i32,
    /// Pad center Y in footprint-local mil.
    pad_y: i32,
    /// Positive rectangular pad width in mil.
    pad_width: i32,
    /// Positive rectangular pad height in mil.
    pad_height: i32,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// Complete file.create_preview input for a new project.
    project: super::Request,
    /// Exact title of the target page in project.pages.
    page: String,
    /// Local device name, also used for the symbol and footprint titles.
    name: String,
    /// Explicit designator of up to 512 bytes, with ASCII letters followed by ASCII digits.
    designator: String,
    /// Initial Value attribute on the device and its single placed instance.
    value: String,
    /// Symbol center X on the sheet in 10 mil.
    x: i32,
    /// Symbol center Y on the sheet in 10 mil.
    y: i32,
    /// Positive even symbol body width in 10 mil.
    body_width: i32,
    /// Positive even symbol body height in 10 mil.
    body_height: i32,
    /// Positive horizontal pin length in 10 mil.
    pin_length: i32,
    /// 1 to 1024 uniquely numbered pin/pad pairs. Pads must not overlap or touch.
    terminals: Vec<Terminal>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// Exact request returned by file.design_preview.
    request: Request,
    /// Matching plan ID valid for ten minutes.
    plan_id: String,
}

#[derive(Serialize)]
struct Pair {
    number: String,
    pin_id: String,
    pad_id: String,
    pin_x: i32,
    pin_y: i32,
    page_x: i32,
    page_y: i32,
    pad_x: i32,
    pad_y: i32,
}

struct Design {
    base: Plan,
    document_id: String,
    device: String,
    symbol: String,
    footprint: String,
    part: String,
    component: String,
    value_id: String,
    terminals: Vec<Pair>,
}

fn valid(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && !s.chars().any(char::is_control)
}
fn intersect(a: &Terminal, b: &Terminal) -> bool {
    let overlap = |x: i32, y: i32, w: i32, h: i32| {
        2 * (i64::from(x) - i64::from(y)).abs() <= i64::from(w) + i64::from(h)
    };
    overlap(a.pad_x, b.pad_x, a.pad_width, b.pad_width)
        && overlap(a.pad_y, b.pad_y, a.pad_height, b.pad_height)
}

impl Request {
    fn validate(&self) -> Result<&str, Problem> {
        let prefix = self
            .designator
            .trim_end_matches(|c: char| c.is_ascii_digit());
        if self.designator.len() > MAX_LABEL_BYTES
            || prefix.is_empty()
            || prefix.len() == self.designator.len()
            || !prefix.bytes().all(|b| b.is_ascii_alphabetic())
            || !valid(&self.name)
            || !valid(&self.value)
            || [self.body_width, self.body_height]
                .iter()
                .any(|n| *n <= 0 || *n % 2 != 0)
            || self.pin_length <= 0
            || !(1..=1024).contains(&self.terminals.len())
        {
            return Err(INVALID);
        }
        let mut numbers = BTreeSet::new();
        let mut anchors = BTreeSet::new();
        for (n, t) in self.terminals.iter().enumerate() {
            if !valid(&t.number)
                || !valid(&t.name)
                || !numbers.insert(&t.number)
                || !anchors.insert((t.side, t.pin_y))
                || !(-self.body_height / 2 < t.pin_y && t.pin_y < self.body_height / 2)
                || t.pad_width <= 0
                || t.pad_height <= 0
                || self.terminals[..n].iter().any(|other| intersect(t, other))
            {
                return Err(INVALID);
            }
        }
        Ok(prefix)
    }

    fn prepare(&self, expires: u64) -> Result<Design, Problem> {
        let prefix = self.validate()?;
        let mut base = self.project.prepare(expires)?;
        let page = base
            .pages
            .iter()
            .find(|p| p.title == self.page)
            .ok_or(INVALID)?;
        let document_id = page.document_id.clone();
        let z = page.text_ids.len() + page.wires.len() + 1;
        let file = format!("sch/{}/{}.esch2", self.project.schematic, self.page);
        let original = base.files.get_mut(&file).ok_or(INVALID)?;
        let mut sheet: Vec<String> = original
            .lines()
            .map(|s| s.trim_end_matches('|').to_owned())
            .collect();
        let mut used = BTreeSet::from([base.board.clone(), base.schematic.clone()]);
        for p in &base.pages {
            used.insert(p.document_id.clone());
            used.extend(p.text_ids.iter().cloned());
            for wire in &p.wires {
                used.extend([
                    wire.wire_id.clone(),
                    wire.line_id.clone(),
                    wire.attribute_id.clone(),
                ]);
            }
        }
        let mut id = |kind: &str, index: usize| {
            let seed = json!(["embedded", document_id, self.name, kind, index]);
            let key = sha256(seed.to_string().as_bytes())[..16].to_owned();
            used.insert(key.clone()).then_some(key).ok_or(INVALID)
        };
        let device = id("device", 0)?;
        let symbol = id("symbol", 0)?;
        let footprint = id("footprint", 0)?;
        let part = format!("pid{}", id("part", 0)?);
        let component = id("component", 0)?;
        let value_id = id("value", 0)?;
        // This header was just generated by the project builder. Reuse its writer identity.
        let (_, header) = sheet[0].split_once("||").ok_or(INVALID)?;
        let header: Value = serde_json::from_str(header).map_err(|_| INVALID)?;
        let client = header["client"].as_str().ok_or(INVALID)?;
        let ms = (expires - TTL) * 1000;
        let mut sym = document("SYMBOL", &symbol, client, ms);
        let mut fp = document("FOOTPRINT", &footprint, client, ms);
        let mut dev = document("DEVICE", &device, client, ms);
        let (w, h) = (self.body_width / 2, self.body_height / 2);
        let reach = w.checked_add(self.pin_length).ok_or(INVALID)?;
        record(
            &mut sym,
            "CANVAS",
            "CANVAS",
            json!({"originX":0,"originY":0}),
        );
        record(
            &mut sym,
            "META",
            "META",
            json!({"title":self.name,"docType":2,"source":"","tags":[]}),
        );
        record(&mut sym, "PART", &part, json!({"BBOX":[-reach,-h,reach,h]}));
        record(
            &mut sym,
            "RECT",
            &id("body", 0)?,
            json!({"partId":part,"dotX1":-w,"dotX2":w,"dotY1":h,"dotY2":-h,
            "strokeWidth":1,"strokeStyle":"SOLID","fillStyle":"NONE","radiusX":0,"radiusY":0,"rotation":0,
            "zIndex":1,"groupId":"","locked":false}),
        );
        record(
            &mut fp,
            "CANVAS",
            "CANVAS",
            json!({"originX":0,"originY":0,"unit":"mil"}),
        );
        record(
            &mut fp,
            "META",
            "META",
            json!({"title":self.name,"docType":4,"source":"","tags":[]}),
        );
        let mut terminals = vec![];
        for (n, t) in self.terminals.iter().enumerate() {
            let pin_id = id("pin", n)?;
            let pad_id = id("pad", n)?;
            let (pin_x, rotation) = if t.side == Side::Left {
                (-reach, 0)
            } else {
                (reach, 180)
            };
            let pin_y = t.pin_y;
            let page_x = self.x.checked_add(pin_x).ok_or(INVALID)?;
            let page_y = self.y.checked_add(pin_y).ok_or(INVALID)?;
            record(
                &mut sym,
                "PIN",
                &pin_id,
                json!({"partId":part,"dotX":pin_x,"dotY":pin_y,
                "length":self.pin_length,"rotation":rotation,"display":true,"locked":false,"groupId":"","zIndex":n+2}),
            );
            let direction = if t.side == Side::Left { 1 } else { -1 };
            for (key, value, visible) in [
                ("Pin Number", t.number.as_str(), true),
                ("Pin Name", t.name.as_str(), true),
                ("Pin Type", "", false),
            ] {
                let offset = if key == "Pin Number" {
                    self.pin_length / 2
                } else {
                    self.pin_length
                };
                let align = if (key == "Pin Number") == (t.side == Side::Left) {
                    "RIGHT_BOTTOM"
                } else {
                    "LEFT_BOTTOM"
                };
                record(
                    &mut sym,
                    "ATTR",
                    &id(key, n)?,
                    json!({"key":key,"value":value,"partId":part,"parentId":pin_id,
                    "x":visible.then_some(pin_x+direction*offset),"y":visible.then_some(pin_y),"rotation":0,
                    "align":align,"fontSize":8,"keyVisible":false,"valueVisible":visible,"zIndex":n+2}),
                );
            }
            record(
                &mut fp,
                "PAD",
                &pad_id,
                json!({"num":t.number,"centerX":t.pad_x,"centerY":t.pad_y,"padAngle":0,
                "layerId":1,"netName":"","groupId":0,"zIndex":n+1,"hole":null,"locked":false,"specialPad":[],
                "padOffsetX":0,"padOffsetY":0,"relativeAngle":0,"padType":0,
                "defaultPad":{"padType":"RECT","width":t.pad_width,"height":t.pad_height,"radius":0}}),
            );
            terminals.push(Pair {
                number: t.number.clone(),
                pin_id,
                pad_id,
                pin_x,
                pin_y,
                page_x,
                page_y,
                pad_x: t.pad_x,
                pad_y: t.pad_y,
            });
        }
        let pattern = format!("{prefix}?");
        for (key, value) in [("Name", &self.name), ("Designator", &pattern)] {
            record(
                &mut sym,
                "ATTR",
                &id("symbol_attribute", usize::from(key == "Name"))?,
                json!({"partId":part,"parentId":part,
                "key":key,"value":value,"keyVisible":false,"valueVisible":false,"x":null,"y":null,"rotation":0}),
            );
        }
        record(
            &mut dev,
            "META",
            "META",
            json!({"title":self.name,"source":"","tags":[],
            "attributes":{"Name":self.name,"Designator":pattern,"Value":self.value,"Footprint":footprint,"Symbol":symbol}}),
        );
        let device_name = json!({"name":self.name,"uuid":device,"source":""}).to_string();
        record(
            &mut sheet,
            "COMPONENT",
            &component,
            json!({"partId":part,"x":self.x,"y":self.y,"rotation":0,
            "isMirror":false,"zIndex":z,"locked":false,"attrs":{"DeviceName":device_name,"Devices":"[]","Symbols":"[]","Footprints":"[]"}}),
        );
        let top = self.y.checked_add(h + 10).ok_or(INVALID)?;
        let bottom = self.y.checked_sub(h + 10).ok_or(INVALID)?;
        for (key, value, y) in [
            ("Symbol", &symbol, None),
            ("Device", &device, None),
            ("Footprint", &footprint, None),
            ("Name", &self.name, None),
            ("Designator", &self.designator, Some(top)),
            ("Value", &self.value, Some(bottom)),
        ] {
            let key_id = if key == "Value" {
                value_id.clone()
            } else {
                id(key, 0)?
            };
            record(
                &mut sheet,
                "ATTR",
                &key_id,
                json!({"parentId":component,"key":key,"value":value,
                "x":y.map(|_|self.x),"y":y,"rotation":0,"align":"CENTER_MIDDLE","fontSize":9,
                "keyVisible":false,"valueVisible":y.is_some(),"locked":false,"zIndex":z}),
            );
        }
        *original = [sym, fp, dev, sheet].concat().join("|\n");
        if base
            .files
            .iter()
            .filter(|(name, _)| name.contains('/'))
            .map(|(_, s)| s.lines().count())
            .sum::<usize>()
            > 250_000
        {
            return Err(crate::eprj::source::LIMIT);
        }
        edit::validate(&base.files)?;
        let binding = json!(["file.design_preview", base.id, self, expires]);
        base.id = format!("{expires}-{}", sha256(binding.to_string().as_bytes()));
        Ok(Design {
            base,
            document_id,
            device,
            symbol,
            footprint,
            part,
            component,
            value_id,
            terminals,
        })
    }
}

impl Design {
    fn summary(&self) -> Value {
        let mut result = self.base.summary();
        result["document_id"] = json!(self.document_id);
        result["device_id"] = json!(self.device);
        result["symbol_id"] = json!(self.symbol);
        result["footprint_id"] = json!(self.footprint);
        result["component_id"] = json!(self.component);
        result["value_attribute_id"] = json!(self.value_id);
        result["terminals"] = json!(self.terminals);
        result["units"] = json!({"symbol":"10 mil","sheet":"10 mil","footprint":"mil"});
        result["scope"] = json!(
            "Project-local single-part symbol and top SMD pads. No PCB placement, model, connectivity, assembly, layout or desktop validation."
        );
        result
    }

    fn verified(&self, r: &Request, p: &Project) -> bool {
        let docs = &p.log.docs;
        for (id, kind) in [
            (&self.device, "DEVICE"),
            (&self.symbol, "SYMBOL"),
            (&self.footprint, "FOOTPRINT"),
            (&self.document_id, "SCH_PAGE"),
        ] {
            if !docs
                .get(id)
                .is_some_and(|d| d.doc_type == kind && d.deleted == Some(false) && d.conflicts == 0)
            {
                return false;
            }
        }
        let mut records = BTreeMap::new();
        let mut attrs = BTreeMap::new();
        for row in p.log.effective() {
            let doc = row.document_id.as_str();
            if row.header["type"] == "ATTR" {
                if let (Some(parent), Some(key)) =
                    (row.data["parentId"].as_str(), row.data["key"].as_str())
                {
                    attrs.insert((doc, parent, key), &row.data["value"]);
                }
            } else if let (Some(kind), Some(id)) =
                (row.header["type"].as_str(), row.header["id"].as_str())
            {
                records.insert((doc, kind, id), &row.data);
            }
        }
        let has = |doc: &str, parent: &str, key: &str, value: &str| {
            attrs
                .get(&(doc, parent, key))
                .is_some_and(|v| v.as_str() == Some(value))
        };
        let data = |doc: &str, kind: &str, id: &str| {
            records
                .get(&(doc, kind, id))
                .copied()
                .unwrap_or(&Value::Null)
        };
        let instance = data(&self.document_id, "COMPONENT", &self.component);
        let library = &data(&self.device, "META", "META")["attributes"];
        if instance["partId"] != self.part
            || instance["x"] != r.x
            || instance["y"] != r.y
            || !data(&self.symbol, "PART", &self.part).is_object()
            || library["Symbol"] != self.symbol
            || library["Footprint"] != self.footprint
            || library["Value"] != r.value
            || !p.log.effective().any(|v| {
                v.document_id == self.document_id
                    && v.header["id"] == self.value_id
                    && v.data["key"] == "Value"
            })
        {
            return false;
        }
        for (key, value) in [
            ("Device", &self.device),
            ("Symbol", &self.symbol),
            ("Footprint", &self.footprint),
            ("Designator", &r.designator),
            ("Value", &r.value),
        ] {
            if !has(&self.document_id, &self.component, key, value) {
                return false;
            }
        }
        for (input, t) in r.terminals.iter().zip(&self.terminals) {
            let pin = data(&self.symbol, "PIN", &t.pin_id);
            let pad = data(&self.footprint, "PAD", &t.pad_id);
            if pin["partId"] != self.part
                || pin["dotX"] != t.pin_x
                || pin["dotY"] != t.pin_y
                || pin["length"] != r.pin_length
                || !has(&self.symbol, &t.pin_id, "Pin Number", &input.number)
                || !has(&self.symbol, &t.pin_id, "Pin Name", &input.name)
                || pad["num"] != input.number
                || pad["layerId"] != 1
                || pad["centerX"] != input.pad_x
                || pad["centerY"] != input.pad_y
                || pad["defaultPad"]["width"] != input.pad_width
                || pad["defaultPad"]["height"] != input.pad_height
            {
                return false;
            }
        }
        true
    }
}

impl Request {
    fn preview(self) -> Outcome {
        let expires = epoch()? + TTL;
        let design = self.prepare(expires)?;
        let mut result = design.summary();
        result["request"] = json!(self);
        result["expires_unix"] = json!(expires);
        result["applied"] = json!(false);
        Ok(result)
    }
}

impl Apply {
    fn apply(self) -> Outcome {
        let expires = crate::state::parse_plan(&self.plan_id)?;
        let now = epoch()?;
        if expires <= now || expires > now + TTL {
            return Err(STALE);
        }
        let design = self.request.prepare(expires)?;
        if design.base.id != self.plan_id || epoch()? >= expires {
            return Err(STALE);
        }
        let project = edit::publish(&design.base.output, &design.base.files)?;
        if !design.verified(&self.request, &project) {
            return Err(edit::UNVERIFIED);
        }
        let mut result = design.summary();
        result["applied"] = json!(true);
        result["verified"] = json!(true);
        result["output_dir"] = json!(self.request.project.output_dir);
        result["output_sha256"] = json!(project.source.sha256);
        Ok(result)
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.preview())
            .await
            .map_err(|_| crate::eprj::WORKER)?
    }
}
impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.apply())
            .await
            .map_err(|_| edit::UNVERIFIED)?
    }
}
