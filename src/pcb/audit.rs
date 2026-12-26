//! Geometry of native straight copper lines, ordinary through vias and selected round drills.
mod geometry;

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    schematic::invalid,
};
use geometry::{Item, Point, Shape, distance, point_segment};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const SCRIPT: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/pcb_audit.js")
);
const LIMIT: usize = 20_000;
const COMPARISONS: usize = 3_000_000;
const TOO_LARGE: Problem = Problem {
    code: "audit_size",
    message: "PCB geometry exceeds the input or comparison limit. No partial audit was returned.",
};

#[derive(Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Model counts, positive-overlap contacts, numerical tangencies and same-net group totals.
    #[default]
    Summary,
    /// Pairs of nominal copper shapes on shared modeled layers. Includes near tangencies, identified separately.
    Contacts,
    /// One membership row per named modeled object. Equal group IDs identify a connected component within this model.
    Groups,
    /// Track endpoints and vias with no confirmed same-net neighbor in the model. Other PCB objects can carry the connection.
    Unmatched,
    /// For each supported round drill, nearest observed straight outline centerline segment minus drill radius, in mil. Center side is classified only for a single four-sided axis-aligned rectangle.
    EdgeDistances,
    /// For each supported round opening, nearest modeled drill or circular multilayer slot by signed edge gap in the XY plane, in mil. Footprint cutouts can be absent from native enumeration.
    HoleDistances,
}
#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Relation {
    DifferentNets,
    SameNet,
    Unnamed,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    #[serde(flatten)]
    target: Target,
    /// Exact active PCB UUID when supplied. A different document is never opened.
    pcb_id: Option<String>,
    #[serde(default)]
    view: View,
    /// Exact primitive ID. For contacts, can match either object. For distances, selects the drill being measured. Not used with summary.
    id: Option<String>,
    /// Exact native net name. For contacts, can match either object. For distances, selects the drill being measured. Not used with summary.
    net: Option<String>,
    /// Optional net relationship filter, available only for contacts.
    relation: Option<Relation>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Deserialize)]
struct Snapshot {
    items: Vec<Item>,
    drills: Vec<Drill>,
    edges: Vec<Edge>,
    active_layers: Vec<u32>,
    coverage: Value,
}
#[derive(Deserialize)]
struct Drill {
    id: String,
    net: String,
    kind: String,
    at: Point,
    diameter: f64,
}
#[derive(Deserialize)]
struct Edge {
    id: String,
    a: Point,
    b: Point,
}

struct Rows<'a> {
    q: &'a Inspect,
    items: Vec<Value>,
    total: usize,
}
impl<'a> Rows<'a> {
    fn new(q: &'a Inspect) -> Self {
        Self {
            q,
            items: vec![],
            total: 0,
        }
    }
    fn add(&mut self, build: impl FnOnce() -> Value) {
        if self.total >= self.q.paging.offset as usize
            && self.items.len() < self.q.paging.limit as usize
        {
            self.items.push(build());
        }
        self.total += 1;
    }
    fn finish(self) -> Value {
        let next = u64::from(self.q.paging.offset) + self.items.len() as u64;
        json!({"items":self.items,"total":self.total,"offset":self.q.paging.offset,
            "next_offset":(next<self.total as u64).then_some(next)})
    }
}
impl Inspect {
    fn matches(&self, id: &str, net: &str) -> bool {
        self.id.as_ref().is_none_or(|s| s == id) && self.net.as_ref().is_none_or(|s| s == net)
    }
    fn pair(&self, a: &Item, b: &Item) -> bool {
        self.id.as_ref().is_none_or(|s| s == &a.id || s == &b.id)
            && self.net.as_ref().is_none_or(|s| s == &a.net || s == &b.net)
    }
    fn validate(&self) -> Result<(), Problem> {
        self.paging.check()?;
        if [&self.pcb_id, &self.id]
            .into_iter()
            .flatten()
            .any(|v| v.trim().is_empty())
            || (self.view == View::Summary && (self.id.is_some() || self.net.is_some()))
            || (self.relation.is_some() && self.view != View::Contacts)
        {
            return Err(invalid(
                "Use nonblank IDs. Summary takes no filters; relation applies only to contacts.",
            ));
        }
        Ok(())
    }
}
impl Snapshot {
    fn prepare(&mut self) -> Result<(), Problem> {
        if self.items.len() > LIMIT || self.edges.len() > LIMIT || self.drills.len() > LIMIT {
            return Err(TOO_LARGE);
        }
        self.items.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        self.drills.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        self.edges.sort_by(|a, b| a.id.cmp(&b.id));
        if !self.coverage.is_object()
            || self.items.iter().any(|i| i.id.is_empty())
            || self.drills.iter().any(|d| d.id.is_empty())
            || self.edges.iter().any(|e| e.id.is_empty())
            || self.items.windows(2).any(|p| p[0].id == p[1].id)
            || self.drills.windows(2).any(|p| p[0].id == p[1].id)
        {
            return Err(INVALID_REPLY);
        }
        Ok(())
    }

