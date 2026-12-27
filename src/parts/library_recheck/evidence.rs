use super::{INVALID_REPLY, KINDS, Outcome, digest, hash, library};
use serde_json::{Value, json};

fn phase(v: &Value) -> &str {
    match v.as_str() {
        Some(
            s @ ("prepare" | "create_symbol" | "inspect_symbol" | "write_symbol" | "save_symbol"
            | "verify_symbol" | "create_footprint" | "inspect_footprint" | "write_footprint"
            | "save_footprint" | "verify_footprint" | "bind_device" | "create_device"
            | "device_id_missing" | "device_id_conflict" | "verify_device" | "verify_assets"
            | "verify_anchor" | "complete" | "transport"),
        ) => s,
        _ => "unreported",
    }
}

fn compare(expected: &Value, observed: &Value) -> &'static str {
    if !hash(expected) {
        "not_recorded"
    } else if !hash(observed) {
        "unavailable"
    } else if expected == observed {
        "matches"
    } else {
        "differs"
    }
}

// Only emit the bounded identity evidence. Never pass through the source,
// the editor response, arbitrary terminal attributes, or the record path.
fn item(kind: &str, expected: &Value, row: &Value) -> Outcome {
    let id = &row["id"];
    let key = &expected["id"];
    let count = &row["name_matches"];
    let selected = matches!(row["identity"].as_str(), Some("matched" | "name_only"));
    let valid = match row["identity"].as_str() {
        Some("matched") => key == id && key.is_string() && count == 1,
        Some("name_only") => key.is_null() && count == 1,
        Some("id_changed" | "name_reused") => key.is_string() && id != key && count == 1,
        Some("renamed") => key.is_string() && count == 0,
        Some("not_found") => count == 0 || expected["name_sha256"].is_null(),
        Some("ambiguous" | "owner_mismatch") => {
            count.as_u64().is_some_and(|n| (1..=10000).contains(&n))
        }
        Some("id_only") => key.is_string() && expected["name_sha256"].is_null(),
        Some("unavailable") => count.is_null(),
        _ => false,
    };
    let display_id =
        selected || matches!(row["identity"].as_str(), Some("id_changed" | "name_reused"));
    let source = match row["source"].as_str() {
        Some("not_applicable") => kind == "device" && row["terminals"].is_null(),
        Some("unavailable") => kind != "device" && row["terminals"].is_null(),
        Some("read") => {
            kind != "device"
                && selected
                && row["terminals"]
                    .as_u64()
                    .is_some_and(|n| (1..=128).contains(&n))
        }
        Some("empty_template") => kind != "device" && selected && row["terminals"].is_null(),
        _ => false,
    };
    if !valid
        || !source
        || row["asset_type"] != kind
        || if display_id {
            !id.as_str().is_some_and(library::identifier)
        } else {
            !id.is_null()
        }
        || !row["name"].is_null()
            && (!display_id
                || !row["name"].as_str().is_some_and(|s| library::text(s, 128))
                || digest(&row["name"]) != expected["name_sha256"])
    {
        return Err(INVALID_REPLY);
    }
    Ok(
        json!({"asset_type":kind,"identity":row["identity"],"recorded_id":key,"id":id,
        "name":row["name"],"name_matches":count,"source":row["source"],"terminals":row["terminals"]}),
    )
}

