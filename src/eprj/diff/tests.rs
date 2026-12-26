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
