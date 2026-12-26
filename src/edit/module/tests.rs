use super::*;

fn template() -> Value {
    json!({
        "project":"fixture","project_id":"project","page_id":"page","origin":[50,-40],
        "parts":[
            {"alias":"left","device_id":"demo","expected_part":"C1","at":[-10,0]},
            {"alias":"right","device_id":"demo","expected_part":"C1","at":[20,30],"rotation":90,"mirror":true}
        ],
        "wires":[{"net":"S","from":{"alias":"left","pin_number":"1"},"to":{"alias":"right","pin_number":"2"},"via":[[20,0]]}]
    })
}

fn plan(data: Value) -> Plan {
    serde_json::from_value(data).unwrap()
}

fn placements() -> Value {
    json!([{"alias":"left","primitive_id":"p1"},{"alias":"right","primitive_id":"p2"}])
}

fn routes() -> Value {
    json!([[
        {"component_id":"p1","pin_id":"t","point":[45,-40]},
        {"component_id":"p2","pin_id":"t","point":[70,-5]}
    ]])
}
fn array_template() -> Value {
    let mut data = template();
    data["wires"] = json!([]);
    data["repeat"] = json!({"count":3,"step":[40,-5]});
    data
}

#[test]
fn arrays_expose_absolute_positions_but_still_prepare_one_ordinary_step() {
    let mut data = array_template();
    data["placements"] = placements();
    let mut p = plan(data);
    p.expand().unwrap();
    let input = p.input().unwrap();
    let all = p.expanded_parts().unwrap();
    assert_eq!(all.as_array().unwrap().len(), 6);
    assert_eq!(all[0]["alias"], "left");
    assert_eq!(all[2]["alias"], "left@2");
    assert_eq!(
        all[5],
        json!({"copy":3,"alias":"right@3","x":150,"y":-20,
        "rotation":90,"mirror":true})
    );
    assert_eq!(p.progress()["step"]["alias"], "left@2");
    assert_eq!(input["parts"][1]["id"], "p2");
    assert_eq!(input["parts"][2]["id"], Value::Null);
    assert_eq!(input["wires"], json!([]));
    let req = json!(p.next(Value::Null).unwrap().unwrap());
    assert_eq!(req["change"]["kind"], "add_part");
    assert_eq!(req["change"]["x"], 80.0);
    assert_eq!(req["change"]["y"], -45.0);
    assert_eq!(req["save"], false);
    assert!(req.get("repeat").is_none());
}

#[test]
fn expansion_rejects_overlap_overflow_implicit_nets_and_ambiguous_aliases() {
    for step in [json!([0, 0]), json!([30, 30]), json!([i32::MAX, 1])] {
        let mut data = array_template();
        data["repeat"]["step"] = step;
        let mut p = plan(data);
        assert!(p.expand().is_err() || p.input().is_err());
    }
    for count in [0, 1, 17] {
        let mut data = array_template();
        data["repeat"]["count"] = json!(count);
        assert!(plan(data).expand().is_err());
    }
    let mut data = array_template();
    data["parts"][0]["alias"] = json!("left@2");
    assert!(plan(data).expand().is_err());
    let mut data = template();
    data["repeat"] = array_template()["repeat"].clone();
    assert!(plan(data).expand().is_err());
    let mut data = array_template();
    data["origin"][0] = json!(i32::MAX - 60);
    assert!(plan(data).expand().is_err());
    let mut data = array_template();
    data["parts"] = json!(vec![data["parts"][0].clone(); 22]);
    assert!(plan(data).expand().is_err());
    let mut data = array_template();
    data["placements"] = json!([{"alias":"left@2","primitive_id":"p"}]);
    let mut p = plan(data);
    p.expand().unwrap();
    assert!(p.input().is_err());
}

#[test]
fn each_preview_step_preserves_the_optional_window_selection() {
    let mut data = template();
    let req = plan(data.clone()).next(Value::Null).unwrap().unwrap();
    assert!(json!(req).get("window_id").is_none());
    data["window_id"] = json!("b".repeat(64));
    let req = plan(data.clone()).next(Value::Null).unwrap().unwrap();
    assert_eq!(json!(req)["window_id"], data["window_id"]);
    data["placements"] = placements();
    let wire = plan(data.clone()).next(routes()).unwrap().unwrap();
    assert_eq!(json!(wire)["window_id"], data["window_id"]);
}

#[test]
fn placements_advance_by_prefix_and_never_save_implicitly() {
    let first = plan(template());
    assert!(first.input().is_ok());
    let req = first.next(Value::Null).unwrap().unwrap();
    let encoded = json!(req);
    assert_eq!(encoded["save"], false);
    assert_eq!(encoded["change"]["x"], 40.0);
    assert_eq!(encoded["change"]["y"], -40.0);
    assert_eq!(first.progress()["remaining"].as_array().unwrap().len(), 3);
    let mut data = template();
    data["placements"] = json!([placements()[0]]);
    data["save"] = json!(true);
    let second = plan(data);
    second.input().unwrap();
    let req = second.next(Value::Null).unwrap().unwrap();
    assert_eq!(second.progress()["step"]["alias"], "right");
    assert_eq!(json!(req)["change"]["rotation"], 90);
    assert_eq!(json!(req)["change"]["mirror"], true);
    assert!(req.save);
}