    fn distances(&self, q: &Inspect) -> Result<Value, Problem> {
        let mut rows = Rows::new(q);
        let selected = self
            .drills
            .iter()
            .filter(|d| q.matches(&d.id, &d.net))
            .collect::<Vec<_>>();
        let candidates = if q.view == View::HoleDistances {
            self.drills.len()
        } else {
            self.edges.len()
        };
        if selected.len().saturating_mul(candidates) > COMPARISONS {
            return Err(TOO_LARGE);
        }
        let rectangle = if q.view == View::EdgeDistances
            && [
                "native_outline_arcs",
                "invalid_geometry",
                "skipped_outline_paths",
                "lines_without_layer",
            ]
            .iter()
            .all(|&key| self.coverage[key].as_u64() == Some(0))
        {
            geometry::closed_rectangle(&self.edges)
        } else {
            None
        };
        for d in selected {
            let nearest = if q.view == View::HoleDistances {
                self.drills.iter().filter(|o|o.id!=d.id)
                    .map(|o|(o,distance(d.at,o.at)-(d.diameter+o.diameter)/2.0))
                    .min_by(|a,b|a.1.total_cmp(&b.1))
                    .map(|(o,gap)|json!({"id":o.id,"kind":o.kind,"center":o.at,"diameter":o.diameter,"gap_mil":gap}))
            } else {
                self.edges
                    .iter()
                    .map(|e| (e, point_segment(d.at, e.a, e.b) - d.diameter / 2.0))
                    .min_by(|a, b| a.1.total_cmp(&b.1))
                    .map(|(e, gap)| json!({"id":e.id,"from":e.a,"to":e.b,"gap_mil":gap}))
            };
            rows.add(|| {
                let mut row=json!({"id":d.id,"kind":d.kind,"net":d.net,"center":d.at,"diameter":d.diameter,"nearest":nearest});
                if q.view==View::EdgeDistances {
                    row["center_relative_to_rectangle"]=json!(rectangle.map(|[x0,y0,x1,y1]|{
                        let [x,y]=d.at;
                        if x<x0 || y<y0 || x>x1 || y>y1{"outside"}
                        else if x==x0 || y==y0 || x==x1 || y==y1{"on_edge"}else{"inside"}
                    }));
                }
                row
            });
        }
        let mut result = rows.finish();
        if q.view == View::EdgeDistances {
            result["observed_axis_aligned_rectangle_mil"] = json!(rectangle);
        }
        Ok(result)
    }
}

