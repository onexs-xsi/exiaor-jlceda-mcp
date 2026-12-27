use super::*;

fn input() -> Value {
    json!({"project":"Demo","project_id":"project","pcb_id":"board",
    "min_foreign_copper_gap_mil":3.0,"min_outline_gap_mil":1.0,"pairs":[
        {"net":"N","layer":1,"width_mil":4.,
            "start_pad":{"component_id":"A","pad_id":"Ap"},"end_pad":{"component_id":"B","pad_id":"Bp"}},
        {"net":"M","layer":1,"width_mil":2.,
            "start_pad":{"component_id":"C","pad_id":"Cp"},"end_pad":{"component_id":"D","pad_id":"Dp"}}
    ]})
}

fn fixture() -> (Group, Value) {
    let group: Group = serde_json::from_value(input()).unwrap();
    group.check().unwrap();
    let mut items = Vec::new();
    for (i, p) in group.pairs.iter().enumerate() {
        let y = 10 + 30 * i;
        let start = json!({"x":10.,"y":y});
        let end = json!({"x":110.,"y":y});
        let planning = json!({"method":"bounded_orthogonal_envelopes","state":"candidate","reason":null,"rounds":1,
            "states_examined":3,"outline_edge_tests":40,"obstacles":4,"unknown_envelopes":0,
            "round_limit":3,"state_limit":6200,"outline_edge_test_limit":320000,"drc_run":false});
        items.push(json!({"index":i,"net":p.net,"width_mil":p.width_mil,"layer":p.layer,
            "start_pad":{"component_id":p.start_pad.component_id,"pad_id":p.start_pad.pad_id,"number":"1","at":start},
            "end_pad":{"component_id":p.end_pad.component_id,"pad_id":p.end_pad.pad_id,"number":"2","at":end},
            "state":"candidate","reason":null,"planning":planning,
            "points":[start,end],"prior_indices":(0..i).collect::<Vec<_>>(),"prior_segments":i,
            "steps":[{"contact_clear":true,"outline":{"state":"met","requested_gap_mil":1.0,"nominal_gap_mil":6.0},
              "foreign_copper":{"state":"met","requested_gap_mil":3.0,"modeled_pairs":0,
                "envelope_exclusions":3,"below_minimum":0,"unverified_candidates":0}}]}));
    }
    (group, json!({"items":items}))
}

#[test]
fn input_requires_bounded_distinct_named_pairs_and_both_explicit_gaps() {
    for n in [0, 1, 9] {
        let mut args = input();
        args["pairs"] = json!(vec![args["pairs"][0].clone(); n]);
        assert!(
            serde_json::from_value::<Group>(args)
                .unwrap()
                .check()
                .is_err()
        );
    }
    for name in ["min_foreign_copper_gap_mil", "min_outline_gap_mil"] {
        let mut args = input();
        args.as_object_mut().unwrap().remove(name);
        assert!(serde_json::from_value::<Group>(args).is_err());
    }
    for (k, v) in [
        ("net", json!("N")),
        ("layer", json!(0)),
        ("width_mil", json!(0)),
        ("start_pad", input()["pairs"][0]["end_pad"].clone()),
    ] {
        let mut args = input();
        args["pairs"][1][k] = v;
        assert!(
            serde_json::from_value::<Group>(args)
                .unwrap()
                .check()
                .is_err()
        );
    }
    let mut args = input();
    args["pairs"][0]["path"] = json!("x");
    assert!(serde_json::from_value::<Group>(args).is_err());
}

#[test]
fn only_a_read_route_with_exact_pair_scope_and_both_gaps_is_returned() {
    let (group, raw) = fixture();
    let window = "f".repeat(64);
    let result = group.listed(&raw, &window).unwrap();
    assert_eq!(result["state"], "candidates");
    for (i, p) in group.pairs.iter().enumerate() {
        let handoff = &result["items"][i]["route"];
        assert_eq!(handoff["id"], "pcb.route");
        let args = &handoff["args"];
        assert_eq!(args["start_pad"], json!(p.start_pad));
        assert_eq!(args["end_pad"], json!(p.end_pad));
        assert_eq!(args["net"], p.net);
        assert_eq!(args["window_id"], window);
        assert_eq!(args["line_width"], p.width_mil);
        assert_eq!(args["min_foreign_copper_gap_mil"], 3.);
        assert_eq!(args["min_outline_gap_mil"], 1.);
        assert!(args.get("save").is_none() && args.get("completed_ids").is_none());
        assert!(serde_json::from_value::<Route>(args.clone()).is_ok());
    }
}

#[test]
fn silent_evidence_loss_and_wrong_prior_rows_invalidate_every_handoff() {
    let (group, raw) = fixture();
    for (pointer, value) in [
        ("/prior_indices", json!([])),
        ("/net", json!("N")),
        ("/prior_segments", json!(0)),
        ("/width_mil", json!(4.)),
        ("/planning/drc_run", json!(true)),
        ("/end_pad/pad_id", json!("other")),
        ("/points/0/x", json!(1.)),
        ("/steps/0/outline/state", json!("blocked")),
        ("/steps/0/foreign_copper/requested_gap_mil", json!(0.)),
        ("/steps/0/foreign_copper/envelope_exclusions", json!(0)),
        ("/steps/0/foreign_copper/unverified_candidates", json!(1)),
    ] {
        let mut altered = raw.clone();
        *altered["items"][1].pointer_mut(pointer).unwrap() = value;
        assert!(group.listed(&altered, "w").is_err(), "{pointer}");
    }
}

#[test]
fn unresolved_rows_offer_no_route_and_cannot_appear_as_reservations() {
    let (group, mut raw) = fixture();
    let first = &mut raw["items"][0];
    first["planning"] = Value::Null;
    first["state"] = json!("planning_unverified");
    first["reason"] = json!("net_not_unique_or_missing");
    assert!(group.listed(&raw, "w").is_err());
    raw["items"][0]["points"] = Value::Null;
    raw["items"][0]["steps"] = Value::Null;
    assert!(group.listed(&raw, "w").is_err());
    raw["items"][1]["prior_indices"] = json!([]);
    raw["items"][1]["prior_segments"] = json!(0);
    let report = group.listed(&raw, "w").unwrap();
    assert_eq!(report["state"], "partial");
    assert!(report["items"][0]["route"].is_null());
    assert!(report["items"][0]["draft"].is_null());
    assert_eq!(report["items"][1]["route"]["id"], "pcb.route");
}

#[test]
fn outline_failure_details_are_restricted_to_observation_codes() {
    let mut row = json!({"state":"planning_unverified","reason":"single_outline_unverified",
        "planning":null,"endpoint":null,"detail":"outline_missing"});
    validate_status(&row).unwrap();
    row["detail"] = json!("unrecognized");
    assert!(validate_status(&row).is_err());
    row["reason"] = json!("inventory_unverified");
    row["detail"] = json!("outline_missing");
    assert!(validate_status(&row).is_err());
}
