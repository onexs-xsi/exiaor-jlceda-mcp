//! Side-by-side observations of two exact system candidates, without placement.
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    Action, INVALID_REPLY, Outcome, Paging, Problem, editor,
    instance::Terminals,
    invalid,
    library::{Libraries, identifier, text},
    quantity::{self, Range},
};

const SCRIPT: &str = concat!(
    include_str!("../editor/parts_fields.js"),
    "\n",
    include_str!("../editor/parts_public.js"),
    "\n",
    include_str!("../editor/parts_candidates.js"),
    "\n",
    include_str!("../editor/parts_compare.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Candidate {
    /// Exact system-library device UUID returned by parts.search or parts.asset.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    pub(super) device_id: String,
    /// Required LCSC supplier code, checked against the exact device. Lowercase c is accepted.
    #[schemars(regex(pattern = "^[Cc][0-9]+$"), length(max = 128))]
    pub(super) expected_part: String,
    /// Select an explicit unit when checking pins of a multi-unit symbol. Omit to inspect available units.
    #[schemars(length(min = 1, max = 160))]
    pub(super) sub_part: Option<String>,
}

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Counts, identity, geometry availability, selected units and restricted library-declared links.
    #[default]
    Summary,
    /// Only requested scalar fields. Compare compatible labelled decimals using the units supported by parts.search.
    Specs,
    /// One row per distinct number. Only unique IDs and numbers allow local field comparison.
    Terminals,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Compare {
    #[serde(flatten)]
    target: Libraries,
    left: Candidate,
    right: Candidate,
    /// Up to 12 distinct case-sensitive device attribute keys. Omit model payload, URL and credential fields.
    #[serde(default)]
    #[schemars(length(max = 12))]
    attributes: Vec<String>,
    #[serde(default)]
    view: View,
    #[serde(flatten)]
    paging: Paging,
}

impl Candidate {
    pub(super) fn validate(&mut self) -> Result<(), Problem> {
        self.expected_part.make_ascii_uppercase();
        if !identifier(&self.device_id)
            || !super::part(&self.expected_part)
            || self.expected_part.len() > 128
            || self.sub_part.as_deref().is_some_and(|s| !text(s, 160))
        {
            return Err(invalid(
                "Each candidate requires an exact device_id and expected_part (C followed by digits). Supply a nonblank sub_part when selecting a unit.",
            ));
        }
        Ok(())
    }

    fn verify(&self, data: &Value) -> Result<(), Problem> {
        let d = &data["details"];
        if d["device_id"] != self.device_id
            || d["part"] != self.expected_part
            || self
                .sub_part
                .as_deref()
                .is_some_and(|name| d["selected_sub_part"] != name)
            || d["datasheet"]["content_read"] != false
        {
            return Err(INVALID_REPLY);
        }
        for (key, geometry) in [("symbol", "pins"), ("footprint", "pads")] {
            let status = d[key]["status"].as_str().ok_or(INVALID_REPLY)?;
            if (status == "present") != data[geometry].is_array()
                || (status == "present" && !d[key]["id"].as_str().is_some_and(identifier))
            {
                return Err(INVALID_REPLY);
            }
        }
        Ok(())
    }
}

pub(super) fn supported_key(key: &str) -> bool {
    if !text(key, 128) || key.trim() != key {
        return false;
    }
    let norm = key.to_ascii_lowercase().replace([' ', '_', '-'], "");
    ![
        "password",
        "secret",
        "token",
        "cookie",
        "authorization",
        "apikey",
        "datasheet",
        "3dmodel",
        "url",
        "密码",
        "密钥",
        "令牌",
    ]
    .iter()
    .any(|word| norm.contains(*word))
}

fn bounds(range: Range) -> Value {
    json!({"unit":range.unit,"low":quantity::decimal(range.low),"high":quantity::decimal(range.high)})
}

pub(super) fn scalar<'a>(key: &str, r: &'a Value) -> Result<&'a Value, Problem> {
    let v = &r["value"];
    if r["key"] != key
        || !match r["status"].as_str() {
            Some("present") => {
                v.is_number() || v.is_boolean() || v.as_str().is_some_and(|s| text(s, 160))
            }
            Some("not_reported" | "omitted") => v.is_null(),
            _ => false,
        }
    {
        return Err(INVALID_REPLY);
    }
    Ok(v)
}

