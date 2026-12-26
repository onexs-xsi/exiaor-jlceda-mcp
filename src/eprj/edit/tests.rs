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

fn attribute_case(key: &str, old: &str, new: &str, records: &str) -> (TempDir, Value) {
    let (dir, mut args) = fixture();
    let attr = json!({"parentId":"owner", "key":key, "value":old});
    let page = format!(
        "{}\n{}||{attr}|\n{records}",
        CONTENT.lines().next().unwrap(),
        json!({"type":"ATTR","ticket":1,"id":"label"})
    );
    fs::write(dir.path().join("original").join(SHEET), page).unwrap();
    args["record_type"] = json!("ATTR");
    args["record_id"] = json!("label");
    args["attribute_key"] = json!(key);
    args["old_value"] = json!(old);
    args["new_value"] = json!(new);
    (dir, args)
}

const COMPONENT: &str = r#"{"type":"COMPONENT","id":"owner","ticket":2}||{"locked":false}|"#;
const WIRE: &str = r#"{"type":"WIRE","id":"owner","ticket":3}||{"dots":[[0,0,10,0]]}|"#;
const PEER: &str = r#"{"type":"COMPONENT","id":"peer","ticket":4}||{}|
{"type":"ATTR","id":"other","ticket":5}||{"parentId":"peer","key":"Designator","value":"U2"}|"#;

#[test]
fn label_boundaries_apply_to_the_replacement_only() {
    let max = "端".repeat(170) + "01";
    let long = format!("{max}2");
    for (key, records) in [("Designator", COMPONENT), ("NET", WIRE)] {
        let (dir, mut req) = attribute_case(key, &long, &max, records);
        let source = dir.path().join("original").join(SHEET);
        let before = fs::read(&source).unwrap();
        let plan = preview(&req).unwrap();
        for bad in ["", " leading", "trailing ", "in\nline", &format!("{max}3")] {
            req["new_value"] = json!(bad);
            assert_eq!(preview(&req).unwrap_err().code, "invalid_args");
        }
        if key == "Designator" {
            req["new_value"] = json!("DaTa:text/plain,foo");
            assert_eq!(preview(&req).unwrap_err().code, "invalid_args");
        }
        assert!(!dir.path().join("copy").exists());
        assert_eq!(apply(&plan).unwrap()["verified"], true);
        assert_eq!(fs::read(source).unwrap(), before);
        let copy = Project::read(&dir.path().join("copy")).unwrap();
        let index = crate::eprj::review::Index::build(&copy);
        assert_eq!(index.explicit(("p", "owner"), key).unwrap().unwrap(), &max);
    }
}

#[test]
fn only_the_proposed_designator_must_be_distinct_on_this_page() {
    let same = format!("{COMPONENT}\n{PEER}");
    let (dir, mut request) = attribute_case("Designator", "U1", "U2", &same);
    assert_eq!(preview(&request).unwrap_err().code, "duplicate_designator");
    assert!(!dir.path().join("copy").exists());
    // Repeated designators can already be present elsewhere, and a separate
    // page may legitimately use the same placement and attribute identifiers.
    let records = format!(
        "{same}\n{}\n{COMPONENT}\n{PEER}",
        r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"other"}|"#
    );
    let (_other, change) = attribute_case("Designator", "U2", "U1", &records);
    assert_eq!(apply(&preview(&change).unwrap()).unwrap()["verified"], true);
    let records = format!(
        "{COMPONENT}\n{}\n{PEER}",
        r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"other"}|"#
    );
    let (_cross, cross) = attribute_case("Designator", "U1", "U2", &records);
    assert_eq!(apply(&preview(&cross).unwrap()).unwrap()["verified"], true);
    request["new_value"] = json!("R3A");
    assert!(preview(&request).is_ok());
}

