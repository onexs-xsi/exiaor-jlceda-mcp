use crate::{catalog::Problem, schematic::invalid};
use rmcp::schemars;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Point {
    /// Absolute PCB X coordinate in mil.
    pub(super) x: f64,
    /// Absolute PCB Y coordinate in mil.
    pub(super) y: f64,
}

impl Point {
    pub(super) fn finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ExpectedPose {
    pub(super) designator: String,
    pub(super) layer: u32,
    pub(super) at: Point,
    pub(super) rotation: f64,
}
impl ExpectedPose {
    pub(super) fn valid(&self) -> bool {
        !self.designator.trim().is_empty()
            && matches!(self.layer, 1 | 2)
            && self.at.finite()
            && (0.0..360.0).contains(&self.rotation)
    }
}
fn disabled(value: &bool) -> bool {
    !*value
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PadRef {
    /// Exact native pad primitive ID.
    pub(super) pad_id: String,
    /// Exact placed instance ID for a component pad. Omit only for a standalone board pad.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) component_id: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RouteAnchor {
    pub(super) pad_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) component_id: Option<String>,
    /// Absolute endpoint in mil, taken from the requested route.
    pub(super) at: Point,
    /// Active signal layer of this endpoint.
    pub(super) layer: u32,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RouteConstraints {
    /// Minimum copper-edge distance in mil to the one verified outline centerline.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) min_outline_gap_mil: Option<f64>,
    /// Minimum nominal edge gap to observed foreign copper in mil. Unknown nearby copper blocks the step.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) min_foreign_copper_gap_mil: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) start_pad: Option<RouteAnchor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) end_pad: Option<RouteAnchor>,
}

/// The signal layers used by the track on each side of a regular through via.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RouteTransition {
    from_layer: u32,
    to_layer: u32,
}

impl RouteConstraints {
    fn valid(&self) -> bool {
        let key =
            |s: &str| !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control);
        (self.min_outline_gap_mil.is_some()
            || self.min_foreign_copper_gap_mil.is_some()
            || self.start_pad.is_some()
            || self.end_pad.is_some())
            && [self.min_outline_gap_mil, self.min_foreign_copper_gap_mil]
                .into_iter()
                .flatten()
                .all(|v| v.is_finite() && v >= 0.)
            && [&self.start_pad, &self.end_pad]
                .into_iter()
                .flatten()
                .all(|a| {
                    a.at.finite()
                        && copper(a.layer)
                        && key(&a.pad_id)
                        && a.component_id.as_deref().is_none_or(key)
                })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct PlacementLimits {
    /// Minimum planar gap between native instance bounding boxes in mil. Zero permits touching but no overlap.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) min_component_gap_mil: Option<f64>,
    /// Minimum inward gap to the centerlines of a single corroborated rectangular board outline in mil.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) min_outline_gap_mil: Option<f64>,
    /// Closed user-defined board rectangles in mil. A target instance envelope must stay strictly outside each rectangle.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(length(max = 32))]
    pub(super) forbidden_rects: Vec<Rect>,
    /// Placed instances that must still be observed at these fixed poses, and cannot be selected for this move.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(length(max = 32))]
    pub(super) fixed_components: Vec<FixedInstance>,
}
impl PlacementLimits {
    pub(super) fn valid(&self) -> bool {
        (self.min_component_gap_mil.is_some()
            || self.min_outline_gap_mil.is_some()
            || !self.forbidden_rects.is_empty()
            || !self.fixed_components.is_empty())
            && self.forbidden_rects.len() <= 32
            && self.forbidden_rects.iter().all(Rect::valid)
            && self.fixed_components.len() <= 32
            && self.fixed_components.iter().enumerate().all(|(i, f)| {
                f.valid() && self.fixed_components[..i].iter().all(|old| old.id != f.id)
            })
            && [self.min_component_gap_mil, self.min_outline_gap_mil]
                .into_iter()
                .flatten()
                .all(|v| v.is_finite() && v >= 0.)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct FixedInstance {
    pub(super) id: String,
    at: Point,
    rotation: f64,
    layer: u32,
}
impl FixedInstance {
    fn valid(&self) -> bool {
        !self.id.trim().is_empty()
            && self.id.len() <= 512
            && !self.id.chars().any(char::is_control)
            && self.at.finite()
            && self.rotation.is_finite()
            && matches!(self.layer, 1 | 2)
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
    pub(super) fn valid(&self) -> bool {
        self.min.finite() && self.max.finite() && self.min.x < self.max.x && self.min.y < self.max.y
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Removable {
    /// Standalone graphic line on top/bottom silkscreen or board outline (3, 4, 11).
    GraphicLine,
    /// Standalone two-point graphic arc on top/bottom silkscreen or board outline.
    GraphicArc,
    /// One standalone netless two-point Polyline on layer 3, 4 or 11, including output from add_graphic_line and add_graphic_arc.
    GraphicPolyline,
    /// Any board-level polyline on the board outline layer (11).
    OutlinePolyline,
    /// A board text primitive on top or bottom silkscreen.
    SilkscreenText,
    /// An independent, unassigned multilayer pad with a centered round non-plated hole, no per-layer shapes and matching native and source dimensions. The editor can remove an unused unassigned net and its default rule selector.
    NpthPad,
    /// A straight line on a copper layer.
    CopperLine,
    /// A regular through via. For the sole object on a named net, preview may identify the exact net and default selector the editor can also remove.
    ThroughVia,
    /// A copper pour definition, including its boundary.
    CopperPour,
}

/// One native primitive operation. PCB distances are in mil and rotations are in degrees.
#[derive(Clone, Debug, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    /// Add one netless straight Polyline on silk (3/4) or board outline (11). Remove with graphic_polyline. Does not verify closure.
    AddGraphicLine {
        layer: u32,
        start: Point,
        end: Point,
        line_width: f64,
    },
    /// Add one netless two-point arc Polyline on silk (3/4) or board outline (11). Remove with graphic_polyline. Signed sweep in degrees, positive counter-clockwise, strictly between -360 and 360 and nonzero.
    AddGraphicArc {
        layer: u32,
        start: Point,
        end: Point,
        sweep_degrees: f64,
        line_width: f64,
    },
    /// Add one closed rectangular polyline on board outline layer 11 with no net.
    AddOutlineRect { rect: Rect, line_width: f64 },
    /// Add one closed straight-sided polyline on board outline layer 11. List 3–128 perimeter vertices without repeating the start. Coordinates use a 0.001 mil grid within ±1,000,000,000 mil. This creates a contour primitive; its outer-boundary or cutout role is not verified.
    AddOutlinePolygon {
        #[schemars(length(min = 3, max = 128))]
        points: Vec<Point>,
        line_width: f64,
    },
    /// Resize one existing layer-11 outline polyline with four straight, axis-aligned sides. Preserve width and all other board records. Its role as an outer boundary or cutout is not inferred.
    ResizeOutlineRect { id: String, rect: Rect },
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
    /// Modify explicitly supplied fields on one existing board-level silkscreen string. Keep layer, alignment, font family and omitted fields. At least one changed field is required.
    ModifyText {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        at: Option<Point>,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        font_size: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        line_width: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        rotation: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        mirror: Option<bool>,
    },
    /// Add a normal multilayer circular pad with a centered, round, non-plated hole and no net.
    AddNpthPad {
        at: Point,
        number: String,
        hole_diameter: f64,
        pad_diameter: f64,
    },
    /// Move or resize the centered round hole of one unlocked standalone circular NPTH pad. The default pad diameter, number and other properties are preserved. Distances are in mil.
    ModifyNpthPad {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        at: Option<Point>,
        #[serde(skip_serializing_if = "Option::is_none")]
        hole_diameter: Option<f64>,
    },
    /// Move and rotate one existing, unlocked footprint instance on its current side.
    MoveComponent {
        id: String,
        at: Point,
        rotation: f64,
        /// Optional exact starting placement and designator to corroborate against both native and source views.
        #[serde(skip_serializing_if = "Option::is_none")]
        expected_pose: Option<ExpectedPose>,
        /// Optional placement workflow bounding-box limits. Requires expected_pose. Rechecked before dispatch and against the measured result.
        #[serde(skip_serializing_if = "Option::is_none")]
        placement_limits: Option<PlacementLimits>,
    },
    /// Move only the visible Designator attribute on silkscreen. Use its attribute ID and exact parent/component designator from pcb.inspect designators. Coordinates are absolute mil.
    MoveDesignator {
        id: String,
        component_id: String,
        designator: String,
        at: Point,
    },
    /// Add one straight copper segment. net may be empty for an unassigned segment or must match an existing named net. Known native splitting intersections are rejected.
    AddTrack {
        /// Top = 1, bottom = 2, inner = 15 through 44. The layer must be in use.
        layer: u32,
        net: String,
        start: Point,
        end: Point,
        line_width: f64,
        /// Recheck the manual routing workflow's nearby copper, pads, layers and source ownership at planning and dispatch.
        #[serde(default, skip_serializing_if = "disabled")]
        route_guard: bool,
        /// Optional named endpoint and board-edge constraints from pcb.route; requires route_guard.
        #[serde(skip_serializing_if = "Option::is_none")]
        route_constraints: Option<RouteConstraints>,
    },
    /// Add one regular through via. By default net is empty (unassigned) or names an existing net. The hole must be smaller than the via.
    AddVia {
        net: String,
        /// Explicitly require creation of this previously absent named net with the via. Independent vias only.
        #[serde(default, skip_serializing_if = "disabled")]
        create_named_net: bool,
        at: Point,
        hole_diameter: f64,
        diameter: f64,
        /// Recheck the manual routing workflow's nearby copper on all active copper layers.
        #[serde(default, skip_serializing_if = "disabled")]
        route_guard: bool,
        /// For a routing step, require both selected signal layers to remain present, enabled and unlocked.
        #[serde(skip_serializing_if = "Option::is_none")]
        route_transition: Option<RouteTransition>,
        /// Optional named endpoint and board-edge constraints from pcb.route; requires route_guard.
        #[serde(skip_serializing_if = "Option::is_none")]
        route_constraints: Option<RouteConstraints>,
    },
    /// Modify the endpoints and width of one unlocked board-level straight track. Net and layer must match its current values.
    ModifyTrack {
        id: String,
        layer: u32,
        net: String,
        start: Point,
        end: Point,
        line_width: f64,
    },
    /// Modify the center and diameters of one unlocked board-level regular through via. Keep its exact current net.
    ModifyVia {
        id: String,
        net: String,
        at: Point,
        hole_diameter: f64,
        diameter: f64,
    },
    /// Add a solid rectangular pour definition on an existing named net with islands disabled.
    /// The editor assigns the name, drawing width and priority. Read pcb.inspect copper by ID to check them.
    /// Does not rebuild poured copper.
    AddPourRect { layer: u32, net: String, rect: Rect },
    /// Add one solid, hole-free pour boundary. Supply 3–128 vertices in perimeter order, without repeating the start. Coordinates use a 0.001 mil grid within ±1,000,000,000 mil. Adjacent sides must form a corner. Does not rebuild the copper.
    AddPourPolygon {
        layer: u32,
        net: String,
        #[schemars(length(min = 3, max = 128))]
        points: Vec<Point>,
    },
    /// Explicitly rebuild one existing unlocked pour on the named network and copper layer. The definition stays fixed. An unchanged fill can be acknowledged by the native editor. Does not verify filled area or electrical connectivity.
    RebuildPour { id: String, layer: u32, net: String },
    /// Remove one existing unlocked primitive of the exact specified category and ID.
    Remove { primitive: Removable, id: String },
}

fn positive(n: f64) -> bool {
    n.is_finite() && n > 0.0
}
pub(super) fn copper(id: u32) -> bool {
    matches!(id, 1 | 2 | 15..=44)
}
fn named(s: &str) -> bool {
    !s.trim().is_empty()
}

// Use exact signed products on the accepted decimal grid. The coordinate bound
// keeps every difference/product far inside i128 even at opposite extremes.
fn simple_polygon(points: &[Point]) -> bool {
    if !(3..=128).contains(&points.len()) {
        return false;
    }
    type Vertex = (i128, i128);
    fn grid(v: f64) -> Option<i128> {
        let scaled = (v * 1000.0).round();
        (v.abs() <= 1e9 && scaled / 1000.0 == v).then_some(scaled as i128)
    }
    fn side(a: Vertex, b: Vertex, p: Vertex) -> i128 {
        ((b.0 - a.0) * (p.1 - a.1) - (b.1 - a.1) * (p.0 - a.0)).signum()
    }
    fn between(a: i128, b: i128, p: i128) -> bool {
        a.min(b) <= p && p <= a.max(b)
    }
    fn on(a: Vertex, b: Vertex, p: Vertex) -> bool {
        side(a, b, p) == 0 && between(a.0, b.0, p.0) && between(a.1, b.1, p.1)
    }
    let Some(vertices) = points
        .iter()
        .map(|p| Some((grid(p.x)?, grid(p.y)?)))
        .collect::<Option<Vec<_>>>()
    else {
        return false;
    };
    let n = vertices.len();
    for i in 0..n {
        let (a, b) = (vertices[i], vertices[(i + 1) % n]);
        if side(vertices[(i + n - 1) % n], a, b) == 0 {
            return false;
        }
        for j in i + 2..n {
            if i == 0 && j + 1 == n {
                continue;
            }
            let (c, d) = (vertices[j], vertices[(j + 1) % n]);
            if on(a, b, c)
                || on(a, b, d)
                || on(c, d, a)
                || on(c, d, b)
                || (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0)
            {
                return false;
            }
        }
    }
    true
}

impl Change {
    pub(super) fn target_id(&self) -> Option<&str> {
        match self {
            Self::Remove { id, .. }
            | Self::MoveComponent { id, .. }
            | Self::ModifyTrack { id, .. }
            | Self::ModifyVia { id, .. }
            | Self::MoveDesignator { id, .. }
            | Self::RebuildPour { id, .. }
            | Self::ResizeOutlineRect { id, .. }
            | Self::ModifyNpthPad { id, .. }
            | Self::ModifyText { id, .. } => Some(id),
            _ => None,
        }
    }
    pub(super) fn may_initialize_unassigned_net(&self) -> bool {
        matches!(self, Self::AddNpthPad { .. })
            || matches!(self,Self::AddTrack{net,..}|Self::AddVia{net,..} if net.is_empty())
    }
    pub(super) fn new_net(&self) -> Option<&str> {
        match self {
            Self::AddVia {
                net,
                create_named_net: true,
                ..
            } => Some(net),
            _ => None,
        }
    }
    pub(super) fn validate(&self) -> Result<(), Problem> {
        use Change::*;
        let valid = match self {
            AddGraphicLine {
                layer,
                start,
                end,
                line_width,
            } => {
                matches!(layer, 3 | 4 | 11)
                    && start.finite()
                    && end.finite()
                    && start != end
                    && positive(*line_width)
            }
            AddGraphicArc {
                layer,
                start,
                end,
                sweep_degrees,
                line_width,
            } => {
                matches!(layer, 3 | 4 | 11)
                    && start.finite()
                    && end.finite()
                    && start != end
                    && positive(*line_width)
                    && sweep_degrees.is_finite()
                    && *sweep_degrees != 0.
                    && sweep_degrees.abs() < 360.
            }
            AddOutlineRect { rect, line_width } => rect.valid() && positive(*line_width),
            AddOutlinePolygon { points, line_width } => {
                simple_polygon(points) && positive(*line_width)
            }
            ResizeOutlineRect { rect, .. } => rect.valid(),
            ModifyText {
                at,
                text,
                font_size,
                line_width,
                rotation,
                mirror,
                ..
            } => {
                (at.is_some()
                    || text.is_some()
                    || font_size.is_some()
                    || line_width.is_some()
                    || rotation.is_some()
                    || mirror.is_some())
                    && at.is_none_or(Point::finite)
                    && text.as_deref().is_none_or(named)
                    && font_size.is_none_or(positive)
                    && line_width.is_none_or(positive)
                    && rotation.is_none_or(|v| (0.0..360.0).contains(&v))
            }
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
            ModifyNpthPad {
                at, hole_diameter, ..
            } => {
                (at.is_some() || hole_diameter.is_some())
                    && at.is_none_or(Point::finite)
                    && hole_diameter.is_none_or(positive)
            }
            MoveComponent {
                id,
                at,
                rotation,
                expected_pose,
                placement_limits,
            } => {
                named(id)
                    && at.finite()
                    && (0.0..360.0).contains(rotation)
                    && expected_pose.as_ref().is_none_or(ExpectedPose::valid)
                    && placement_limits
                        .as_ref()
                        .is_none_or(|l| l.valid() && expected_pose.is_some())
            }
            MoveDesignator {
                id,
                component_id,
                designator,
                at,
            } => id != component_id && named(component_id) && named(designator) && at.finite(),
            AddTrack {
                layer,
                net,
                start,
                end,
                line_width,
                ..
            }
            | ModifyTrack {
                layer,
                net,
                start,
                end,
                line_width,
                ..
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
                ..
            }
            | ModifyVia {
                net,
                at,
                hole_diameter,
                diameter,
                ..
            } => {
                (net.is_empty() || named(net))
                    && at.finite()
                    && positive(*hole_diameter)
                    && positive(*diameter)
                    && diameter > hole_diameter
            }
            AddPourRect { layer, net, rect } => copper(*layer) && named(net) && rect.valid(),
            AddPourPolygon { layer, net, points } => {
                copper(*layer) && named(net) && simple_polygon(points)
            }
            RebuildPour { layer, net, .. } => copper(*layer) && named(net),
            Remove { id, .. } => named(id),
        };
        let guarded_net = match self {
            Self::AddTrack {
                route_guard,
                route_constraints: Some(c),
                net,
                ..
            }
            | Self::AddVia {
                route_guard,
                route_constraints: Some(c),
                net,
                ..
            } => *route_guard && named(net) && c.valid(),
            Self::AddTrack {
                route_guard: true,
                net,
                ..
            }
            | Self::AddVia {
                route_guard: true,
                net,
                ..
            } => named(net),
            _ => true,
        };
        let valid_new_net = self.new_net().is_none_or(|net| {
            named(net)
                && net.len() <= 512
                && !net.chars().any(char::is_control)
                && !matches!(
                    self,
                    Self::AddVia {
                        route_guard: true,
                        ..
                    }
                )
        });
        let valid_transition = match self {
            Self::AddVia {
                route_transition: Some(t),
                route_guard,
                ..
            } => {
                *route_guard
                    && copper(t.from_layer)
                    && copper(t.to_layer)
                    && t.from_layer != t.to_layer
            }
            _ => true,
        };
        if valid
            && guarded_net
            && valid_new_net
            && valid_transition
            && self.target_id().is_none_or(named)
        {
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
            json!({"kind":"add_outline_polygon","points":[{"x":0,"y":0},{"x":10,"y":10},{"x":0,"y":10},{"x":10,"y":0}],"line_width":1}),
            json!({"kind":"add_outline_polygon","points":[{"x":0,"y":0},{"x":1,"y":0},{"x":0,"y":1}],"line_width":0}),
            json!({"kind":"modify_npth_pad","id":"hole"}),
            json!({"kind":"modify_npth_pad","id":"hole","hole_diameter":0}),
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

    #[test]
    fn polygon_and_existing_hole_have_distinct_creation_and_target_contracts() {
        let c: Change = serde_json::from_value(json!({"kind":"add_outline_polygon",
            "points":[{"x":0,"y":0},{"x":10,"y":0},{"x":4,"y":3},{"x":0,"y":10}],"line_width":1}))
        .unwrap();
        c.validate().unwrap();
        assert_eq!(c.target_id(), None);
        assert!(!c.may_initialize_unassigned_net());
        for geometry in [json!({"at":{"x":-1,"y":2}}), json!({"hole_diameter":25})] {
            let mut v = geometry;
            v["kind"] = json!("modify_npth_pad");
            v["id"] = json!("hole");
            let op: Change = serde_json::from_value(v).unwrap();
            op.validate().unwrap();
            assert_eq!(op.target_id(), Some("hole"));
            assert!(!op.may_initialize_unassigned_net());
        }
    }

    #[test]
    fn pour_accepts_concave_boundaries_and_rejects_crossings_backtracking_and_missing_grid_evidence()
     {
        let points = |coords: &[(f64, f64)]| {
            coords
                .iter()
                .map(|&(x, y)| Point { x, y })
                .collect::<Vec<_>>()
        };
        let good = points(&[(-0.001, 0.), (10., 0.), (10., 10.), (4., 3.), (0., 10.)]);
        assert!(simple_polygon(&good));
        assert!(simple_polygon(&good.into_iter().rev().collect::<Vec<_>>()));
        for coords in [
            vec![(0., 0.), (10., 10.), (0., 10.), (10., 0.)],
            vec![(0., 0.), (10., 0.), (3., 0.), (3., 4.)],
            vec![(0., 0.), (10., 0.), (10., 10.), (0., 0.)],
            vec![(0., 0.), (10., 0.), (10., 10.), (5., 0.), (0., 10.)],
            vec![(0.0001, 0.), (10., 0.), (0., 1.)],
        ] {
            assert!(!simple_polygon(&points(&coords)));
        }
    }
}
