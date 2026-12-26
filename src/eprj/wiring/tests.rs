use super::*;
use crate::eprj::{create::design, log::Status};
use std::fs;
use tempfile::TempDir;

const SHEET: &str = "sch/S/A.esch2";
const HEAD: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p","client":"writer"}|
{"type":"META","ticket":1}||{"title":"A","schematic":"s"}|"#;
const WIRE: &str = r#"{"type":"WIRE","ticket":2,"id":"w"}||{"locked":false,"zIndex":1}|
{"type":"LINE","ticket":3,"id":"l"}||{"lineGroup":"w","startX":0,"startY":0,"endX":50,"endY":0}|
{"type":"ATTR","ticket":4,"id":"a"}||{"parentId":"w","key":"NET","value":"GND","future":[2.3000,{"value":"GND"}]}"#;
const EXTRA: &str = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb"}|
{"type":"UNKNOWN","ticket":15,"id":"future"}||{"value":"||","x":2.3000}"#;

fn fixture(rows: &str) -> (TempDir, Value) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("source");
    fs::create_dir_all(root.join("sch/S")).unwrap();
    fs::create_dir(root.join("pcb")).unwrap();
    fs::write(
        root.join("sample.eprj3"),
        r#"{"format":"folder","unknown":true}"#,
    )
    .unwrap();
    fs::write(root.join(SHEET), format!("{HEAD}\n{rows}")).unwrap();
    fs::write(root.join("pcb/layout.epcb2"), EXTRA).unwrap();
    let request = json!({"path":root,"output_dir":dir.path().join("copy"),"document_id":"p",
        "change":{"kind":"add_wire","start":[50,0],"end":[70,0],"net":"GND"}});
    (dir, request)
}
fn preview(request: &Value) -> Outcome {
    serde_json::from_value::<Request>(request.clone())
        .unwrap()
        .preview()
}
fn apply(plan: &Value) -> Outcome {
    serde_json::from_value::<Apply>(json!({"request":plan["request"],"plan_id":plan["plan_id"]}))
        .unwrap()
        .apply()
}

#[test]
fn add_rename_remove_are_verified_new_copies_including_tombstones() {
    let tail = r#"{"type":"FUTURE","ticket":5,"id":"gone"}||"#;
    let (dir, mut req) = fixture(tail);
    let root = dir.path();
    let copy = root.join("copy");
    let plan = preview(&req).unwrap();
    assert_eq!(plan["change"]["first_ticket"], 16);
    assert!(!copy.exists());
    let wire = &plan["change"]["wire_id"];
    let added = apply(&plan).unwrap();
    assert_eq!(added["verified"], true);
    assert_eq!(added["connections"]["after"]["groups"], 1);
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);
    assert_eq!(
        fs::read_to_string(root.join("source").join(SHEET)).unwrap(),
        format!("{HEAD}\n{tail}")
    );

    let name = "测||试\"总线";
    req["path"] = json!(copy.join("sample.eprj3"));
    req["output_dir"] = json!(root.join("renamed"));
    req["change"] = json!({"kind":"rename_wire","wire_id":wire,"old_net":"GND","new_net":name});
    let renamed = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(renamed["change"]["appended_records"], 1);
    assert_eq!(renamed["connections"]["after"]["target_group"]["net"], name);
    assert_eq!(renamed["source_sha256"], added["output_sha256"]);

    let removed = root.join("removed");
    req["path"] = json!(root.join("renamed"));
    req["output_dir"] = json!(removed);
    req["change"] = json!({"kind":"remove_wire","wire_id":wire,"old_net":name});
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(result["connections"]["after"]["segments"], 0);
    let project = Project::read(&removed).unwrap();
    assert_eq!(
        project
            .log
            .records
            .iter()
            .filter(|r| r.status == Status::Tombstone)
            .count(),
        4
    );
    assert_eq!(
        project
            .log
            .effective()
            .filter(|r| r.document_id == "p")
            .count(),
        1
    );
    assert_eq!(
        fs::read_to_string(removed.join("pcb/layout.epcb2")).unwrap(),
        EXTRA
    );
    assert!(
        fs::read_to_string(removed.join(SHEET))
            .unwrap()
            .starts_with(&format!("{HEAD}\n{tail}|\n"))
    );
}

