use super::*;

fn request(n: usize) -> Value {
    let candidates: Vec<_> = (0..n)
        .map(|i| json!({"device_id":format!("d{i}"),"expected_part":format!("c{i}")}))
        .collect();
    json!({"project":"演示","project_id":"p","candidates":candidates,
        "requirements":[{"field":"spec","key":"R","op":"within","value":"9.9..10.1kΩ","tolerance_key":"Tol"},
            {"field":"pins","op":"eq","value":"2"}],
        "preferences":[{"field":"manufacturer","op":"eq","value":"A"}]})
}

fn row(i: usize, tolerance: &str, manufacturer: &str) -> Value {
    json!({
        "details":{"device_id":format!("d{i}"),"part":format!("C{i}"),"selected_sub_part":"A",
            "symbol":{"id":"s","status":"present"},"footprint":{"id":"f","status":"declared"},
            "package":"R0603","manufacturer":manufacturer,"model":null,
            "supplier":"catalog","datasheet":{"status":"not_reported","url":null,"content_read":false}},
        "specs":[{"key":"R","value":"10kΩ","status":"present"},
            {"key":"Tol","value":tolerance,"status":"present"}],
        "pins":2,"pads":null
    })
}

fn library(items: Value) -> Value {
    json!({"library_id":"system","observed_at":"time","items":items})
}

#[test]
fn exact_specs_distinguish_numbers_booleans_and_zero_padded_text() {
    for (actual, value, status) in [
        (json!(2), "2", "matched"),
        (json!(2), "02", "conflict"),
        (json!("02"), "02", "matched"),
        (json!(false), "false", "matched"),
        (json!(true), "TRUE", "conflict"),
    ] {
        let mut args = request(1);
        args["requirements"] = json!([{"field":"spec","key":"R","op":"eq","value":value}]);
        let mut select: Select = serde_json::from_value(args).unwrap();
        let keys = select.validate().unwrap();
        let mut part = row(0, "1%", "A");
        part["specs"] = json!([{"key":"R","value":actual,"status":"present"}]);
        let data = library(json!([part]));
        let result = select.report(&data, &keys).unwrap();
        assert_eq!(result["items"][0]["requirements"][0]["status"], status);
    }
}

