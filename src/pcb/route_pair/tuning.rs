use super::{Inspect, Point, Problem, Step, Value, geometry, invalid, json};
use rmcp::schemars;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Side {
    Left,
    Right,
}

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    /// Zero-based lane, 0 or 1.
    #[schemars(range(max = 1))]
    pub(super) lane_index: usize,
    /// Zero-based original track step, including preceding vias in the count.
    #[schemars(range(max = 31))]
    step_index: usize,
    /// Viewed along the selected track, using increasing native X/Y axes.
    side: Side,
    /// Maximum perpendicular displacement of the centerline, in mil.
    max_offset_mil: f64,
    /// Axial distance from each original end to the first/last bend, in mil.
    end_margin_mil: f64,
}

pub(super) fn apply(q: &mut Inspect) -> Result<Option<Value>, Problem> {
    let Some(t) = q.length_tuning else {
        return Ok(None);
    };
    if q.template.is_some() || t.lane_index > 1 {
        return Err(invalid(
            "Length tuning requires an explicit route pair and a lane index of 0 or 1.",
        ));
    }
    let Some((limit, margin)) = geometry::measure(t.max_offset_mil)
        .zip(geometry::measure(t.end_margin_mil))
        .filter(|(a, b)| *a > 0 && *b > 0)
    else {
        return Err(invalid(
            "Specify positive tuning offset and end margins on the 0.001 mil grid.",
        ));
    };
    let lane = &q.lanes[t.lane_index];
    let Some(Step::Track { to }) = lane.steps.get(t.step_index) else {
        return Err(invalid(
            "The tuning step must identify an existing horizontal or vertical track step.",
        ));
    };
    let original = *to;
    let start = lane.steps[..t.step_index]
        .iter()
        .rev()
        .find_map(|s| match s {
            Step::Track { to } => Some(*to),
            _ => None,
        })
        .unwrap_or(lane.start);
    let (x, y) = geometry::loc(start)?;
    let (x1, y1) = geometry::loc(original)?;
    let (dx, dy) = (x1 - x, y1 - y);
    if (dx == 0) == (dy == 0) {
        return Err(invalid(
            "The tuning step must be a nonzero horizontal or vertical track.",
        ));
    }
    let base = geometry::review(q)?;
    let mut evidence = json!({"method":"rectangular_u","request":t,"state":"unavailable","reason":null,
        "before_planar_mil":base["length"]["planar_mil"],"before_difference_mil":base["length"]["difference_mil"],
        "offset_mil":0,"added_mil":0,"replacement_steps":[]});
    let width = geometry::measure(lane.line_width).ok_or_else(|| invalid("Invalid line width."))?;
    let h = match geometry::offset(q, t.lane_index, width + 1, limit)? {
        Ok(0) => {
            evidence["state"] = json!("already_within_budget");
            return Ok(Some(evidence));
        }
        Err(reason) => {
            evidence["reason"] = json!(reason);
            return Ok(Some(evidence));
        }
        Ok(h) => h,
    };
    let length = dx.abs() + dy.abs();
    if lane.steps.len() > 28 || length - 2 * margin <= width {
        evidence["reason"] = json!(if lane.steps.len() > 28 {
            "step_limit"
        } else {
            "end_margin_or_leg_spacing"
        });
        return Ok(Some(evidence));
    }
    let (ux, uy) = (dx.signum(), dy.signum());
    let sign = match t.side {
        Side::Left => 1,
        Side::Right => -1,
    };
    let point = |along: i128, out: i128| Step::Track {
        to: Point {
            x: (x + ux * along - sign * uy * out) as f64 / 1000.,
            y: (y + uy * along + sign * ux * out) as f64 / 1000.,
        },
    };
    let replacement = [
        point(margin, 0),
        point(margin, h),
        point(length - margin, h),
        point(length - margin, 0),
        Step::Track { to: original },
    ];
    let index = t.step_index;
    q.lanes[t.lane_index]
        .steps
        .splice(index..=index, replacement.clone());
    // Check combined coordinate span before calculating any squared distances.
    let tuned = geometry::review(q)?;
    if tuned["length"]["met"] != true || !geometry::local_clear(&q.lanes[t.lane_index], index)? {
        q.lanes[t.lane_index]
            .steps
            .splice(index..index + 5, [Step::Track { to: original }]);
        evidence["reason"] = json!("same_lane_contact_or_length_unverified");
        return Ok(Some(evidence));
    }
    evidence["state"] = json!("candidate");
    evidence["offset_mil"] = json!(h as f64 / 1000.);
    evidence["added_mil"] = json!(2. * h as f64 / 1000.);
    evidence["replacement_steps"] = json!(replacement);
    Ok(Some(evidence))
}
