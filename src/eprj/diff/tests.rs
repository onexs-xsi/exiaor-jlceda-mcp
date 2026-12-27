use super::*;
use std::fs;
use tempfile::TempDir;
const HEADER: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p","client":"a"}|"#;
const CURRENT: &str = r#"{"type":"TEXT","id":"label","ticket":5}||{"x":20,"text":"电源"}|"#;

fn project(file: &str, records: &str) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("test.eprj3"), r#"{"format":"folder"}"#).unwrap();
    let sch = dir.path().join("sch/s");
    fs::create_dir_all(&sch).unwrap();
    fs::write(sch.join(file), format!("{HEADER}\n{records}")).unwrap();
    dir
}

fn compare(a: &TempDir, b: &TempDir, mut args: Value) -> Outcome {
    args["path"] = json!(a.path());
    args["other_path"] = json!(b.path().join("test.eprj3"));
    serde_json::from_value::<Compare>(args).unwrap().read()
}

#[test]
fn clocks_superseded_values_and_renames_are_not_payload_changes() {
    let a = project("a.esch2", CURRENT);
    let old = r#"{"type":"TEXT","id":"label","ticket":1}||{"text":"old"}|"#;
    let b = project(
        "b.esch2",
        &format!("{old}\n{}", CURRENT.replace(":5", ":9")),
    );
    let diff = compare(&a, &b, json!({})).unwrap();
    assert_eq!(diff["total"], 0);
    assert_eq!(diff["summary"]["files"], 2);
    assert_eq!(diff["summary"]["documents"], 1);
    let files = compare(&a, &b, json!({"view":"files","limit":1})).unwrap();
    assert_eq!(files["next_offset"], 1);
    assert_eq!(files["items"][0]["change"], "removed");
    assert!(compare(&a, &b, json!({"view":"files","doc_type":"SCH_PAGE"})).is_err());
}

#[test]
fn data_digests_show_resource_and_position_changes_separately() {
    let a = project("a.esch2", CURRENT);
    let resource = r#"{"type":"DOCHEAD"}||{"docType":"BLOB","uuid":"b"}|
{"type":"META","ticket":1,"id":"data"}||{"data":"data:text/plain;base64,eA=="}|"#;
    let b = project(
        "a.esch2",
        &format!("{}\n{resource}", CURRENT.replace("20", "21")),
    );
    let diff = compare(&a, &b, json!({"doc_type":"SCH_PAGE","record_type":"TEXT"})).unwrap();
    assert_eq!(diff["summary"]["records"], 2);
    assert_eq!(diff["total"], 1);
    let item = &diff["items"][0];
    assert_eq!(item["changed_fields"], json!(["x"]));
    assert_ne!(item["before"]["data_sha256"], item["after"]["data_sha256"]);
    assert_eq!(
        compare(&a, &b, json!({"document_id":"b"})).unwrap()["items"][0]["change"],
        "added"
    );
}

#[test]
fn ambiguous_effective_state_does_not_count_as_removal() {
    let a = project("a.esch2", CURRENT);
    let b = project(
        "a.esch2",
        &format!("{CURRENT}\n{}", CURRENT.replace("20", "21")),
    );
    let diff = compare(&a, &b, json!({"view":"conflicts"})).unwrap();
    assert_eq!(diff["summary"]["records"], 0);
    assert_eq!(diff["items"][0]["change"], "new_conflict");
    assert_eq!(diff["items"][0]["after"].as_array().unwrap().len(), 2);
    let both = compare(&b, &b, json!({"view":"conflicts"})).unwrap();
    assert_eq!(both["items"][0]["change"], "unresolved");
}

