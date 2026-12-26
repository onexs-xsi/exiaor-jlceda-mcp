//! Observations in editor coordinates. No junction or electrical state is inferred.
use std::{
    cmp::Ordering,
    collections::{BTreeMap, BTreeSet},
};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    schematic::{invalid, page_error},
};

const READ: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/audit.js")
);
const INCOMPLETE: Problem = Problem {
    code: "audit_incomplete",
    message: "Page source or primitive tables are incomplete, ambiguous or inconsistent. Check the active page and run the audit again. No geometric findings returned.",
};
const TOO_LARGE: Problem = Problem {
    code: "audit_size",
    message: "Page exceeds the geometry or contact limit. No partial audit returned.",
};
const MAX_FEATURES: usize = 50_000;
const MAX_OBSERVATIONS: usize = 100_000;

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
enum Issue {
    /// Part pin with no exact orthogonal wire hit and no reported no-connect mark.
    PinWithoutWire,
    /// The editor reports noConnected=true.
    PinNoConnect,
    /// A marked pin shares its position with a wire or another pin.
    NoConnectContact,
    /// Pin position lies on a wire segment, including its endpoints.
    PinContact,
    CoincidentPins,
    EndpointContact,
    EndpointOnInterior,
    /// Both segment interiors cross. No explicit junction information was read.
    Crossing,
    /// Collinear segments share a positive-length interval.
    Overlap,
    ZeroLength,
    NonOrthogonal,
    /// Wire endpoint or pin off the supplied grid. Requires grid.
    OffGrid,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Audit {
    #[serde(flatten)]
    target: Target,
    /// Optional exact active schematic page ID. Never changes tabs.
    page_id: Option<String>,
    /// Restrict rows to one observation type. Summary always covers the page.
    issue: Option<Issue>,
    /// Exact wire, part or pin primitive ID on either side of a match.
    id: Option<String>,
    /// Exact reported wire net on either side. Empty string selects unnamed wires.
    net: Option<String>,
    /// Optional positive grid step in native 10 mil units, anchored at (0,0).
    /// Omit to skip off_grid checks. The editor grid is not queried.
    #[schemars(range(min = 1))]
    grid: Option<u32>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Deserialize)]
struct Snapshot {
    page: Value,
    parts: usize,
    wires: Vec<Wire>,
    pins: Vec<Pin>,
}

#[derive(Deserialize)]
struct Wire {
    id: String,
    net: Option<String>,
    line: Vec<f64>,
}

#[derive(Deserialize, Serialize)]
struct Pin {
    component_id: String,
    id: String,
    number: String,
    x: f64,
    y: f64,
    no_connect: Option<bool>,
}

type Point = [f64; 2];

#[derive(Clone, Copy, Serialize)]
struct Segment<'a> {
    id: &'a str,
    net: &'a str,
    segment: usize,
    from: Point,
    to: Point,
}

#[derive(Clone, Copy, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Object<'a> {
    Wire(Segment<'a>),
    Pin(&'a Pin),
}
use Object::{Pin as Lead, Wire as Line};

impl Object<'_> {
    fn has_id(self, id: &str) -> bool {
        match self {
            Line(s) => s.id == id,
            Lead(p) => p.id == id || p.component_id == id,
        }
    }
    fn has_net(self, net: &str) -> bool {
        matches!(self, Line(s) if s.net == net)
    }
}

#[derive(Default)]
struct Report {
    counts: BTreeMap<Issue, usize>,
    observed: usize,
    matched: usize,
    items: Vec<Value>,
}

