//! Local symbol and top-copper geometry only. No editor target or plan.
use super::{Action, Outcome, Preview, Problem, invalid};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Pattern {
    DualWrap,
    DualPairs,
    Quad,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(transform = constraints)]
pub struct LibraryPattern {
    /// Top view, starting upper left. dual_wrap goes down the left then up the right.
    /// dual_pairs numbers odd left and even right, top down. quad runs left, bottom,
    /// right, top counterclockwise, with equal pad counts on all four sides.
    pattern: Pattern,
    /// Per side: dual 1–64, quad 1–32. Reduce the maximum by one with an EP.
    #[schemars(range(min = 1, max = 64))]
    pins_per_side: u8,
    /// Same-edge centre pitch. All mm fields are positive decimal strings, at most six fractional digits.
    pitch_mm: String,
    /// Horizontal centre distance between the left and right pad columns, mm.
    gap_x_mm: String,
    /// Vertical centre distance between the top and bottom rows, mm. Required only for quad; omit for dual rows.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String")]
    gap_y_mm: Option<String>,
    /// Pad dimension in mm along X for dual rows, radial length for quad.
    pad_length_mm: String,
    /// Pad dimension in mm along the row, Y for dual rows.
    pad_width_mm: String,
    /// Optional centre EP width along X, mm. Supply together with ep_height_mm.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String")]
    ep_width_mm: Option<String>,
    /// Optional centre EP height along Y, mm. Adds one separate EP pin; no assumed ground connection.
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String")]
    ep_height_mm: Option<String>,
}

fn constraints(schema: &mut schemars::Schema) {
    if let Some(fields) = schema.get_mut("properties").and_then(Value::as_object_mut) {
        for (key, spec) in fields {
            if key.ends_with("_mm") {
                spec["not"] = json!({"pattern":r"^[0.]+$"});
                spec["pattern"] = json!(r"^(?:[0-9]{1,4}(?:\.[0-9]{1,6})?|\.[0-9]{1,6})$");
            }
        }
    }
    schema.insert(
        "if".into(),
        json!({"properties":{"pattern":{"const":"quad"}}}),
    );
    schema.insert(
        "then".into(),
        json!({"required":["gap_y_mm"],"properties":{"pins_per_side":{"maximum":32}}}),
    );
    schema.insert("else".into(), json!({"not":{"required":["gap_y_mm"]}}));
    schema.insert(
        "allOf".into(),
        json!([{
            "if":{"required":["ep_width_mm"]},
            "then":{
                "if":{"properties":{"pattern":{"const":"quad"}}},
                "then":{"properties":{"pins_per_side":{"maximum":31}}},
                "else":{"properties":{"pins_per_side":{"maximum":63}}}
            }
        }]),
    );
    schema.insert(
        "dependentRequired".into(),
        json!({
            "ep_width_mm":["ep_height_mm"],"ep_height_mm":["ep_width_mm"]
        }),
    );
}

// Omitted optional fields are distinct from an explicit null.
fn present<'de, D: serde::Deserializer<'de>>(de: D) -> Result<Option<String>, D::Error> {
    String::deserialize(de).map(Some)
}

fn nanometres(raw: &str) -> Result<i64, Problem> {
    let bad = invalid(
        "Use positive mm strings with up to four integer digits and six fractional digits.",
    );
    let (whole, fraction) = match raw.split_once('.') {
        None => (raw, ""),
        Some((_, "")) => return Err(bad),
        Some(pair) => pair,
    };
    if whole.len() > 4
        || fraction.len() > 6
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|c| c.is_ascii_digit())
    {
        return Err(bad);
    }
    let value = format!("{whole}{fraction:0<6}")
        .parse::<i64>()
        .map_err(|_| bad)?;
    if value == 0 {
        return Err(bad);
    }
    Ok(value)
}

// One 0.001 mil tick is 25.4 nm. Quantize each absolute offset directly,
// using signed half-steps so even rows stay symmetric and ties round out.
fn ticks(nm: i64, half_steps: i32) -> i64 {
    let steps = i64::from(half_steps);
    steps.signum() * ((nm * steps.abs() * 5 + 127) / 254)
}

