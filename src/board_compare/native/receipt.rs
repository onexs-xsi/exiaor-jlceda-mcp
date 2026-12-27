use super::*;
use editor::TransportStage;

pub(super) fn record(
    plan: &str,
    intent: &Value,
    r: &Value,
    mut stage: Option<TransportStage>,
) -> Value {
    let raw = r["native_returned"].as_bool();
    let after = r["observed_pcb_revision"].as_str().filter(|s| digest(s));
    let observation = match (stage, r["dispatched"].as_bool(), r["phase"].as_str()) {
        (None, Some(false), Some("precondition"))
            if r["native_returned"].is_null() && r["observed_pcb_revision"].is_null() =>
        {
            ("rejected", "precondition", Some(false), None, None)
        }
        (None, Some(true), Some(p @ ("native_call" | "readback")))
            if (r["native_returned"].is_null() || raw.is_some())
                && (r["observed_pcb_revision"].is_null() || after.is_some())
                && (p == "readback" || raw.is_none() && after.is_none()) =>
        {
            ("unknown", p, Some(true), raw, after)
        }
        (Some(TransportStage::NotAttempted), _, _) => {
            ("rejected", "transport", Some(false), None, None)
        }
        _ => {
            stage = Some(stage.unwrap_or(TransportStage::ReplyUnbound));
            ("unknown", "transport", None, None, None)
        }
    };
    let (state, phase, dispatched, native_returned, observed) = observation;
    let relation = match observed {
        Some(s) if intent["pcb_revision"] == s => "unchanged",
        Some(_) => "changed",
        None => "unavailable",
    };
    json!({"operation":OP,"plan_id":plan,"project_id":intent["project_id"],"window_id":intent["window_id"],
        "board_id":intent["board_id"],"pcb_id":intent["pcb_id"],"tab_id":intent["tab_id"],"native_parent_id":intent["native_parent_id"],
        "capture_id":intent["capture_id"],"baseline_id":intent["baseline_id"],"schematic_recheck_capture_id":intent["schematic_recheck_capture_id"],
        "snapshot_id":intent["snapshot_id"],"scope":"native_whole_board","state":state,"phase":phase,"transport_stage":stage,
        "dispatched":dispatched,"native_returned":native_returned,"accepted":null,"applied":(state=="rejected").then_some(false),
        "force":false,"saved":false,"verified":false,"schematic_live_verified":false,
        "native_change_set_verified":false,"independent_persistence_verified":false,
        "before_revision":intent["revision"],"after_revision":null,"pcb_revision":intent["pcb_revision"],
        "observed_pcb_revision":observed,"post_source_relation":relation})
}