impl Report {
    fn record(
        &mut self,
        q: &Audit,
        issue: Issue,
        at: Point,
        first: Object,
        second: Option<Object>,
        end: Option<Point>,
    ) -> Result<(), Problem> {
        self.observed += 1;
        if self.observed > MAX_OBSERVATIONS {
            return Err(TOO_LARGE);
        }
        *self.counts.entry(issue).or_default() += 1;
        let objects = [Some(first), second];
        if q.issue.is_some_and(|v| v != issue)
            || q.id
                .as_ref()
                .is_some_and(|id| !objects.iter().flatten().any(|obj| obj.has_id(id)))
            || q.net
                .as_ref()
                .is_some_and(|net| !objects.iter().flatten().any(|obj| obj.has_net(net)))
        {
            return Ok(());
        }
        self.matched += 1;
        if self.matched <= q.paging.offset as usize || self.items.len() >= q.paging.limit as usize {
            return Ok(());
        }
        let mut row = json!({"issue":issue, "at":at, "first":first});
        if let Some(other) = second {
            row["second"] = json!(other);
            if let (Line(a), Line(b)) = (first, other) {
                row["relation"] = json!(if a.net.is_empty() || b.net.is_empty() {
                    "unnamed"
                } else if a.net == b.net {
                    "same_net"
                } else {
                    "different_net"
                });
            }
        }
        if let Some(to) = end {
            row["end"] = json!(to);
        }
        self.items.push(row);
        Ok(())
    }
}

// All coordinates are finite JSON numbers. Keep numeric ordering, including -0 == 0.
#[derive(Clone, Copy, PartialEq)]
struct Coord(f64);
impl Eq for Coord {}
impl PartialOrd for Coord {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Coord {
    fn cmp(&self, other: &Self) -> Ordering {
        self.0.partial_cmp(&other.0).unwrap()
    }
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Event {
    Start,
    Cross,
    Probe,
    End,
}

impl Audit {
    fn validate(&self) -> Result<(), Problem> {
        self.paging.check()?;
        if self.id.as_ref().is_some_and(|s| s.trim().is_empty())
            || self.page_id.as_ref().is_some_and(|s| s.trim().is_empty())
            || self.grid == Some(0)
            || (self.issue == Some(Issue::OffGrid) && self.grid.is_none())
        {
            return Err(invalid(
                "Use nonblank IDs and a positive grid step. off_grid requires grid.",
            ));
        }
        Ok(())
    }

    fn grid_check(&self, report: &mut Report, obj: Object, at: Point) -> Result<(), Problem> {
        if let Some(step) = self.grid
            && at.iter().any(|x| x % f64::from(step) != 0.0)
        {
            report.record(self, Issue::OffGrid, at, obj, None, None)?;
        }
        Ok(())
    }

    fn segments<'a>(
        &self,
        wires: &'a [Wire],
        report: &mut Report,
    ) -> Result<Vec<Segment<'a>>, Problem> {
        let mut segments = Vec::new();
        let mut ids = BTreeSet::new();
        for w in wires {
            if !ids.insert(&w.id) {
                return Err(INCOMPLETE);
            }
            // Desktop .line is a flat sequence of independent endpoint pairs.
            // Connecting adjacent groups would invent segments on branched wires.
            if w.id.trim().is_empty() || w.line.is_empty() || !w.line.len().is_multiple_of(4) {
                return Err(INVALID_REPLY);
            }
            for (index, xy) in w.line.as_chunks::<4>().0.iter().enumerate() {
                let mut from = [xy[0], xy[1]];
                let mut to = [xy[2], xy[3]];
                if from > to {
                    std::mem::swap(&mut from, &mut to);
                }
                let s = Segment {
                    id: &w.id,
                    net: w.net.as_deref().unwrap_or_default(),
                    segment: index,
                    from,
                    to,
                };
                self.grid_check(report, Line(s), from)?;
                if from == to {
                    report.record(self, Issue::ZeroLength, from, Line(s), None, None)?;
                    continue;
                }
                self.grid_check(report, Line(s), to)?;
                if from[0] != to[0] && from[1] != to[1] {
                    report.record(self, Issue::NonOrthogonal, from, Line(s), None, None)?;
                    continue;
                }
                segments.push(s);
            }
        }
        Ok(segments)
    }

