use super::{
    Index, Problem, Record, Report,
    components::Pin,
    geometry::{Edge, Groups, Point, coordinates, pair},
    text,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

struct Segment<'a> {
    wire: &'a str,
    source: &'a Record,
    edge: Edge,
    direct_net: Option<&'a str>,
    wire_segment_count: usize,
}

// A group name can come from another wire. direct_net stays null for absent
// or repeated NET attributes (even equal values), ambiguous parents, invalid
// labels or IDs (non-string, blank, over 512 bytes, padded or containing
// controls), collisions between wire/line/attribute IDs, locked or grouped
// records, and incomplete LINE geometry. A direct label alone does not imply
// editability: dots, multiple segments and competing group names still need
// independent checks.
fn direct_net<'a>(
    index: &'a Index,
    doc: &str,
    wire: &str,
    parent: &Record,
    attr: &Record,
    lines: &[(&Record, Edge)],
) -> Option<&'a str> {
    let clean = |s: &str| s.trim() == s && !s.chars().any(char::is_control);
    let standalone = |r: &Record| {
        let d = &r.data;
        d.is_object()
            && (d["locked"].is_null() || d["locked"] == false || d["locked"] == 0)
            && (d["groupId"].is_null() || d["groupId"] == "" || d["groupId"] == 0)
    };
    let name = index.attr(doc, wire, "NET").ok()??;
    let id = text(&attr.header["id"])?;
    if !clean(name)
        || !clean(wire)
        || !clean(id)
        || id == wire
        || !standalone(parent)
        || !standalone(attr)
    {
        return None;
    }
    for (line, _) in lines {
        if line.header["type"] == "LINE" {
            let source = text(&line.header["id"])?;
            if !clean(source) || source == id || source == wire || !standalone(line) {
                return None;
            }
        }
    }
    Some(name)
}

fn dots(data: &Value) -> Option<Vec<Edge>> {
    let mut edges = vec![];
    for line in data.as_array()? {
        let coords = line.as_array()?;
        if coords.len() < 4
            || !coords.len().is_multiple_of(2)
            || edges.len() + coords.len() / 2 > 20001
        {
            return None;
        }
        let mut points = coords.as_chunks::<2>().0.iter().map(|[x, y]| pair(x, y));
        let mut a = points.next()??;
        for point in points {
            let b = point?;
            if a == b {
                return None;
            }
            edges.push(Edge(a, b));
            a = b;
        }
    }
    Some(edges)
}

fn segments<'a>(
    index: &'a Index,
    doc: &str,
    report: &mut Report,
) -> Result<Vec<Segment<'a>>, Problem> {
    let mut wires = BTreeMap::new();
    let mut groups = BTreeMap::<_, Vec<_>>::new();
    for &r in index.rows(doc) {
        let id = text(&r.header["id"]);
        match r.header["type"].as_str().unwrap_or_default() {
            "WIRE" => {
                if let Some(id) = id {
                    wires.insert(id, r);
                } else {
                    report.issue(doc, "", "unsupported_wire_id")?;
                }
            }
            "LINE" => {
                if let Some(group) = text(&r.data["lineGroup"]) {
                    groups.entry(group).or_default().push(r);
                }
            }
            "BUS" | "BUSENTRY" | "PORT" | "JUNCTION" | "NETLABEL" | "NO_CONNECT" => {
                report.issue(doc, id.unwrap_or(""), "unsupported_connection_primitive")?
            }
            _ => {}
        }
    }
    let mut attrs = BTreeMap::new();
    for &r in index.rows(doc) {
        if r.header["type"] != "ATTR" || r.data["key"] != "NET" {
            continue;
        }
        if let Some(parent) = text(&r.data["parentId"]).filter(|id| wires.contains_key(id)) {
            attrs
                .entry(parent)
                .and_modify(|a| *a = None)
                .or_insert(Some(r));
        } else {
            report.issue(
                doc,
                text(&r.header["id"]).unwrap_or(""),
                "unresolved_net_parent",
            )?;
        }
    }
    let mut result = vec![];
    for (wire, r) in wires {
        let lines = groups.remove(wire).unwrap_or_default();
        let line_count = lines.len();
        let mut geometry = vec![];
        if let Some(paths) = r.data.get("dots") {
            if !lines.is_empty() {
                report.issue(doc, wire, "mixed_wire_geometry")?;
                continue;
            }
            if let Some(edges) = dots(paths) {
                for edge in edges {
                    report.reserve()?;
                    geometry.push((r, edge));
                }
            } else {
                report.issue(doc, wire, "invalid_wire_dots")?;
            }
        } else {
            for line in lines {
                let data = &line.data;
                let points =
                    pair(&data["startX"], &data["startY"]).zip(pair(&data["endX"], &data["endY"]));
                if let Some((a, b)) = points
                    && a != b
                    && text(&line.header["id"]).is_some()
                {
                    report.reserve()?;
                    geometry.push((line, Edge(a, b)));
                } else {
                    report.issue(doc, wire, "unsupported_segment")?;
                }
            }
        }
        let wire_segment_count = geometry.len();
        if wire_segment_count == 0 {
            report.issue(doc, wire, "missing_wire_geometry")?;
            continue;
        }
        let direct_net = match attrs.get(wire) {
            Some(Some(attr)) if line_count == 0 || line_count == wire_segment_count => {
                direct_net(index, doc, wire, r, attr, &geometry)
            }
            _ => None,
        };
        for (source, edge) in geometry {
            result.push(Segment {
                wire,
                source,
                edge,
                direct_net,
                wire_segment_count,
            });
        }
    }
    for group in groups.keys() {
        report.issue(doc, group, "line_group_without_wire")?;
    }
    Ok(result)
}

