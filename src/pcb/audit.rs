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
    /// One membership row per named modeled object. With an ID, considers all modeled objects on its net, including indirect connections.
    Groups,
    /// Track endpoints and vias with no confirmed same-net neighbor in the model. Other PCB objects can carry the connection.
    Unmatched,
    /// For each supported round drill, nearest observed straight outline centerline segment minus drill radius, in mil. Center side is classified only for a single four-sided axis-aligned rectangle. A gap inside the numerical band has uncertain sign.
    EdgeDistances,
    /// For each supported round opening, nearest modeled drill or circular multilayer slot by nominal signed edge gap in mil. A gap inside the numerical band has uncertain sign. Footprint cutouts can be absent from native enumeration.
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
    /// Exact primitive ID. Contacts match either object. Distances select the opening being measured.
    /// target_modeled reports membership in the copper or opening model before net, relation and paging filters.
    /// Unnamed copper has no groups or unmatched rows. Without an ID, target_modeled is null. Summary takes no ID.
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

fn numerical_band(values: impl IntoIterator<Item = f64>) -> f64 {
    64.0 * f64::EPSILON * values.into_iter().map(f64::abs).fold(1.0, f64::max)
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
            self.drills.len().saturating_sub(1)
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
                self.drills
                    .iter()
                    .filter(|o| o.id != d.id)
                    .map(|o| (o, distance(d.at, o.at) - (d.diameter + o.diameter) / 2.0))
                    .min_by(|a, b| a.1.total_cmp(&b.1))
                    .map(|(o, gap)| {
                        (
                            json!({"id":o.id,"kind":o.kind,"center":o.at,"diameter":o.diameter}),
                            gap,
                            numerical_band([
                                d.at[0], d.at[1], d.diameter, o.at[0], o.at[1], o.diameter,
                            ]),
                        )
                    })
            } else {
                self.edges
                    .iter()
                    .map(|e| (e, point_segment(d.at, e.a, e.b) - d.diameter / 2.0))
                    .min_by(|a, b| a.1.total_cmp(&b.1))
                    .map(|(e, gap)| {
                        (
                            json!({"id":e.id,"from":e.a,"to":e.b}),
                            gap,
                            numerical_band([
                                d.at[0], d.at[1], d.diameter, e.a[0], e.a[1], e.b[0], e.b[1],
                            ]),
                        )
                    })
            };
            rows.add(|| {
                let nearest = nearest.map(|(mut item, gap, band)| {
                    let relation = if gap < -band {
                        "negative_gap"
                    } else if gap > band {
                        "positive_gap"
                    } else {
                        "within_numerical_band"
                    };
                    item["gap_mil"] = json!(gap);
                    item["numerical_band_mil"] = json!(band);
                    item["gap_relation"] = json!(relation);
                    item
                });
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
        result["target_modeled"] = json!(
            q.id.as_deref()
                .map(|id| self.drills.iter().any(|d| d.id == id))
        );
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
        flags[0] |= neighbor.meets_endpoint(a, b, width, epsilon);
        flags[1] |= neighbor.meets_endpoint(b, a, width, epsilon);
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
        let epsilon = numerical_band(bounds.iter().flatten().copied());
        let target =
            q.id.as_deref()
                .and_then(|id| items.iter().position(|i| i.id == id));
        let group_focus = q.view == View::Groups && q.id.is_some();
        let target_net = target
            .map(|i| items[i].net.as_str())
            .filter(|s| !s.is_empty());
        let mut sweep = (0..n).collect::<Vec<_>>();
        if group_focus {
            // An entire same-net chain may join the target. Other nets cannot join it.
            sweep.retain(|&i| {
                target_net.is_some_and(|net| {
                    items[i].net == net && q.net.as_deref().is_none_or(|s| s == net)
                })
            });
        }
        sweep.sort_by(|&a, &b| bounds[a][0].total_cmp(&bounds[b][0]));
        // A contact or unmatched terminal depends only on this object's
        // immediate neighbors. Group membership can extend through peers.
        let focus_position =
            q.id.as_ref()
                .filter(|_| matches!(q.view, View::Contacts | View::Unmatched))
                .map(|_| {
                    target
                        .and_then(|t| sweep.iter().position(|&i| i == t))
                        .unwrap_or(n)
                });
        let mut rows = Rows::new(q);
        let (mut examined, mut overlap, mut uncertain, mut different) =
            (0usize, 0usize, 0usize, 0usize);
        for (pos, &i) in sweep.iter().enumerate() {
            // Keep the full sweep's pair order and first/second identity for pagination.
            let candidates = match focus_position {
                Some(p) if p > pos => sweep.get(p..=p).unwrap_or_default(),
                Some(p) if p < pos => continue,
                _ => &sweep[pos + 1..],
            };
            for &j in candidates {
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
        report["target_modeled"] = json!(q.id.as_ref().map(|_| target.is_some()));
        report["numerical_band_mil"] = json!(epsilon);
        report["pair_search"] = if group_focus {
            json!({"scope":"requested_net","id":q.id,"net":target_net,"x_candidates_examined":examined})
        } else {
            json!({"scope":if focus_position.is_some() {"requested_primitive"} else {"all_modeled_objects"},
                "id":focus_position.and(q.id.as_deref()),"x_candidates_examined":examined})
        };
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
            "copper_model":"Models round-ended straight tracks on active signal layers and through-via annuli on active top/bottom layers. A third object's drill hole or slot can remove copper at a contact or interrupt a track between two contacts; this is not modeled.",
            "excluded_from_connectivity":["pad copper","arcs","polylines","pours","fills","plane and unclassified layers","blind/stitching vias","inner-layer via copper"],
            "hole_scope":"Measured native round vias, centered round pad holes and single-circle multilayer FILL cutouts. Nearest distances cover only these openings. Footprint-embedded cutouts are unverified when instances exist; slots and offset holes can be closer. gap_mil retains the nominal value; its sign inside numerical_band_mil is inconclusive.",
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
    fn a_separate_round_hole_does_not_clip_the_pairwise_copper_model() {
        let mut scene = inputs();
        scene.drills = serde_json::from_value(json!([
            {"id":"hole","kind":"round_pad_hole","net":"","at":[3,0],"diameter":4}
        ]))
        .unwrap();
        let report = scene
            .copper(&request(
                "contacts",
                json!({"id":"b","relation":"different_nets"}),
            ))
            .unwrap();
        assert_eq!(report["total"], 1);
        assert_eq!(report["items"][0]["evidence"], "positive_nominal_overlap");
        assert_eq!(report["items"][0]["basis"], "crossing_reported_centerlines");
    }
    #[test]
    fn offset_terminals_inside_a_drill_require_an_actual_same_net_path_to_the_ring() {
        for (start, end, net, layer, expected) in [
            (-20., 1., "P", 1, vec!["track_start"]),
            (1., -20., "P", 2, vec!["track_end"]),
            (0., 1., "P", 1, vec!["track_start", "track_end"]),
            (0., 5.5, "P", 1, vec!["track_start"]), // only the far cap reaches copper
            (-20., 1., "N", 1, vec!["track_start", "track_end"]),
            (-20., 1., "P", 15, vec!["track_start", "track_end"]),
        ] {
            let mut scene = inputs();
            scene.items=serde_json::from_value(json!([
                {"id":"track","kind":"track","layer":layer,"width":2,"net":net,"a":[start,0],"b":[end,0]},
                {"id":"via","kind":"via","at":[0,0],"diameter":20,"hole":12,"net":"P"}
            ])).unwrap();
            let report = scene
                .copper(&request("unmatched", json!({"id":"track"})))
                .unwrap();
            let locations = report["items"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| row["location"].as_str().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(locations, expected, "{start}, {end}, {net}, layer {layer}");
        }
    }

    #[test]
    fn focused_results_match_the_complete_scan_order_and_pagination() {
        let scene = inputs();
        for view in ["contacts", "unmatched"] {
            let all = scene.copper(&request(view, json!({}))).unwrap();
            for id in ["a", "c", "d", "e", "missing"] {
                let expected = all["items"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|row| row["id"] == id || row["first"] == id || row["second"] == id)
                    .collect::<Vec<_>>();
                let result = scene.copper(&request(view, json!({"id":id}))).unwrap();
                assert_eq!(result["items"], json!(expected));
                assert_eq!(result["numerical_band_mil"], all["numerical_band_mil"]);
                assert_eq!(result["pair_search"]["scope"], "requested_primitive");
                let page = scene
                    .copper(&request(view, json!({"id":id,"offset":1,"limit":1})))
                    .unwrap();
                assert_eq!(page["total"], expected.len());
                assert_eq!(
                    page["items"],
                    json!(expected.iter().skip(1).take(1).collect::<Vec<_>>())
                );
            }
        }
        let subset = scene
            .copper(&request(
                "contacts",
                json!({"id":"a","net":"N","relation":"different_nets"}),
            ))
            .unwrap();
        assert_eq!(subset["items"][0]["second"], "b");
        let group = scene.copper(&request("groups", json!({"id":"c"}))).unwrap();
        assert_eq!(group["items"][0]["member_count"], 3);
        assert_eq!(group["pair_search"]["scope"], "requested_net");
        assert_eq!(group["pair_search"]["net"], "P");
        assert_eq!(group["pair_search"]["id"], "c");
    }

    #[test]
    fn widely_spaced_parallel_tracks_stay_within_budget_for_an_exact_terminal_or_contact() {
        let mut scene = inputs();
        scene.items = (0..2450)
            .map(|i| {
                let y = f64::from(i) * 4.;
                Item {
                    id: format!("t{i:04}"),
                    net: "P".into(),
                    shape: Shape::Track {
                        layer: 1,
                        a: [0., y],
                        b: [20., y],
                        width: 1.,
                    },
                }
            })
            .collect();
        let contacts = scene
            .copper(&request("contacts", json!({"id":"t1200"})))
            .unwrap();
        assert_eq!(contacts["target_modeled"], true);
        assert_eq!(contacts["total"], 0);
        assert_eq!(contacts["pair_search"]["x_candidates_examined"], 2449);
        assert!(contacts.get("positive_overlap_pairs").is_none());
        let unmatched = scene
            .copper(&request("unmatched", json!({"id":"t1200"})))
            .unwrap();
        assert_eq!(unmatched["total"], 2);
        assert_eq!(unmatched["pair_search"]["x_candidates_examined"], 2449);
        assert_eq!(
            scene.copper(&request("summary", json!({}))).unwrap_err(),
            TOO_LARGE
        );
    }
    #[test]
    fn distances_use_round_drill_radii_and_finite_outline_segments() {
        let scene = inputs();
        let hole = scene
            .distances(&request("hole_distances", json!({"id":"d"})))
            .unwrap();
        assert_eq!(hole["items"][0]["nearest"]["gap_mil"], -1.0);
        assert_eq!(hole["items"][0]["nearest"]["gap_relation"], "negative_gap");
        let edge = scene
            .distances(&request("edge_distances", json!({"id":"d"})))
            .unwrap();
        assert_eq!(edge["items"][0]["nearest"]["gap_mil"], 9.0);
        assert_eq!(edge["items"][0]["nearest"]["gap_relation"], "positive_gap");
    }
    #[test]
    fn target_group_follows_its_net_through_a_chain_despite_many_unrelated_parallel_tracks() {
        let mut scene = inputs();
        for i in 0..2450 {
            let y = 30. + 4. * f64::from(i);
            scene.items.push(Item {
                id: format!("other{i}"),
                net: "other".into(),
                shape: Shape::Track {
                    layer: 1,
                    a: [0., y],
                    b: [20., y],
                    width: 1.,
                },
            });
        }
        scene.prepare().unwrap();
        let group = scene.copper(&request("groups", json!({"id":"c"}))).unwrap();
        assert_eq!(group["items"][0]["group_id"], "a");
        assert_eq!(group["items"][0]["member_count"], 3);
        assert_eq!(group["target_modeled"], true);
        assert!(
            group["pair_search"]["x_candidates_examined"]
                .as_u64()
                .unwrap()
                <= 6
        );
        let filtered = scene
            .copper(&request("groups", json!({"id":"c","net":"N"})))
            .unwrap();
        assert_eq!(filtered["target_modeled"], true);
        assert_eq!(filtered["total"], 0);
        assert_eq!(filtered["pair_search"]["x_candidates_examined"], 0);
        let missing = scene
            .copper(&request("groups", json!({"id":"absent"})))
            .unwrap();
        assert_eq!(missing["target_modeled"], false);
        assert_eq!(missing["pair_search"]["net"], Value::Null);
        assert_eq!(missing["pair_search"]["x_candidates_examined"], 0);
        assert_eq!(
            scene.copper(&request("groups", json!({}))).unwrap_err(),
            TOO_LARGE
        );
    }
    #[test]
    fn decimal_tangencies_keep_the_nominal_gap_and_flag_the_numerical_band() {
        let mut scene = inputs();
        scene.drills = serde_json::from_value(json!([
            {"id":"a","net":"","kind":"round_pad_hole","at":[0,0],"diameter":0.2},
            {"id":"b","net":"","kind":"round_pad_hole","at":[0.3,0],"diameter":0.4}
        ]))
        .unwrap();
        scene.edges = vec![Edge {
            id: "e".into(),
            a: [0.1, -1.],
            b: [0.1, 1.],
        }];
        for view in ["edge_distances", "hole_distances"] {
            let result = scene.distances(&request(view, json!({"id":"a"}))).unwrap();
            let nearest = &result["items"][0]["nearest"];
            assert_eq!(nearest["gap_relation"], "within_numerical_band");
            assert!(
                nearest["gap_mil"].as_f64().unwrap().abs()
                    <= nearest["numerical_band_mil"].as_f64().unwrap()
            );
            if view == "hole_distances" {
                assert!(nearest["gap_mil"].as_f64().unwrap() < 0.);
            }
        }
    }
    #[test]
    fn target_membership_is_independent_of_filters_and_result_rows() {
        let mut scene = inputs();
        let isolated = scene.items.iter_mut().find(|i| i.id == "e").unwrap();
        isolated.net = String::new();
        for view in ["contacts", "groups", "unmatched"] {
            for (id, modeled) in [("e", true), ("f", false), ("missing", false)] {
                let report = scene.copper(&request(view, json!({"id":id}))).unwrap();
                assert_eq!(report["target_modeled"], modeled);
                assert_eq!(report["total"], 0);
            }
            let filtered = scene
                .copper(&request(view, json!({"id":"a","net":"other"})))
                .unwrap();
            assert_eq!(filtered["target_modeled"], true);
            assert_eq!(filtered["total"], 0);
        }
        for view in ["contacts", "groups", "unmatched", "summary"] {
            let report = scene.copper(&request(view, json!({}))).unwrap();
            assert_eq!(report.get("target_modeled"), Some(&Value::Null));
        }
        for view in ["hole_distances", "edge_distances"] {
            for (id, modeled) in [
                ("d", true),
                ("f", true),
                ("outline", false),
                ("a", false),
                ("missing", false),
            ] {
                let report = scene
                    .distances(&request(view, json!({"id":id,"net":"other"})))
                    .unwrap();
                assert_eq!(report["target_modeled"], modeled);
                assert_eq!(report["total"], 0);
            }
            let report = scene.distances(&request(view, json!({}))).unwrap();
            assert_eq!(report.get("target_modeled"), Some(&Value::Null));
        }
    }
    #[test]
    fn focused_hole_distance_keeps_candidates_on_other_nets() {
        let mut scene = inputs();
        scene.drills[1].net = "N".into();
        scene.drills.push(Drill {
            id: "same".into(),
            net: "P".into(),
            kind: "through_via".into(),
            at: [10., 4.],
            diameter: 2.,
        });
        let report = scene
            .distances(&request("hole_distances", json!({"id":"d","net":"P"})))
            .unwrap();
        assert_eq!(report["target_modeled"], true);
        assert_eq!(report["total"], 1);
        let drill = &report["items"][0];
        assert_eq!(drill["id"], "d");
        assert_eq!(drill["nearest"]["id"], "f");
        assert_eq!(drill["nearest"]["gap_mil"], -1.);
    }
    #[test]
    fn hole_distance_budget_counts_other_drills_only() {
        let q = request("hole_distances", json!({"net":"selected","limit":1}));
        for (total, selected, within_budget) in [(15_001, 200, true), (3_518, 853, false)] {
            let mut scene = inputs();
            scene.drills = (0..total)
                .map(|i| Drill {
                    id: format!("hole{i}"),
                    net: if i < selected { "selected" } else { "other" }.into(),
                    kind: "round_pad_hole".into(),
                    at: [f64::from(i) * 2., 0.],
                    diameter: 1.,
                })
                .collect();
            let report = scene.distances(&q);
            if within_budget {
                assert_eq!(selected * (total - 1), 3_000_000);
                assert_eq!(report.unwrap()["total"], selected);
            } else {
                assert_eq!(selected * (total - 1), 3_000_001);
                assert_eq!(report.unwrap_err(), TOO_LARGE);
            }
        }
    }
    #[test]
    fn a_single_modeled_opening_can_have_no_measurable_neighbor() {
        let mut scene = inputs();
        scene.drills.truncate(1);
        scene.edges.clear();
        for view in ["hole_distances", "edge_distances"] {
            let q = request(view, json!({"id":"d"}));
            let report = scene.distances(&q).unwrap();
            assert_eq!(report["target_modeled"], true);
            assert_eq!(report["total"], 1);
            assert_eq!(report["items"][0].get("nearest"), Some(&Value::Null));
            let absent = scene
                .distances(&request(view, json!({"id":"missing"})))
                .unwrap();
            assert_eq!(absent["target_modeled"], false);
            assert_eq!(absent["total"], 0);
        }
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
