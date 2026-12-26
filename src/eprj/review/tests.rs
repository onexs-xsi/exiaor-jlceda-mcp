use super::*;
use std::fs;
use tempfile::TempDir;

const PAGE: &str = r#"{"type":"DOCHEAD"}||{"uuid":"p1","docType":"SCH_PAGE"}|
{"type":"META","ticket":1}||{"title":"甲","schematic":"s"}|
{"type":"COMPONENT","ticket":1,"id":"c"}||{"partId":"unit1"}|
{"type":"ATTR","id":"a","ticket":1}||{"parentId":"c","key":"Designator","value":"R1"}|
{"type":"ATTR","id":"b","ticket":1}||{"parentId":"c","key":"Device","value":"d"}|
{"type":"ATTR","id":"c1","ticket":2}||{"parentId":"c","key":"Value","value":"10k"}|
{"type":"WIRE","id":"w","ticket":1}||{}|
{"type":"ATTR","id":"n","ticket":1}||{"parentId":"w","key":"NET","value":"VCC"}|"#;
const LIB: &str = r#"{"type":"DOCHEAD"}||{"uuid":"d","docType":"DEVICE"}|
{"type":"META","ticket":3}||{"attributes":{"Value":"1k","Symbol":"sym","Footprint":"fp","Supplier Part":"C100"}}|
{"type":"DOCHEAD"}||{"uuid":"sym","docType":"SYMBOL"}|
{"type":"META","ticket":1}||{"title":"R"}|
{"type":"DOCHEAD"}||{"uuid":"fp","docType":"FOOTPRINT"}|
{"type":"DELETE_DOC","ticket":2}||{"isDelete":true}|"#;

fn project() -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    fs::write(
        root.join("sample.eprj3"),
        r#"{"format":"folder","profile":{"schematics":{"s":{}},"sheets":{"missing":{}}}}"#,
    )
    .unwrap();
    fs::create_dir_all(root.join("sch/top")).unwrap();
    fs::write(root.join("sch/top/a.esch2"), format!("{LIB}\n{PAGE}")).unwrap();
    fs::write(root.join("sch/top/b.esch2"), PAGE.replace("p1", "p2")).unwrap();
    dir
}

fn read(dir: &TempDir, mut args: Value) -> Outcome {
    args["path"] = json!(dir.path());
    serde_json::from_value::<Review>(args).unwrap().read()
}

#[test]
fn direct_attributes_override_templates_and_preserve_provenance() {
    let dir = project();
    let page = read(
        &dir,
        json!({"view":"materials","document_id":"p1","designator":"R1"}),
    )
    .unwrap();
    assert_eq!(page["total"], 1);
    let r = &page["items"][0];
    assert_eq!(r["fields"]["Supplier Part"], "C100");
    assert_eq!(r["sources"]["Supplier Part"], "device");
    assert_eq!(r["fields"]["Value"], "10k");
    assert_eq!(r["sources"]["Value"], "component");
    let attrs = read(
        &dir,
        json!({"view":"attributes","document_id":"p1","designator":"R1"}),
    )
    .unwrap();
    assert_eq!(attrs["total"], 3);
    assert_eq!(read(&dir, json!({"view":"pages"})).unwrap()["total"], 2);
}

#[test]
fn same_name_and_designator_counts_span_pages_even_when_filtered() {
    let dir = project();
    let page = read(&dir, json!({"view":"duplicates","limit":1})).unwrap();
    assert_eq!(page["total"], 2);
    assert_eq!(page["next_offset"], 1);
    assert_eq!(page["items"][0]["document_id"], "p1");
    assert_eq!(page["items"][0]["occurrences"], 2);
    let nets = read(&dir, json!({"view":"nets","document_id":"p2","net":"VCC"})).unwrap();
    assert_eq!(nets["total"], 1);
    assert_eq!(nets["items"][0]["same_name_page_count"], 2);
    assert!(read(&dir, json!({"view":"pages","net":"VCC"})).is_err());
}

