//! Ordered, same-layer bus fanout using bounded axial or 45-degree templates.
mod plan;
#[cfg(test)]
mod tests;

use super::{
    change::{PadRef, Point, copper},
    route_pair,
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

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Axis {
    X,
    Y,
}
#[derive(Clone, Copy, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Bend {
    Orthogonal,
    Diagonal45,
}
#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Station {
    Middle,
    FirstQuarter,
    LastQuarter,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Lane {
    /// Unique existing net. One exact component pad instance at either end.
    net: String,
    /// Track width in mil for this lane.
    line_width: f64,
    start_pad: PadRef,
    end_pad: PadRef,
    /// Absolute pad centers on the requested signal layer (mil).
    start: Point,
    end: Point,
    /// Ordered, previously checked native primitive IDs for this lane's prefix.
    #[serde(default)]
    #[schemars(length(max = 3))]
    completed_ids: Vec<String>,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    project: String,
    project_id: String,
    pcb_id: String,
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Single signal layer for all lanes. No layer changes or vias.
    layer: u32,
    /// Main routing axis; all lanes must advance in the same direction.
    axis: Axis,
    /// Orthogonal or 45-degree transverse fanout between axial leads.
    bend: Bend,
    /// Relative bend position along the direction of travel, within the common window after staggering. Omit to try all three.
    station_choice: Option<Station>,
    /// Required nominal inter-lane copper-edge gap in mil.
    min_lane_gap_mil: f64,
    /// Required clearance to existing foreign copper and to all other bundle lanes in mil.
    min_foreign_copper_gap_mil: f64,
    /// Required inside clearance to the supported board outline centerline in mil.
    min_outline_gap_mil: f64,
    /// Ordered pad pairs. Both banks must have the same strict transverse order.
    #[schemars(length(min = 3, max = 8))]
    lanes: Vec<Lane>,
}
fn text(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}
fn hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}
fn same_point(v: &Value, p: Point) -> bool {
    v["x"].as_f64() == Some(p.x) && v["y"].as_f64() == Some(p.y)
}
fn track_steps(points: &[Point]) -> Value {
    json!(
        points
            .iter()
            .skip(1)
            .map(|p| json!({"kind":"track","to":p}))
            .collect::<Vec<_>>()
    )
}
impl Inspect {
    fn validate(&self) -> Result<(), Problem> {
        let mut nets = BTreeSet::new();
        let mut pads = BTreeSet::new();
        let mut ids = BTreeSet::new();
        if ![&self.project, &self.project_id, &self.pcb_id]
            .into_iter()
            .all(|s| text(s))
            || self.window_id.as_deref().is_some_and(|s| !hash(s))
            || !(3..=8).contains(&self.lanes.len())
            || !copper(self.layer)
            || [
                self.min_lane_gap_mil,
                self.min_outline_gap_mil,
                self.min_foreign_copper_gap_mil,
            ]
            .into_iter()
            .any(|x| plan::measure(x).is_none())
            || self.lanes.iter().any(|l| {
                !text(&l.net)
                    || !nets.insert(l.net.to_lowercase())
                    || plan::measure(l.line_width).is_none_or(|w| w == 0)
                    || [&l.start_pad, &l.end_pad].into_iter().any(|p| {
                        !p.component_id.as_deref().is_some_and(text)
                            || !text(&p.pad_id)
                            || !pads.insert(&p.pad_id)
                    })
                    || l.completed_ids.len() > 3
                    || l.completed_ids
                        .iter()
                        .any(|id| !text(id) || !ids.insert(id))
            })
        {
            return Err(invalid(
                "Specify one exact board and signal layer, 3–8 independently named nets and distinct component pads, positive widths and nonnegative 0.001 mil grid clearances. Completed IDs must be distinct.",
            ));
        }
        Ok(())
    }
    fn route_args(&self, i: usize, points: &[Point], window: Option<&str>) -> Value {
        let l = &self.lanes[i];
        let mut r = json!({"project":self.project,"project_id":self.project_id,"pcb_id":self.pcb_id,
            "net":l.net,"layer":self.layer,"line_width":l.line_width,"start":l.start,"start_pad":l.start_pad,
            "end_pad":l.end_pad,"min_outline_gap_mil":self.min_outline_gap_mil,"min_foreign_copper_gap_mil":self.min_foreign_copper_gap_mil,
            "steps":track_steps(points)});
        if let Some(w) = window {
            r["window_id"] = json!(w);
        }
        if !l.completed_ids.is_empty() {
            r["completed_ids"] = json!(l.completed_ids);
        }
        r
    }
    fn lane_observation(
        &self,
        i: usize,
        points: &[Point],
        r: &Value,
    ) -> Result<(bool, Value), Problem> {
        let l = &self.lanes[i];
        let prefix = l.completed_ids.len();
        let steps = r["steps"]
            .as_array()
            .filter(|s| s.len() + 1 == points.len())
            .ok_or(INVALID_REPLY)?;
        if !matches!(
            r["state"].as_str(),
            Some("ready" | "complete" | "blocked" | "needs_binding")
        ) {
            return Err(INVALID_REPLY);
        }
        let mut issues = Vec::new();
        let mut edge = None::<f64>;
        let mut relations = 0u64;
        for (j, s) in steps.iter().enumerate() {
            if s["index"] != j
                || s["kind"] != "add_track"
                || s["net"] != l.net
                || s["from_layer"] != self.layer
                || s["to_layer"] != self.layer
                || !same_point(&s["geometry"]["start"], points[j])
                || !same_point(&s["geometry"]["end"], points[j + 1])
                || s["geometry"]["line_width"].as_f64() != Some(l.line_width)
            {
                return Err(INVALID_REPLY);
            }
            let c = &s["route_constraints"];
            let bound = |k: &str, p: &PadRef, at: Point| {
                let d = &c[k];
                route_pair::bound_pad(d, p, &l.net)
                    && same_point(&d["observed_at"], at)
                    && d["observed_layer"] == self.layer
                    && d["requested_layer"] == self.layer
                    && same_point(&d["requested_at"], at)
            };
            let meets = c["met"] == true
                && bound("start_pad", &l.start_pad, l.start)
                && bound("end_pad", &l.end_pad, l.end)
                && c["outline"]["state"] == "met"
                && c["foreign_copper"]["state"] == "met";
            let status = if let Some(id) = l.completed_ids.get(j) {
                s["status"] == "bound" && s["bound_id"] == *id
            } else {
                s["status"] == "pending" && s["bound_id"].is_null()
            };
            if !meets || !status {
                let copper = &c["foreign_copper"];
                let sample = |row: &Value, key: &str| {
                    json!({
                    "id":row["id"].as_str().filter(|id|text(id)),"layer":row["layer"].as_u64(),
                    "reason":row[key].as_str().filter(|s|text(s)),
                    "nominal_gap_mil":row["nominal_gap_mil"].as_f64()})
                };
                let contacts: Vec<_> = s["relations"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|r| r["blocks_preview"] == true)
                    .take(3)
                    .map(|r| sample(r, "relation"))
                    .collect();
                let foreign: Vec<_> = copper["examples"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(3)
                    .map(|r| sample(r, "reason"))
                    .collect();
                issues.push(json!({"step_index":j,"status":s["status"],
                "reason":s["reason"].as_str().unwrap_or("endpoint_or_clearance_unconfirmed"),
                "start_pad_confirmed":bound("start_pad",&l.start_pad,l.start),"end_pad_confirmed":bound("end_pad",&l.end_pad,l.end),
                "outline_state":c["outline"]["state"].as_str(),"outline_reason":c["outline"]["reason"].as_str(),
                "outline_detail":c["outline"]["detail"].as_str(),"foreign_copper_state":copper["state"].as_str(),
                "below_minimum":copper["below_minimum"].as_u64(),"unverified_candidates":copper["unverified_candidates"].as_u64(),
                "blocking_contact_examples":contacts,"foreign_copper_examples":foreign}));
            }
            if let Some(n) = c["outline"]["nominal_gap_mil"].as_f64() {
                edge = Some(edge.map_or(n, |x| x.min(n)));
            }
            relations = relations
                .checked_add(s["relation_count"].as_u64().ok_or(INVALID_REPLY)?)
                .ok_or(INVALID_REPLY)?;
        }
        let complete = prefix == steps.len();
        let clear = issues.is_empty()
            && if complete {
                r["state"] == "complete" && r["next"].is_null()
            } else {
                r["state"] == "ready"
                    && r["next"]["id"] == "pcb.preview"
                    && r["next"]["index"] == prefix
                    && r["next"]["args"]["expected_revision"] == r["revision"]
            };
        let length: f64 = points
            .windows(2)
            .map(|p| (p[1].x - p[0].x).hypot(p[1].y - p[0].y))
            .sum();
        Ok((
            clear,
            json!({"index":i,"net":l.net,"line_width":l.line_width,"start_pad":l.start_pad,"end_pad":l.end_pad,
            "points":points,"planar_length_mil":length,"completed_ids":l.completed_ids,"board_state":r["state"],
            "corroborated":clear,"reported_board_relations":relations,"minimum_reported_outline_gap_mil":edge,"issues":issues}),
        ))
    }
}
impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.validate()?;
        let draft = plan::choose(&self)?;
        let mut rows = Vec::new();
        let mut board_clear = true;
        let mut first_pending = None;
        let mut window = self.window_id.clone();
        let mut identity = None;
        for (i, points) in draft.points.iter().enumerate() {
            let l = &self.lanes[i];
            if l.completed_ids.len() >= points.len() {
                return Err(invalid(
                    "Too many completed IDs for the selected deterministic bundle lane. Recheck the original inputs.",
                ));
            }
            let args = self.route_args(i, points, window.as_deref());
            let r = serde_json::from_value::<Route>(args)
                .map_err(|_| INVALID_REPLY)?
                .run()
                .await?;
            let w = r["editor"]["window_id"]
                .as_str()
                .filter(|s| hash(s))
                .ok_or(INVALID_REPLY)?;
            if r["workflow"] != "route"
                || r["editor"]["project"] != self.project
                || r["editor"]["project_id"] != self.project_id
                || r["pcb"]["id"] != self.pcb_id
                || r["tab"].as_str().is_none_or(|s| !text(s))
                || r["revision"].as_str().is_none_or(|s| !hash(s))
                || r["saved"] != false
                || r["applied"] != false
                || r["electrical_verified"] != false
                || window.as_deref().is_some_and(|id| id != w)
            {
                return Err(CHANGED);
            }
            window = Some(w.to_owned());
            let key = (&r["editor"], &r["pcb"], &r["tab"], &r["revision"]);
            let expected = identity.get_or_insert_with(|| {
                (key.0.clone(), key.1.clone(), key.2.clone(), key.3.clone())
            });
            if key != (&expected.0, &expected.1, &expected.2, &expected.3) {
                return Err(CHANGED);
            }
            let (clear, row) = self.lane_observation(i, points, &r)?;
            board_clear &= clear;
            if first_pending.is_none() && l.completed_ids.len() + 1 < points.len() {
                first_pending = Some(i);
            }
            rows.push(row);
        }
        let (editor, pcb, tab, revision) = identity.ok_or(INVALID_REPLY)?;
        let state = if !draft.met {
            "bundle_spacing_not_met"
        } else if !board_clear {
            "board_preflight_not_ready"
        } else if first_pending.is_none() {
            "complete"
        } else {
            "ready"
        };
        let next = first_pending.filter(|_| state == "ready").map(|i| {
            let mut args = self.route_args(i, &draft.points[i], window.as_deref());
            args["expected_revision"] = revision.clone();
            json!({"id":"pcb.route","lane_index":i,"expected_revision":revision,
            "args":args})
        });
        Ok(
            json!({"workflow":"route_bundle","state":state,"editor":editor,"pcb":pcb,"tab":tab,"revision":revision,
            "axis":self.axis,"bend":self.bend,"layer":self.layer,"units":"mil","lanes":rows,"planning":draft.planning,
            "spacing":{"required_mil":self.min_lane_gap_mil.max(self.min_foreign_copper_gap_mil),"met":draft.met,"pairs":draft.pairs},
            "min_lane_gap_mil":self.min_lane_gap_mil,"min_foreign_copper_gap_mil":self.min_foreign_copper_gap_mil,"min_outline_gap_mil":self.min_outline_gap_mil,
            "next":next,"drc_run":false,"applied":false,"saved":false,"electrical_verified":false}),
        )
    }
}
