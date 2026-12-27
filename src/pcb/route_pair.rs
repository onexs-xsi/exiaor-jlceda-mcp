//! Read-only review of two user-specified PCB routes.
mod geometry;
#[cfg(test)]
mod tests;
mod tuning;

use super::{
    change::{PadRef, Point, copper},
    workflow::Route,
};
use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{CHANGED, INVALID_REPLY},
    schematic::invalid,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[derive(Clone, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Step {
    Track {
        to: Point,
    },
    Via {
        to_layer: u32,
        diameter: f64,
        hole_diameter: f64,
    },
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Lane {
    net: String,
    /// Exact starting signal layer.
    layer: u32,
    /// Track width in mil.
    line_width: f64,
    start: Point,
    start_pad: PadRef,
    end_pad: PadRef,
    /// Explicit track/via steps. Omit only with the shared parallel-endpoint template.
    #[serde(default)]
    #[schemars(length(max = 32))]
    steps: Vec<Step>,
    /// Optional exact native primitive IDs for the already drawn prefix, in order.
    #[serde(default)]
    #[schemars(length(max = 32))]
    completed_ids: Vec<String>,
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Direction {
    Direct,
    X,
    Y,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Template {
    /// Direct, horizontal-first (x), or vertical-first (y).
    kind: Direction,
    /// Exact end pad centers in mil, in lane order. Both paths must be translations on one signal layer.
    ends: [Point; 2],
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    project: String,
    project_id: String,
    pcb_id: String,
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exactly two different named nets with four exact component-owned instance pad IDs.
    lanes: [Lane; 2],
    /// Optional same-layer template; each lane's start and both supplied end centers must match the native pads.
    template: Option<Template>,
    /// Optional rectangular length extension on one explicit axial track.
    length_tuning: Option<tuning::Request>,
    /// Required copper-edge spacing between these paths in mil.
    min_pair_gap_mil: f64,
    /// Maximum difference in planar centerline length, excluding all via barrels, in mil.
    max_length_difference_mil: f64,
    /// Required gap from existing foreign copper in mil. Also applies between these two routes.
    min_foreign_copper_gap_mil: f64,
    /// Required gap from the one observed board outline centerline in mil.
    min_outline_gap_mil: f64,
    /// If set, count parallel overlap only for edge gaps at most this value in mil.
    /// Informational coverage; no minimum coupled length is inferred.
    parallel_gap_mil: Option<f64>,
}

fn named(v: &str) -> bool {
    !v.trim().is_empty() && v.len() <= 512 && !v.chars().any(char::is_control)
}

pub(super) fn bound_pad(r: &Value, p: &PadRef, net: &str) -> bool {
    let Some(owner) = p.component_id.as_deref() else {
        return false;
    };
    r["state"] == "met"
        && r["candidate_count"] == 1
        && r["pad_id"] == p.pad_id
        && r["component_id"] == owner
        && r["observed_net"] == net
        && r["pad_number"].as_str().is_some_and(named)
        && r["source_local_id"]
            .as_str()
            .filter(|id| named(id))
            .is_some_and(|local| p.pad_id.strip_prefix(owner) == Some(local))
}

/// Nominal geometry for two explicit paths. This does not read the active board.
pub(super) fn geometry_only(args: Value) -> Outcome {
    let mut request: Inspect = serde_json::from_value(args).map_err(|_| INVALID_REPLY)?;
    if request.template.is_some() || request.length_tuning.is_some() {
        return Err(invalid(
            "Two explicit polyline paths are required for a geometry-only comparison.",
        ));
    }
    request.prepare()?;
    geometry::review(&request)
}

impl Inspect {
    fn prepare(&mut self) -> Result<(), Problem> {
        let mut ids = BTreeSet::new();
        if ![&self.project, &self.project_id, &self.pcb_id]
            .into_iter()
            .all(|v| named(v))
            || self.lanes[0].net == self.lanes[1].net
            || self.lanes.iter().any(|l| {
                !named(&l.net)
                    || !copper(l.layer)
                    || l.line_width <= 0.
                    || geometry::measure(l.line_width).is_none()
                    || [&l.start_pad, &l.end_pad].into_iter().any(|p| {
                        !p.component_id.as_deref().is_some_and(named)
                            || !named(&p.pad_id)
                            || !ids.insert(p.pad_id.clone())
                    })
            })
        {
            return Err(invalid(
                "Choose one exact project and PCB, two distinct named nets, four distinct component-owned pad IDs, valid start layers and positive track widths.",
            ));
        }
        let mut bound = BTreeSet::new();
        if [
            self.min_pair_gap_mil,
            self.max_length_difference_mil,
            self.min_foreign_copper_gap_mil,
            self.min_outline_gap_mil,
        ]
        .into_iter()
        .chain(self.parallel_gap_mil)
        .any(|v| geometry::measure(v).is_none())
        {
            return Err(invalid(
                "Use nonnegative mil thresholds on the 0.001 mil grid, at most 1,000,000 mil.",
            ));
        }
        if let Some(t) = &self.template {
            if self.lanes.iter().any(|l| !l.steps.is_empty())
                || self.lanes[0].layer != self.lanes[1].layer
            {
                return Err(invalid(
                    "Use a template only with empty step lists on the same signal layer.",
                ));
            }
            let mut direction = None;
            for (lane, &end) in self.lanes.iter_mut().zip(&t.ends) {
                let a = geometry::loc(lane.start)?;
                let b = geometry::loc(end)?;
                let d = (b.0 - a.0, b.1 - a.1);
                if d == (0, 0) || direction.replace(d).is_some_and(|v| v != d) {
                    return Err(invalid(
                        "Both template start-to-end vectors must be identical and nonzero.",
                    ));
                }
                if d.0 != 0 && d.1 != 0 {
                    let bend = match t.kind {
                        Direction::Direct => None,
                        Direction::X => Some(Point {
                            x: end.x,
                            y: lane.start.y,
                        }),
                        Direction::Y => Some(Point {
                            x: lane.start.x,
                            y: end.y,
                        }),
                    };
                    if let Some(to) = bend {
                        lane.steps.push(Step::Track { to });
                    }
                }
                lane.steps.push(Step::Track { to: end });
            }
        }
        if self.lanes.iter().enumerate().any(|(i, l)| {
            // Prefix IDs refer to the expanded path and are checked again after tuning.
            let possible = l.steps.len()
                + if self
                    .length_tuning
                    .as_ref()
                    .is_some_and(|t| t.lane_index == i)
                {
                    4
                } else {
                    0
                };
            !(1..=32).contains(&l.steps.len())
                || l.completed_ids.len() > possible.min(32)
                || l.completed_ids
                    .iter()
                    .any(|id| !named(id) || !bound.insert(id))
        }) {
            return Err(invalid(
                "Provide 1–32 steps per net and only unique native IDs in a completed prefix.",
            ));
        }
        Ok(())
    }
    fn args(&self, l: &Lane, window_id: Option<&str>) -> Value {
        let mut a = json!({"project":self.project,"project_id":self.project_id,"pcb_id":self.pcb_id,
            "net":l.net,"layer":l.layer,"start":l.start,"line_width":l.line_width,"start_pad":l.start_pad,"end_pad":l.end_pad,
            "steps":l.steps,"min_outline_gap_mil":self.min_outline_gap_mil,
            "min_foreign_copper_gap_mil":self.min_foreign_copper_gap_mil});
        if let Some(w) = window_id {
            a["window_id"] = json!(w);
        }
        if !l.completed_ids.is_empty() {
            a["completed_ids"] = json!(l.completed_ids);
        }
        a
    }
    fn result(&self, observed: [Value; 2], pair: Value) -> Outcome {
        let [a, b] = &observed;
        let window = a["editor"]["window_id"].as_str().ok_or(INVALID_REPLY)?;
        if window.len() != 64
            || !window
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
            || self.window_id.as_deref().is_some_and(|w| w != window)
            || a["revision"].as_str().is_none_or(|v| v.len() != 64)
            || a["tab"].as_str().is_none_or(str::is_empty)
            || a["revision"] != b["revision"]
            || a["tab"] != b["tab"]
            || b["editor"]["window_id"] != window
            || observed.iter().any(|r| {
                r["pcb"]["id"] != self.pcb_id
                    || r["editor"]["project_id"] != self.project_id
                    || r["editor"]["project"] != self.project
                    || r["workflow"] != "route"
                    || r["applied"] != false
                    || r["saved"] != false
                    || r["electrical_verified"] != false
            })
        {
            return Err(CHANGED);
        }
        let mut lanes = Vec::new();
        let mut all_clear = true;
        let mut next = None;
        for (i, (l, r)) in self.lanes.iter().zip(&observed).enumerate() {
            let rows = r["steps"]
                .as_array()
                .filter(|rows| rows.len() == l.steps.len())
                .ok_or(INVALID_REPLY)?;
            let clear = rows.iter().enumerate().all(|(j, s)| {
                let expected = if j < l.completed_ids.len() {
                    "bound"
                } else {
                    "pending"
                };
                s["status"] == expected
                    && s["route_constraints"]["met"] == true
                    && bound_pad(&s["route_constraints"]["start_pad"], &l.start_pad, &l.net)
                    && bound_pad(&s["route_constraints"]["end_pad"], &l.end_pad, &l.net)
                    && ["outline", "foreign_copper"]
                        .iter()
                        .all(|&k| s["route_constraints"][k]["state"] == "met")
            }) && if l.completed_ids.len() == rows.len() {
                r["state"] == "complete" && r["next"].is_null()
            } else {
                r["state"] == "ready"
                    && r["next"]["id"] == "pcb.preview"
                    && r["next"]["index"] == l.completed_ids.len()
                    && r["next"]["args"]["expected_revision"] == a["revision"]
            };
            all_clear &= clear;
            if clear && next.is_none() && l.completed_ids.len() < rows.len() {
                let mut args = self.args(l, Some(window));
                args["expected_revision"] = a["revision"].clone();
                next = Some(
                    json!({"id":"pcb.route","lane_index":i,"expected_revision":a["revision"],"args":args}),
                );
            }
            let issues:Vec<_>=rows.iter().filter_map(|s|{
                let insufficient=["start_pad","end_pad"].into_iter().zip([&l.start_pad,&l.end_pad])
                    .any(|(k,p)|!bound_pad(&s["route_constraints"][k],p,&l.net));
                (!matches!(s["status"].as_str(),Some("bound"|"pending"))||s["route_constraints"]["met"]!=true||insufficient)
                    .then(||json!({"index":s["index"],"status":s["status"],
                        "outline_state":s["route_constraints"]["outline"]["state"],
                        "outline_reason":s["route_constraints"]["outline"]["reason"],
                        "outline_detail":s["route_constraints"]["outline"]["detail"],"reason":s["reason"].as_str()
                        .or(if insufficient{Some("pad_source_unverified")}else{None})}))
            }).collect();
            lanes.push(json!({"index":i,"net":l.net,"state":r["state"],"all_steps_corroborated":clear,
                "steps":rows.len(),"bound_prefix":l.completed_ids.len(),"start_pad":l.start_pad,"end_pad":l.end_pad,
                "requested_path":{"start":l.start,"layer":l.layer,"line_width":l.line_width,"steps":l.steps},"issues":issues}));
        }
        let state = if !all_clear {
            "board_preflight_not_ready"
        } else if pair["met"] != true {
            "pair_limits_not_met"
        } else if next.is_none() {
            "complete"
        } else {
            "ready"
        };
        Ok(
            json!({"workflow":"route_pair","state":state,"editor":a["editor"],"pcb":a["pcb"],"revision":a["revision"],"tab":a["tab"],
            "units":"mil","lanes":lanes,"pair":pair,"template":self.template.as_ref().map(|t|&t.kind),
            "next":if state=="ready"{next}else{None},"drc_run":false,"applied":false,"saved":false,
            "electrical_verified":false,"impedance_verified":false,"via_barrel_length_included":false}),
        )
    }
}
impl Action for Inspect {
    async fn run(mut self) -> Outcome {
        self.prepare()?;
        let tuning = tuning::apply(&mut self)?;
        if self
            .lanes
            .iter()
            .any(|l| l.completed_ids.len() > l.steps.len())
        {
            return Err(invalid(
                "The completed IDs exceed the resulting route. Check the original tuning inputs and the observed primitive IDs.",
            ));
        }
        let pair = geometry::review(&self)?;
        let review = |args: Value| serde_json::from_value::<Route>(args).map_err(|_| INVALID_REPLY);
        let first = review(self.args(&self.lanes[0], self.window_id.as_deref()))?
            .run()
            .await?;
        let window = first["editor"]["window_id"].as_str().ok_or(INVALID_REPLY)?;
        let second = review(self.args(&self.lanes[1], Some(window)))?
            .run()
            .await?;
        let mut result = self.result([first, second], pair)?;
        if let Some(evidence) = tuning {
            if evidence["state"] == "unavailable" {
                result["state"] = json!("tuning_unavailable");
                result["next"] = Value::Null;
            }
            result["length_tuning"] = evidence;
        }
        Ok(result)
    }
}
