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
        let footprint = index
            .attr(doc, id, "Footprint")
            .ok()
            .flatten()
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
        if rows.iter().any(|r| {
            matches!(r.header["type"].as_str(), Some("CANVAS" | "PIN"))
                && !geometry::local_axis(&r.data)
        }) {
            report.issue(doc, id, "unsupported_symbol_axis")?;
            continue;
        }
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
        let mut numbers = BTreeMap::<&str, usize>::new();
        for pin in rows
            .iter()
            .filter(|r| r.header["type"] == "PIN" && r.data["partId"] == part)
        {
            let Some(pid) = text(&pin.header["id"]) else {
                report.issue(doc, id, "unsupported_pin_id")?;
                continue;
            };
            let terminal = &index.pins[&(symbol, pid)];
            let override_id = format!("{id}{pid}");
            let overridden = ["Pin Number", "NUMBER"]
                .iter()
                .any(|key| !matches!(index.attr(doc, &override_id, key), Ok(None)));
            let number = if overridden {
                None
            } else {
                text(&terminal["number"])
            };
            // Count the selected unit's numbers independently of pin geometry.
            if let Some(n) = number {
                let count = numbers.entry(n).or_default();
                *count += 1;
                if *count == 2 {
                    report.issue(doc, id, "duplicate_pin_number")?;
                }
            }
            let Some(local) = geometry::pair(&terminal["x"], &terminal["y"]) else {
                report.issue(doc, id, "unsupported_pin_position")?;
                continue;
            };
            let point = transform.apply(local);
            let name = text(&terminal["name"]);
            if number.is_none() {
                report.issue(
                    doc,
                    id,
                    if overridden {
                        "instance_number_override"
                    } else if terminal["number_status"] == "invalid" {
                        "invalid_pin_number"
                    } else {
                        "missing_or_ambiguous_pin_number"
                    },
                )?;
            }
            let row = json!({"document_id":doc,"component_id":id,"designator":designator,"device_id":device,
                "symbol_id":symbol,"part_id":part,"footprint_id":footprint,"pin_id":pid,"number":number,"name":name,
                "local":geometry::coordinates(local),"point":geometry::coordinates(point),"rotation":transform.degrees,
                "mirrored":transform.mirror,"pad_mapping":"unavailable","file":component.file,"line":component.line,
                "pin_file":pin.file,"pin_line":pin.line});
            report.reserve()?;
            pins.push(Pin { point, row });
        }
        if pins.len() == start {
            report.issue(doc, id, "no_resolved_pins")?;
        }
        let pads = footprint.and_then(|fp| index.pads.get(fp));
        if footprint.is_some() && !numbers.is_empty() {
            match pads {
                None => report.issue(doc, id, "no_pad_records")?,
                Some(p) if p.invalid => report.issue(doc, id, "invalid_pad_number")?,
                Some(p) if p.counts.is_empty() => report.issue(doc, id, "no_numbered_pads")?,
                _ => {}
            }
        }
        for p in &mut pins[start..] {
            let Some(n) = p.row["number"].as_str() else {
                continue;
            };
            let mapping = if numbers[n] > 1 {
                "duplicate_pin_number"
            } else if let Some(pads) = pads {
                pads.mapping(n)
            } else {
                continue;
            };
            if matches!(mapping, "missing_pad" | "multiple_pads") {
                report.issue(doc, id, mapping)?;
            }
            p.row["pad_mapping"] = json!(mapping);
        }
    }
    Ok(pins)
}
