use super::{INVALID_REPLY, Outcome, Problem, digest, hash, pins};
use serde_json::{Value, json};

const CHECK: &[&str] = &["matches", "differs", "unknown"];
const FIELDS: &[&str] = &[
    "matches",
    "differs",
    "empty",
    "absent",
    "ambiguous",
    "unavailable",
];
fn tag<'a>(v: &'a Value, allowed: &[&str]) -> Result<&'a str, Problem> {
    v.as_str()
        .filter(|k| allowed.contains(k))
        .ok_or(INVALID_REPLY)
}
fn pose(v: &Value) -> Outcome {
    if v.is_null() {
        return Ok(Value::Null);
    }
    if !["x", "y", "rotation"].iter().all(|k| v[*k].is_number()) || !v["mirror"].is_boolean() {
        return Err(INVALID_REPLY);
    }
    Ok(json!({"x":v["x"],"y":v["y"],"rotation":v["rotation"],"mirror":v["mirror"]}))
}
fn compare(expected: &Value, observed: &Value) -> &'static str {
    if !hash(expected) || !hash(observed) {
        "unknown"
    } else if expected == observed {
        "matches"
    } else {
        "differs"
    }
}
fn content(expected: &Value, rows: &Value) -> &'static str {
    if rows.is_array() {
        compare(expected, &json!(digest(rows)))
    } else {
        "unknown"
    }
}
fn references(data: &Value) -> Outcome {
    let mut refs = json!({});
    for k in ["device", "symbol", "footprint"] {
        let row = &data["references"][k];
        refs[k] = json!({"status":tag(&row["status"],CHECK)?,"live":tag(&row["live"],CHECK)?,
            "names":tag(&row["names"],CHECK)?,"source":tag(&row["source"],FIELDS)?,
            "attribute":tag(&row["attribute"],FIELDS)?,
            "owner":tag(&row["owner"],&["project","empty","absent","other","inconsistent"])?});
    }
    Ok(refs)
}

// A later matching observation is neither a verified dispatch nor proof of
// persistence. Keep the library envelope separate from the instance checks.
pub(super) fn summarize(status: &Value, q: &Value, data: &Value) -> Outcome {
    let i = &status["intent"];
    let r = &status["result"];
    let bound = hash(&q["readback_sha256"]);
    let lib = &data["library"];
    let scope = tag(
        &data["library_scope"],
        &[
            "matched",
            "not_bound",
            "ambiguous",
            "id_or_name_changed",
            "unavailable",
        ],
    )?;
    if (scope == "matched") == lib.is_null() || (scope == "not_bound") == bound {
        return Err(INVALID_REPLY);
    }
    if !lib.is_null() && (!bound || !hash(&lib["readback_sha256"]) || !hash(&lib["content"])) {
        return Err(INVALID_REPLY);
    }
    let linked = q["operation"] == "link_project_device";
    let layout = content(
        &q[if linked {
            "mapping_sha256"
        } else {
            "layout_sha256"
        }],
        &lib["layout"],
    );
    let definition = if linked {
        compare(&q["assets_sha256"], &lib["assets_sha256"])
    } else {
        content(&q["definition_sha256"], &lib["definition"])
    };
    let mut out = pins::evidence(i, data)?;
    let instance = tag(
        &data["instance"],
        &["present", "missing", "other", "ambiguous", "unknown"],
    )?;
    let source = tag(
        &data["source_status"],
        &["present", "missing", "invalid", "other"],
    )?;
    let annotation = tag(
        &data["annotation"],
        &["assigned", "pending", "duplicate", "conflict", "unknown"],
    )?;
    let unit = tag(
        &data["unit"],
        &["part_id", "name", "default", "unknown", "conflict"],
    )?;
    let refs = references(data)?;
    let kinds = ["device", "symbol", "footprint"];
    let qualified = kinds.iter().all(|k| refs[*k]["owner"] == "project");
    let attributes = unit == "part_id"
        && kinds.iter().all(|k| {
            refs[*k]["owner"] == "empty"
                && refs[*k]["names"] == "matches"
                && refs[*k]["attribute"] == "matches"
        });
    let checks = [
        tag(&data["pose_state"], CHECK)?,
        tag(&data["flags"], CHECK)?,
        tag(&data["supplier"], CHECK)?,
        tag(&out["pins"], CHECK)?,
        tag(&refs["device"]["status"], CHECK)?,
        tag(&refs["symbol"]["status"], CHECK)?,
        tag(&refs["footprint"]["status"], CHECK)?,
    ];
    let current = if checks.contains(&"differs")
        || matches!(annotation, "duplicate" | "conflict")
        || unit == "conflict"
        || instance == "other"
        || source == "other"
        || instance == "missing" && source == "missing"
    {
        "differs"
    } else if instance == "present"
        && source == "present"
        && annotation != "unknown"
        && unit != "unknown"
        && bound
        && !lib.is_null()
        && (qualified || attributes)
        && checks.iter().all(|s| *s == "matches")
    {
        "matches"
    } else {
        "unknown"
    };
    let comparisons = json!({"instance":instance,"source":source,"references":refs,"library_scope":scope,
        "unit":unit,"annotation":annotation,"flags":checks[1],"supplier":checks[2],"pose":checks[0],"pins":checks[3],
        "layout":layout,"definition":definition,
        "readback":compare(&i["readback_sha256"],&lib["readback_sha256"]),
        "post_library":compare(&r["post_library_sha256"],&lib["readback_sha256"]),
        "library_content":compare(&r["library_content_sha256"],&lib["content"])});
    out.as_object_mut().unwrap().remove("pins");
    let info = json!({"plan_id":status["plan_id"],"original_phase":r["phase"],"original_state":status["state"],
        "page_id":i["page_id"],"library_id":"project","creation_plan_id":i["creation_plan_id"],
        "primitive_id":r["primitive_id"],"creation_verified":bound,"library_observed":!lib.is_null(),
        "backup_verified":status["backup_verified"]==true && status["recovery"]["revision_matches"]==true,
        "expected_pose":pose(i)?,"observed_pose":pose(&data["pose"])?,"listed_pose":pose(&data["listed_pose"])?,
        "source_pose":pose(&data["source_pose"])?,"checks":comparisons,"current":current,
        "observation_count":2,"units":{"xy":"10 mil","rotation":"deg"},"record_updated":false,"replay_authorized":false});
    out.as_object_mut()
        .unwrap()
        .extend(info.as_object().unwrap().clone());
    Ok(out)
}