#[test]
fn revisions_show_page_and_net_values_but_flag_inconsistent_profile_and_conflicts() {
    let body = r#"{"type":"META","id":"META","ticket":1}||{"title":"甲","schematic":"s","zIndex":1}|
{"type":"ATTR","id":"n","ticket":2}||{"parentId":"wire","key":"NET","value":"SIG"}|
{"type":"LINE","id":"line","ticket":3}||{"lineGroup":"wire","startX":0,"startY":10,"endX":30,"endY":10}|
{"type":"TEXT","id":"note","ticket":4}||{"value":"原文"}|"#;
    let first = project("甲.esch2", body);
    let revised = body
        .replace("甲", "乙")
        .replace(r#""zIndex":1"#, r#""zIndex":2"#)
        .replace("SIG", "OUT")
        .replace("30", "32");
    let other = project(
        "乙.esch2",
        &format!(
            "{revised}\n{}",
            r#"{"type":"TEXT","id":"note","ticket":4}||{"value":"冲突"}|"#
        ),
    );
    let profile = json!({"format":"folder","profile":{"sheets":{"p":{"uuid":"p","title":"甲","schematic_uuid":"s","zIndex":1}}}});
    for dir in [&first, &other] {
        fs::write(dir.path().join("test.eprj3"), profile.to_string()).unwrap();
    }
    let result = compare(&first, &other, json!({"view":"revisions"})).unwrap();
    assert_eq!(result["summary"]["conflicts"], 1);
    assert_eq!(result["total"], 3);
    let rows = &result["items"];
    assert_eq!(rows[0]["before"]["fields"]["parentId"], "wire");
    assert_eq!(rows[0]["after"]["fields"]["value"], "OUT");
    assert_eq!(rows[0]["changed_fields"], json!(["value"]));
    assert_eq!(rows[1]["category"], "schematic_line");
    assert_eq!(rows[1]["coordinate_unit"], "10 mil");
    assert_eq!(rows[1]["after"]["fields"]["endX"], 32);
    assert_eq!(rows[2]["before"]["profile_status"], "consistent");
    assert_eq!(rows[2]["after"]["profile_status"], "ambiguous");
    assert_eq!(rows[2]["after"]["fields"]["title"], "乙");
    assert_eq!(rows[2]["after"]["fields"]["zIndex"], 2);
    fs::write(
        other.path().join("sch/s/乙.esch2"),
        format!("{HEADER}\n{revised}"),
    )
    .unwrap();
    let result = compare(
        &first,
        &other,
        json!({"view":"revisions","record_type":"META"}),
    )
    .unwrap();
    assert_eq!(
        result["items"][0]["after"]["profile_status"],
        "inconsistent"
    );
}

#[test]
fn revisions_bound_both_snapshots_and_keep_board_geometry_separate_from_footprints() {
    let first = project("a.esch2", CURRENT);
    let other = project("a.esch2", CURRENT);
    let pcb = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|
{"type":"LINE","id":"track","ticket":2}||{"netName":"SIG","layerId":1,"width":6}|
{"type":"STRING","id":"text","ticket":3}||{"text":"REV A","layerId":3}|
{"type":"VIA","id":"via","ticket":4}||{"viaDiameter":20,"holeDiameter":10}|
{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"library"}|
{"type":"LINE","id":"track","ticket":2}||{"width":6}|"#;
    for (dir, contents) in [
        (&first, pcb.to_owned()),
        (
            &other,
            pcb.replace("6", "8")
                .replace("REV A", "REV B")
                .replace("20", "24"),
        ),
    ] {
        fs::create_dir(dir.path().join("pcb")).unwrap();
        fs::write(dir.path().join("pcb/test.epcb2"), contents).unwrap();
    }
    let first_page = compare(&first, &other, json!({"view":"revisions","limit":1})).unwrap();
    assert_eq!(first_page["summary"]["records"], 4);
    assert_eq!(first_page["summary"]["unprojected_records"], 1);
    assert_eq!(first_page["summary"]["revisions"], 3);
    assert_eq!(first_page["next_offset"], 1);
    assert_eq!(first_page["items"][0]["coordinate_unit"], "mil");
    assert_eq!(first_page["items"][0]["before"]["fields"]["width"], 6);
    assert_eq!(first_page["items"][0]["after"]["fields"]["width"], 8);
    let args = json!({"view":"revisions","offset":1,"expected_source_sha256":first_page["before"]["sha256"],
        "expected_other_sha256":first_page["after"]["sha256"]});
    let second = compare(&first, &other, args.clone()).unwrap();
    assert_eq!(second["items"][0]["after"]["fields"]["text"], "REV B");
    assert_eq!(second["items"][1]["after"]["fields"]["viaDiameter"], 24);
    assert!(second["next_offset"].is_null());
    for dir in [&first, &other] {
        let file = dir.path().join("test.eprj3");
        let bytes = fs::read(&file).unwrap();
        fs::write(&file, r#"{"format":"folder","extra":1}"#).unwrap();
        assert_eq!(
            compare(&first, &other, args.clone()).unwrap_err().code,
            "stale_source"
        );
        fs::write(&file, bytes).unwrap();
    }
}

#[test]
fn revisions_omit_unlisted_keys_opaque_payloads_paths_and_long_text() {
    let first = project("a.esch2", CURRENT);
    let other = project(
        "a.esch2",
        &format!(
            r#"{CURRENT}
{{"type":"ATTR","id":"a","ticket":1}}||{{"parentId":"part","key":"private-key","value":"private-value","hidden-key":123}}|
{{"type":"ATTR","id":"b","ticket":1}}||{{"parentId":"part","key":"Value","value":"data:text/plain,inline-secret"}}|
{{"type":"TEXT","id":"t","ticket":1}}||{{"value":"https://example.invalid/secret","x":1}}|
{{"type":"TEXT","id":"u","ticket":1}}||{{"value":"{}"}}|
{{"type":"WIRE","id":"w","ticket":1}}||{{"dots":[["opaque-secret"]]}}|"#,
            "长".repeat(600)
        ),
    );
    let result = compare(&first, &other, json!({"view":"revisions"})).unwrap();
    let raw = result.to_string();
    for hidden in [
        "private-key",
        "private-value",
        "hidden-key",
        "secret",
        "长长长",
    ] {
        assert!(!raw.contains(hidden));
    }
    let row = &result["items"][0];
    assert_eq!(row["change"], "added");
    assert!(row["before"].is_null());
    assert_eq!(row["after"]["omitted_fields"], json!(["key", "value"]));
    assert_eq!(row["other_changed_fields"], 1);
    assert_eq!(row["after"]["fields"]["parentId"], "part");
    assert_eq!(
        result["items"][4]["after"]["omitted_fields"],
        json!(["dots"])
    );
}
