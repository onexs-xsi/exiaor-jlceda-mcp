use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;
use serde_json::{Value, json};

use super::{Expected, INVALID, Outcome, Problem};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
struct Material<'a> {
    supplier_part: &'a str,
    supplier: &'a str,
    manufacturer: &'a str,
    manufacturer_part: &'a str,
    footprint: &'a str,
    // Never group unnamed components by their package alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    ungrouped_id: Option<&'a str>,
}

fn field<'a>(props: &'a Value, key: &str) -> Result<&'a str, Problem> {
    match &props[key] {
        Value::Null => Ok(""),
        Value::String(s) => Ok(s),
        _ => Err(INVALID),
    }
}

impl<'a> Material<'a> {
    fn read(id: &'a str, p: &'a Value, code: &'a str) -> Result<Self, Problem> {
        let manufacturer = field(p, "Manufacturer")?;
        let manufacturer_part = field(p, "Manufacturer Part")?;
        let ungrouped = code.trim().is_empty()
            && (manufacturer.trim().is_empty() || manufacturer_part.trim().is_empty());
        Ok(Self {
            supplier_part: code,
            supplier: field(p, "Supplier")?,
            manufacturer,
            manufacturer_part,
            footprint: field(p, "FootprintName")?,
            ungrouped_id: ungrouped.then_some(id),
        })
    }
}

#[derive(Default)]
struct Observed<'a> {
    included: usize,
    excluded: usize,
    unknown: usize,
    variants: BTreeSet<Material<'a>>,
}

fn distinct<'a>(all: impl Iterator<Item = &'a str>) -> bool {
    let mut values = all.filter(|v| !v.trim().is_empty());
    values
        .next()
        .is_some_and(|first| values.any(|v| v != first))
}

impl Observed<'_> {
    fn conflicts(&self) -> Vec<&'static str> {
        let variants = &self.variants;
        [
            ("supplier", distinct(variants.iter().map(|r| r.supplier))),
            (
                "manufacturer",
                distinct(variants.iter().map(|r| r.manufacturer)),
            ),
            (
                "manufacturer_part",
                distinct(variants.iter().map(|r| r.manufacturer_part)),
            ),
            ("footprint", distinct(variants.iter().map(|r| r.footprint))),
        ]
        .into_iter()
        .filter_map(|(name, conflict)| conflict.then_some(name))
        .collect()
    }
}

fn specification(expected: Option<&str>, actual: Option<&str>) -> &'static str {
    match (expected, actual) {
        (None, _) => "not_requested",
        (_, None) => "unresolved",
        (_, Some(value)) if value.trim().is_empty() => "unresolved",
        (Some(e), Some(a)) if e == a => "observed_equal",
        _ => "different",
    }
}

fn compare(expected: &Expected, seen: &Observed<'_>) -> Value {
    // A total across multiple BOM groups cannot establish the quantity of
    // any one variant. Keep that total visible but don't credit a match.
    let unique = seen.variants.len() == 1;
    let single = seen.variants.first().filter(|_| unique);
    let model = specification(
        expected.manufacturer_part.as_deref(),
        single.map(|m| m.manufacturer_part),
    );
    let footprint = specification(expected.footprint.as_deref(), single.map(|m| m.footprint));
    let quantity = if seen.variants.len() > 1 || seen.unknown != 0 {
        "unresolved"
    } else if seen.included == expected.quantity as usize {
        "observed_equal"
    } else if seen.included == 0 {
        "not_observed"
    } else {
        "different"
    };
    let checks = [quantity, model, footprint];
    let status = if checks.contains(&"different") {
        "different"
    } else if quantity == "not_observed" {
        "not_observed"
    } else if checks.contains(&"unresolved") {
        "unresolved"
    } else {
        "observed_equal"
    };
    json!({"supplier_part":expected.supplier_part,"quantity":expected.quantity,
        "manufacturer_part":expected.manufacturer_part,"footprint":expected.footprint,
        "observed_quantity":seen.included,"unknown_bom_flags":seen.unknown,"excluded":seen.excluded,
        "bom_groups":seen.variants.len(),"observed_manufacturer_part":single.map(|m|m.manufacturer_part),
        "observed_footprint":single.map(|m|m.footprint),"quantity_check":quantity,
        "manufacturer_part_check":model,"footprint_check":footprint,"status":status})
}

#[derive(Default)]
struct Pins<'a> {
    count: usize,
    without_net: usize,
    unknown_net: usize,
    missing_maps: usize,
    nets: BTreeMap<&'a str, usize>,
}

impl<'a> Pins<'a> {
    fn observe(
        &mut self,
        component: &'a Value,
        id: &str,
        designator: &str,
        findings: &mut Vec<Value>,
    ) {
        let Some(pins) = component["pinInfoMap"].as_object() else {
            self.missing_maps += 1;
            findings.push(json!({"issue":"missing_pin_map","id":id,"designator":designator}));
            return;
        };
        self.count += pins.len();
        let mut blank = Vec::new();
        let mut unknown = Vec::new();
        // Match String.trim() in the desktop netlist projection. ECMAScript
        // includes the BOM in whitespace and excludes the NEXT LINE control.
        let js_space = |c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}');
        for (entry, pin) in pins {
            let items = match pin["net"].as_str() {
                Some("") => &mut blank,
                Some(s) if !s.trim_matches(js_space).is_empty() => {
                    *self.nets.entry(s).or_default() += 1;
                    continue;
                }
                _ => &mut unknown,
            };
            items.push(json!({"entry":entry,"number":pin["number"].as_str()}));
        }
        self.without_net += blank.len();
        self.unknown_net += unknown.len();
        for (issue, rows) in [("pin_without_net", blank), ("pin_net_unknown", unknown)] {
            if !rows.is_empty() {
                findings.push(json!({"issue":issue,"id":id,"designator":designator,"pins":rows}));
            }
        }
    }
}

