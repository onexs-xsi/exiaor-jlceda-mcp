use super::*;

fn example() -> Value {
    json!({"project":"演示","project_id":"p","page_id":"s","library_id":"project",
        "name":"Test_R","designator":"R?","body_width":40,"body_height":40,
        "pin_length":10,"terminals":[
        {"number":"01","name":"A","side":"left","pin_y":10,"pad_x":-30,"pad_y":0,"pad_width":30,"pad_height":20},
        {"number":"02","name":"B","side":"right","direction":"passive","pin_y":-10,"pad_x":30,"pad_y":0,"pad_width":30,"pad_height":20}]})
}

fn snapshot(request: &Preview) -> Snapshot {
    let source = "{\"type\":\"DOCHEAD\"}||{\"docType\":\"SCH_PAGE\",\"uuid\":\"s\"}|\n{\"type\":\"META\"}||{}|\n";
    Snapshot {
        info: editor::Info {
            project: "演示".into(),
            project_id: "p".into(),
            editor_version: "4".into(),
            mode: "desktop".into(),
            session: "one".into(),
        },
        tab: "t".into(),
        source: source.into(),
        guard: "g".into(),
        revision: document_revision(source, "s", "SCH_PAGE").unwrap(),
        inventory: "2".repeat(64),
        layout: request.layout().unwrap(),
        continuation: None,
    }
}

#[test]
fn validate_one_contact_per_number_without_crossing_pad_edges() {
    let args = example();
    let parsed: Preview = serde_json::from_value(args.clone()).unwrap();
    let layout = parsed.layout().unwrap();
    assert_eq!(layout[0]["pin_x"], -30);
    assert_eq!(layout[0]["pin_rotation"], 180);
    assert_eq!(layout[1]["pin_rotation"], 0);
    assert_eq!(layout[1]["direction"], "Passive");
    for (key, value) in [
        ("number", json!("01")),
        ("pin_y", json!(20)),
        ("pad_x", json!(0)),
        ("pad_width", json!(0)),
        ("pad_y", json!(i32::MIN)),
    ] {
        let mut changed = args.clone();
        changed["terminals"][1][key] = value;
        assert!(
            serde_json::from_value::<Preview>(changed)
                .unwrap()
                .layout()
                .is_err()
        );
    }
    for (key, value) in [
        ("library_id", json!("p")),
        ("name", json!("Bad | title")),
        ("body_width", json!(31)),
        ("supplier_part", json!("C123?")),
    ] {
        let mut changed = args.clone();
        changed[key] = value;
        assert!(
            serde_json::from_value::<Preview>(changed)
                .unwrap()
                .layout()
                .is_err()
        );
    }
}

#[test]
fn pad_grid_preserves_integer_json_and_rejects_off_grid_values_without_rounding() {
    let mut original = example();
    original["terminals"][0]["direction"] = json!("undefined");
    let old: Preview = serde_json::from_value(original.clone()).unwrap();
    assert_eq!(json!(old), original);
    let mut as_floats = original.clone();
    as_floats["terminals"][0]["pad_x"] = json!(-30.0);
    as_floats["terminals"][0]["pad_y"] = json!(-0.0);
    let normalized: Preview = serde_json::from_value(as_floats).unwrap();
    assert_eq!(json!(normalized), original);
    assert_eq!(
        digest(&old.layout().unwrap()),
        digest(&normalized.layout().unwrap())
    );

    for (key, value) in [
        ("pad_x", -30.0001),
        ("pad_y", 0.0001),
        ("pad_width", 19.6851),
        ("pad_height", 25.5909),
        ("pad_x", 100000.001),
        ("pad_height", 10000.001),
        ("pad_width", 0.999),
    ] {
        let mut changed = original.clone();
        changed["terminals"][0][key] = json!(value);
        let r: Preview = serde_json::from_value(changed).unwrap();
        assert!(r.layout().is_err(), "{key} = {value}");
    }
    original["terminals"][0]["pin_y"] = json!(10.001);
    assert!(serde_json::from_value::<Preview>(original).is_err());
}

