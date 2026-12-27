use super::*;
use std::fs;
use tempfile::TempDir;

const DEVICE: &str = r#"{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"dev"}|
{"type":"META","ticket":9}||{"title":"样例","attributes":{"Symbol":"s","Footprint":"fp","Supplier Part":"C100","3D Model":"mesh","3D Model Title":"Shape","3D Model Transform":"1,2,3,4,5,6,7,8,9"}}|"#;
const SYMBOL: &str = r#"{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"s"}|
{"type":"META","ticket":1}||{"title":"接口"}|
{"type":"PIN","id":"p1","ticket":2}||{"partId":"A","dotX":-15,"dotY":3,"length":5,"rotation":90}|
{"type":"ATTR","id":"a","ticket":3}||{"parentId":"p1","key":"Pin Name","value":"信号"}|
{"type":"ATTR","id":"b","ticket":4}||{"parentId":"p1","key":"Pin Number","value":"01"}|
{"type":"PIN","id":"p2","ticket":5}||{"partId":"B","positionX":35,"positionY":2}|
{"type":"ATTR","id":"c","ticket":6}||{"parentId":"p2","key":"NUMBER","value":"01"}|
{"type":"PIN","id":"p3","ticket":7}||{"partId":"B"}|"#;
const FOOTPRINT: &str = r#"{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp"}|
{"type":"META","ticket":1}||{"title":"焊盘"}|
{"type":"CANVAS","ticket":2}||{"unit":"mm"}|
{"type":"PAD","ticket":3,"id":"pad1"}||{"num":1,"centerX":-12.5,"centerY":9,"padAngle":180,"layerId":1,"defaultPad":{"padType":"RECT","width":6,"height":7}}|
{"type":"PAD","ticket":4,"id":"pad2"}||{"num":"1"}|
{"type":"PAD","ticket":5,"id":"pad3"}||{"num":""}|"#;

fn fixture(device: &str, symbol: &str, footprint: &str) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("test.eprj3"), r#"{"format":"folder"}"#).unwrap();
    fs::create_dir_all(dir.path().join("sch/circuit")).unwrap();
    fs::write(
        dir.path().join("sch/circuit/a.esch2"),
        format!("{device}\n{symbol}\n{footprint}"),
    )
    .unwrap();
    dir
}

fn read(dir: &TempDir, mut args: Value) -> Outcome {
    args["path"] = json!(dir.path());
    serde_json::from_value::<Inspect>(args).unwrap().read()
}

#[test]
fn comparisons_count_repeated_and_missing_numbers_across_symbol_units() {
    let dir = fixture(DEVICE, SYMBOL, FOOTPRINT);
    let list = read(&dir, json!({})).unwrap();
    let row = &list["items"][0];
    assert_eq!(row["symbol"]["terminals"], 3);
    assert_eq!(row["footprint"]["status"], "present");
    assert_eq!(
        row["number_comparison"],
        json!({
            "pins_without_pad":["01"],"pads_without_pin":["1"],
            "duplicate_pins":["01"],"duplicate_pads":["1"],
            "unnumbered_pins":1,"unnumbered_pads":1
        })
    );
    let symbols = read(&dir, json!({"view":"symbols"})).unwrap();
    assert_eq!(symbols["items"][0]["duplicate_numbers"], json!(["01"]));
    assert_eq!(symbols["items"][0]["unnumbered"], 1);
    let attrs = read(
        &dir,
        json!({"view":"attributes","document_id":"dev","limit":1}),
    )
    .unwrap();
    assert_eq!(attrs["total"], 6);
    assert_eq!(attrs["items"][0]["source"]["line"], 2);
}

