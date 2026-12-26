use super::*;
use std::{fs, thread};
use tempfile::TempDir;

const SHEET: &str = "sch/s/page.esch2";
const CONTENT: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p","client":"a"}|
{"type":"TEXT","ticket":2,"id":"t||1","extra":"x"}||{"future":{"value":"same"},"value":"旧文字","locked":false,"x":3.1000}|
{"type":"ATTR","id":"a","ticket":6}||{"key":"Value","parentId":"c","value":"1k"}|
{"type":"DOCHEAD"}||{"docType":"BLOB","uuid":"b","client":"a"}|
{"type":"META","ticket":20}||{"data":"data:text/plain;base64,eA=="}"#;
const EXTRA: &str = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb","client":"a"}|
{"type":"FUTURE","ticket":1,"id":9}||{"extra":[3.100,{},true]}"#;

fn fixture() -> (TempDir, Value) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("original");
    fs::create_dir_all(root.join("sch/s")).unwrap();
    fs::create_dir(root.join("pcb")).unwrap();
    fs::write(
        root.join("sample.eprj3"),
        r#"{"format":"folder","extra":true}"#,
    )
    .unwrap();
    fs::write(root.join(SHEET), CONTENT).unwrap();
    fs::write(root.join("pcb/layout.epcb2"), EXTRA).unwrap();
    let req = json!({"path":root,"output_dir":dir.path().join("copy"),"document_id":"p","record_type":"TEXT",
        "record_id":"t||1","old_value":"旧文字","new_value":"新||文\"字\n尾|"});
    (dir, req)
}

fn preview(request: &Value) -> Outcome {
    serde_json::from_value::<Request>(request.clone())
        .unwrap()
        .preview()
}

fn apply(preview: &Value) -> Outcome {
    serde_json::from_value::<Apply>(
        json!({"request":preview["request"],"plan_id":preview["plan_id"]}),
    )
    .unwrap()
    .apply()
}

#[test]
fn preview_and_apply_preserve_original_history_and_other_resources() {
    let (dir, req) = fixture();
    let output = dir.path().join("copy");
    let plan = preview(&req).unwrap();
    assert!(!output.exists());
    assert_eq!(plan["change"]["new_ticket"], 21);
    let result = apply(&plan).unwrap();
    assert_eq!(result["verified"], true);
    assert_ne!(result["source_sha256"], result["output_sha256"]);
    assert_eq!(
        fs::read_to_string(dir.path().join("original").join(SHEET)).unwrap(),
        CONTENT
    );
    assert_eq!(
        fs::read_to_string(output.join("pcb/layout.epcb2")).unwrap(),
        EXTRA
    );
    let raw = fs::read_to_string(output.join(SHEET)).unwrap();
    assert!(raw.starts_with(CONTENT));
    assert!(raw.lines().last().unwrap().contains(r#""x":3.1000"#));
    let project = Project::read(&output).unwrap();
    let text = project
        .log
        .effective()
        .find(|r| r.header["type"] == "TEXT")
        .unwrap();
    assert_eq!(text.data["value"], req["new_value"]);
    assert_eq!(text.data["future"]["value"], "same");
    assert_eq!(text.header["extra"], "x");
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);
}

#[test]
fn attribute_requires_exact_identity_and_preserves_empty_final_tombstone() {
    let (dir, mut req) = fixture();
    req["path"] = json!(dir.path().join("original/sample.eprj3"));
    req["record_type"] = json!("ATTR");
    req["record_id"] = json!("a");
    req["old_value"] = json!("1k");
    assert_eq!(preview(&req).unwrap_err(), INVALID);
    req["attribute_key"] = json!("Name");
    assert_eq!(preview(&req).unwrap_err(), MISMATCH);
    req["attribute_key"] = json!("Value");
    let raw = format!(
        "{CONTENT}|\r\n{}",
        r#"{"type":"FUTURE","id":"x","ticket":99}||"#
    );
    fs::write(dir.path().join("original").join(SHEET), raw).unwrap();
    let plan = preview(&req).unwrap();
    assert_eq!(plan["change"]["new_ticket"], 100);
    apply(&plan).unwrap();
    let project = Project::read(&dir.path().join("copy")).unwrap();
    assert!(
        project
            .log
            .records
            .iter()
            .any(|r| r.header["type"] == "FUTURE" && r.status == Status::Tombstone)
    );
}

#[test]
fn tamper_expiry_and_concurrent_source_changes_fail_before_writing() {
    let (dir, req) = fixture();
    let plan = preview(&req).unwrap();
    let mut tampered = plan.clone();
    tampered["request"]["new_value"] = json!("changed");
    assert_eq!(apply(&tampered).unwrap_err(), STALE);
    let mut expired = plan.clone();
    expired["plan_id"] = json!(format!("1-{}", "a".repeat(64)));
    assert_eq!(apply(&expired).unwrap_err(), STALE);
    fs::write(
        dir.path().join("original/pcb/layout.epcb2"),
        format!("{EXTRA}\n"),
    )
    .unwrap();
    assert_eq!(apply(&plan).unwrap_err(), STALE);
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn reject_nested_paths_unrecognized_files_conflicts_and_locked_targets() {
    let (dir, req) = fixture();
    let root = dir.path().join("original");
    for bad in [
        root.join("subdir"),
        root.clone(),
        dir.path().join("missing/new"),
        dir.path().join("../escape-test"),
    ] {
        let mut item = req.clone();
        item["output_dir"] = json!(bad);
        assert!(preview(&item).is_err());
    }
    #[cfg(windows)]
    {
        let mut item = req.clone();
        item["output_dir"] = json!(dir.path().join("ORIGINAL/child"));
        assert!(preview(&item).is_err());
    }
    fs::write(root.join(SHEET), CONTENT.replace("false", "true")).unwrap();
    assert_eq!(preview(&req).unwrap_err(), MISMATCH);
    let other = CONTENT.replace("旧文字", "other");
    fs::write(root.join(SHEET), format!("{CONTENT}|\n{other}")).unwrap();
    assert_eq!(preview(&req).unwrap_err(), UNSUPPORTED);
    fs::write(root.join(SHEET), CONTENT).unwrap();
    fs::write(root.join("notes.txt"), "external").unwrap();
    assert_eq!(preview(&req).unwrap_err(), UNSUPPORTED);
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn only_one_writer_can_reserve_a_new_destination() {
    let (_dir, req) = fixture();
    let plan = preview(&req).unwrap();
    let other = plan.clone();
    let concurrent = thread::spawn(move || apply(&other));
    let results = [apply(&plan), concurrent.join().unwrap()];
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(results.contains(&Err(crate::outputs::EXISTS)));
}

#[test]
fn partial_output_is_marked_unverified_and_never_replaced() {
    let dir = tempfile::tempdir().unwrap();
    let output = dir.path().join("new");
    let broken = BTreeMap::from([
        ("new.eprj3".to_owned(), r#"{"format":"folder"}"#.to_owned()),
        ("sch/s/a.esch2".to_owned(), "{".to_owned()),
    ]);
    assert_eq!(publish(&output, &broken).err(), Some(UNVERIFIED));
    assert_eq!(
        publish(&output, &broken).err(),
        Some(crate::outputs::EXISTS)
    );
    assert_eq!(
        fs::read_to_string(output.join("sch/s/a.esch2")).unwrap(),
        "{"
    );
}
