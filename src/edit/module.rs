//! Resolve a reusable schematic template against the live prefix of a single page.
use std::collections::HashSet;

use super::{
    Action, Change, INVALID_REPLY, Outcome, Problem, Request, STALE, VALID_SECONDS, editor, epoch,
    invalid, page_error, revision,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const ASSEMBLE: &str = concat!(
    include_str!("../editor/page.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/page_evidence.js"),
    "\n",
    include_str!("../editor/drawing.js"),
    "\nconst modulePartChecks=eda=>{\n",
    include_str!("../editor/components.js"),
    "\nreturn {inspectPart,verifyPart};\n};\n",
    include_str!("../editor/assemble.js")
);

type Point = [i32; 2];

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan {
    /// Exact name of the user-opened desktop project.
    project: String,
    /// Exact project UUID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Active schematic page UUID from project.documents.
    page_id: String,
    /// Absolute [x,y] in 10 mil units. All at and via points are offsets from here.
    origin: Point,
    /// Ordered system-library placements. Use a different alias and position per instance.
    #[schemars(length(min = 1))]
    parts: Vec<Part>,
    /// Optional placement array. No wires. Aliases must omit @. Copy 1 keeps
    /// the input names, then @2, @3 etc. Bind in expanded_parts order, one
    /// explicit preview and apply at a time. No automatic electrical links.
    repeat: Option<Repeat>,
    /// Ordered, isolated two-pin paths after placement. Named nets can span pages.
    #[serde(default)]
    wires: Vec<Wire>,
    /// Exact ordered prefix of parts already on this page. A match describes the live page.
    /// On an uncertain prior apply, check its operation.status and page before supplying an ID.
    #[serde(default)]
    placements: Vec<Placement>,
    /// Primitive IDs of the live wire prefix in order. Requires all placements.
    #[serde(default)]
    wire_ids: Vec<String>,
    /// Include saving all pending document edits in the next apply request. Default false.
    #[serde(default)]
    save: bool,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Repeat {
    /// Number of copies including the initial group. Expand at most 64 placements in total.
    #[schemars(range(min = 2, max = 16))]
    count: u8,
    /// Nonzero [dx,dy] between successive group origins, in 10 mil.
    step: Point,
}

#[derive(Clone, Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Part {
    alias: String,
    /// Exact system device UUID from parts.search.
    device_id: String,
    /// Exact uppercase supplier part code of that device.
    expected_part: String,
    /// Exact sub_part from parts.inspect. Required for devices with multiple units.
    sub_part: Option<String>,
    /// Relative [dx,dy] in 10 mil units.
    at: Point,
    /// Counterclockwise degrees, 0/90/180/270.
    #[serde(default)]
    #[schemars(transform = crate::schema::quarter_turn)]
    rotation: u16,
    #[serde(default)]
    mirror: bool,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Pin {
    alias: String,
    /// Exact unique terminal number in the selected unit. Preserve leading zeros.
    pin_number: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Wire {
    net: String,
    from: Pin,
    to: Pin,
    /// Ordered relative bends in 10 mil units. Alternate horizontal and vertical segments.
    #[serde(default)]
    #[schemars(length(max = 14))]
    via: Vec<Point>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Placement {
    alias: String,
    /// Verified placement primitive on this page, distinct from the library device UUID.
    primitive_id: String,
}

#[derive(Deserialize)]
struct Terminal {
    component_id: String,
    pin_id: String,
    point: Point,
}

#[derive(Deserialize)]
struct KnownPath {
    index: usize,
    points: Vec<Point>,
}

fn exact(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && !s.chars().any(char::is_control)
}

fn observation_error(data: &Value) -> Result<(), Problem> {
    let Some(issue) = data["issue"].as_str() else {
        return Ok(());
    };
    Err(match issue {
        "device_missing" | "device_changed" | "system_library_unavailable" | "unknown_sub_part" => {
            crate::parts::check(data).unwrap_err()
        }
        "missing_symbol" => Problem {
            code: "missing_symbol",
            message: "Check the selected system symbol, unit, footprint and pin geometry.",
        },
        "module_occupied" => Problem {
            code: "module_occupied",
            message: "A placement position is occupied. Reconcile existing primitive IDs and provide the exact ordered prefix before continuing.",
        },
        "module_part" => Problem {
            code: "module_part",
            message: "A bound placement differs in identity, position, orientation, unit, catalog fields or terminal numbers. Check the active page and placement prefix.",
        },
        "module_pin" => Problem {
            code: "module_pin",
            message: "A terminal is missing, ambiguous, marked no-connect or off the integer grid. Check the alias, unit and exact pin_number.",
        },
        "module_wire" => Problem {
            code: "module_wire",
            message: "A wire ID, net, segment set or pin contact differs, or an unbound path is occupied. Reconcile the page and wire_ids before continuing.",
        },
        "module_source" => Problem {
            code: "module_source",
            message: "Cannot corroborate the observed module objects or empty placement position in this page's native source. Inspect the original page and plan before continuing.",
        },
        "drawing_unavailable" => Problem {
            code: "drawing_unavailable",
            message: "Cannot resolve all page contacts or wire segments. Check pin data and the 2000-part drawing limit.",
        },
        "no_source" => Problem {
            code: "missing_source",
            message: "The active document source is unavailable.",
        },
        _ => page_error(issue),
    })
}

impl Plan {
    // Expansion is purely local. It precedes prefix, vacancy and catalog
    // checks, so even the last generated position must pass ordinary checks
    // before the first preview. Never infer shared nets between copies.
    fn expand(&mut self) -> Result<(), Problem> {
        let Some(repeat) = &self.repeat else {
            return Ok(());
        };
        let copies = usize::from(repeat.count);
        if !(2..=16).contains(&copies)
            || repeat.step == [0, 0]
            || self.parts.len() > 64 / copies
            || self.parts.iter().any(|p| p.alias.contains('@'))
            || !self.wires.is_empty()
            || !self.wire_ids.is_empty()
        {
            return Err(invalid(
                "Repeat parts only, without wires or @ in aliases. Use count 2 to 16, a nonzero step and at most 64 placements total.",
            ));
        }
        let mut expanded = Vec::with_capacity(copies * self.parts.len());
        for i in 0..repeat.count {
            for part in &self.parts {
                let mut item = part.clone();
                if i > 0 {
                    item.alias = format!("{}@{}", part.alias, i + 1);
                    for (at, stride) in item.at.iter_mut().zip(repeat.step) {
                        *at = i32::try_from(i64::from(*at) + i64::from(i) * i64::from(stride))
                            .map_err(|_| {
                                invalid("A repeated offset exceeds the signed 32-bit grid.")
                            })?;
                    }
                }
                self.absolute(item.at)?;
                expanded.push(item);
            }
        }
        self.parts = expanded;
        Ok(())
    }

    fn expanded_parts(&self) -> Result<Value, Problem> {
        let width =
            self.parts.len() / usize::from(self.repeat.as_ref().ok_or(INVALID_REPLY)?.count);
        let mut instances = Vec::with_capacity(self.parts.len());
        for (i, p) in self.parts.iter().enumerate() {
            let [x, y] = self.absolute(p.at)?;
            instances.push(json!({"copy":i/width+1,"alias":p.alias,"x":x,"y":y,
                "rotation":p.rotation,"mirror":p.mirror}));
        }
        Ok(json!(instances))
    }

    fn absolute(&self, [dx, dy]: Point) -> Result<Point, Problem> {
        let [x, y] = self.origin;
        match (x.checked_add(dx), y.checked_add(dy)) {
            (Some(x), Some(y)) => Ok([x, y]),
            _ => Err(invalid(
                "Keep origin plus each offset in the signed 32-bit coordinate range.",
            )),
        }
    }

    fn request(&self, change: Change) -> Result<Request, Problem> {
        let request = Request {
            project: self.project.clone(),
            project_id: self.project_id.clone(),
            window_id: self.window_id.clone(),
            page_id: self.page_id.clone(),
            expected_revision: None,
            change,
            save: self.save,
        };
        request.validate()?;
        Ok(request)
    }

    fn placement(&self, part: &Part) -> Result<Request, Problem> {
        let [x, y] = self.absolute(part.at)?;
        self.request(Change::AddPart {
            device_id: part.device_id.clone(),
            library_id: None,
            expected_part: part.expected_part.clone(),
            sub_part: part.sub_part.clone(),
            x: x.into(),
            y: y.into(),
            rotation: part.rotation,
            mirror: part.mirror,
        })
    }

    fn bends(&self, wire: &Wire) -> Result<Vec<Point>, Problem> {
        wire.via.iter().map(|p| self.absolute(*p)).collect()
    }

    fn input(&self) -> Outcome {
        if !exact(&self.project_id)
            || !exact(&self.page_id)
            || self.project.trim().is_empty()
            || self.parts.is_empty()
        {
            return Err(invalid(
                "Specify the exact project and page identity and at least one part.",
            ));
        }
        if self.placements.len() > self.parts.len()
            || self.wire_ids.len() > self.wires.len()
            || (!self.wire_ids.is_empty() && self.placements.len() != self.parts.len())
        {
            return Err(invalid(
                "Bind parts in order, then wires. Each binding list must be a prefix.",
            ));
        }
        let mut ids = HashSet::new();
        for id in self
            .placements
            .iter()
            .map(|p| &p.primitive_id)
            .chain(&self.wire_ids)
        {
            if !exact(id) || !ids.insert(id) {
                return Err(invalid("Use each nonblank page primitive ID exactly once."));
            }
        }
        let mut aliases = HashSet::new();
        let mut positions = HashSet::new();
        let mut parts = Vec::new();
        for (index, part) in self.parts.iter().enumerate() {
            if !exact(&part.alias) || !aliases.insert(&part.alias) || !positions.insert(part.at) {
                return Err(invalid(
                    "Each part needs a unique exact alias and position.",
                ));
            }
            let binding = self.placements.get(index);
            if binding.is_some_and(|b| b.alias != part.alias) {
                return Err(invalid(
                    "Supply placements in parts order with exactly matching aliases.",
                ));
            }
            let request = self.placement(part)?;
            parts.push(json!({"alias":part.alias,"change":request.change,"id":binding.map(|b|&b.primitive_id)}));
        }
        let mut used = HashSet::new();
        let mut wires = Vec::new();
        let mut fixed = Vec::new();
        for (index, wire) in self.wires.iter().enumerate() {
            if !exact(&wire.net) || wire.via.len() > 14 {
                return Err(invalid(
                    "Provide an exact net name and at most 14 intermediate points.",
                ));
            }
            for pin in [&wire.from, &wire.to] {
                if !aliases.contains(&pin.alias)
                    || !exact(&pin.pin_number)
                    || !used.insert((&pin.alias, &pin.pin_number))
                {
                    return Err(invalid(
                        "Use known aliases with exact pin numbers. Each terminal supports one isolated path.",
                    ));
                }
            }
            let bends = self.bends(wire)?;
            if bends.len() >= 2 {
                super::drawing::Drawing::AddWire {
                    points: bends.clone(),
                    net: wire.net.clone(),
                    pins: vec![],
                }
                .validate()?;
            }
            // Even a single bend fixes a point that no other isolated path may visit.
            let span = |a: Point, b: Point| {
                (
                    a[0].min(b[0]),
                    a[0].max(b[0]),
                    a[1].min(b[1]),
                    a[1].max(b[1]),
                    index,
                )
            };
            if let [point] = bends.as_slice() {
                fixed.push(span(*point, *point));
            }
            fixed.extend(bends.windows(2).map(|pair| span(pair[0], pair[1])));
            wires.push(json!({"net":wire.net,"from":wire.from,"to":wire.to,"via":bends,"id":self.wire_ids.get(index)}));
        }
        fixed.sort_unstable();
        for (i, &(_, x_max, y_min, y_max, owner)) in fixed.iter().enumerate() {
            for &(x, _, y, top, other) in &fixed[i + 1..] {
                if x > x_max {
                    break;
                }
                if owner != other && y <= y_max && top >= y_min {
                    return Err(invalid(
                        "Fixed bends or segments of different isolated paths touch.",
                    ));
                }
            }
        }
        Ok(json!({"page_id":self.page_id,"parts":parts,"wires":wires}))
    }

    // A later placement cannot move pins of already-bound instances. Check
    // those resolved portions against the same rules as ordinary add_wire.
    fn validate_known_paths(&self, data: Value) -> Result<(), Problem> {
        let paths: Vec<KnownPath> = serde_json::from_value(data).map_err(|_| INVALID_REPLY)?;
        if self.placements.len() == self.parts.len() {
            return if paths.is_empty() {
                Ok(())
            } else {
                Err(INVALID_REPLY)
            };
        }
        let placed: HashSet<_> = self.placements.iter().map(|p| p.alias.as_str()).collect();
        let mut paths = paths.into_iter();
        for (i, wire) in self.wires.iter().enumerate() {
            let from = placed.contains(wire.from.alias.as_str());
            let to = placed.contains(wire.to.alias.as_str());
            let n = wire.via.len() + usize::from(from) + usize::from(to);
            if n < 2 {
                continue;
            }
            let path = paths.next().ok_or(INVALID_REPLY)?;
            let begin = usize::from(from);
            let bends = self.bends(wire)?;
            if path.index != i
                || path.points.len() != n
                || path.points.get(begin..begin + bends.len()) != Some(bends.as_slice())
            {
                return Err(INVALID_REPLY);
            }
            super::drawing::Drawing::AddWire {
                points: path.points,
                net: wire.net.clone(),
                pins: vec![],
            }
            .validate()?;
        }
        if paths.next().is_some() {
            return Err(INVALID_REPLY);
        }
        Ok(())
    }

    fn next(&self, routes: Value) -> Result<Option<Request>, Problem> {
        if let Some(part) = self.parts.get(self.placements.len()) {
            return self.placement(part).map(Some);
        }
        let routes: Vec<[Terminal; 2]> =
            serde_json::from_value(routes).map_err(|_| INVALID_REPLY)?;
        if routes.len() != self.wires.len() {
            return Err(INVALID_REPLY);
        }
        let mut next = None;
        for (index, (wire, ends)) in self.wires.iter().zip(routes).enumerate() {
            let mut pins = Vec::new();
            for (pin, end) in [&wire.from, &wire.to].into_iter().zip(&ends) {
                if !self
                    .placements
                    .iter()
                    .any(|p| p.alias == pin.alias && p.primitive_id == end.component_id)
                {
                    return Err(INVALID_REPLY);
                }
                pins.push(json!({"component_id":end.component_id,"pin_id":end.pin_id}));
            }
            let mut points = vec![ends[0].point];
            points.extend(self.bends(wire)?);
            points.push(ends[1].point);
            // Use the ordinary drawing schema and checks for every resolved path,
            // including the confirmed prefix. Only native observations supply IDs.
            let edit = serde_json::from_value(
                json!({"kind":"add_wire","points":points,"pins":pins,"net":wire.net}),
            )
            .map_err(|_| INVALID_REPLY)?;
            let request = self.request(Change::Drawing { edit })?;
            if index == self.wire_ids.len() {
                next = Some(request);
            }
        }
        Ok(next)
    }

    fn progress(&self) -> Value {
        let mut steps = Vec::new();
        for (i, p) in self.parts.iter().enumerate() {
            steps.push(json!({"kind":"add_part","alias":p.alias,"primitive_id":self.placements.get(i).map(|b|&b.primitive_id)}));
        }
        for (i, w) in self.wires.iter().enumerate() {
            steps.push(json!({"kind":"add_wire","from":w.from,"to":w.to,"net":w.net,"primitive_id":self.wire_ids.get(i)}));
        }
        let remaining = steps.split_off(self.placements.len() + self.wire_ids.len());
        json!({"complete":remaining.is_empty(),"confirmed":steps,"step":remaining.first(),"remaining":remaining,
            "confirmation_scope":"Current active page objects only. Prior execution and saved state were not checked.",
            "prior_execution_verified":false,"persistence_verified":false,
            "request":null,"plan_id":null,"expires_unix":null,"applied":false,"units":{"xy":"10 mil","rotation":"deg"}})
    }
}

impl Action for Plan {
    async fn run(mut self) -> Outcome {
        self.expand()?;
        let input = self.input()?;
        let target = editor::Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, mut data) = editor::query(&target, ASSEMBLE, input).await?;
        observation_error(&data)?;
        if data["page"]["id"] != self.page_id || data["tab"].as_str().is_none_or(str::is_empty) {
            return Err(editor::CHANGED);
        }
        let digest = revision(data["source"].as_str().ok_or(INVALID_REPLY)?, &self.page_id)?;
        self.validate_known_paths(data["known_paths"].take())?;
        let mut result = self.progress();
        if self.repeat.is_some() {
            result["expanded_parts"] = self.expanded_parts()?;
        }
        if let Some(request) = self.next(data["routes"].take())? {
            let snapshot = request.inspect().await?;
            if snapshot.info.session != info.session
                || snapshot.info.mode != info.mode
                || snapshot.info.editor_version != info.editor_version
                || snapshot.info.project_id != info.project_id
                || snapshot.info.project != info.project
                || snapshot.page != data["page"]
                || snapshot.tab != data["tab"]
                || snapshot.revision != digest
                || (self.placements.len() < self.parts.len()
                    && snapshot.before != data["candidate"])
            {
                return Err(STALE);
            }
            let expires = epoch()? + VALID_SECONDS;
            result["plan_id"] = json!(request.plan_id(&snapshot, expires));
            result["expires_unix"] = json!(expires);
            result["save_evidence"] = snapshot.save_evidence["summary"].clone();
            result["before"] = snapshot.before;
            result["request"] = json!(request);
        }
        result["editor"] = json!(info);
        result["page"] = data["page"].take();
        result["revision"] = json!(digest);
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