#[test]
fn thousandth_mil_edges_count_corner_contact_and_preserve_one_tick_clearance() {
    let mut args = example();
    for (i, x, y) in [(0usize, -9.842, -12.795), (1, 9.843, 12.796)] {
        let t = &mut args["terminals"][i];
        t["pad_x"] = json!(x);
        t["pad_y"] = json!(y);
        t["pad_width"] = json!(19.685);
        t["pad_height"] = json!(25.591);
    }
    let touching: Preview = serde_json::from_value(args.clone()).unwrap();
    assert!(touching.layout().is_err());
    args["terminals"][1]["pad_x"] = json!(9.844);
    let separated: Preview = serde_json::from_str(&args.to_string()).unwrap();
    let s = snapshot(&separated);
    assert_eq!(s.layout[0]["pad_y"], -12.795);
    assert_eq!(s.layout[1]["pad_width"], 19.685);
    assert_eq!(s.layout[1]["pad_height"], 25.591);
    let normalized: Preview =
        serde_json::from_str(&serde_json::to_string(&separated).unwrap()).unwrap();
    assert_eq!(
        normalized.plan(&snapshot(&normalized), 1000),
        separated.plan(&s, 1000)
    );
    args["terminals"][1]["pad_x"] = json!(9.845);
    let moved: Preview = serde_json::from_value(args).unwrap();
    assert_ne!(
        moved.plan(&snapshot(&moved), 1000),
        separated.plan(&s, 1000)
    );
}

#[test]
fn plan_and_receipt_bind_both_geometry_and_library_identity() {
    let request: Preview = serde_json::from_value(example()).unwrap();
    let mut s = snapshot(&request);
    let plan_id = request.plan(&s, 1000);
    s.inventory = "3".repeat(64);
    assert_ne!(plan_id, request.plan(&s, 1000));
    s.inventory = "2".repeat(64);
    let apply = Apply { request, plan_id };
    let intent = apply.intent(&s, 10);
    let mut reply = json!({"library_id":"project","phase":"complete","state":"verified",
        "verified":true,"device_evidence":"project_search","name":apply.request.name,"readback_sha256":"3".repeat(64),
        "symbol_id":"A","footprint_id":"B","device_id":"C","layout":s.layout,"after_source":s.source});
    let mut result = apply.receipt(&intent, &s.layout, reply.clone());
    assert!(consistent(&intent, &result));
    assert!(result.get("failure_step").is_none());
    let mut contradictory = reply.clone();
    contradictory["failure_step"] = json!("save_response");
    assert_eq!(
        apply.receipt(&intent, &s.layout, contradictory)["state"],
        "unknown"
    );
    let mut interrupted = json!({"state":"unknown","verified":false,"phase":"verify_symbol",
        "symbol_id":"A","failure_step":"save_response","exception":"private"});
    let partial = apply.receipt(&intent, &s.layout, interrupted.clone());
    assert_eq!(partial["failure_step"], "save_response");
    assert_eq!(partial["phase"], "verify_symbol");
    assert_eq!(partial["state"], "unknown");
    assert!(!partial.to_string().contains("private"));
    for bad in [
        json!("private"),
        json!({"step":"project_source"}),
        Value::Null,
    ] {
        interrupted["failure_step"] = bad;
        assert!(
            apply
                .receipt(&intent, &s.layout, interrupted.clone())
                .get("failure_step")
                .is_none()
        );
    }
    result["device_id"] = json!("A");
    assert!(!consistent(&intent, &result));
    reply["layout"][0]["pin_y"] = json!(-10);
    let unknown = apply.receipt(&intent, &s.layout, reply);
    assert_eq!(unknown["state"], "unknown");
    assert_eq!(unknown["device_id"], "C");
    assert!(unknown.get("layout").is_none());
    assert_eq!(
        apply.receipt(&intent, &s.layout, Value::Null)["verified"],
        false
    );
}

fn interrupted() -> (Preview, Value, Value) {
    let request: Preview = serde_json::from_value(example()).unwrap();
    let s = snapshot(&request);
    let first = Apply {
        plan_id: request.plan(&s, 1000),
        request,
    };
    assert!(json!(first.request).get("continue_plan_id").is_none());
    let mut intent = first.intent(&s, 10);
    assert!(intent.get("continue_plan_id").is_none());
    let result = first.receipt(
        &intent,
        &s.layout,
        json!({"state":"unknown","verified":false,
        "phase":"inspect_symbol","symbol_id":"sym"}),
    );
    assert!(result.get("continue_plan_id").is_none());
    // Lease::begin adds the source hash after the intent was prepared.
    intent["backup_sha256"] = json!(sha256(s.source.as_bytes()));
    let record = json!({"backup_verified":true,"recovery":{"revision_matches":true},"state":"unknown",
        "plan_id":first.plan_id,"intent":intent,"result":result});
    let mut next = first.request;
    next.continue_plan_id = Some(first.plan_id);
    (next, s.layout, record)
}