#[test]
fn resolved_terminals_use_the_normal_wire_request_and_completion_has_no_plan() {
    let mut data = template();
    data["placements"] = placements();
    let wiring = plan(data.clone());
    let input = wiring.input().unwrap();
    assert_eq!(input["wires"][0]["via"], json!([[70, -40]]));
    let req = wiring.next(routes()).unwrap().unwrap();
    let payload = json!(req);
    assert_eq!(
        payload["change"]["edit"]["points"],
        json!([[45, -40], [70, -40], [70, -5]])
    );
    assert_eq!(
        payload["change"]["edit"]["pins"][1],
        json!({"component_id":"p2","pin_id":"t"})
    );
    let decoded: Request = serde_json::from_value(payload).unwrap();
    decoded.validate().unwrap();
    let mut stale = routes();
    stale[0][0]["component_id"] = json!("p2");
    assert!(wiring.next(stale).is_err());
    data["wire_ids"] = json!(["w"]);
    data["save"] = json!(true);
    let done = plan(data);
    done.input().unwrap();
    assert!(done.next(routes()).unwrap().is_none());
    let result = done.progress();
    assert_eq!(result["complete"], true);
    assert_eq!(result["prior_execution_verified"], false);
    assert_eq!(result["persistence_verified"], false);
    assert_eq!(result["confirmed"][2]["primitive_id"], "w");
    assert_eq!(result["remaining"], json!([]));
    assert!(result["step"].is_null() && result["plan_id"].is_null() && result["request"].is_null());
}

#[test]
fn invalid_fixed_segments_stop_even_before_the_first_placement() {
    for bends in [
        json!([[0, 0], [0, 0]]),
        json!([[0, 0], [1, 1]]),
        json!([[0, 0], [5, 0], [7, 0]]),
        json!([[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]),
    ] {
        let mut data = template();
        data["wires"][0]["via"] = bends;
        assert!(plan(data).input().is_err());
    }
    let mut data = template();
    data["wires"][0]["via"] = json!([[0, 0], [10, 0], [10, 10]]);
    data["wires"]
        .as_array_mut()
        .unwrap()
        .push(json!({"net":"T","from":{"alias":"left","pin_number":"3"},
        "to":{"alias":"right","pin_number":"4"},"via":[]}));
    for bends in [
        json!([[4, 0]]),
        json!([[5, -1], [5, 1]]),
        json!([[10, 10], [15, 10]]),
    ] {
        data["wires"][1]["via"] = bends;
        assert!(plan(data.clone()).input().is_err());
    }
    data["wires"][1]["via"] = json!([[0, 1], [9, 1]]);
    assert!(plan(data).input().is_ok());
}

#[test]
fn invalid_bindings_ids_aliases_and_coordinate_overflow_stop_before_query() {
    for bindings in [
        json!({"placements":[placements()[1]]}),
        json!({"placements":[placements()[0]],"wire_ids":["w"]}),
        json!({"placements":placements(),"wire_ids":["p2"]}),
        json!({"placements":placements(),"wire_ids":["w","v"]}),
        json!({"placements":[placements()[0],{"alias":"right","primitive_id":"p1"}]}),
        json!({"origin":[i32::MAX,0]}),
    ] {
        let mut data = template();
        data.as_object_mut()
            .unwrap()
            .extend(bindings.as_object().unwrap().clone());
        assert!(plan(data).input().is_err());
    }
    let mut data = template();
    data["parts"][1]["alias"] = json!("left");
    assert!(plan(data).input().is_err());
    let mut data = template();
    data["wires"][0]["from"]["pin_id"] = json!("untrusted");
    assert!(serde_json::from_value::<Plan>(data).is_err());
    let mut data = template();
    data["wires"][0]["from"]["alias"] = json!("other");
    assert!(plan(data).input().is_err());
}

#[test]
fn even_confirmed_wires_must_satisfy_ordinary_path_rules() {
    let mut data = template();
    data["placements"] = placements();
    data["wire_ids"] = json!(["w"]);
    data["wires"][0]["via"] = json!([]);
    let done = plan(data);
    done.input().unwrap();
    assert!(done.next(routes()).is_err());
}

#[test]
fn a_fixed_partial_path_uses_the_same_geometry_rules_as_an_ordinary_wire() {
    let mut value = template();
    value["placements"] = json!([placements()[0]]);
    // Absolute bend is [70,-40]. The left terminal has already been observed.
    let p = plan(value.clone());
    p.validate_known_paths(json!([{"index":0,"points":[[45,-40],[70,-40]]}]))
        .unwrap();
    for paths in [
        json!([]),
        json!([{"index":1,"points":[[45,-40],[70,-40]]}]),
        json!([{"index":0,"points":[[45,-40],[70,0]]}]),
        json!([{"index":0,"points":[[70,-40],[70,-40]]}]),
        json!([{"index":0,"points":[[45,-39],[70,-40]]}]),
    ] {
        assert!(p.validate_known_paths(paths).is_err());
    }
    value["wires"][0]["via"] = json!([]);
    let unknown = plan(value.clone());
    unknown.validate_known_paths(json!([])).unwrap();
    let third = json!({"alias":"later","device_id":"demo","expected_part":"C1","at":[30,45]});
    value["parts"].as_array_mut().unwrap().push(third);
    value["placements"] = placements();
    let ends = plan(value);
    ends.validate_known_paths(json!([{"index":0,"points":[[45,-40],[70,-40]]}]))
        .unwrap();
    assert!(
        ends.validate_known_paths(json!([{"index":0,"points":[[45,-40],[70,-5]]}]))
            .is_err()
    );
}
