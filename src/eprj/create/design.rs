//! A shared project-local rectangular symbol and top-side SMD footprint, placed on one or more pages.
mod instances;
#[cfg(test)]
mod tests;
use super::{
    Access, Action, MAX_LABEL_BYTES, Outcome, Plan, Problem, Project, STALE, TTL, document, edit,
    epoch, record, sha256,
};
use crate::eprj::connections::placed_pin;
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "Supply a name, positive even body dimensions, positive pin length and 1 to 1024 terminals with unique numbers, distinct side positions and separated pads. Pin numbers and names need 1 to 512 UTF-8 bytes. Each placement needs an existing page, a value, a unique ASCII letter-plus-digit designator up to 512 bytes and a distinct center. Use rotation 0, 90, 180 or 270. Rotated bounds and label anchors must fit signed 32-bit coordinates.",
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
    /// Unique number shared by this pin and its corresponding pad, up to 512 UTF-8 bytes. Leading zeroes are significant.
    number: String,
    /// Nonblank pin name, up to 512 UTF-8 bytes.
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
    /// Exact page title for the first instance in project.pages.
    page: String,
    /// Local device name, also used for the symbol and footprint titles.
    name: String,
    /// First designator, ASCII letters then digits, up to 512 bytes. Its letters set the template prefix.
    designator: String,
    /// Initial Value attribute on the shared device and its first instance.
    value: String,
    /// Symbol center X on the sheet in 10 mil.
    x: i32,
    /// Symbol center Y on the sheet in 10 mil, positive upwards.
    y: i32,
    /// First instance, counterclockwise about its center in degrees. Use 0, 90, 180 or 270.
    #[serde(default)]
    #[schemars(extend("enum" = [0, 90, 180, 270]))]
    rotation: i32,
    /// Reflect the first instance left to right after rotation, before translation.
    #[serde(default)]
    mirror: bool,
    /// Positive even symbol body width in 10 mil.
    body_width: i32,
    /// Positive even symbol body height in 10 mil.
    body_height: i32,
    /// Positive horizontal pin length in 10 mil.
    pin_length: i32,
    /// 1 to 1024 uniquely numbered pin/pad pairs. Pads must not overlap or touch.
    terminals: Vec<Terminal>,
    /// Further instances of this same device in input order. Each defaults independently to 0 degrees and no mirror. Distinct designators across all pages and distinct centers per page.
    #[serde(default)]
    additional_instances: Vec<instances::Instance>,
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
    device: String,
    symbol: String,
    footprint: String,
    part: String,
    instances: Vec<instances::Placed>,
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

fn prefix(designator: &str) -> Result<&str, Problem> {
    let letters = designator.trim_end_matches(|c: char| c.is_ascii_digit());
    if designator.len() > MAX_LABEL_BYTES
        || letters.is_empty()
        || letters.len() == designator.len()
        || !letters.bytes().all(|b| b.is_ascii_alphabetic())
    {
        return Err(INVALID);
    }
    Ok(letters)
}

impl Request {
    fn validate(&self) -> Result<&str, Problem> {
        if !valid(&self.name)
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
                || t.number.len() > MAX_LABEL_BYTES
                || t.name.len() > MAX_LABEL_BYTES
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
        prefix(&self.designator)
    }

    fn prepare(&self, expires: u64) -> Result<Design, Problem> {
        let prefix = self.validate()?;
        // Each placement includes at least one full device name. Avoid generating IDs
        // for requests that cannot fit even before accounting for the other fields.
        let placements = 1 + self.additional_instances.len();
        if self.name.len().saturating_mul(placements) > 64 * 1024 * 1024 {
            return Err(crate::eprj::source::LIMIT);
        }
        let base = self.project.prepare(expires)?;
        let page = base
            .pages
            .iter()
            .find(|p| p.title == self.page)
            .ok_or(INVALID)?;
        let document_id = page.document_id.clone();
        let file = format!("sch/{}/{}.esch2", self.project.schematic, self.page);
        let original = base.files.get(&file).ok_or(INVALID)?;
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
        // Keep the stable JSON tuple used for IDs. Process its common prefix once,
        // even when a long device name is shared by thousands of primitives.
        let id_prefix =
            serde_json::to_vec(&("embedded", document_id, &self.name)).map_err(|_| INVALID)?;
        let common = Sha256::new()
            .chain_update(&id_prefix[..id_prefix.len() - 1])
            .chain_update(b",");
        let mut id = |kind: &str, index: usize| {
            let suffix = serde_json::to_vec(&(kind, index)).map_err(|_| INVALID)?;
            let bytes = common.clone().chain_update(&suffix[1..]).finalize();
            let mut short = [0; 8];
            short.copy_from_slice(&bytes[..8]);
            let key = format!("{:016x}", u64::from_be_bytes(short));
            used.insert(key.clone()).then_some(key).ok_or(INVALID)
        };
        let device = id("device", 0)?;
        let symbol = id("symbol", 0)?;
        let footprint = id("footprint", 0)?;
        let part = format!("pid{}", id("part", 0)?);
        // This header was just generated by the project builder. Reuse its writer identity.
        let (_, header) = original
            .lines()
            .next()
            .ok_or(INVALID)?
            .trim_end_matches('|')
            .split_once("||")
            .ok_or(INVALID)?;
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
        let first_pose =
            json!({"x":self.x,"y":self.y,"rotation":self.rotation,"isMirror":self.mirror});
        for (n, t) in self.terminals.iter().enumerate() {
            let pin_id = id("pin", n)?;
            let pad_id = id("pad", n)?;
            let (pin_x, rotation) = if t.side == Side::Left {
                (-reach, 0)
            } else {
                (reach, 180)
            };
            let pin_y = t.pin_y;
            let [page_x, page_y] = placed_pin(&first_pose, [pin_x, pin_y]).ok_or(INVALID)?;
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
        let count = base
            .files
            .iter()
            .filter(|(name, _)| name.contains('/'))
            .map(|(_, s)| s.lines().count())
            .sum::<usize>()
            + sym.len()
            + fp.len()
            + dev.len();
        if count + placements * instances::RECORDS > 250_000 {
            return Err(crate::eprj::source::LIMIT);
        }
        let mut design = Design {
            base,
            device,
            symbol,
            footprint,
            part,
            instances: vec![],
            terminals,
        };
        design.place(self, id)?;
        // Embed the shared library exactly once. Each SCH_PAGE remains the last document
        // in its own file, with tickets counted from that page's header.
        let original = design.base.files.get_mut(&file).ok_or(INVALID)?;
        *original = format!("{}|\n{original}", [sym, fp, dev].concat().join("|\n"));
        edit::validate(&design.base.files)?;
        let binding = json!(["file.design_preview", design.base.id, self, expires]);
        design.base.id = format!("{expires}-{}", sha256(binding.to_string().as_bytes()));
        Ok(design)
    }
}

impl Design {
    fn summary(&self) -> Value {
        let mut result = self.base.summary();
        let first = &self.instances[0];
        result["document_id"] = json!(first.document_id);
        result["device_id"] = json!(self.device);
        result["symbol_id"] = json!(self.symbol);
        result["footprint_id"] = json!(self.footprint);
        result["component_id"] = json!(first.component_id);
        result["value_attribute_id"] = json!(first.value_attribute_id);
        result["instances"] = json!(self.instances);
        result["terminals"] = json!(self.terminals);
        result["units"] =
            json!({"symbol":"10 mil","sheet":"10 mil","footprint":"mil","rotation":"deg"});
        result["scope"] = json!(
            "One shared project-local single-part symbol and top SMD footprint. Rotate counterclockwise with Y up, reflect across Y if mirrored, then translate. Instances include the first placement. Terminal page coordinates refer to the first placement only. No PCB placement, model, connectivity, assembly, layout or desktop validation."
        );
        result
    }

