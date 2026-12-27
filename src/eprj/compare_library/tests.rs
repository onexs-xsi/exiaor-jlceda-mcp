use super::*;
use std::fs;
use tempfile::TempDir;

const DEVICE: &str = r#"{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"part"}|
{"type":"META","ticket":1}||{"attributes":{"Symbol":"sym","Footprint":"fp","Value":"4k7","3D Model":"mesh","3D Model Title":"A","3D Model Transform":"12,14,6,90,0,0,1,2,3"}}|"#;
const SYMBOL: &str = r#"{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym"}|
{"type":"META","ticket":1}||{"title":"unit"}|
{"type":"PART","ticket":2,"id":"A"}||{}|
{"type":"PIN","ticket":3,"id":"p"}||{"dotX":-15,"dotY":8,"rotation":0,"length":5,"partId":"A"}|
{"type":"ATTR","ticket":4,"id":"a"}||{"parentId":"p","key":"Pin Number","value":" 01 "}|
{"type":"ATTR","ticket":5,"id":"b"}||{"parentId":"p","key":"Pin Name","value":"IO"}|"#;
const FP: &str = r#"{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp"}|
{"type":"META","ticket":1}||{"title":"surface"}|
{"type":"CANVAS","ticket":2}||{"unit":"mm"}|
{"type":"PAD","ticket":3,"id":"pad"}||{"num":"01","centerX":10,"centerY":4,"padAngle":90,"layerId":1,"defaultPad":{"padType":"RECT","width":40,"height":12}}|"#;

fn fixture(device: &str, symbol: &str, fp: &str) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("fixture.eprj3"), r#"{"format":"folder"}"#).unwrap();
    fs::create_dir_all(dir.path().join("sch/S")).unwrap();
    fs::write(
        dir.path().join("sch/S/A.esch2"),
        format!("{device}\n{symbol}\n{fp}"),
    )
    .unwrap();
    dir
}
fn original() -> TempDir {
    fixture(DEVICE, SYMBOL, FP)
}
fn compare(a: &TempDir, b: &TempDir, args: Value) -> Outcome {
    let mut request = json!({"path":a.path(),"other_path":b.path().join("fixture.eprj3"),"device_id":"part","other_device_id":"part"});
    for (k, v) in args.as_object().unwrap() {
        request[k] = v.clone();
    }
    serde_json::from_value::<Compare>(request).unwrap().read()
}

