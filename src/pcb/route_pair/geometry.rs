use super::{Inspect, Lane, Point, Problem, Step, Value, copper, invalid, json};

// Each coordinate is a 0.001 mil grid integer. The pair's combined span
// and all diameters/gaps are bounded before exact i128 squared comparisons.
type Pos = (i128, i128);
const SPAN: i128 = 1_000_000_000;
fn grid(x: f64) -> Option<i128> {
    if !x.is_finite() || x.abs() > 1e9 {
        return None;
    }
    let n = (x * 1000.).round();
    (n / 1000. == x).then_some(n as i128)
}
pub(super) fn measure(x: f64) -> Option<i128> {
    grid(x).filter(|n| (0..=SPAN).contains(n))
}
pub(super) fn loc(p: Point) -> Result<Pos, Problem> {
    grid(p.x).zip(grid(p.y)).ok_or_else(|| {
        invalid(
            "Pad centers and vertices must use the 0.001 mil board grid within ±1,000,000,000 mil.",
        )
    })
}
fn sub(a: Pos, b: Pos) -> Pos {
    (a.0 - b.0, a.1 - b.1)
}
fn dot(a: Pos, b: Pos) -> i128 {
    a.0 * b.0 + a.1 * b.1
}
fn cross(a: Pos, b: Pos) -> i128 {
    a.0 * b.1 - a.1 * b.0
}
fn square(a: i128) -> i128 {
    a * a
}
fn sign(a: Pos) -> Pos {
    (a.0.signum(), a.1.signum())
}

#[derive(Copy, Clone)]
struct Stroke {
    a: Pos,
    b: Pos,
    layer: u32,
    width: i128,
}
impl Stroke {
    fn via(self) -> bool {
        self.layer == 12
    }
}
struct Path {
    strokes: Vec<Stroke>,
    transitions: Vec<(u32, u32)>,
    axis: i128,
    diag: i128,
}
impl Path {
    fn read(l: &Lane) -> Result<Self, Problem> {
        let (mut layer, mut a) = (l.layer, loc(l.start)?);
        let mut out = Path {
            strokes: Vec::new(),
            transitions: Vec::new(),
            axis: 0,
            diag: 0,
        };
        let width = measure(l.line_width)
            .filter(|w| *w > 0)
            .ok_or_else(|| invalid("Track width is outside the pair grid."))?;
        for (i, s) in l.steps.iter().enumerate() {
            match s {
                Step::Track { to } => {
                    let b = loc(*to)?;
                    let (dx, dy) = sub(b, a);
                    if dx == 0 && dy == 0 || dx != 0 && dy != 0 && dx.abs() != dy.abs() {
                        return Err(invalid(
                            "Use nonzero horizontal, vertical or 45-degree tracks for pair review.",
                        ));
                    }
                    if dx == 0 || dy == 0 {
                        out.axis += dx.abs() + dy.abs();
                    } else {
                        out.diag += dx.abs();
                    }
                    out.strokes.push(Stroke { a, b, layer, width });
                    a = b;
                }
                Step::Via {
                    to_layer,
                    diameter,
                    hole_diameter,
                } => {
                    let size = measure(*diameter)
                        .zip(measure(*hole_diameter))
                        .filter(|(d, h)| *h > 0 && d > h);
                    if i == 0
                        || !matches!(l.steps.get(i + 1), Some(Step::Track { .. }))
                        || !copper(*to_layer)
                        || *to_layer == layer
                        || size.is_none()
                    {
                        return Err(invalid(
                            "Each regular through via needs a nonzero track on either side, a different signal layer, and positive drill smaller than its outer diameter.",
                        ));
                    }
                    out.strokes.push(Stroke {
                        a,
                        b: a,
                        layer: 12,
                        width: size.unwrap().0,
                    });
                    out.transitions.push((layer, *to_layer));
                    layer = *to_layer;
                }
            }
        }
        if out.strokes.is_empty() {
            return Err(invalid("A pair lane needs an explicit track."));
        }
        Ok(out)
    }
    fn length(&self) -> f64 {
        (self.axis as f64 + self.diag as f64 * std::f64::consts::SQRT_2) / 1000.
    }
}

// a + b√2 ≤ limit, including equality, without comparing rounded lengths.
fn length_le(a: i128, b: i128, limit: i128) -> bool {
    let y = limit - a;
    if b == 0 {
        y >= 0
    } else if b > 0 {
        y >= 0 && 2 * square(b) <= square(y)
    } else {
        y >= 0 || 2 * square(b) >= square(y)
    }
}