    fn verified(&self, r: &Request, p: &Project) -> bool {
        let mut extra = BTreeMap::new();
        for instance in &self.instances {
            *extra.entry(instance.document_id.as_str()).or_default() += instances::RECORDS;
        }
        if !self.base.verified_pages(&r.project, p, 3, &extra) {
            return false;
        }
        let docs = &p.log.docs;
        for (id, kind) in [
            (&self.device, "DEVICE"),
            (&self.symbol, "SYMBOL"),
            (&self.footprint, "FOOTPRINT"),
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
                    && attrs.insert((doc, parent, key), row).is_some()
                {
                    return false;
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
                .is_some_and(|v| v.data["value"].as_str() == Some(value))
        };
        let data = |doc: &str, kind: &str, id: &str| {
            records
                .get(&(doc, kind, id))
                .copied()
                .unwrap_or(&Value::Null)
        };
        let library = &data(&self.device, "META", "META")["attributes"];
        if !data(&self.symbol, "PART", &self.part).is_object()
            || library["Symbol"] != self.symbol
            || library["Footprint"] != self.footprint
            || library["Name"] != r.name
            || library["Value"] != r.value
            || self.instances.len() != r.additional_instances.len() + 1
            || self.terminals.len() != r.terminals.len()
        {
            return false;
        }
        let pages: BTreeMap<_, _> = self
            .base
            .pages
            .iter()
            .map(|p| (p.title.as_str(), p.document_id.as_str()))
            .collect();
        for (slot, input) in self.instances.iter().zip(r.placements()) {
            let doc = slot.document_id.as_str();
            let id = slot.component_id.as_str();
            let instance = data(doc, "COMPONENT", id);
            if pages.get(input.page.as_str()).copied() != Some(doc)
                || !slot.matches(&input)
                || instance["partId"] != self.part
                || instance["x"] != input.x
                || instance["y"] != input.y
                || instance["rotation"] != input.rotation
                || instance["isMirror"] != input.mirror
                || attrs
                    .get(&(doc, id, "Value"))
                    .is_none_or(|v| v.header["id"] != slot.value_attribute_id)
            {
                return false;
            }
            let Ok([above, below]) = input.labels(r) else {
                return false;
            };
            for (key, y) in [("Designator", above), ("Value", below)] {
                if attrs.get(&(doc, id, key)).is_none_or(|row| {
                    row.data["x"] != input.x
                        || row.data["y"] != y
                        || row.data["rotation"] != 0
                        || row.data["valueVisible"] != true
                }) {
                    return false;
                }
            }
            for (key, value) in [
                ("Device", &self.device),
                ("Symbol", &self.symbol),
                ("Footprint", &self.footprint),
                ("Name", &r.name),
                ("Designator", &input.designator),
                ("Value", &input.value),
            ] {
                if !has(doc, id, key, value) {
                    return false;
                }
            }
        }
        let first = &self.instances[0];
        let pose = data(&first.document_id, "COMPONENT", &first.component_id);
        for (input, t) in r.terminals.iter().zip(&self.terminals) {
            let pin = data(&self.symbol, "PIN", &t.pin_id);
            let pad = data(&self.footprint, "PAD", &t.pad_id);
            if pin["partId"] != self.part
                || pin["dotX"] != t.pin_x
                || pin["dotY"] != t.pin_y
                || placed_pin(pose, [t.pin_x, t.pin_y]) != Some([t.page_x, t.page_y])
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
