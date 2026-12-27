use super::*;

fn fixture() -> (Inspect, Value, Value) {
    let request = Inspect {
        project: "示例".into(),
        project_id: "demo".into(),
        page_id: "page".into(),
        window_id: None,
        plan_id: format!("2-{}", "a".repeat(64)),
    };
    let mut intent = json!({"operation":"place_project_device","project_id":"demo","page_id":"page","window_id":"b".repeat(64),
        "creation_plan_id":format!("1-{}","c".repeat(64)), "library_id":"project","device_id":"d","symbol_id":"s","footprint_id":"f"});
    let mut result = intent.clone();
    let pins = json!([{"number":"Z","x":50.5,"y":60},{"number":"01","x":80.5,"y":60}]);
    intent.as_object_mut().unwrap().extend(
        json!({"save":false,"revision":"d".repeat(64),"tab_id":"tab",
        "readback_sha256":"e".repeat(64),"pins_sha256":digest(&pins),"designator_template":"J?",
        "terminal_count":2,"x":65.5,"y":60,"rotation":0,"mirror":false})
        .as_object()
        .unwrap()
        .clone(),
    );
    result.as_object_mut().unwrap().extend(
        json!({"plan_id":request.plan_id,"state":"unknown","phase":"readback",
        "verified":false,"saved":false,"primitive_id":"inst","before_revision":intent["revision"],
        "independent_persistence_verified":false})
        .as_object()
        .unwrap()
        .clone(),
    );
    let status = json!({"state":"unknown","plan_id":request.plan_id,"intent":intent,"result":result,"record":"private"});
    let reference = json!({"status":"matches","live":"matches","names":"matches","source":"matches",
        "attribute":"matches","owner":"empty","extra":"private"});
    let pose = json!({"x":65.5,"y":60,"rotation":0,"mirror":false});
    let mut data = json!({"source_status":"present","instance":"present","annotation":"pending","unit":"part_id",
        "flags":"matches","supplier":"matches","pose":pose,"listed_pose":pose,"source_pose":pose,"pose_state":"matches",
        "references":{"device":reference,"symbol":reference,"footprint":reference},
        "pins":[pins[1],pins[0]],"quality":"observed","count":2,
        "library_scope":"matched","library":{"pins":pins,"content":"f".repeat(64),"readback_sha256":"0".repeat(64),
            "layout":[],"definition":["J?",null,40,40]}});
    data["references"]["footprint"]["source"] = json!("empty");
    (request, status, data)
}

#[test]
fn changed_envelope_and_unqualified_references_do_not_hide_exact_pin_evidence() {
    let (_, status, mut data) = fixture();
    let q = json!({"readback_sha256":status["intent"]["readback_sha256"]});
    let v = report::summarize(&status, &q, &data).unwrap();
    assert_eq!(v["original_state"], "unknown");
    assert_eq!(v["current"], "matches");
    assert_eq!(v["checks"]["readback"], "differs");
    assert_eq!(v["checks"]["library_content"], "unknown");
    assert_eq!(v["checks"]["pins"], "matches");
    assert_eq!(v["items"][0]["number"], "Z");
    assert_eq!(v["record_updated"], false);
    assert_eq!(v["replay_authorized"], false);
    assert!(!v.to_string().contains("private"));
    data["pins"][0]["x"] = json!(81);
    let v = report::summarize(&status, &q, &data).unwrap();
    assert_eq!(v["current"], "differs");
    assert_eq!(v["items"][1]["status"], "differs");
    // A changed definition is not a new baseline.
    data["library"]["pins"][1]["x"] = json!(81);
    let v = report::summarize(&status, &q, &data).unwrap();
    assert_eq!(v["current"], "unknown");
    assert_eq!(v["checks"]["pins"], "unknown");
    assert!(v["items"][0]["expected_x"].is_null());
}

#[test]
fn no_upstream_receipt_still_allows_an_exact_direct_pin_digest_but_no_guessing() {
    let (mut request, mut status, mut data) = fixture();
    let q = request.input(&status, &Value::Null).unwrap();
    assert!(q["readback_sha256"].is_null());
    assert!(!q.to_string().contains("private"));
    data["library"] = Value::Null;
    data["library_scope"] = json!("not_bound");
    data["pins"].as_array_mut().unwrap().reverse();
    let v = report::summarize(&status, &q, &data).unwrap();
    assert_eq!(v["checks"]["pins"], "matches");
    assert_eq!(v["current"], "unknown");
    request.window_id = Some("0".repeat(64));
    assert!(request.input(&status, &Value::Null).is_err());
    request.window_id = None;
    status["result"]["primitive_id"] = Value::Null;
    assert!(request.input(&status, &Value::Null).is_err());
}