fn terminal(number: String, name: String, left: bool, level: i32, pad: [i64; 4]) -> Value {
    let [x, y, width, height] = pad.map(|t| t as f64 / 1000.0);
    json!({
        "number":number,"name":name,"side":if left {"left"} else {"right"},
        "pin_y":level*10,"pad_x":x,"pad_y":y,"pad_width":width,"pad_height":height
    })
}

impl LibraryPattern {
    fn layout(&self) -> Outcome {
        let quad = matches!(self.pattern, Pattern::Quad);
        let ep = match (&self.ep_width_mm, &self.ep_height_mm) {
            (None, None) => None,
            (Some(w), Some(h)) => Some([0, 0, ticks(nanometres(w)?, 2), ticks(nanometres(h)?, 2)]),
            _ => return Err(invalid("Supply both EP dimensions or omit both.")),
        };
        let n = i32::from(self.pins_per_side);
        let count = n * if quad { 4 } else { 2 };
        let exposed = if ep.is_some() { 1 } else { 0 };
        if n == 0 || count + exposed > 128 {
            return Err(invalid(
                "Use at least one pin on each side and at most 128 terminals including EP.",
            ));
        }
        let pitch = nanometres(&self.pitch_mm)?;
        let x = ticks(nanometres(&self.gap_x_mm)?, 1);
        let y = match (quad, self.gap_y_mm.as_deref()) {
            (true, Some(s)) => ticks(nanometres(s)?, 1),
            (false, None) => 0,
            _ => {
                return Err(invalid(
                    "Supply gap_y_mm only for quad. Omit it for both dual layouts.",
                ));
            }
        };
        if quad && x.min(y) <= ticks(pitch, n - 1) {
            return Err(invalid(
                "Both quad centre gaps must exceed the span of the same-edge pad centres.",
            ));
        }
        let length = ticks(nanometres(&self.pad_length_mm)?, 2);
        let width = ticks(nanometres(&self.pad_width_mm)?, 2);
        let half = count / 2;
        let mut pins = Vec::with_capacity((count + exposed) as usize);
        for i in 0..count {
            let (left, row) = if matches!(self.pattern, Pattern::DualPairs) {
                (i % 2 == 0, i / 2)
            } else {
                (i < half, if i < half { i } else { count - 1 - i })
            };
            let pad = if quad {
                // Top view: left down, bottom right, right up, top left.
                // All rectangles remain axis aligned; swap X/Y on horizontal rows.
                let d = ticks(pitch, n - 1 - 2 * (i % n));
                match i / n {
                    0 => [-x, d, length, width],
                    1 => [-d, -y, width, length],
                    2 => [x, -d, length, width],
                    _ => [d, y, width, length],
                }
            } else {
                let d = ticks(pitch, n - 1 - 2 * row);
                [if left { -x } else { x }, d, length, width]
            };
            let number = i + 1;
            pins.push(terminal(
                number.to_string(),
                format!("P{number}"),
                left,
                half - 1 - 2 * row,
                pad,
            ));
        }
        if let Some(pad) = ep {
            pins.push(terminal("EP".into(), "EP".into(), false, -(half + 1), pad));
        }
        // Use the actual preview decoder and copper/contact rules. Local markers
        // only satisfy the identity fields of that pure check; never serialize the
        // envelope, dispatch an action, or derive a plan from it.
        let extent = (half - 1 + 2 * exposed) * 10;
        let design = Preview {
            project: "local".into(),
            project_id: "local".into(),
            page_id: "local".into(),
            window_id: None,
            library_id: "project".into(),
            name: "local".into(),
            designator: if matches!(self.pattern, Pattern::DualPairs) {
                "J?"
            } else {
                "U?"
            }
            .into(),
            body_width: 60,
            body_height: 2 * (extent + 20),
            pin_length: 20,
            terminals: serde_json::from_value(Value::Array(pins))
                .map_err(|_| invalid("Invalid generated terminal geometry."))?,
            supplier_part: None,
            continue_plan_id: None,
        };
        design.layout()?;
        Ok(json!({
            "pattern":self.pattern, "terminal_count":design.terminals.len(),
            "units":{"input":"mm","symbol":"10 mil","footprint":"mil","pad_grid_mil":0.001},
            "design":{"library_id":design.library_id,"designator":design.designator,
                "body_width":design.body_width, "body_height":design.body_height,
                "pin_length":design.pin_length,"terminals":design.terminals},
            "applied":false,"saved":false,"scope":"local_geometry_only"
        }))
    }
}