#[test]
fn references_distinguish_deletion_missing_profile_only_and_competing_assignments() {
    let dir = project();
    let other = r#"{"type":"ATTR","id":"competing","ticket":15}||{"parentId":"c","key":"Symbol","value":"other"}|
{"type":"ATTR","id":"explicit","ticket":20}||{"parentId":"c","key":"Symbol","value":"sym"}|"#;
    fs::write(
        dir.path().join("sch/top/b.esch2"),
        format!("{}\n{other}", PAGE.replace("p1", "p2")),
    )
    .unwrap();
    let page = read(&dir, json!({"view":"references"})).unwrap();
    let rows = page["items"].as_array().unwrap();
    for (kind, status) in [
        ("SCH_PAGE", "profile_only"),
        ("SCH", "profile_only"),
        ("DEVICE", "present"),
        ("SYMBOL", "present"),
        ("SYMBOL", "ambiguous"),
        ("FOOTPRINT", "deleted"),
    ] {
        assert!(
            rows.iter()
                .any(|r| r["target_type"] == kind && r["status"] == status)
        );
    }
}

#[test]
fn conflicting_device_metadata_is_uncertain_while_placement_values_survive() {
    let dir = project();
    let tied = r#"{"type":"DOCHEAD"}||{"uuid":"d","docType":"DEVICE"}|
{"type":"META","ticket":3}||{"attributes":{"Supplier Part":"C101"}}|"#;
    fs::write(
        dir.path().join("sch/top/a.esch2"),
        format!("{LIB}\n{PAGE}\n{tied}"),
    )
    .unwrap();
    let rows = read(&dir, json!({"view":"materials","document_id":"p1"})).unwrap();
    let item = &rows["items"][0];
    assert_eq!(item["fields"]["Value"], "10k");
    assert_eq!(item["sources"]["Value"], "component");
    assert_eq!(item["sources"]["Supplier Part"], "uncertain_device");
    assert!(item["fields"]["Supplier Part"].is_null());
    assert_eq!(rows["summary"]["conflicted_pages"], 0);
}

#[test]
fn review_retains_effective_components_and_marks_pages_excluded_by_export() {
    let dir = project();
    let tie = r#"{"type":"TEXT","id":"m","ticket":1}||{"value":"first"}|
{"type":"TEXT","id":"m","ticket":1}||{"value":"second"}|"#;
    fs::write(
        dir.path().join("sch/top/b.esch2"),
        format!("{}\n{tie}", PAGE.replace("p1", "p2")),
    )
    .unwrap();
    let rows = read(&dir, json!({"view":"components","document_id":"p2"})).unwrap();
    assert_eq!(rows["items"][0]["page_conflicts"], 1);
    assert_eq!(rows["items"][0]["designator_source"], "component");
    assert_eq!(rows["summary"]["components"], 2);
    assert_eq!(rows["summary"]["components_on_conflicted_pages"], 1);
    assert_eq!(rows["summary"]["components_on_unconflicted_pages"], 1);
    assert_eq!(rows["summary"]["conflicted_pages"], 1);
}

#[test]
fn invalid_designators_do_not_filter_or_group_as_identifiers() {
    for v in [
        json!(42),
        json!(true),
        json!("  "),
        json!("x\ny"),
        json!(" DATA:x"),
        json!("a".repeat(513)),
        json!({}),
    ] {
        assert!(designator_text(&v).is_none());
    }
    let dir = project();
    fs::write(
        dir.path().join("sch/top/b.esch2"),
        PAGE.replace("p1", "p2").replace(r#""R1""#, "42"),
    )
    .unwrap();
    let rows = read(&dir, json!({"document_id":"p2"})).unwrap();
    assert_eq!(rows["items"][0]["designator_source"], "invalid_designator");
    assert!(rows["items"][0]["designator"].is_null());
    assert_eq!(rows["summary"]["missing_or_unknown_designators"], 1);
    assert_eq!(read(&dir, json!({"designator":"42"})).unwrap()["total"], 0);
    assert_eq!(
        read(&dir, json!({"view":"duplicates"})).unwrap()["total"],
        0
    );
}
