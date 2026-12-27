use super::{Point, copper, schemars};
use crate::{catalog::Problem, editor::INVALID_REPLY};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

pub(super) const SCOPE: &str = "Bounded orthogonal search on selected signal layers with regular through vias. Via envelopes and clearance checks include other observed layers. A single corroborated straight-sided outline is required. Each candidate is checked again by pcb.route. No edits, native DRC, manufacturing or connectivity certification.";

#[derive(Clone, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Options {
    /// Two to four distinct allowed signal layer IDs, including the starting and ending layers.
    #[schemars(length(min = 2, max = 4))]
    pub(super) signal_layers: Vec<u32>,
    /// Exact observed signal layer of the destination pad. May equal the starting layer.
    pub(super) end_layer: u32,
    /// Finished nominal outer diameter of each proposed regular through via, in mil.
    pub(super) via_diameter_mil: f64,
    /// Requested drill diameter, positive and smaller than via_diameter_mil, in mil.
    pub(super) via_hole_diameter_mil: f64,
    /// Maximum number of through vias allowed in one candidate. A same-layer solution may use zero.
    #[schemars(range(min = 1, max = 4))]
    pub(super) max_vias: u8,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Vertex {
    x: f64,
    y: f64,
    layer: u32,
}
impl Vertex {
    fn at(&self) -> Point {
        Point {
            x: self.x,
            y: self.y,
        }
    }
}

impl Options {
    pub(super) fn valid(&self, layer: u32) -> bool {
        let enabled: BTreeSet<u32> = self.signal_layers.iter().copied().collect();
        (2..=4).contains(&enabled.len())
            && self.signal_layers.len() == enabled.len()
            && enabled.contains(&layer)
            && enabled.contains(&self.end_layer)
            && enabled.into_iter().all(copper)
            && self.via_diameter_mil.is_finite()
            && self.via_hole_diameter_mil.is_finite()
            && self.via_hole_diameter_mil > 0.
            && self.via_diameter_mil > self.via_hole_diameter_mil
            && (1..=4).contains(&self.max_vias)
    }
    pub(super) fn path(
        &self,
        raw: &Value,
        layer: u32,
        start: Point,
        end: Point,
    ) -> Result<(Vec<Point>, Vec<Value>), Problem> {
        let values = raw["vertices"]
            .as_array()
            .filter(|v| (2..=33).contains(&v.len()))
            .ok_or(INVALID_REPLY)?;
        let vertices: Vec<Vertex> = values
            .iter()
            .cloned()
            .map(serde_json::from_value)
            .collect::<Result<_, _>>()
            .map_err(|_| INVALID_REPLY)?;
        let (first, last) = (&vertices[0], vertices.last().unwrap());
        if first.at() != start
            || last.at() != end
            || first.layer != layer
            || last.layer != self.end_layer
            || raw.get("points") != Some(&Value::Null)
        {
            return Err(INVALID_REPLY);
        }
        let mut actions = Vec::new();
        let mut vias = Vec::new();
        for (i, v) in vertices.iter().enumerate() {
            if !v.at().finite()
                || !self.signal_layers.contains(&v.layer)
                || vertices[..i]
                    .iter()
                    .any(|p| p.layer == v.layer && p.at() == v.at())
            {
                return Err(INVALID_REPLY);
            }
            if i == 0 {
                continue;
            }
            let prev = &vertices[i - 1];
            if v.layer == prev.layer {
                if (v.x == prev.x) == (v.y == prev.y) {
                    return Err(INVALID_REPLY);
                }
                if i >= 2 {
                    let earlier = &vertices[i - 2];
                    if earlier.layer == v.layer
                        && ((v.x == prev.x && v.x == earlier.x)
                            || (v.y == prev.y && v.y == earlier.y))
                    {
                        return Err(INVALID_REPLY);
                    }
                }
                actions.push(json!({"kind":"track","to":v.at()}));
            } else {
                if prev.at() != v.at() || v.at() == start || v.at() == end || vias.contains(&v.at())
                {
                    return Err(INVALID_REPLY);
                }
                vias.push(v.at());
                actions.push(json!({"kind":"via","to_layer":v.layer,
                    "diameter":self.via_diameter_mil,"hole_diameter":self.via_hole_diameter_mil}));
            }
        }
        if vias.len() > usize::from(self.max_vias)
            || raw["planning"]["vias_used"].as_u64() != Some(vias.len() as u64)
        {
            return Err(INVALID_REPLY);
        }
        Ok((vertices.iter().map(Vertex::at).collect(), actions))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn config() -> Options {
        Options {
            signal_layers: vec![1, 2],
            end_layer: 2,
            via_diameter_mil: 16.,
            via_hole_diameter_mil: 8.,
            max_vias: 1,
        }
    }
    fn candidate() -> Value {
        json!({"points":null,"planning":{"vias_used":1},"vertices":[
        {"x":10.,"y":20.,"layer":1},{"x":30.,"y":20.,"layer":1},
        {"x":30.,"y":20.,"layer":2},{"x":50.,"y":20.,"layer":2}]})
    }
    #[test]
    fn native_coordinates_and_layer_transitions_are_bound_to_the_route_schema() {
        let (a, b) = (Point { x: 10., y: 20. }, Point { x: 50., y: 20. });
        let c = config();
        assert!(c.valid(1));
        let raw = candidate();
        let (points, actions) = c.path(&raw, 1, a, b).unwrap();
        assert_eq!(points[1], points[2]);
        assert_eq!(actions,json!([{"kind":"track","to":{"x":30.,"y":20.}},
            {"kind":"via","to_layer":2,"diameter":16.,"hole_diameter":8.},{"kind":"track","to":{"x":50.,"y":20.}}]).as_array().unwrap().clone());
        for (ptr, value) in [
            ("/vertices/1/y", json!(21.)),
            ("/vertices/2/x", json!(31.)),
            ("/vertices/2/layer", json!(15)),
            ("/vertices/3/layer", json!(1)),
            ("/planning/vias_used", json!(0)),
        ] {
            let mut r = raw.clone();
            *r.pointer_mut(ptr).unwrap() = value;
            assert!(c.path(&r, 1, a, b).is_err());
        }
        for invalid in [
            Options {
                signal_layers: vec![1, 1, 2],
                ..config()
            },
            Options {
                end_layer: 3,
                ..config()
            },
            Options {
                max_vias: 5,
                ..config()
            },
            Options {
                via_hole_diameter_mil: 16.,
                ..config()
            },
        ] {
            assert!(!invalid.valid(1));
        }
    }
}