    // Sweep once per axis for collinear pairs and pins. Only the X pass
    // queries perpendiculars. Starts precede probes and ends at equal positions.
    fn sweep(
        &self,
        axis: usize,
        lines: &[Segment],
        pins: &[Pin],
        hit: &mut [bool],
        report: &mut Report,
    ) -> Result<(), Problem> {
        let normal = 1 - axis;
        let mut events = Vec::new();
        for (i, s) in lines.iter().enumerate() {
            if s.from[axis] != s.to[axis] {
                events.push((Coord(s.from[axis]), Event::Start, i));
                events.push((Coord(s.to[axis]), Event::End, i));
            } else if axis == 0 {
                events.push((Coord(s.from[0]), Event::Cross, i));
            }
        }
        for (i, p) in pins.iter().enumerate() {
            events.push((Coord([p.x, p.y][axis]), Event::Probe, i));
        }
        events.sort_unstable();
        let mut active: BTreeMap<Coord, BTreeSet<usize>> = BTreeMap::new();
        for (_, event, i) in events {
            if event == Event::Probe {
                let p = &pins[i];
                let at = [p.x, p.y];
                if let Some(indices) = active.get(&Coord(at[normal])) {
                    hit[i] = true;
                    for &j in indices {
                        let wire = Some(Line(lines[j]));
                        report.record(self, Issue::PinContact, at, Lead(p), wire, None)?;
                        if p.no_connect == Some(true) {
                            report.record(
                                self,
                                Issue::NoConnectContact,
                                at,
                                Lead(p),
                                wire,
                                None,
                            )?;
                        }
                    }
                }
                continue;
            }
            let s = lines[i];
            let key = Coord(s.from[normal]);
            match event {
                Event::Start => {
                    let indices = active.entry(key).or_default();
                    for &j in indices.iter() {
                        let other = lines[j];
                        let end = if s.to[axis] < other.to[axis] {
                            s.to
                        } else {
                            other.to
                        };
                        let issue = if s.from == end {
                            Issue::EndpointContact
                        } else {
                            Issue::Overlap
                        };
                        report.record(
                            self,
                            issue,
                            s.from,
                            Line(s),
                            Some(Line(other)),
                            (s.from != end).then_some(end),
                        )?;
                    }
                    indices.insert(i);
                }
                Event::Cross => {
                    for (y, indices) in active.range(key..=Coord(s.to[1])) {
                        let at = [s.from[0], y.0];
                        for &j in indices {
                            let other = lines[j];
                            let issue = match (
                                s.from == at || s.to == at,
                                other.from == at || other.to == at,
                            ) {
                                (true, true) => Issue::EndpointContact,
                                (false, false) => Issue::Crossing,
                                _ => Issue::EndpointOnInterior,
                            };
                            report.record(self, issue, at, Line(s), Some(Line(other)), None)?;
                        }
                    }
                }
                Event::End => {
                    let indices = active.get_mut(&key).unwrap();
                    indices.remove(&i);
                    if indices.is_empty() {
                        active.remove(&key);
                    }
                }
                Event::Probe => unreachable!(),
            }
        }
        Ok(())
    }