// The U replaces one axial stroke by axial strokes adding exactly 2*h.
// Compare in the same integer/sqrt(2) domain as the final length gate.
pub(super) fn offset(
    q: &Inspect,
    i: usize,
    min: i128,
    max: i128,
) -> Result<Result<i128, &'static str>, Problem> {
    let a = Path::read(&q.lanes[i])?;
    let b = Path::read(&q.lanes[1 - i])?;
    let (u, v) = (b.axis - a.axis, b.diag - a.diag);
    let limit = measure(q.max_length_difference_mil)
        .ok_or_else(|| invalid("Invalid length difference."))?;
    let fits = |h| length_le(u - 2 * h, v, limit) && length_le(2 * h - u, -v, limit);
    if fits(0) {
        return Ok(Ok(0));
    }
    if length_le(u, v, 0) {
        return Ok(Err("selected_lane_not_shorter"));
    }
    if min > max {
        return Ok(Err("offset_too_small_for_track_width"));
    }
    let (mut lo, mut hi) = (min, max);
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if length_le(u, v, 2 * mid + 1) {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    Ok(if fits(lo) {
        Ok(lo)
    } else if !length_le(u, v, 2 * max + limit) {
        Err("offset_limit")
    } else if !length_le(2 * min - u, -v, limit) {
        Err("offset_too_small_for_track_width")
    } else {
        Err("length_grid_budget")
    })
}