#[test]
fn explicit_tolerance_inclusive_boundaries_and_ordering_by_evidence() {
    let mut select: Select = serde_json::from_value(request(5)).unwrap();
    let keys = select.validate().unwrap();
    let data = library(json!([row(0,"±5%","A"),row(1,"1%","B"),row(2,"±1%","A"),
        row(3,"+2%/-3%","A"),{"issue":"device_changed"}]));
    let result = select.report(&data, &keys).unwrap();
    assert_eq!(
        result["summary"],
        json!({"matched":2,"unknown":2,"conflict":1})
    );
    let items = result["items"].as_array().unwrap();
    let order = items
        .iter()
        .map(|r| r["candidate_index"].as_u64().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(order, [2, 1, 3, 4, 0]);
    assert_eq!(
        items[0]["requirements"][0]["bounds"],
        json!({"unit":"Ω","low":"9900","high":"10100"})
    );
    assert_eq!(items[2]["requirements"][0]["status"], "unknown");
    assert_eq!(items[3]["identity_verified"], false);
    assert!(items[3].get("requirements").is_none());
    assert_eq!(items[4]["requirements"][0]["status"], "conflict");
}

#[test]
fn no_implicit_precision_tolerance_or_overflow() {
    for tol in ["2", "±1V", "+5%", "-1%", "±-1%", "1~5%", "101%", "1%..1%"] {
        assert!(
            envelope(quantity::parse("1kΩ").unwrap(), tol).is_none(),
            "{tol}"
        );
    }
    assert!(envelope(quantity::parse("1..2V").unwrap(), "1%").is_none());
    assert!(envelope(quantity::parse("0.001fF").unwrap(), "1%").is_none());
    assert!(
        envelope(
            Range {
                unit: "V",
                low: i128::MAX,
                high: i128::MAX
            },
            "100%"
        )
        .is_none()
    );
    let r = envelope(quantity::parse("-5V").unwrap(), "±2.5%").unwrap();
    assert_eq!(r, quantity::parse("-5.125..-4.875V").unwrap());
}

#[test]
fn dimensional_scope_counts_and_missing_evidence_never_guess() {
    let mut input = request(1);
    input["requirements"] = json!([
        {"field":"spec","key":"R","op":"covers","value":"-40~85°C"},
        {"field":"spec","key":"R","op":"gte","value":"2V"},
        {"field":"pads","op":"eq","value":"2"},
        {"field":"package","op":"eq","value":"R0603"},
        {"field":"model","op":"eq","value":"M"}
    ]);
    let mut select: Select = serde_json::from_value(input).unwrap();
    let keys = select.validate().unwrap();
    let mut observed = row(0, "1%", "B");
    observed["specs"] = json!([{"key":"R","value":"-55..125°C","status":"present"}]);
    let mut data = library(json!([observed]));
    let result = select.report(&data, &keys).unwrap();
    let evidence = &result["items"][0]["requirements"];
    assert_eq!(result["items"][0]["status"], "unknown");
    assert_eq!(evidence[0]["status"], "matched");
    assert_eq!(evidence[1]["reason"], "different_dimension");
    assert_eq!(evidence[2]["status"], "unknown");
    assert_eq!(evidence[3]["status"], "matched");
    assert_eq!(evidence[4]["status"], "unknown");
    data["items"][0]["pads"] = json!(2);
    assert!(select.report(&data, &keys).is_err());
}

#[test]
fn unsupported_rules_duplicates_and_stale_or_misbound_evidence_fail_closed() {
    for rule in [
        json!({"field":"spec","key":"api_key","op":"eq","value":"X"}),
        json!({"field":"spec","key":"R","op":"gte","value":"5"}),
        json!({"field":"spec","key":"R","op":"gte","value":"5V","tolerance_key":"Datasheet"}),
        json!({"field":"pins","op":"eq","value":"2.0"}),
        json!({"field":"package","op":"within","value":"1V"}),
        json!({"field":"model","op":"eq","value":"X","key":"R"}),
    ] {
        let mut v = request(1);
        v["requirements"] = json!([rule]);
        assert!(
            serde_json::from_value::<Select>(v)
                .unwrap()
                .validate()
                .is_err()
        );
    }
    let mut v = request(2);
    v["candidates"][1]["device_id"] = json!("d0");
    assert!(
        serde_json::from_value::<Select>(v)
            .unwrap()
            .validate()
            .is_err()
    );
    let mut select: Select = serde_json::from_value(request(1)).unwrap();
    let keys = select.validate().unwrap();
    let mut data = library(json!([row(0, "1%", "A")]));
    data["items"][0]["specs"][1]["key"] = json!("wrong");
    assert!(select.report(&data, &keys).is_err());
    data["items"][0] = row(1, "1%", "A");
    assert!(select.report(&data, &keys).is_err());
}

#[test]
fn confirmed_identity_is_required_and_only_safe_declarations_cross_the_boundary() {
    let mut select: Select = serde_json::from_value(request(2)).unwrap();
    let keys = select.validate().unwrap();
    let mut original = row(0, "±1%", "A");
    original["details"]["datasheet"] = json!({"url":"https://datasheet.lcsc.com/example.pdf",
        "status":"declared_https","content_read":false,"extra":"hidden"});
    original["details"]["stock"] = json!("hidden");
    original["details"]["price"] = json!("hidden");
    let data =
        library(json!([original,{"issue":"device_changed","details":{"manufacturer":"hidden"}}]));
    let result = select.report(&data, &keys).unwrap();
    let declaration = &result["items"][0]["declarations"];
    assert_eq!(declaration["supplier"], "catalog");
    assert_eq!(declaration["manufacturer"], "A");
    assert_eq!(declaration["package"], "R0603");
    assert!(declaration["model"].is_null());
    assert_eq!(
        declaration["datasheet"]["url"],
        "https://datasheet.lcsc.com/example.pdf"
    );
    assert_eq!(declaration["datasheet"]["content_read"], false);
    assert_eq!(declaration["stock_verified"], false);
    assert_eq!(declaration["price_verified"], false);
    assert!(result["items"][1].get("declarations").is_none());
    assert!(!result.to_string().contains("hidden"));
    for (key, bad) in [
        ("status", json!("not_reported")),
        ("content_read", json!(true)),
        ("url", json!("https://lcsc.com.invalid/doc.pdf")),
        ("url", json!("https://lcsc.com/s?key=1")),
        ("url", json!("file:///link")),
    ] {
        let mut changed = data.clone();
        changed["items"][0]["details"]["datasheet"][key] = bad;
        assert!(select.report(&changed, &keys).is_err());
    }
}