fn spec(key: &str, a: &Value, b: &Value) -> Result<Value, Problem> {
    let (l, r) = (scalar(key, a)?, scalar(key, b)?);
    let x = l.as_str().and_then(quantity::parse);
    let y = r.as_str().and_then(quantity::parse);
    let status = match (x, y) {
        _ if l.is_null() || r.is_null() => "unavailable",
        (Some(x), Some(y)) if x.unit != y.unit => "different_dimension",
        (Some(x), Some(y)) if x == y => "same_quantity",
        (Some(_), Some(_)) => "different_quantity",
        _ if l == r => "same_reported_value",
        _ => "different_reported_value",
    };
    Ok(
        json!({"key":key,"left":l,"right":r,"left_status":a["status"],"right_status":b["status"],
        "left_range":x.map(bounds),"right_range":y.map(bounds),"status":status}),
    )
}

fn pair(left: &Terminals<'_>, right: &Terminals<'_>, n: &str, pad: bool) -> Value {
    let counts = (left.count(n), right.count(n));
    let (l, r) = (left.unique(n), right.unique(n));
    let mut changed = Vec::new();
    let mut unknown = Vec::new();
    let status = match counts {
        (None, _) | (_, None) => "unavailable",
        _ if left.invalid > 0 || right.invalid > 0 => "invalid_numbers",
        (Some(0), Some(0)) => "no_entries",
        (Some(2..), _) | (_, Some(2..)) => "multiple",
        (Some(0), _) => "right_only",
        (_, Some(0)) => "left_only",
        _ => {
            if let (Some(a), Some(b)) = (l, r) {
                let keys: &[&str] = if pad {
                    &[
                        "x",
                        "y",
                        "rotation",
                        "width",
                        "height",
                        "shape",
                        "type",
                        "plated",
                        "layers",
                        "hole_diameter",
                    ]
                } else {
                    &["x", "y", "rotation", "length", "name", "direction"]
                };
                for &key in keys {
                    if key == "hole_diameter" && a[key].is_null() && b[key].is_null() {
                        continue;
                    }
                    if a[key].is_null() || b[key].is_null() {
                        unknown.push(key);
                    } else if a[key] != b[key] {
                        changed.push(key);
                    }
                }
                if !changed.is_empty() {
                    "different"
                } else if unknown.is_empty() {
                    "same_fields"
                } else {
                    "incomplete"
                }
            } else {
                "ambiguous_id"
            }
        }
    };
    json!({"status":status,"left_count":counts.0,"right_count":counts.1,"left":l,"right":r,
        "different_fields":changed,"unavailable_fields":unknown})
}

fn tally(rows: &[Value]) -> Result<Value, Problem> {
    let mut states = BTreeMap::new();
    for row in rows {
        *states
            .entry(row["status"].as_str().ok_or(INVALID_REPLY)?)
            .or_insert(0usize) += 1;
    }
    Ok(json!(states))
}

impl Compare {
    fn validate(&mut self) -> Result<(), Problem> {
        self.paging.check()?;
        self.left.validate()?;
        self.right.validate()?;
        if self.left.device_id == self.right.device_id
            && (self.left.sub_part.is_none()
                || self.right.sub_part.is_none()
                || self.left.sub_part == self.right.sub_part)
        {
            return Err(invalid(
                "Select two different devices or two explicit different units.",
            ));
        }
        let mut seen = BTreeSet::new();
        if self.attributes.len() > 12
            || self
                .attributes
                .iter()
                .any(|s| !supported_key(s) || !seen.insert(s))
        {
            return Err(invalid(
                "Choose up to 12 distinct nonblank specification keys (up to 128 characters). Omit credentials, URL, datasheet and 3D model fields.",
            ));
        }
        Ok(())
    }

