use super::*;
use std::fs;
use tempfile::TempDir;

const LIB: &str = r#"{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"dev"}|
{"type":"META","ticket":1}||{"attributes":{"Symbol":"sym","Footprint":"fp","Manufacturer Part":"AB-01","Supplier Part":"C10","Add into BOM":"yes","Convert to PCB":false}}|
{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp"}|
{"type":"META","ticket":1}||{"title":"SOT-23"}|
{"type":"PAD","id":"Pad1","ticket":2}||{"num":"01"}|
{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym"}|
{"type":"PART","id":"A","ticket":1}||{}|
{"type":"PIN","id":"pin","ticket":2}||{"partId":"A","x":0,"y":0}|
{"type":"ATTR","id":"num","ticket":3}||{"parentId":"pin","key":"Pin Number","value":"01"}|"#;
const PART: &str = r#"{"type":"COMPONENT","id":"c","ticket":1}||{"x":0,"y":0,"partId":"A","rotation":0,"isMirror":false}|
{"type":"ATTR","id":"d","ticket":2}||{"parentId":"c","key":"Designator","value":"U1"}|
{"type":"ATTR","id":"device","ticket":3}||{"parentId":"c","key":"Device","value":"dev"}|
{"type":"ATTR","id":"supplier","ticket":4}||{"parentId":"c","key":"Supplier Part","value":"C11"}|"#;
const WIRE: &str = r#"{"type":"WIRE","id":"w","ticket":5}||{"dots":[[0,0,10,0]]}|
{"type":"ATTR","id":"name","ticket":6}||{"parentId":"w","key":"NET","value":"SIG"}|"#;

fn fixture(extra: &str) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    let folder = dir.path().join("sch/s");
    fs::create_dir_all(&folder).unwrap();
    fs::write(dir.path().join("test.eprj3"), r#"{"format":"folder"}"#).unwrap();
    let head =
        |id: &str| format!(r#"{{"type":"DOCHEAD"}}||{{"docType":"SCH_PAGE","uuid":"{id}"}}|"#);
    fs::write(
        folder.join("a.esch2"),
        format!("{LIB}\n{}\n{PART}\n{WIRE}\n{extra}", head("a")),
    )
    .unwrap();
    fs::write(folder.join("b.esch2"), format!("{}\n{PART}", head("b"))).unwrap();
    dir
}
fn read(dir: &TempDir, checks: Value) -> Outcome {
    serde_json::from_value::<Inspect>(json!({"path":dir.path(),"checks":checks}))
        .unwrap()
        .read()
}

#[test]
fn explicit_device_attributes_and_page_local_endpoints_are_independent() {
    let dir = fixture("");
    let checks = json!([
        {"kind":"material","document_id":"a","designator":"U1","supplier_part":"C11","manufacturer_part":"AB-01",
            "footprint_id":"fp","footprint_title":"SOT-23","add_into_bom":"yes","convert_to_pcb":false},
        {"kind":"pin","document_id":"b","designator":"U1","part_id":"A","pin_number":"01","unconnected":true},
        {"kind":"pin","document_id":"a","designator":"U1","pin_number":"01","net":"SIG"}
    ]);
    let result = read(&dir, checks.clone()).unwrap();
    assert_eq!(result["all_matched"], true);
    let material = &result["items"][0]["fields"];
    assert_eq!(material["supplier_part"]["source"], "component");
    assert_eq!(material["manufacturer_part"]["source"], "device");
    assert_eq!(result["items"][1]["contact"], "no_wire_endpoint");
    assert_eq!(result["items"][2]["observed_net"], "SIG");
    let mut changed = checks;
    changed[0]["convert_to_pcb"] = json!("no");
    changed[1]["document_id"] = json!("a");
    changed[2]["pin_number"] = json!("1");
    let diff = read(&dir, changed).unwrap();
    assert_eq!(diff["summary"]["mismatch"], 2);
    assert_eq!(diff["summary"]["missing"], 1);
    assert_eq!(diff["all_matched"], false);
}

#[test]
fn a_conflict_an_interior_contact_and_a_repeated_designator_cannot_pass() {
    let check = json!([{"kind":"pin","document_id":"a","designator":"U1","pin_number":"01","unconnected":true}]);
    let conflict = fixture(r#"{"type":"WIRE","id":"w","ticket":5}||{"dots":[[0,0,20,0]]}|"#);
    assert_eq!(
        read(&conflict, check.clone()).unwrap()["items"][0]["status"],
        "conflict"
    );
    let interior = fixture(r#"{"type":"WIRE","id":"w","ticket":7}||{"dots":[[-1,0,1,0]]}|"#);
    assert_eq!(
        read(&interior, check.clone()).unwrap()["items"][0]["reason"],
        "pin_on_interior"
    );
    let multiple = fixture(
        r#"{"type":"COMPONENT","id":"second","ticket":7}||{"partId":"B"}|
{"type":"ATTR","id":"d2","ticket":8}||{"parentId":"second","key":"Designator","value":"U1"}|"#,
    );
    assert_eq!(
        read(&multiple, check).unwrap()["items"][0]["status"],
        "ambiguous"
    );
    let selected=read(&multiple,json!([{"kind":"material","document_id":"a","designator":"U1","part_id":"A","supplier_part":"C11"}])).unwrap();
    assert_eq!(selected["all_matched"], true);
}

#[test]
fn requests_need_explicit_conditions_and_cannot_drop_null_fields() {
    let dir = fixture("");
    for item in [
        json!({"kind":"material","document_id":"a","designator":"U1"}),
        json!({"kind":"pin","document_id":"a","designator":"U1","pin_number":"01"}),
        json!({"kind":"pin","document_id":"a","designator":"U1","pin_number":"01","net":"SIG","unconnected":true}),
    ] {
        assert_eq!(read(&dir, json!([item])).unwrap_err(), INVALID);
    }
    assert!(serde_json::from_value::<Check>(json!({"kind":"material","document_id":"a","designator":"U1","supplier_part":null,"add_into_bom":"yes"})).is_err());
}