pub(super) fn analyze(doc: &Value, expected: &[Expected]) -> Outcome {
    let components = doc["components"].as_object().ok_or(INVALID)?;
    let mut refs = BTreeMap::<&str, Vec<&str>>::new();
    let mut groups = BTreeMap::<Material, Vec<Value>>::new();
    let mut by_code = BTreeMap::<&str, Observed>::new();
    let mut pins = Pins::default();
    let mut findings = Vec::new();
    let (mut missing_designators, mut repeated_designators) = (0, 0);
    let (mut excluded, mut unknown, mut uncoded, mut missing_models) = (0, 0, 0, 0);
    for (id, component) in components {
        let props = &component["props"];
        if id.trim().is_empty() || !props.is_object() {
            return Err(INVALID);
        }
        let designator = field(props, "Designator")?;
        if designator.trim().is_empty() {
            missing_designators += 1;
            findings.push(json!({"issue":"empty_designator","id":id}));
        } else {
            refs.entry(designator).or_default().push(id);
        }
        pins.observe(component, id, designator, &mut findings);
        let code = field(props, "Supplier Part")?;
        let coded = !code.trim().is_empty();
        let seen = if coded {
            Some(by_code.entry(code).or_default())
        } else {
            None
        };
        match props["Add into BOM"].as_str() {
            Some("yes") => {
                let material = Material::read(id, props, code)?;
                if let Some(s) = seen {
                    s.included += 1;
                    s.variants.insert(material);
                } else {
                    uncoded += 1;
                    findings.push(
                        json!({"issue":"missing_supplier_part","id":id,"designator":designator}),
                    );
                }
                if material.manufacturer_part.trim().is_empty() {
                    missing_models += 1;
                    findings.push(json!({"issue":"missing_manufacturer_part","id":id,"designator":designator}));
                }
                groups
                    .entry(material)
                    .or_default()
                    .push(json!({"id":id,"designator":designator}));
            }
            Some("no") => {
                excluded += 1;
                if let Some(s) = seen {
                    s.excluded += 1;
                }
            }
            _ => {
                unknown += 1;
                if let Some(s) = seen {
                    s.unknown += 1;
                }
                findings.push(json!({"issue":"unknown_bom_flag","id":id,"designator":designator,"supplier_part":code}));
            }
        }
    }
    for (designator, ids) in refs {
        if ids.len() > 1 {
            repeated_designators += 1;
            findings.push(json!({"issue":"repeated_designator","designator":designator,"ids":ids}));
        }
    }
    let mut conflicts = 0;
    for (code, seen) in &by_code {
        if seen.variants.len() > 1 {
            let fields = seen.conflicts();
            let issue = if fields.is_empty() {
                "incomplete_variants"
            } else {
                conflicts += 1;
                "supplier_part_conflict"
            };
            findings.push(json!({"issue":issue,"supplier_part":code,"fields":fields,"bom_groups":seen.variants.len()}));
        }
    }
    let mut singles = 0;
    for (net, count) in &pins.nets {
        if *count == 1 {
            singles += 1;
            findings.push(json!({"issue":"single_pin_net","net":net}));
        }
    }
    let checks: Vec<_> = expected
        .iter()
        .map(|e| {
            compare(
                e,
                by_code
                    .get(e.supplier_part.as_str())
                    .unwrap_or(&Observed::default()),
            )
        })
        .collect();
    let requested: BTreeSet<_> = expected.iter().map(|r| r.supplier_part.as_str()).collect();
    let bom: Vec<_> = groups
        .into_iter()
        .map(|(material, mut rows)| {
            rows.sort_by(|a, b| a["designator"].as_str().cmp(&b["designator"].as_str()));
            let listed = (!requested.is_empty() && !material.supplier_part.trim().is_empty())
                .then(|| requested.contains(material.supplier_part));
            json!({"material":material,"quantity":rows.len(),"components":rows,"listed":listed})
        })
        .collect();
    let summary = json!({
        "components":components.len(),"pins":pins.count,"nets":pins.nets.len(),"single_pin_nets":singles,
        "pins_without_net":pins.without_net,"unknown_pin_nets":pins.unknown_net,"missing_pin_maps":pins.missing_maps,
        "missing_designators":missing_designators,"repeated_designators":repeated_designators,
        "bom_parts":components.len()-excluded-unknown,"bom_groups":bom.len(),"excluded":excluded,"unknown_bom_flags":unknown,
        "missing_supplier_parts":uncoded,"missing_manufacturer_parts":missing_models,"supplier_part_conflicts":conflicts,
        "expected":checks.len(),"expected_differences":checks.iter().filter(|v|v["status"]=="different").count(),
        "expected_not_observed":checks.iter().filter(|v|v["status"]=="not_observed").count(),
        "expected_unresolved":checks.iter().filter(|v|v["status"]=="unresolved").count(),
        "review_items":findings.len()
    });
    Ok(json!({"summary":summary,"bom":bom,"expectations":checks,"findings":findings}))
}
