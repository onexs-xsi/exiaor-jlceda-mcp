//! One native schematic primitive per plan. All coordinates use 10 mil units.
use rmcp::schemars;
use serde::{Deserialize, Serialize};

use crate::{catalog::Problem, schematic::invalid};

type Point = [i32; 2];

#[derive(Deserialize, Serialize, schemars::JsonSchema, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Anchor {
    /// Exact part primitive ID on the active page.
    component_id: String,
    /// Exact pin primitive ID within that part. Must coincide with a wire endpoint.
    pin_id: String,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Direction {
    In,
    Out,
    Bi,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Drawing {
    /// One explicitly named, simple orthogonal path. No contact with existing
    /// wires or network markers. Net names can affect connectivity on other pages.
    AddWire {
        /// Ordered [x,y] vertices in 10 mil units. Alternate axes at each bend.
        #[schemars(length(min = 2, max = 16))]
        points: Vec<Point>,
        /// Exact network name. Read back with the complete segment set.
        net: String,
        /// Declare every touched part pin. Up to two, one per endpoint.
        /// Marked no-connect pins and undeclared contacts are rejected.
        #[serde(default)]
        #[schemars(length(max = 2))]
        pins: Vec<Anchor>,
    },
    /// Rename the entire isolated wire object by exact ID, including all branches.
    RenameWire { id: String, net: String },
    /// Remove the complete isolated wire by exact ID, including all branches.
    RemoveWire { id: String },
    /// Create a net port at a unique endpoint of one wire with the same name.
    /// Direction is passed to the editor. Readback checks type, net, position and orientation.
    AddNetPort {
        direction: Direction,
        net: String,
        x: i32,
        y: i32,
    },
    /// Remove only a native net port with this exact primitive ID.
    RemoveNetPort { id: String },
    /// Top left and positive dimensions in 10 mil units. No rotation or page binding.
    AddRectangle {
        x: i32,
        y: i32,
        width: u32,
        height: u32,
    },
    /// Center and positive radius in 10 mil units.
    AddCircle { x: i32, y: i32, radius: u32 },
    /// Graphic polyline through 3 to 64 [x,y] vertices in 10 mil units. No wire.
    AddPolygon {
        #[schemars(length(min = 3, max = 64))]
        points: Vec<Point>,
    },
    /// Delete one unbound graphic rectangle by exact ID.
    RemoveRectangle { id: String },
    /// Delete one graphic circle by exact ID.
    RemoveCircle { id: String },
    /// Delete a whole graphic polygon by exact ID.
    RemovePolygon { id: String },
}

fn exact(text: &str) -> bool {
    !text.is_empty() && text.trim() == text && !text.chars().any(char::is_control)
}

fn orthogonal(points: &[Point]) -> bool {
    // The path has at most 15 segments. Check all nonadjacent pairs, including
    // endpoint touches, without slope arithmetic or coordinate rounding.
    for (i, line) in points.windows(2).enumerate() {
        let [a, b] = [line[0], line[1]];
        if (a[0] == b[0]) == (a[1] == b[1]) {
            return false;
        }
        if i > 0 && (points[i - 1][0] == a[0]) == (a[0] == b[0]) {
            return false;
        }
        for other in points.windows(2).take(i.saturating_sub(1)) {
            if (0..2).all(|axis| {
                let (c, d) = (other[0][axis], other[1][axis]);
                a[axis].max(b[axis]) >= c.min(d) && a[axis].min(b[axis]) <= c.max(d)
            }) {
                return false;
            }
        }
    }
    true
}

impl Drawing {
    pub(super) fn validate(&self) -> Result<(), Problem> {
        use Drawing::*;
        let okay = match self {
            AddWire { points, net, pins } => {
                if !(2..=16).contains(&points.len()) || !orthogonal(points) {
                    return Err(invalid(
                        "Use 2 to 16 distinct vertices with alternating horizontal and vertical segments and no self-contacts.",
                    ));
                }
                if pins.len() > 2
                    || (pins.len() == 2 && pins[0] == pins[1])
                    || pins
                        .iter()
                        .any(|p| !exact(&p.component_id) || !exact(&p.pin_id))
                {
                    return Err(invalid(
                        "Provide at most two distinct part and pin ID pairs.",
                    ));
                }
                exact(net)
            }
            RenameWire { id, net } => exact(id) && exact(net),
            AddNetPort { net, .. } => exact(net),
            RemoveWire { id }
            | RemoveRectangle { id }
            | RemoveCircle { id }
            | RemovePolygon { id }
            | RemoveNetPort { id } => exact(id),
            AddRectangle { width, height, .. } if *width == 0 || *height == 0 => {
                return Err(invalid("Use positive width and height."));
            }
            AddCircle { radius: 0, .. } => return Err(invalid("Use a positive radius.")),
            AddPolygon { points }
                if !(3..=64).contains(&points.len()) || points.windows(2).any(|p| p[0] == p[1]) =>
            {
                return Err(invalid(
                    "Use 3 to 64 polygon vertices without zero-length edges.",
                ));
            }
            AddRectangle { .. } | AddCircle { .. } | AddPolygon { .. } => true,
        };
        if !okay {
            return Err(invalid(
                "Supply exact nonblank IDs and net names without surrounding spaces or control characters.",
            ));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn valid(v: Value) -> bool {
        serde_json::from_value::<Drawing>(v).is_ok_and(|d| d.validate().is_ok())
    }

    #[test]
    fn wire_paths_alternate_axes_and_never_touch_themselves() {
        let wire = |points: Value| valid(json!({"kind":"add_wire","net":"A","points":points}));
        assert!(wire(json!([[10, -2], [0, -2], [0, 3], [4, 3]])));
        for points in [
            json!([[0, 0]]),
            json!([[0, 0], [0, 0]]),
            json!([[0, 0], [1, 1]]),
            json!([[0, 0], [1, 0], [2, 0]]),
            json!([[0, 0], [3, 0], [3, 4], [1, 4], [1, -1]]),
            json!([[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]),
        ] {
            assert!(!wire(points));
        }
        let pin = json!({"component_id":"c","pin_id":"p"});
        assert!(!valid(
            json!({"kind":"add_wire","net":"N","points":[[0,0],[0,1]],"pins":[pin,pin]})
        ));
    }

    #[test]
    fn edits_require_explicit_typed_targets_and_geometry() {
        for data in [
            json!({"kind":"add_circle","x":0,"y":0,"radius":0}),
            json!({"kind":"add_rectangle","x":0,"y":0,"width":0,"height":1}),
            json!({"kind":"add_polygon","points":[[0,0],[1,1],[1,1]]}),
            json!({"kind":"rename_wire","id":"w","net":" A"}),
            json!({"kind":"remove_wire","id":"w","segment":1}),
            json!({"kind":"remove_net_port","id":" "}),
            json!({"kind":"add_net_port","net":"N","direction":"other","x":0,"y":0}),
        ] {
            assert!(!valid(data));
        }
        assert!(valid(
            json!({"kind":"add_net_port","net":"N","direction":"IN","x":0,"y":0})
        ));
    }
}
