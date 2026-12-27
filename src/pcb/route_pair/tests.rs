use super::*;

fn input() -> Value {
    let lane = |net: &str, y: i32| {
        json!({"net":net,"layer":1,"line_width":4.0,"start":{"x":0,"y":y},
        "start_pad":{"component_id":"U","pad_id":format!("U{net}")},
        "end_pad":{"component_id":"V","pad_id":format!("V{net}")},"steps":[{"kind":"track","to":{"x":30,"y":y}}]})
    };
    json!({"project":"demo","project_id":"p","pcb_id":"b","lanes":[lane("P",0),lane("N",10)],
        "min_foreign_copper_gap_mil":3.,"min_outline_gap_mil":1.,"min_pair_gap_mil":6.,
        "max_length_difference_mil":0.,"parallel_gap_mil":6.})
}
fn inspect(v: Value) -> Inspect {
    let mut q: Inspect = serde_json::from_value(v).unwrap();
    q.prepare().unwrap();
    q
}

#[test]
fn exact_equality_and_projection_unions_produce_auditable_evidence() {
    let mut v = input();
    v["lanes"][1]["steps"] =
        json!([{"kind":"track","to":{"x":18,"y":10}},{"kind":"track","to":{"x":30,"y":10}}]);
    let mut q = inspect(v);
    let r = geometry::review(&q).unwrap();
    assert_eq!(r["met"], true);
    assert_eq!(r["spacing"]["closest"]["nominal_gap_mil"], 6.);
    assert_eq!(r["parallel"]["covered_mil"], json!([30., 30.]));
    assert_eq!(r["parallel"]["same_direction_pairs"], 2);
    q.min_pair_gap_mil = 6.001;
    assert_eq!(geometry::review(&q).unwrap()["spacing"]["violations"], 2);
    q.min_pair_gap_mil = 0.;
    q.min_foreign_copper_gap_mil = 6.001;
    assert_eq!(geometry::review(&q).unwrap()["spacing"]["met"], false);
    q.parallel_gap_mil = Some(5.999);
    assert_eq!(
        geometry::review(&q).unwrap()["parallel"]["covered_mil"],
        json!([0., 0.])
    );
}

#[test]
fn diagonal_length_difference_and_template_are_checked_on_the_grid() {
    let mut v = input();
    v["lanes"][0]["steps"] = json!([{"kind":"track","to":{"x":10,"y":10}}]);
    v["lanes"][1]["start"] = json!({"x":0,"y":20});
    v["lanes"][1]["steps"] = json!([{"kind":"track","to":{"x":10,"y":20}}]);
    let mut q = inspect(v);
    q.max_length_difference_mil = 4.142;
    assert_eq!(geometry::review(&q).unwrap()["length"]["met"], false);
    q.max_length_difference_mil = 4.143;
    assert_eq!(geometry::review(&q).unwrap()["length"]["met"], true);
    let mut v = input();
    for l in v["lanes"].as_array_mut().unwrap() {
        l.as_object_mut().unwrap().remove("steps");
    }
    v["template"] = json!({"kind":"x","ends":[{"x":20,"y":5},{"x":20,"y":15}]});
    let q = inspect(v.clone());
    assert_eq!(q.lanes[0].steps.len(), 2);
    let result = geometry::review(&q).unwrap();
    assert_eq!(result["length"]["difference_mil"], 0.);
    v["template"]["ends"][1]["y"] = json!(14);
    assert!(
        serde_json::from_value::<Inspect>(v)
            .unwrap()
            .prepare()
            .is_err()
    );
}

#[test]
fn through_vias_compare_every_layer_and_require_tracks_on_both_sides() {
    let mut v = input();
    for i in 0..2 {
        let y = i * 10;
        v["lanes"][i]["steps"] = json!([{"kind":"track","to":{"x":15,"y":y}},
            {"kind":"via","to_layer":2,"diameter":12,"hole_diameter":6},
            {"kind":"track","to":{"x":30,"y":y}}]);
    }
    let q = inspect(v.clone());
    let r = geometry::review(&q).unwrap();
    assert_eq!(r["layers"]["same_sequence"], true);
    assert_eq!(r["spacing"]["through_envelope_pairs"], 5);
    assert_eq!(r["spacing"]["different_layer_exclusions"], 2);
    assert_eq!(r["spacing"]["met"], false);
    v["lanes"][1]["steps"][1]["to_layer"] = json!(15);
    assert_eq!(
        geometry::review(&inspect(v.clone())).unwrap()["layers"]["same_sequence"],
        false
    );
    v["lanes"][1]["steps"].as_array_mut().unwrap().pop();
    assert!(geometry::review(&inspect(v)).is_err());
}

