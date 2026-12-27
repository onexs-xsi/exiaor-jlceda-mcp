use super::*;

fn grid(x: f64) -> Option<i64> {
    if !x.is_finite() || x.abs() > 1e9 {
        return None;
    }
    let n = (x * 1000.).round();
    (n / 1000. == x).then_some(n as i64)
}
pub(super) fn measure(x: f64) -> Option<i64> {
    grid(x).filter(|n| (0..=1_000_000_000).contains(n))
}
type Pos = (i64, i64);
fn pos(p: Point, axis: Axis) -> Result<Pos, Problem> {
    let (x, y) = grid(p.x)
        .zip(grid(p.y))
        .ok_or_else(|| invalid("Use exact pad centers on the 0.001 mil PCB grid."))?;
    Ok(match axis {
        Axis::X => (x, y),
        Axis::Y => (y, x),
    })
}
struct Bank {
    a: Pos,
    b: Pos,
    turn: i64,
}
pub(super) struct Draft {
    pub points: Vec<Vec<Point>>,
    pub planning: Value,
    pub pairs: Vec<Value>,
    pub met: bool,
}
fn pair_input(q: &Inspect, rows: &[Vec<Point>], a: usize, b: usize) -> Value {
    let lanes = [a, b].map(|i| {
        let l = &q.lanes[i];
        json!({"net":l.net,"layer":q.layer,"line_width":l.line_width,"start":l.start,
            "start_pad":l.start_pad,"end_pad":l.end_pad,"steps":track_steps(&rows[i])})
    });
    json!({"project":q.project,"project_id":q.project_id,"pcb_id":q.pcb_id,"lanes":lanes,
        "min_pair_gap_mil":q.min_lane_gap_mil,"min_foreign_copper_gap_mil":q.min_foreign_copper_gap_mil,
        "min_outline_gap_mil":q.min_outline_gap_mil,"max_length_difference_mil":0})
}
fn spacing(q: &Inspect, rows: &[Vec<Point>]) -> Result<(usize, f64, Vec<Value>), Problem> {
    let mut conflicts = 0;
    let mut minimum = f64::INFINITY;
    let mut out = Vec::new();
    for a in 0..rows.len() {
        for b in a + 1..rows.len() {
            // Geometry only. Running a native single-lane preflight for every pair
            // would sample the same board up to 56 times per candidate.
            let p = route_pair::geometry_only(pair_input(q, rows, a, b))?;
            let s = &p["spacing"];
            let close = &s["closest"];
            let count = s["violations"].as_u64().ok_or(INVALID_REPLY)? as usize;
            let gap = close["nominal_gap_mil"].as_f64().ok_or(INVALID_REPLY)?;
            conflicts += count;
            minimum = minimum.min(gap);
            out.push(
                json!({"lanes":[a,b],"met":s["met"],"compared":s["compared"],"violations":count,
            "closest_steps":close["steps"],"nominal_gap_mil":gap}),
            );
        }
    }
    Ok((conflicts, minimum, out))
}
pub(super) fn choose(q: &Inspect) -> Result<Draft, Problem> {
    let mut banks = Vec::new();
    let mut dir = 0;
    let mut order = 0;
    let mut previous: Option<(i64, i64)> = None;
    let mut lower = (i64::MAX, i64::MAX);
    let mut upper = (i64::MIN, i64::MIN);
    for l in &q.lanes {
        let mut a = pos(l.start, q.axis)?;
        let mut b = pos(l.end, q.axis)?;
        for p in [a, b] {
            lower = (lower.0.min(p.0), lower.1.min(p.1));
            upper = (upper.0.max(p.0), upper.1.max(p.1));
        }
        let sign = (b.0 - a.0).signum();
        if sign == 0 || dir != 0 && sign != dir {
            return Err(invalid(
                "All lanes must advance on the same main axis in the same nonzero direction.",
            ));
        }
        dir = sign;
        a.0 *= dir;
        b.0 *= dir;
        if let Some((u, v)) = previous {
            let d = (a.1 - u).signum();
            if d == 0 || d != (b.1 - v).signum() || order != 0 && d != order {
                return Err(invalid(
                    "Order both distinct pad banks monotonically by their transverse coordinates; swapped or coincident rows cannot use this same-layer fanout.",
                ));
            }
            order = d;
        }
        previous = Some((a.1, b.1));
        let turn = if q.bend == Bend::Diagonal45 {
            (b.1 - a.1).abs()
        } else {
            0
        };
        if turn > b.0 - a.0 {
            return Err(invalid(
                "A 45-degree fanout needs at least as much axial travel as transverse displacement on each lane.",
            ));
        }
        banks.push(Bank { a, b, turn });
    }
    if upper.0 - lower.0 > 1_000_000_000 || upper.1 - lower.1 > 1_000_000_000 {
        return Err(invalid(
            "The combined endpoint span may not exceed 1,000,000 mil per axis.",
        ));
    }
    let max_width = q
        .lanes
        .iter()
        .filter_map(|l| measure(l.line_width))
        .max()
        .ok_or(INVALID_REPLY)?;
    let pitch = max_width
        + measure(q.min_lane_gap_mil.max(q.min_foreign_copper_gap_mil)).ok_or(INVALID_REPLY)?
        + 1;
    let point = |(s, n): Pos| {
        let u = (dir * s) as f64 / 1000.;
        let v = n as f64 / 1000.;
        match q.axis {
            Axis::X => Point { x: u, y: v },
            Axis::Y => Point { x: v, y: u },
        }
    };
    let mut seen = BTreeSet::new();
    let mut best = None::<(usize, f64, Draft)>;
    for multiple in [0, 1, -1, 2, -2, 4, -4] {
        let shift = multiple * pitch;
        let mut lo = i64::MIN;
        let mut hi = i64::MAX;
        for (i, g) in banks.iter().enumerate() {
            if g.a.1 == g.b.1 {
                continue;
            }
            lo = lo.max(g.a.0 - i as i64 * shift);
            hi = hi.min(g.b.0 - g.turn - i as i64 * shift);
        }
        if lo > hi {
            continue;
        }
        // Straight lanes need no shared bend window, even for staggered pad banks.
        if lo == i64::MIN {
            lo = 0;
            hi = 0;
        }
        for (station, num) in [
            (Station::Middle, 2),
            (Station::FirstQuarter, 1),
            (Station::LastQuarter, 3),
        ] {
            if q.station_choice.is_some_and(|s| s != station) {
                continue;
            }
            let base = lo + (hi - lo) * num / 4;
            let mut stations = Vec::new();
            let mut paths = Vec::new();
            for (i, g) in banks.iter().enumerate() {
                let mut p = vec![g.a];
                if g.a.1 != g.b.1 {
                    let t = base + i as i64 * shift;
                    stations.push(Some((dir * t) as f64 / 1000.));
                    p.extend([(t, g.a.1), (t + g.turn, g.b.1)]);
                } else {
                    stations.push(None);
                }
                p.push(g.b);
                p.dedup();
                paths.push(p);
            }
            if !seen.insert(paths.clone()) {
                continue;
            }
            let points: Vec<Vec<_>> = paths
                .into_iter()
                .map(|p| p.into_iter().map(&point).collect())
                .collect();
            let (bad, gap, pairs) = spacing(q, &points)?;
            let d = Draft {
                points,
                pairs,
                met: bad == 0,
                planning: json!({"method":"ordered_staggered_bank_templates",
                "candidate_limit":if q.station_choice.is_some(){7}else{21},"candidates_evaluated":seen.len(),
                "requested_station_choice":q.station_choice,"station_choice":station,
                "stagger_mil":shift as f64/1000.,"stations_mil":stations,"primary_sign":dir}),
            };
            if d.met {
                return Ok(d);
            }
            if best
                .as_ref()
                .is_none_or(|(old, nearest, _)| bad < *old || bad == *old && gap > *nearest)
            {
                best = Some((bad, gap, d));
            }
        }
    }
    let mut d=best.ok_or_else(||invalid("No common axial bend window fits the bounded staggered templates. Try a different main axis, bend mode or explicit pcb.route paths."))?.2;
    d.planning["candidates_evaluated"] = json!(seen.len());
    Ok(d)
}