#[test]
fn independent_ids_do_not_hide_pin_pad_or_attribute_changes() {
    let a = original();
    let b = fixture(
        &DEVICE.replace("part", "new").replace("4k7", "10k"),
        &SYMBOL
            .replace(r#""p""#, r#""q""#)
            .replace("-15", "-16")
            .replace("IO", "IN"),
        &FP.replace("40", "35").replace("pad\"", "land\""),
    );
    let pins = compare(&a, &b, json!({"view":"pins","other_device_id":"new"})).unwrap();
    assert_eq!(pins["total"], 1);
    assert_eq!(pins["items"][0]["number"], "01");
    assert_eq!(pins["items"][0]["changed_fields"], json!(["x", "name"]));
    assert_eq!(pins["units"]["pins"], "10 mil");
    let pads = compare(&a, &b, json!({"view":"pads","other_device_id":"new"})).unwrap();
    assert_eq!(pads["items"][0]["changed_fields"], json!(["width"]));
    assert_eq!(pads["units"]["pads"], "mil");
    let attrs = compare(&a, &b, json!({"view":"attributes","other_device_id":"new"})).unwrap();
    assert_eq!(attrs["total"], 3);
    assert_eq!(attrs["items"][2]["key"], "Value");
    assert_eq!(attrs["items"][2]["status"], "changed");
}

#[test]
fn zero_padded_numbers_do_not_merge_and_paging_is_stable() {
    let a = original();
    let b = fixture(DEVICE, SYMBOL, &FP.replace(r#""01""#, "1"));
    let rows = compare(&a, &b, json!({"limit":1})).unwrap();
    assert_eq!(rows["total"], 2);
    assert_eq!(rows["next_offset"], 1);
    assert_eq!(rows["items"][0]["before"]["status"], "one_each");
    assert_eq!(rows["items"][0]["after"]["status"], "pin_only");
    let row = compare(&a, &b, json!({"offset":1})).unwrap();
    assert_eq!(row["items"][0]["after"]["status"], "pad_only");
    let pad = compare(&a, &b, json!({"number":" 01 ","view":"pads"})).unwrap();
    assert_eq!(pad["items"][0]["status"], "before_only");
    assert_eq!(
        compare(&a, &b, json!({"view":"models","number":"01"})).unwrap_err(),
        INVALID
    );
}

#[test]
fn floating_point_labels_do_not_match_explicit_numeric_text() {
    let a = fixture(
        DEVICE,
        &SYMBOL.replace(" 01 ", " 1.5 "),
        &FP.replace(r#""01""#, r#""1.5""#),
    );
    let b = fixture(
        DEVICE,
        &SYMBOL.replace(r#"" 01 ""#, "1.5"),
        &FP.replace(r#""01""#, "1.5"),
    );
    for view in ["pins", "pads"] {
        let page = compare(&a, &b, json!({"view":view,"number":"1.5"})).unwrap();
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"][0]["status"], "uncertain");
        assert!(page["items"][0]["after"].is_null());
    }
    let page = compare(&a, &b, json!({})).unwrap();
    assert!(page["items"][0]["counts_changed"].is_null());
    let issues = compare(&a, &b, json!({"view":"issues"})).unwrap();
    assert_eq!(issues["total"], 2);
    for row in issues["items"].as_array().unwrap() {
        assert_eq!(row["side"], "after");
        assert_eq!(row["number_status"], "invalid");
    }
}

#[test]
fn unnumbered_pads_are_listed_without_hiding_numbered_pad_changes() {
    let extra = r#"{"type":"PAD","ticket":4,"id":"h1"}||{"hole":{"diameter":5}}|
{"type":"PAD","ticket":5,"id":"h2"}||{"num":"  "}|
{"type":"PAD","ticket":6,"id":"h3"}||{"num":null}|"#;
    let a = original();
    let b = fixture(DEVICE, SYMBOL, &format!("{FP}\n{extra}"));
    let numbers = compare(&a, &b, json!({})).unwrap();
    assert_eq!(numbers["before"]["footprint"]["unnumbered"], 0);
    assert_eq!(numbers["after"]["footprint"]["unnumbered"], 3);
    assert_eq!(numbers["after"]["footprint"]["uncertain_numbers"], 0);
    assert_eq!(numbers["items"][0]["after"]["status"], "one_each");
    assert_eq!(numbers["items"][0]["counts_changed"], false);
    let pads = compare(&a, &b, json!({"view":"pads"})).unwrap();
    assert_eq!(pads["total"], 1);
    assert_eq!(pads["items"][0]["status"], "same_fields");
    let issues = compare(&a, &b, json!({"view":"issues","limit":1,"offset":1})).unwrap();
    assert_eq!(issues["total"], 3);
    let issue = &issues["items"][0];
    assert_eq!(issue["reason"], "unnumbered_pad");
    assert_eq!(issue["source"]["id"], "h2");
    assert_eq!(issue["side"], "after");
    let modified = fixture(
        DEVICE,
        SYMBOL,
        &format!("{}\n{extra}", FP.replace("40", "35")),
    );
    let pads = compare(&a, &modified, json!({"view":"pads"})).unwrap();
    assert_eq!(pads["items"][0]["changed_fields"], json!(["width"]));
}

#[test]
fn missing_pin_numbers_and_unreadable_or_only_unnumbered_pads_keep_independent_uncertainty() {
    let a = original();
    let broken = fixture(
        DEVICE,
        SYMBOL,
        &format!("{FP}\n{}", r#"{"type":"PAD","ticket":4,"id":"bad"}||null|"#),
    );
    let only = fixture(DEVICE, SYMBOL, &FP.replace(r#""num":"01""#, r#""num":"""#));
    for (b, unnumbered, uncertain) in [(&broken, 0, 1), (&only, 1, 0)] {
        let numbers = compare(&a, b, json!({})).unwrap();
        assert_eq!(numbers["after"]["footprint"]["unnumbered"], unnumbered);
        assert_eq!(
            numbers["after"]["footprint"]["uncertain_numbers"],
            uncertain
        );
        assert_eq!(numbers["items"][0]["after"]["status"], "uncertain");
        assert!(numbers["items"][0]["counts_changed"].is_null());
        let pads = compare(&a, b, json!({"view":"pads"})).unwrap();
        assert_eq!(pads["items"][0]["status"], "uncertain");
    }
    let pins = fixture(DEVICE, &SYMBOL.replace(" 01 ", " "), FP);
    let page = compare(&a, &pins, json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["status"], "uncertain");
    assert_eq!(page["after"]["symbol"]["uncertain_numbers"], 1);
    let issue = compare(&a, &pins, json!({"view":"issues"})).unwrap();
    assert_eq!(issue["items"][0]["reason"], "unavailable_number");
}

#[test]
fn repeated_and_unavailable_numbers_are_never_paired_by_position() {
    let extra = r#"{"type":"PART","ticket":6,"id":"B"}||{}|
{"type":"PIN","ticket":7,"id":"q"}||{"partId":"B","dotX":1,"dotY":2}|
{"type":"ATTR","ticket":8,"id":"n"}||{"parentId":"q","key":"NUMBER","value":"01"}|"#;
    let a = original();
    let duplicate = fixture(DEVICE, &format!("{SYMBOL}\n{extra}"), FP);
    let pins = compare(&a, &duplicate, json!({"view":"pins"})).unwrap();
    assert_eq!(pins["items"][0]["status"], "duplicate");
    assert_eq!(pins["items"][0]["after_count"], 2);
    assert!(pins["items"][0]["after"].is_null());
    let conflict =
        r#"{"type":"ATTR","ticket":7,"id":"extra"}||{"parentId":"p","key":"NUMBER","value":"7"}|"#;
    let bad = fixture(DEVICE, &format!("{SYMBOL}\n{conflict}"), FP);
    let pins = compare(&a, &bad, json!({"view":"pins"})).unwrap();
    assert_eq!(pins["items"][0]["status"], "uncertain");
    assert_eq!(pins["after"]["symbol"]["uncertain_numbers"], 1);
    let issues = compare(&a, &bad, json!({"view":"issues"})).unwrap();
    assert_eq!(issues["items"][0]["number_status"], "ambiguous");
}

#[test]
fn deleted_missing_and_conflicted_links_do_not_suggest_terminal_removal() {
    let a = original();
    for (fp, status) in [
        (String::new(), "missing_document"),
        (
            format!(
                "{FP}\n{}",
                r#"{"type":"DELETE_DOC","ticket":7}||{"isDelete":true}"#
            ),
            "deleted",
        ),
        (
            format!(
                "{FP}\n{}",
                r#"{"type":"PAD","ticket":3,"id":"pad"}||{"num":"2"}"#
            ),
            "conflict",
        ),
    ] {
        let b = fixture(DEVICE, SYMBOL, &fp);
        let page = compare(&a, &b, json!({"view":"pads"})).unwrap();
        assert_eq!(page["after"]["footprint"]["status"], status);
        assert_eq!(page["items"][0]["status"], "uncertain");
        assert!(page["items"][0]["after_count"].is_null());
    }
    let bad = compare(&a, &a, json!({"other_device_id":"sym"})).unwrap();
    assert_eq!(bad["after"]["status"], "wrong_document_type");
    assert!(bad["items"][0]["counts_changed"].is_null());
}

#[test]
fn compatible_coordinate_fields_only_and_history_is_reduced_first() {
    let a = original();
    let revised = r#"{"type":"PIN","ticket":6,"id":"p"}||{"x":-15,"y":8,"yAxisDirection":"up","rotation":0,"length":5,"partId":"A"}|"#;
    let b = fixture(DEVICE, &format!("{SYMBOL}\n{revised}"), FP);
    let page = compare(&a, &b, json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["status"], "uncertain");
    assert_eq!(page["items"][0]["after"]["frame"], "xy_up");
    assert_eq!(
        page["items"][0]["unknown_fields"],
        json!(["x", "y", "rotation"])
    );
    let same = compare(&b, &b, json!({"view":"pins"})).unwrap();
    assert_eq!(same["items"][0]["status"], "same_fields");
    assert_eq!(same["items"][0]["after_count"], 1);
}

#[test]
fn model_parameters_and_opaque_data_are_bounded_and_never_evaluated() {
    let a = original();
    let b = fixture(
        &DEVICE
            .replace("90,0,0,1", "45,0,0,5")
            .replace("mesh", "solid"),
        SYMBOL,
        FP,
    );
    let page = compare(&a, &b, json!({"view":"models"})).unwrap();
    assert_eq!(page["items"][0]["status"], "changed");
    assert_eq!(
        page["items"][2]["changed_parameters"],
        json!(["rotZ", "offX"])
    );
    assert_eq!(
        page["items"][2]["changes"],
        json!([
            {"slot":4,"before":90.0,"after":45.0},{"slot":7,"before":1.0,"after":5.0}
        ])
    );
    assert_eq!(page["items"][2]["after"]["rotation_order_verified"], false);
    for (value, status) in [
        ("v2:opaque", "unsupported_matrix"),
        ("1,2,3", "invalid_transform"),
        ("0,0,0,0,0,0,NaN,1,2", "invalid_transform"),
    ] {
        let other = fixture(
            &DEVICE
                .replace("12,14,6,90,0,0,1,2,3", value)
                .replace("mesh", &"opaque".repeat(2000)),
            SYMBOL,
            FP,
        );
        let page = compare(&a, &other, json!({"view":"models"})).unwrap();
        assert_eq!(page["items"][0]["after"]["status"], "value_omitted");
        assert_eq!(page["items"][2]["after"]["status"], status);
        assert_eq!(page["items"][2]["status"], "uncertain");
        assert!(!page.to_string().contains("opaque"));
    }
}

#[test]
fn unmarked_pin_coordinates_are_not_labeled_as_explicitly_down() {
    let original = SYMBOL.replace("dotX", "x").replace("dotY", "y");
    let down = original.replace(r#""x":-15"#, r#""x":-15,"yAxisDirection":"down""#);
    let a = fixture(DEVICE, &original, FP);
    let b = fixture(DEVICE, &down, FP);
    let page = compare(&a, &b, json!({"view":"pins"})).unwrap();
    let pin = &page["items"][0];
    assert_eq!(pin["before"]["frame"], "xy");
    assert_eq!(pin["after"]["frame"], "xy_down");
    assert_eq!(pin["status"], "uncertain");
    assert_eq!(pin["unknown_fields"], json!(["x", "y", "rotation"]));
}

const UP: &str = r#"{"type":"CANVAS","ticket":6,"id":"c"}||{"yAxisDirection":"up"}|"#;
const DOWN: &str = r#"{"type":"CANVAS","ticket":6,"id":"c"}||{"yAxisDirection":"down"}|"#;

#[test]
fn symbol_canvas_controls_the_pin_frame_after_history_resolution() {
    let unmarked = original();
    let up = fixture(DEVICE, &format!("{SYMBOL}\n{UP}"), FP);
    let down = fixture(DEVICE, &format!("{SYMBOL}\n{DOWN}"), FP);
    let page = compare(&up, &down, json!({"view":"pins"})).unwrap();
    let pin = &page["items"][0];
    assert_eq!(pin["before"]["frame"], "dot_up");
    assert_eq!(pin["after"]["frame"], "dot_down");
    assert_eq!(pin["status"], "uncertain");
    assert_eq!(pin["unknown_fields"], json!(["x", "y", "rotation"]));
    let same = compare(&down, &down, json!({"view":"pins"})).unwrap();
    assert_eq!(same["items"][0]["status"], "same_fields");
    let revised = UP.replace(r#""ticket":6"#, r#""ticket":7"#);
    let current = fixture(DEVICE, &format!("{SYMBOL}\n{DOWN}\n{revised}"), FP);
    let page = compare(&unmarked, &current, json!({"view":"pins"})).unwrap();
    assert_eq!(page["before"]["symbol"]["canvas_axis"], "unmarked");
    assert_eq!(page["after"]["symbol"]["canvas_axis"], "up");
    assert_eq!(page["items"][0]["status"], "same_fields");
}

#[test]
fn unresolved_canvas_does_not_hide_counts_or_non_coordinate_differences() {
    let original = original();
    for (canvas, axis) in [
        (UP.replace(r#""up""#, "null"), "unknown"),
        (UP.replace("up", "other"), "unknown"),
        (format!("{UP}\n{DOWN}"), "conflict"),
        (
            format!("{UP}\n{}", DOWN.replace(r#""c""#, r#""d""#)),
            "conflict",
        ),
    ] {
        let other = fixture(DEVICE, &format!("{SYMBOL}\n{canvas}"), FP);
        let pins = compare(&other, &other, json!({"view":"pins"})).unwrap();
        assert_eq!(pins["after"]["symbol"]["canvas_axis"], axis);
        assert_eq!(pins["items"][0]["status"], "uncertain");
        assert_eq!(
            pins["items"][0]["unknown_fields"],
            json!(["x", "y", "rotation"])
        );
        let numbers = compare(&original, &other, json!({})).unwrap();
        assert_eq!(numbers["items"][0]["counts_changed"], false);
        let pads = compare(&original, &other, json!({"view":"pads"})).unwrap();
        assert_eq!(pads["items"][0]["status"], "same_fields");
    }
    let changed = SYMBOL
        .replace(r#""length":5"#, r#""length":9,"yAxisDirection":"down""#)
        .replace("IO", "IN");
    let other = fixture(DEVICE, &format!("{changed}\n{UP}"), FP);
    let pins = compare(&original, &other, json!({"view":"pins"})).unwrap();
    let pin = &pins["items"][0];
    assert_eq!(pin["after"]["coordinate_status"], "conflicting_axes");
    assert_eq!(pin["status"], "changed");
    assert_eq!(pin["changed_fields"], json!(["length", "name"]));
    assert_eq!(pin["unknown_fields"], json!(["x", "y", "rotation"]));

    let conflict = r#"{"type":"PIN","id":"p","ticket":3}||{"partId":"B"}|"#;
    let ambiguous = fixture(DEVICE, &format!("{SYMBOL}\n{UP}\n{DOWN}\n{conflict}"), FP);
    let page = compare(&original, &ambiguous, json!({})).unwrap();
    assert_eq!(page["after"]["symbol"]["status"], "conflict");
    assert!(page["items"][0]["counts_changed"].is_null());
}