pub(super) fn local_clear(l: &Lane, first: usize) -> Result<bool, Problem> {
    let p = Path::read(l)?;
    for (i, &a) in p.strokes.iter().enumerate().skip(first).take(5) {
        for (j, &b) in p.strokes.iter().enumerate() {
            if i.abs_diff(j) <= 1 || a.layer != b.layer && !b.via() {
                continue;
            }
            if !spacing(a, b, 0).1 {
                return Ok(false);
            }
        }
    }
    Ok(true)
}
fn intersects(a: Stroke, b: Stroke) -> bool {
    let side = |p, q, r| cross(sub(q, p), sub(r, p));
    let on = |p: Pos, q: Pos, r: Pos| side(p, q, r) == 0 && dot(sub(r, p), sub(r, q)) <= 0;
    let (s, t, u, v) = (
        side(a.a, a.b, b.a),
        side(a.a, a.b, b.b),
        side(b.a, b.b, a.a),
        side(b.a, b.b, a.b),
    );
    s.signum() * t.signum() < 0 && u.signum() * v.signum() < 0
        || on(a.a, a.b, b.a)
        || on(a.a, a.b, b.b)
        || on(b.a, b.b, a.a)
        || on(b.a, b.b, a.b)
}
// Rational squared distance in grid units.
fn point_dist(p: Pos, l: Stroke) -> (i128, i128) {
    let d = sub(l.b, l.a);
    let v = sub(p, l.a);
    let n = dot(d, d);
    let t = dot(d, v);
    if n == 0 || t <= 0 {
        (dot(v, v), 1)
    } else if t >= n {
        let w = sub(p, l.b);
        (dot(w, w), 1)
    } else {
        (square(cross(d, v)), n)
    }
}
fn spacing(a: Stroke, b: Stroke, g: i128) -> (f64, bool) {
    if intersects(a, b) {
        return (0., false);
    }
    let w = a.width + b.width;
    let mut min = f64::INFINITY;
    let mut met = true;
    for (n, d) in [
        point_dist(a.a, b),
        point_dist(a.b, b),
        point_dist(b.a, a),
        point_dist(b.b, a),
    ] {
        met &= 4 * n > d * square(w) && 4 * n >= d * square(w + 2 * g);
        let nominal = ((n as f64 / d as f64).sqrt() - w as f64 / 2.).max(0.) / 1000.;
        min = min.min(nominal);
    }
    (min, met)
}
type Interval = (i128, i128);
fn covered(path: &Path, windows: &mut [Vec<Interval>]) -> f64 {
    let mut length = 0.;
    for (s, ranges) in path.strokes.iter().zip(windows) {
        ranges.sort_unstable();
        let mut right = None;
        let mut units = 0;
        for &(a, b) in ranges.iter() {
            units += (b - a.max(right.unwrap_or(a))).max(0);
            right = Some(b.max(right.unwrap_or(b)));
        }
        let diagonal = s.a.0 != s.b.0 && s.a.1 != s.b.1;
        length += units as f64
            / if diagonal {
                std::f64::consts::SQRT_2
            } else {
                1.
            };
    }
    length / 1000.
}
pub(super) fn review(q: &Inspect) -> Result<Value, Problem> {
    let a = Path::read(&q.lanes[0])?;
    let b = Path::read(&q.lanes[1])?;
    let mut lower = a.strokes[0].a;
    let mut upper = lower;
    for p in a.strokes.iter().chain(&b.strokes).flat_map(|s| [s.a, s.b]) {
        lower.0 = lower.0.min(p.0);
        lower.1 = lower.1.min(p.1);
        upper.0 = upper.0.max(p.0);
        upper.1 = upper.1.max(p.1);
    }
    if upper.0 - lower.0 > SPAN || upper.1 - lower.1 > SPAN {
        return Err(invalid(
            "The combined review extent is limited to 1,000,000 mil per axis.",
        ));
    }
    let min = q.min_pair_gap_mil.max(q.min_foreign_copper_gap_mil);
    let g = measure(min).ok_or_else(|| invalid("Invalid pair gap."))?;
    let limit = measure(q.max_length_difference_mil)
        .ok_or_else(|| invalid("Invalid length difference."))?;
    let parallel = q.parallel_gap_mil.and_then(measure);
    let u = a.axis - b.axis;
    let v = a.diag - b.diag;
    let delta = (u as f64 + v as f64 * std::f64::consts::SQRT_2).abs() / 1000.;
    let length_met = length_le(u, v, limit) && length_le(-u, -v, limit);
    let layers_match = q.lanes[0].layer == q.lanes[1].layer && a.transitions == b.transitions;
    let mut windows_a = vec![Vec::new(); a.strokes.len()];
    let mut windows_b = vec![Vec::new(); b.strokes.len()];
    let (mut checked, mut via_pairs, mut excluded, mut violations, mut parallel_pairs) =
        (0, 0, 0, 0, 0);
    let mut examples = Vec::new();
    let mut parallel_examples = Vec::new();
    let mut closest = None;
    for (i, &p) in a.strokes.iter().enumerate() {
        for (j, &s) in b.strokes.iter().enumerate() {
            if !p.via() && !s.via() && p.layer != s.layer {
                excluded += 1;
                continue;
            }
            checked += 1;
            let drill = p.via() || s.via();
            if drill {
                via_pairs += 1;
            }
            let (gap, met) = spacing(p, s, g);
            if closest
                .as_ref()
                .is_none_or(|(_, _, d): &(usize, usize, f64)| gap < *d)
            {
                closest = Some((i, j, gap));
            }
            if !met {
                violations += 1;
                if examples.len() < 16 {
                    examples.push(json!({"steps":[i,j],"layers":[p.layer,s.layer],"through_via_envelope":drill,"nominal_gap_mil":gap}));
                }
            }
            let dir = sign(sub(p.b, p.a));
            if drill || dir != sign(sub(s.b, s.a)) {
                continue;
            }
            let left = dot(dir, p.a).max(dot(dir, s.a));
            let right = dot(dir, p.b).min(dot(dir, s.b));
            if right <= left {
                continue;
            }
            let num = square(cross(dir, sub(p.a, s.a)));
            let den = dot(dir, dir);
            if parallel.is_some_and(|g| 4 * num > den * square(p.width + s.width + 2 * g)) {
                continue;
            }
            windows_a[i].push((left, right));
            windows_b[j].push((left, right));
            parallel_pairs += 1;
            if parallel_examples.len() < 16 {
                parallel_examples.push(json!({"steps":[i,j],"layer":p.layer,"overlap_mil":(right-left) as f64/(den as f64).sqrt()/1000.,
                "nominal_gap_mil":gap}));
            }
        }
    }
    let space_ok = checked > 0 && violations == 0;
    Ok(json!({"met":space_ok&&length_met&&layers_match,
        "length":{"planar_mil":[a.length(),b.length()],"difference_mil":delta,
            "max_difference_mil":q.max_length_difference_mil,"margin_mil":q.max_length_difference_mil-delta,"met":length_met},
        "layers":{"start":[q.lanes[0].layer,q.lanes[1].layer],"transitions":[a.transitions,b.transitions],"same_sequence":layers_match},
        "spacing":{"requested_pair_gap_mil":q.min_pair_gap_mil,"required_foreign_gap_mil":q.min_foreign_copper_gap_mil,
            "effective_minimum_mil":min,"compared":checked,"through_envelope_pairs":via_pairs,"different_layer_exclusions":excluded,
            "closest":closest.map(|(i,j,d)|json!({"steps":[i,j],"nominal_gap_mil":d,"margin_mil":d-min})),
            "violations":violations,"examples":examples,"examples_omitted":violations-examples.len(),"met":space_ok},
        "parallel":{"maximum_edge_gap_mil":q.parallel_gap_mil,"same_direction_pairs":parallel_pairs,
            "covered_mil":[covered(&a,&mut windows_a),covered(&b,&mut windows_b)],"examples":parallel_examples,
            "examples_omitted":parallel_pairs-parallel_examples.len()}}))
}
