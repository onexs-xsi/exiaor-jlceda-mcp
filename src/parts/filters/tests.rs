use super::*;
use crate::parts::Search;

fn query(value: Value) -> Search {
    let mut args: Search = serde_json::from_value(json!({
        "project":"Example","query":"capacitor","attributes":["Value","Type"],"filters":value
    }))
    .unwrap();
    args.validate().unwrap();
    args
}

#[test]
fn only_projection_keys_reach_the_editor_and_no_filter_keeps_original_modes() {
    let request = query(json!([
        {"key":"Value","op":"gte","value":"47nF"},
        {"key":"Voltage","op":"lte","value":"20V"},
        {"key":"Voltage","op":"gte","value":"5V"}
    ]));
    assert_eq!(
        columns(&request.attributes, &request.filters),
        ["Value", "Type", "Voltage"]
    );
    assert!(json!(request).get("filters").is_none());
    let schema = json!(schemars::schema_for!(Search));
    assert_eq!(schema["properties"]["filters"]["maxItems"], 12);
    assert_eq!(schema["oneOf"].as_array().unwrap().len(), 2);
    let mut page = json!({"items":[{"device_id":"x"}],"page":1});
    let original = page.clone();
    summarize(&mut page, &[], &[], false).unwrap();
    assert_eq!(original, page);
}

#[test]
fn screening_separates_unavailable_from_rejected_without_changing_pagination() {
    let q = query(json!([
        {"key":"Value","op":"within","value":"47nF..0.1uF"},
        {"key":"Type","op":"contains","value":"X7"}
    ]));
    let mut data = json!({"page":2,"may_have_more":true,"items":[
        {"device_id":"a","spec":{"Value":"0.1μF","Type":"X7R"}},
        {"device_id":"b","spec":{"Value":"47nF","Type":"X7R"}},
        {"device_id":"c","spec":{"Value":"0.1mF","Type":"X7R"}},
        {"device_id":"d","spec":{"Value":"4V","Type":"X7R"}},
        {"device_id":"e","spec":{"Type":"X7R"}},
        {"device_id":"f","spec":{"Value":"10nF or 100nF","Type":"X7R"}},
        {"device_id":"g","spec":{"Value":null,"Type":"x7r"}}
    ]});
    summarize(
        &mut data,
        &prepare(&q.filters).unwrap(),
        &q.attributes,
        false,
    )
    .unwrap();
    assert_eq!(data["items"].as_array().unwrap().len(), 2);
    assert_eq!(data["items"][0]["spec"]["Value"], "0.1μF");
    assert_eq!(data["page"], 2);
    assert_eq!(data["may_have_more"], true);
    let screen = &data["screening"];
    assert_eq!(screen["scope"], "keyword_page");
    assert_eq!(screen["examined"], 7);
    assert_eq!(screen["matched"], 2);
    assert_eq!(screen["rejected"], 2);
    assert_eq!(screen["unknown"], 3);
    assert_eq!(
        screen["not_selected"][1]["reasons"][0]["reason"],
        "different_dimension"
    );
    assert_eq!(
        screen["not_selected"][3]["reasons"][0]["reason"],
        "unknown_quantity"
    );
    assert_eq!(screen["not_selected"][4]["status"], "rejected");
    assert_eq!(
        data["comparison"][0]["bounds"],
        json!({"unit":"F","min":"0.000000047","max":"0.0000001"})
    );
    assert_eq!(data["comparison"][1]["distinct_values"], 1);
    assert!(data["comparison"][1]["bounds"].is_null());
}

#[test]
fn exact_code_misses_are_distinct_from_unknown_attributes_and_whole_range_failures() {
    let q = query(json!([
        {"key":"Type","op":"eq","value":"X7R"},
        {"key":"Temp","op":"covers","value":"-40..85°C"},
        {"key":"Current","op":"gte","value":"100mA"},
        {"key":"Current","op":"lte","value":"1A"}
    ]));
    let mut data = json!({"missing":["C4"],"page":null,"items":[
        {"part":"C1","spec":{"Type":"X7R","Temp":"-55~125℃","Current":"0.1..1A"}},
        {"part":"C2","spec":{"Type":"X7R","Temp":"-40..85℃","Current":"0.05..1.1A"}},
        {"part":"C3","spec":{"Type":"X7R","Temp":"-40..85°C","Current":500}}
    ]});
    summarize(
        &mut data,
        &prepare(&q.filters).unwrap(),
        &q.attributes,
        true,
    )
    .unwrap();
    assert_eq!(data["missing"], json!(["C4"]));
    assert_eq!(data["screening"]["scope"], "exact_codes");
    assert_eq!(data["items"][0]["part"], "C1");
    let omitted = &data["screening"]["not_selected"];
    assert_eq!(omitted[0]["reasons"].as_array().unwrap().len(), 2);
    assert_eq!(omitted[1]["status"], "unknown");
    assert_eq!(data["comparison"].as_array().unwrap().len(), 2);
    assert_eq!(data["comparison"][0]["missing_or_unsupported"], 1);
}

#[test]
fn invalid_conditions_fail_and_incommensurable_columns_have_no_bounds() {
    for (op, value) in [
        ("gte", "1..2V"),
        ("lte", "1"),
        ("within", "5A..1A"),
        ("contains", " "),
    ] {
        let q = query(json!([{"key":"Value","op":op,"value":value}]));
        assert!(prepare(&q.filters).is_err());
    }
    let q = query(Value::Array(vec![
        json!({"key":"X","op":"eq","value":"v"});
        13
    ]));
    assert!(prepare(&q.filters).is_err());
    for raw in [Value::Null, json!(1), json!("2V"), json!("~0.2nF")] {
        let entries = [
            json!({"spec":{"Value":"1nF"}}),
            json!({"spec":{"Value":raw}}),
        ];
        assert!(compare("Value", &entries)["bounds"].is_null());
    }
}