fn observed(q: &Inspect, i: usize) -> Value {
    let lane = &q.lanes[i];
    let count = lane.completed_ids.len();
    let full = count == lane.steps.len();
    let revision = "b".repeat(64);
    let pad = |p: &PadRef| {
        json!({"state":"met","candidate_count":1,"pad_id":p.pad_id,"component_id":p.component_id,
        "observed_net":lane.net,"pad_number":"1","source_local_id":lane.net})
    };
    let steps:Vec<_>=(0..lane.steps.len()).map(|j|json!({"index":j,"status":if j<count{"bound"}else{"pending"},
        "route_constraints":{"met":true,"start_pad":pad(&lane.start_pad),"end_pad":pad(&lane.end_pad),"outline":{"state":"met"},
        "foreign_copper":{"state":"met"}}})).collect();
    json!({"workflow":"route","editor":{"window_id":"c".repeat(64),"project":"demo","project_id":"p"},
        "pcb":{"id":"b"},"tab":"tab","revision":revision,"state":if full{"complete"}else{"ready"},
        "applied":false,"saved":false,"electrical_verified":false,"steps":steps,
        "next":if full{Value::Null}else{json!({"id":"pcb.preview","index":count,"args":{"expected_revision":revision}})}})
}

#[test]
fn zero_gap_does_not_accept_touching_edges_and_opposite_directions_do_not_add_parallel_coverage() {
    let mut v = input();
    v["min_pair_gap_mil"] = json!(0.);
    v["min_foreign_copper_gap_mil"] = json!(0.);
    v["lanes"][1]["start"] = json!({"x":30,"y":4});
    v["lanes"][1]["steps"][0]["to"] = json!({"x":0,"y":4});
    let p = geometry::review(&inspect(v.clone())).unwrap();
    assert_eq!(p["spacing"]["closest"]["nominal_gap_mil"], 0.);
    assert_eq!(p["spacing"]["met"], false);
    assert_eq!(p["parallel"]["covered_mil"], json!([0., 0.]));
    v["lanes"][1]["start"]["y"] = json!(4.001);
    v["lanes"][1]["steps"][0]["to"]["y"] = json!(4.001);
    assert_eq!(geometry::review(&inspect(v)).unwrap()["met"], true);
}
#[test]
fn only_bound_prefixes_can_advance_the_second_lane_changes_suppress_the_handoff() {
    let mut q = inspect(input());
    let pair = geometry::review(&q).unwrap();
    let run = |q: &Inspect| {
        q.result([observed(q, 0), observed(q, 1)], pair.clone())
            .unwrap()
    };
    assert_eq!(run(&q)["next"]["lane_index"], 0);
    q.lanes[0].completed_ids = vec!["first-line".into()];
    assert_eq!(run(&q)["next"]["lane_index"], 1);
    assert_eq!(run(&q)["next"]["id"], "pcb.route");
    let result = run(&q);
    assert_eq!(
        result["next"]["args"]["expected_revision"],
        result["revision"]
    );
    let mut lost_pad = observed(&q, 1);
    lost_pad["steps"][0]["route_constraints"]["end_pad"]["source_local_id"] =
        json!("not-the-instance");
    let disputed = q.result([observed(&q, 0), lost_pad], pair.clone()).unwrap();
    assert_eq!(disputed["state"], "board_preflight_not_ready");
    assert_eq!(
        disputed["lanes"][1]["issues"][0]["reason"],
        "pad_source_unverified"
    );
    assert!(disputed["next"].is_null());
    let mut without_outline = observed(&q, 1);
    without_outline["state"] = json!("blocked");
    without_outline["next"] = Value::Null;
    let s = &mut without_outline["steps"][0];
    s["status"] = json!("blocked");
    s["reason"] = json!("requested_route_constraint_not_met");
    s["route_constraints"]["met"] = json!(false);
    s["route_constraints"]["outline"] = json!({"state":"unverified","reason":"single_outline_unverified","detail":"outline_missing"});
    let blocked = q
        .result([observed(&q, 0), without_outline], pair.clone())
        .unwrap();
    let issue = &blocked["lanes"][1]["issues"][0];
    assert_eq!(issue["outline_reason"], "single_outline_unverified");
    assert_eq!(issue["outline_detail"], "outline_missing");
    assert!(blocked["next"].is_null());
    let mut bad = observed(&q, 0);
    bad["steps"][0]["status"] = json!("needs_binding");
    assert!(q.result([bad, observed(&q, 1)], pair.clone()).unwrap()["next"].is_null());
    let mut stale = observed(&q, 1);
    stale["tab"] = json!("another");
    assert!(q.result([observed(&q, 0), stale], pair.clone()).is_err());
    q.lanes[1].completed_ids = vec!["second-line".into()];
    let r = run(&q);
    assert_eq!(r["state"], "complete");
    assert!(r["next"].is_null());
}

