//! Screen a bounded list of exact system devices without modifying the project.
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    Action, INVALID_REPLY, Outcome, Problem,
    compare::{Candidate, scalar, supported_key},
    editor, invalid,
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
    include_str!("../editor/parts_select.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Field {
    /// Case-sensitive scalar device attribute. Requires key.
    Spec,
    /// Exact name of the associated system footprint. No package alias guessing.
    Package,
    Manufacturer,
    Model,
    /// Positive symbol pin row count. Select a specific sub_part for multi-unit symbols.
    Pins,
    /// Positive footprint pad row count, including repeated numbers and unnumbered pads.
    Pads,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Op {
    /// Exact case-sensitive text or exact count. No unit conversion.
    Eq,
    /// Entire observed range must lie inside value.
    Within,
    /// Observed range must include the entire requested operating interval.
    Covers,
    /// Observed lower bound must be at least the requested scalar.
    Gte,
    /// Observed upper bound must be at most the requested scalar.
    Lte,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Criterion {
    field: Field,
    /// Required only for spec. Omit credential, URL, model payload and datasheet fields.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 1, max = 128))]
    key: Option<String>,
    /// Only eq is accepted for package, model, manufacturer, pins and pads.
    op: Op,
    /// Exact text, a positive decimal integer string for counts, or an inclusive
    /// labelled quantity as in parts.search (e.g. 100nF, 9.8..10.2kΩ, -40~85℃).
    #[schemars(length(min = 1, max = 160))]
    value: String,
    /// For numeric spec only. Treat this separate attribute (e.g. ±1% or 1%)
    /// as a symmetric relative tolerance around a single labelled nominal value.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 1, max = 128))]
    tolerance_key: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Select {
    #[serde(flatten)]
    target: Libraries,
    /// One to eight distinct system-library device IDs from parts.search, each with its expected supplier code.
    #[schemars(length(min = 1, max = 8))]
    candidates: Vec<Candidate>,
    /// All must match. Conflict takes priority over missing evidence. At most 12 rules in total.
    #[schemars(length(min = 1, max = 12))]
    requirements: Vec<Criterion>,
    /// Tie-break by number of matches within each group. Missing values never add points.
    #[serde(default)]
    #[schemars(length(max = 11))]
    preferences: Vec<Criterion>,
}

impl Criterion {
    fn validate(&self) -> Result<(), Problem> {
        if !text(&self.value, 160) || self.value.trim() != self.value {
            return Err(invalid(
                "Supply a nonblank value up to 160 characters without surrounding spaces.",
            ));
        }
        if self.field != Field::Spec {
            if self.key.is_some() || self.tolerance_key.is_some() || self.op != Op::Eq {
                return Err(invalid(
                    "Use eq without key or tolerance_key for identity fields and terminal counts.",
                ));
            }
            if matches!(self.field, Field::Pins | Field::Pads)
                && !self
                    .value
                    .parse::<u32>()
                    .is_ok_and(|n| n > 0 && n.to_string() == self.value)
            {
                return Err(invalid(
                    "For pins and pads supply a positive count such as \"2\".",
                ));
            }
            return Ok(());
        }
        if !self.key.as_deref().is_some_and(supported_key)
            || self.tolerance_key.as_deref().is_some_and(|k| {
                !supported_key(k) || self.op == Op::Eq || Some(k) == self.key.as_deref()
            })
        {
            return Err(invalid(
                "Supply a public spec key. Only numeric operations accept a distinct public tolerance_key.",
            ));
        }
        if self.op != Op::Eq {
            let parsed = quantity::parse(&self.value).ok_or_else(|| {
                invalid(
                    "Use a supported labelled quantity or inclusive interval as in parts.search.",
                )
            })?;
            if matches!(self.op, Op::Gte | Op::Lte) && parsed.low != parsed.high {
                return Err(invalid("Use a single quantity for gte or lte."));
            }
        }
        Ok(())
    }
}

// Cancel the denominator before multiplying to avoid intermediate overflow.
// A fractional tick cannot be rounded inward to declare a boundary match.
fn envelope(nominal: Range, raw: &str) -> Option<Range> {
    if nominal.low != nominal.high || raw.contains("..") || raw.contains(['~', '～']) {
        return None;
    }
    let s = raw.trim().strip_prefix('±').unwrap_or(raw.trim()).trim();
    if s.starts_with(['+', '-']) {
        return None;
    }
    let percent = quantity::parse(s)?;
    let hundred = quantity::parse("100%")?.low;
    if percent.unit != "%" || !(0..=hundred).contains(&percent.low) {
        return None;
    }
    let (mut a, mut b) = (hundred, percent.low);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    let denominator = hundred / a;
    let n = nominal.low.checked_abs()?;
    if n % denominator != 0 {
        return None;
    }
    let delta = (n / denominator).checked_mul(percent.low / a)?;
    Some(Range {
        unit: nominal.unit,
        low: nominal.low.checked_sub(delta)?,
        high: nominal.high.checked_add(delta)?,
    })
}

// Check the fixed handoff again at the transport boundary. No URL is opened.
fn permitted_link(value: &str) -> bool {
    let Some((scheme, rest)) = value.split_once("://") else {
        return false;
    };
    let Some((host, _)) = rest.split_once('/') else {
        return false;
    };
    if value.len() > 512
        || !scheme.eq_ignore_ascii_case("https")
        || value.contains(['\\', '?', '#'])
        || value.chars().any(|c| c.is_whitespace() || c.is_control())
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
    {
        return false;
    }
    let host = host.to_ascii_lowercase();
    ["lcsc.com", "szlcsc.com", "lceda.cn", "easyeda.com"]
        .iter()
        .any(|suffix| {
            host.strip_suffix(*suffix)
                .is_some_and(|prefix| prefix.is_empty() || prefix.ends_with('.'))
        })
}

struct Observation<'a> {
    item: &'a Value,
    specs: BTreeMap<&'a str, &'a Value>,
}

impl<'a> Observation<'a> {
    fn read(candidate: &Candidate, item: &'a Value, keys: &'a [String]) -> Result<Self, Problem> {
        let d = &item["details"];
        if d["device_id"] != candidate.device_id
            || d["part"] != candidate.expected_part
            || candidate
                .sub_part
                .as_deref()
                .is_some_and(|s| d["selected_sub_part"] != s)
        {
            return Err(INVALID_REPLY);
        }
        for k in [
            "selected_sub_part",
            "package",
            "manufacturer",
            "model",
            "supplier",
        ] {
            let v = d.get(k).ok_or(INVALID_REPLY)?;
            if !v.is_null() && !v.as_str().is_some_and(|s| text(s, 160)) {
                return Err(INVALID_REPLY);
            }
        }
        for (kind, key, max) in [("symbol", "pins", 4096), ("footprint", "pads", 10000)] {
            let status = d[kind]["status"].as_str().ok_or(INVALID_REPLY)?;
            let count = item.get(key).ok_or(INVALID_REPLY)?;
            if status == "present" {
                if !d[kind]["id"].as_str().is_some_and(identifier)
                    || !count.as_u64().is_some_and(|n| (1..=max).contains(&n))
                {
                    return Err(INVALID_REPLY);
                }
            } else if !count.is_null() {
                return Err(INVALID_REPLY);
            }
        }
        let rows = item["specs"].as_array().ok_or(INVALID_REPLY)?;
        if rows.len() != keys.len() {
            return Err(INVALID_REPLY);
        }
        let mut specs = BTreeMap::new();
        for (key, row) in keys.iter().zip(rows) {
            specs.insert(key.as_str(), scalar(key, row)?);
        }
        Ok(Self { item, specs })
    }

    // Expose a fixed projection only after checking the library, ID, part and explicit unit.
    // Do not forward unknown fields in details or the supplied document reference.
    fn declarations(&self) -> Result<Value, Problem> {
        let d = &self.item["details"];
        let sheet = &d["datasheet"];
        let url = sheet.get("url").ok_or(INVALID_REPLY)?;
        if sheet["content_read"] != false
            || !match sheet["status"].as_str() {
                Some("declared_https") => url.as_str().is_some_and(permitted_link),
                Some("not_reported" | "omitted") => url.is_null(),
                _ => false,
            }
        {
            return Err(INVALID_REPLY);
        }
        Ok(
            json!({"manufacturer":d["manufacturer"],"model":d["model"],"supplier":d["supplier"],
            "package":d["package"],"datasheet":{"status":sheet["status"],"url":url,"content_read":false},
            "stock_verified":false, "price_verified":false}),
        )
    }

    fn evaluate(&self, rule: &Criterion) -> Value {
        let d = &self.item["details"];
        let actual = match rule.field {
            Field::Spec => self.specs[rule.key.as_deref().expect("validated key")],
            Field::Package => &d["package"],
            Field::Manufacturer => &d["manufacturer"],
            Field::Model => &d["model"],
            Field::Pins => &self.item["pins"],
            Field::Pads => &self.item["pads"],
        };
        let tolerance = rule.tolerance_key.as_deref().map(|key| self.specs[key]);
        let mut evidence = json!({"observed":actual,"status":"unknown"});
        if let Some(t) = tolerance {
            evidence["tolerance"] = t.clone();
        }
        let unknown = |mut evidence: Value, reason: &str| {
            evidence["reason"] = json!(reason);
            evidence
        };
        if actual.is_null() {
            let reason = match rule.field {
                Field::Pins => d["symbol"]["status"].as_str(),
                Field::Pads => d["footprint"]["status"].as_str(),
                _ => None,
            };
            return unknown(evidence, reason.unwrap_or("missing_or_omitted"));
        }
        let matched = if rule.op == Op::Eq {
            // Match the canonical scalar spelling. JSON numbers and booleans
            // never compare equal to a JSON string through Value::eq.
            match actual {
                Value::String(text) => text == &rule.value,
                Value::Bool(flag) => rule.value == if *flag { "true" } else { "false" },
                Value::Number(number) => number.to_string() == rule.value,
                _ => false,
            }
        } else {
            let want = quantity::parse(&rule.value).expect("validated quantity");
            let Some(mut got) = actual.as_str().and_then(quantity::parse) else {
                return unknown(evidence, "unknown_quantity");
            };
            if got.unit != want.unit {
                return unknown(evidence, "different_dimension");
            }
            if let Some(raw) = tolerance {
                let Some(expanded) = raw.as_str().and_then(|s| envelope(got, s)) else {
                    return unknown(evidence, "missing_or_unsupported_tolerance");
                };
                got = expanded;
            }
            evidence["bounds"] = json!({"unit":got.unit,"low":quantity::decimal(got.low),"high":quantity::decimal(got.high)});
            match rule.op {
                Op::Within => got.low >= want.low && got.high <= want.high,
                Op::Covers => got.low <= want.low && got.high >= want.high,
                Op::Gte => got.low >= want.low,
                Op::Lte => got.high <= want.high,
                Op::Eq => unreachable!(),
            }
        };
        evidence["status"] = json!(if matched { "matched" } else { "conflict" });
        evidence
    }
}

impl Select {
    fn rules(&self) -> impl Iterator<Item = &Criterion> {
        self.requirements.iter().chain(&self.preferences)
    }

    fn validate(&mut self) -> Result<Vec<String>, Problem> {
        if !(1..=8).contains(&self.candidates.len())
            || self.requirements.is_empty()
            || self.requirements.len() + self.preferences.len() > 12
        {
            return Err(invalid(
                "Select one to eight devices and one to twelve requirements plus preferences in total. At least one requirement is needed.",
            ));
        }
        let mut ids = BTreeSet::new();
        for candidate in &mut self.candidates {
            candidate.validate()?;
            if !ids.insert(candidate.device_id.clone()) {
                return Err(invalid(
                    "Choose distinct system device IDs. Use parts.compare for two units of one device.",
                ));
            }
        }
        let mut keys = BTreeSet::new();
        let mut seen = Vec::new();
        for rule in self.rules() {
            rule.validate()?;
            if seen.contains(&rule) {
                return Err(invalid("Use each exact selection criterion only once."));
            }
            seen.push(rule);
            keys.extend(rule.key.iter().chain(&rule.tolerance_key).cloned());
        }
        Ok(keys.into_iter().collect())
    }

    fn report(&self, data: &Value, keys: &[String]) -> Outcome {
        super::check(data)?;
        let rows = data["items"].as_array().ok_or(INVALID_REPLY)?;
        if !data["library_id"].as_str().is_some_and(identifier)
            || !data["observed_at"].is_string()
            || rows.len() != self.candidates.len()
        {
            return Err(INVALID_REPLY);
        }
        let mut tally = [0usize; 3];
        let mut ranked = Vec::with_capacity(rows.len());
        for (index, (candidate, row)) in self.candidates.iter().zip(rows).enumerate() {
            let mut item = json!({"candidate_index":index,"device_id":candidate.device_id,
                "expected_part":candidate.expected_part,"sub_part":candidate.sub_part});
            let (group, score) = if let Some(issue) = row.get("issue") {
                if !matches!(
                    issue.as_str(),
                    Some(
                        "device_unavailable"
                            | "device_missing"
                            | "device_changed"
                            | "unknown_sub_part"
                    )
                ) {
                    return Err(INVALID_REPLY);
                }
                // The library row is unbound. Never attach its reported values to the requested ID.
                item["issue"] = issue.clone();
                item["identity_verified"] = json!(false);
                (1, 0)
            } else {
                let observation = Observation::read(candidate, row, keys)?;
                let evaluate = |rules: &[Criterion]| {
                    rules
                        .iter()
                        .map(|r| observation.evaluate(r))
                        .collect::<Vec<_>>()
                };
                let required = evaluate(&self.requirements);
                let optional = evaluate(&self.preferences);
                let group = if required.iter().any(|r| r["status"] == "conflict") {
                    2
                } else if required.iter().any(|r| r["status"] == "unknown") {
                    1
                } else {
                    0
                };
                let score = optional.iter().filter(|r| r["status"] == "matched").count();
                item["identity_verified"] = json!(true);
                item["declarations"] = observation.declarations()?;
                item["selected_sub_part"] = row["details"]["selected_sub_part"].clone();
                item["requirements"] = Value::Array(required);
                item["preferences"] = Value::Array(optional);
                (group, score)
            };
            tally[group] += 1;
            item["status"] = json!(["matched", "unknown", "conflict"][group]);
            item["preference_matches"] = json!(score);
            ranked.push((group, std::cmp::Reverse(score), item));
        }
        ranked.sort_by_key(|(group, score, _)| (*group, *score));
        let items: Vec<_> = ranked.into_iter().map(|(_, _, v)| v).collect();
        Ok(
            json!({"source":"system","library_id":data["library_id"],"observed_at":data["observed_at"],
            "requirements":self.requirements,"preferences":self.preferences,
            "summary":{"matched":tally[0],"unknown":tally[1],"conflict":tally[2]},
            "items":items,
            "scope":"Requested declarations only. Pin and pad row counts do not establish pinout, geometry or electrical equivalence. Stock, price and datasheet contents were not checked."}),
        )
    }
}

impl Action for Select {
    async fn run(mut self) -> Outcome {
        let keys = self.validate()?;
        let target = self.target.target()?;
        let (info, data) = editor::query(
            &target,
            SCRIPT,
            json!({
                "candidates":self.candidates,"attributes":keys,
                "counts":{"pins":self.rules().any(|r|r.field==Field::Pins),
                    "pads":self.rules().any(|r|r.field==Field::Pads)}
            }),
        )
        .await?;
        let mut result = self.report(&data, &keys)?;
        result["editor"] = json!(info);
        Ok(result)
    }
}
