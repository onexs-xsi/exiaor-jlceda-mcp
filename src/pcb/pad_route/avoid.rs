use super::{Draft, Observation, Point, exact, observation};
use crate::{
    catalog::Problem,
    editor::{INVALID_REPLY, Info},
};
use serde_json::{Value, json};

pub(super) const SCOPE: &str = "Bounded same-layer orthogonal search on observed board geometry and conservative envelopes. Every issued candidate is independently checked by pcb.route. No native DRC, manufacturing certification, layer changes, board edits or automatic retry.";
pub(super) const SCRIPT: &str = concat!(
    include_str!("../../editor/pcb_guard.js"),
    "\n",
    include_str!("../../editor/source_guard.js"),
    "\n",
    include_str!("../../editor/pcb_source.js"),
    "\n",
    include_str!("../../editor/pcb_change.js"),
    "\n",
    include_str!("../../editor/pcb_rebuild.js"),
    "\n",
    include_str!("../../editor/pcb_route_guard.js"),
    "\n",
    include_str!("../../editor/pcb_placement.js"),
    "\n",
    include_str!("../../editor/pcb_route_constraints.js"),
    "\n",
    include_str!("../../editor/pcb_pad_route_search.js"),
    "\n",
    include_str!("../../editor/pcb_route_multilayer.js"),
    "\n",
    include_str!("../../editor/pcb_pad_route_avoid.js")
);

// Only return a host diagnostic from this closed set, never an exception or record payload.
pub(super) fn outline_detail(row: &Value) -> bool {
    crate::pcb::workflow::known_outline_detail(row)
}

pub(super) fn validate(plan: &Value) -> Result<(), Problem> {
    validate_method(plan, false)
}