// The smallest ID in stable input order is the reproducible public group ID.
struct Groups(Vec<usize>);
impl Groups {
    fn root(&mut self, mut i: usize) -> usize {
        while self.0[i] != i {
            self.0[i] = self.0[self.0[i]];
            i = self.0[i];
        }
        i
    }
    fn join(&mut self, i: usize, j: usize) {
        let (a, b) = (self.root(i), self.root(j));
        self.0[a.max(b)] = a.min(b);
    }
}
fn mark_endpoints(shape: &Shape, neighbor: &Shape, flags: &mut [bool; 2], epsilon: f64) {
    if let Shape::Track { a, b, width, .. } = *shape {
        flags[0] |= neighbor.meets_endpoint(a, width, epsilon);
        flags[1] |= neighbor.meets_endpoint(b, width, epsilon);
    }
}
impl Snapshot {
    fn copper(&self, q: &Inspect) -> Result<Value, Problem> {
        let items = &self.items;
        let n = items.len();
        let mut groups = Groups((0..n).collect());
        let mut anchors = vec![[false; 2]; n];
        let mut adjacent = vec![false; n];
        let outer = [1, 2]
            .into_iter()
            .filter(|l| self.active_layers.contains(l))
            .collect::<Vec<_>>();
        let bounds = items.iter().map(|i| i.shape.bounds()).collect::<Vec<_>>();
        let scale = bounds.iter().flatten().map(|x| x.abs()).fold(1.0, f64::max);
        let epsilon = 64.0 * f64::EPSILON * scale;
        let mut sweep = (0..n).collect::<Vec<_>>();
        sweep.sort_by(|&a, &b| bounds[a][0].total_cmp(&bounds[b][0]));
        let mut rows = Rows::new(q);
        let (mut examined, mut overlap, mut uncertain, mut different) =
            (0usize, 0usize, 0usize, 0usize);
        for (pos, &i) in sweep.iter().enumerate() {
            for &j in &sweep[pos + 1..] {
                if bounds[j][0] > bounds[i][2] + epsilon {
                    break;
                }
                examined += 1;
                if examined > COMPARISONS {
                    return Err(TOO_LARGE);
                }
                if bounds[j][1] > bounds[i][3] + epsilon || bounds[i][1] > bounds[j][3] + epsilon {
                    continue;
                }
                let (a, b) = (&items[i], &items[j]);
                let layers = a.shape.layers_with(&b.shape, &outer);
                if layers.is_empty() {
                    continue;
                }
                let margin = a.shape.overlap_margin(&b.shape);
                if margin < -epsilon {
                    continue;
                }
                let relation = if a.net.is_empty() || b.net.is_empty() {
                    Relation::Unnamed
                } else if a.net == b.net {
                    Relation::SameNet
                } else {
                    Relation::DifferentNets
                };
                let evidence = if margin > epsilon {
                    overlap += 1;
                    if relation == Relation::DifferentNets {
                        different += 1;
                    }
                    if relation == Relation::SameNet {
                        groups.join(i, j);
                        adjacent[i] = true;
                        adjacent[j] = true;
                        mark_endpoints(&a.shape, &b.shape, &mut anchors[i], epsilon);
                        mark_endpoints(&b.shape, &a.shape, &mut anchors[j], epsilon);
                    }
                    "positive_nominal_overlap"
                } else {
                    uncertain += 1;
                    "within_numerical_band"
                };
                if q.view == View::Contacts
                    && q.pair(a, b)
                    && q.relation.is_none_or(|r| r == relation)
                {
                    rows.add(||json!({"first":a.id,"first_net":a.net,"second":b.id,"second_net":b.net,
                        "layers":layers,"relation":relation,"evidence":evidence,"basis":a.shape.basis(&b.shape,epsilon),
                        "overlap_margin_mil":margin}));
                }
            }
        }
        let mut sizes = BTreeMap::<usize, usize>::new();
        for (i, item) in items.iter().enumerate() {
            if !item.net.is_empty() {
                *sizes.entry(groups.root(i)).or_default() += 1;
            }
        }
        let mut unmatched = 0;
        for (i, item) in items.iter().enumerate() {
            if item.net.is_empty() {
                continue;
            }
            let root = groups.root(i);
            let matched = q.matches(&item.id, &item.net);
            if q.view == View::Groups && matched {
                rows.add(||json!({"id":item.id,"net":item.net,"group_id":items[root].id,"member_count":sizes[&root]}));
            }
            let mut unconnected = |kind: &str, at: Point| {
                unmatched += 1;
                if q.view == View::Unmatched && matched {
                    rows.add(|| json!({"id":item.id,"net":item.net,"point":at,"location":kind}));
                }
            };
            match item.shape {
                Shape::Track { a, b, .. } => {
                    if !anchors[i][0] {
                        unconnected("track_start", a);
                    }
                    if !anchors[i][1] {
                        unconnected("track_end", b);
                    }
                }
                Shape::Via { at, .. } if !adjacent[i] => unconnected("via", at),
                _ => {}
            }
        }
        if q.view == View::Summary {
            rows.add(||json!({"modeled_objects":n,"named_groups":sizes.len(),"positive_overlap_pairs":overlap,
                "different_named_net_overlaps":different,"near_tangencies":uncertain,"unmatched_named_terminals":unmatched}));
        }
        let mut report = rows.finish();
        report["numerical_band_mil"] = json!(epsilon);
        Ok(report)
    }
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.validate()?;
        let (info, data) = editor::query(
            &self.target,
            SCRIPT,
            json!({"pcb_id":self.pcb_id,"max_inputs":LIMIT}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "no_active_pcb" => Problem {
                    code: "no_active_pcb",
                    message: "The selected project needs an active PCB editing tab.",
                },
                "pcb_changed" => Problem {
                    code: "pcb_changed",
                    message: "The active PCB or tab changed during the audit.",
                },
                "audit_changed" => Problem {
                    code: "audit_changed",
                    message: "The PCB source changed while gathering geometry. Request a fresh audit.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "The native PCB source is unavailable for checking snapshot consistency.",
                },
                "audit_size" => TOO_LARGE,
                _ => INVALID_REPLY,
            });
        }
        let pcb = data["pcb"].clone();
        let id = pcb["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(INVALID_REPLY)?;
        if self.pcb_id.as_deref().is_some_and(|p| p != id) {
            return Err(editor::CHANGED);
        }
        let mut native: Snapshot = serde_json::from_value(data).map_err(|_| INVALID_REPLY)?;
        native.prepare()?;
        let mut report = if matches!(self.view, View::EdgeDistances | View::HoleDistances) {
            native.distances(&self)?
        } else {
            native.copper(&self)?
        };
        report["view"] = json!(self.view);
        report["editor"] = json!(info);
        report["pcb"] = pcb;
        report["units"] = json!("mil");
        let omitted_layers = native.coverage["excluded_plane_or_unknown_layers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_u64);
        let mut enabled_layers: Vec<_> = native
            .active_layers
            .iter()
            .copied()
            .map(u64::from)
            .chain(omitted_layers)
            .collect();
        enabled_layers.sort_unstable();
        report["coverage"] = json!({"native":native.coverage,"modeled_objects":native.items.len(),
            "round_openings":native.drills.len(),"round_drills":native.drills.iter().filter(|d|d.kind!="round_slot_region").count(),
            "straight_outline_segments":native.edges.len(),"active_copper_layers":enabled_layers,"modeled_signal_layers":native.active_layers,
            "copper_model":"Round-ended straight tracks; through-via annuli on active top/bottom layers only.",
            "excluded_from_connectivity":["pad copper","arcs","polylines","pours","fills","plane and unclassified layers","blind/stitching vias","inner-layer via copper"],
            "hole_scope":"Measured native round vias, centered round pad holes and single-circle multilayer FILL cutouts. Nearest distances cover only these openings. Footprint-embedded cutouts are unverified when instances exist; slots and offset holes can be closer.",
            "outline_scope":"Observed layer-11 lines and straight polyline segments. Center side is reported only for a recognized four-side rectangle; cutout topology is not inferred.",
            "native_drc_run":false,"manufacturing_rules_checked":false});
        Ok(report)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(view: &str, extra: Value) -> Inspect {
        let mut raw = json!({"project":"Demo","view":view});
        raw.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        serde_json::from_value(raw).unwrap()
    }
    fn inputs() -> Snapshot {
        let mut snapshot: Snapshot =
            serde_json::from_value(json!({"active_layers":[1,2,15],"coverage":{},
            "items":[
                {"id":"a","net":"P","kind":"track","layer":1,"a":[0,0],"b":[10,0],"width":1},
                {"id":"b","net":"N","kind":"track","layer":1,"a":[3,-5],"b":[3,5],"width":1},
                {"id":"c","net":"P","kind":"track","layer":2,"a":[10,0],"b":[20,0],"width":1},
                {"id":"d","net":"P","kind":"via","at":[10,0],"diameter":4,"hole":2},
                {"id":"e","net":"P","kind":"track","layer":15,"a":[10,0],"b":[15,0],"width":1}],
            "drills":[{"id":"d","net":"P","kind":"through_via","at":[10,0],"diameter":2},
                {"id":"f","net":"","kind":"round_pad_hole","at":[13,0],"diameter":6}],
            "edges":[{"id":"outline","a":[0,-5],"b":[0,5]}]}))
            .unwrap();
        snapshot.prepare().unwrap();
        snapshot
    }
    #[test]
    fn same_layer_crossing_and_via_bridge_do_not_merge_nets_or_assume_inner_copper() {
        let scene = inputs();
        let contact = scene
            .copper(&request("contacts", json!({"relation":"different_nets"})))
            .unwrap();
        assert_eq!(contact["total"], 1);
        assert_eq!(
            contact["items"][0]["basis"],
            "crossing_reported_centerlines"
        );
        assert_eq!(contact["items"][0]["layers"], json!([1]));
        let groups = scene
            .copper(&request("groups", json!({"net":"P"})))
            .unwrap();
        let table = groups["items"].as_array().unwrap();
        assert_eq!(table.len(), 4);
        assert_eq!(table[0]["member_count"], 3);
        assert_eq!(table[1]["group_id"], "a");
        assert_eq!(table[3]["member_count"], 1);
        let markers = scene
            .copper(&request("unmatched", json!({"id":"a"})))
            .unwrap();
        assert_eq!(markers["total"], 1);
        assert_eq!(markers["items"][0]["location"], "track_start");
    }
    #[test]
    fn distances_use_round_drill_radii_and_finite_outline_segments() {
        let scene = inputs();
        let hole = scene
            .distances(&request("hole_distances", json!({"id":"d"})))
            .unwrap();
        assert_eq!(hole["items"][0]["nearest"]["gap_mil"], -1.0);
        let edge = scene
            .distances(&request("edge_distances", json!({"id":"d"})))
            .unwrap();
        assert_eq!(edge["items"][0]["nearest"]["gap_mil"], 9.0);
    }
    #[test]
    fn tangency_is_reported_separately_and_does_not_join_groups() {
        let mut scene = inputs();
        scene.items = serde_json::from_value(json!([
            {"kind":"track","layer":1,"net":"P","width":2,"a":[0,0],"b":[10,0],"id":"a"},
            {"kind":"track","layer":1,"net":"P","width":2,"a":[0,2],"b":[10,2],"id":"b"}
        ]))
        .unwrap();
        let summary = scene.copper(&request("summary", json!({}))).unwrap();
        assert_eq!(summary["items"][0]["near_tangencies"], 1);
        assert_eq!(summary["items"][0]["positive_overlap_pairs"], 0);
        assert_eq!(summary["items"][0]["named_groups"], 2);
        let beyond = scene
            .copper(&request("contacts", json!({"offset":5})))
            .unwrap();
        assert_eq!(beyond["total"], 1);
        assert!(beyond["items"].as_array().unwrap().is_empty());
        assert!(
            request("unmatched", json!({"relation":"different_nets"}))
                .validate()
                .is_err()
        );
    }
    #[test]
    fn classify_hole_centers_only_against_four_observed_closed_sides() {
        let mut scene = inputs();
        scene.coverage = json!({"native_outline_arcs":0,"invalid_geometry":0,"skipped_outline_paths":0,"lines_without_layer":0});
        scene.edges = serde_json::from_value(json!([
            {"id":"e","a":[9,-1],"b":[11,-1]},{"id":"e","a":[11,1],"b":[11,-1]},
            {"id":"e","a":[11,1],"b":[9,1]},{"id":"e","a":[9,1],"b":[9,-1]}
        ]))
        .unwrap();
        let q = request("edge_distances", json!({}));
        let report = scene.distances(&q).unwrap();
        assert_eq!(report["items"][0]["center_relative_to_rectangle"], "inside");
        assert_eq!(report["items"][0]["nearest"]["gap_mil"], 0.);
        assert_eq!(
            report["items"][1]["center_relative_to_rectangle"],
            "outside"
        );
        scene.coverage["native_outline_arcs"] = json!(1);
        assert!(scene.distances(&q).unwrap()["observed_axis_aligned_rectangle_mil"].is_null());
        scene.coverage["native_outline_arcs"] = json!(0);
        scene.edges[0].b = [11., 1.];
        assert!(scene.distances(&q).unwrap()["items"][0]["center_relative_to_rectangle"].is_null());
    }
}