#[test]
fn terminal_labels_accept_exact_integer_limits_and_preserve_textual_numbers() {
    for (token, expected) in [
        (json!(0), json!("0")),
        (json!(i64::MIN), json!(i64::MIN.to_string())),
        (json!(u64::MAX), json!(u64::MAX.to_string())),
        (json!(" 01 "), json!("01")),
        (json!("1.0"), json!("1.0")),
        (json!("1e0"), json!("1e0")),
        (json!(" 甲-2 "), json!("甲-2")),
        (json!("18446744073709551616"), json!("18446744073709551616")),
        (json!("  "), Value::Null),
    ] {
        let symbol = SYMBOL.replacen(r#""01""#, &token.to_string(), 1);
        let fp = FOOTPRINT.replacen(r#""num":1"#, &format!(r#""num":{token}"#), 1);
        let dir = fixture(DEVICE, &symbol, &fp);
        for view in ["pins", "pads"] {
            let page = read(&dir, json!({"view":view})).unwrap();
            assert_eq!(page["items"][0]["number"], expected, "{view} {token}");
            let status = if expected.is_null() {
                "missing"
            } else {
                "present"
            };
            assert_eq!(page["items"][0]["number_status"], status);
        }
    }
}

#[test]
fn numerical_approximations_are_invalid_not_unnumbered_or_compared() {
    // Keep the numeric token in the log until the project reader parses it.
    for raw in [
        "1.0",
        "1.5",
        "1e0",
        "18446744073709551616",
        "-9223372036854775809",
        "false",
    ] {
        let symbol = SYMBOL.replacen(r#""01""#, raw, 1);
        let fp = FOOTPRINT.replacen(r#""num":1"#, &format!(r#""num":{raw}"#), 1);
        let dir = fixture(DEVICE, &symbol, &fp);
        for view in ["pins", "pads"] {
            let page = read(&dir, json!({"view":view})).unwrap();
            assert_eq!(page["items"][0]["number_status"], "invalid", "{view} {raw}");
            assert!(page["items"][0]["number"].is_null());
        }
        for view in ["symbols", "footprints"] {
            let page = read(&dir, json!({"view":view})).unwrap();
            assert_eq!(page["items"][0]["uncertain_numbers"], 1);
            assert_eq!(page["items"][0]["unnumbered"], 1);
        }
        let devices = read(&dir, json!({})).unwrap();
        assert_eq!(
            devices["items"][0]["comparison_status"],
            "uncertain_numbers"
        );
        assert!(devices["items"][0]["number_comparison"].is_null());
    }
}

#[test]
fn unreadable_pad_bodies_are_not_reported_as_unnumbered_pads() {
    for raw in ["null", "false", "5", "[]", r#""broken""#, r#"{"num":[]}"#] {
        let fp = format!(
            "{FOOTPRINT}\n{}||{raw}|",
            r#"{"type":"PAD","ticket":6,"id":"bad"}"#
        );
        let dir = fixture(DEVICE, SYMBOL, &fp);
        let pads = read(&dir, json!({"view":"pads"})).unwrap();
        let bad = &pads["items"][0];
        assert_eq!(bad["id"], "bad");
        assert_eq!(bad["number_status"], "invalid", "{raw}");
        let stats = read(&dir, json!({"view":"footprints"})).unwrap();
        assert_eq!(stats["items"][0]["unnumbered"], 1);
        assert_eq!(stats["items"][0]["uncertain_numbers"], 1);
        let report = read(&dir, json!({})).unwrap();
        let device = &report["items"][0];
        assert_eq!(device["footprint"]["unnumbered"], 1);
        assert_eq!(device["comparison_status"], "uncertain_numbers");
        assert!(device["number_comparison"].is_null());
    }
}

#[test]
fn a_footprint_needs_a_numbered_pad_before_claiming_a_number_comparison() {
    let fp = FOOTPRINT
        .replace(r#""num":1"#, r#""num":null"#)
        .replace(r#""num":"1""#, r#""hole":{"diameter":5}"#);
    let dir = fixture(DEVICE, SYMBOL, &fp);
    let result = read(&dir, json!({})).unwrap();
    let device = &result["items"][0];
    assert_eq!(device["footprint"]["unnumbered"], 3);
    assert_eq!(device["comparison_status"], "no_numbered_pads");
    assert!(device["number_comparison"].is_null());
}

#[test]
fn source_coordinates_and_display_units_stay_distinct() {
    let dir = fixture(DEVICE, SYMBOL, FOOTPRINT);
    let pins = read(
        &dir,
        json!({"view":"pins","number":"01","document_id":"s","limit":1}),
    )
    .unwrap();
    assert_eq!(pins["total"], 2);
    assert_eq!(pins["next_offset"], 1);
    assert_eq!(pins["units"]["pins"], "10 mil");
    assert_eq!(pins["items"][0]["x"], -15);
    assert_eq!(pins["items"][0]["name"], "信号");
    assert_eq!(pins["items"][0]["number_sources"][0]["id"], "b");
    let next = read(&dir, json!({"view":"pins","offset":1})).unwrap();
    assert_eq!(next["items"][0]["x"], 35);
    assert_eq!(next["items"][1]["coordinate_status"], "missing");
    let footprint = read(&dir, json!({"view":"footprints"})).unwrap();
    assert_eq!(footprint["items"][0]["display_unit"], "mm");
    let pads = read(&dir, json!({"view":"pads","number":"1"})).unwrap();
    assert_eq!(pads["units"]["pads"], "mil");
    assert_eq!(pads["items"][0]["x"], -12.5);
    assert_eq!(pads["items"][0]["width"], 6);
    assert!(read(&dir, json!({"view":"devices","number":"1"})).is_err());
}

#[test]
fn conflicting_numbers_or_links_do_not_invent_a_mapping() {
    let extra = r#"{"type":"ATTR","ticket":10,"id":"f"}||{"parentId":"p1","key":"Pin Number","value":"2"}|"#;
    let dir = fixture(DEVICE, &format!("{SYMBOL}\n{extra}"), FOOTPRINT);
    assert_eq!(
        read(&dir, json!({"view":"pins"})).unwrap()["items"][0]["number_status"],
        "ambiguous"
    );
    assert!(read(&dir, json!({})).unwrap()["items"][0]["number_comparison"].is_null());
    let dir = fixture(DEVICE, SYMBOL, "");
    let missing = read(&dir, json!({})).unwrap();
    assert_eq!(missing["items"][0]["footprint"]["status"], "missing");
    assert!(missing["items"][0]["number_comparison"].is_null());
    let deleted = r#"{"type":"DELETE_DOC","ticket":25}||{"isDelete":true}"#;
    let dir = fixture(DEVICE, SYMBOL, &format!("{FOOTPRINT}\n{deleted}"));
    assert_eq!(
        read(&dir, json!({})).unwrap()["items"][0]["footprint"]["status"],
        "deleted"
    );
}

#[test]
fn mixed_coordinate_pairs_and_wrong_target_types_are_explicit() {
    let symbol = SYMBOL.replace(r#""dotY":3"#, r#""dotY":3,"positionX":12,"positionY":3"#);
    let dir = fixture(
        &DEVICE.replace(r#""Footprint":"fp""#, r#""Footprint":"s""#),
        &symbol,
        FOOTPRINT,
    );
    let row = &read(&dir, json!({"view":"pins"})).unwrap()["items"][0];
    assert_eq!(row["coordinate_status"], "ambiguous");
    assert!(row.get("x").is_none());
    let dev = &read(&dir, json!({})).unwrap()["items"][0];
    assert_eq!(dev["footprint"]["status"], "wrong_type");
    assert_eq!(dev["comparison_status"], "unresolved_reference");
}

#[test]
fn model_transform_syntax_is_not_geometry_validation() {
    for (value, status) in [
        ("1,2,3,4,5,6,7,8,9", "nine_numbers"),
        ("0,2,-3,90,45,10,0,0,0", "nine_numbers"),
        ("  v2:opaque", "unsupported_matrix"),
        ("v2:opaque", "unsupported_matrix"),
        ("   ", "absent"),
        ("1,2,3", "invalid"),
        ("1,2,3,NaN,5,6,7,8,9", "invalid"),
    ] {
        let dir = fixture(
            &DEVICE.replace("1,2,3,4,5,6,7,8,9", value),
            SYMBOL,
            FOOTPRINT,
        );
        let page = read(&dir, json!({"view":"models"})).unwrap();
        let model = &page["items"][0];
        assert_eq!(model["transform_format"], status);
        assert_eq!(model["raw_parameters"].is_array(), status == "nine_numbers");
        if value.starts_with("0,") {
            assert_eq!(model["nonpositive_size_slots"], json!([1, 3]));
        }
        assert_eq!(model["assembly_verified"], false);
        assert_eq!(
            model["transform"],
            json!((status == "nine_numbers").then_some(value))
        );
        assert_eq!(model["model_title"], "Shape");
        assert_eq!(model["model_title_status"], "declared");
        assert_eq!(model["model_id"], "mesh");
        assert_eq!(model["model_status"], "declared");
        assert_eq!(model["geometry_checked"], false);
        assert_eq!(model["meta_source"]["line"], 2);
    }
}

#[test]
fn model_list_limits_identifiers_and_never_echoes_model_payloads() {
    for (id, status) in [
        (json!("9_mesh-A"), "declared"),
        (json!("a".repeat(64)), "declared"),
        (json!("a".repeat(65)), "value_omitted"),
        (json!("-hidden"), "value_omitted"),
        (json!("dir/hidden.step"), "value_omitted"),
        (json!(r"dir\hidden.step"), "value_omitted"),
        (json!("https://example.invalid/hidden"), "value_omitted"),
        (json!("data:model/step,hidden"), "value_omitted"),
        (json!({"opaque":"hidden"}), "invalid"),
        (json!(" "), "absent"),
        (Value::Null, "absent"),
    ] {
        let device = DEVICE
            .replace(r#""mesh""#, &id.to_string())
            .replace("Shape", "data:application/octet-stream,hidden")
            .replace("1,2,3,4,5,6,7,8,9", &"hidden".repeat(100));
        let dir = fixture(&device, SYMBOL, FOOTPRINT);
        let page = read(&dir, json!({"view":"models","document_id":"dev"})).unwrap();
        let model = &page["items"][0];
        assert_eq!(model["model_status"], status);
        assert_eq!(
            model["model_id"],
            if status == "declared" {
                id
            } else {
                Value::Null
            }
        );
        assert_eq!(model["transform_format"], "value_omitted");
        assert!(model["transform"].is_null());
        assert_eq!(model["model_title_status"], "value_omitted");
        assert!(model["model_title"].is_null());
        assert!(!page.to_string().contains("hidden"));
    }
    assert_eq!(transform_format(&json!(["hidden"])), "unknown_format");
    assert_eq!(transform_format(&Value::Null), "absent");
}

#[test]
fn model_title_is_a_bounded_label_independent_of_the_id() {
    for (title, status) in [
        (json!("连接器 A-2 (THT)"), "declared"),
        (json!("dir/hidden.step"), "value_omitted"),
        (json!("hidden.step"), "value_omitted"),
        (json!("未".repeat(22)), "value_omitted"),
        (json!(["hidden"]), "invalid"),
        (Value::Null, "absent"),
    ] {
        let device = DEVICE.replace(r#""Shape""#, &title.to_string());
        let dir = fixture(&device, SYMBOL, FOOTPRINT);
        let page = read(&dir, json!({"view":"models"})).unwrap();
        let row = &page["items"][0];
        assert_eq!(row["model_id"], "mesh");
        assert_eq!(row["model_title_status"], status);
        assert_eq!(
            row["model_title"],
            if status == "declared" {
                title
            } else {
                Value::Null
            }
        );
        assert!(!page.to_string().contains("hidden"));
    }
}

#[test]
fn unavailable_model_metadata_cannot_supply_an_id_or_transform_status() {
    let conflict = r#"{"type":"ATTR","id":"a","ticket":10}||{"value":1}|
{"type":"ATTR","id":"a","ticket":10}||{"value":2}|"#;
    let extra = r#"{"type":"META","id":"extra","ticket":10}||{"attributes":{}}|"#;
    let delete = r#"{"type":"DELETE_DOC","ticket":10}||{"isDelete":true}|"#;
    for (device, status) in [
        (format!("{DEVICE}\n{conflict}"), "conflict"),
        (format!("{DEVICE}\n{extra}"), "ambiguous_metadata"),
        (format!("{DEVICE}\n{delete}"), "deleted"),
        (DEVICE.replace("attributes", "other"), "present"),
    ] {
        let dir = fixture(&device, SYMBOL, FOOTPRINT);
        let page = read(&dir, json!({"view":"models"})).unwrap();
        let model = &page["items"][0];
        assert_eq!(model["status"], status);
        assert_eq!(model["model_status"], "unavailable");
        assert!(model["model_id"].is_null());
        assert!(model["model_title"].is_null());
        assert_eq!(model["model_title_status"], "unavailable");
        assert!(model["transform"].is_null());
        assert_eq!(model["transform_format"], "unavailable");
        assert!(!page.to_string().contains("mesh"));
    }
}