#[test]
fn shared_or_missing_owners_never_look_like_a_verified_placement_or_wire() {
    let shared = format!("{COMPONENT}\n{WIRE}");
    for (key, rows) in [
        ("Designator", shared.as_str()),
        ("NET", shared.as_str()),
        ("Value", shared.as_str()),
        ("NET", COMPONENT),
        ("Designator", WIRE),
        ("NET", ""),
        ("Designator", ""),
    ] {
        let (dir, request) = attribute_case(key, "before", "after", rows);
        assert_eq!(
            preview(&request).unwrap_err().code,
            "ambiguous_attribute_owner"
        );
        assert!(!dir.path().join("copy").exists());
    }
    let duplicate = format!(
        "{COMPONENT}\n{}",
        r#"{"type":"ATTR","id":"second","ticket":8}||{"parentId":"owner","key":"Designator","value":"U1"}|"#
    );
    let (_dir, req) = attribute_case("Designator", "U1", "U2", &duplicate);
    assert_eq!(preview(&req).unwrap_err(), MISMATCH);
    let (dir, req) = attribute_case("Value", "before", "after", COMPONENT);
    let path = dir.path().join("original").join(SHEET);
    let raw = fs::read_to_string(&path).unwrap();
    let multiple = raw.replace(r#""parentId":"owner""#, r#""parentId":["owner","peer"]"#);
    fs::write(path, multiple).unwrap();
    assert_eq!(preview(&req).unwrap_err().code, "ambiguous_attribute_owner");
}

#[test]
fn net_edits_must_read_back_one_unambiguous_group_but_can_repair_a_conflict() {
    let peer = r#"{"type":"WIRE","id":"second","ticket":8}||{"dots":[[10,0,20,0]]}|
{"type":"ATTR","id":"name","ticket":9}||{"parentId":"second","key":"NET","value":"SIG"}|"#;
    let connected = format!("{WIRE}\n{peer}\n{PEER}");
    let disjoint = WIRE.replace("[0,0,10,0]", "[0,0,10,0],[20,0,30,0]");
    let partial = r#"{"type":"WIRE","id":"owner","ticket":5}||{}|
{"type":"LINE","id":"s1","ticket":6}||{"lineGroup":"owner","startX":0,"startY":0,"endX":10,"endY":0}|
{"type":"LINE","id":"s2","ticket":7}||{"lineGroup":"owner","startX":10,"startY":0,"endX":20}|"#;
    for rows in [connected.as_str(), &disjoint, partial] {
        let (dir, req) = attribute_case("NET", "SIG", "VCC", rows);
        assert_eq!(preview(&req).unwrap_err().code, "uncertain_net");
        assert!(!dir.path().join("copy").exists());
    }
    // The unrelated component has no symbol geometry. Its issue is not a
    // reason to block the repair of the two conflicting wire names.
    let (dir, req) = attribute_case("NET", "VCC", "SIG", &connected);
    let receipt = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(receipt["verified"], true);
    let project = Project::read(&dir.path().join("copy")).unwrap();
    use crate::eprj::connections::{Index, Report};
    let report = Report::analyze(&Index::build(&project), &Some("p".to_owned())).unwrap();
    assert_eq!(report.nets.len(), 1);
    assert_eq!(report.nets[0]["net"], "SIG");
    assert!(!report.issues.is_empty());
}

#[test]
fn library_references_cannot_be_reassigned_by_a_value_edit() {
    for (key, kind) in [
        ("Device", "DEVICE"),
        ("Symbol", "SYMBOL"),
        ("Footprint", "FOOTPRINT"),
    ] {
        let mut rows = COMPONENT.to_owned();
        for id in ["original", "other"] {
            rows.push_str(&format!(
                "\n{}||{}|",
                json!({"type":"DOCHEAD"}),
                json!({"docType":kind,"uuid":id})
            ));
        }
        let (dir, mut request) = attribute_case(key, "original", "missing", &rows);
        let source = dir.path().join("original").join(SHEET);
        let before = fs::read(&source).unwrap();
        for new in ["missing", "other", ""] {
            request["new_value"] = json!(new);
            assert_eq!(
                preview(&request).unwrap_err().code,
                "unsupported_library_link_edit"
            );
        }
        assert_eq!(fs::read(source).unwrap(), before);
        assert!(!dir.path().join("copy").exists());
    }
}

#[test]
fn ordinary_attributes_respect_only_their_own_target_and_owner_locks() {
    let locked = COMPONENT.replace("false", "true");
    for (key, rows) in [
        ("Value", locked.clone()),
        ("Name", COMPONENT.replace("false", "1")),
        (
            "Custom",
            COMPONENT.replace("false", r#"false,"groupId":"g""#),
        ),
        (
            "Value",
            WIRE.replace(r#""dots""#, r#""locked":true,"dots""#),
        ),
    ] {
        let (dir, request) = attribute_case(key, "before", "after", &rows);
        assert_eq!(
            preview(&request).unwrap_err().code,
            "locked_attribute_target"
        );
        assert!(!dir.path().join("copy").exists());
    }
    let unrelated = format!("{COMPONENT}\n{}", locked.replace("owner", "sibling"));
    let (_dir, request) = attribute_case("Device Name", "before", "after", &unrelated);
    assert_eq!(
        apply(&preview(&request).unwrap()).unwrap()["verified"],
        true
    );
}

#[test]
fn locked_owners_and_segments_block_label_edits_not_unrelated_revisions() {
    let locked = WIRE.replace(r#""dots""#, r#""locked":true,"dots""#);
    let line = r#"{"type":"WIRE","id":"owner","ticket":3}||{}|
{"type":"LINE","id":"segment","ticket":4}||{"lineGroup":"owner","startX":0,"startY":0,"endX":10,"endY":0,"locked":true}|"#;
    for (key, rows) in [
        ("Designator", COMPONENT.replace("false", "true")),
        ("NET", locked),
        ("NET", line.into()),
    ] {
        let (_dir, req) = attribute_case(key, "A", "B", &rows);
        assert_eq!(preview(&req).unwrap_err().code, "locked_attribute_target");
    }
    let rows = format!("{COMPONENT}\n{}", line.replace("owner", "other"));
    let (_dir, req) = attribute_case("Value", "old", &"note\n".repeat(120), &rows);
    assert_eq!(apply(&preview(&req).unwrap()).unwrap()["verified"], true);
}
