use super::*;
use std::fs;
use tempfile::TempDir;

const INDEX: &str = r#"{"format":"folder","future":1.2300,"profile":{"schematics":{"s":{"uuid":"s","name":"演示"}},"sheets":{
"a":{"uuid":"a","title":"甲","schematic_uuid":"s","zIndex":1,"unknown":3.1000},
"b":{"uuid":"b","title":"乙","schematic_uuid":"s","zIndex":2}}}}"#;
const A: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"a"}|
{"type":"META","id":"META","ticket":1}||{"title":"甲","schematic":"s","zIndex":1,"future":9.7000}|
{"type":"TEXT","id":"t","ticket":2}||{"value":"原文","x":3.5000}|
{"type":"WIRE","id":"w","ticket":3}||{"zIndex":3}|
{"type":"LINE","id":"l","ticket":4}||{"lineGroup":"w","startX":0,"startY":0,"endX":50,"endY":0}|
{"type":"ATTR","id":"net","ticket":5}||{"key":"NET","value":"A","parentId":"w"}"#;
const B: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"b"}|
{"type":"META","id":"META","ticket":1}||{"title":"乙","schematic":"s","zIndex":2}|
{"type":"TEXT","id":"t","ticket":2}||{"value":"原文"}|
{"type":"COMPONENT","id":"part","ticket":3}||{"locked":false}|
{"type":"ATTR","id":"value","ticket":4}||{"parentId":"part","key":"Value","value":"10k"}|"#;

fn fixture() -> (TempDir, Value) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("original");
    let sch = root.join("sch/演示");
    fs::create_dir_all(&sch).unwrap();
    fs::write(root.join("sample.eprj3"), format!("\u{feff}{INDEX}")).unwrap();
    fs::write(
        sch.join("config.ecfg"),
        r#"{"type":"DOCHEAD"}||{"docType":"SCH","uuid":"s"}|
{"type":"META","id":"META","ticket":1}||{"title":"演示"}|"#,
    )
    .unwrap();
    fs::write(sch.join("甲.esch2"), A).unwrap();
    fs::write(sch.join("乙.esch2"), B).unwrap();
    let req = json!({"path":root,"output_dir":dir.path().join("新副本"),
    "expected_source_sha256":Snapshot::read(&root).unwrap().sha256,
    "changes":[
        {"kind":"edit","document_id":"a","record_type":"TEXT","record_id":"t","old_value":"原文","new_value":"甲||一"},
        {"kind":"edit","document_id":"b","record_type":"TEXT","record_id":"t","old_value":"原文","new_value":"乙二"},
        {"kind":"edit","document_id":"b","record_type":"ATTR","record_id":"value","attribute_key":"Value","old_value":"10k","new_value":"22k"},
        {"kind":"reorder_pages","schematic_id":"s","old_order":["a","b"],"new_order":["b","a"]},
        {"kind":"wiring","document_id":"a","change":{"kind":"rename_wire","wire_id":"w","old_net":"A","new_net":"B"}},
        {"kind":"wiring","document_id":"a","change":{"kind":"add_wire","start":[50,0],"end":[80,0],"net":"B"}},
        {"kind":"wiring","document_id":"a","change":{"kind":"add_wire","start":[80,0],"end":[80,20],"net":"B"}}
    ]});
    (dir, req)
}

fn preview(v: &Value) -> Outcome {
    serde_json::from_value::<Request>(v.clone())
        .unwrap()
        .preview()
}
fn apply(v: &Value) -> Outcome {
    serde_json::from_value::<Apply>(json!({"request":v["request"],"plan_id":v["plan_id"]}))
        .unwrap()
        .apply()
}

#[test]
fn copies_one_verified_combination_and_preserves_original_history_and_unknown_values() {
    let (dir, req) = fixture();
    let out = dir.path().join("新副本");
    let plan = preview(&req).unwrap();
    assert!(!out.exists());
    assert_eq!(plan["connections"][0]["before"]["segments"], 1);
    assert_eq!(plan["connections"][0]["after"]["segments"], 3);
    let result = apply(&plan).unwrap();
    assert_eq!(result["verified"], true);
    assert_eq!(plan["expected_output_sha256"], result["output_sha256"]);
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);
    assert_eq!(
        Snapshot::read(&dir.path().join("original")).unwrap().sha256,
        req["expected_source_sha256"]
    );
    let copy = Project::read(&out).unwrap();
    order::check(&copy, "s", &["b".into(), "a".into()]).unwrap();
    let index = &copy.source.files[0].raw;
    assert!(index.starts_with('\u{feff}') && index.contains("3.1000") && index.contains("1.2300"));
    let raw = fs::read_to_string(out.join("sch/演示/甲.esch2")).unwrap();
    assert!(raw.starts_with(A) && raw.contains("甲||一"));
    assert_eq!(raw.matches("9.7000").count(), 2);
    let values: Vec<_> = copy
        .log
        .effective()
        .filter(|r| r.document_id == "b")
        .filter_map(|r| r.data["value"].as_str())
        .collect();
    assert!(values.contains(&"乙二") && values.contains(&"22k"));
}

#[test]
fn conflicts_geometry_and_unconfirmed_page_order_never_publish() {
    let (dir, req) = fixture();
    for (index, change) in [
        (1, req["changes"][0].clone()),
        (
            3,
            json!({"kind":"reorder_pages","schematic_id":"s","old_order":["b","a"],"new_order":["a","b"]}),
        ),
        (
            4,
            json!({"kind":"edit","document_id":"a","record_type":"ATTR","record_id":"net","attribute_key":"NET","old_value":"A","new_value":"B"}),
        ),
        (
            5,
            json!({"kind":"wiring","document_id":"a","change":{"kind":"add_wire","start":[50,0],"end":[80,0],"net":"CONFLICT"}}),
        ),
        (6, req["changes"][5].clone()),
    ] {
        let mut bad = req.clone();
        bad["changes"][index] = change;
        assert!(preview(&bad).is_err());
    }
    let mut plan = preview(&req).unwrap();
    plan["request"]["changes"][0]["new_value"] = json!("未预览的替换");
    assert_eq!(apply(&plan).unwrap_err(), edit::STALE);
    let plan = preview(&req).unwrap();
    fs::write(
        dir.path().join("original/sch/演示/乙.esch2"),
        format!("{B}\n"),
    )
    .unwrap();
    assert_eq!(apply(&plan).unwrap_err(), STALE);
    assert!(!dir.path().join("新副本").exists());
}
