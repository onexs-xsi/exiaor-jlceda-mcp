use super::{
    Index, Problem, Report,
    geometry::{self, Point, Transform},
    text,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) struct Pin {
    pub point: Point,
    pub row: Value,
}

fn field(index: &Index, symbol: &str, id: &str, keys: [&str; 2]) -> Option<String> {
    let a = index.attr(symbol, id, keys[0]).ok()?;
    let b = index.attr(symbol, id, keys[1]).ok()?;
    if a.is_some() && b.is_some() && a != b {
        return None;
    }
    a.or(b).map(str::to_owned)
}

pub(super) fn resolve(index: &Index, doc: &str, report: &mut Report) -> Result<Vec<Pin>, Problem> {
    let mut pins = vec![];
    let mut names = BTreeMap::new();
    for component in index
        .rows(doc)
        .iter()
        .filter(|r| r.header["type"] == "COMPONENT")
    {
        let Some(id) = text(&component.header["id"]) else {
            report.issue(doc, "", "missing_component_id")?;
            continue;
        };
        let designator = index.attr(doc, id, "Designator").ok().flatten();
        if let Some(name) = designator {
            if names.insert(name, id).is_some() {
                report.issue(doc, id, "repeated_designator")?;
            }
        } else {
            report.issue(doc, id, "missing_or_ambiguous_designator")?;
        }
        let Some(transform) = Transform::read(&component.data) else {
            report.issue(doc, id, "unsupported_transform")?;
            continue;
        };
        let device = index
            .attr(doc, id, "Device")
            .ok()
            .flatten()
            .filter(|v| index.live(v, "DEVICE"));
        if device.is_none() {
            report.issue(doc, id, "unresolved_device")?;
        }
        let footprint = match index.attr(doc, id, "Footprint") {
            Ok(Some(fp)) => Some(fp),
            Ok(None) => device.and_then(|dev| index.template(dev, "Footprint")),
            Err(()) => None,
        }
        .filter(|fp| index.live(fp, "FOOTPRINT"));
        if footprint.is_none() {
            report.issue(doc, id, "unresolved_footprint")?;
        }
        let Some(symbol) = index
            .attr(doc, id, "Symbol")
            .ok()
            .flatten()
            .filter(|s| index.live(s, "SYMBOL"))
        else {
            report.issue(doc, id, "unresolved_symbol")?;
            continue;
        };
        let rows = index.rows(symbol);
        report.charge(rows.len())?;
        if rows
            .iter()
            .any(|r| r.header["type"] == "META" && r.data.get("docType").is_some_and(|v| v != 2))
        {
            report.issue(doc, id, "unsupported_symbol_type")?;
            continue;
        }
        let Some(part) = text(&component.data["partId"]).filter(|p| {
            rows.iter()
                .any(|r| r.header["type"] == "PART" && r.header["id"] == *p)
        }) else {
            report.issue(doc, id, "unresolved_part")?;
            continue;
        };
        let start = pins.len();
        let mut numbers = BTreeMap::<String, usize>::new();
        for pin in rows
            .iter()
            .filter(|r| r.header["type"] == "PIN" && r.data["partId"] == part)
        {
            let Some(pid) = text(&pin.header["id"]) else {
                report.issue(doc, id, "unsupported_pin_id")?;
                continue;
            };
            let Some(local) = geometry::position(&pin.data, "dotX", "dotY") else {
                report.issue(doc, id, "unsupported_pin_position")?;
                continue;
            };
            let point = transform.apply(local);
            let override_id = format!("{id}{pid}");
            let overridden = ["Pin Number", "NUMBER"]
                .iter()
                .any(|key| !matches!(index.attr(doc, &override_id, key), Ok(None)));
            let number = if overridden {
                None
            } else {
                field(index, symbol, pid, ["Pin Number", "NUMBER"])
            };
            let name = field(index, symbol, pid, ["Pin Name", "NAME"]);
            let mut mapping = "unavailable";
            if let Some(n) = &number {
                *numbers.entry(n.clone()).or_default() += 1;
                if let Some(fp) = footprint {
                    mapping = match index.pad_count(fp, n) {
                        0 => "missing_pad",
                        1 => "number_match",
                        _ => "multiple_pads",
                    };
                    if mapping != "number_match" {
                        report.issue(doc, id, mapping)?;
                    }
                }
            } else {
                report.issue(
                    doc,
                    id,
                    if overridden {
                        "instance_number_override"
                    } else {
                        "missing_or_ambiguous_pin_number"
                    },
                )?;
            }
            let row = json!({"document_id":doc,"component_id":id,"designator":designator,"device_id":device,
                "symbol_id":symbol,"part_id":part,"footprint_id":footprint,"pin_id":pid,"number":number,"name":name,
                "local":geometry::coordinates(local),"point":geometry::coordinates(point),"rotation":transform.degrees,
                "mirrored":transform.mirror,"pad_mapping":mapping,"file":component.file,"line":component.line,
                "pin_file":pin.file,"pin_line":pin.line});
            report.reserve()?;
            pins.push(Pin { point, row });
        }
        if pins.len() == start {
            report.issue(doc, id, "no_resolved_pins")?;
        }
        for p in &mut pins[start..] {
            if p.row["number"].as_str().is_some_and(|n| numbers[n] > 1) {
                p.row["pad_mapping"] = json!("duplicate_pin_number");
                report.issue(doc, id, "duplicate_pin_number")?;
            }
        }
    }
    Ok(pins)
}