/// Only native dispatch and a scoped source observation can be recorded. A bulk
/// import never has a single primitive ID, a verified applied delta or a save.
pub(crate) fn consistent(intent: &Value, r: &Value) -> bool {
    let hash = |v: &Value| v.as_str().is_some_and(digest);
    if [
        "accepted",
        "after_revision",
        "applied",
        "dispatched",
        "observed_pcb_revision",
        "native_returned",
        "transport_stage",
    ]
    .iter()
    .any(|&k| r.get(k).is_none())
        || intent["operation"] != OP
        || intent["document_type"] != "pcb"
        || intent["save"] != false
        || [
            "project_id",
            "board_id",
            "pcb_id",
            "tab_id",
            "native_parent_id",
        ]
        .iter()
        .any(|&k| !intent[k].as_str().is_some_and(exact))
        || ["window_id", "snapshot_id", "pcb_revision", "revision"]
            .iter()
            .any(|&k| !hash(&intent[k]))
        || ["capture_id", "schematic_recheck_capture_id"]
            .iter()
            .any(|&k| !intent[k].as_str().is_some_and(cache::token))
        || intent["capture_id"] == intent["schematic_recheck_capture_id"]
        || intent["baseline_id"]
            .as_str()
            .and_then(|s| s.strip_prefix("eco-"))
            .and_then(|s| crate::state::parse_plan(s).ok())
            .is_none()
        || [
            "operation",
            "project_id",
            "board_id",
            "pcb_id",
            "window_id",
            "tab_id",
            "native_parent_id",
            "capture_id",
            "baseline_id",
            "schematic_recheck_capture_id",
            "snapshot_id",
            "pcb_revision",
        ]
        .iter()
        .any(|&k| intent[k] != r[k])
        || r["scope"] != "native_whole_board"
        || r["before_revision"] != intent["revision"]
        || [
            "force",
            "saved",
            "verified",
            "schematic_live_verified",
            "native_change_set_verified",
            "independent_persistence_verified",
        ]
        .iter()
        .any(|&k| r[k] != false)
        || ["primitive_id", "after_revision", "accepted", "source_delta"]
            .iter()
            .any(|&k| !r[k].is_null())
    {
        return false;
    }
    let after = &r["observed_pcb_revision"];
    let relation = if after.is_null() {
        "unavailable"
    } else if !hash(after) {
        return false;
    } else if after == &r["pcb_revision"] {
        "unchanged"
    } else {
        "changed"
    };
    if r["post_source_relation"] != relation {
        return false;
    }
    let stage = r["transport_stage"].as_str();
    let empty = after.is_null() && r["native_returned"].is_null();
    match (r["state"].as_str(), r["phase"].as_str()) {
        (Some("rejected"), Some(phase)) => {
            r["applied"] == false
                && r["dispatched"] == false
                && empty
                && ((phase == "precondition" && r["transport_stage"].is_null())
                    || (phase == "transport" && stage == Some("not_attempted")))
        }
        (Some("unknown"), Some("transport")) => {
            r["applied"].is_null()
                && r["dispatched"].is_null()
                && empty
                && matches!(stage, Some("no_confirmed_reply" | "reply_unbound"))
        }
        (Some("unknown"), Some(phase @ ("native_call" | "readback"))) => {
            r["applied"].is_null()
                && r["dispatched"] == true
                && r["transport_stage"].is_null()
                && (r["native_returned"].is_boolean() || r["native_returned"].is_null())
                && (phase == "readback" || empty)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_boolean_and_source_observation_cannot_promote_a_whole_board_import() {
        let h = "a".repeat(64);
        let i = json!({"operation":OP,"document_type":"pcb","save":false,"project_id":"p","pcb_id":"b",
            "window_id":h,"board_id":"board","tab_id":"tab","native_parent_id":"s","capture_id":format!("net-10-{h}"),
            "schematic_recheck_capture_id":format!("net-30-{h}"),"baseline_id":format!("eco-910-{h}"),
            "snapshot_id":h,"revision":h,"pcb_revision":h});
        for answer in [Some(true), Some(false), None] {
            let raw = json!({"phase":"readback","dispatched":true,"native_returned":answer,"observed_pcb_revision":"c".repeat(64)});
            let mut r = record("plan", &i, &raw, None);
            assert_eq!(r["state"], "unknown");
            assert_eq!(r["post_source_relation"], "changed");
            assert!(consistent(&i, &r));
            r["state"] = json!("verified");
            assert!(!consistent(&i, &r));
        }
        let rejected = record(
            "plan",
            &i,
            &json!({"phase":"precondition","dispatched":false}),
            None,
        );
        assert!(consistent(&i, &rejected));
        for stage in [
            TransportStage::NotAttempted,
            TransportStage::NoConfirmedReply,
            TransportStage::ReplyUnbound,
        ] {
            let mut r = record("plan", &i, &Value::Null, Some(stage));
            assert!(consistent(&i, &r));
            assert_eq!(
                r["state"],
                if stage == TransportStage::NotAttempted {
                    "rejected"
                } else {
                    "unknown"
                }
            );
            r["native_returned"] = json!(true);
            assert!(!consistent(&i, &r));
        }
    }
}
