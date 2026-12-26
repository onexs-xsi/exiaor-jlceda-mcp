use crate::{catalog::Problem, schematic::invalid};
use rmcp::schemars;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Point {
    /// Absolute PCB X coordinate in mil.
    x: f64,
    /// Absolute PCB Y coordinate in mil.
    y: f64,
}

impl Point {
    fn finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    /// Corner with smaller X and Y coordinates.
    min: Point,
    /// Opposite corner. Both coordinates must exceed min.
    max: Point,
}

impl Rect {
    fn valid(&self) -> bool {
        self.min.finite() && self.max.finite() && self.min.x < self.max.x && self.min.y < self.max.y
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Removable {
    /// Any board-level polyline on the board outline layer (11).
    OutlinePolyline,
    /// A board text primitive on top or bottom silkscreen.
    SilkscreenText,
    /// An independent, unassigned multilayer pad with a centered round non-plated hole, no per-layer shapes and matching native and source dimensions. The editor can remove an unused unassigned net and its default rule selector.
    NpthPad,
    /// A straight line on a copper layer.
    CopperLine,
    /// A regular through via.
    ThroughVia,
    /// A copper pour definition, including its boundary.
    CopperPour,
}

/// One native primitive operation. PCB distances are in mil and rotations are in degrees.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    /// Add one closed rectangular polyline on board outline layer 11 with no net.
    AddOutlineRect { rect: Rect, line_width: f64 },
    /// Add left-bottom aligned, normal text in the editor's default font on silkscreen.
    AddText {
        /// Top silkscreen = 3, bottom silkscreen = 4.
        layer: u32,
        at: Point,
        text: String,
        font_size: f64,
        line_width: f64,
        /// Rotation in degrees, from 0 inclusive to 360 exclusive.
        rotation: f64,
        mirror: bool,
    },
    /// Add a normal multilayer circular pad with a centered, round, non-plated hole and no net.
    AddNpthPad {
        at: Point,
        number: String,
        hole_diameter: f64,
        pad_diameter: f64,
    },
    /// Move and rotate one existing, unlocked footprint instance on its current side.
    MoveComponent {
        id: String,
        at: Point,
        rotation: f64,
    },
    /// Add one straight copper segment. net may be empty for an unassigned segment or must match an existing named net. Known native splitting intersections are rejected.
    AddTrack {
        /// Top = 1, bottom = 2, inner = 15 through 44. The layer must be in use.
        layer: u32,
        net: String,
        start: Point,
        end: Point,
        line_width: f64,
    },
    /// Add one regular through via. net may be empty for an unassigned via or must match an existing named net. The hole must be smaller than the via.
    AddVia {
        net: String,
        at: Point,
        hole_diameter: f64,
        diameter: f64,
    },
    /// Add a solid rectangular pour definition on an existing named net with islands disabled.
    /// The editor assigns the name, drawing width and priority. Read pcb.inspect copper by ID to check them.
    /// Does not rebuild poured copper.
    AddPourRect { layer: u32, net: String, rect: Rect },
    /// Remove one existing unlocked primitive of the exact specified category and ID.
    Remove { primitive: Removable, id: String },
}

fn positive(n: f64) -> bool {
    n.is_finite() && n > 0.0
}
fn copper(id: u32) -> bool {
    matches!(id, 1 | 2 | 15..=44)
}
fn named(s: &str) -> bool {
    !s.trim().is_empty()
}

impl Change {
    pub(super) fn may_initialize_unassigned_net(&self) -> bool {
        matches!(self, Self::AddNpthPad { .. })
            || matches!(self,Self::AddTrack{net,..}|Self::AddVia{net,..} if net.is_empty())
    }
    pub(super) fn validate(&self) -> Result<(), Problem> {
        use Change::*;
        let valid = match self {
            AddOutlineRect { rect, line_width } => rect.valid() && positive(*line_width),
            AddText {
                layer,
                at,
                text,
                font_size,
                line_width,
                rotation,
                ..
            } => {
                matches!(layer, 3 | 4)
                    && at.finite()
                    && named(text)
                    && positive(*font_size)
                    && positive(*line_width)
                    && (0.0..360.0).contains(rotation)
            }
            AddNpthPad {
                at,
                number,
                hole_diameter,
                pad_diameter,
            } => {
                named(number)
                    && at.finite()
                    && positive(*hole_diameter)
                    && positive(*pad_diameter)
                    && hole_diameter <= pad_diameter
            }
            MoveComponent { id, at, rotation } => {
                named(id) && at.finite() && (0.0..360.0).contains(rotation)
            }
            AddTrack {
                layer,
                net,
                start,
                end,
                line_width,
            } => {
                copper(*layer)
                    && (net.is_empty() || named(net))
                    && start.finite()
                    && end.finite()
                    && start != end
                    && positive(*line_width)
            }
            AddVia {
                net,
                at,
                hole_diameter,
                diameter,
            } => {
                (net.is_empty() || named(net))
                    && at.finite()
                    && positive(*hole_diameter)
                    && positive(*diameter)
                    && diameter > hole_diameter
            }
            AddPourRect { layer, net, rect } => copper(*layer) && named(net) && rect.valid(),
            Remove { id, .. } => named(id),
        };
        if valid {
            Ok(())
        } else {
            Err(invalid(
                "Check the PCB operation's required IDs, net, layer, coordinates, dimensions and rotation.",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn invalid_geometry_cannot_reach_the_host() {
        for args in [
            json!({"kind":"add_outline_rect","rect":{"min":{"x":1,"y":2},"max":{"x":1,"y":8}},"line_width":1}),
            json!({"kind":"add_via","at":{"x":1,"y":1},"net":"N","diameter":20,"hole_diameter":20}),
            json!({"kind":"add_track","start":{"x":1,"y":2},"end":{"x":1,"y":2},"layer":1,"net":"N","line_width":8}),
            json!({"kind":"add_track","start":{"x":1,"y":2},"end":{"x":1,"y":3},"layer":11,"net":"N","line_width":8}),
        ] {
            assert!(
                serde_json::from_value::<Change>(args)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }

    #[test]
    fn removal_requires_an_exact_supported_primitive_category() {
        let op = json!({"kind":"remove","primitive":"through_via","id":"v"});
        assert!(
            serde_json::from_value::<Change>(op.clone())
                .unwrap()
                .validate()
                .is_ok()
        );
        let mut unknown = op;
        unknown["all"] = json!(true);
        assert!(serde_json::from_value::<Change>(unknown).is_err());
    }
}
