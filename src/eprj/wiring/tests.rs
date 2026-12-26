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
    assert_eq!(added["change"]["document_id"], "p");
    assert_eq!(added["change"]["kind"], "add_wire");
    assert_eq!(added["connections"]["changed_pin_count"], 0);
    assert_eq!(added["connections"]["truncated"], false);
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
    assert_eq!(renamed["change"]["document_id"], "p");
    assert_eq!(renamed["change"]["kind"], "rename_wire");
    assert_eq!(renamed["change"]["appended_records"], 1);
    assert_eq!(renamed["connections"]["after"]["target_group"]["net"], name);
    assert_eq!(renamed["source_sha256"], added["output_sha256"]);

    let removed = root.join("removed");
    req["path"] = json!(root.join("renamed"));
    req["output_dir"] = json!(removed);
    req["change"] = json!({"kind":"remove_wire","wire_id":wire,"old_net":name});
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(result["change"]["document_id"], "p");
    assert_eq!(result["change"]["kind"], "remove_wire");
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

#[test]
fn expected_source_must_be_omitted_or_a_lowercase_sha256() {
    let schema = json!(schemars::schema_for!(Request));
    let field = &schema["properties"]["expected_source_sha256"];
    assert_eq!(field["type"], "string");
    assert_eq!(field["pattern"], "^[0-9a-f]{64}$");
    assert!(
        !schema["required"]
            .as_array()
            .unwrap()
            .iter()
            .any(|key| key == "expected_source_sha256")
    );

    let (dir, mut req) = fixture(WIRE);
    for invalid in [
        Value::Null,
        json!(false),
        json!(1),
        json!(""),
        json!("0".repeat(63)),
        json!("1".repeat(65)),
        json!("A".repeat(64)),
        json!("g".repeat(64)),
        json!(format!("{} ", "a".repeat(63))),
    ] {
        req["expected_source_sha256"] = invalid;
        assert!(serde_json::from_value::<Request>(req.clone()).is_err());
    }
    req["expected_source_sha256"] = json!("0123456789abcdef".repeat(4));
    assert_eq!(preview(&req).unwrap_err(), STALE_SOURCE);
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn expected_source_is_bound_to_the_plan_and_covers_changes_outside_the_page() {
    let (dir, mut req) = fixture(WIRE);
    req["change"] = json!({"kind":"rename_wire","wire_id":"w","old_net":"GND","new_net":"GND2"});
    let plain = preview(&req).unwrap();
    assert!(plain["request"].get("expected_source_sha256").is_none());
    req["expected_source_sha256"] = plain["source_sha256"].clone();
    let bound = preview(&req).unwrap();
    assert_eq!(bound["request"], req);
    for (plan, replacement) in [(&plain, &bound), (&bound, &plain)] {
        let mut changed = plan.clone();
        changed["request"] = replacement["request"].clone();
        assert_eq!(apply(&changed).unwrap_err(), edit::STALE);
    }
    let pcb = dir.path().join("source/pcb/layout.epcb2");
    let changed = format!("{EXTRA}\n");
    fs::write(&pcb, &changed).unwrap();
    assert_eq!(preview(&req).unwrap_err(), STALE_SOURCE);
    assert_eq!(apply(&bound).unwrap_err(), STALE_SOURCE);
    assert_eq!(fs::read_to_string(pcb).unwrap(), changed);
    assert!(!dir.path().join("copy").exists());
}

async fn create_pair(path: &std::path::Path, pages: Value, instances: Value) -> Value {
    let request = json!({
        "project":{"output_dir":path,"schematic":"S","pages":pages},
        "page":"A","name":"pair","designator":"U1","value":"test","x":100,"y":100,
        "body_width":80,"body_height":40,"pin_length":20,
        "additional_instances":instances,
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
    serde_json::from_value::<design::Apply>(
        json!({"request":plan["request"],"plan_id":plan["plan_id"]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap()
}

#[tokio::test]
async fn connection_preview_reports_the_exact_embedded_pin_and_rechecks_after_writing() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("device");
    let result = create_pair(&path, json!([{"title":"A"}]), json!([])).await;
    let mut req = json!({"path":path,"output_dir":dir.path().join("wired"),"document_id":result["document_id"],
        "change":{"kind":"add_wire","start":[0,100],"end":[60,100],"net":"SIG"}});
    assert_eq!(preview(&req).unwrap_err(), GEOMETRY);
    req["change"]["end"] = json!([40, 100]);
    let pins = serde_json::from_value::<connections::Inspect>(json!({"path":path,"view":"pins"}))
        .unwrap()
        .run()
        .await
        .unwrap();
    req["expected_source_sha256"] = pins["project"]["sha256"].clone();
    let plan = preview(&req).unwrap();
    assert_eq!(plan["request"], req);
    assert_eq!(plan["source_sha256"], pins["project"]["sha256"]);
    let impact = &plan["connections"];
    assert_eq!(impact["changed_pin_count"], 1);
    assert_eq!(
        impact["pin_sample"][0]["pin_id"],
        result["terminals"][0]["pin_id"]
    );
    assert_eq!(impact["pin_sample"][0]["after"]["net"], "SIG");
    let output = apply(&plan).unwrap();
    assert_eq!(output["source_sha256"], pins["project"]["sha256"]);
    assert_eq!(&output["connections"], impact);
    assert_eq!(output["verified"], true);
}

#[tokio::test]
async fn same_template_pin_at_the_same_point_is_identified_by_sheet_and_placement() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("source");
    let design = create_pair(
        &path,
        json!([{"title":"A","wires":[{"start":[160,100],"end":[240,100],"net":"SIG"}]},
               {"title":"B"}]),
        json!([{"page":"A","designator":"U2","value":"test","x":300,"y":100},
               {"page":"B","designator":"U3","value":"test","x":100,"y":100}]),
    )
    .await;
    // On B the segment touches only U3. On A the same branch changes the
    // wire membership of the group already containing U1 and U2.
    let mut source = path.clone();
    let mut fingerprint = design["output_sha256"].clone();
    for (index, affected, other) in [(2, 1, "A"), (0, 2, "B")] {
        let target = &design["instances"][index];
        let output = dir.path().join(format!("copy-{index}"));
        let plan = preview(
            &json!({"path":source,"output_dir":output,"document_id":target["document_id"],
            "change":{"kind":"add_wire","start":[160,100],"end":[160,140],"net":"SIG"}}),
        )
        .unwrap();
        assert_eq!(plan["source_sha256"], fingerprint);
        assert_eq!(plan["change"]["document_id"], target["document_id"]);
        assert_eq!(plan["change"]["kind"], "add_wire");
        let impact = &plan["connections"];
        assert_eq!(impact["changed_pin_count"], affected);
        assert_eq!(impact["truncated"], false);
        assert_eq!(impact["after"]["target_group"]["pins"], affected);
        let pins = impact["pin_sample"].as_array().unwrap();
        assert_eq!(pins.len(), affected);
        assert!(
            pins.iter()
                .all(|pin| pin["document_id"] == target["document_id"])
        );
        let pin = pins
            .iter()
            .find(|p| p["pin_id"] == design["terminals"][1]["pin_id"])
            .unwrap();
        assert_eq!(pin["component_id"], target["component_id"]);
        assert_eq!(pin["after"]["designator"], target["designator"]);
        assert_eq!(pin["after"]["point"], json!([160, 100]));
        assert_eq!(pin["after"]["net"], "SIG");
        let receipt = apply(&plan).unwrap();
        assert_eq!(receipt["verified"], true);
        assert_eq!(receipt["change"], plan["change"]);
        assert_eq!(receipt["connections"], *impact);
        let other_file = format!("sch/S/{other}.esch2");
        assert_eq!(
            fs::read(output.join(&other_file)).unwrap(),
            fs::read(source.join(&other_file)).unwrap()
        );
        assert_eq!(Snapshot::read(&source).unwrap().sha256, fingerprint);
        fingerprint = receipt["output_sha256"].clone();
        source = output;
    }
    assert_eq!(
        Snapshot::read(&path).unwrap().sha256,
        design["output_sha256"]
    );
}

#[tokio::test]
async fn pin_and_wire_samples_distinguish_a_full_page_of_results_from_truncation() {
    for count in [20, 21] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("device");
        let instances: Vec<_> = (2..=count)
            .map(|i| {
                json!({
                    "page":"A","designator":format!("U{i}"),"value":"test","x":100,"y":i*100
                })
            })
            .collect();
        let wires: Vec<_> = (1..count)
            .map(|i| {
                json!({
                    "start":[40,i*100],"end":[40,(i+1)*100],"net":"SIG"
                })
            })
            .collect();
        let design = create_pair(
            &path,
            json!([{"title":"A","wires":wires}]),
            json!(instances),
        )
        .await;
        let plan = preview(&json!({"path":path,"output_dir":dir.path().join("wired"),
            "document_id":design["document_id"],"change":{"kind":"add_wire",
            "start":[40,0],"end":[40,100],"net":"SIG"}}))
        .unwrap();
        let impact = &plan["connections"];
        assert_eq!(impact["changed_pin_count"], count);
        assert_eq!(impact["pin_sample_limit"], 20);
        assert_eq!(impact["pin_sample"].as_array().unwrap().len(), 20);
        assert_eq!(impact["truncated"], count > 20);
        let group = &impact["after"]["target_group"];
        assert_eq!(group["wire_count"], count);
        assert_eq!(group["wire_sample"].as_array().unwrap().len(), 20);
        assert_eq!(group["wire_sample_truncated"], count > 20);
        assert_eq!(apply(&plan).unwrap()["connections"], *impact);
    }
}
