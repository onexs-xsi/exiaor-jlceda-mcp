//! Review translations of explicitly selected placed components, in caller order.
use super::{
    change::{Point, Rect},
    workflow::Placement,
};
use crate::{
    catalog::{Action, Outcome, Problem},
    edit::document_revision,
    editor::{self, INVALID_REPLY, Target},
    schematic::invalid,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const SCRIPT: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/pcb_source.js"),
    "\n",
    include_str!("../editor/pcb_change.js"),
    "\n",
    include_str!("../editor/pcb_route_guard.js"),
    "\n",
    include_str!("../editor/pcb_placement.js"),
    "\n",
    include_str!("../editor/pcb_arrange_layout.js"),
    "\n",
    include_str!("../editor/pcb_arrange.js")
);
#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Axis {
    X,
    Y,
}
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Layout {
    /// Set the exact X or Y component reference coordinate, preserving its other coordinate.
    Align { axis: Axis, coordinate_mil: f64 },
    /// Equally space reference points on the selected axis, in the given component order.
    Distribute {
        axis: Axis,
        start_mil: f64,
        end_mil: f64,
    },
    /// First eligible slots from origin; columns advance in +X, rows in +Y.
    Grid {
        origin: Point,
        columns: u32,
        rows: u32,
        pitch_x_mil: f64,
        pitch_y_mil: f64,
    },
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    /// Exact visible project name.
    project: String,
    project_id: String,
    /// Exact active PCB.
    pcb_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Distinct component primitive IDs in the order in which moves may be proposed.
    #[schemars(length(min = 1, max = 64))]
    component_ids: Vec<String>,
    /// Existing protected components. Their current poses are bound into each placement preview.
    #[serde(default)]
    #[schemars(length(max = 32))]
    fixed_ids: Vec<String>,
    /// Closed rectangles in absolute board mil. A moved component envelope may not touch their edges.
    #[serde(default)]
    #[schemars(length(max = 32))]
    forbidden_rects: Vec<Rect>,
    layout: Layout,
    /// Minimum planar component bounding-box separation in mil, including opposite sides. Default zero permits touching but no overlap.
    #[serde(default)]
    min_component_gap_mil: f64,
    /// Minimum inward gap from the target envelope to the centerline of one verified rectangular outline, in mil.
    #[serde(default)]
    min_outline_gap_mil: f64,
}
fn key(v: &str) -> bool {
    !v.trim().is_empty() && v.len() <= 512 && !v.chars().any(char::is_control)
}
impl Draft {
    fn check(&self) -> Result<(), Problem> {
        let mut ids = HashSet::new();
        let ok = match &self.layout {
            Layout::Align { coordinate_mil, .. } => coordinate_mil.is_finite(),
            Layout::Distribute {
                start_mil, end_mil, ..
            } => {
                self.component_ids.len() >= 2
                    && start_mil.is_finite()
                    && end_mil.is_finite()
                    && start_mil != end_mil
                    && (end_mil - start_mil).is_finite()
            }
            Layout::Grid {
                origin,
                columns,
                rows,
                pitch_x_mil,
                pitch_y_mil,
            } => {
                origin.finite()
                    && *rows > 0
                    && *columns > 0
                    && u64::from(*rows) * u64::from(*columns) <= 4096
                    && [*pitch_x_mil, *pitch_y_mil]
                        .iter()
                        .all(|p| p.is_finite() && *p > 0.)
                    && (origin.x + f64::from(*columns - 1) * pitch_x_mil).is_finite()
                    && (origin.y + f64::from(*rows - 1) * pitch_y_mil).is_finite()
            }
        };
        if !ok
            || ![&self.project, &self.project_id, &self.pcb_id]
                .iter()
                .all(|v| key(v))
            || !(1..=64).contains(&self.component_ids.len())
            || self.fixed_ids.len() > 32
            || self
                .component_ids
                .iter()
                .chain(&self.fixed_ids)
                .any(|id| !key(id) || !ids.insert(id))
            || self.forbidden_rects.len() > 32
            || !self.forbidden_rects.iter().all(Rect::valid)
            || ![self.min_component_gap_mil, self.min_outline_gap_mil]
                .iter()
                .all(|v| v.is_finite() && *v >= 0.)
        {
            return Err(invalid(
                "Provide distinct moving and fixed instance IDs, bounded valid rectangles and layout coordinates. A grid is limited to 4096 cells; distribution needs two distinct end coordinates and at least two devices.",
            ));
        }
        Ok(())
    }
    fn match_targets(&self, moves: &[Value]) -> bool {
        if moves.len() != self.component_ids.len() {
            return false;
        }
        let mut next_slot = 0;
        for (i, (id, m)) in self.component_ids.iter().zip(moves).enumerate() {
            let read = |k: &str| {
                serde_json::from_value::<Point>(m[k]["at"].clone())
                    .ok()
                    .filter(|p| p.finite())
            };
            let (Some(at), Some(to)) = (read("from"), read("to")) else {
                return false;
            };
            if m["id"] != id.as_str()
                || !m["designator"].as_str().is_some_and(key)
                || !matches!(m["from"]["layer"].as_u64(), Some(1 | 2))
                || m["from"]["rotation"].as_f64().is_none()
                || m["from"]["rotation"] != m["to"]["rotation"]
            {
                return false;
            }
            let axis_target = |axis: Axis, n| match axis {
                Axis::X => Point { x: n, y: at.y },
                Axis::Y => Point { x: at.x, y: n },
            };
            let ok = match self.layout {
                Layout::Align {
                    axis,
                    coordinate_mil,
                } => to == axis_target(axis, coordinate_mil),
                Layout::Distribute {
                    axis,
                    start_mil,
                    end_mil,
                } => {
                    let n = if i + 1 == moves.len() {
                        end_mil
                    } else {
                        start_mil + (end_mil - start_mil) * (i as f64 / (moves.len() - 1) as f64)
                    };
                    to == axis_target(axis, n)
                }
                Layout::Grid {
                    origin,
                    columns,
                    rows,
                    pitch_x_mil,
                    pitch_y_mil,
                } => (next_slot..rows * columns)
                    .find(|k| {
                        to == Point {
                            x: origin.x + f64::from(k % columns) * pitch_x_mil,
                            y: origin.y + f64::from(k / columns) * pitch_y_mil,
                        }
                    })
                    .is_some_and(|k| {
                        next_slot = k + 1;
                        true
                    }),
            };
            if !ok {
                return false;
            }
        }
        true
    }
}
impl Action for Draft {
    async fn run(self) -> Outcome {
        self.check()?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let input = json!({"pcb_id":self.pcb_id,"component_ids":self.component_ids,"fixed_ids":self.fixed_ids,
            "forbidden_rects":self.forbidden_rects,"layout":self.layout,
            "min_component_gap_mil":self.min_component_gap_mil,"min_outline_gap_mil":self.min_outline_gap_mil});
        let (info, raw) = editor::query(&target, SCRIPT, input).await?;
        if let Some(issue) = raw.get("issue") {
            return Err(match issue.as_str() {
                Some("no_active_pcb" | "pcb_changed") => editor::CHANGED,
                Some("arrange_instance") => Problem {
                    code: "arrange_instance",
                    message: "A selected component could not be corroborated as a named, unlocked instance on its observed board side.",
                },
                Some("arrange_inventory") => Problem {
                    code: "arrange_inventory",
                    message: "The active board could not supply a stable, bounded placement observation.",
                },
                _ => INVALID_REPLY,
            });
        }
        if raw["pcb"]["id"] != self.pcb_id || !raw["tab"].as_str().is_some_and(key) {
            return Err(editor::CHANGED);
        }
        let rev = document_revision(
            raw["source"].as_str().ok_or(INVALID_REPLY)?,
            &self.pcb_id,
            "PCB",
        )?;
        let stats = &raw["stats"];
        if stats["selected_instances"].as_u64() != Some(self.component_ids.len() as u64)
            || stats["inventory_components"]
                .as_u64()
                .is_none_or(|n| n > 4064)
            || stats["slots_examined"].as_u64().is_none_or(|n| n > 4096)
            || stats["comparison_limit"] != 500000
            || stats["box_comparisons"].as_u64().is_none_or(|n| n > 500000)
        {
            return Err(INVALID_REPLY);
        }
        let mut result = json!({"workflow":"arrange","editor":info,"pcb":raw["pcb"],"tab":raw["tab"],"revision":rev,
            "state":raw["state"],"reason":raw["reason"],"at_index":raw["at_index"],"layout":self.layout,
            "stats":stats,"component_ids":self.component_ids,"fixed_ids":self.fixed_ids,"forbidden_rects":self.forbidden_rects,
            "min_component_gap_mil":self.min_component_gap_mil,"min_outline_gap_mil":self.min_outline_gap_mil,
            "units":{"position":"mil","rotation":"degree"},"moves":null,"placement":null,"next":null,
            "applied":false,"saved":false,"electrical_verified":false,"three_dimensional_clearance_verified":false});
        if raw["state"] != "candidate" {
            let ok = match raw["state"].as_str() {
                Some("unverified") => matches!(
                    raw["reason"].as_str(),
                    Some(
                        "component_inventory_incomplete"
                            | "rectangular_outline_unverified"
                            | "component_envelope_unverified"
                            | "fixed_instance_unverified"
                            | "coordinate_unrepresentable"
                            | "translation_unverified"
                    )
                ),
                Some("no_candidate") => matches!(
                    raw["reason"].as_str(),
                    Some(
                        "no_grid_slot" | "outline_margin" | "forbidden_rectangle" | "component_gap"
                    )
                ),
                Some("search_limit") => raw["reason"] == "comparison_budget",
                _ => false,
            };
            if !ok
                || raw.get("moves") != Some(&Value::Null)
                || raw.get("fixed") != Some(&Value::Null)
                || !raw.get("at_index").is_some_and(|v| {
                    v.is_null()
                        || v.as_u64()
                            .is_some_and(|i| i < self.component_ids.len() as u64)
                })
            {
                return Err(INVALID_REPLY);
            }
            return Ok(result);
        }
        let moves = raw["moves"]
            .as_array()
            .filter(|ms| self.match_targets(ms))
            .ok_or(INVALID_REPLY)?;
        let fixed = raw["fixed"].as_array().ok_or(INVALID_REPLY)?;
        if !raw["reason"].is_null()
            || !raw["at_index"].is_null()
            || fixed.len() != self.fixed_ids.len()
            || fixed
                .iter()
                .zip(&self.fixed_ids)
                .any(|(f, id)| f["id"] != id.as_str())
        {
            return Err(INVALID_REPLY);
        }
        let mut args = json!({"project":self.project,"project_id":self.project_id,"pcb_id":self.pcb_id,"window_id":info.window_id(),
            "moves":moves,"min_component_gap_mil":self.min_component_gap_mil,"min_outline_gap_mil":self.min_outline_gap_mil});
        if !self.forbidden_rects.is_empty() {
            args["forbidden_rects"] = json!(self.forbidden_rects);
        }
        if !fixed.is_empty() {
            args["fixed_components"] = json!(fixed);
        }
        let review = serde_json::from_value::<Placement>(args.clone())
            .map_err(|_| INVALID_REPLY)?
            .run()
            .await?;
        if review["pcb"]["id"] != self.pcb_id
            || review["editor"]["window_id"] != info.window_id()
            || review["tab"] != raw["tab"]
            || review["revision"] != rev
        {
            return Err(editor::CHANGED);
        }
        let rows = review["steps"]
            .as_array()
            .filter(|r| r.len() == moves.len())
            .ok_or(INVALID_REPLY)?;
        if review["state"] == "complete" && rows.iter().all(|r| r["status"] == "at_target") {
            result["state"] = json!("already_at_targets");
            result["moves"] = json!(moves);
        } else if review["state"] == "ready"
            && rows
                .iter()
                .all(|r| matches!(r["status"].as_str(), Some("pending" | "at_target")))
            && review["next"]["id"] == "pcb.preview"
            && review["next"]["args"]["expected_revision"] == rev
        {
            result["state"] = json!("ready");
            result["moves"] = json!(moves);
            result["placement"] = json!({"id":"pcb.placement","args":args});
            result["next"] = review["next"].clone();
        } else {
            result["state"] = json!("unverified");
            result["reason"] = json!("final_placement_preflight_not_ready");
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
