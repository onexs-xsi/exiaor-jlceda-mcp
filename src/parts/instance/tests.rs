use super::*;

fn report(view: &str, data: Value) -> Outcome {
    let query: Instance = serde_json::from_value(json!({
        "project":"Example","project_id":"project","page_id":"sheet","id":"u","view":view,"limit":2
    }))
    .unwrap();
    query.report(data)
}

fn scene() -> Value {
    json!({
        "page":{"id":"sheet"},"instance":{"id":"u","x":100,"y":20,"rotation":90,"mirror":true},
        "project_library_id":"project","observed_at":"now",
        "references":{"device":{"status":"present"},
            "symbol":{"lookup_id":"s","status":"present","id_agreement":true},
            "footprint":{"lookup_id":"fp","status":"present","association_basis":"page_and_getter",
                "page_attribute":{"id":"fp","status":"present"},"reported":{"id":"fp"},"id_agreement":true,
                "project_item":{"id":"fp","library_id":"project"}}},
        "pins":[{"id":"live","number":"01","number_status":"present","x":103,"y":22}],
        "symbol_pins":[{"id":"local","number":"01","number_status":"present","x":2,"y":3}],
        "pads":[{"id":"land","number":"01","number_status":"present"}],
        "attributes":[]
    })
}

#[test]
fn one_number_does_not_imply_the_same_position_or_source_identity() {
    let mut v = scene();
    let row = &report("numbers", v.clone()).unwrap()["items"][0];
    assert_eq!(row["status"], "one_each");
    assert_eq!(row["position_agrees"], true);
    assert_eq!(row["pin_id"], "live");
    assert_eq!(row["symbol_pin_id"], "local");
    assert_eq!(row["pad_id"], "land");
    v["instance"]["mirror"] = json!(false);
    assert_eq!(
        report("pins", v.clone()).unwrap()["summary"]["different_positions"],
        1
    );
    v["instance"]["rotation"] = json!(45);
    v["references"]["symbol"]["id_agreement"] = json!(false);
    let row = &report("numbers", v).unwrap()["items"][0];
    assert_eq!(row["status"], "reference_disagreement");
    assert!(row["position_agrees"].is_null());
}

#[test]
fn number_counts_preserve_repeated_pads_and_distinct_textual_numbers() {
    let mut v = scene();
    v["pads"] = json!([
        {"id":"a","number":"01","number_status":"present"},
        {"id":"b","number":"01","number_status":"present"},
        {"id":"c","number":"1","number_status":"present"},
        {"id":"d","number":"2","number_status":"present"},
        {"id":"hole","number":null,"number_status":"unnumbered"}
    ]);
    let out = report("numbers", v.clone()).unwrap();
    assert_eq!(out["total"], 3);
    assert_eq!(out["next_offset"], 2);
    assert_eq!(out["summary"]["pads"]["unnumbered"], 1);
    assert_eq!(out["items"][0]["status"], "multiple_pads");
    assert!(out["items"][0]["pad_id"].is_null());
    assert_eq!(out["items"][1]["status"], "pad_only");
    v["pads"][4]["number_status"] = json!("invalid");
    assert_eq!(
        report("numbers", v).unwrap()["items"][0]["status"],
        "invalid_numbers"
    );
}

#[test]
fn unreadable_geometry_is_distinct_from_empty_and_bad_tab_is_rejected() {
    let mut v = scene();
    v["pads"] = json!([]);
    assert_eq!(report("pads", v.clone()).unwrap()["available"], true);
    assert_eq!(
        report("numbers", v.clone()).unwrap()["items"][0]["status"],
        "no_pad"
    );
    v["pads"] = Value::Null;
    assert_eq!(report("pads", v.clone()).unwrap_err().code, "invalid_reply");
    v["references"]["footprint"] = json!({"status":"missing_reference","association_basis":"unavailable",
        "page_attribute":{"status":"empty","id":null},"reported":null,"lookup_id":null,"id_agreement":null,"project_item":null});
    assert_eq!(report("pads", v.clone()).unwrap()["available"], false);
    let row = &report("numbers", v.clone()).unwrap()["items"][0];
    assert_eq!(row["status"], "unavailable");
    assert!(row["pads"].is_null());
    v["page"]["id"] = json!("another");
    assert_eq!(report("pins", v).unwrap_err().code, "target_mismatch");
}

#[test]
fn getter_only_geometry_requires_a_verified_item_in_the_selected_project_library() {
    let mut v = scene();
    let f = &mut v["references"]["footprint"];
    f["page_attribute"] = json!({"status":"empty","id":null});
    f["association_basis"] = json!("getter_only");
    f["id_agreement"] = Value::Null;
    assert!(report("pads", v.clone()).is_ok());
    for (key, bad) in [
        ("project_item", Value::Null),
        ("project_item", json!({"id":"fp","library_id":"another"})),
        ("association_basis", json!("page_and_getter")),
        ("lookup_id", json!("default")),
    ] {
        let mut broken = v.clone();
        broken["references"]["footprint"][key] = bad;
        assert_eq!(report("pads", broken).unwrap_err().code, "invalid_reply");
    }
}