impl Action for LibraryPattern {
    async fn run(self) -> Outcome {
        self.layout()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn quad() -> Value {
        json!({
            "pattern":"quad","pins_per_side":4,"pitch_mm":".5",
            "gap_x_mm":"4","gap_y_mm":"4.5","pad_length_mm":"0.8",
            "pad_width_mm":"0.25","ep_width_mm":"2.4","ep_height_mm":"2.4"
        })
    }

    fn dual(pattern: &str) -> Value {
        json!({
            "pattern":pattern,"pins_per_side":3,"pitch_mm":"1.27",
            "gap_x_mm":"2.54","pad_length_mm":"1.6","pad_width_mm":".3"
        })
    }

    fn layout(input: Value) -> Outcome {
        serde_json::from_value::<LibraryPattern>(input)
            .unwrap()
            .layout()
    }

    #[test]
    fn quad_with_ep_returns_reusable_geometry_only() {
        let out = layout(quad()).unwrap();
        assert_eq!(out["terminal_count"], 17);
        assert_eq!(out["scope"], "local_geometry_only");
        assert_eq!(out["applied"].as_bool(), Some(false));
        assert_eq!(out["saved"].as_bool(), Some(false));
        assert!(out.get("plan_id").is_none());
        let mut design = out["design"].clone();
        assert_eq!(design.as_object().unwrap().len(), 6);
        assert_eq!(design["designator"], "U?");
        assert_eq!(design["body_height"], 220);
        let pins = &design["terminals"];
        for (i, x, y) in [
            (0_usize, -78.74, 29.528),
            (1, -78.74, 9.843),
            (3, -78.74, -29.528),
            (4, -29.528, -88.583),
            (7, 29.528, -88.583),
            (8, 78.74, -29.528),
            (11, 78.74, 29.528),
            (12, 29.528, 88.583),
            (15, -29.528, 88.583),
        ] {
            assert_eq!(pins[i]["pad_x"].as_f64(), Some(x));
            assert_eq!(pins[i]["pad_y"].as_f64(), Some(y));
        }
        assert_eq!(pins[0]["pad_width"], 31.496);
        assert_eq!(pins[4]["pad_width"], 9.843);
        assert_eq!(pins[4]["pad_height"], 31.496);
        assert_eq!(
            pins[16],
            json!({"number":"EP","name":"EP","direction":"undefined",
            "side":"right","pin_y":-90,"pad_x":0,"pad_y":0,"pad_width":94.488,"pad_height":94.488})
        );
        for field in ["project", "project_id", "page_id", "name"] {
            assert!(design.get(field).is_none());
            design[field] = json!("Example");
        }
        let preview: Preview = serde_json::from_value(design).unwrap();
        assert_eq!(preview.layout().unwrap()[16]["direction"], "Undefined");
        assert!(preview.continue_plan_id.is_none());
    }

    #[test]
    fn dual_wrap_and_pairs_follow_the_same_pin_and_pad_order() {
        for (mode, prefix, centres) in [
            (
                "dual_wrap",
                "U?",
                [
                    (-50, 50),
                    (-50, 0),
                    (-50, -50),
                    (50, -50),
                    (50, 0),
                    (50, 50),
                ],
            ),
            (
                "dual_pairs",
                "J?",
                [
                    (-50, 50),
                    (50, 50),
                    (-50, 0),
                    (50, 0),
                    (-50, -50),
                    (50, -50),
                ],
            ),
        ] {
            let design = &layout(dual(mode)).unwrap()["design"];
            assert_eq!(design["body_height"], 80);
            assert_eq!(design["designator"], prefix);
            for (i, (x, y)) in centres.into_iter().enumerate() {
                let pin = &design["terminals"][i];
                assert_eq!(pin["number"], (i + 1).to_string());
                assert_eq!(pin["pad_x"], x);
                assert_eq!(pin["pad_y"], y);
                assert_eq!(pin["side"], if x < 0 { "left" } else { "right" });
                // The symbol has a fixed, independent 20-unit step (10 mil
                // per unit). Changing the SMD pitch must never scale it.
                let pin_y = match mode {
                    "dual_pairs" => [20, 20, 0, 0, -20, -20],
                    _ => [20, 0, -20, -20, 0, 20],
                };
                assert_eq!(pin["pin_y"], pin_y[i]);
            }
        }
    }

    #[test]
    fn strict_decimal_and_pattern_parameters() {
        for bad in [
            "",
            "0",
            "0.0",
            "0.",
            "1.",
            "1.0000001",
            "10000",
            "-1",
            "+.5",
            "1e1",
            " 1",
            "２",
        ] {
            assert!(nanometres(bad).is_err());
        }
        assert_eq!(nanometres(".000001").unwrap(), 1);
        assert_eq!(nanometres("9999.999999").unwrap(), 9_999_999_999);
        assert_eq!(ticks(25_527, 1), 503);
        assert_eq!(ticks(25_527, -1), -503);
        for (key, v) in [
            ("pitch_mm", json!(0.5)),
            ("ep_width_mm", Value::Null),
            ("gap_y_mm", Value::Null),
            ("pins_per_side", json!(1.5)),
            ("pattern", json!("dual")),
            ("continue_plan_id", json!("x")),
        ] {
            let mut input = quad();
            input[key] = v;
            assert!(serde_json::from_value::<LibraryPattern>(input).is_err());
        }
        for key in ["gap_y_mm", "ep_width_mm", "ep_height_mm"] {
            let mut input = quad();
            input.as_object_mut().unwrap().remove(key);
            assert!(layout(input).is_err());
        }
        let mut input = dual("dual_pairs");
        input["gap_y_mm"] = json!("2");
        assert!(layout(input).is_err());
    }

    #[test]
    fn pin_budget_includes_the_centre_pad() {
        for (mut input, max) in [(quad(), 32), (dual("dual_wrap"), 64)] {
            input["pins_per_side"] = json!(0);
            assert!(layout(input.clone()).is_err());
            input["gap_x_mm"] = json!("20");
            if input.get("gap_y_mm").is_some() {
                input["gap_y_mm"] = json!("20");
            }
            input["ep_width_mm"] = json!("2");
            input["ep_height_mm"] = json!("2");
            input["pins_per_side"] = json!(max - 1);
            assert!(layout(input.clone()).is_ok());
            input["pins_per_side"] = json!(max);
            assert!(layout(input.clone()).is_err());
            input.as_object_mut().unwrap().remove("ep_width_mm");
            input.as_object_mut().unwrap().remove("ep_height_mm");
            assert_eq!(layout(input.clone()).unwrap()["terminal_count"], 128);
            input["pins_per_side"] = json!(max + 1);
            assert!(layout(input).is_err());
        }
    }

    #[test]
    fn compare_contacts_after_rounding_and_enforce_preview_limits() {
        let mut input = quad();
        input["ep_width_mm"] = json!("3.2");
        assert!(layout(input).is_err());
        let mut corner = json!({
            "pattern":"quad","pins_per_side":4,"pitch_mm":"0.508","gap_x_mm":"2.54",
            "gap_y_mm":"2.54","pad_length_mm":"0.762","pad_width_mm":"0.254"
        });
        // Adjacent rectangular pads touch at a corner even after a sub-grid increase.
        corner["gap_x_mm"] = json!("2.54002");
        assert!(layout(corner.clone()).is_err());
        corner["gap_x_mm"] = json!("2.54005");
        assert!(layout(corner).is_ok());
        for (key, value) in [
            ("pitch_mm", ".1"),
            ("gap_x_mm", "6000"),
            ("pad_width_mm", ".01"),
            ("pad_length_mm", "255"),
        ] {
            let mut input = dual("dual_pairs");
            input[key] = json!(value);
            assert!(layout(input).is_err());
        }
    }
}