pub(super) fn validate_method(plan: &Value, multilayer: bool) -> Result<(), Problem> {
    let state = plan["state"].as_str().ok_or(INVALID_REPLY)?;
    let reason = plan.get("reason").ok_or(INVALID_REPLY)?;
    let reason_ok = match state {
        "candidate" | "existing_path_observed" => reason.is_null(),
        "planning_unverified" => {
            (multilayer && reason == "through_span_unverified")
                || matches!(
                    reason.as_str(),
                    Some(
                        "inventory_or_layer_unverified"
                            | "single_outline_unverified"
                            | "endpoint_not_corroborated"
                            | "unsupported_coordinate_grid"
                            | "unlocalized_obstacle"
                    )
                )
        }
        "no_candidate" => matches!(
            reason.as_str(),
            Some(
                "coincident_endpoints"
                    | "candidate_preflight_blocked"
                    | "no_corridor_in_conservative_envelopes"
            )
        ),
        "search_limit" => matches!(
            reason.as_str(),
            Some(
                "outline_budget"
                    | "state_budget"
                    | "review_budget"
                    | "candidate_axes_or_step_limit"
            )
        ),
        _ => false,
    };
    let detail_ok = if reason == "single_outline_unverified" {
        outline_detail(plan)
    } else {
        plan["detail"].is_null()
    };
    let (method, states, edges) = if multilayer {
        ("bounded_multilayer_orthogonal", 20000, 500000)
    } else {
        ("bounded_orthogonal_envelopes", 6200, 320000)
    };
    if !reason_ok
        || !detail_ok
        || plan["method"] != method
        || plan["drc_run"] != false
        || plan["round_limit"] != 3
        || plan["state_limit"] != states
        || plan["outline_edge_test_limit"] != edges
        || multilayer
            && (if state == "candidate" {
                plan["vias_used"].as_u64().is_none_or(|v| v > 4)
            } else {
                plan.get("vias_used") != Some(&Value::Null)
            })
        || [
            ("rounds", 3),
            ("states_examined", states),
            ("outline_edge_tests", edges),
            ("obstacles", 30000),
            ("unknown_envelopes", 30000),
        ]
        .iter()
        .any(|(key, max)| plan[*key].as_u64().is_none_or(|n| n > *max))
        || plan["unknown_envelopes"].as_u64() > plan["obstacles"].as_u64()
        || state == "candidate" && (plan["rounds"] == 0 || plan["states_examined"] == 0)
    {
        return Err(INVALID_REPLY);
    }
    Ok(())
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Existing {
    net: String,
    layer: u32,
    outline_id: String,
    start_pad: Observation,
    end_pad: Observation,
    segment_count: usize,
    segment_ids: Vec<String>,
    vertices: Vec<Point>,
    clearance_verified: bool,
    electrical_verified: bool,
}

pub(super) fn existing(draft: &Draft, raw: &Value) -> Result<Value, Problem> {
    let e: Existing =
        serde_json::from_value(raw["existing_path"].clone()).map_err(|_| INVALID_REPLY)?;
    let start = observation(raw, "start_pad", &draft.start_pad)?;
    let end = observation(raw, "end_pad", &draft.end_pad)?;
    let grid = |v: f64| v.abs() <= 1e9 && (v * 1000.).round() / 1000. == v;
    let n = e.segment_count;
    if e.start_pad != start
        || e.end_pad != end
        || e.net != draft.net
        || e.layer != draft.layer
        || draft
            .multilayer
            .as_ref()
            .is_some_and(|m| m.end_layer != draft.layer)
        || !exact(&e.outline_id)
        || e.clearance_verified
        || e.electrical_verified
        || !(1..=64).contains(&n)
        || e.segment_ids.len() != n
        || e.vertices.len() != n + 1
        || e.vertices.first() != Some(&start.at)
        || e.vertices.last() != Some(&end.at)
        || [&start, &end].iter().any(|p| {
            !exact(&p.number)
                || !p
                    .pad_id
                    .strip_prefix(p.component_id.as_str())
                    .is_some_and(exact)
        })
        || e.vertices
            .iter()
            .enumerate()
            .any(|(i, p)| !grid(p.x) || !grid(p.y) || e.vertices[..i].contains(p))
        || e.segment_ids.iter().enumerate().any(|(i, id)| {
            !exact(id)
                || e.segment_ids[..i].contains(id)
                || [
                    &e.outline_id,
                    &start.component_id,
                    &start.pad_id,
                    &end.component_id,
                    &end.pad_id,
                ]
                .contains(&id)
        })
        || raw["planning"]["state"] != "existing_path_observed"
        || raw["planning"]["rounds"] != 0
        || raw["planning"]["states_examined"] != 0
        || !raw["planning"]["outline_edge_tests"]
            .as_u64()
            .is_some_and(|t| t % n as u64 == 0 && (3..=128).contains(&(t / n as u64)))
    {
        return Err(INVALID_REPLY);
    }
    Ok(json!(e))
}

pub(super) fn points(raw: &Value, start: Point, end: Point) -> Result<Vec<Point>, Problem> {
    let points: Vec<Point> =
        serde_json::from_value(raw["points"].clone()).map_err(|_| INVALID_REPLY)?;
    if !(2..=33).contains(&points.len())
        || points.first() != Some(&start)
        || points.last() != Some(&end)
        || points.iter().any(|p| !p.finite())
        || points
            .windows(2)
            .any(|s| (s[0].x == s[1].x) == (s[0].y == s[1].y))
        || points
            .iter()
            .enumerate()
            .any(|(i, p)| points[..i].contains(p))
    {
        return Err(INVALID_REPLY);
    }
    Ok(points)
}

pub(super) fn no_handoff(draft: &Draft, info: &Info, raw: &Value, revision: &str) -> Value {
    let mut result = json!({"workflow":"route_pads","editor":info,"pcb":raw["pcb"],"tab":raw["tab"],"revision":revision,
        "path":draft.path,"net":draft.net,"layer":draft.layer,"width_mil":draft.width_mil,"position_unit":"mil",
        "state":raw["planning"]["state"],"planning":raw["planning"],"draft":null,"route":null,"next":null,
        "endpoints":{"start_pad":null,"end_pad":null},"coverage":null,
        "applied":false,"saved":false,"electrical_verified":false,"scope":if draft.multilayer.is_some(){super::multilayer::SCOPE}else{SCOPE}});
    if let Some(m) = &draft.multilayer {
        result["multilayer"] = json!(m);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn zero_edge_gap_is_carried_into_the_normal_route_and_foreign_gap_is_explicit() {
        let mut args = json!({"project":"work","project_id":"project","pcb_id":"board","net":"N","layer":1,
            "width_mil":2,"path":"avoid","start_pad":{"component_id":"A","pad_id":"A1"},"end_pad":{"component_id":"B","pad_id":"B1"}});
        let read = |v: Value| serde_json::from_value::<Draft>(v).unwrap();
        assert!(read(args.clone()).check().is_err());
        args["min_foreign_copper_gap_mil"] = json!(3.);
        let draft = read(args);
        draft.check().unwrap();
        let (a, b) = (Point { x: 0., y: 0. }, Point { x: 4., y: 4. });
        let raw = json!({"points":[a,{"x":0.,"y":4.},b]});
        let args = draft.route_args(&"a".repeat(64), &points(&raw, a, b).unwrap());
        assert_eq!(args["min_outline_gap_mil"], 0.);
        assert_eq!(args["min_foreign_copper_gap_mil"], 3.);
        assert!(serde_json::from_value::<super::super::Route>(args).is_ok());
        assert!(points(&json!({"points":[a,b]}), a, b).is_err());
    }
    #[test]
    fn a_candidate_requires_observed_search_work_and_an_explicit_native_drc_boundary() {
        let mut p = json!({"method":"bounded_orthogonal_envelopes","state":"candidate","reason":null,"rounds":1,
            "states_examined":3,"outline_edge_tests":40,"obstacles":0,"unknown_envelopes":0,
            "round_limit":3,"state_limit":6200,"outline_edge_test_limit":320000,"drc_run":false});
        validate(&p).unwrap();
        p["states_examined"] = json!(0);
        assert!(validate(&p).is_err());
        p["state"] = json!("planning_unverified");
        p["reason"] = json!("single_outline_unverified");
        assert!(validate(&p).is_err());
        p["detail"] = json!("unexpected_reply");
        assert!(validate(&p).is_err());
        p["detail"] = json!("outline_missing");
        validate(&p).unwrap();
        p["drc_run"] = json!(true);
        assert!(validate(&p).is_err());
    }
}
