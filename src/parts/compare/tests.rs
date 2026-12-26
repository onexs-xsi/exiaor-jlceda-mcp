use super::*;

fn request() -> Value {
    json!({"project":"示例","project_id":"p",
        "left":{"device_id":"d1","expected_part":"c1"},
        "right":{"device_id":"d2","expected_part":"C2"},
        "attributes":["Value","Voltage","Package"]})
}

fn raw() -> Value {
    let row = |id: &str, code: &str, value: &str, voltage: &str, x: f64| {
        json!({
            "details":{"device_id":id,"part":code,"selected_sub_part":null,
                "symbol":{"id":"s","status":"present"},"footprint":{"id":"f","status":"present"},
                "datasheet":{"status":"not_reported","url":null,"content_read":false}},
            "specs":[{"key":"Value","value":value,"status":"present"},
                {"key":"Voltage","value":voltage,"status":"present"},
                {"key":"Package","value":null,"status":"not_reported"}],
            "pins":[{"number":"01","number_status":"present","id":"p1","name":"IN","x":x,"y":0,"rotation":0,"length":2,"direction":"IN"}],
            "pads":[{"number":"01","number_status":"present","id":"a1","x":2,"y":3,"rotation":0,"shape":"RECT",
                "width":3,"height":4,"plated":false,"layers":[1],"type":"NORMAL"},
                {"number":null,"number_status":"unnumbered","id":"hole"}]
        })
    };
    json!({"library_id":"system","observed_at":"timestamp",
        "left":row("d1","C1","100nF","1.8..3.3V",1.),
        "right":row("d2","C2","0.1uF","1800..5000mV",2.)})
}

fn action(view: &str) -> Compare {
    let mut v = request();
    v["view"] = json!(view);
    let mut q: Compare = serde_json::from_value(v).unwrap();
    q.validate().unwrap();
    q
}

#[test]
fn two_distinct_exact_candidates_and_only_selected_scalar_attributes() {
    for (field, value) in [
        ("right", json!({"device_id":"d1","expected_part":"C1"})),
        ("left", json!({"device_id":"d1","expected_part":"wrong"})),
        ("attributes", json!(["Value", "Value"])),
        ("attributes", json!(["3D Model Transform"])),
        ("attributes", json!(["API_key"])),
    ] {
        let mut v = request();
        v[field] = value;
        assert!(
            serde_json::from_value::<Compare>(v)
                .unwrap()
                .validate()
                .is_err()
        );
    }
    let q = action("summary");
    assert_eq!(q.left.expected_part, "C1");
    for key in ["part", "device_id"] {
        let mut data = raw();
        data["left"]["details"][key] = json!("other");
        assert!(q.report(&data).is_err());
    }
    let mut data = raw();
    data["left"]["specs"][0]["key"] = json!("extra");
    assert!(q.report(&data).is_err());
}

#[test]
fn unit_conversion_is_exact_and_an_unreported_property_is_not_a_match() {
    let mut q = action("specs");
    let mut data = raw();
    let result = q.report(&data).unwrap();
    assert_eq!(result["items"][0]["status"], "same_quantity");
    assert_eq!(result["items"][1]["status"], "different_quantity");
    assert_eq!(
        result["items"][1]["right_range"],
        json!({"unit":"V","low":"1.8","high":"5"})
    );
    assert_eq!(result["items"][2]["status"], "unavailable");
    data["right"]["specs"][0]["value"] = json!("100nH");
    q.paging.limit = 1;
    let result = q.report(&data).unwrap();
    assert_eq!(result["items"][0]["status"], "different_dimension");
    assert_eq!(result["next_offset"], 1);
}

#[test]
fn geometry_differences_are_scoped_to_unique_labels_ids_and_available_sets() {
    let mut q = action("terminals");
    let mut data = raw();
    let result = q.report(&data).unwrap();
    assert_eq!(result["items"][0]["number"], "01");
    assert_eq!(result["items"][0]["pins"]["different_fields"], json!(["x"]));
    assert_eq!(result["items"][0]["pads"]["status"], "same_fields");
    assert_eq!(result["summary"]["pads"]["right"]["unnumbered"], 1);
    let extra = json!({"number":"01","number_status":"present","id":"second"});
    data["left"]["pads"].as_array_mut().unwrap().push(extra);
    data["right"]["details"]["symbol"]["status"] = json!("unit_unresolved");
    data["right"]["pins"] = Value::Null;
    let result = q.report(&data).unwrap();
    assert_eq!(result["items"][0]["pins"]["status"], "unavailable");
    assert_eq!(result["items"][0]["pads"]["status"], "multiple");
    assert!(result["items"][0]["pads"]["left"].is_null());
    data["left"]["pads"][2]["number"] = json!("1");
    data["left"]["pads"][2]["id"] = json!("a1");
    q.paging.limit = 1;
    let result = q.report(&data).unwrap();
    assert_eq!(result["items"][0]["pads"]["status"], "ambiguous_id");
    assert_eq!(result["next_offset"], 1);
    q.paging.offset = 1;
    let result = q.report(&data).unwrap();
    assert_eq!(result["items"][0]["number"], "1");
    assert!(result["next_offset"].is_null());
    data["left"]["pads"][2] = json!({"number_status":"invalid","number":null});
    assert_eq!(
        q.report(&data).unwrap()["summary"]["pads"]["states"]["invalid_numbers"],
        1
    );
}
