use super::*;

fn query() -> Binding {
    serde_json::from_value(
        json!({"project":"示例","project_id":"p","library_id":"local",
        "symbol_id":"s","footprint_id":"f","sub_parts":["B","A"]}),
    )
    .unwrap()
}

fn pin(unit: usize, index: usize, number: &str) -> Value {
    json!({"unit":unit,"index":index,"id":format!("i{index}"),"number":number,
        "state":"present","role":"pin"})
}

fn pad(index: usize, number: &str) -> Value {
    json!({"unit":null,"index":index,"id":format!("d{index}"),"number":number,
        "state":"present","role":"pad"})
}

fn observed() -> Value {
    json!({"library_id":"local","role":"project","asset_type":"binding","observed_at":"now",
        "symbol_id":"s","footprint_id":"f","sub_parts":["A","B"], "scope":"project_assets",
        "metadata_owners":["local","local"],"geometry_owner_reported":[false,false,false],"observation_count":1,
        "items":[pin(0,0,"01"),pin(1,0,"2"),pad(0,"2"),pad(1,"01")]})
}

#[test]
fn project_geometry_scope_is_bound_to_namespace_observations_and_window() {
    let mut q = query();
    q.scope = Scope::ProjectGeometry;
    assert!(q.validate().is_err());
    q.library_id = "project".into();
    q.validate().unwrap();
    let mut data = observed();
    data["scope"] = json!("project_geometry");
    data["library_id"] = json!("project");
    data["metadata_owners"] = json!(["project", "foreign_a"]);
    assert!(q.report(data.clone(), "window").is_err());
    data["observation_count"] = json!(2);
    let out = q.report(data.clone(), "window").unwrap();
    assert_eq!(
        out["metadata"],
        json!({"symbol_library_match":true,"footprint_library_match":false})
    );
    assert_eq!(out["association_verified"], false);
    assert_eq!(out["status"], "matched");
    assert!(!out.to_string().contains("foreign_a"));
    q.expected_mapping_sha256 = Some(out["mapping_sha256"].as_str().unwrap().into());
    assert_eq!(
        q.report(data.clone(), "other_window").unwrap_err().code,
        "binding_changed"
    );
    data["metadata_owners"][1] = json!("foreign_b");
    assert_eq!(
        q.report(data.clone(), "window").unwrap_err().code,
        "binding_changed"
    );
    q.scope = Scope::ProjectAssets;
    data["scope"] = json!("project_assets");
    data["observation_count"] = json!(1);
    assert!(q.report(data, "window").is_err());
}

#[test]
fn full_mapping_and_hash_are_independent_of_page_and_time() {
    let mut q = query();
    q.validate().unwrap();
    q.paging.limit = 1;
    let first = q.report(observed(), "window").unwrap();
    assert_eq!(first["status"], "matched");
    assert_eq!(first["summary"]["pins_by_unit"], json!([1, 1]));
    assert_eq!(first["items"][0]["number"], "01");
    assert_eq!(first["items"][0]["pins"][0]["unit"], 0);
    assert_eq!(first["next_offset"], 1);
    q.paging.offset = 1;
    q.expected_mapping_sha256 = Some(first["mapping_sha256"].as_str().unwrap().to_owned());
    q.validate().unwrap();
    let mut now = observed();
    now["observed_at"] = json!("later");
    let last = q.report(now.clone(), "window").unwrap();
    assert_eq!(last["total"], 2);
    assert_eq!(last["items"][0]["number"], "2");
    assert!(last["next_offset"].is_null());
    now["items"][0]["id"] = json!("other");
    assert_eq!(q.report(now, "window").unwrap_err().code, "binding_changed");
    q.target = serde_json::from_value(json!({"project":"示例","project_id":"changed"})).unwrap();
    assert_eq!(
        q.report(observed(), "window").unwrap_err().code,
        "binding_changed"
    );
}

