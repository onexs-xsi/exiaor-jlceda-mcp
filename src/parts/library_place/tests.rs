use super::*;

fn request() -> Preview {
    serde_json::from_value(json!({"project":"示例","project_id":"demo","page_id":"target",
        "creation_plan_id":format!("1-{}","a".repeat(64)),"x":100.5,"y":-80.5,"rotation":90,"mirror":true})).unwrap()
}

#[test]
fn project_pins_exactly_on_the_doubled_grid_and_reject_overflow() {
    let mut r = request();
    let mut serialized = json!(r);
    assert!(serialized.get("previous_placement_plan_id").is_none());
    serialized["previous_placement_plan_id"] = Value::Null;
    assert!(serde_json::from_value::<Preview>(serialized).is_err());
    let layout = json!([{"number":"01","pin_x":-30,"pin_y":10}]);
    let binding = json!({"terminal_count":1});
    assert!(r.validate().is_ok());
    assert_eq!(
        r.project(&layout, &binding).unwrap(),
        json!([{"number":"01","x":110.5,"y":-110.5}])
    );
    r.x = 10.25;
    assert!(r.validate().is_err());
    r.x = (i32::MAX as f64) / 2.0;
    assert!(r.validate().is_ok());
    assert!(r.project(&layout, &binding).is_err());
    r.x = 0.;
    r.previous_placement_plan_id = Some(r.creation_plan_id.clone());
    assert!(r.validate().is_err());
}

#[test]
fn independent_placement_needs_a_verified_local_creation_from_the_same_project_window() {
    let mut r = request();
    let window = "a".repeat(64);
    let common = json!({"operation":"create_project_device","project_id":"demo","window_id":window,
        "library_id":"project","page_id":"previous","layout_sha256":"b".repeat(64),"terminal_count":1,
        "definition_sha256":"c".repeat(64)});
    let mut intent = common.clone();
    intent["inventory_sha256"] = json!("d".repeat(64));
    intent["revision"] = json!("e".repeat(64));
    intent["save"] = json!(false);
    intent["name_sha256"] = json!(digest(&json!("测试")));
    let mut result = common;
    result.as_object_mut().unwrap().extend(json!({"name":"测试","symbol_id":"sym","footprint_id":"fp","device_id":"dev",
        "plan_id":r.creation_plan_id,"before_revision":intent["revision"],"after_revision":intent["revision"],
        "readback_sha256":"f".repeat(64),"verified":true,"phase":"complete","state":"verified",
        "independent_persistence_verified":false,"device_evidence":"project_search","saved":false})
        .as_object().unwrap().clone());
    let mut status = json!({"state":"verified","backup_verified":true,"recovery":{"revision_matches":true},"intent":intent,"result":result});
    assert_eq!(r.binding(&status).unwrap()["window_id"], window);
    r.window_id = Some("b".repeat(64));
    assert!(r.binding(&status).is_err());
    r.window_id = None;
    status["backup_verified"] = json!(false);
    assert!(r.binding(&status).is_err());
    status["backup_verified"] = json!(true);
    status["result"]["state"] = json!("unknown");
    assert!(r.binding(&status).is_err());
}

