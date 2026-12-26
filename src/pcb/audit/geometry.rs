use super::Edge;
use serde::Deserialize;

pub(super) type Point = [f64; 2];

/// Recognize the four actual sides, including closure, before using their extrema.
pub(super) fn closed_rectangle(edges: &[Edge]) -> Option<[f64; 4]> {
    if edges.len() != 4 {
        return None;
    }
    let mut bounds = [edges[0].a[0], edges[0].a[1], edges[0].a[0], edges[0].a[1]];
    for p in edges.iter().flat_map(|e| [e.a, e.b]) {
        bounds[0] = bounds[0].min(p[0]);
        bounds[1] = bounds[1].min(p[1]);
        bounds[2] = bounds[2].max(p[0]);
        bounds[3] = bounds[3].max(p[1]);
    }
    let [left, bottom, right, top] = bounds;
    if left >= right || bottom >= top {
        return None;
    }
    let corners = [[left, bottom], [right, bottom], [right, top], [left, top]];
    let mut sides = [false; 4];
    for edge in edges {
        let a = corners.iter().position(|p| p == &edge.a)?;
        let b = corners.iter().position(|p| p == &edge.b)?;
        let side = match a.abs_diff(b) {
            1 => a.min(b),
            3 => 3,
            _ => return None,
        };
        if sides[side] {
            return None;
        }
        sides[side] = true;
    }
    Some(bounds)
}

#[derive(Clone, Copy, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum Shape {
    Track {
        layer: u32,
        a: Point,
        b: Point,
        width: f64,
    },
    Via {
        at: Point,
        diameter: f64,
        hole: f64,
    },
}
#[derive(Deserialize)]
pub(super) struct Item {
    pub id: String,
    pub net: String,
    #[serde(flatten)]
    pub shape: Shape,
}