    fn report(&self, data: &Value) -> Outcome {
        super::check(data)?;
        if !data["library_id"].as_str().is_some_and(identifier) || !data["observed_at"].is_string()
        {
            return Err(INVALID_REPLY);
        }
        let sides = [&data["left"], &data["right"]];
        self.left.verify(sides[0])?;
        self.right.verify(sides[1])?;
        if !sides.iter().all(|s| {
            s["specs"]
                .as_array()
                .is_some_and(|rows| rows.len() == self.attributes.len())
        }) {
            return Err(INVALID_REPLY);
        }
        let specs = self
            .attributes
            .iter()
            .enumerate()
            .map(|(i, key)| spec(key, &sides[0]["specs"][i], &sides[1]["specs"][i]))
            .collect::<Result<Vec<_>, _>>()?;
        let read = |side: usize, field: &str| {
            Terminals::read(sides[side].get(field).ok_or(INVALID_REPLY)?)
        };
        let pins = [read(0, "pins")?, read(1, "pins")?];
        let pads = [read(0, "pads")?, read(1, "pads")?];
        let numbers: BTreeSet<_> = pins
            .iter()
            .chain(&pads)
            .flat_map(|s| s.groups.keys().copied())
            .collect();
        let total = numbers.len();
        let mut counts = [BTreeMap::<String, usize>::new(), BTreeMap::new()];
        let mut rows = Vec::new();
        let offset = self.paging.offset as usize;
        for (index, number) in numbers.into_iter().enumerate() {
            let p = pair(&pins[0], &pins[1], number, false);
            let a = pair(&pads[0], &pads[1], number, true);
            for (states, r) in counts.iter_mut().zip([&p, &a]) {
                *states
                    .entry(r["status"].as_str().ok_or(INVALID_REPLY)?.to_owned())
                    .or_default() += 1;
            }
            if self.view == View::Terminals
                && index >= offset
                && rows.len() < self.paging.limit as usize
            {
                rows.push(json!({"number":number,"pins":p,"pads":a}));
            }
        }
        let summary = json!({"numbers":total,"specifications":tally(&specs)?,
            "pins":{"left":pins[0].counts(),"right":pins[1].counts(),"states":counts[0]},
            "pads":{"left":pads[0].counts(),"right":pads[1].counts(),"states":counts[1]}});
        let mut result = match self.view {
            View::Summary => self.paging.rows(std::slice::from_ref(&summary)),
            View::Specs => self.paging.rows(&specs),
            View::Terminals => {
                let end = offset + rows.len();
                json!({"items":rows,"offset":offset,"total":total,"next_offset":(end<total).then_some(end)})
            }
        };
        result["summary"] = summary;
        result["source"] = json!("system");
        result["library_id"] = data["library_id"].clone();
        result["left"] = sides[0]["details"].clone();
        result["right"] = sides[1]["details"].clone();
        result["attributes"] = json!(self.attributes);
        result["view"] = json!(self.view);
        result["observed_at"] = data["observed_at"].clone();
        result["units"] = json!({"pins":"10 mil","pads":"mil","rotation":"deg"});
        result["scope"] = json!(
            "System device declarations and local geometry only. Selected symbol units, whole footprints. Exact reported fields, not complete layouts or interchangeability. Optional hole diameters compared only when reported. No placement, document retrieval, stock or purchase verification."
        );
        Ok(result)
    }
}

impl Action for Compare {
    async fn run(mut self) -> Outcome {
        self.validate()?;
        let target = self.target.target()?;
        let (info, data) = editor::query(
            &target,
            SCRIPT,
            json!({
                "left":self.left,"right":self.right,"attributes":self.attributes
            }),
        )
        .await?;
        let mut out = self.report(&data)?;
        out["editor"] = json!(info);
        Ok(out)
    }
}
