use super::*;
use std::fs;
use tempfile::TempDir;

const HEAD: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"sheet"}|"#;

fn project(rows: &str) -> TempDir {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("demo.eprj3"), r#"{"format":"folder"}"#).unwrap();
    fs::create_dir_all(root.path().join("sch/s")).unwrap();
    fs::write(root.path().join("sch/s/a.esch2"), format!("{HEAD}\n{rows}")).unwrap();
    root
}

fn query(path: &std::path::Path, mut args: Value) -> Outcome {
    args["path"] = json!(path);
    serde_json::from_value::<Inspect>(args).unwrap().read()
}

#[tokio::test]
async fn generated_component_and_wire_match_only_at_an_endpoint() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("test");
    let request = json!({
        "project":{"output_dir":path,"schematic":"S","pages":[{"title":"A","wires":[
            {"start":[0,100],"end":[40,100],"net":"SIG"},
            {"start":[160,90],"end":[160,110],"net":"OTHER"}
        ]}]},
        "name":"pair","page":"A","designator":"U1","value":"sample","x":100,"y":100,
        "body_width":80,"body_height":40,"pin_length":20,
        "terminals":[
            {"number":"1","name":"A","side":"left","pin_y":0,"pad_x":-50,"pad_y":0,"pad_width":30,"pad_height":40},
            {"number":"2","name":"B","side":"right","pin_y":0,"pad_x":50,"pad_y":0,"pad_width":30,"pad_height":40}
        ]
    });
    let plan = serde_json::from_value::<crate::eprj::create::design::Request>(request)
        .unwrap()
        .run()
        .await
        .unwrap();
    let result = serde_json::from_value::<crate::eprj::create::design::Apply>(
        json!({"request":plan["request"],"plan_id":plan["plan_id"]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    let pins = query(&path, json!({"view":"pins","designator":"U1","net":"SIG"})).unwrap();
    assert_eq!(pins["summary"]["pins"], 2);
    assert_eq!(pins["summary"]["pins_without_endpoint"], 1);
    assert_eq!(pins["total"], 1);
    assert_eq!(pins["items"][0]["pin_id"], result["terminals"][0]["pin_id"]);
    assert_eq!(pins["items"][0]["pad_mapping"], "number_match");
    assert_eq!(pins["items"][0]["point"], json!([40, 100]));
    let contacts = query(&path, json!({"view":"contacts"})).unwrap();
    assert_eq!(contacts["items"][0]["kind"], "pin_on_interior");
    assert_eq!(contacts["items"][0]["joins"], false);
}

#[test]
fn sheet_endpoints_cover_the_signed_coordinate_range_without_snapping() {
    let root = project(
        r#"{"type":"WIRE","ticket":1,"id":"a"}||{"dots":[[-2147483648,0,2147483647,0]]}|
{"type":"WIRE","ticket":2,"id":"b"}||{"dots":[[0,-2147483648,0,2147483647]]}|"#,
    );
    let segments = query(root.path(), json!({"view":"segments"})).unwrap();
    assert_eq!(segments["total"], 2);
    let first = &segments["items"][0];
    assert_eq!(first["start"], json!([i32::MIN, 0]));
    assert_eq!(first["end"], json!([i32::MAX, 0]));
    let hits = query(root.path(), json!({"view":"contacts"})).unwrap();
    assert_eq!(hits["items"][0]["kind"], "crossing");
    assert_eq!(hits["items"][0]["joins"], false);
    for value in [-2147483648.001, 2147483647.001, 0.0005] {
        assert!(geometry::pair(&json!(value), &json!(0)).is_none());
    }
}

#[test]
fn crossed_touching_and_overlapping_interiors_do_not_join() {
    let rows = r#"{"type":"WIRE","ticket":1,"id":"a"}||{"dots":[[0,0,100,0]]}|
{"type":"WIRE","ticket":2,"id":"b"}||{"dots":[[10,-5,10,5]]}|
{"type":"WIRE","ticket":3,"id":"c"}||{"dots":[[20,0,20,9]]}|
{"type":"WIRE","ticket":4,"id":"d"}||{"dots":[[40,0,60,0]]}|"#;
    let root = project(rows);
    let page = query(root.path(), json!({"view":"contacts"})).unwrap();
    assert_eq!(page["summary"]["groups"], 4);
    assert_eq!(page["total"], 3);
    for (n, kind) in ["crossing", "endpoint_on_interior", "overlap"]
        .into_iter()
        .enumerate()
    {
        assert_eq!(page["items"][n]["kind"], kind);
        assert_eq!(page["items"][n]["joins"], false);
    }
}

#[test]
fn shared_endpoints_chain_but_duplicate_labels_and_pages_stay_separate() {
    let rows = r#"{"type":"WIRE","ticket":1,"id":"w"}||{"dots":[[0,0,5,0,10,0],[20,0,30,0]]}|
{"type":"ATTR","ticket":2,"id":"a"}||{"parentId":"w","key":"NET","value":"A"}|
{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"other"}|
{"type":"WIRE","ticket":1,"id":"w"}||{"dots":[[0,0,5,0]]}|
{"type":"ATTR","ticket":2,"id":"a"}||{"parentId":"w","key":"NET","value":"A"}|"#;
    let root = project(rows);
    let page = query(root.path(), json!({"net":"A","limit":1})).unwrap();
    assert_eq!(page["total"], 3);
    assert_eq!(page["next_offset"], 1);
    assert_eq!(page["items"][0]["same_name_groups"], 3);
    let selected = query(root.path(), json!({"document_id":"sheet"})).unwrap();
    assert_eq!(selected["total"], 2);
    assert_eq!(selected["items"][0]["segments"], 2);
    assert_eq!(selected["summary"]["issues"], 1);
    let rows = query(root.path(), json!({"view":"segments"})).unwrap();
    assert_eq!(rows["total"], 4);
    for row in rows["items"].as_array().unwrap() {
        let count = if row["document_id"] == "sheet" { 3 } else { 1 };
        assert_eq!(row["wire_id"], "w");
        assert_eq!(row["wire_segment_count"], count);
        assert_eq!(row["direct_net"], "A");
        assert_eq!(row["source_type"], "WIRE");
    }
    assert!(query(root.path(), json!({"document_id":"missing"})).is_err());
}

const LINES: &str = r#"{"type":"WIRE","ticket":1,"id":"a"}||{}|
{"type":"LINE","ticket":2,"id":"l"}||{"lineGroup":"a","startX":0,"startY":0,"endX":10,"endY":0}|
{"type":"ATTR","ticket":3,"id":"n"}||{"parentId":"a","key":"NET","value":"信号"}|
{"type":"WIRE","ticket":4,"id":"b"}||{}|
{"type":"LINE","ticket":5,"id":"m"}||{"lineGroup":"b","startX":10,"startY":0,"endX":20,"endY":0}|
{"type":"LINE","ticket":6,"id":"p"}||{"lineGroup":"b","startX":20,"startY":0,"endX":30,"endY":0}|"#;

#[test]
fn segment_metadata_is_sheet_local_before_filtering_and_never_inherits_an_attribute() {
    let root = project(LINES);
    let rows = query(root.path(), json!({"view":"segments","net":"信号"})).unwrap();
    assert_eq!(rows["total"], 3);
    let first = &rows["items"][0];
    assert_eq!(first["source_type"], "LINE");
    assert_eq!(first["source_id"], "l");
    assert_eq!(first["wire_segment_count"], 1);
    assert_eq!(first["direct_net"], "信号");
    let page = query(
        root.path(),
        json!({"view":"segments","net":"信号","limit":1,"offset":2}),
    )
    .unwrap();
    let row = &page["items"][0];
    assert_eq!(row["wire_id"], "b");
    assert_eq!(row["wire_segment_count"], 2);
    assert_eq!(row["net"], "信号");
    assert_eq!(row.get("direct_net"), Some(&Value::Null));
    let named = project(&format!(
        "{LINES}\n{}",
        r#"{"type":"ATTR","ticket":7,"id":"n2"}||{"parentId":"b","key":"NET","value":"信号"}|"#
    ));
    let rows = query(named.path(), json!({"view":"segments"})).unwrap();
    for row in &rows["items"].as_array().unwrap()[1..] {
        assert_eq!(row["direct_net"], "信号");
        assert_eq!(row["wire_segment_count"], 2);
    }
}

#[test]
fn direct_net_needs_one_supported_attribute_and_complete_geometry() {
    let duplicate =
        r#"{"type":"ATTR","ticket":7,"id":"n2"}||{"parentId":"a","key":"NET","value":"信号"}|"#;
    let partial = r#"{"type":"LINE","ticket":7,"id":"k"}||{"lineGroup":"a","startX":0}|"#;
    for rows in [
        format!("{LINES}\n{duplicate}"),
        format!("{LINES}\n{partial}"),
        LINES.replacen("||{}", r#"||{"locked":true}"#, 1),
        LINES.replace(r#""lineGroup":"a""#, r#""groupId":"group","lineGroup":"a""#),
        LINES.replace(r#""parentId":"a""#, r#""locked":true,"parentId":"a""#),
        LINES.replace(r#""id":"n""#, r#""id":"l""#),
    ] {
        let root = project(&rows);
        let result = query(root.path(), json!({"view":"segments"})).unwrap();
        let row = &result["items"][0];
        assert_eq!(row["net"], "信号");
        assert_eq!(row.get("direct_net"), Some(&Value::Null));
    }
    for value in ["", " A", "A\nB", &"字".repeat(171)] {
        let root = project(&LINES.replace(r#""信号""#, &json!(value).to_string()));
        let result = query(root.path(), json!({"view":"segments"})).unwrap();
        assert_eq!(result["items"][0].get("direct_net"), Some(&Value::Null));
    }
    let root = project(&format!("{LINES}\n{}", duplicate.replace("信号", "Other")));
    let result = query(root.path(), json!({"view":"segments"})).unwrap();
    assert!(result["items"][0]["net"].is_null());
    assert_eq!(result["items"][0].get("direct_net"), Some(&Value::Null));

    // Only effective attributes count. A newer revision replaces the same ID.
    let revised = duplicate.replace("n2", "n").replace("信号", "New");
    let root = project(&format!("{LINES}\n{revised}"));
    let result = query(root.path(), json!({"view":"segments"})).unwrap();
    assert_eq!(result["items"][0]["direct_net"], "New");
    assert_eq!(result["items"][1]["net"], "New");
    assert!(result["items"][1]["direct_net"].is_null());
}

#[test]
fn competing_names_are_not_resolved_by_record_order() {
    let root = project(
        r#"{"type":"WIRE","ticket":1,"id":"a"}||{"dots":[[0,0,10,0]]}|
{"type":"WIRE","ticket":2,"id":"b"}||{"dots":[[10,0,10,5]]}|
{"type":"ATTR","ticket":3,"id":"a1"}||{"parentId":"a","key":"NET","value":"A"}|
{"type":"ATTR","ticket":4,"id":"a2"}||{"parentId":"b","key":"NET","value":"B"}|"#,
    );
    let result = query(root.path(), json!({})).unwrap();
    assert_eq!(result["total"], 1);
    assert_eq!(result["items"][0]["names"], json!(["A", "B"]));
    assert!(result["items"][0]["net"].is_null());
    assert_eq!(result["items"][0]["name_status"], "ambiguous");
    assert_eq!(result["summary"]["issues"], 1);
}

#[test]
fn part_selection_rotate_then_mirror_and_report_duplicate_numbers() {
    let root = project(
        r#"{"type":"COMPONENT","ticket":1,"id":"c"}||{"x":20,"y":50,"rotation":90,"isMirror":true,"partId":"a"}|
{"type":"ATTR","ticket":2,"id":"s"}||{"parentId":"c","key":"Symbol","value":"sym"}|
{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym"}|
{"type":"PART","ticket":3,"id":"a"}||{}|
{"type":"PART","ticket":4,"id":"b"}||{}|
{"type":"PIN","ticket":5,"id":"one"}||{"partId":"a","dotX":3.5,"dotY":-4}|
{"type":"PIN","ticket":6,"id":"two"}||{"partId":"a","dotX":4,"dotY":5}|
{"type":"PIN","ticket":7,"id":"three"}||{"partId":"b","dotX":3,"dotY":9}|
{"type":"ATTR","ticket":8,"id":"n1"}||{"parentId":"one","key":"Pin Number","value":"01"}|
{"type":"ATTR","ticket":9,"id":"n2"}||{"parentId":"two","key":"NUMBER","value":"01"}|"#,
    );
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"][0]["point"], json!([16, 53.5]));
    assert_eq!(page["items"][0]["pad_mapping"], "duplicate_pin_number");
    let issues = query(root.path(), json!({"view":"issues"})).unwrap();
    assert!(
        issues["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["reason"] == "unresolved_footprint")
    );
}

#[test]
fn unsupported_positions_conflicts_and_work_bounds_are_visible() {
    let bad = project(
        r#"{"type":"WIRE","ticket":1,"id":"w"}||{"dots":[[0,0,1.0001,2]]}|
{"type":"COMPONENT","ticket":2,"id":"c"}||{"rotation":45,"isMirror":false,"x":1,"y":2}|"#,
    );
    let report = query(bad.path(), json!({"view":"issues"})).unwrap();
    assert!(
        report["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["reason"] == "unsupported_transform")
    );
    assert_eq!(report["summary"]["groups"], 0);
    let conflict = project(
        r#"{"type":"WIRE","ticket":1,"id":"w"}||{"dots":[[0,0,10,0]]}|
{"type":"WIRE","ticket":1,"id":"w"}||{"dots":[[0,0,20,0]]}|"#,
    );
    assert_eq!(
        query(conflict.path(), json!({"view":"issues"})).unwrap()["items"][0]["reason"],
        "page_log_conflict_skipped"
    );
    let mut budget = Report::default();
    assert_eq!(budget.charge(2_000_001), Err(LIMIT));
}

const PLACEMENT: &str = r#"{"type":"COMPONENT","ticket":1,"id":"c"}||{"x":10,"y":30,"rotation":0,"isMirror":false,"partId":"A"}|
{"type":"ATTR","ticket":2,"id":"d"}||{"parentId":"c","key":"Device","value":"device"}|
{"type":"ATTR","ticket":3,"id":"ref"}||{"parentId":"c","key":"Designator","value":"J1"}|
{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"device"}|
{"type":"META","ticket":4}||{"attributes":{"Symbol":"sym","Footprint":"fp"}}|
{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp"}|
{"type":"PAD","ticket":5,"id":"pad"}||{"num":"01"}|
{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym"}|
{"type":"PART","ticket":6,"id":"A"}||{}|
{"type":"PIN","ticket":7,"id":"p"}||{"x":5,"y":-10,"partId":"A"}|
{"type":"ATTR","ticket":8,"id":"n"}||{"parentId":"p","key":"Pin Number","value":" 01 ","partId":"A"}|"#;

#[test]
fn device_defaults_and_terminal_fields_share_library_semantics() {
    let root = project(PLACEMENT);
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    let pin = &page["items"][0];
    assert_eq!(pin["point"], json!([15, 20]));
    assert_eq!(pin["number"], "01");
    assert_eq!(pin["pad_mapping"], "number_match");
    assert_eq!(page["summary"]["issues"], 0);
    let wrong_part = project(&PLACEMENT.replace(r#"" 01 ","partId":"A""#, r#""01","partId":"B""#));
    let pins = query(wrong_part.path(), json!({"view":"pins"})).unwrap();
    assert!(pins["items"][0]["number"].is_null());
    assert_eq!(pins["items"][0]["pad_mapping"], "unavailable");
    let wrong_type = project(&PLACEMENT.replace(r#""J1""#, "123"));
    let pins = query(wrong_type.path(), json!({"view":"pins"})).unwrap();
    assert!(pins["items"][0]["designator"].is_null());
    assert_eq!(pins["summary"]["issues"], 1);
    let override_ref = project(&format!(
        "{}\n{}",
        r#"{"type":"ATTR","ticket":9,"id":"s"}||{"parentId":"c","key":"Symbol","value":"unknown"}|"#,
        PLACEMENT
    ));
    let result = query(override_ref.path(), json!({"view":"issues"})).unwrap();
    assert_eq!(result["items"][0]["reason"], "unresolved_symbol");
}

#[test]
fn an_unpositioned_pin_still_shares_its_number_only_within_the_selected_unit() {
    let second = r#"{"type":"PART","ticket":9,"id":"B"}||{}|
{"type":"PIN","ticket":10,"id":"q"}||{"x":7,"partId":"A"}|
{"type":"ATTR","ticket":11,"id":"n2"}||{"parentId":"q","key":"NUMBER","value":"01"}|"#;
    let root = project(&format!("{PLACEMENT}\n{second}"));
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["total"], 1);
    assert_eq!(page["items"][0]["point"], json!([15, 20]));
    assert_eq!(page["items"][0]["pad_mapping"], "duplicate_pin_number");
    let issues = query(root.path(), json!({"view":"issues"})).unwrap();
    for reason in ["unsupported_pin_position", "duplicate_pin_number"] {
        assert!(
            issues["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["reason"] == reason)
        );
    }
    let another = second.replace(r#""partId":"A""#, r#""partId":"B""#);
    let root = project(&format!("{PLACEMENT}\n{another}"));
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["pad_mapping"], "number_match");
    assert_eq!(page["summary"]["issues"], 0);
}

const PAD: &str = r#"{"type":"PAD","ticket":5,"id":"pad"}||{"num":"01"}|"#;

#[test]
fn unreadable_or_absent_pad_numbers_cannot_establish_a_unique_or_missing_match() {
    let invalid = r#"{"type":"PAD","ticket":9,"id":"other"}||{"num":{"opaque":"01"}}|"#;
    for (records, reason) in [
        (String::new(), "no_pad_records"),
        (PAD.replace(r#""01""#, "null"), "no_numbered_pads"),
        (invalid.to_owned(), "invalid_pad_number"),
        (format!("{PAD}\n{invalid}"), "invalid_pad_number"),
    ] {
        let root = project(&PLACEMENT.replace(PAD, &records));
        let page = query(root.path(), json!({"view":"pins"})).unwrap();
        assert_eq!(page["items"][0]["number"], "01");
        assert_eq!(page["items"][0]["pad_mapping"], "unavailable");
        let issues = query(root.path(), json!({"view":"issues"})).unwrap();
        assert_eq!(issues["total"], 1);
        assert_eq!(issues["items"][0]["reason"], reason);
    }
    let root = project(&PLACEMENT.replace(PAD, &PAD.replace(r#""01""#, "1")));
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["pad_mapping"], "missing_pad");
}

#[test]
fn invalid_numeric_terminal_labels_do_not_prove_pad_correspondence() {
    let text_numbers = PLACEMENT
        .replace(" 01 ", " 1.0 ")
        .replace(r#""01""#, r#""1.0""#);
    let root = project(&text_numbers);
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["pad_mapping"], "number_match");
    for (rows, issue) in [
        (
            text_numbers.replace(r#"" 1.0 ""#, "1.0"),
            "invalid_pin_number",
        ),
        (
            text_numbers.replace(r#""1.0""#, "1.0"),
            "invalid_pad_number",
        ),
        (
            text_numbers.replace(r#""1.0""#, "18446744073709551616"),
            "invalid_pad_number",
        ),
    ] {
        let root = project(&rows);
        let page = query(root.path(), json!({"view":"pins"})).unwrap();
        assert_eq!(page["items"][0]["pad_mapping"], "unavailable");
        let page = query(root.path(), json!({"view":"issues"})).unwrap();
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"][0]["reason"], issue);
    }
}

#[test]
fn unnumbered_holes_and_explicitly_repeated_pad_numbers_remain_distinct() {
    let extra = r#"{"type":"PAD","ticket":9,"id":"hole"}||{"num":"","hole":{"diameter":4}}|
{"type":"PAD","ticket":10,"id":"mount"}||{"hole":{"diameter":5}}|"#;
    let records = format!("{PAD}\n{extra}");
    let root = project(&PLACEMENT.replace(PAD, &records));
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["pad_mapping"], "number_match");
    assert_eq!(page["summary"]["issues"], 0);
    let repeated = records.replace(r#""num":"""#, r#""num":" 01 ""#);
    let root = project(&PLACEMENT.replace(PAD, &repeated));
    let page = query(root.path(), json!({"view":"pins"})).unwrap();
    assert_eq!(page["items"][0]["pad_mapping"], "multiple_pads");
}

#[test]
fn contradictory_or_unknown_coordinate_frames_never_create_contacts() {
    let lines = r#"{"type":"WIRE","ticket":1,"id":"w1"}||{}|
{"type":"WIRE","ticket":2,"id":"w2"}||{}|
{"type":"LINE","ticket":3,"id":"l1"}||{"lineGroup":"w1","startX":0,"startY":10,"endX":20,"endY":10,"yAxisDirection":"up"}|
{"type":"LINE","ticket":4,"id":"l2"}||{"lineGroup":"w2","startX":20,"startY":10,"endX":20,"endY":30,"yAxisDirection":"down"}|"#;
    for direction in ["down", "other"] {
        let root = project(&lines.replace("down", direction));
        let result = query(root.path(), json!({"view":"issues"})).unwrap();
        assert_eq!(result["summary"]["groups"], 0);
        assert_eq!(result["summary"]["contacts"], 0);
        assert_eq!(result["items"][0]["reason"], "unsupported_sheet_axis");
    }
    let up = project(&lines.replace("down", "up"));
    let result = query(up.path(), json!({"view":"contacts"})).unwrap();
    assert_eq!(result["summary"]["groups"], 1);
    assert_eq!(result["items"][0]["joins"], true);
    for (extra, expected) in [
        (r#""dotX":1,"dotY":0"#, "unsupported_pin_position"),
        (r#""yAxisDirection":"down""#, "unsupported_symbol_axis"),
    ] {
        let root = project(&PLACEMENT.replace(r#""x":5"#, &format!(r#""x":5,{extra}"#)));
        let result = query(root.path(), json!({"view":"issues"})).unwrap();
        assert_eq!(result["summary"]["pins"], 0);
        assert_eq!(result["items"][0]["reason"], expected);
    }
}

#[test]
fn shared_owner_ids_do_not_assign_labels_or_device_attributes() {
    let root = project(&format!(
        "{PLACEMENT_BEFORE}\n{PLACEMENT}",
        PLACEMENT_BEFORE = r#"{"type":"WIRE","ticket":10,"id":"c"}||{"dots":[[0,0,15,20]]}|
{"type":"ATTR","ticket":11,"id":"net"}||{"parentId":"c","key":"NET","value":"unknown-owner"}|"#
    ));
    let result = query(root.path(), json!({})).unwrap();
    assert_eq!(result["summary"]["pins"], 0);
    assert_eq!(result["total"], 1);
    assert!(result["items"][0]["net"].is_null());
    let rows = query(root.path(), json!({"view":"segments"})).unwrap();
    assert_eq!(rows["items"][0].get("direct_net"), Some(&Value::Null));
    assert!(result["summary"]["issues"].as_u64().unwrap() > 0);
}