fn tune_input() -> Value {
    let mut v = input();
    v["lanes"][1]["steps"][0]["to"]["x"] = json!(46);
    v["length_tuning"] = json!({"lane_index":0,"step_index":0,"side":"right","max_offset_mil":10,"end_margin_mil":5});
    v
}

#[test]
fn tuning_preserves_original_endpoints_and_reconstructs_the_same_verified_prefix() {
    let mut v = tune_input();
    for prefix in [0, 1, 4, 5] {
        v["lanes"][0]["completed_ids"] = json!(
            (0..prefix)
                .map(|i| format!("native-{i}"))
                .collect::<Vec<_>>()
        );
        let mut q = inspect(v.clone());
        let e = tuning::apply(&mut q).unwrap().unwrap();
        assert_eq!(e["state"], "candidate");
        assert_eq!(e["offset_mil"], 8.);
        assert_eq!(e["added_mil"], 16.);
        let points: Vec<_> = e["replacement_steps"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["to"].clone())
            .collect();
        assert_eq!(
            points,
            json!([{"x":5.,"y":0.},{"x":5.,"y":-8.},{"x":25.,"y":-8.},
            {"x":25.,"y":0.},{"x":30.,"y":0.}])
            .as_array()
            .unwrap()
            .clone()
        );
        let pair = geometry::review(&q).unwrap();
        assert_eq!(pair["length"]["difference_mil"], 0.);
        assert_eq!(pair["met"], true);
        let r = q.result([observed(&q, 0), observed(&q, 1)], pair).unwrap();
        assert_eq!(r["next"]["lane_index"], if prefix == 5 { 1 } else { 0 });
        assert_eq!(r["next"]["id"], "pcb.route");
    }
}

#[test]
fn tuning_spacing_grid_offset_and_selected_side_are_independent_gates() {
    let base = tune_input();
    for (key, value, reason) in [
        ("max_offset_mil", json!(7), "offset_limit"),
        ("end_margin_mil", json!(13), "end_margin_or_leg_spacing"),
        ("lane_index", json!(1), "selected_lane_not_shorter"),
    ] {
        let mut v = base.clone();
        v["length_tuning"][key] = value;
        let mut q = inspect(v);
        assert_eq!(tuning::apply(&mut q).unwrap().unwrap()["reason"], reason);
        assert_eq!(q.lanes[0].steps.len(), 1);
    }
    let mut v = base.clone();
    v["lanes"][1]["steps"][0]["to"]["x"] = json!(46.001);
    let mut q = inspect(v);
    assert_eq!(
        tuning::apply(&mut q).unwrap().unwrap()["reason"],
        "length_grid_budget"
    );
    let mut v = base.clone();
    v["length_tuning"]["side"] = json!("left");
    let mut q = inspect(v);
    assert_eq!(
        tuning::apply(&mut q).unwrap().unwrap()["state"],
        "candidate"
    );
    let pair = geometry::review(&q).unwrap();
    assert_eq!(pair["length"]["met"], true);
    assert_eq!(pair["spacing"]["met"], false);
    assert!(q.result([observed(&q, 0), observed(&q, 1)], pair).unwrap()["next"].is_null());
    let mut v = base;
    v["max_length_difference_mil"] = json!(16);
    let mut q = inspect(v);
    assert_eq!(
        tuning::apply(&mut q).unwrap().unwrap()["state"],
        "already_within_budget"
    );
    assert_eq!(q.lanes[0].steps.len(), 1);
}

#[test]
fn tuning_never_shortcuts_another_segment_on_the_same_lane() {
    let mut v = tune_input();
    v["lanes"][0]["start"] = json!({"x":45,"y":-8});
    v["lanes"][0]["steps"] = json!([{"kind":"track","to":{"x":0,"y":-8}},
        {"kind":"track","to":{"x":0,"y":0}},{"kind":"track","to":{"x":30,"y":0}}]);
    v["lanes"][1]["steps"][0]["to"]["x"] = json!(99);
    v["length_tuning"]["step_index"] = json!(2);
    let mut q = inspect(v);
    let e = tuning::apply(&mut q).unwrap().unwrap();
    assert_eq!(e["reason"], "same_lane_contact_or_length_unverified");
    assert_eq!(q.lanes[0].steps.len(), 3);
}