#[test]
fn linked_asset_names_and_mapping_are_bound_before_projecting_native_points() {
    let r = request();
    let layout = json!([{"number":"01","pin_x":-30.5,"pin_y":10,"pad_x":12.75,"pad_y":0}]);
    let common = json!({"operation":"link_project_device","library_id":"project","project_id":"demo",
        "page_id":"before","window_id":"1".repeat(64),"symbol_id":"sym","footprint_id":"fp",
        "terminal_count":1,"inventory_sha256":"2".repeat(64),"assets_sha256":"3".repeat(64),
        "mapping_sha256":digest(&layout)});
    let mut intent = common.clone();
    intent["save"] = json!(false);
    intent["revision"] = json!("4".repeat(64));
    intent["name_sha256"] = json!(digest(&json!("测试")));
    intent["symbol_name_sha256"] = json!(digest(&json!("自有符号")));
    intent["footprint_name_sha256"] = json!(digest(&json!("自有封装")));
    let mut result = common;
    result.as_object_mut().unwrap().extend(
        json!({"plan_id":r.creation_plan_id,
        "state":"verified","verified":true,"phase":"complete","saved":false,
        "independent_persistence_verified":false,"name":"测试","device_id":"d",
        "symbol_name":"自有符号","footprint_name":"自有封装","device_evidence":"project_search",
        "readback_sha256":"5".repeat(64),"before_revision":intent["revision"],
        "after_revision":intent["revision"]})
        .as_object()
        .unwrap()
        .clone(),
    );
    let mut record = json!({"state":"verified","backup_verified":true,"recovery":{"revision_matches":true},
        "intent":intent,"result":result});
    let binding = r.binding(&record).unwrap();
    assert_eq!(binding["mapping_sha256"], digest(&layout));
    assert_eq!(
        r.project(&layout, &binding).unwrap(),
        json!([{"number":"01","x":110.5,"y":-111}])
    );
    let mut off_grid = layout;
    off_grid[0]["pin_x"] = json!(-30.25);
    assert!(r.project(&off_grid, &binding).is_err());
    for key in [
        "symbol_name",
        "footprint_name",
        "mapping_sha256",
        "assets_sha256",
        "device_id",
    ] {
        let mut changed = record.clone();
        changed["result"][key] = json!("sym");
        assert!(r.binding(&changed).is_err());
    }
    for key in ["symbol_name", "footprint_name"] {
        record["result"].as_object_mut().unwrap().remove(key);
        record["intent"]
            .as_object_mut()
            .unwrap()
            .remove(&format!("{key}_sha256"));
    }
    assert!(super::super::library_link::consistent(
        &record["intent"],
        &record["result"]
    ));
    assert!(r.binding(&record).is_err());
}

#[test]
fn receipt_binds_every_measured_pin_and_distinguishes_unassigned_uid() {
    let (a, s, mut reply) = successful_sample();
    let intent = a.intent(&s, 10);
    let verified = a.receipt(&intent, reply.clone());
    assert!(consistent(&intent, &verified));
    assert_eq!(verified["uid_pending"], true);
    assert_eq!(verified["designator_pending"], true);
    assert!(verified.get("previous_placement_plan_id").is_none());
    reply["pins"][0]["x"] = json!(110);
    let unknown = a.receipt(&intent, reply);
    assert_eq!(unknown["state"], "unknown");
    assert_eq!(unknown["primitive_id"], "p");
    assert!(unknown.get("source").is_none());
}

fn successful_sample() -> (Apply, Snapshot, Value) {
    let r = request();
    let before = "{\"type\":\"DOCHEAD\"}||{\"docType\":\"SCH_PAGE\",\"uuid\":\"target\"}|\n{\"type\":\"META\"}||{}|\n";
    let s = Snapshot {
        info: editor::Info {
            project: "示例".into(),
            project_id: "demo".into(),
            editor_version: "4".into(),
            mode: "desktop".into(),
            session: "one".into(),
        },
        target: Target {
            project: "示例".into(),
            project_id: Some("demo".into()),
            window_id: None,
        },
        tab: "t".into(),
        source: before.into(),
        guard: "g".into(),
        revision: document_revision(before, "target", "SCH_PAGE").unwrap(),
        binding: json!({"device_id":"device","symbol_id":"sym","footprint_id":"fp","library_id":"project",
            "terminal_count":1,"readback_sha256":"e".repeat(64)}),
        pins: json!([{"number":"01","x":110.5,"y":-110.5}]),
        designator: "U?".into(),
        part: None,
    };
    let a = Apply {
        plan_id: r.plan(&s, 1000),
        request: r,
    };
    let reply = json!({"state":"verified","phase":"complete","verified":true,"pins":s.pins,"primitive_id":"p",
        "footprint_source":"empty","readback_sha256":s.binding["readback_sha256"],"unique_id":"","designator":"U?",
        "post_library_sha256":"d".repeat(64),"library_content_sha256":"c".repeat(64),"reference_evidence":"project_attributes",
        "source":format!("{before}{{\"type\":\"COMPONENT\",\"id\":\"p\"}}||{{}}|\n")});
    (a, s, reply)
}

#[test]
fn placement_receipt_does_not_echo_unknown_host_phases() {
    let (apply, snapshot, mut reply) = successful_sample();
    let intent = apply.intent(&snapshot, 10);
    for value in [
        json!("complete "),
        json!("mutation"),
        json!(false),
        Value::Null,
    ] {
        reply["phase"] = value;
        let result = apply.receipt(&intent, reply.clone());
        assert_eq!(result["phase"], "transport");
        assert_eq!(result["state"], "unknown");
        assert_eq!(result["verified"], false);
    }
}

