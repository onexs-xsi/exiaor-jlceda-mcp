//! One native primitive or a bounded, explicitly enumerated group per plan.
//! All schematic coordinates use 10 mil units.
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
#[serde(deny_unknown_fields)]
pub(super) struct Branch {
    /// Start inside an original span. Finish at the exact unused pin, in 10 mil units.
    #[schemars(length(min = 2, max = 16))]
    points: Vec<Point>,
    pin: Anchor,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Terminal {
    /// Exact ordinary part primitive ID. The two ends must be on different parts.
    component_id: String,
    /// Unique pin number within the placed unit, exactly as printed, including leading zeros.
    number: String,
    /// Optional extra placement-local ID from schematic.page pins. Must identify
    /// the same unique pin. It cannot break a tie between repeated numbers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pin_id: Option<String>,
}

impl Terminal {
    fn valid(&self) -> bool {
        exact(&self.component_id) && exact(&self.number) && self.pin_id.as_deref().is_none_or(exact)
    }

    fn binds(&self, anchor: &Anchor) -> bool {
        self.component_id == anchor.component_id
            && self.pin_id.as_ref().is_none_or(|id| *id == anchor.pin_id)
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
pub(super) enum Axis {
    X,
    Y,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Route {
    /// Exact existing wire ID from schematic.page. No branches or junctions.
    id: String,
    /// Existing explicit wire name, unchanged by this operation.
    net: String,
    /// Complete replacement path in 10 mil, 2–16 orthogonal vertices. One end
    /// follows the same pin. The opposite end must stay at its original location.
    #[schemars(length(min = 2, max = 16))]
    points: Vec<Point>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "UPPERCASE")]
pub(super) enum Direction {
    In,
    Out,
    Bi,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
pub(super) enum NetFlag {
    Power,
    Ground,
    AnalogGround,
    ProtectGround,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Designation {
    /// Exact ordinary part primitive ID.
    id: String,
    /// Current reference such as R1 or the native placeholder R?.
    from: String,
    /// Unused target with the same ASCII letter prefix and a positive decimal index.
    to: String,
}

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema, PartialEq)]
pub(super) enum LabelKey {
    Designator,
    Name,
    #[serde(rename = "NET")]
    Net,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Annotation {
    /// Exact ordinary part ID for Designator/Name or wire ID for NET.
    parent_id: String,
    /// One existing, uniquely owned native label. The key and value cannot change.
    key: LabelKey,
    /// Absolute label X in 10 mil. Supply together with Y.
    #[serde(skip_serializing_if = "Option::is_none")]
    x: Option<i32>,
    /// Absolute label Y in 10 mil. Supply together with X.
    #[serde(skip_serializing_if = "Option::is_none")]
    y: Option<i32>,
    /// Absolute angle, 0/90/180/270 degrees.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(transform = crate::schema::quarter_turn)]
    rotation: Option<u16>,
    /// Show or hide the printed field key.
    #[serde(skip_serializing_if = "Option::is_none")]
    key_visible: Option<bool>,
    /// Show or hide the printed field value.
    #[serde(skip_serializing_if = "Option::is_none")]
    value_visible: Option<bool>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "shape", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Graphic {
    /// Move or rotate a standalone text. Omit text to preserve the content.
    Text {
        id: String,
        x: i32,
        y: i32,
        /// Absolute counterclockwise angle in degrees.
        #[schemars(transform = crate::schema::quarter_turn)]
        rotation: u16,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(length(min = 1, max = 512))]
        text: Option<String>,
        /// Native schematic font size. Omit to keep the existing or default size.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(range(min = 1, max = 1024))]
        font_size: Option<u16>,
        #[serde(skip_serializing_if = "Option::is_none")]
        bold: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        italic: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        underline: Option<bool>,
    },
    /// Three different, non-collinear [x,y] points in 10 mil, in traversal order.
    /// The reference point lies on the arc and selects its side.
    Arc {
        id: String,
        start: Point,
        reference: Point,
        end: Point,
    },
    /// Top left and dimensions. Existing rectangle must be unbound and unrotated.
    Rectangle {
        id: String,
        x: i32,
        y: i32,
        #[schemars(range(min = 1))]
        width: u32,
        #[schemars(range(min = 1))]
        height: u32,
    },
    /// New center and radius.
    Circle {
        id: String,
        x: i32,
        y: i32,
        #[schemars(range(min = 1))]
        radius: u32,
    },
    /// Entire graphic path through 3–64 vertices in editor order. No wire IDs.
    Polygon {
        id: String,
        #[schemars(length(min = 3, max = 64))]
        points: Vec<Point>,
    },
}

impl Graphic {
    fn id(&self) -> &str {
        match self {
            Self::Text { id, .. }
            | Self::Arc { id, .. }
            | Self::Rectangle { id, .. }
            | Self::Circle { id, .. }
            | Self::Polygon { id, .. } => id,
        }
    }

    fn valid(&self) -> bool {
        match self {
            Self::Text {
                rotation,
                text,
                font_size,
                ..
            } => {
                matches!(rotation, 0 | 90 | 180 | 270)
                    && text.as_deref().is_none_or(valid_text)
                    && valid_size(*font_size)
            }
            Self::Arc {
                start,
                reference,
                end,
                ..
            } => valid_arc(*start, *reference, *end),
            Self::Rectangle { width, height, .. } => *width > 0 && *height > 0,
            Self::Circle { radius, .. } => *radius > 0,
            Self::Polygon { points, .. } => valid_polygon(points),
        }
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "shape", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum NewGraphic {
    /// Standalone text at [x,y] in 10 mil, absolute quarter-turn rotation.
    Text {
        x: i32,
        y: i32,
        #[schemars(transform = crate::schema::quarter_turn)]
        rotation: u16,
        #[schemars(length(min = 1, max = 512))]
        text: String,
        /// Native schematic font size. Omit to keep the existing or default size.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[schemars(range(min = 1, max = 1024))]
        font_size: Option<u16>,
        #[serde(skip_serializing_if = "Option::is_none")]
        bold: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        italic: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        underline: Option<bool>,
    },
    /// Three different, non-collinear [x,y] points in 10 mil, in traversal order.
    /// The reference point lies on the arc and selects its side.
    Arc {
        start: Point,
        reference: Point,
        end: Point,
    },
    /// New unbound, unrotated rectangle. Top left and positive dimensions in 10 mil.
    Rectangle {
        x: i32,
        y: i32,
        #[schemars(range(min = 1))]
        width: u32,
        #[schemars(range(min = 1))]
        height: u32,
    },
    /// New graphic circle. Center and positive radius in 10 mil.
    Circle {
        x: i32,
        y: i32,
        #[schemars(range(min = 1))]
        radius: u32,
    },
    /// New graphic polygon. All [x,y] vertices in 10 mil. Never a wire.
    Polygon {
        #[schemars(length(min = 3, max = 64))]
        points: Vec<Point>,
    },
}

impl NewGraphic {
    fn valid(&self) -> bool {
        match self {
            Self::Text {
                text,
                rotation,
                font_size,
                ..
            } => {
                matches!(rotation, 0 | 90 | 180 | 270) && valid_text(text) && valid_size(*font_size)
            }
            Self::Arc {
                start,
                reference,
                end,
            } => valid_arc(*start, *reference, *end),
            Self::Rectangle { width, height, .. } => *width > 0 && *height > 0,
            Self::Circle { radius, .. } => *radius > 0,
            Self::Polygon { points } => valid_polygon(points),
        }
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Drawing {
    /// One explicitly named, simple orthogonal path. No contact with existing
    /// wires or network markers. Net names can affect connectivity on other pages.
    AddWire {
        /// Ordered integer [x,y] vertices in 10 mil units. Alternate axes at each bend.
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
    /// Connect two witnessed ordinary part terminals on one single-page
    /// schematic. Measured endpoints and first_axis bends may be on half units
    /// (5 mil). New simple net only. No automatic routing or net merges.
    ConnectPins {
        from: Terminal,
        to: Terminal,
        /// New name not already in use, 1–128 ASCII letters, digits, _, +, - or dot.
        net: String,
        /// For a diagonal pair give x (horizontal first) or y (vertical first)
        /// instead of via. Omit both options for a straight path.
        #[serde(skip_serializing_if = "Option::is_none")]
        first_axis: Option<Axis>,
        /// Integer absolute bends [x,y] in 10 mil. Do not repeat the endpoints.
        /// Supply at most 14 bends. Mutually exclusive with first_axis.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[schemars(length(max = 14))]
        via: Vec<Point>,
    },
    /// Create standalone non-electrical page graphics in order. Sequential
    /// commands can stop partially applied. Inspect every confirmed ID.
    AddGraphics {
        #[schemars(length(min = 1, max = 32))]
        items: Vec<NewGraphic>,
    },
    /// Adjust existing labels only. Unspecified options keep their current value.
    /// Preview resolves each attribute ID. A receipt identifies the first parent.
    /// Sequential edits can stop partway. Verify the page before continuing.
    AdjustAnnotations {
        #[schemars(length(min = 1, max = 32))]
        items: Vec<Annotation>,
    },
    /// Edit native page graphics by ID. Coordinates in 10 mil. Keep unrequested styles.
    /// No page frame, grouped graphics, symbols or wires. Native edits can
    /// stop partway. Check confirmed_steps before preparing a new plan.
    UpdateGraphics {
        #[schemars(length(min = 1, max = 32))]
        items: Vec<Graphic>,
    },
    /// Rename the entire isolated wire object by exact ID, including all branches.
    RenameWire { id: String, net: String },
    /// Add 1–8 distinct perpendicular taps to a named two-terminal wire.
    /// Single-page schematic only. One native update retaining the wire ID.
    BranchWire {
        /// Existing wire primitive ID.
        id: String,
        /// Exact existing net name, unique to this wire on the page.
        net: String,
        /// Absolute vertices in 10 mil, from the tap to one unused terminal.
        #[schemars(length(min = 2, max = 16))]
        points: Vec<Point>,
        /// Exact component_id and pin_id of the new contact.
        pin: Anchor,
        /// Optional extra taps on the same original wire, each with points and pin.
        /// The paths must be disjoint and cannot touch an existing bend or joint.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[schemars(length(max = 7))]
        additional_branches: Vec<Branch>,
    },
    /// Extend one free end of a named, isolated orthogonal wire. No branches,
    /// other wire contacts or moving markers. A witnessed same-net port or
    /// flag at the opposite endpoint must remain fixed. Keep the ID and net.
    ExtendWire {
        /// Exact native wire object ID.
        id: String,
        /// Exact existing network name.
        net: String,
        /// Added [x,y] vertices in 10 mil, starting at the current free endpoint.
        /// The final point is the new free end or the one declared terminal.
        #[schemars(length(min = 2, max = 16))]
        points: Vec<Point>,
        /// Required for the only new electrical contact, an ordinary unmarked
        /// pin exactly at the final point. Omit for an open extension.
        #[serde(skip_serializing_if = "Option::is_none")]
        pin: Option<Anchor>,
    },
    /// Move one existing network port or flag along the same named wire,
    /// or turn it in place. Preserve the net, symbol and primitive IDs.
    /// Exact endpoint geometry only. Does not establish cross-page connectivity.
    MoveNetMarker {
        /// Existing marker ID from schematic.page net_markers.
        id: String,
        /// Exact network name on both the marker and the wire.
        net: String,
        /// Unique attached wire object ID on the same page.
        wire_id: String,
        /// New absolute contact X in 10 mil.
        x: i32,
        /// New absolute contact Y in 10 mil.
        y: i32,
        /// Absolute angle in degrees. Preserve the current marker type.
        #[schemars(transform = crate::schema::quarter_turn)]
        rotation: u16,
        /// Exact desired horizontal mirror state.
        mirror: bool,
    },
    /// Replace the full path of an existing named orthogonal wire. Keep both
    /// endpoints, observed pin IDs, corroborated same-name endpoint markers and
    /// the net. No branches, shared endpoints between wires or overlaps.
    RerouteWire {
        /// Exact wire primitive ID on this page.
        id: String,
        /// Exact current explicit net name.
        net: String,
        /// Absolute [x,y] in 10 mil. Either endpoint may come first.
        #[schemars(length(min = 2, max = 16))]
        points: Vec<Point>,
    },
    /// Mark or clear one isolated ordinary part pin. Requires a live writable pin
    /// and a corroborating document marker. Does not alter the pin number.
    SetNoConnect {
        /// Exact parent part primitive ID.
        component_id: String,
        /// Document-local pin ID from schematic.page pins of this component.
        pin_id: String,
        /// Exact displayed pin number from that row, preserving leading zeros.
        number: String,
        /// True adds a no-connect mark. False removes this pin's mark.
        marked: bool,
    },
    /// Explicitly assign existing part references in one single-page schematic.
    /// No prefix changes, occupied destinations or swaps. Check downstream PCB
    /// links before proceeding. An interrupted sequence can leave a partial change.
    RenumberParts {
        #[schemars(length(min = 1, max = 32))]
        items: Vec<Designation>,
    },
    /// Rename all declared isolated wires and matching witnessed markers on a
    /// single-page schematic. No merging or implicit propagation. Sequential
    /// native edits may stop partially applied. Verify the netlist separately.
    RenameNet {
        /// Exact current name. Case-only differences and compound names are unsupported.
        net: String,
        /// Unused name, ASCII letters, digits, underscore, +, - and dot only.
        new_net: String,
        /// Exact IDs of every wire of net on this page, including disconnected runs.
        #[schemars(length(min = 1, max = 32))]
        wire_ids: Vec<String>,
        /// Exact, complete list of old-net port and flag IDs from schematic.page
        /// net_markers. Omit only for an unmarked net. Each marker must have one
        /// uniquely identified free wire end and a writable native handle.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[schemars(length(max = 32))]
        marker_ids: Vec<String>,
    },
    /// Move, rotate or explicitly mirror one wired part. Declare every
    /// touching wire as a separate isolated path. A confirmed marker can stay
    /// at its original opposite endpoint. Native calls are sequential,
    /// so an interrupted edit can leave a partial change. Never replay.
    MoveConnectedPart {
        /// Exact component primitive ID from schematic.page.
        id: String,
        /// New absolute X in 10 mil units.
        x: i32,
        /// New absolute Y in 10 mil units.
        y: i32,
        /// Absolute counterclockwise angle in degrees, 0/90/180/270.
        #[schemars(transform = crate::schema::quarter_turn)]
        rotation: u16,
        /// Absolute horizontal mirror state. Omit to preserve. A change requires
        /// system symbol geometry corroborating every current numbered pin.
        #[serde(skip_serializing_if = "Option::is_none")]
        mirror: Option<bool>,
        /// All incident wire objects in dispatch order. Use schematic.audit
        /// pin_contact evidence. Review before.routes and each pin binding.
        #[schemars(length(min = 1, max = 16))]
        wires: Vec<Route>,
    },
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
    /// Create a power or ground flag on a free endpoint of an isolated named
    /// wire on a single-page schematic. Verify global net effects separately.
    AddNetFlag {
        /// Exact native class sent to createNetFlag. Check the editor's
        /// symbol and component names, IDs, net labels and placement.
        identification: NetFlag,
        /// Existing wire ID. The wire and its explicit NET must agree.
        wire_id: String,
        /// Exact name, 1–128 ASCII letters, digits or _+.-.
        net: String,
        /// Endpoint X in 10 mil.
        x: i32,
        /// Endpoint Y in 10 mil.
        y: i32,
        /// Absolute angle in degrees, default 0.
        #[serde(default)]
        #[schemars(transform = crate::schema::quarter_turn)]
        rotation: u16,
        /// Horizontal mirror state, default false.
        #[serde(default)]
        mirror: bool,
    },
    /// Delete one native flag and its own labels from a single-page schematic.
    /// Verify the attached wire, net and all other page records after deletion.
    RemoveNetFlag {
        /// Exact netflag primitive ID from schematic.page net_markers.
        id: String,
        /// Unique same-net wire where the flag terminates.
        wire_id: String,
        /// Exact existing name, same restrictions as add_net_flag.
        net: String,
    },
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
    /// Delete one standalone unlocked three-point schematic arc by exact primitive ID.
    RemoveArc { id: String },
    /// Delete a whole graphic polygon by exact ID.
    RemovePolygon { id: String },
}

fn exact(text: &str) -> bool {
    !text.is_empty() && text.trim() == text && !text.chars().any(char::is_control)
}

fn orthogonal<T: Copy + Ord>(points: &[[T; 2]]) -> bool {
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

fn valid_text(s: &str) -> bool {
    !s.trim().is_empty() && s.chars().count() <= 512 && !s.contains('\0')
}

fn simple_net(s: &str) -> bool {
    exact(s)
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_+-.".contains(&b))
}

fn reference_prefix(s: &str, placeholder: bool) -> Option<&str> {
    let pos = s.bytes().position(|b| !b.is_ascii_alphabetic())?;
    let (prefix, index) = s.split_at(pos);
    if prefix.is_empty() || prefix.len() > 16 {
        return None;
    }
    if placeholder && index == "?"
        || !index.starts_with('0') && index.len() <= 9 && index.bytes().all(|b| b.is_ascii_digit())
    {
        Some(prefix)
    } else {
        None
    }
}

fn valid_size(size: Option<u16>) -> bool {
    size.is_none_or(|s| (1..=1024).contains(&s))
}

fn valid_arc(a: Point, b: Point, c: Point) -> bool {
    let [x, y] = a.map(i128::from);
    let [u, v] = b.map(i128::from);
    let [s, t] = c.map(i128::from);
    (u - x) * (t - y) != (s - x) * (v - y)
}

fn valid_polygon(points: &[Point]) -> bool {
    (3..=64).contains(&points.len()) && points.windows(2).all(|pair| pair[0] != pair[1])
}

// Only a measured route may contain half units. Keep Drawing::AddWire and all
// user-supplied bends integer-only, including in the request bound to the plan.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProjectedWire {
    kind: String,
    points: Vec<[f64; 2]>,
    pins: [Anchor; 2],
    net: String,
}

impl Drawing {
    /// Check the exact observed path before it enters the plan or checklist.
    /// Pin IDs are placement-local, never library IDs.
    pub(super) fn check_anchors(&self, before: &serde_json::Value) -> bool {
        let Self::ConnectPins {
            from,
            to,
            net,
            via,
            first_axis,
        } = self
        else {
            return true;
        };
        let Ok(ProjectedWire {
            kind,
            points,
            pins,
            net: bound,
        }) = serde_json::from_value(before["wire"].clone())
        else {
            return false;
        };
        if kind != "add_wire"
            || !(2..=16).contains(&points.len())
            || points.iter().flatten().any(|&v| {
                !(f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&v)
                    || (2.0 * v).fract() != 0.0
            })
            || bound != *net
            || !from.binds(&pins[0])
            || !to.binds(&pins[1])
            || before["terminals"]
                .as_array()
                .is_none_or(|rows| rows.len() != 2)
        {
            return false;
        }
        let start = points[0];
        let end = points[points.len() - 1];
        for (i, (terminal, point)) in [(from, start), (to, end)].into_iter().enumerate() {
            let row = &before["terminals"][i];
            if row["pin_id"].as_str() != Some(pins[i].pin_id.as_str())
                || row["component_id"].as_str() != Some(terminal.component_id.as_str())
                || row["number"].as_str() != Some(terminal.number.as_str())
                || row["no_connect"] != false
                || serde_json::from_value::<[f64; 2]>(row["point"].clone()).ok() != Some(point)
            {
                return false;
            }
        }
        // The range and exact half-step checks above guarantee lossless scaling.
        let doubled: Vec<_> = points.iter().map(|p| p.map(|v| (2.0 * v) as i64)).collect();
        orthogonal(&doubled)
            && match first_axis {
                Some(Axis::X) => points.len() == 3 && points[1] == [end[0], start[1]],
                Some(Axis::Y) => points.len() == 3 && points[1] == [start[0], end[1]],
                None => points[1..points.len() - 1]
                    .iter()
                    .copied()
                    .eq(via.iter().map(|p| p.map(f64::from))),
            }
    }

    pub(super) fn group(&self) -> Option<(&str, usize)> {
        match self {
            Self::RenameNet {
                wire_ids,
                marker_ids,
                ..
            } => Some((
                wire_ids.first()?.as_str(),
                wire_ids.len() + marker_ids.len(),
            )),
            Self::RerouteWire { id, .. }
            | Self::ExtendWire { id, .. }
            | Self::BranchWire { id, .. }
            | Self::MoveNetMarker { id, .. } => Some((id, 1)),
            Self::SetNoConnect { component_id, .. } => Some((component_id, 1)),
            Self::RenumberParts { items } => Some((items.first()?.id.as_str(), items.len())),
            Self::MoveConnectedPart { id, wires, .. } => Some((id, wires.len() + 1)),
            Self::AdjustAnnotations { items } => {
                Some((items.first()?.parent_id.as_str(), items.len()))
            }
            Self::UpdateGraphics { items } => Some((items.first()?.id(), items.len())),
            _ => None,
        }
    }

    pub(super) fn validate(&self) -> Result<(), Problem> {
        use Drawing::*;
        let okay = match self {
            ConnectPins {
                from,
                to,
                net,
                first_axis,
                via,
            } => {
                if !from.valid()
                    || !to.valid()
                    || from.component_id == to.component_id
                    || !simple_net(net)
                    || via.len() > 14
                    || first_axis.is_some() && !via.is_empty()
                    || via.len() >= 2 && !orthogonal(via)
                {
                    return Err(invalid(
                        "Choose distinct ordinary part IDs, exact pin numbers and an unused simple net name. Use either first_axis or at most 14 orthogonal bends. For aligned pins omit first_axis.",
                    ));
                }
                true
            }
            AddGraphics { items } => {
                if !(1..=32).contains(&items.len()) || !items.iter().all(NewGraphic::valid) {
                    return Err(invalid(
                        "Create 1 to 32 shapes. Use positive sizes, text with a quarter turn and font size 1 to 1024, three non-collinear arc points, or 3 to 64 polygon vertices.",
                    ));
                }
                true
            }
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
            AdjustAnnotations { items } => {
                if !(1..=32).contains(&items.len())
                    || items.iter().enumerate().any(|(i, item)| {
                        !exact(&item.parent_id)
                            || items[..i]
                                .iter()
                                .any(|p| p.parent_id == item.parent_id && p.key == item.key)
                            || item.x.is_some() != item.y.is_some()
                            || item
                                .rotation
                                .is_some_and(|a| !matches!(a, 0 | 90 | 180 | 270))
                            || item.x.is_none()
                                && item.rotation.is_none()
                                && item.key_visible.is_none()
                                && item.value_visible.is_none()
                    })
                {
                    return Err(invalid(
                        "Supply 1 to 32 distinct parent_id/key pairs. Give x and y together, quarter-turn rotation or explicit label visibility.",
                    ));
                }
                true
            }
            UpdateGraphics { items } => {
                if !(1..=32).contains(&items.len())
                    || items.iter().enumerate().any(|(i, item)| {
                        !exact(item.id())
                            || !item.valid()
                            || items[..i].iter().any(|p| p.id() == item.id())
                    })
                {
                    return Err(invalid(
                        "Use 1 to 32 distinct graphic IDs, exact types, positive dimensions, quarter turns, and valid text or vertices.",
                    ));
                }
                true
            }
            BranchWire {
                id,
                net,
                points,
                pin,
                additional_branches,
            } => {
                let mut taps = std::collections::HashSet::new();
                let mut terminals = std::collections::HashSet::new();
                exact(id)
                    && simple_net(net)
                    && additional_branches.len() <= 7
                    && std::iter::once((points, pin))
                        .chain(
                            additional_branches
                                .iter()
                                .map(|row| (&row.points, &row.pin)),
                        )
                        .all(|(path, anchor)| {
                            exact(&anchor.component_id)
                                && exact(&anchor.pin_id)
                                && anchor.component_id != *id
                                && (2..=16).contains(&path.len())
                                && orthogonal(path)
                                && taps.insert(path[0])
                                && terminals.insert((&anchor.component_id, &anchor.pin_id))
                        })
            }
            ExtendWire {
                id,
                net,
                points,
                pin,
            } => {
                if !(2..=16).contains(&points.len()) || !orthogonal(points) {
                    return Err(invalid(
                        "Use a simple orthogonal extension starting at a free wire endpoint, with 2 to 16 points.",
                    ));
                }
                exact(id)
                    && exact(net)
                    && pin.as_ref().is_none_or(|p| {
                        exact(&p.component_id) && exact(&p.pin_id) && p.component_id != *id
                    })
            }
            MoveNetMarker {
                id,
                net,
                wire_id,
                rotation,
                ..
            } => {
                exact(id)
                    && exact(net)
                    && exact(wire_id)
                    && id != wire_id
                    && matches!(rotation, 0 | 90 | 180 | 270)
            }
            RerouteWire { id, net, points } => {
                if !(2..=16).contains(&points.len()) || !orthogonal(points) {
                    return Err(invalid(
                        "Give a simple orthogonal path with both original endpoints and 2 to 16 vertices.",
                    ));
                }
                exact(id) && exact(net)
            }
            SetNoConnect {
                component_id,
                pin_id,
                number,
                ..
            } => exact(component_id) && exact(pin_id) && exact(number),
            RenumberParts { items } => {
                if !(1..=32).contains(&items.len())
                    || items.iter().enumerate().any(|(i, item)| {
                        let now = reference_prefix(&item.from, true);
                        !exact(&item.id)
                            || now.is_none()
                            || now != reference_prefix(&item.to, false)
                            || items[..i].iter().any(|other| {
                                other.id == item.id || other.to.eq_ignore_ascii_case(&item.to)
                            })
                            || items
                                .iter()
                                .any(|other| other.from.eq_ignore_ascii_case(&item.to))
                    })
                {
                    return Err(invalid(
                        "Use 1 to 32 distinct part IDs, exact current references and unused targets. Keep each 1–16 letter prefix. Give a positive 1–9 digit index without leading zero; only the old index may be '?'.",
                    ));
                }
                true
            }
            RenameWire { id, net } => exact(id) && exact(net),
            RenameNet {
                net,
                new_net,
                wire_ids,
                marker_ids,
            } => {
                if !simple_net(net) || !simple_net(new_net) || net.eq_ignore_ascii_case(new_net) {
                    return Err(invalid(
                        "Give distinct simple net names (1–128 ASCII letters, digits, _, +, - or .); case-only changes are unsupported.",
                    ));
                }
                (1..=32).contains(&wire_ids.len())
                    && marker_ids.len() <= 32
                    && wire_ids
                        .iter()
                        .enumerate()
                        .all(|(i, key)| exact(key) && !wire_ids[..i].contains(key))
                    && marker_ids.iter().enumerate().all(|(i, key)| {
                        exact(key) && !wire_ids.contains(key) && !marker_ids[..i].contains(key)
                    })
            }
            MoveConnectedPart {
                id,
                rotation,
                wires,
                ..
            } => {
                if !matches!(rotation, 0 | 90 | 180 | 270)
                    || !(1..=16).contains(&wires.len())
                    || wires.iter().enumerate().any(|(i, wire)| {
                        !exact(&wire.id)
                            || !exact(&wire.net)
                            || wire.id == *id
                            || wires[..i].iter().any(|w| w.id == wire.id)
                            || !(2..=16).contains(&wire.points.len())
                            || !orthogonal(&wire.points)
                    })
                {
                    return Err(invalid(
                        "Use quarter turns and 1 to 16 distinct wire IDs with exact net names and complete, simple orthogonal routes.",
                    ));
                }
                exact(id)
            }
            AddNetFlag {
                wire_id,
                net,
                rotation,
                ..
            } => exact(wire_id) && simple_net(net) && matches!(rotation, 0 | 90 | 180 | 270),
            RemoveNetFlag { id, wire_id, net } => {
                exact(id) && exact(wire_id) && id != wire_id && simple_net(net)
            }
            AddNetPort { net, .. } => exact(net),
            RemoveWire { id }
            | RemoveRectangle { id }
            | RemoveCircle { id }
            | RemoveArc { id }
            | RemovePolygon { id }
            | RemoveNetPort { id } => exact(id),
            AddRectangle { width, height, .. } if *width == 0 || *height == 0 => {
                return Err(invalid("Use positive width and height."));
            }
            AddCircle { radius: 0, .. } => return Err(invalid("Use a positive radius.")),
            AddPolygon { points } if !valid_polygon(points) => {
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
    fn pin_projection_must_bind_numbers_ids_bends_and_net() {
        let mut call = json!({"kind":"connect_pins","from":{"component_id":"U","number":"01","pin_id":"a"},
            "to":{"component_id":"V","number":"2"},"net":"DIN","first_axis":"x"});
        let wire = json!({"kind":"add_wire","points":[[2,0],[10,0],[10,5]],"net":"DIN","pins":[
            {"component_id":"U","pin_id":"a"},{"component_id":"V","pin_id":"b"}]});
        let before = json!({"wire":wire,"terminals":[
            {"component_id":"U","pin_id":"a","number":"01","no_connect":false,"point":[2,0]},
            {"component_id":"V","pin_id":"b","number":"2","no_connect":false,"point":[10,5]}
        ]});
        let bound = |v: &Value, record: &Value| {
            serde_json::from_value::<Drawing>(v.clone())
                .is_ok_and(|d| d.validate().is_ok() && d.check_anchors(record))
        };
        assert!(bound(&call, &before));
        for (path, value) in [
            ("/terminals/0/number", json!("1")),
            ("/terminals/1/no_connect", json!(true)),
            ("/wire/points/1", json!([2, 5])),
            ("/wire/net", json!("DIN2")),
            ("/wire/pins/0/pin_id", json!("x")),
            ("/terminals/1/point", json!([10, 4])),
        ] {
            let mut bad = before.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(!bound(&call, &bad));
        }
        call["via"] = json!([[10, 0]]);
        assert!(!valid(call.clone()));
        call.as_object_mut().unwrap().remove("first_axis");
        assert!(bound(&call, &before));
        for (path, value) in [
            ("/from/number", json!(1)),
            ("/net", json!("A:B")),
            ("/via", json!([[1, 2], [3, 4]])),
            ("/to/component_id", json!("U")),
            ("/via", json!(vec![[0, 1]; 15])),
        ] {
            let mut bad = call.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(!valid(bad));
        }
    }

    #[test]
    fn half_grid_is_reserved_for_measured_terminals_and_exact_generated_bends() {
        let mut call = json!({"kind":"connect_pins","from":{"component_id":"U","number":"1"},
            "to":{"component_id":"V","number":"2"},"net":"DIN","first_axis":"x"});
        let edit = serde_json::from_value::<Drawing>(call.clone()).unwrap();
        let projected = |x: f64| {
            json!({"wire":{"kind":"add_wire","points":[[-2.5,-0.5],[x,-0.5],[x,7.5]],"net":"DIN","pins":[
                {"component_id":"U","pin_id":"a"},{"component_id":"V","pin_id":"b"}]},"terminals":[
                {"component_id":"U","pin_id":"a","number":"1","no_connect":false,"point":[-2.5,-0.5]},
                {"component_id":"V","pin_id":"b","number":"2","no_connect":false,"point":[x,7.5]}
            ]})
        };
        for x in [698.5, -2147483648.0, 2147483647.0] {
            assert!(edit.check_anchors(&projected(x)));
        }
        for x in [10.25, -2147483648.5, 2147483647.5] {
            assert!(!edit.check_anchors(&projected(x)));
        }
        let mut drift = projected(10.5);
        drift["terminals"][1]["point"][0] = json!(10);
        assert!(!edit.check_anchors(&drift));
        let mut bend = projected(10.5);
        bend["wire"]["points"][1] = json!([-2.5, 7.5]);
        assert!(!edit.check_anchors(&bend));
        assert!(!valid(projected(10.5)["wire"].clone()));
        call.as_object_mut().unwrap().remove("first_axis");
        call["via"] = json!([[10.5, -0.5]]);
        assert!(!valid(call));
    }

    #[test]
    fn new_graphics_are_bounded_non_electrical_and_have_no_assigned_ids() {
        let batch = |items: Value| valid(json!({"kind":"add_graphics","items":items}));
        let circle = json!({"shape":"circle","x":-4,"y":3,"radius":1});
        assert!(batch(
            json!([circle,{"shape":"text","x":0,"y":2,"text":"滤波","rotation":90},
            {"shape":"rectangle","x":0,"y":3,"width":2,"height":7},
            {"shape":"polygon","points":[[0,0],[1,2],[1,3]]}])
        ));
        assert!(!batch(json!([])));
        assert!(!batch(json!(vec![circle.clone(); 33])));
        for v in [
            json!({"shape":"text","x":1,"y":2,"text":" ","rotation":0}),
            json!({"shape":"text","x":1,"y":2,"text":"A","rotation":45}),
            json!({"shape":"polygon","points":[[1,1],[1,1],[1,2]]}),
            json!({"shape":"circle","x":3,"y":1,"radius":1,"id":"x"}),
            json!({"shape":"rectangle","x":0,"y":3,"width":0,"height":7}),
            json!({"shape":"wire","points":[[0,0],[1,0],[1,1]]}),
        ] {
            assert!(!batch(json!([circle, v])));
        }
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
    fn annotation_requests_are_sparse_unique_and_never_change_values() {
        let edit = |items: Value| valid(json!({"kind":"adjust_annotations","items":items}));
        let label = json!({"parent_id":"u","key":"Designator","rotation":0,"value_visible":false});
        assert!(edit(
            json!([label,{"parent_id":"u","key":"Name","x":10,"y":-4}])
        ));
        assert!(edit(
            json!([{"parent_id":"w","key":"NET","key_visible":false}])
        ));
        assert!(!edit(json!([label, label])));
        for extra in [
            json!({"key":"Device"}),
            json!({"value":"R2"}),
            json!({"x":5}),
            json!({"parent_id":" "}),
            json!({"rotation":45}),
        ] {
            let mut changed = label.clone();
            changed
                .as_object_mut()
                .unwrap()
                .extend(extra.as_object().unwrap().clone());
            assert!(!edit(json!([changed])));
        }
        assert!(!edit(json!([{"parent_id":"u","key":"Designator"}])));
    }

    #[test]
    fn graphic_batches_validate_every_item_and_reject_shape_aliases() {
        let edit = |items: Value| valid(json!({"kind":"update_graphics","items":items}));
        let circle = json!({"shape":"circle","id":"c","x":-3,"y":7,"radius":1});
        assert!(edit(json!([circle,
            {"shape":"rectangle","id":"r","x":0,"y":0,"width":4,"height":8},
            {"shape":"polygon","id":"p","points":[[0,0],[1,0],[1,1]]},
            {"shape":"text","id":"t","x":0,"y":0,"rotation":90}
        ])));
        for bad in [
            circle.clone(),
            json!({"shape":"polygon","id":"p","points":[[0,0],[1,0],[1,0]]}),
            json!({"shape":"rectangle","id":"r","x":0,"y":0,"width":4,"height":0}),
            json!({"shape":"wire","id":"w","points":[[0,0],[1,0],[1,1]]}),
            json!({"shape":"text","id":"c","x":0,"y":0,"rotation":0}),
            json!({"shape":"text","id":"t","x":0,"y":0,"rotation":0,"text":" "}),
        ] {
            assert!(!edit(json!([circle, bad])));
        }
        assert!(!edit(json!([])));
    }

    #[test]
    fn wire_extensions_and_marker_transforms_are_explicit_and_separately_typed() {
        let mut edit = json!({"kind":"extend_wire","id":"w","net":"OUT","points":[[2,0],[2,3]]});
        assert!(valid(edit.clone()));
        edit["pin"] = json!({"component_id":"U","pin_id":"u_pin"});
        assert!(valid(edit.clone()));
        edit["pin"]["pin_id"] = json!(" ");
        assert!(!valid(edit));
        for points in [
            json!([[0, 0]]),
            json!([[0, 0], [0, 2], [0, 4]]),
            json!([[0, 0], [1, 1]]),
        ] {
            assert!(!valid(
                json!({"kind":"extend_wire","id":"w","net":"OUT","points":points})
            ));
        }
        let marker = json!({"kind":"move_net_marker","id":"m","wire_id":"w","net":"OUT",
            "x":0,"y":5,"rotation":90,"mirror":false});
        assert!(valid(marker.clone()));
        for (key, value) in [
            ("id", json!("w")),
            ("rotation", json!(45)),
            ("new_net", json!("X")),
            ("net", json!("")),
            ("mirror", json!(0)),
            ("wire_id", Value::Null),
        ] {
            let mut bad = marker.clone();
            bad[key] = value;
            assert!(!valid(bad));
        }
    }

    #[test]
    fn route_edits_and_pin_flags_need_independent_corroborating_fields() {
        let points = json!([[0, 0], [3, 0], [3, -4]]);
        assert!(valid(
            json!({"kind":"reroute_wire","id":"a","net":"IN","points":points})
        ));
        assert!(!valid(
            json!({"kind":"reroute_wire","id":"a","net":"IN","points":[[0,0],[2,2]]})
        ));
        let mut flag = json!({"kind":"set_no_connect","component_id":"u","pin_id":"p","number":"01","marked":false});
        assert!(valid(flag.clone()));
        flag["number"] = json!(1);
        assert!(!valid(flag));
    }

    #[test]
    fn explicit_numbering_never_implicitly_swaps_assigned_references() {
        let batch = |items: Value| valid(json!({"kind":"renumber_parts","items":items}));
        let target = json!({"id":"u","from":"R?","to":"R20"});
        assert!(batch(json!([target,{"id":"v","from":"R?","to":"R21"}])));
        assert!(batch(json!([{"id":"u","from":"LED1","to":"LED7"}])));
        for to in ["R?", "R0", "r20", "R01", " R1", "R1A", "C1", "R9999999999"] {
            assert!(!batch(json!([{"id":"u","from":"R?","to":to}])));
        }
        assert!(!batch(json!([target, target])));
        assert!(!batch(json!([target,{"id":"v","from":"R20","to":"R21"}])));
        assert!(!batch(json!([target,{"id":"v","from":"R2","to":"R20"}])));
    }

    #[test]
    fn rename_declares_all_markers_separately_from_wires_and_counts_both() {
        let change = |markers: Value| {
            json!({"kind":"rename_net","net":"A","new_net":"B",
            "wire_ids":["w","v"],"marker_ids":markers})
        };
        let edit: Drawing = serde_json::from_value(change(json!(["p", "m"]))).unwrap();
        assert!(edit.validate().is_ok());
        assert_eq!(edit.group(), Some(("w", 4)));
        assert!(valid(change(json!([]))));
        for ids in [
            json!(["w"]),
            json!([""]),
            json!(["x", "x"]),
            json!([" y"]),
            json!(["x", "v"]),
            Value::Null,
        ] {
            assert!(!valid(change(ids)));
        }
        let mut movement = json!({"kind":"move_connected_part","id":"c","x":2,"y":1,"rotation":0,
            "wires":[{"id":"w","net":"A","points":[[2,1],[2,8]]}],"mirror":true});
        assert!(valid(movement.clone()));
        movement["mirror"] = json!(1);
        assert!(!valid(movement));
    }

    #[test]
    fn net_edits_bind_all_wire_ids_and_routes_explicitly() {
        let rename = |name: &str, ids: Value| {
            valid(json!({
                "kind":"rename_net","net":"A1","new_net":name,"wire_ids":ids
            }))
        };
        assert!(rename("B2+", json!(["w1", "w2"])));
        for name in ["a1", " A", "V[0]", "A,B", ""] {
            assert!(!rename(name, json!(["w"])));
        }
        for ids in [json!([]), json!(["w", "w"]), json!([" w"])] {
            assert!(!rename("B", ids));
        }
        let route = json!({"id":"w1","net":"A1","points":[[0,0],[0,1],[3,1]]});
        let moving = |angle: u16, routes: Value| {
            valid(json!({
                "kind":"move_connected_part","id":"c","x":2,"y":1,"rotation":angle,"wires":routes
            }))
        };
        assert!(moving(90, json!([route])));
        assert!(!moving(45, json!([route])));
        assert!(!moving(90, json!([route, route])));
        assert!(!moving(0, json!([])));
        assert!(!moving(
            180,
            json!([{"id":"w","net":"A","points":[[0,0],[1,1]]}])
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
            json!({"kind":"remove_net_flag","id":"w","wire_id":"w","net":"N"}),
            json!({"kind":"remove_net_flag","id":"m","wire_id":"","net":"N"}),
            json!({"kind":"remove_net_port","id":" "}),
            json!({"kind":"add_net_port","net":"N","direction":"other","x":0,"y":0}),
        ] {
            assert!(!valid(data));
        }
        assert!(valid(
            json!({"kind":"add_net_port","net":"N","direction":"IN","x":0,"y":0})
        ));
    }

    #[test]
    fn flag_creation_uses_native_classes_and_an_explicit_wire() {
        let mut flag = json!({"kind":"add_net_flag","wire_id":"a","net":"+3.3V","x":0,"y":0});
        for name in ["Power", "Ground", "AnalogGround", "ProtectGround"] {
            flag["identification"] = json!(name);
            assert!(valid(flag.clone()));
        }
        for (key, value) in [
            ("identification", json!("GND")),
            ("rotation", json!(45)),
            ("mirror", json!(1)),
            ("wire_id", json!(" ")),
            ("net", json!("A B")),
        ] {
            let mut bad = flag.clone();
            bad[key] = value;
            assert!(!valid(bad));
        }
        assert!(valid(json!({
            "kind":"remove_net_flag","id":"m","wire_id":"a","net":"GND"
        })));
    }
}