pub(super) fn report(status: &Value, input: &Value, data: &Value) -> Outcome {
    let i = &status["intent"];
    let r = &status["result"];
    let rows = data["items"]
        .as_array()
        .filter(|a| a.len() == 3)
        .ok_or(INVALID_REPLY)?;
    let mut items = Vec::new();
    for (kind, row) in KINDS.into_iter().zip(rows) {
        items.push(item(kind, &input["expected"][kind], row)?);
    }
    let available = items
        .iter()
        .all(|x| matches!(x["identity"].as_str(), Some("matched" | "name_only")));
    let comparable = items[..2].iter().all(|x| x["source"] == "read");
    let mapping = data["mapping"].as_array();
    let links = [&data["symbol_link"], &data["footprint_link"]];
    let conflict = links
        .iter()
        .any(|v| matches!(v.as_str(), Some("outside_scope" | "conflict")));
    if !links.iter().all(|v| {
        matches!(
            v.as_str(),
            Some(
                "declared"
                    | "conflict"
                    | "outside_scope"
                    | "unqualified"
                    | "not_reported"
                    | "unavailable"
            )
        )
    }) || conflict != (data["association"] == "conflict")
        || data["association"] == "consistent" && !links.iter().all(|v| *v == "declared")
        || !matches!(
            data["pairing"].as_str(),
            Some("unavailable" | "same_numbers" | "different_numbers" | "repeated")
        )
        || !comparable && data["pairing"] != "unavailable"
        || mapping.is_some() && data["pairing"] != "same_numbers"
    {
        return Err(INVALID_REPLY);
    }
    if !matches!(
        data["association"].as_str(),
        Some("consistent" | "conflict" | "unavailable")
    ) || !matches!(
        data["device_evidence"].as_str(),
        None | Some("get" | "project_search")
    ) || !data["device_evidence"].is_null() && !data["device_evidence"].is_string()
        || (data["association"] == "consistent") != data["device_evidence"].is_string()
        || !available && data["association"] == "consistent"
        || mapping
            .is_some_and(|a| !comparable || items[..2].iter().any(|x| x["terminals"] != a.len()))
        || !data["readback_sha256"].is_null()
            && (!hash(&data["readback_sha256"])
                || mapping.is_none()
                || data["association"] != "consistent")
    {
        return Err(INVALID_REPLY);
    }
    let linked = input["linked"] == true;
    let observed = mapping.map_or(Value::Null, |_| json!(digest(&data["mapping"])));
    let count_differs = items[..2]
        .iter()
        .any(|x| x["terminals"].is_number() && x["terminals"] != i["terminal_count"]);
    let terminal_mapping = if count_differs
        || matches!(
            data["pairing"].as_str(),
            Some("different_numbers" | "repeated")
        ) {
        "differs"
    } else {
        compare(
            &i[if linked {
                "mapping_sha256"
            } else {
                "layout_sha256"
            }],
            &observed,
        )
    };
    let definition = if linked {
        compare(&i["assets_sha256"], &data["assets_sha256"])
    } else if data["definition"].as_array().is_some_and(|a| a.len() == 4) && comparable {
        compare(&i["definition_sha256"], &json!(digest(&data["definition"])))
    } else {
        "unavailable"
    };
    let readback = compare(&r["readback_sha256"], &data["readback_sha256"]);
    let mut report = json!({"plan_id":status["plan_id"],"operation":i["operation"],"original_state":status["state"],
        "original_phase":phase(&r["phase"]),"page_id":i["page_id"],"library_id":"project",
        "backup_verified":status["backup_verified"]==true && status["recovery"]["revision_matches"]==true,
        "items":items,"terminal_count":i["terminal_count"],"terminal_mapping":terminal_mapping,
        "definition":definition,"association":data["association"],"device_evidence":data["device_evidence"],
        "symbol_link":data["symbol_link"],"footprint_link":data["footprint_link"],"pairing":data["pairing"],
        "readback":readback,"observation_count":2,"record_updated":false,"placement_authorized":false,
        "scope":"Current project-worker observations only. Name-only matches are candidates, not recorded IDs. Original status is unchanged. No proof of dispatch, persistence or permission to replay, continue or place."});
    if i["operation"] == "create_project_device"
        && r["operation"] == i["operation"]
        && matches!(status["state"].as_str(), Some("unknown" | "rejected"))
        && r["state"] == status["state"]
        && let Some(step) = crate::parts::library_create::failure_step(&r["failure_step"])
    {
        report["original_failure_step"] = json!(step);
    }
    Ok(report)
}
