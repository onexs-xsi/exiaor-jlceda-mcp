use super::*;

fn lookup() -> Value {
    json!({"project":"示例","project_id":"p","library_id":"project",
           "asset_type":"symbol","id":"S1"})
}

#[test]
fn native_properties_are_explicit_and_exclusive_to_device_search() {
    let base = json!({"project":"示例","project_id":"p","library_id":"s","asset_type":"device",
        "properties":{"part_number":"ABC","footprint_name":"0402"},"page":2,"page_size":3});
    let valid = |value| serde_json::from_value::<Assets>(value).is_ok_and(|r| r.validate().is_ok());
    assert!(valid(base.clone()));
    for (key, value) in [
        ("asset_type", json!("model")),
        ("query", json!("ABC")),
        ("properties", json!({})),
        ("properties", json!({"value":null})),
        ("properties", json!({"symbol_name":" "})),
        ("properties", json!({"part_number":"ABC","field":"value"})),
        ("properties", json!({"supplier_id":"x".repeat(129)})),
    ] {
        let mut bad = base.clone();
        bad[key] = value;
        assert!(!valid(bad));
    }
}

#[test]
fn library_and_object_identity_cannot_be_defaulted_or_replaced_by_a_search() {
    let value = lookup();
    let a: Asset = serde_json::from_value(value.clone()).unwrap();
    a.validate().unwrap();
    assert!(a.view == Detail::Summary);
    for key in ["project", "project_id", "library_id", "asset_type", "id"] {
        let mut args = value.clone();
        args.as_object_mut().unwrap().remove(key);
        assert!(serde_json::from_value::<Asset>(args).is_err(), "{key}");
    }
    let mut query = value;
    query["query"] = json!("连接器");
    assert!(serde_json::from_value::<Asset>(query.clone()).is_err());
    assert!(serde_json::from_value::<Assets>(query.clone()).is_err());
    query.as_object_mut().unwrap().remove("id");
    let search: Assets = serde_json::from_value(query.clone()).unwrap();
    search.validate().unwrap();
    assert_eq!((search.page, search.page_size), (1, 10));
    for (key, v) in [
        ("query", json!("   ")),
        ("page", json!(0)),
        ("page_size", json!(51)),
        ("library_id", json!("../x")),
    ] {
        let mut invalid = query.clone();
        invalid[key] = v;
        assert!(
            serde_json::from_value::<Assets>(invalid)
                .unwrap()
                .validate()
                .is_err()
        );
    }
}

#[test]
fn only_symbol_pins_accept_a_unit_and_only_footprints_have_pads() {
    for (kind, view, unit, ok) in [
        ("device", "pins", None, false),
        ("model", "pads", None, false),
        ("symbol", "summary", Some("A"), false),
        ("symbol", "pins", Some(" "), false),
        ("symbol", "pins", Some("B"), true),
        ("symbol", "pads", None, false),
        ("footprint", "pads", Some("B"), false),
        ("footprint", "pads", None, true),
    ] {
        let mut value = lookup();
        value["asset_type"] = json!(kind);
        value["view"] = json!(view);
        value["sub_part"] = json!(unit);
        assert_eq!(
            serde_json::from_value::<Asset>(value)
                .unwrap()
                .validate()
                .is_ok(),
            ok
        );
    }
}

#[test]
fn paged_geometry_is_bound_to_the_library_object_unit_and_exact_length() {
    let mut request = lookup();
    request["view"] = json!("pins");
    request["offset"] = json!(1);
    request["limit"] = json!(1);
    request["sub_part"] = json!("B");
    let action: Asset = serde_json::from_value(request.clone()).unwrap();
    action.validate().unwrap();
    let mut result = json!({"role":"project","library_id":"project","asset_type":"symbol",
        "asset":{"id":"S1","selected_sub_part":"B"},"observed_at":"timestamp",
        "total":3,"items":[{"id":"p1","number":"01"}]});
    check(&result, &request).unwrap();
    let out = action.report(result.clone()).unwrap();
    assert_eq!(out["next_offset"], 2);
    assert_eq!(out["units"]["symbol"], "10 mil");
    result["total"] = json!(2);
    assert!(action.report(result.clone()).unwrap()["next_offset"].is_null());
    for (key, v) in [
        ("library_id", "system"),
        ("role", "other"),
        ("asset_type", "device"),
    ] {
        let mut wrong = result.clone();
        wrong[key] = json!(v);
        assert!(check(&wrong, &request).is_err());
    }
    for (key, v) in [("id", "other"), ("selected_sub_part", "A")] {
        let mut wrong = result.clone();
        wrong["asset"][key] = json!(v);
        assert!(action.report(wrong).is_err());
    }
    result["items"] = json!([]);
    assert!(action.report(result.clone()).is_err());
    result["total"] = json!(0);
    assert!(action.report(result).unwrap()["next_offset"].is_null());
}