    fn analyze(&self, data: Snapshot) -> Outcome {
        let mut report = Report::default();
        let pins = &data.pins;
        let count: usize = data.wires.iter().map(|w| w.line.len() / 4).sum();
        if count + pins.len() > MAX_FEATURES {
            return Err(TOO_LARGE);
        }
        // A pin ID is local to its placement. Repeated rows within one part
        // are not evidence that two physical pins share the same position.
        let mut parts = BTreeSet::new();
        let mut identities = BTreeSet::new();
        for p in pins {
            if p.id.trim().is_empty()
                || p.component_id.trim().is_empty()
                || !identities.insert((&p.component_id, &p.id))
            {
                return Err(INCOMPLETE);
            }
            parts.insert(&p.component_id);
        }
        if parts.len() != data.parts || data.wires.iter().any(|w| parts.contains(&w.id)) {
            return Err(INCOMPLETE);
        }
        let lines = self.segments(&data.wires, &mut report)?;
        let mut hit = vec![false; pins.len()];
        for axis in 0..2 {
            self.sweep(axis, &lines, pins, &mut hit, &mut report)?;
        }
        let mut previous: BTreeMap<_, Vec<&Pin>> = BTreeMap::new();
        for (p, touched) in pins.iter().zip(hit) {
            let at = [p.x, p.y];
            self.grid_check(&mut report, Lead(p), at)?;
            let peers = previous.entry(at.map(Coord)).or_default();
            for &other in peers.iter() {
                report.record(
                    self,
                    Issue::CoincidentPins,
                    at,
                    Lead(p),
                    Some(Lead(other)),
                    None,
                )?;
                if p.no_connect == Some(true) || other.no_connect == Some(true) {
                    report.record(
                        self,
                        Issue::NoConnectContact,
                        at,
                        Lead(p),
                        Some(Lead(other)),
                        None,
                    )?;
                }
            }
            peers.push(p);
            if p.no_connect == Some(true) {
                report.record(self, Issue::PinNoConnect, at, Lead(p), None, None)?;
            } else if !touched {
                report.record(self, Issue::PinWithoutWire, at, Lead(p), None, None)?;
            }
        }
        let end = self.paging.offset as usize + report.items.len();
        Ok(json!({
            "page":data.page,"units":{"xy":"10 mil","grid":self.grid},
            "source":"Active page sch_PrimitiveWire.line (independent x1,y1,x2,y2 groups, zero-based segment), net and part getAllPinsByPrimitiveId x/y, noConnected. Component IDs, part placements, wire IDs and segments checked against a stable page source.",
            "limitations":[
                "Exact coordinates only. Segment pairs include the same wire. No junction data, connectivity proof or DRC. Wire names may lag editor updates.",
                "Only orthogonal nonzero segments participate in contacts. Pins without a wire can share a location. Missing noConnected is unknown.",
                "Only part pins are inspected. Pin lists and automatic wire names come from getters, with no independent count of individual pins. Missing source identity attributes are not inferred.",
                "Source comparisons exclude transient header client, updateTime and version. Reads are not atomic. Grid uses origin (0,0) when supplied."
            ],
            "summary":{"parts":data.parts,"pins":pins.len(),"wires":data.wires.len(),
                "segments":count,"orthogonal":lines.len(),"counts":report.counts,"observations":report.observed},
            "total":report.matched, "offset":self.paging.offset, "items":report.items,
            "next_offset":(end<report.matched).then_some(end)
        }))
    }
}