#[test]
fn repeat_binds_previous_success_and_backup_without_replacing_creation_evidence() {
    for linked in [false, true] {
        let (first, mut s, mut reply) = successful_sample();
        s.binding["window_id"] = json!(s.info.window_id());
        if linked {
            s.binding["operation"] = json!("link_project_device");
            s.binding["assets_sha256"] = json!("1".repeat(64));
            reply["post_assets_sha256"] = json!("2".repeat(64));
        }
        let original = s.binding.clone();
        let intent = first.intent(&s, 10);
        let result = first.receipt(&intent, reply.clone());
        let status = json!({"plan_id":first.plan_id,"state":"verified","backup_verified":true,
            "recovery":{"revision_matches":true},"intent":intent,"result":result});
        let mut next = request();
        next.previous_placement_plan_id = Some(first.plan_id.clone());
        for (path, value) in [
            ("/state", json!("unknown")),
            ("/backup_verified", json!(false)),
            ("/recovery/revision_matches", json!(false)),
            ("/result/verified", json!(false)),
            ("/result/phase", json!("readback")),
            ("/result/post_library_sha256", Value::Null),
            ("/result/library_content_sha256", Value::Null),
        ] {
            let mut bad = status.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(next.bind_previous(&mut original.clone(), &bad).is_err());
        }
        for field in [
            "creation_plan_id",
            "device_id",
            "symbol_id",
            "footprint_id",
            "window_id",
            "project_id",
            "readback_sha256",
        ] {
            let mut bad = status.clone();
            let mismatch = match field {
                "creation_plan_id" => format!("3-{}", "3".repeat(64)),
                "window_id" | "readback_sha256" => "3".repeat(64),
                _ => "other".to_string(),
            };
            bad["intent"][field] = json!(mismatch);
            bad["result"][field] = json!(mismatch);
            assert!(next.bind_previous(&mut original.clone(), &bad).is_err());
        }
        if linked {
            let mut old = status.clone();
            old["intent"]
                .as_object_mut()
                .unwrap()
                .remove("assets_sha256");
            old["result"]
                .as_object_mut()
                .unwrap()
                .remove("post_assets_sha256");
            let mut legacy = original.clone();
            next.bind_previous(&mut legacy, &old).unwrap();
            assert_eq!(previous::assets(&legacy), &original["assets_sha256"]);
        }
        next.bind_previous(&mut s.binding, &status).unwrap();
        assert_eq!(s.binding["readback_sha256"], original["readback_sha256"]);
        let second = Apply {
            plan_id: next.plan(&s, 1001),
            request: next,
        };
        let mut changed = status.clone();
        changed["result"]["primitive_id"] = json!("other");
        let mut alternate = original.clone();
        second
            .request
            .bind_previous(&mut alternate, &changed)
            .unwrap();
        assert_ne!(
            alternate["previous_receipt_sha256"],
            s.binding["previous_receipt_sha256"]
        );
        let intent = second.intent(&s, 12);
        assert_eq!(intent["readback_sha256"], result["post_library_sha256"]);
        assert_eq!(
            intent["creation_readback_sha256"],
            result["readback_sha256"]
        );
        if linked {
            assert_eq!(intent["assets_sha256"], result["post_assets_sha256"]);
        }
        reply["readback_sha256"] = result["post_library_sha256"].clone();
        reply["post_library_sha256"] = json!("9".repeat(64));
        let confirmed = second.receipt(&intent, reply.clone());
        assert!(consistent(&intent, &confirmed));
        assert_eq!(confirmed["previous_placement_plan_id"], first.plan_id);
        reply["library_content_sha256"] = json!("8".repeat(64));
        assert_eq!(second.receipt(&intent, reply)["state"], "unknown");
        let mut third = request();
        third.previous_placement_plan_id = Some(second.plan_id.clone());
        third.bind_previous(&mut original.clone(),&json!({"plan_id":second.plan_id,"state":"verified",
            "backup_verified":true,"recovery":{"revision_matches":true},"intent":intent,"result":confirmed})).unwrap();
    }
}