#[derive(Default)]
struct Group<'a> {
    names: BTreeSet<&'a str>,
    wires: BTreeSet<&'a str>,
    segments: usize,
    pins: usize,
    uncertain: bool,
}
impl<'a> Group<'a> {
    fn name(&self) -> Option<&'a str> {
        if !self.uncertain && self.names.len() == 1 {
            self.names.first().copied()
        } else {
            None
        }
    }
}

pub(super) fn analyze(
    index: &Index,
    doc: &str,
    pins: Vec<Pin>,
    report: &mut Report,
) -> Result<(), Problem> {
    let segments = segments(index, doc, report)?;
    let n = segments.len();
    report.charge(n * (n.saturating_sub(1)) / 2 + n * pins.len())?;
    let mut endpoints = BTreeMap::<Point, Vec<usize>>::new();
    let mut groups = Groups::new(n);
    for (i, s) in segments.iter().enumerate() {
        for p in [s.edge.0, s.edge.1] {
            let incident = endpoints.entry(p).or_default();
            if let Some(&first) = incident.first() {
                groups.join(i, first);
            }
            incident.push(i);
        }
    }
    let mut info = BTreeMap::<usize, Group>::new();
    let mut wire_groups = BTreeMap::<_, BTreeSet<_>>::new();
    for (i, s) in segments.iter().enumerate() {
        let root = groups.root(i);
        let group = info.entry(root).or_default();
        group.segments += 1;
        group.wires.insert(s.wire);
        wire_groups.entry(s.wire).or_default().insert(root);
        match index.attr(doc, s.wire, "NET") {
            Ok(Some(name)) => {
                group.names.insert(name);
            }
            Err(()) => group.uncertain = true,
            Ok(None) => {}
        }
    }
    for (wire, roots) in wire_groups {
        if roots.len() > 1 {
            report.issue(doc, wire, "disconnected_wire_geometry")?;
        }
    }
    for (point, indices) in &endpoints {
        if indices.len() > 1 {
            report.contact(
                doc,
                json!({"kind":"shared_endpoint","point":coordinates(*point),
                "segments":indices,"group_id":groups.root(indices[0]),"joins":true}),
            )?;
        }
    }
    for (i, s) in segments.iter().enumerate() {
        let root = groups.root(i);
        report.segments.push(json!({"document_id":doc,"segment_index":i,"group_id":root,"wire_id":s.wire,
            "direct_net":s.direct_net,"wire_segment_count":s.wire_segment_count,
            "net":info[&root].name(),"start":coordinates(s.edge.0),"end":coordinates(s.edge.1),
            "source_type":s.source.header["type"],"source_id":s.source.header["id"],"file":s.source.file,"line":s.source.line}));
        for (j, t) in segments.iter().enumerate().skip(i + 1) {
            if let Some((kind, point)) = s.edge.contact(t.edge) {
                report.contact(
                    doc,
                    json!({"kind":kind,"segments":[i,j],"point":point.map(coordinates),
                    "same_wire":s.wire==t.wire,"joins":false}),
                )?;
            }
        }
    }
    let mut pin_points = BTreeMap::<Point, Vec<usize>>::new();
    for (num, mut pin) in pins.into_iter().enumerate() {
        let mut interior = vec![];
        pin_points.entry(pin.point).or_default().push(num);
        for (i, s) in segments.iter().enumerate() {
            if s.edge.inside(pin.point) {
                interior.push(i);
            }
        }
        if !interior.is_empty() {
            report.contact(doc,json!({"kind":"pin_on_interior","point":coordinates(pin.point),"pin_index":num,"segments":interior,"joins":false}))?;
        }
        pin.row["pin_index"] = json!(num);
        pin.row["group_id"] = Value::Null;
        pin.row["net"] = Value::Null;
        if let Some(indices) = endpoints.get(&pin.point) {
            let root = groups.root(indices[0]);
            let group = info.get_mut(&root).expect("endpoint group");
            group.pins += 1;
            pin.row["group_id"] = json!(root);
            pin.row["net"] = json!(group.name());
            pin.row["contact"] = json!("wire_endpoint");
            pin.row["endpoint_segments"] = json!(indices);
        } else {
            pin.row["contact"] = json!(if interior.is_empty() {
                "no_wire_endpoint"
            } else {
                "interior_only"
            });
        }
        report.pins.push(pin.row);
    }
    for (point, indices) in pin_points {
        if indices.len() > 1 {
            report.contact(doc,json!({"kind":"coincident_pins","pins":indices,"point":coordinates(point),"joins":false}))?;
        }
    }
    for (root, group) in info {
        let status = if group.uncertain || group.names.len() > 1 {
            report.issue(doc, segments[root].wire, "ambiguous_net_names")?;
            "ambiguous"
        } else if group.names.is_empty() {
            "unnamed"
        } else {
            "named"
        };
        report.reserve()?;
        report.nets.push(json!({"document_id":doc,"group_id":root,"net":group.name(),"names":group.names,
            "name_status":status,"wire_ids":group.wires,"segments":group.segments,"pins":group.pins}));
    }
    Ok(())
}
