//! Read a user-specified route or group of placements. Return at most one
//! single-object preview request bound to the observed native board revision.
use super::change::{
    Change, FixedInstance, PadRef, PlacementLimits, Point, Rect, RouteAnchor, RouteConstraints,
    copper,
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

const OBSERVE: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/pcb_source.js"),
    "\n",
    include_str!("../editor/pcb_change.js"),
    "\n",
    include_str!("../editor/pcb_rebuild.js"),
    "\n",
    include_str!("../editor/pcb_route_guard.js"),
    "\n",
    include_str!("../editor/pcb_placement.js"),
    "\n",
    include_str!("../editor/pcb_route_constraints.js"),
    "\n",
    include_str!("../editor/pcb_workflow.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
struct Board {
    /// Exact visible project name.
    project: String,
    /// Exact project UUID.
    project_id: String,
    /// Exact active PCB UUID.
    pcb_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Step {
    /// Straight segment to this absolute point in mil on the current path layer.
    Track { to: Point },
    /// Regular through via at the current point; continue on a different explicit copper layer.
    Via {
        to_layer: u32,
        hole_diameter: f64,
        diameter: f64,
    },
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Route {
    #[serde(flatten)]
    board: Board,
    /// PCB source revision from a route handoff. Re-read the original group if the board has changed.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_revision: Option<String>,
    /// Exact, existing named net on the selected board.
    net: String,
    /// Absolute starting coordinates in mil.
    start: Point,
    /// Initial copper layer.
    layer: u32,
    /// Width in mil for the straight segments.
    line_width: f64,
    /// Enforce the distance in mil from each track/via copper edge to the centerline of one verified straight closed board outline.
    min_outline_gap_mil: Option<f64>,
    /// Optional minimum edge gap in mil to observed foreign copper on applicable layers. Unknown nearby geometry blocks the workflow.
    min_foreign_copper_gap_mil: Option<f64>,
    /// Bind the starting point and initial signal layer to this exact, same-net solid pad center.
    start_pad: Option<PadRef>,
    /// Bind the final point and final signal layer to this exact, same-net solid pad center.
    end_pad: Option<PadRef>,
    #[schemars(length(min = 1, max = 32))]
    steps: Vec<Step>,
    /// Ordered prefix of real primitive IDs already checked on the current PCB. Never inferred from coincident geometry.
    #[serde(default)]
    #[schemars(length(max = 32))]
    completed_ids: Vec<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Pose {
    at: Point,
    rotation: f64,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct From {
    at: Point,
    rotation: f64,
    layer: u32,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Move {
    id: String,
    designator: String,
    from: From,
    to: Pose,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Placement {
    #[serde(flatten)]
    board: Board,
    /// Enforce this nonnegative planar bounding-box gap in mil throughout the given order. Omit for advisory observations.
    min_component_gap_mil: Option<f64>,
    /// Enforce this nonnegative inward gap in mil to a single verified rectangular board-outline centerline.
    min_outline_gap_mil: Option<f64>,
    /// Target instance envelopes must stay outside these closed rectangles in board coordinates (mil).
    #[serde(default)]
    #[schemars(length(max = 32))]
    forbidden_rects: Vec<Rect>,
    /// Exact protected instances and observed poses. Their IDs cannot be moved by this plan.
    #[serde(default)]
    #[schemars(length(max = 32))]
    fixed_components: Vec<FixedInstance>,
    /// Absolute start/end placements in mil and degrees. Keep each instance on its explicitly selected side.
    #[schemars(length(min = 1, max = 64))]
    moves: Vec<Move>,
}

fn exact(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}
// JSON.stringify on the desktop emits 10 for a Rust f64 serialized as 10.0.
// Compare the exact integral value across representations. IDs and object
// members remain strict; large distinct integer IDs cannot collapse via f64.
fn same_host_value(a: &Value, b: &Value) -> bool {
    if a == b {
        return true;
    }
    match (a, b) {
        (Value::Number(x), Value::Number(y)) if x.is_f64() != y.is_f64() => {
            let (float, int) = if x.is_f64() { (x, y) } else { (y, x) };
            let Some(f) = float.as_f64().filter(|v| v.fract() == 0.) else {
                return false;
            };
            if let Some(u) = int.as_u64() {
                f >= 0. && f < 2f64.powi(64) && f as u64 == u
            } else {
                int.as_i64()
                    .is_some_and(|i| f >= i64::MIN as f64 && f < 0. && f as i64 == i)
            }
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).is_some_and(|o| same_host_value(v, o)))
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(l, r)| same_host_value(l, r))
        }
        _ => false,
    }
}
fn foreign_gap_evidence(r: &Value, minimum: &Value) -> Option<bool> {
    let n = |k: &str| r[k].as_u64().filter(|&n| n <= 30_001);
    let below = n("below_minimum")?;
    let unknown = n("unverified_candidates")?;
    let examples = r["examples"].as_array()?;
    let expected = if below > 0 {
        ("blocked", Some("foreign_copper_below_minimum"))
    } else if unknown > 0 {
        ("unverified", Some("foreign_copper_gap_unverified"))
    } else {
        ("met", None)
    };
    if !same_host_value(&r["requested_gap_mil"], minimum)
        || r["basis"] != "current_copper_outer_envelopes"
        || r["state"] != expected.0
        || r.get("reason") != Some(&json!(expected.1))
        || n("modeled_pairs")? < below
        || n("envelope_exclusions").is_none()
        || below + unknown > 30_001
        || examples.len() as u64 != (below + unknown).min(8)
        || n("examples_omitted")? != below + unknown - examples.len() as u64
    {
        return None;
    }
    let mut shown_below = 0;
    for item in examples {
        if !["type", "id", "net"]
            .iter()
            .all(|key| item.get(*key).is_some_and(|v| v.is_null() || v.is_string()))
            || !item
                .get("layer")
                .is_some_and(|v| v.is_null() || v.is_i64() || v.is_u64())
        {
            return None;
        }
        match item["reason"].as_str()? {
            "foreign_copper_below_minimum" => {
                if !item["nominal_gap_mil"]
                    .as_f64()
                    .is_some_and(|v| v.is_finite() && v >= 0.)
                {
                    return None;
                }
                shown_below += 1;
            }
            "unverified_net_or_source"
            | "unsupported_geometry_or_grid"
            | "possible_copper_in_envelope"
            | "layer_span_unverified"
                if item.get("nominal_gap_mil") == Some(&Value::Null) => {}
            _ => return None,
        }
    }
    (shown_below <= below && examples.len() as u64 - shown_below <= unknown)
        .then_some(expected.0 == "met")
}
pub(super) fn known_outline_detail(row: &Value) -> bool {
    matches!(
        row["detail"].as_str(),
        Some(
            "outline_missing"
                | "outline_unsupported"
                | "outline_structure_unverified"
                | "outline_source_mismatch"
                | "outline_read_failed"
        )
    )
}
pub(super) fn constraints_match(row: &Value, c: &Value, net: &Value) -> bool {
    if !same_host_value(&row["requested"], c) {
        return false;
    }
    let mut met = true;
    for key in ["start_pad", "end_pad"] {
        let Some(a) = c.get(key) else {
            if row.get(key).is_some() {
                return false;
            }
            continue;
        };
        let r = &row[key];
        if r["pad_id"] != a["pad_id"]
            || r["component_id"] != a["component_id"]
            || r["requested_layer"] != a["layer"]
            || r["requested_net"] != *net
            || !same_host_value(&r["requested_at"], &a["at"])
        {
            return false;
        }
        match r["state"].as_str() {
            Some("met")
                if r["candidate_count"] == 1
                    && r["observed_layer"] == a["layer"]
                    && r["observed_net"] == *net
                    && same_host_value(&r["observed_at"], &a["at"])
                    && r["reason"].is_null() => {}
            Some("blocked" | "unverified") if r["reason"].as_str().is_some_and(exact) => {
                met = false
            }
            _ => return false,
        }
    }
    if let Some(minimum) = c.get("min_outline_gap_mil") {
        let r = &row["outline"];
        let diagnostic_ok = if r["reason"] == "single_outline_unverified" {
            r["state"] == "unverified"
                && known_outline_detail(r)
                && r.get("outline_id") == Some(&Value::Null)
                && r["vertex_count"] == 0
                && r.get("nominal_gap_mil") == Some(&Value::Null)
        } else {
            r.get("detail").is_none()
        };
        if !same_host_value(&r["requested_gap_mil"], minimum)
            || r["basis"] != "copper_outer_edge_to_single_outline_centerline"
            || !diagnostic_ok
        {
            return false;
        }
        match r["state"].as_str() {
            Some("met")
                if r["outline_id"].as_str().is_some_and(exact)
                    && r["vertex_count"]
                        .as_u64()
                        .is_some_and(|n| (3..=128).contains(&n))
                    && r["nominal_gap_mil"]
                        .as_f64()
                        .zip(minimum.as_f64())
                        .is_some_and(|(gap, wanted)| {
                            // The host compares squared integer-grid distances. Its
                            // displayed clearance can differ by a few float ULPs.
                            gap.is_finite()
                                && gap + 128. * f64::EPSILON * gap.abs().max(wanted.abs()).max(1.)
                                    >= wanted
                        })
                    && r["reason"].is_null() => {}
            Some("blocked" | "unverified") if r["reason"].as_str().is_some_and(exact) => {
                met = false
            }
            _ => return false,
        }
    } else if row.get("outline").is_some() {
        return false;
    }
    if let Some(minimum) = c.get("min_foreign_copper_gap_mil") {
        let Some(gap_met) = foreign_gap_evidence(&row["foreign_copper"], minimum) else {
            return false;
        };
        met &= gap_met;
    } else if row.get("foreign_copper").is_some() {
        return false;
    }
    row["met"].as_bool() == Some(met)
}
// Bind both intermediate and final planar checks to the requested limits.
// A status alone is insufficient to hand off a move or declare it complete.
fn placement_evidence(row: &Value, change: &Value) -> bool {
    let limits = &change["placement_limits"];
    if limits.is_null() || row["status"] == "blocked" {
        return true;
    }
    let check = &row["clearance"];
    if check["blocks_preview"] != false || row["pose_status"] != row["status"] {
        return false;
    }
    if let Some(zones) = limits["forbidden_rects"].as_array() {
        let found = &check["forbidden_rects"];
        if found["result"] != "outside_all"
            || found["count"].as_u64() != Some(zones.len() as u64)
            || found["intersections"] != 0
            || !found["minimum_gap_mil"].as_f64().is_some_and(|g| g > 0.)
        {
            return false;
        }
    }
    if let Some(fixed) = limits["fixed_components"].as_array() {
        let found = &check["fixed_components"];
        if found["result"] != "fixed_poses_agree"
            || found["count"].as_u64() != Some(fixed.len() as u64)
            || found["matched"] != found["count"]
            || check["inventory_complete"] != true
        {
            return false;
        }
    }
    if let Some(min) = limits["min_component_gap_mil"].as_f64() {
        let Some([step, last]) = check["phases"].as_array().map(Vec::as_slice) else {
            return false;
        };
        if check["inventory_complete"] != true
            || step["phase"] != "at_requested_step"
            || last["phase"] != "final"
            || ![step, last].iter().all(|p| {
                p["result"] == "within_requested_box_limit"
                    && p["strict_limit_mil"].as_f64() == Some(min)
                    && p["overlaps"] == 0
                    && p["unverified"] == 0
                    && match p["compared"].as_u64() {
                        Some(0) => p.get("minimum_known_gap_mil") == Some(&Value::Null),
                        Some(_) => p["minimum_known_gap_mil"]
                            .as_f64()
                            .is_some_and(|g| g >= min),
                        None => false,
                    }
            })
        {
            return false;
        }
    }
    if let Some(min) = limits["min_outline_gap_mil"].as_f64() {
        let edge = &check["outline"];
        let margin = edge["signed_margin_mil"].as_f64();
        let sides = &edge["sides_mil"];
        if edge["basis"] != "single_rectangle_centerline"
            || !edge["id"].as_str().is_some_and(exact)
            || edge["result"] != "within_requested_box_limit"
            || edge["strict_limit_mil"].as_f64() != Some(min)
            || !margin.is_some_and(|m| m >= min)
            || !["left", "right", "bottom", "top"]
                .iter()
                .all(|k| sides[*k].as_f64().is_some_and(|g| Some(g) >= margin))
            || !["left", "right", "bottom", "top"]
                .iter()
                .any(|k| sides[*k].as_f64() == margin)
        {
            return false;
        }
    }
    true
}

fn checked(change: Value) -> Result<Value, Problem> {
    serde_json::from_value::<Change>(change.clone())
        .map_err(|_| invalid("Invalid PCB workflow step."))?
        .validate()?;
    Ok(change)
}
impl Route {
    fn changes(&self) -> Result<Vec<Value>, Problem> {
        if self
            .expected_revision
            .as_deref()
            .is_some_and(|r| !super::pcb_digest(r))
        {
            return Err(invalid(
                "expected_revision must be a 64-character lowercase hexadecimal PCB source digest.",
            ));
        }
        let n = self.steps.len();
        if !(1..=32).contains(&n)
            || self.completed_ids.len() > n
            || !self.start.finite()
            || !self.line_width.is_finite()
            || self.line_width <= 0.
            || !copper(self.layer)
            || !exact(&self.net)
            || self.completed_ids.iter().any(|s| !exact(s))
            || self.completed_ids.iter().collect::<HashSet<_>>().len() != self.completed_ids.len()
        {
            return Err(invalid(
                "Provide 1–32 explicit route steps, a named net, finite start and positive width. Bound IDs must form a unique prefix.",
            ));
        }
        let (mut at, mut layer) = (self.start, self.layer);
        let mut changes = Vec::with_capacity(n);
        for step in &self.steps {
            let change = match step {
                Step::Track { to } => {
                    let c = json!({"kind":"add_track","start":at,"end":to,"layer":layer,"net":self.net,"line_width":self.line_width,"route_guard":true});
                    at = *to;
                    c
                }
                Step::Via {
                    to_layer,
                    hole_diameter,
                    diameter,
                } => {
                    if !copper(*to_layer) || *to_layer == layer {
                        return Err(invalid(
                            "A via must continue on a different, explicitly specified copper layer.",
                        ));
                    }
                    let from_layer = layer;
                    layer = *to_layer;
                    json!({"kind":"add_via","net":self.net,"at":at,"hole_diameter":hole_diameter,"diameter":diameter,"route_guard":true,
                        "route_transition":{"from_layer":from_layer,"to_layer":layer}})
                }
            };
            changes.push(change);
        }
        if self.start_pad.is_some()
            || self.end_pad.is_some()
            || self.min_outline_gap_mil.is_some()
            || self.min_foreign_copper_gap_mil.is_some()
        {
            let anchor = |target: PadRef, at, layer| RouteAnchor {
                pad_id: target.pad_id,
                component_id: target.component_id,
                at,
                layer,
            };
            let constraints = json!(RouteConstraints {
                min_outline_gap_mil: self.min_outline_gap_mil,
                min_foreign_copper_gap_mil: self.min_foreign_copper_gap_mil,
                start_pad: self
                    .start_pad
                    .clone()
                    .map(|r| anchor(r, self.start, self.layer)),
                end_pad: self.end_pad.clone().map(|r| anchor(r, at, layer)),
            });
            for c in &mut changes {
                c["route_constraints"] = constraints.clone();
            }
        }
        changes.into_iter().map(checked).collect()
    }
}
impl Placement {
    fn changes(&self) -> Result<Vec<Value>, Problem> {
        let mut ids = HashSet::new();
        if !(1..=64).contains(&self.moves.len())
            || self
                .moves
                .iter()
                .any(|m| !exact(&m.id) || !exact(&m.designator) || !ids.insert(&m.id))
        {
            return Err(invalid(
                "Provide 1–64 distinct instance IDs with their exact designators and explicit starting placements.",
            ));
        }
        let limits = PlacementLimits {
            min_component_gap_mil: self.min_component_gap_mil,
            min_outline_gap_mil: self.min_outline_gap_mil,
            forbidden_rects: self.forbidden_rects.clone(),
            fixed_components: self.fixed_components.clone(),
        };
        if limits.fixed_components.iter().any(|f| ids.contains(&f.id)) {
            return Err(invalid(
                "A fixed component cannot be one of the selected moves.",
            ));
        }
        self.moves.iter().map(|m|{
            let mut value=json!({"kind":"move_component","id":m.id,"at":m.to.at,"rotation":m.to.rotation,
                "expected_pose":{"at":m.from.at,"rotation":m.from.rotation,"layer":m.from.layer,"designator":m.designator}});
            if self.min_component_gap_mil.is_some() || self.min_outline_gap_mil.is_some() || !self.forbidden_rects.is_empty() || !self.fixed_components.is_empty() {value["placement_limits"]=json!(limits);}
            checked(value)
        }).collect()
    }
}
impl Board {
    async fn observe(
        &self,
        mode: &str,
        changes: Vec<Value>,
        bound: &[String],
        route_layers: Vec<Value>,
        expected_revision: Option<&str>,
    ) -> Outcome {
        if !exact(&self.project) || !exact(&self.project_id) || !exact(&self.pcb_id) {
            return Err(invalid(
                "Specify the exact visible project, project UUID and active PCB UUID.",
            ));
        }
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, raw) = editor::query(
            &target,
            OBSERVE,
            json!({"pcb_id":self.pcb_id,"mode":mode,"changes":changes,
            "completed_ids":bound,"route_layers":route_layers}),
        )
        .await?;
        if let Some(issue) = raw["issue"].as_str() {
            return Err(match issue {
                "no_active_pcb" | "pcb_changed" => editor::CHANGED,
                "workflow_size" => invalid(
                    "This workflow exceeds the bounded native inventory, pair-comparison or source capacity.",
                ),
                "workflow_unavailable" => Problem {
                    code: "pcb_workflow_unavailable",
                    message: match raw["stage"].as_str() {
                        Some("native_inventory") => {
                            "The named net or bounded board line, via, pad and component inventories could not be confirmed."
                        }
                        Some("layers") => {
                            "Copper layer identity or active layer type could not be confirmed."
                        }
                        Some("spatial_summary") => {
                            "The native primitive envelope query did not return a complete, consistent bounded page sequence."
                        }
                        Some("component_pads") => {
                            "Placed component pad ownership or enumeration could not be confirmed."
                        }
                        Some("source_records") => {
                            "The active serialized PCB records or component pad assignments could not be read consistently."
                        }
                        Some("geometry") => {
                            "The board exceeded the supported inventory or native geometry could not be corroborated."
                        }
                        _ => {
                            "The native board did not provide a complete, bound observation for this workflow."
                        }
                    },
                },
                _ => INVALID_REPLY,
            });
        }
        if raw["pcb"]["id"] != self.pcb_id || raw["tab"].as_str().is_none_or(str::is_empty) {
            return Err(editor::CHANGED);
        }
        let revision = document_revision(
            raw["source"].as_str().ok_or(INVALID_REPLY)?,
            &self.pcb_id,
            "PCB",
        )?;
        match_route_revision(expected_revision, &revision)?;
        let next = self.next(
            mode,
            &changes,
            bound,
            &route_layers,
            &raw,
            (&revision, &info.window_id()),
        )?;
        Ok(
            json!({"editor":info,"pcb":raw["pcb"],"tab":raw["tab"],"revision":revision,"workflow":mode,"state":raw["state"],
            "steps":raw["steps"],"coverage":raw["coverage"],"next":next,
            "units":{"position":"mil","rotation":"degree"},"applied":false,"saved":false,"electrical_verified":false,
            "scope":"Current board observations only. Provenance, persistence, clearance rules and routing completeness are unevaluated. Each proposed single-primitive preview and apply is explicit."}),
        )
    }

    fn next(
        &self,
        mode: &str,
        changes: &[Value],
        bound: &[String],
        route_layers: &[Value],
        raw: &Value,
        binding: (&str, &str),
    ) -> Result<Value, Problem> {
        let rows = raw["steps"].as_array().ok_or(INVALID_REPLY)?;
        if rows.len() != changes.len()
            || rows
                .iter()
                .enumerate()
                .any(|(i, r)| r["index"].as_u64() != Some(i as u64))
        {
            return Err(INVALID_REPLY);
        }
        for (i, (r, c)) in rows.iter().zip(changes).enumerate() {
            let status = r["status"].as_str().ok_or(INVALID_REPLY)?;
            if mode == "route" {
                if !matches!(status, "bound" | "pending" | "blocked" | "needs_binding")
                    || r["bound_id"] != json!(bound.get(i))
                    || (status == "bound" && i >= bound.len())
                    || (i < bound.len() && !matches!(status, "bound" | "blocked"))
                    || r["kind"] != c["kind"]
                    || r["net"] != c["net"]
                    || r["from_layer"] != route_layers.get(i).ok_or(INVALID_REPLY)?["from"]
                    || r["to_layer"] != route_layers[i]["to"]
                {
                    return Err(INVALID_REPLY);
                }
                let keys: &[&str] = if c["kind"] == "add_via" {
                    &["at", "diameter", "hole_diameter"]
                } else {
                    &["start", "end", "line_width"]
                };
                if keys
                    .iter()
                    .any(|&k| !same_host_value(&r["geometry"][k], &c[k]))
                {
                    return Err(INVALID_REPLY);
                }
                if let Some(constraints) = c.get("route_constraints") {
                    let result = &r["route_constraints"];
                    if !constraints_match(result, constraints, &c["net"])
                        || status != "blocked" && result["met"] != true
                    {
                        return Err(INVALID_REPLY);
                    }
                }
            } else if !matches!(status, "at_target" | "pending" | "blocked")
                || !placement_evidence(r, c)
                || r["id"] != c["id"]
                || !same_host_value(&r["from"], &c["expected_pose"])
                || !same_host_value(&r["to"]["at"], &c["at"])
                || !same_host_value(&r["to"]["rotation"], &c["rotation"])
                || r["designator"] != c["expected_pose"]["designator"]
            {
                return Err(INVALID_REPLY);
            }
        }
        let state = raw["state"].as_str().ok_or(INVALID_REPLY)?;
        let done = if mode == "route" {
            "bound"
        } else {
            "at_target"
        };
        let first_open = rows.iter().position(|r| r["status"] != done);
        let next = match state {
            "ready" => {
                let i = first_open.ok_or(INVALID_REPLY)?;
                if raw["next_index"].as_u64() != Some(i as u64)
                    || rows[i]["status"] != "pending"
                    || rows.iter().any(|r| {
                        !matches!(
                            r["status"].as_str(),
                            Some("pending" | "bound" | "at_target" | "needs_binding")
                        )
                    })
                    || mode == "route" && i != bound.len()
                {
                    return Err(INVALID_REPLY);
                }
                let mut args = json!(self);
                let (revision, window_id) = binding;
                args["window_id"] = json!(window_id);
                args["save"] = json!(false);
                args["expected_revision"] = json!(revision);
                args["change"] = changes[i].clone();
                json!({"id":"pcb.preview","index":i,"args":args})
            }
            "complete"
                if first_open.is_none()
                    && raw.get("next_index") == Some(&Value::Null)
                    && (mode != "route" || bound.len() == rows.len()) =>
            {
                Value::Null
            }
            "blocked"
                if rows.iter().any(|r| r["status"] == "blocked")
                    && raw.get("next_index") == Some(&Value::Null) =>
            {
                Value::Null
            }
            "needs_binding"
                if mode == "route"
                    && first_open == Some(bound.len())
                    && rows
                        .get(bound.len())
                        .is_some_and(|r| r["status"] == "needs_binding")
                    && raw.get("next_index") == Some(&Value::Null) =>
            {
                Value::Null
            }
            _ => return Err(INVALID_REPLY),
        };
        Ok(next)
    }
}
fn match_route_revision(expected: Option<&str>, observed: &str) -> Result<(), Problem> {
    if expected.is_some_and(|expected| expected != observed) {
        Err(crate::edit::STALE)
    } else {
        Ok(())
    }
}
impl Action for Route {
    async fn run(self) -> Outcome {
        let changes = self.changes()?;
        let mut layer = self.layer;
        let route_layers = self
            .steps
            .iter()
            .map(|step| {
                let from = layer;
                if let Step::Via { to_layer, .. } = step {
                    layer = *to_layer;
                }
                json!({"from":from,"to":layer})
            })
            .collect();
        self.board
            .observe(
                "route",
                changes,
                &self.completed_ids,
                route_layers,
                self.expected_revision.as_deref(),
            )
            .await
    }
}
impl Action for Placement {
    async fn run(self) -> Outcome {
        self.board
            .observe("placement", self.changes()?, &[], Vec::new(), None)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn input() -> Value {
        json!({"project":"board","project_id":"project","pcb_id":"pcb","layer":1,"net":"G",
        "line_width":6,"start":{"x":0,"y":0},"steps":[{"kind":"track","to":{"x":10,"y":0}},
        {"kind":"via","to_layer":2,"hole_diameter":6,"diameter":12},{"kind":"track","to":{"x":30,"y":30}}]})
    }
    #[test]
    fn pinned_routes_require_the_same_whole_board_revision() {
        let first = "a".repeat(64);
        let after_other_lane_changed = "b".repeat(64);
        assert!(match_route_revision(None, &after_other_lane_changed).is_ok());
        assert!(match_route_revision(Some(&first), &first).is_ok());
        assert_eq!(
            match_route_revision(Some(&first), &after_other_lane_changed)
                .unwrap_err()
                .code,
            "stale_plan"
        );
        let mut a = input();
        a["expected_revision"] = json!("A".repeat(64));
        assert!(
            serde_json::from_value::<Route>(a)
                .unwrap()
                .changes()
                .is_err()
        );
    }
    #[test]
    fn each_segment_carries_the_explicit_layer_and_starts_at_the_preceding_point() {
        let route: Route = serde_json::from_value(input()).unwrap();
        let c = route.changes().unwrap();
        assert_eq!(c[0]["layer"], 1);
        assert_eq!(c[1]["at"], c[0]["end"]);
        assert_eq!(
            c[1]["route_transition"],
            json!({"from_layer":1,"to_layer":2})
        );
        assert!(c[0].get("route_transition").is_none());
        for (guard, from, to) in [(false, 1, 2), (true, 1, 1), (true, 11, 2), (true, 1, 12)] {
            let mut invalid_via = c[1].clone();
            invalid_via["route_guard"] = json!(guard);
            invalid_via["route_transition"] = json!({"from_layer":from,"to_layer":to});
            assert!(
                serde_json::from_value::<Change>(invalid_via)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
        assert_eq!(c[2]["start"], c[1]["at"]);
        assert_eq!(c[2]["layer"], 2);
        assert!(c.iter().all(|x| x["route_guard"] == true));
        let mut args = input();
        args["completed_ids"] = json!(["x", "x"]);
        assert!(
            serde_json::from_value::<Route>(args)
                .unwrap()
                .changes()
                .is_err()
        );
        let mut args = input();
        args["steps"][1]["to_layer"] = json!(1);
        assert!(
            serde_json::from_value::<Route>(args)
                .unwrap()
                .changes()
                .is_err()
        );
    }
    #[test]
    fn optional_route_constraints_bind_both_ends_for_every_step() {
        let mut args = input();
        args["start_pad"] = json!({"pad_id":"local","component_id":"c"});
        args["end_pad"] = json!({"pad_id":"independent"});
        args["min_outline_gap_mil"] = json!(8.0);
        args["min_foreign_copper_gap_mil"] = json!(6.0);
        let route: Route = serde_json::from_value(args.clone()).unwrap();
        let changes = route.changes().unwrap();
        for c in &changes {
            let rr = &c["route_constraints"];
            assert_eq!(
                rr["start_pad"],
                json!({"pad_id":"local","component_id":"c","layer":1,"at":{"x":0.0,"y":0.0}})
            );
            assert_eq!(
                rr["end_pad"],
                json!({"pad_id":"independent","layer":2,"at":{"x":30.0,"y":30.0}})
            );
            assert_eq!(rr["min_outline_gap_mil"], 8.0);
            assert_eq!(rr["min_foreign_copper_gap_mil"], 6.0);
        }
        let mut direct = changes[1].clone();
        direct["route_guard"] = json!(false);
        assert!(
            serde_json::from_value::<Change>(direct)
                .unwrap()
                .validate()
                .is_err()
        );
        args["min_outline_gap_mil"] = json!(-1);
        assert!(
            serde_json::from_value::<Route>(args)
                .unwrap()
                .changes()
                .is_err()
        );
    }
    #[test]
    fn requested_foreign_gap_requires_consistent_host_evidence() {
        let q = json!({"min_foreign_copper_gap_mil":6.});
        let e = json!({"requested":q,"met":true,"foreign_copper":{"requested_gap_mil":6,
            "basis":"current_copper_outer_envelopes","state":"met","reason":null,"modeled_pairs":1,
            "envelope_exclusions":0,"below_minimum":0,"unverified_candidates":0,"examples":[],"examples_omitted":0}});
        assert!(constraints_match(&e, &q, &json!("G")));
        for (k, v) in [
            ("requested_gap_mil", json!(5)),
            ("unverified_candidates", json!(1)),
            ("reason", json!("unverified")),
            ("basis", json!("unknown")),
            ("examples_omitted", json!(1)),
            ("modeled_pairs", Value::Null),
        ] {
            let mut bad = e.clone();
            bad["foreign_copper"][k] = v;
            assert!(!constraints_match(&bad, &q, &json!("G")));
        }
        let mut args = input();
        args["min_foreign_copper_gap_mil"] = json!(-1.);
        assert!(
            serde_json::from_value::<Route>(args)
                .unwrap()
                .changes()
                .is_err()
        );
    }
    #[test]
    fn host_coordinates_compare_as_exact_numbers_but_ids_and_integers_stay_strict() {
        assert!(same_host_value(
            &json!({"at":[10,0,-15]}),
            &json!({"at":[10.0,-0.0,-15.0]})
        ));
        assert!(!same_host_value(&json!("01"), &json!(1)));
        assert!(!same_host_value(
            &json!(9007199254740993_u64),
            &json!(9007199254740992_f64)
        ));
    }
    #[test]
    fn strict_placement_rejects_missing_or_contradictory_evidence() {
        let change =
            json!({"placement_limits":{"min_component_gap_mil":5,"min_outline_gap_mil":10}});
        let mut phase = json!({"phase":"at_requested_step","strict_limit_mil":5,"result":"within_requested_box_limit",
            "overlaps":0,"unverified":0,"compared":1,"minimum_known_gap_mil":6});
        let first = phase.clone();
        phase["phase"] = json!("final");
        let row = json!({"status":"pending","pose_status":"pending","clearance":{"blocks_preview":false,
            "inventory_complete":true,"phases":[first,phase],"outline":{"id":"border","result":"within_requested_box_limit",
            "basis":"single_rectangle_centerline","strict_limit_mil":10,"signed_margin_mil":12,
            "sides_mil":{"left":12,"right":14,"bottom":22,"top":33}}}});
        assert!(placement_evidence(&row, &change));
        for (path, v) in [
            ("/outline/sides_mil/top", json!(9)),
            ("/phases/1/unverified", json!(1)),
            ("/phases/0/minimum_known_gap_mil", json!(4)),
            ("/phases/0/strict_limit_mil", json!(0)),
            ("/phases", Value::Null),
        ] {
            let mut bad = row.clone();
            *bad["clearance"].pointer_mut(path).unwrap() = v;
            assert!(!placement_evidence(&bad, &change));
        }
    }

    #[test]
    fn a_single_preview_is_bound_to_the_original_placement_and_revision() {
        let mut args = json!({"project":"board","project_id":"p","pcb_id":"b","moves":[{
            "id":"i","designator":"R1","from":{"at":{"x":0,"y":2},"rotation":0,"layer":1},
            "to":{"at":{"x":10,"y":20},"rotation":90}}]});
        let p: Placement = serde_json::from_value(args.clone()).unwrap();
        let c = p.changes().unwrap();
        let r = &c[0];
        let mut raw = json!({"state":"ready","next_index":0,"steps":[{"index":0,"status":"pending","id":"i","designator":"R1",
            "from":r["expected_pose"],"to":{"at":r["at"],"rotation":r["rotation"]}}]});
        let version = "0".repeat(64);
        let proposal = p
            .board
            .next("placement", &c, &[], &[], &raw, (&version, &"f".repeat(64)))
            .unwrap();
        assert_eq!(proposal["id"], "pcb.preview");
        assert_eq!(proposal["args"]["expected_revision"], version);
        assert_eq!(proposal["args"]["window_id"], "f".repeat(64));
        assert_eq!(proposal["args"]["save"], false);
        assert_eq!(proposal["args"]["change"], *r);
        assert!(proposal["args"]["change"].get("placement_limits").is_none());
        let mut checked_args = args.clone();
        checked_args["min_outline_gap_mil"] = json!(0.);
        let limited: Placement = serde_json::from_value(checked_args.clone()).unwrap();
        assert_eq!(
            limited.changes().unwrap()[0]["placement_limits"],
            json!({"min_outline_gap_mil":0.})
        );
        checked_args["min_component_gap_mil"] = json!(-0.1);
        assert!(
            serde_json::from_value::<Placement>(checked_args)
                .unwrap()
                .changes()
                .is_err()
        );
        raw["steps"][0]["id"] = json!("wrong");
        assert!(
            p.board
                .next("placement", &c, &[], &[], &raw, (&version, &"f".repeat(64)))
                .is_err()
        );
        let same = args["moves"][0].clone();
        args["moves"].as_array_mut().unwrap().push(same);
        assert!(
            serde_json::from_value::<Placement>(args)
                .unwrap()
                .changes()
                .is_err()
        );
    }

    #[test]
    fn fixed_poses_and_closed_rectangles_survive_single_move_handoff() {
        let fixed = json!([{"id":"F","at":{"x":40,"y":10},"rotation":0,"layer":1}]);
        let rects = json!([{"min":{"x":60,"y":60},"max":{"x":80,"y":90}}]);
        let mut args = json!({"project":"work","project_id":"p","pcb_id":"b","fixed_components":fixed,"forbidden_rects":rects,
            "moves":[{"id":"A","designator":"R1","from":{"at":{"x":0,"y":0},"rotation":0,"layer":1},"to":{"at":{"x":10,"y":20},"rotation":0}}]});
        let p: Placement = serde_json::from_value(args.clone()).unwrap();
        let changes = p.changes().unwrap();
        let limits = &changes[0]["placement_limits"];
        assert_eq!(limits["fixed_components"][0]["id"], "F");
        assert_eq!(limits["forbidden_rects"][0]["max"]["y"].as_f64(), Some(90.));
        let mut row = json!({"status":"pending","pose_status":"pending","clearance":{"blocks_preview":false,"inventory_complete":true,
            "fixed_components":{"count":1,"matched":1,"result":"fixed_poses_agree"},
            "forbidden_rects":{"count":1,"result":"outside_all","intersections":0,"minimum_gap_mil":30}}});
        assert!(placement_evidence(&row, &changes[0]));
        row["clearance"]["fixed_components"]["matched"] = json!(0);
        assert!(!placement_evidence(&row, &changes[0]));
        args["fixed_components"][0]["id"] = json!("A");
        assert!(
            serde_json::from_value::<Placement>(args)
                .unwrap()
                .changes()
                .is_err()
        );
    }
}