pub(super) fn distance(a: Point, b: Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

pub(super) fn point_segment(p: Point, a: Point, b: Point) -> f64 {
    let dx = b[0] - a[0];
    let dy = b[1] - a[1];
    let length = dx.hypot(dy);
    if length == 0.0 {
        return distance(p, a);
    }
    let direction = [dx / length, dy / length];
    let along = ((p[0] - a[0]) * direction[0] + (p[1] - a[1]) * direction[1]).clamp(0.0, length);
    distance(
        p,
        [a[0] + along * direction[0], a[1] + along * direction[1]],
    )
}
fn cross(a: Point, b: Point, p: Point) -> f64 {
    (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
}
fn opposite(a: f64, b: f64) -> bool {
    (a > 0.0 && b < 0.0) || (a < 0.0 && b > 0.0)
}

fn segment_distance(a: Point, b: Point, c: Point, d: Point) -> f64 {
    if opposite(cross(a, b, c), cross(a, b, d)) && opposite(cross(c, d, a), cross(c, d, b)) {
        return 0.0;
    }
    point_segment(a, c, d)
        .min(point_segment(b, c, d))
        .min(point_segment(c, a, b))
        .min(point_segment(d, a, b))
}

impl Shape {
    pub fn bounds(&self) -> [f64; 4] {
        let (a, b, r) = match *self {
            Self::Track { a, b, width, .. } => (a, b, width / 2.0),
            Self::Via { at, diameter, .. } => (at, at, diameter / 2.0),
        };
        [
            a[0].min(b[0]) - r,
            a[1].min(b[1]) - r,
            a[0].max(b[0]) + r,
            a[1].max(b[1]) + r,
        ]
    }
    pub fn layers_with(&self, other: &Self, outer: &[u32]) -> Vec<u32> {
        match (self, other) {
            (Self::Track { layer: a, .. }, Self::Track { layer: b, .. }) if a == b => vec![*a],
            (Self::Track { layer, .. }, Self::Via { .. })
            | (Self::Via { .. }, Self::Track { layer, .. })
                if outer.contains(layer) =>
            {
                vec![*layer]
            }
            (Self::Via { .. }, Self::Via { .. }) => outer.to_vec(),
            _ => vec![],
        }
    }
    /// Positive when the two planar copper models overlap, negative when separate.
    pub fn overlap_margin(&self, other: &Self) -> f64 {
        use Shape::*;
        match (*self, *other) {
            (
                Track { a, b, width: w, .. },
                Track {
                    a: c,
                    b: d,
                    width: v,
                    ..
                },
            ) => (w + v) / 2.0 - segment_distance(a, b, c, d),
            (Track { a, b, width, .. }, Via { at, diameter, hole })
            | (Via { at, diameter, hole }, Track { a, b, width, .. }) => {
                // Both the outer circle and the inner drilled void constrain an annulus.
                ((width + diameter) / 2.0 - point_segment(at, a, b))
                    .min(distance(at, a).max(distance(at, b)) + (width - hole) / 2.0)
            }
            (
                Via {
                    at: a,
                    diameter: d1,
                    hole: h1,
                },
                Via {
                    at: b,
                    diameter: d2,
                    hole: h2,
                },
            ) => {
                let d = distance(a, b);
                ((d1 + d2) / 2.0 - d)
                    .min(d + (d1 - h2) / 2.0)
                    .min(d + (d2 - h1) / 2.0)
            }
        }
    }
    pub fn meets_endpoint(&self, p: Point, other_end: Point, width: f64, epsilon: f64) -> bool {
        match *self {
            Self::Track { a, b, width: w, .. } => {
                (w + width) / 2.0 - point_segment(p, a, b) > epsilon
            }
            Self::Via { at, diameter, hole } => {
                let d = distance(p, at);
                // The caller already confirmed positive copper overlap on a
                // shared layer and the same named net. A terminal inside the
                // drill is reached through the ring if the straight trace's
                // other end is outside the drill. A trace wholly in the void
                // gets credit only where its own endpoint cap meets copper.
                let enters_drill =
                    d <= hole / 2.0 && distance(other_end, at) > hole / 2.0 + epsilon;
                enters_drill
                    || ((diameter + width) / 2.0 - d).min(d + (width - hole) / 2.0) > epsilon
            }
        }
    }
    pub fn basis(&self, other: &Self, epsilon: f64) -> &'static str {
        use Shape::*;
        match (*self, *other) {
            (Track { a, b, .. }, Track { a: c, b: d, .. }) => {
                if a == c || a == d || b == c || b == d {
                    return "coincident_reported_endpoints";
                }
                let sides = [
                    cross(a, b, c),
                    cross(a, b, d),
                    cross(c, d, a),
                    cross(c, d, b),
                ];
                let band = epsilon * distance(a, b).max(distance(c, d));
                if sides.iter().all(|n| n.abs() > band)
                    && opposite(sides[0], sides[1])
                    && opposite(sides[2], sides[3])
                {
                    "crossing_reported_centerlines"
                } else {
                    "nominal_round_strokes"
                }
            }
            (Track { a, b, .. }, Via { at, diameter, hole })
            | (Via { at, diameter, hole }, Track { a, b, .. }) => {
                if point_segment(at, a, b) < diameter / 2.0 - epsilon
                    && distance(at, a).max(distance(at, b)) > hole / 2.0 + epsilon
                {
                    "centerline_enters_annulus"
                } else {
                    "nominal_stroke_and_annulus"
                }
            }
            (Via { .. }, Via { .. }) => "nominal_annuli",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn line(a: Point, b: Point, width: f64, layer: u32) -> Shape {
        Shape::Track { a, b, width, layer }
    }
    #[test]
    fn crossings_and_round_caps_keep_layers_and_drill_voids_distinct() {
        let a = line([0., 0.], [10., 10.], 2., 1);
        let b = line([0., 10.], [10., 0.], 2., 2);
        assert_eq!(a.overlap_margin(&b), 2.);
        assert!(a.layers_with(&b, &[1, 2]).is_empty());
        let via = Shape::Via {
            at: [5., 5.],
            diameter: 10.,
            hole: 8.,
        };
        assert!(via.overlap_margin(&line([5., 5.], [6., 5.], 1., 1)) < 0.);
        assert!(via.overlap_margin(&a) > 0.);
        assert!(
            via.layers_with(&line([0., 0.], [1., 0.], 1., 15), &[1, 2])
                .is_empty()
        );
    }
    #[test]
    fn adjacent_annuli_and_concentric_drills_use_both_radii() {
        let a = Shape::Via {
            at: [0., 0.],
            diameter: 10.,
            hole: 4.,
        };
        let b = Shape::Via {
            at: [10., 0.],
            diameter: 10.,
            hole: 4.,
        };
        let c = Shape::Via {
            at: [0., 0.],
            diameter: 2.,
            hole: 1.,
        };
        assert_eq!(a.overlap_margin(&b), 0.);
        assert!(a.overlap_margin(&c) < 0.);
    }
}