#[test]
fn rename_preserves_extra_tokens_and_deletion_checks_all_references() {
    let (dir, mut req) = fixture(WIRE);
    req["change"] = json!({"kind":"rename_wire","wire_id":"w","old_net":"other","new_net":"VBUS"});
    assert_eq!(preview(&req).unwrap_err(), TARGET);
    req["change"]["old_net"] = json!("GND");
    apply(&preview(&req).unwrap()).unwrap();
    let raw = fs::read_to_string(dir.path().join("copy").join(SHEET)).unwrap();
    assert!(raw.starts_with(&format!("{HEAD}\n{WIRE}|")));
    assert!(
        raw.lines()
            .last()
            .unwrap()
            .contains(r#""value":"VBUS","future":[2.3000,{"value":"GND"}]"#)
    );

    req["output_dir"] = json!(dir.path().join("removed"));
    req["change"] = json!({"kind":"remove_wire","wire_id":"w","old_net":"GND"});
    let page = dir.path().join("source").join(SHEET);
    for extra in [
        r#"{"type":"ATTR","ticket":11,"id":"other"}||{"parentId":"w","key":"Name","value":"A"}"#,
        r#"{"type":"FUTURE","ticket":12,"id":"other"}||{"references":["l"]}"#,
        r#"{"type":"FUTURE","ticket":12,"id":"other"}||{"value":"w"}"#,
        r#"{"type":"FUTURE","ticket":12,"id":"other"}||{"byId":{"a":true}}"#,
        r#"{"type":"FUTURE","ticket":12,"id":"[\"owner\",\"w\"]"}||{}"#,
        r#"{"type":"TEXT","ticket":12,"id":"other","extra":"w"}||{"value":"note"}"#,
        r#"{"type":"TEXT","ticket":12,"id":"other"}||{"value":"w","parentId":"w"}"#,
        r#"{"type":"TEXT","ticket":12,"id":"other"}||{"value":{"link":"l"}}"#,
        r#"{"type":"ATTR","ticket":12,"id":"other"}||{"key":"FUTURE","value":"w"}"#,
        r#"{"type":"LINE","ticket":13,"id":"other"}||{"lineGroup":"w","startX":50,"startY":0,"endX":50,"endY":1}"#,
        r#"{"type":"ATTR","ticket":14,"id":"other"}||{"parentId":"w","key":"NET","value":"GND"}"#,
    ] {
        fs::write(&page, format!("{HEAD}\n{WIRE}|\n{extra}")).unwrap();
        assert_eq!(preview(&req).unwrap_err(), UNSUPPORTED);
    }
    fs::write(&page, format!("{HEAD}\n{}", WIRE.replace("false", "true"))).unwrap();
    assert_eq!(preview(&req).unwrap_err(), UNSUPPORTED);
    assert!(!dir.path().join("removed").exists());
}

#[test]
fn duplicate_lock_fails_before_preview_or_publication() {
    let (dir, mut req) = fixture(WIRE);
    req["change"] = json!({"kind":"remove_wire","wire_id":"w","old_net":"GND"});
    let plan = preview(&req).unwrap();
    let page = dir.path().join("source").join(SHEET);
    let bad = WIRE.replace(r#""locked":false"#, r#""locked":true,"l\u006fcked":false"#);
    let raw = format!("{HEAD}\n{bad}");
    fs::write(&page, &raw).unwrap();
    assert_eq!(preview(&req).unwrap_err().code, "invalid_project_record");
    assert_eq!(apply(&plan).unwrap_err().code, "invalid_project_record");
    assert_eq!(fs::read_to_string(page).unwrap(), raw);
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn removal_preserves_text_matching_ids_and_structural_keys() {
    let wire = WIRE
        .replace(r#""w""#, r#""id""#)
        .replace(r#""l""#, r#""value""#)
        .replace(r#""a""#, r#""type""#);
    let text = r#"{"type":"TEXT","ticket":5,"id":"label"}||{"value":"id","x":10,"y":10}"#;
    let rows = format!("{wire}|\n{text}");
    let (dir, mut req) = fixture(&rows);
    req["change"] = json!({"kind":"remove_wire","wire_id":"id","old_net":"GND"});
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(result["verified"], true);
    let root = dir.path();
    let raw = format!("{HEAD}\n{rows}");
    assert_eq!(
        fs::read_to_string(root.join("source").join(SHEET)).unwrap(),
        raw
    );
    assert!(
        fs::read_to_string(root.join("copy").join(SHEET))
            .unwrap()
            .starts_with(&raw)
    );
}

#[test]
fn shared_endpoints_only_and_contradictions_block_preview() {
    let (_dir, mut req) = fixture(WIRE);
    assert_eq!(
        preview(&req).unwrap()["connections"]["after"]["target_group"]["wire_count"],
        2
    );
    req["change"]["net"] = json!("VCC");
    assert_eq!(preview(&req).unwrap_err(), GEOMETRY);
    for (a, b) in [
        ([20, -10], [20, 10]),
        ([20, 0], [20, 10]),
        ([10, 0], [40, 0]),
    ] {
        req["change"] = json!({"kind":"add_wire","start":a,"end":b,"net":"GND"});
        assert_eq!(preview(&req).unwrap_err(), GEOMETRY);
    }
    req["change"] = json!({"kind":"add_wire","start":[0,1],"end":[50,1],"net":"GND"});
    assert_eq!(preview(&req).unwrap()["connections"]["after"]["groups"], 2);
    req["change"]["end"] = json!([0, 1]);
    assert_eq!(preview(&req).unwrap_err(), INVALID);
}

#[test]
fn changed_request_expiry_and_source_or_path_drift_block_publication() {
    let (dir, req) = fixture(WIRE);
    let root = dir.path().join("source");
    let plan = preview(&req).unwrap();
    let mut bad = plan.clone();
    bad["request"]["change"]["end"] = json!([80, 0]);
    assert_eq!(apply(&bad).unwrap_err(), edit::STALE);
    bad["plan_id"] = json!(format!("1-{}", "b".repeat(64)));
    assert_eq!(apply(&bad).unwrap_err(), edit::STALE);
    fs::write(root.join("pcb/layout.epcb2"), format!("{EXTRA}\n")).unwrap();
    assert_eq!(apply(&plan).unwrap_err(), edit::STALE);
    let mut nested = req.clone();
    nested["output_dir"] = json!(root.join("nested"));
    assert!(preview(&nested).is_err());
    fs::write(root.join("extra.txt"), "unknown").unwrap();
    assert_eq!(preview(&req).unwrap_err(), UNSUPPORTED);
    assert!(!dir.path().join("copy").exists());
}

#[tokio::test]
async fn connection_preview_reports_the_exact_embedded_pin_and_rechecks_after_writing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("device");
    let request = json!({
        "project":{"output_dir":path,"schematic":"S","pages":[{"title":"A"}]},
        "page":"A","name":"pair","designator":"U1","value":"test","x":100,"y":100,
        "body_width":80,"body_height":40,"pin_length":20,
        "terminals":[
            {"number":"1","name":"A","side":"left","pin_y":0,"pad_x":-50,"pad_y":0,"pad_width":30,"pad_height":40},
            {"number":"2","name":"B","side":"right","pin_y":0,"pad_x":50,"pad_y":0,"pad_width":30,"pad_height":40}
        ]
    });
    let plan = serde_json::from_value::<design::Request>(request)
        .unwrap()
        .run()
        .await
        .unwrap();
    let result = serde_json::from_value::<design::Apply>(
        json!({"request":plan["request"],"plan_id":plan["plan_id"]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    let mut req = json!({"path":path,"output_dir":dir.path().join("wired"),"document_id":result["document_id"],
        "change":{"kind":"add_wire","start":[0,100],"end":[60,100],"net":"SIG"}});
    assert_eq!(preview(&req).unwrap_err(), GEOMETRY);
    req["change"]["end"] = json!([40, 100]);
    let plan = preview(&req).unwrap();
    let impact = &plan["connections"];
    assert_eq!(impact["changed_pin_count"], 1);
    assert_eq!(
        impact["pin_sample"][0]["pin_id"],
        result["terminals"][0]["pin_id"]
    );
    assert_eq!(impact["pin_sample"][0]["after"]["net"], "SIG");
    let output = apply(&plan).unwrap();
    assert_eq!(&output["connections"], impact);
    assert_eq!(output["verified"], true);
}
