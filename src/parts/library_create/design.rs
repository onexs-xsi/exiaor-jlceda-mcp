use super::{Preview, invalid};
use crate::{
    catalog::Problem,
    parts::{library::text, part},
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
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
    /// Top copper rectangular pad centre X, in mil relative to the footprint origin.
    #[schemars(range(min = -100000, max = 100000))]
    pad_x: i32,
    /// Top copper rectangular pad centre Y, in mil relative to the footprint origin.
    #[schemars(range(min = -100000, max = 100000))]
    pad_y: i32,
    /// Rectangular copper width in mil.
    #[schemars(range(min = 1, max = 10000))]
    pad_width: i32,
    /// Rectangular copper height in mil.
    #[schemars(range(min = 1, max = 10000))]
    pad_height: i32,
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
            && (-100000..=100000).contains(&self.pad_x)
            && (-100000..=100000).contains(&self.pad_y)
            && (1..=10000).contains(&self.pad_width)
            && (1..=10000).contains(&self.pad_height)
    }

    fn touches(&self, other: &Self) -> bool {
        2 * self.pad_x.abs_diff(other.pad_x) <= (self.pad_width + other.pad_width) as u32
            && 2 * self.pad_y.abs_diff(other.pad_y) <= (self.pad_height + other.pad_height) as u32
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
                    "Each terminal needs a unique alphanumeric or underscore number, a readable name, a distinct pin inside its side and bounded pad dimensions.",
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