#[test]
fn reordered_ic_pins_need_the_original_digest_even_when_the_library_is_unavailable() {
    let (request, mut status, mut data) = fixture();
    let pins: Vec<_> = (1..=14)
        .map(|n| json!({"number":n.to_string(),"x":n * 10,"y":30.5}))
        .collect();
    status["intent"]["terminal_count"] = json!(14);
    status["intent"]["pins_sha256"] = json!(digest(&json!(pins)));
    data["library"] = Value::Null;
    data["library_scope"] = json!("not_bound");
    data["count"] = json!(14);
    data["pins"] = json!(pins.iter().rev().collect::<Vec<_>>());
    let q = request.input(&status, &Value::Null).unwrap();
    let legacy = report::summarize(&status, &q, &data).unwrap();
    assert_eq!(legacy["checks"]["pins"], "unknown");

    let order = library_place::pin_order_v1(&pins);
    assert_eq!(order, [0, 9, 10, 11, 12, 13, 1, 2, 3, 4, 5, 6, 7, 8]);
    status["intent"]["pin_order_v1"] = json!(order);
    let q = request.input(&status, &Value::Null).unwrap();
    let v = report::summarize(&status, &q, &data).unwrap();
    assert_eq!(v["checks"]["pins"], "matches");
    assert_eq!(v["pins_sha256"], status["intent"]["pins_sha256"]);
    assert_eq!(v["items"][9]["number"], "10");
    assert_eq!(v["original_state"], "unknown");
    assert_eq!(v["current"], "unknown");
    assert_eq!(v["record_updated"], false);
    assert_eq!(v["replay_authorized"], false);

    for (field, value) in [("number", json!("014")), ("x", json!(140.5))] {
        let mut changed = data.clone();
        changed["pins"][0][field] = value;
        let v = report::summarize(&status, &q, &changed).unwrap();
        assert_eq!(v["checks"]["pins"], "unknown");
        assert!(v["items"][0]["expected_x"].is_null());
    }
    data["pins"][0]["number"] = json!("13");
    assert!(report::summarize(&status, &q, &data).is_err());
}

#[test]
fn unknown_repeat_keeps_its_creation_and_predecessor_distinct() {
    let (request, mut status, _) = fixture();
    let previous = format!("7-{}", "7".repeat(64));
    for key in ["intent", "result"] {
        status[key]["previous_placement_plan_id"] = json!(previous);
        status[key]["previous_receipt_sha256"] = json!("8".repeat(64));
        status[key]["creation_readback_sha256"] = json!("9".repeat(64));
    }
    status["intent"]["previous_library_content_sha256"] = json!("a".repeat(64));
    assert_eq!(
        request.placement(&status).unwrap(),
        status["intent"]["creation_plan_id"].as_str().unwrap()
    );
    // Missing upstream evidence can never turn a later observation into an
    // authorization to place again, even if the instance is still present.
    assert!(
        request
            .input(&status, &Value::Null)
            .unwrap()
            .get("readback_sha256")
            .is_none()
    );
    status["result"]["previous_receipt_sha256"] = json!("0".repeat(64));
    assert!(request.placement(&status).is_err());
}

#[test]
fn placement_order_must_be_a_complete_permutation_if_present() {
    let (request, mut status, data) = fixture();
    for order in [
        Value::Null,
        json!([1]),
        json!([0, 0]),
        json!([0, 2]),
        json!(["1", 0]),
    ] {
        status["intent"]["pin_order_v1"] = order;
        assert!(request.input(&status, &Value::Null).is_err());
    }
    status["intent"]["pin_order_v1"] = json!([1, 0]);
    request.placement(&status).unwrap();
    // This fixture includes a library projection, so the read needs its upstream binding.
    let q = json!({"readback_sha256":status["intent"]["readback_sha256"]});
    assert_eq!(
        report::summarize(&status, &q, &data).unwrap()["checks"]["pins"],
        "matches"
    );
    // A different valid permutation contradicts the original, digest-verified layout.
    status["intent"]["pin_order_v1"] = json!([0, 1]);
    assert!(report::summarize(&status, &q, &data).is_err());
}
