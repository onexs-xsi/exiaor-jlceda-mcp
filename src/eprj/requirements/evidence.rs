use super::{Inventory, Status, Value, connections::Report, json, short};
use Status::*;

impl Inventory<'_> {
    fn field(
        &self,
        key: (&str, &str),
        name: &str,
        expected: &Value,
        title: bool,
    ) -> (Status, Value) {
        let (source, actual) = self.index.parts(self.project, key, name);
        let mut evidence = json!({"source":source,"actual":null});
        let mut status = match source {
            "absent" => Missing,
            "ambiguous" => Ambiguous,
            "uncertain_device" => {
                let id = self
                    .index
                    .parts(self.project, key, "Device")
                    .1
                    .and_then(Value::as_str);
                if id
                    .and_then(|id| self.project.log.docs.get(id))
                    .is_some_and(|d| d.conflicts != 0)
                {
                    Conflict
                } else {
                    Unknown
                }
            }
            _ => Unknown,
        };
        let Some(value) = actual else {
            return (status, evidence);
        };
        let allowed = if matches!(name, "Add into BOM" | "Convert to PCB") {
            value.is_boolean() || matches!(value.as_str(), Some("yes" | "no"))
        } else {
            value.as_str().is_some_and(short)
        };
        if !allowed {
            if value.is_null() || value.as_str().is_some_and(|s| s.trim().is_empty()) {
                status = Missing;
            }
            return (status, evidence);
        }
        let mut observed = value;
        if name == "Footprint" {
            let id = value.as_str().expect("text reference");
            evidence["footprint_id"] = json!(id);
            let Some(doc) = self.project.log.docs.get(id) else {
                return (Missing, evidence);
            };
            if doc.doc_type != "FOOTPRINT" || doc.deleted == Some(true) {
                return (Missing, evidence);
            }
            if doc.conflicts != 0 || doc.deleted.is_none() {
                return (Conflict, evidence);
            }
            if title {
                let mut metas = self
                    .project
                    .log
                    .effective()
                    .filter(|r| r.document_id == id && r.header["type"] == "META");
                let Some(meta) = metas.next() else {
                    return (Missing, evidence);
                };
                if metas.next().is_some() {
                    return (Ambiguous, evidence);
                }
                observed = &meta.data["title"];
                if !observed.as_str().is_some_and(short) {
                    return (if observed.is_null() { Missing } else { Unknown }, evidence);
                }
                evidence["title_source"] = json!("FOOTPRINT.META.title");
            }
        }
        evidence["actual"] = observed.clone();
        (
            if observed == expected {
                Matched
            } else {
                Mismatch
            },
            evidence,
        )
    }

    pub(super) fn material(&self, key: (&str, &str), item: &mut Value) -> Status {
        let expected = &item["check"];
        let mut fields = json!({});
        let mut overall = Matched;
        for (key_name, attribute) in [
            ("supplier_part", "Supplier Part"),
            ("manufacturer_part", "Manufacturer Part"),
            ("footprint_id", "Footprint"),
            ("footprint_title", "Footprint"),
            ("add_into_bom", "Add into BOM"),
            ("convert_to_pcb", "Convert to PCB"),
        ] {
            if let Some(want) = expected.get(key_name) {
                let (status, mut evidence) =
                    self.field(key, attribute, want, key_name == "footprint_title");
                evidence["status"] = json!(status);
                fields[key_name] = evidence;
                overall = overall.max(status);
            }
        }
        item["fields"] = fields;
        overall
    }
}

fn issue(item: &mut Value, status: Status, reason: &str) -> Status {
    item["reason"] = json!(reason);
    status
}

pub(super) fn pin(
    report: &Report,
    component: &str,
    number: &str,
    net: Option<&str>,
    item: &mut Value,
) -> Status {
    let mut matches = report
        .pins
        .iter()
        .filter(|p| p["component_id"] == component && p["number"] == number);
    let pin = matches.next();
    if matches.next().is_some() || pin.is_some_and(|p| p["pad_mapping"] == "duplicate_pin_number") {
        return issue(item, Ambiguous, "duplicate_pin_number");
    }
    // Keep pad/assembly warnings separate from same-page geometry. An unresolved
    // terminal number on this component can hide another match even if it has no position.
    for row in &report.issues {
        let reason = row["reason"].as_str().unwrap_or("unknown_issue");
        match reason {
            "missing_pad"
            | "multiple_pads"
            | "unresolved_device"
            | "unresolved_footprint"
            | "invalid_pad_number"
            | "no_pad_records"
            | "no_numbered_pads"
            | "repeated_designator"
            | "missing_or_ambiguous_designator"
            | "duplicate_pin_number"
            | "ambiguous_net_names" => continue,
            "instance_number_override"
            | "invalid_pin_number"
            | "missing_or_ambiguous_pin_number"
                if row["id"] != component =>
            {
                continue;
            }
            // A named endpoint on the requested pin is directly observable even
            // if another symbol was not resolved. Never infer a free pin that way.
            "missing_component_id"
            | "unsupported_transform"
            | "unresolved_symbol"
            | "unsupported_symbol_axis"
            | "unsupported_symbol_type"
            | "unresolved_part"
            | "unsupported_pin_id"
            | "unsupported_pin_position"
            | "no_resolved_pins"
                if net.is_some()
                    && row["id"] != component
                    && pin.is_some_and(|p| p["contact"] == "wire_endpoint") =>
            {
                continue;
            }
            _ => return issue(item, Unknown, reason),
        }
    }
    let Some(pin) = pin else {
        return issue(item, Missing, "pin_missing");
    };
    item["pin_id"] = pin["pin_id"].clone();
    item["point"] = pin["point"].clone();
    item["contact"] = pin["contact"].clone();
    item["group_id"] = pin["group_id"].clone();
    item["observed_net"] = json!(pin["net"].as_str().filter(|s| short(s)));
    if report
        .contacts
        .iter()
        .any(|c| c["point"] == pin["point"] && c["kind"] == "coincident_pins")
    {
        return issue(item, Ambiguous, "coincident_pins");
    }
    if report
        .contacts
        .iter()
        .any(|c| c["point"] == pin["point"] && c["kind"] == "pin_on_interior")
    {
        return issue(item, Unknown, "pin_on_interior");
    }
    if pin["contact"] == "no_wire_endpoint" && pin["group_id"].is_null() {
        return if net.is_none() {
            Matched
        } else {
            issue(item, Mismatch, "no_wire_endpoint")
        };
    }
    if pin["contact"] != "wire_endpoint" || pin["group_id"].is_null() {
        return issue(item, Unknown, "unresolved_contact");
    }
    let Some(group) = report
        .nets
        .iter()
        .find(|g| g["group_id"] == pin["group_id"])
    else {
        return issue(item, Unknown, "unresolved_group");
    };
    if group["name_status"] == "ambiguous" {
        return issue(
            item,
            if group["names"].as_array().is_some_and(|a| a.len() > 1) {
                Conflict
            } else {
                Ambiguous
            },
            "ambiguous_net_names",
        );
    }
    let Some(expected) = net else {
        return issue(item, Mismatch, "wire_endpoint");
    };
    if group["name_status"] == "unnamed" {
        return issue(item, Missing, "unnamed_group");
    }
    if group["name_status"] != "named" || item["observed_net"].is_null() {
        return issue(item, Unknown, "unresolved_net");
    }
    if item["observed_net"] == expected {
        Matched
    } else {
        issue(item, Mismatch, "different_net")
    }
}
