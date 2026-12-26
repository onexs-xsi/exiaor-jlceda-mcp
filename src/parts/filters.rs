//! Screen the observed candidates locally. A full native page can have zero matches.
#[cfg(test)]
mod tests;

use std::collections::BTreeSet;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    INVALID_REPLY, Problem, invalid,
    quantity::{Range, decimal, parse},
};

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Op {
    /// Exact, case-sensitive text.
    Eq,
    /// Case-sensitive substring.
    Contains,
    /// Candidate lower bound is at least the requested scalar.
    Gte,
    /// Candidate upper bound is at most the requested scalar.
    Lte,
    /// Candidate scalar or entire interval is inside the requested bounds.
    Within,
    /// Candidate contains the entire requested interval or point.
    Covers,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Filter {
    /// Exact case-sensitive system attribute key, not a result column alias.
    /// 1–128 characters, no surrounding spaces, credentials, URLs, datasheets or 3D model fields.
    #[schemars(length(min = 1, max = 128))]
    key: String,
    op: Op,
    /// Nonblank text up to 512 UTF-8 bytes, or a labelled decimal, e.g. 4.7kΩ, 100nF, 1.8..3.3V, -40~85°C. Units: V, A, W, Ω, F, H, Hz, s, m with f/p/n/u/µ/μ/m/k/K/M/G prefixes, cm, mil, °, °C and %. No inferred tolerances. Both bounds inclusive.
    value: String,
}

pub(super) struct Rule<'a> {
    filter: &'a Filter,
    range: Option<Range>,
}

pub(super) fn prepare(filters: &[Filter]) -> Result<Vec<Rule<'_>>, Problem> {
    if filters.len() > 12 {
        return Err(invalid("Use up to 12 system-library attribute filters."));
    }
    let mut rules = Vec::with_capacity(filters.len());
    for f in filters {
        if [&f.key, &f.value]
            .iter()
            .any(|s| s.trim().is_empty() || s.len() > 512 || s.chars().any(char::is_control))
        {
            return Err(invalid(
                "Filter keys and values require nonblank text up to 512 UTF-8 bytes without control characters.",
            ));
        }
        let range = match f.op {
            Op::Eq | Op::Contains => None,
            _ => {
                let r=parse(&f.value).ok_or_else(||invalid(
                    "Use a decimal with a supported unit or an ordered range, e.g. 100nF or 1.8..3.3V."
                ))?;
                if matches!(f.op, Op::Gte | Op::Lte)
                    && (f.value.contains("..") || f.value.contains(['~', '～']))
                {
                    return Err(invalid(
                        "Use one labelled scalar for gte or lte. Use within or covers for an interval.",
                    ));
                }
                Some(r)
            }
        };
        rules.push(Rule { filter: f, range });
    }
    Ok(rules)
}

pub(super) fn columns<'a>(fields: &'a [String], filters: &'a [Filter]) -> Vec<&'a str> {
    let mut names = Vec::new();
    for key in fields.iter().chain(filters.iter().map(|f| &f.key)) {
        if !names.contains(&key.as_str()) {
            names.push(key.as_str());
        }
    }
    names
}

fn scalar(v: &Value) -> Result<String, &'static str> {
    match v {
        Value::String(s) if s.len() > 512 => Err("value_too_large"),
        Value::String(s) if !s.trim().is_empty() => Ok(s.clone()),
        Value::Number(_) | Value::Bool(_) => Ok(v.to_string()),
        _ => Err("missing_or_unsupported"),
    }
}

impl Rule<'_> {
    fn matches(&self, raw: &Value) -> Result<bool, &'static str> {
        let text = scalar(raw)?;
        let f = self.filter;
        match f.op {
            Op::Eq => return Ok(text == f.value),
            Op::Contains => return Ok(text.contains(f.value.as_str())),
            _ => {}
        }
        let want = self.range.expect("validated numeric filter");
        let got = parse(&text).ok_or("unknown_quantity")?;
        if want.unit != got.unit {
            return Err("different_dimension");
        }
        Ok(match f.op {
            Op::Gte => got.low >= want.low,
            Op::Lte => got.high <= want.high,
            Op::Within => got.low >= want.low && got.high <= want.high,
            Op::Covers => got.low <= want.low && got.high >= want.high,
            _ => unreachable!(),
        })
    }
}

fn compare(key: &str, items: &[Value]) -> Value {
    let mut distinct = BTreeSet::new();
    let mut present = 0;
    let mut span: Option<Range> = None;
    let mut comparable = !items.is_empty();
    for row in items {
        let raw = &row["spec"][key];
        let Ok(text) = scalar(raw) else {
            comparable = false;
            continue;
        };
        present += 1;
        distinct.insert(raw.to_string());
        if let Some(value) = parse(&text) {
            if let Some(bounds) = &mut span {
                comparable &= bounds.unit == value.unit;
                bounds.low = bounds.low.min(value.low);
                bounds.high = bounds.high.max(value.high);
            } else {
                span = Some(value);
            }
        } else {
            comparable = false;
        }
    }
    let bounds = span
        .filter(|_| comparable)
        .map(|r| json!({"unit":r.unit,"min":decimal(r.low),"max":decimal(r.high)}));
    json!({"key":key,"present":present,"missing_or_unsupported":items.len()-present,
        "distinct_values":distinct.len(),"bounds":bounds})
}

pub(super) fn summarize(
    data: &mut Value,
    rules: &[Rule<'_>],
    attributes: &[String],
    by_code: bool,
) -> Result<(), Problem> {
    let items = data["items"].as_array_mut().ok_or(INVALID_REPLY)?;
    let mut screening = None;
    if !rules.is_empty() {
        let examined = items.len();
        let mut excluded = Vec::new();
        let mut rejected = 0;
        items.retain(|item| {
            let mut reasons = Vec::new();
            let mut failed = false;
            for (i, rule) in rules.iter().enumerate() {
                let key = &rule.filter.key;
                let value = &item["spec"][key.as_str()];
                let reason = match rule.matches(value) {
                    Ok(true) => continue,
                    Ok(false) => {
                        failed = true;
                        "not_met"
                    }
                    Err(reason) => reason,
                };
                let show = reason != "value_too_large"
                    && (value.is_string() || value.is_number() || value.is_boolean());
                reasons.push(
                    json!({"filter":i,"key":key,"reason":reason,"value":show.then_some(value)}),
                );
            }
            if reasons.is_empty() {
                return true;
            }
            if failed {
                rejected += 1;
            }
            excluded.push(json!({"device_id":item["device_id"],"part":item["part"],
                "status":if failed{"rejected"}else{"unknown"},"reasons":reasons}));
            false
        });
        screening = Some(
            json!({"scope":if by_code{"exact_codes"}else{"keyword_page"},
            "examined":examined,"matched":items.len(),"rejected":rejected,"unknown":excluded.len()-rejected,
            "not_selected":excluded}),
        );
    }
    if !attributes.is_empty() {
        let comparison = columns(attributes, &[])
            .into_iter()
            .map(|k| compare(k, items))
            .collect();
        data["comparison"] = Value::Array(comparison);
    }
    if let Some(v) = screening {
        data["screening"] = v;
    }
    Ok(())
}
