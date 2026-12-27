use super::*;

fn interrupted() -> (Inspect, Value) {
    let request = Inspect {
        plan_id: format!("1-{}", "a".repeat(64)),
        project: "演示".into(),
        project_id: "p".into(),
        page_id: "page".into(),
        window_id: None,
    };
    let intent = json!({"operation":"link_project_device","save":false,"project_id":"p","library_id":"project",
        "window_id":"b".repeat(64),"page_id":"page","revision":"c".repeat(64),"inventory_sha256":"d".repeat(64),
        "terminal_count":1,"name_sha256":digest(&json!("测试器件")),
        "symbol_id":"s","footprint_id":"f","symbol_name_sha256":digest(&json!("符号")),
        "footprint_name_sha256":digest(&json!("封装")),"assets_sha256":"e".repeat(64),
        "mapping_sha256":digest(&json!([{"number":"01","pin_x":-20,"pin_y":0,"pad_x":5,"pad_y":0}]))});
    let result = json!({"operation":"link_project_device","state":"unknown","phase":"device_id_missing",
        "verified":false,"project_id":"p","page_id":"page","library_id":"project","saved":false,
        "symbol_id":"s","footprint_id":"f","window_id":intent["window_id"],"plan_id":request.plan_id,
        "before_revision":intent["revision"]});
    let status = json!({"state":"unknown","result":result,"intent":intent,"plan_id":request.plan_id,"record":"private"});
    (request, status)
}

#[test]
fn exact_projection_does_not_promote_an_unrecorded_device_or_emit_raw_content() {
    let (request, status) = interrupted();
    let input = request.input(&status).unwrap();
    assert!(!input.to_string().contains("private"));
    let mut data = json!({"association":"consistent","device_evidence":"project_search","source":"private",
        "symbol_link":"declared","footprint_link":"declared","pairing":"same_numbers",
        "assets_sha256":"e".repeat(64),"readback_sha256":"f".repeat(64),
        "mapping":[{"number":"01","pin_x":-20,"pin_y":0,"pad_x":5,"pad_y":0}],
        "items":[{"asset_type":"symbol","identity":"matched","id":"s","name":"符号","name_matches":1,"source":"read","terminals":1},
            {"asset_type":"footprint","identity":"matched","id":"f","name":"封装","name_matches":1,"source":"read","terminals":1},
            {"asset_type":"device","identity":"name_only","id":"d","name":"测试器件","name_matches":1,"source":"not_applicable",
                "terminals":null,"hidden":"private"}]});
    let v = evidence::report(&status, &input, &data).unwrap();
    assert_eq!(v["original_state"], "unknown");
    assert!(v.get("original_failure_step").is_none());
    let mut original = status.clone();
    original["result"]["failure_step"] = json!("save_response");
    let report = |s: &Value| evidence::report(s, &input, &data).unwrap();
    assert!(report(&original).get("original_failure_step").is_none());
    original["intent"]["operation"] = json!("create_project_device");
    original["result"]["operation"] = json!("create_project_device");
    original["result"]["phase"] = json!("verify_footprint");
    assert_eq!(report(&original)["original_failure_step"], "save_response");
    original["result"]["failure_step"] = json!("private");
    assert!(report(&original).get("original_failure_step").is_none());
    assert!(v["items"][2]["recorded_id"].is_null());
    assert_eq!(v["terminal_mapping"], "matches");
    assert_eq!(v["readback"], "not_recorded");
    assert_eq!(v["placement_authorized"], false);
    assert!(!v.to_string().contains("private"));
    data["mapping"][0]["number"] = json!("1");
    assert_eq!(
        evidence::report(&status, &input, &data).unwrap()["terminal_mapping"],
        "differs"
    );
    data["items"][2]["identity"] = json!("matched");
    assert!(evidence::report(&status, &input, &data).is_err());
}

#[test]
fn a_pending_intent_has_no_implicit_device_and_cannot_change_projects_or_ids() {
    let (mut request, mut status) = interrupted();
    status["result"]["symbol_id"] = json!("substitute");
    assert!(request.input(&status).is_err());
    status["result"] = Value::Null;
    status["state"] = json!("pending_or_unknown");
    let input = request.input(&status).unwrap();
    assert_eq!(input["expected"]["symbol"]["id"], "s");
    assert!(input["expected"]["device"]["id"].is_null());
    request.window_id = Some("a".repeat(64));
    assert!(request.input(&status).is_err());
    request.window_id = None;
    request.page_id = "other".into();
    assert!(request.input(&status).is_err());
    request.page_id = "page".into();
    request.project_id = "another".into();
    assert!(request.input(&status).is_err());
}
