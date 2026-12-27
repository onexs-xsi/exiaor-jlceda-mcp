use super::*;

fn sample() -> Value {
    json!({"project":"演示","project_id":"p","page_id":"s","library_id":"project",
        "name":"接插件","designator":"J?","symbol_id":"sym","symbol_name":"双端",
        "footprint_id":"fp","footprint_name":"双焊盘"})
}

fn observed() -> Observed {
    let raw = "{\"type\":\"DOCHEAD\"}||{\"docType\":\"SCH_PAGE\",\"uuid\":\"s\"}|\n{\"type\":\"META\"}||{}|\n";
    Observed {
        editor: editor::Info {
            project: "演示".into(),
            project_id: "p".into(),
            session: "one".into(),
            editor_version: "4".into(),
            mode: "desktop".into(),
        },
        page_source: raw.to_owned(),
        tab: "t".into(),
        guard: "g".into(),
        revision: document_revision(raw, "s", "SCH_PAGE").unwrap(),
        inventory: "1".repeat(64),
        assets: "2".repeat(64),
        mapping: json!([{"number":"01","pin_x":-10,"pin_y":0,"pad_x":-20,"pad_y":5},
            {"number":"2","pin_x":10,"pin_y":0,"pad_x":20,"pad_y":5}]),
    }
}

#[test]
fn exact_identity_and_labels_and_mapping_are_required() {
    let q: Preview = serde_json::from_value(sample()).unwrap();
    assert!(q.target().is_ok());
    for (field, value) in [
        ("symbol_name", " "),
        ("library_id", "team"),
        ("symbol_id", "fp"),
        ("name", "a/b"),
        ("designator", "?"),
        ("supplier_part", "123"),
    ] {
        let mut invalid = sample();
        invalid[field] = json!(value);
        assert!(
            serde_json::from_value::<Preview>(invalid)
                .unwrap()
                .target()
                .is_err()
        );
    }
    let mut s = observed();
    assert!(valid_mapping(&s.mapping));
    let plan = q.plan(&s, 1000);
    s.assets = "3".repeat(64);
    assert_ne!(q.plan(&s, 1000), plan);
    s.mapping[1]["number"] = json!("01");
    assert!(!valid_mapping(&s.mapping));
    s.mapping[1]["number"] = json!(2);
    assert!(!valid_mapping(&s.mapping));
}

#[test]
fn changed_assets_or_binding_cannot_succeed_and_the_new_id_survives_unconfirmed_reads() {
    let request: Preview = serde_json::from_value(sample()).unwrap();
    let s = observed();
    let write = Apply {
        plan_id: request.plan(&s, 1000),
        request,
    };
    let intent = write.intent(&s, 10);
    let response = json!({"state":"verified","verified":true,"phase":"complete","device_id":"dev","name":"接插件",
        "library_id":"project","footprint_id":"fp","symbol_id":"sym","device_evidence":"project_search",
        "after_source":s.page_source,"inventory_sha256":s.inventory,"assets_sha256":s.assets,"mapping":s.mapping,
        "readback_sha256":"3".repeat(64)});
    let verified = write.receipt(&intent, &s.mapping, response.clone());
    assert!(consistent(&intent, &verified));
    assert_eq!(verified["symbol_name"], "双端");
    assert_eq!(verified["footprint_name"], "双焊盘");
    let mut renamed = verified.clone();
    renamed["symbol_name"] = json!("异名");
    assert!(!consistent(&intent, &renamed));
    for (field, value) in [
        ("assets_sha256", json!("4".repeat(64))),
        ("symbol_id", json!("another")),
        ("after_source", json!("{}")),
        ("mapping", json!([])),
        ("inventory_sha256", Value::Null),
    ] {
        let mut invalid = response.clone();
        invalid[field] = value;
        let r = write.receipt(&intent, &s.mapping, invalid);
        assert_eq!(r["state"], "unknown");
        assert_eq!(r["device_id"], "dev");
        assert!(r.get("after_source").is_none());
    }
    let lost = write.receipt(&intent, &s.mapping, Value::Null);
    assert_eq!(lost["phase"], "transport");
    assert_eq!(lost["state"], "unknown");
}
