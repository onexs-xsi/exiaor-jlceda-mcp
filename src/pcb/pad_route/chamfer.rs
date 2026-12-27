use super::{Point, avoid, mil_ticks};
use serde_json::Value;

pub(super) const SCOPE: &str = "Single-layer orthogonal search followed by 45-degree corner cuts on the 0.001 mil grid. A ready draft has passed pcb.route for the entire modified path on the same PCB revision, with both pads, board edge and requested foreign-copper clearance checked. No native DRC or board edits.";

pub(super) fn candidate(raw: &Value, start: Point, end: Point, width: f64) -> Option<Vec<Point>> {
    // Each of the n-2 right angles contributes two new vertices. Check the
    // final size before decoding the host array or making any route request.
    let count = raw["points"].as_array()?.len();
    if !(2..=17).contains(&count) {
        return None;
    }
    let orthogonal = avoid::points(raw, start, end).ok()?;
    let width = mil_ticks(width).filter(|width| *width > 0)?;
    let grid: Vec<[i64; 2]> = orthogonal
        .iter()
        .map(|p| Some([mil_ticks(p.x)?, mil_ticks(p.y)?]))
        .collect::<Option<_>>()?;
    let mut points = Vec::with_capacity(2 * count - 2);
    points.push(start);
    for triple in grid.windows(3) {
        let [a, b, c] = [triple[0], triple[1], triple[2]];
        let back = [a[0] - b[0], a[1] - b[1]];
        let forward = [c[0] - b[0], c[1] - b[1]];
        // Each input segment has already been checked to be axis-aligned
        // and nonempty. Straight continuations and reversals are not turns.
        if (back[0] == 0) == (forward[0] == 0) {
            return None;
        }
        let shortest = (back[0].abs() + back[1].abs()).min(forward[0].abs() + forward[1].abs());
        let retreat = (2 * width).min(shortest / 3);
        if retreat == 0 {
            return None;
        }
        for dir in [back, forward] {
            points.push(Point {
                x: (b[0] + dir[0].signum() * retreat) as f64 / 1000.,
                y: (b[1] + dir[1].signum() * retreat) as f64 / 1000.,
            });
        }
    }
    points.push(end);
    Some(points)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn point(x: f64, y: f64) -> Point {
        Point { x, y }
    }
    fn cut(path: &[Point], width: f64) -> Option<Vec<Point>> {
        candidate(
            &json!({"points":path}),
            *path.first()?,
            *path.last()?,
            width,
        )
    }

    #[test]
    fn turns_use_exact_grid_lengths_and_keep_a_straight_between_two_cuts() {
        let path = [
            point(-8., 2.),
            point(4., 2.),
            point(4., 8.002),
            point(-5., 8.002),
        ];
        // Both cuts retreat floor(6002/3) ticks along the central segment.
        let expected = vec![
            path[0],
            point(2., 2.),
            point(4., 4.),
            point(4., 6.002),
            point(2., 8.002),
            path[3],
        ];
        assert_eq!(cut(&path, 4.), Some(expected.clone()));
        let mut reverse = path;
        reverse.reverse();
        assert_eq!(
            cut(&reverse, 4.),
            Some(expected.into_iter().rev().collect())
        );
        assert_eq!(
            cut(&path[..3], 0.251),
            Some(vec![path[0], point(3.498, 2.), point(4., 2.502), path[2]])
        );
        assert_eq!(cut(&path[..2], 4.), Some(path[..2].to_vec()));
    }

    #[test]
    fn unusable_grid_geometry_or_a_draft_over_the_step_budget_never_falls_back() {
        let a = point(0., 0.);
        for path in [
            vec![a, point(0.002, 0.), point(0.002, 8.)],
            vec![a, point(0.0001, 0.)],
            vec![a, point(0., 8.), point(0., 12.)],
            vec![a, point(0., 8.), point(0., 4.)],
            vec![a, point(0., 8.), point(1., 7.)],
            vec![a, a],
        ] {
            assert!(cut(&path, 1.).is_none());
        }
        let staircase: Vec<_> = (0u32..18)
            .map(|i| point(f64::from(i.div_ceil(2)), f64::from(i / 2)))
            .collect();
        assert_eq!(cut(&staircase[..17], 1.).unwrap().len(), 32);
        assert!(cut(&staircase, 1.).is_none());
        assert!(cut(&staircase[..3], 0.0011).is_none());
    }
}
