use super::{Preview, invalid};
use crate::{
    catalog::Problem,
    parts::{library::text, part},
};
use rmcp::schemars;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Value, json};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Side {
    Left,
    Right,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Direction {
    #[default]
    Undefined,
    Input,
    Output,
    Bidirectional,
    Passive,
    Power,
    Ground,
}

impl Direction {
    fn native(self) -> &'static str {
        match self {
            Self::Undefined => "Undefined",
            Self::Input => "IN",
            Self::Output => "OUT",
            Self::Bidirectional => "BI",
            Self::Passive => "Passive",
            Self::Power => "Power",
            Self::Ground => "Ground",
        }
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(transparent)]
struct Mil(f64);

impl Mil {
    fn scaled(self) -> i64 {
        (self.0 * 1000.0).round() as i64
    }

    fn valid(self, min: f64, max: f64) -> bool {
        (min..=max).contains(&self.0) && self.scaled() as f64 / 1000.0 == self.0
    }
}

// Keep integer plans and digests byte-compatible with the original records
// and with JSON.stringify, including negative zero.
impl Serialize for Mil {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0.fract() == 0.0 && self.0.abs() <= 100000.0 {
            serializer.serialize_i64(self.0 as i64)
        } else {
            serializer.serialize_f64(self.0)
        }
    }
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Terminal {
    /// Exact shared pin and pad number. Leading zeroes are significant.
    #[schemars(regex(pattern = "^[A-Za-z0-9_]{1,32}$"))]
    number: String,
    /// Visible pin name.
    #[schemars(length(min = 1, max = 64))]
    name: String,
    side: Side,
    /// Electrical type. Defaults to undefined.
    #[serde(default)]
    direction: Direction,
    /// Pin connection Y relative to the centred symbol, in 10 mil units.
    #[schemars(range(min = -5000, max = 5000))]
    pin_y: i32,
    /// Top copper pad centre X relative to the footprint origin, in mil on a 0.001 mil grid.
    #[schemars(with = "f64", range(min = -100000, max = 100000), extend("multipleOf" = 0.001))]
    pad_x: Mil,
    /// Top copper pad centre Y relative to the footprint origin, in mil on a 0.001 mil grid.
    #[schemars(with = "f64", range(min = -100000, max = 100000), extend("multipleOf" = 0.001))]
    pad_y: Mil,
    /// Rectangular copper width in mil on a 0.001 mil grid.
    #[schemars(with = "f64", range(min = 1, max = 10000), extend("multipleOf" = 0.001))]
    pad_width: Mil,
    /// Rectangular copper height in mil on a 0.001 mil grid.
    #[schemars(with = "f64", range(min = 1, max = 10000), extend("multipleOf" = 0.001))]
    pad_height: Mil,
}

impl Terminal {
    fn valid(&self) -> bool {
        (1..=32).contains(&self.number.len())
            && self
                .number
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_')
            && text(&self.name, 64)
            && self.name.trim() == self.name
            && !self.name.contains('|')
    }

    fn valid_pad(&self) -> bool {
        self.pad_x.valid(-100000.0, 100000.0)
            && self.pad_y.valid(-100000.0, 100000.0)
            && self.pad_width.valid(1.0, 10000.0)
            && self.pad_height.valid(1.0, 10000.0)
    }

    fn touches(&self, other: &Self) -> bool {
        // Compare doubled distances so odd dimensions keep their half-grid edges.
        2 * (self.pad_x.scaled() - other.pad_x.scaled()).abs()
            <= self.pad_width.scaled() + other.pad_width.scaled()
            && 2 * (self.pad_y.scaled() - other.pad_y.scaled()).abs()
                <= self.pad_height.scaled() + other.pad_height.scaled()
    }
}

impl Preview {
    pub(super) fn layout(&self) -> Result<Value, Problem> {
        if self.library_id != "project"
            || !text(&self.project, 256)
            || !text(&self.project_id, 128)
            || !text(&self.page_id, 128)
        {
            return Err(invalid(
                "Select the exact open project, its active schematic page and the current 'project' library.",
            ));
        }
        if !text(&self.name, 64)
            || self.name.trim() != self.name
            || self.name.ends_with('.')
            || self
                .name
                .contains(['\\', '/', ':', '*', '?', '"', '<', '>', '|'])
            || !self.designator.strip_suffix('?').is_some_and(|s| {
                (1..=8).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_uppercase())
            })
            || self
                .supplier_part
                .as_deref()
                .is_some_and(|s| s.len() > 32 || !part(s))
        {
            return Err(invalid(
                "Choose a clean unique name, a designator template such as U? and, only when known, the exact C-number.",
            ));
        }
        if !(2..=10000).contains(&self.body_width)
            || self.body_width % 2 != 0
            || !(2..=10000).contains(&self.body_height)
            || self.body_height % 2 != 0
            || !(1..=10000).contains(&self.pin_length)
            || !(1..=128).contains(&self.terminals.len())
        {
            return Err(invalid(
                "Use even positive symbol body dimensions through 10000, pin length 1 to 10000, and 1 to 128 terminals.",
            ));
        }
        let mut numbers = BTreeSet::new();
        let mut points = BTreeSet::new();
        let mut rows = Vec::new();
        let reach = self.body_width / 2 + self.pin_length;
        for (index, t) in self.terminals.iter().enumerate() {
            // Native geometry describes the outward facing pin, the source
            // record describes the segment drawn inward from its contact.
            let (x, rotation) = match t.side {
                Side::Left => (-reach, 180),
                Side::Right => (reach, 0),
            };
            if !t.valid()
                || !numbers.insert(t.number.to_ascii_uppercase())
                || !points.insert((x, t.pin_y))
                || t.pin_y.unsigned_abs() >= (self.body_height / 2) as u32
            {
                return Err(invalid(
                    "Each terminal needs a unique alphanumeric or underscore number, a readable name and a distinct pin inside its side.",
                ));
            }
            if !t.valid_pad() {
                return Err(invalid(
                    "Use the exact 0.001 mil grid for pad centers within ±100000 mil and widths and heights from 1 through 10000 mil.",
                ));
            }
            if self.terminals[..index].iter().any(|other| t.touches(other)) {
                return Err(invalid(
                    "The rectangular top copper pads must not touch or overlap.",
                ));
            }
            rows.push(
                json!({"number":t.number,"name":t.name,"direction":t.direction.native(),
                "pin_x":x,"pin_y":t.pin_y,"pin_rotation":rotation,"length":self.pin_length,
                "pad_x":t.pad_x,"pad_y":t.pad_y,"pad_width":t.pad_width,"pad_height":t.pad_height}),
            );
        }
        Ok(Value::Array(rows))
    }
}