#[test]
fn reject_duplicate_names_partial_units_conflicting_identities_and_unscoped_rows() {
    let mut q = query();
    for names in [vec!["A", "A"], vec!["A"], vec![" A", "B"], vec!["B", "X"]] {
        q.sub_parts = Some(names.into_iter().map(str::to_owned).collect());
        assert!(q.validate().is_err() || q.report(observed(), "window").is_err());
    }
    q.sub_parts = None;
    assert!(q.report(observed(), "window").is_err());
    let q = query();
    for (field, value) in [
        ("role", json!("system")),
        ("library_id", json!("other")),
        ("footprint_id", json!("s")),
        ("symbol_id", json!("f")),
    ] {
        let mut v = observed();
        v[field] = value;
        assert!(q.report(v, "window").is_err());
    }
    for (field, value) in [
        ("role", json!("pad")),
        ("unit", json!(4)),
        ("index", json!(1)),
        ("number", Value::Null),
    ] {
        let mut v = observed();
        v["items"][0][field] = value;
        assert!(q.report(v, "window").is_err());
    }
}

#[test]
fn all_units_share_one_number_space_but_pin_ids_are_scoped_by_unit() {
    let input = json!([
        pin(0, 0, "1"),
        pin(1, 0, "1"),
        pin(1, 1, "2"),
        pin(1, 2, "03"),
        pad(0, "1"),
        pad(1, "2"),
        pad(2, "2"),
        pad(3, "3")
    ]);
    let result = classify(input, 2, &query().paging).unwrap();
    assert_eq!(result["status"], "conflict");
    assert_eq!(result["summary"]["missing_or_repeated_ids"], 0);
    assert_eq!(
        result["summary"]["states"],
        json!({
            "multiple_pins":1,"multiple_pads":1,"missing_pad":1,"missing_pin":1
        })
    );
    assert_eq!(result["summary"]["matched"], 0);
}

#[test]
fn non_signal_pads_unmarked_contacts_and_ambiguous_numbers_are_unresolved() {
    let mut rows = vec![pin(0, 0, "1"), pad(0, "1"), pin(0, 1, "2")];
    for role in ["mechanical_candidate", "test", "marker", "unknown", "pad"] {
        let mut extra = pad(rows.len() - 2, "2");
        extra["role"] = json!(role);
        extra["state"] = json!("unnumbered");
        extra["number"] = Value::Null;
        rows.push(extra);
    }
    rows.push(
        json!({"unit":0,"index":2,"id":"other","number":"3/4","state":"compound","role":"pin"}),
    );
    let result = classify(json!(rows), 1, &query().paging).unwrap();
    let summary = &result["summary"];
    assert_eq!(result["status"], "unknown");
    assert_eq!(summary["matched"], 1);
    assert_eq!(summary["conflicts"], 0);
    for reason in [
        "mechanical_candidate",
        "test_pad",
        "marker",
        "unknown_pad",
        "unnumbered_pad",
        "compound_pin",
        "unknown",
    ] {
        assert_eq!(summary["states"][reason], 1, "{reason}");
    }
}

#[test]
fn duplicate_ids_empty_geometry_and_unreadable_ids_cannot_certify_a_pair() {
    let q = query();
    let mut v = observed();
    v["items"][3]["id"] = json!("d0");
    let report = q.report(v, "window").unwrap();
    assert_eq!(report["status"], "unknown");
    assert_eq!(report["summary"]["missing_or_repeated_ids"], 2);
    assert_eq!(report["summary"]["matched"], 0);
    let mut v = observed();
    v["items"][1]["id"] = Value::Null;
    assert_eq!(q.report(v, "window").unwrap()["status"], "unknown");
    assert_eq!(
        classify(json!([]), 1, &q.paging).unwrap()["status"],
        "unknown"
    );
    assert_eq!(
        classify(json!([pin(0, 0, "1"), pad(0, "1")]), 2, &q.paging).unwrap()["status"],
        "unknown"
    );
}
