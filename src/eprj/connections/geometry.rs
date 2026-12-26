//! Exact orientation predicates on fixed-point sheet coordinates. No snapping.
use serde_json::{Value, json};

pub(super) type Point = [i64; 2];
const SCALE: i64 = 1000;

fn scalar(v: &Value) -> Option<i64> {
    let number = v.as_f64()?;
    if !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&number) {
        return None;
    }
    let scaled = (number * SCALE as f64).round() as i64;
    (scaled as f64 / SCALE as f64 == number).then_some(scaled)
}

// Use the folder convention on unmarked coordinates. Do not mix a declared
// opposite or unknown frame into endpoint evidence or use it for editing.
pub(super) fn local_axis(data: &Value) -> bool {
    data.get("yAxisDirection").is_none_or(|v| v == "up")
}

pub(super) fn pair(x: &Value, y: &Value) -> Option<Point> {
    Some([scalar(x)?, scalar(y)?])
}

pub(super) fn position(data: &Value, x: &str, y: &str) -> Option<Point> {
    let local = data.get(x).is_some() || data.get(y).is_some();
    let alternate = data.get("positionX").is_some() || data.get("positionY").is_some();
    if !local {
        return pair(&data["positionX"], &data["positionY"]);
    }
    let p = pair(&data[x], &data[y])?;
    if alternate && pair(&data["positionX"], &data["positionY"]) != Some(p) {
        return None;
    }
    Some(p)
}

pub(super) fn coordinates(point: Point) -> Value {
    json!(point.map(|v| if v % SCALE == 0 {
        json!(v / SCALE)
    } else {
        json!(v as f64 / SCALE as f64)
    }))
}

pub(super) struct Transform {
    origin: Point,
    pub degrees: i32,
    pub mirror: bool,
}
impl Transform {
    pub fn read(data: &Value) -> Option<Self> {
        let origin = position(data, "x", "y")?;
        let angle = data["rotation"].as_f64()?;
        if !(0.0..=360.0).contains(&angle) || angle % 90.0 != 0.0 {
            return None;
        }
        let mirror = match &data["isMirror"] {
            Value::Bool(b) => *b,
            v if v == 0 => false,
            v if v == 1 => true,
            _ => return None,
        };
        Some(Self {
            origin,
            degrees: angle as i32 % 360,
            mirror,
        })
    }
    pub fn apply(&self, [x, y]: Point) -> Point {
        let (x, y) = match self.degrees {
            90 => (-y, x),
            180 => (-x, -y),
            270 => (y, -x),
            _ => (x, y),
        };
        [
            self.origin[0] + if self.mirror { -x } else { x },
            self.origin[1] + y,
        ]
    }
}

// Generated placements use integer sheet units. Use the same transform as
// the pin reader without rounding or accepting an out-of-range endpoint.
pub(in crate::eprj) fn placed_pin(component: &Value, local: [i32; 2]) -> Option<[i32; 2]> {
    let [x, y] = Transform::read(component)?.apply(local.map(|v| i64::from(v) * SCALE));
    if x % SCALE != 0 || y % SCALE != 0 {
        return None;
    }
    Some([
        i32::try_from(x / SCALE).ok()?,
        i32::try_from(y / SCALE).ok()?,
    ])
}

#[derive(Clone, Copy)]
pub(super) struct Edge(pub Point, pub Point);

fn cross(a: Point, b: Point, c: Point) -> i128 {
    let [x, y] = a;
    i128::from(b[0] - x) * i128::from(c[1] - y) - i128::from(b[1] - y) * i128::from(c[0] - x)
}

impl Edge {
    pub fn inside(&self, p: Point) -> bool {
        let Self(a, b) = *self;
        p != a
            && p != b
            && cross(a, b, p) == 0
            && (0..2).all(|k| (a[k].min(b[k])..=a[k].max(b[k])).contains(&p[k]))
    }
    // Shared endpoints are recorded in the endpoint index, independently of interior contacts.
    pub fn contact(&self, other: Self) -> Option<(&'static str, Option<Point>)> {
        let Self(a, b) = *self;
        let Self(c, d) = other;
        let side = |x, y, z| cross(x, y, z).signum();
        if side(a, b, c) == 0 && side(a, b, d) == 0 {
            let axis = usize::from(a[0] == b[0]);
            let (a, b, c, d) = (a[axis], b[axis], c[axis], d[axis]);
            return (a.min(b).max(c.min(d)) < a.max(b).min(c.max(d))).then_some(("overlap", None));
        }
        for p in [a, b] {
            if other.inside(p) {
                return Some(("endpoint_on_interior", Some(p)));
            }
        }
        for p in [c, d] {
            if self.inside(p) {
                return Some(("endpoint_on_interior", Some(p)));
            }
        }
        (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
            .then_some(("crossing", None))
    }
}

pub(super) struct Groups(Vec<usize>);

impl Groups {
    pub fn new(n: usize) -> Self {
        Self((0..n).collect())
    }
    pub fn root(&mut self, mut n: usize) -> usize {
        while self.0[n] != n {
            self.0[n] = self.0[self.0[n]];
            n = self.0[n];
        }
        n
    }
    pub fn join(&mut self, a: usize, b: usize) {
        let (a, b) = (self.root(a), self.root(b));
        self.0[a.max(b)] = a.min(b);
    }
}