#[test]
fn resumed_success_keeps_the_predecessors_id_even_if_the_reply_conflicts() {
    let (r, layout, prior) = interrupted();
    let s = snapshot(&r);
    let a = Apply {
        plan_id: r.plan(&s, 2000),
        request: r,
    };
    let mut i = a.intent(&s, 20);
    i["continue_plan_id"] = prior["plan_id"].clone();
    i["continued_from_phase"] = json!("inspect_symbol");
    i["continued_count"] = json!(1);
    i["continued_symbol_id"] = json!("sym");
    i["continuation_sha256"] = json!("5".repeat(64));
    i["continued_record_sha256"] = json!("6".repeat(64));
    let mut reply = json!({"library_id":"project","phase":"complete","state":"verified",
        "verified":true,"device_evidence":"project_search","name":a.request.name,"readback_sha256":"3".repeat(64),
        "symbol_id":"sym","footprint_id":"fp","device_id":"dev","layout":layout,"after_source":s.source});
    let verified = a.receipt(&i, &layout, reply.clone());
    assert!(consistent(&i, &verified));
    assert_eq!(verified["continue_plan_id"], prior["plan_id"]);
    reply["symbol_id"] = json!("other");
    let unknown = a.receipt(&i, &layout, reply);
    assert_eq!(unknown["state"], "unknown");
    assert_eq!(unknown["phase"], "transport");
    assert_eq!(unknown["symbol_id"], "sym");
    assert!(unknown.get("device_id").is_none());
}

#[test]
fn interrupted_continuation_must_have_made_progress() {
    let (r, layout, mut prior) = interrupted();
    let earlier = format!("500-{}", "f".repeat(64));
    for key in ["intent", "result"] {
        prior[key]["continue_plan_id"] = json!(earlier);
        prior[key]["continued_from_phase"] = json!("inspect_symbol");
    }
    prior["intent"]["continued_symbol_id"] = json!("sym");
    prior["intent"]["continued_count"] = json!(1);
    prior["intent"]["continuation_sha256"] = json!("5".repeat(64));
    prior["intent"]["continued_record_sha256"] = json!("6".repeat(64));
    assert!(r.check_previous(&layout, &prior).is_none());
    prior["result"]["phase"] = json!("verify_symbol");
    assert!(r.check_previous(&layout, &prior).is_some());
    prior["result"]["symbol_id"] = json!("other");
    assert!(r.check_previous(&layout, &prior).is_none());
}

#[test]
fn a_checkpoint_is_not_permission_to_retry_dispatched_writes() {
    let (r, layout, mut prior) = interrupted();
    assert_eq!(
        r.check_previous(&layout, &prior).unwrap(),
        json!({"phase":"inspect_symbol","created":{"symbol_id":"sym"},"pending_source":"symbol"})
    );
    for phase in [
        "prepare",
        "transport",
        "complete",
        "create_symbol",
        "create_footprint",
        "write_symbol",
        "write_footprint",
        "verify_footprint",
        "verify_device",
        "bind_device",
    ] {
        prior["result"]["phase"] = json!(phase);
        assert!(r.check_previous(&layout, &prior).is_none(), "{phase}");
    }
    prior["result"]["phase"] = json!("verify_symbol");
    assert!(r.check_previous(&layout, &prior).unwrap()["pending_source"].is_null());
    prior["result"]["phase"] = json!("inspect_footprint");
    prior["result"]["footprint_id"] = json!("sym");
    assert!(r.check_previous(&layout, &prior).is_none());
    prior["result"]["footprint_id"] = json!("fp");
    assert_eq!(
        r.check_previous(&layout, &prior).unwrap()["pending_source"],
        "footprint"
    );
    prior["result"]["device_id"] = json!("dev");
    assert!(r.check_previous(&layout, &prior).is_none());
    prior["result"]["phase"] = json!("verify_device");
    assert!(r.check_previous(&layout, &prior).unwrap()["pending_source"].is_null());
}

#[test]
fn match_the_prior_design_backup_and_exact_target() {
    let (r, layout, prior) = interrupted();
    for (key, v) in [
        ("name", json!("another")),
        ("designator", json!("X?")),
        ("supplier_part", json!("C1")),
        ("body_height", json!(42)),
        ("page_id", json!("other")),
        ("project_id", json!("other")),
        ("window_id", json!("a".repeat(64))),
    ] {
        let mut args = json!(r);
        args[key] = v;
        let changed: Preview = serde_json::from_value(args).unwrap();
        assert!(changed.check_previous(&layout, &prior).is_none(), "{key}");
    }
    let mut args = example();
    args["continue_plan_id"] = Value::Null;
    assert!(serde_json::from_value::<Preview>(args).is_err());
    let mut other = layout.clone();
    other[0]["pad_width"] = json!(31);
    assert!(r.check_previous(&other, &prior).is_none());
    for path in [
        "/backup_verified",
        "/recovery/revision_matches",
        "/intent/inventory_sha256",
        "/result/verified",
        "/result/phase",
        "/result/symbol_id",
        "/result/before_revision",
    ] {
        let mut changed = prior.clone();
        *changed.pointer_mut(path).unwrap() = Value::Null;
        assert!(r.check_previous(&layout, &changed).is_none(), "{path}");
    }
}