impl Action for Audit {
    async fn run(self) -> Outcome {
        self.validate()?;
        let (info, data) =
            editor::query(&self.target, READ, json!({"page_id":self.page_id})).await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "audit_size" => TOO_LARGE,
                "audit_incomplete" => INCOMPLETE,
                "audit_changed" => Problem {
                    code: "audit_changed",
                    message: "The schematic page source changed while collecting geometry. Run a fresh audit.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "The native schematic page source is unavailable for checking the primitive tables.",
                },
                _ => page_error(issue),
            });
        }
        if self
            .page_id
            .as_ref()
            .is_some_and(|id| data["page"]["id"] != *id)
        {
            return Err(editor::CHANGED);
        }
        if data["page"]["id"]
            .as_str()
            .is_none_or(|id| id.trim().is_empty())
        {
            return Err(INVALID_REPLY);
        }
        let mut result = self.analyze(serde_json::from_value(data).map_err(|_| INVALID_REPLY)?)?;
        result["editor"] = json!(info);
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(mut options: Value) -> Audit {
        options["project"] = json!("Demo");
        serde_json::from_value(options).unwrap()
    }

    fn audit(wires: Value, pins: Value, filters: Value) -> Value {
        let q = request(filters);
        q.validate().unwrap();
        let parts = usize::from(!pins.as_array().unwrap().is_empty());
        let data = json!({"page":{"id":"page"},"parts":parts,"wires":wires,"pins":pins});
        q.analyze(serde_json::from_value(data).unwrap()).unwrap()
    }

    fn wire(id: &str, net: &str, line: &[f64]) -> Value {
        json!({"id":id,"net":net,"line":line})
    }
    fn pin(id: &str, x: f64, y: f64, nc: Option<bool>) -> Value {
        json!({"component_id":"part","id":id,"number":"1","x":x,"y":y,"no_connect":nc})
    }

    #[test]
    fn incomplete_tables_never_generate_self_contacts_or_missing_wire_observations() {
        let query = request(json!({}));
        let check = |parts: usize, wires: Value, pins: Value| {
            let data = json!({"page":{"id":"page"},"parts":parts,"wires":wires,"pins":pins});
            query.analyze(serde_json::from_value(data).unwrap())
        };
        let w = wire("w", "N", &[0., 0., 10., 0., 10., 0., 10., 5.]);
        let p = pin("1", 5., 0., Some(false));
        assert_eq!(check(1, json!([w, w]), json!([p])).unwrap_err(), INCOMPLETE);
        assert_eq!(check(1, json!([w]), json!([p, p])).unwrap_err(), INCOMPLETE);
        assert_eq!(check(2, json!([w]), json!([p])).unwrap_err(), INCOMPLETE);
        let mut other = p.clone();
        other["component_id"] = json!("w");
        assert_eq!(
            check(1, json!([w]), json!([other])).unwrap_err(),
            INCOMPLETE
        );
        other["component_id"] = json!("other");
        let result = check(2, json!([w]), json!([p, other])).unwrap();
        let counts = &result["summary"]["counts"];
        assert_eq!(counts["coincident_pins"], 1);
        assert_eq!(counts["pin_contact"], 2);
        assert_eq!(counts["endpoint_contact"], 1);
        assert!(counts["pin_without_wire"].is_null());
    }

    #[test]
    fn classify_contacts_by_geometry_independently_of_wire_names() {
        let wires = json!([
            wire("base", "A", &[10., 0., -5., 0.]),
            wire("left", "A", &[-5., 0., -5., 3.]),
            wire("right", "B", &[10., 2., 10., 0.]),
            wire("branch", "A", &[1., 0., 1., -3.]),
            wire("cross", "", &[5., 1., 5., -1.]),
            wire("tail", "B", &[10., 0., 20., 0.])
        ]);
        let result = audit(wires.clone(), json!([]), json!({}));
        let counts = &result["summary"]["counts"];
        assert_eq!(counts["endpoint_contact"], 4);
        assert_eq!(counts["endpoint_on_interior"], 1);
        assert_eq!(counts["crossing"], 1);
        let rows = result["items"].as_array().unwrap();
        for (at, relation) in [
            ([-5., 0.], "same_net"),
            ([10., 0.], "different_net"),
            ([5., 0.], "unnamed"),
        ] {
            assert!(
                rows.iter()
                    .any(|r| r["at"] == json!(at) && r["relation"] == relation)
            );
        }
        let filter = audit(
            wires,
            json!([]),
            json!({"issue":"crossing","id":"cross","net":"A"}),
        );
        assert_eq!(filter["total"], 1);
        assert_eq!(filter["summary"], result["summary"]);
    }

    #[test]
    fn group_boundaries_do_not_create_wires_and_overlap_intervals_are_clipped() {
        let wires = json!([
            wire("branch", "A", &[0., 0., 0., 4., 0., 10., 0., 8.]),
            wire("v", "B", &[0., 2., 0., 9.]),
            wire("h", "A", &[10., 10., 0., 10.]),
            wire("duplicate", "A", &[0., 10., 10., 10.])
        ]);
        let rows = audit(wires, json!([]), json!({"issue":"overlap"}));
        assert_eq!(rows["summary"]["segments"], 5);
        assert_eq!(rows["total"], 3);
        for (a, b) in [
            ([0., 2.], [0., 4.]),
            ([0., 8.], [0., 9.]),
            ([0., 10.], [10., 10.]),
        ] {
            assert!(
                rows["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|r| r["at"] == json!(a) && r["end"] == json!(b))
            );
        }
    }

    #[test]
    fn exact_pin_positions_and_editor_marks_remain_distinct() {
        let wires = json!([wire("wire", "N", &[-1., 0., 2., 0., 4., 3., 4., -3.])]);
        let pins = json!([
            pin("edge", -1., 0., Some(false)),
            pin("middle", 0.25, 0., Some(true)),
            pin("vertical", 4., 0., None),
            pin("near", -1.000000001, 0., None),
            pin("marked", 8., 9., Some(true)),
            pin("peer", 8., 9., Some(false))
        ]);
        let result = audit(wires.clone(), pins.clone(), json!({}));
        let counts = &result["summary"]["counts"];
        assert_eq!(counts["pin_contact"], 3);
        assert_eq!(counts["pin_without_wire"], 2);
        assert_eq!(counts["pin_no_connect"], 2);
        assert_eq!(counts["no_connect_contact"], 2);
        assert_eq!(counts["coincident_pins"], 1);
        let selected = audit(
            wires.clone(),
            pins.clone(),
            json!({"id":"middle","net":"N"}),
        );
        assert_eq!(selected["total"], 2);
        let page = audit(
            wires,
            pins,
            json!({"issue":"pin_contact","id":"part","offset":1,"limit":1}),
        );
        assert_eq!(page["total"], 3);
        assert_eq!(page["next_offset"], 2);
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        assert_eq!(page["summary"], result["summary"]);
    }

    #[test]
    fn malformed_geometry_fails_closed_and_grid_is_opt_in() {
        let wires = json!([wire("a", "", &[-2., -2., -2., -2., 0., 0., 1.5, 2.])]);
        let pins = json!([pin("p", 0., 0., None)]);
        let result = audit(wires.clone(), pins.clone(), json!({}));
        assert_eq!(
            result["summary"]["counts"],
            json!({"zero_length":1,"non_orthogonal":1,"pin_without_wire":1})
        );
        let grid = audit(wires, pins, json!({"grid":2,"issue":"off_grid"}));
        assert_eq!(grid["total"], 1);
        assert_eq!(grid["items"][0]["at"], json!([1.5, 2.0]));
        for options in [
            json!({"grid":0}),
            json!({"issue":"off_grid"}),
            json!({"page_id":" "}),
            json!({"id":" "}),
            json!({"limit":101}),
        ] {
            assert!(request(options).validate().is_err());
        }
        let q = request(json!({}));
        for line in [vec![], vec![0., 1., 2.], vec![0., 1., 2., 3., 4., 5.]] {
            let wire = Wire {
                id: "w".into(),
                net: None,
                line,
            };
            assert!(matches!(
                q.segments(&[wire], &mut Report::default()),
                Err(INVALID_REPLY)
            ));
        }
    }

    #[test]
    fn dense_intersections_stop_before_an_unbounded_pair_scan_even_with_filters() {
        let wires = (0..500)
            .map(|i| Wire {
                id: i.to_string(),
                net: None,
                line: vec![0., 0., 10., 0.],
            })
            .collect();
        let data = Snapshot {
            page: json!({"id":"demo"}),
            parts: 0,
            wires,
            pins: vec![],
        };
        assert_eq!(
            request(json!({"id":"none"})).analyze(data).unwrap_err(),
            TOO_LARGE
        );
    }
}
