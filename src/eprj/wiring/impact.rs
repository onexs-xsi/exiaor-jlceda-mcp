//! Group numbers are snapshot-local. Compare membership by wire IDs and pin identity.
use super::{
    GEOMETRY, Problem, Project, Value,
    connections::{Index, Report},
    json, sha256,
};
use std::collections::BTreeMap;

const SAMPLE_LIMIT: usize = 20;

pub fn analyze(project: &Project, doc: &str, wire: &str) -> Result<Report, Problem> {
    let report = Report::analyze(&Index::build(project), &Some(doc.to_owned()))?;
    check_wire(&report, wire)?;
    Ok(report)
}

pub fn check_wire(report: &Report, wire: &str) -> Result<(), Problem> {
    if !report.issues.is_empty() {
        return Err(GEOMETRY);
    }
    let target = report.segments.iter().find(|s| s["wire_id"] == wire);
    for row in &report.contacts {
        if row["joins"] == true {
            continue;
        }
        if row["kind"] == "coincident_pins"
            && target.is_some_and(|s| s["start"] == row["point"] || s["end"] == row["point"])
        {
            return Err(GEOMETRY);
        }
        if row["segments"].as_array().is_some_and(|segments| {
            segments.iter().any(|n| {
                n.as_u64()
                    .and_then(|i| report.segments.get(i as usize))
                    .is_some_and(|s| s["wire_id"] == wire)
            })
        }) {
            return Err(GEOMETRY);
        }
    }
    Ok(())
}

pub fn evidence(report: &Report, wire: &str) -> Value {
    let target = report.segments.iter().find(|s| s["wire_id"] == wire);
    let group = target.and_then(|s| report.nets.iter().find(|g| g["group_id"] == s["group_id"]));
    let target_group = group.map(|g| {
        let ids = g["wire_ids"].as_array().expect("wire IDs");
        json!({"net":g["net"],"pins":g["pins"],"segments":g["segments"],
            "wire_count":ids.len(),"wire_sample":&ids[..ids.len().min(SAMPLE_LIMIT)],
            "wire_sample_truncated":ids.len()>SAMPLE_LIMIT})
    });
    json!({"groups":report.nets.len(),"pins":report.pins.len(),"segments":report.segments.len(),
        "contacts":report.contacts.len(),"target_group":target_group,
        "pins_without_endpoint":report.pins.iter().filter(|p|p["group_id"].is_null()).count()})
}

fn pin_states(report: &Report) -> BTreeMap<(&str, &str, &str), Value> {
    let mut groups = BTreeMap::new();
    for group in &report.nets {
        let key = group["group_id"].as_u64().expect("endpoint group");
        let ids = group["wire_ids"].as_array().expect("wire IDs");
        groups.insert(
            key,
            (ids.len(), sha256(group["wire_ids"].to_string().as_bytes())),
        );
    }
    let mut states = BTreeMap::new();
    for p in &report.pins {
        let group = p["group_id"].as_u64().and_then(|id| groups.get(&id));
        let key = (
            p["document_id"].as_str().expect("document ID"),
            p["component_id"].as_str().expect("component ID"),
            p["pin_id"].as_str().expect("pin ID"),
        );
        let state = json!({"designator":p["designator"],"number":p["number"],"point":p["point"],
            "net":p["net"],"contact":p["contact"],"wire_count":group.map_or(0,|g|g.0),"wire_ids_sha256":group.map(|g|&g.1)});
        states.insert(key, state);
    }
    states
}

pub fn difference(before: &Report, after: &Report, wire: &str) -> Result<Value, Problem> {
    let a = pin_states(before);
    let b = pin_states(after);
    if a.len() != b.len() {
        return Err(GEOMETRY);
    }
    let mut changed = 0;
    let mut sample = Vec::new();
    for (key, old) in &a {
        let new = b.get(key).ok_or(GEOMETRY)?;
        if old == new {
            continue;
        }
        changed += 1;
        if sample.len() < SAMPLE_LIMIT {
            let (document_id, component_id, pin_id) = key;
            sample.push(
                json!({"document_id":document_id,"component_id":component_id,
                "pin_id":pin_id,"before":old,"after":new}),
            );
        }
    }
    Ok(
        json!({"before":evidence(before,wire),"after":evidence(after,wire),
        "changed_pin_count":changed,"pin_sample_limit":SAMPLE_LIMIT,
        "pin_sample":sample,"truncated":changed>sample.len()}),
    )
}
