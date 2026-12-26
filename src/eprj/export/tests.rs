use super::*;
use std::fs;
use tempfile::{TempDir, tempdir};

fn row(kind: &str, id: &str, data: Value) -> String {
    format!("{}||{data}|", json!({"type":kind,"ticket":1,"id":id}))
}
fn head(id: &str, kind: &str) -> String {
    format!(
        "{{\"type\":\"DOCHEAD\"}}||{}|",
        json!({"docType":kind,"uuid":id})
    )
}
fn corpus() -> (TempDir, PathBuf) {
    let temp = tempdir().unwrap();
    let source = temp.path().join("source");
    fs::create_dir_all(source.join("sch/Sheets")).unwrap();
    fs::write(
        source.join("Sample.eprj3"),
        r#"{"format":"folder","name":"样板","profile":{"sheets":{"p1":{},"p2":{},"missing":{}}}}"#,
    )
    .unwrap();
    let rows = [
        head("dev", "DEVICE"),
        row(
            "META",
            "m",
            json!({"attributes":{"Manufacturer":"示例厂","Value":"default","Supplier Part":"C100"}}),
        ),
        head("symbol", "SYMBOL"),
        row("PART", "A", json!({})),
        row("PIN", "pin", json!({"partId":"A","dotX":0,"dotY":0})),
        row(
            "ATTR",
            "pin-number",
            json!({"parentId":"pin","key":"Pin Number","value":"1"}),
        ),
        head("p1", "SCH_PAGE"),
        row(
            "COMPONENT",
            "placed",
            json!({"partId":"A","x":0,"y":0,"rotation":0,"isMirror":false,"opaque":"do-not-export-record"}),
        ),
        row(
            "ATTR",
            "designator",
            json!({"parentId":"placed","key":"Designator","value":"U1"}),
        ),
        row(
            "ATTR",
            "select",
            json!({"parentId":"placed","key":"Device","value":"dev"}),
        ),
        row(
            "ATTR",
            "value",
            json!({"parentId":"placed","key":"Value","value":"中文,\"换行\"\n二"}),
        ),
        row(
            "ATTR",
            "supplier",
            json!({"parentId":"placed","key":"Supplier","value":" \t=TEST(1)"}),
        ),
        row(
            "ATTR",
            "fp",
            json!({"parentId":"placed","key":"Footprint","value":{"payload":"private-structure"}}),
        ),
        row(
            "ATTR",
            "s",
            json!({"parentId":"placed","key":"Symbol","value":"symbol"}),
        ),
        row("WIRE", "w1", json!({"dots":[[0,0,10,0]]})),
        row("WIRE", "w2", json!({"dots":[[5,-2,5,2]]})),
        row(
            "ATTR",
            "net",
            json!({"parentId":"w1","key":"NET","value":"SIG"}),
        ),
        head("p2", "SCH_PAGE"),
        row("COMPONENT", "placed", json!({"partId":"A"})),
        row("WIRE", "w1", json!({"dots":[[0,0,10,0]]})),
        row(
            "ATTR",
            "n",
            json!({"parentId":"w1","key":"NET","value":"SIG"}),
        ),
    ];
    fs::write(source.join("sch/Sheets/data.esch2"), rows.join("\n")).unwrap();
    (temp, source)
}

fn export(source: &Path, out: &Path, format: &str, scope: &str, page: Option<&str>) -> Outcome {
    serde_json::from_value::<Export>(
        json!({"path":source,"output":out,"format":format,"scope":scope,"document_id":page}),
    )
    .unwrap()
    .read()
}

#[test]
fn materials_keep_placement_and_device_sources_and_escape_formula_quotes_and_line_breaks() {
    let (temp, src) = corpus();
    let out = temp.path().join("物料.csv");
    let result = export(
        &src.join("Sample.eprj3"),
        &out,
        "materials_csv",
        "page",
        Some("p1"),
    )
    .unwrap();
    let csv = fs::read_to_string(&out).unwrap();
    assert!(csv.starts_with('\u{feff}'));
    assert!(csv.contains("\"中文,\"\"换行\"\"\n二\",\"component\""));
    assert!(csv.contains("\"示例厂\",\"device\""));
    assert!(csv.contains("\"' \t=TEST(1)\",\"component\""));
    assert!(csv.contains("\"C100\",\"device\""));
    assert!(csv.contains("component:omitted_structure"));
    assert!(!csv.contains("private-structure"));
    assert!(!csv.contains("do-not-export-record"));
    assert_eq!(result["coverage"]["formula_protected_cells"], 1);
    assert_eq!(result["coverage"]["component_rows"], 1);
    assert_eq!(result["sha256"], outputs::sha256(csv.as_bytes()));
    assert_eq!(result["readback_verified"], true);
    assert_eq!(
        export(&src, &out, "materials_csv", "project", None).unwrap_err(),
        outputs::EXISTS
    );
}

#[test]
fn json_keeps_pages_separate_and_reports_crossings_missing_pins_and_profile_only_pages() {
    let (temp, src) = corpus();
    let out = temp.path().join("网络.json");
    let answer = export(&src, &out, "connections_json", "project", None).unwrap();
    let file: Value = serde_json::from_slice(&fs::read(&out).unwrap()).unwrap();
    assert_eq!(file["groups"].as_array().unwrap().len(), 3);
    assert_eq!(file["segments"].as_array().unwrap().len(), 3);
    assert_eq!(file["pins"][0]["contact"], "wire_endpoint");
    assert_eq!(file["pins"][0]["number"], "1");
    assert_eq!(file["pins"][0]["net"], "SIG");
    assert_eq!(file["scope"], "project");
    assert!(
        file["contacts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["kind"] == "crossing" && r["joins"] == false)
    );
    assert!(!file["issues"].as_array().unwrap().is_empty());
    assert!(
        file["pages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["document_id"] == "missing" && r["status"] == "profile_only_or_wrong_type")
    );
    assert_eq!(answer["omitted_pages"], 1);
    assert_eq!(file["project"]["sha256"], answer["project"]["sha256"]);
    assert_eq!(file["segments"][0]["file"], "sch/Sheets/data.esch2");
    assert!(
        !fs::read_to_string(&out)
            .unwrap()
            .contains("do-not-export-record")
    );
}

#[test]
fn missing_or_conflicting_selection_and_destination_inside_source_never_publish() {
    let (temp, src) = corpus();
    let path = temp.path().join("result.json");
    for (scope, page) in [
        ("page", None),
        ("project", Some("p1")),
        ("page", Some("missing")),
        ("page", Some("dev")),
    ] {
        assert!(export(&src, &path, "connections_json", scope, page).is_err());
        assert!(!path.exists());
    }
    let nested = src.join("sch/Sheets/out.json");
    assert!(
        export(
            &src.join("Sample.eprj3"),
            &nested,
            "connections_json",
            "page",
            Some("p1")
        )
        .is_err()
    );
    assert!(!nested.exists());
    let csv = temp.path().join("all.csv");
    let answer = export(&src, &csv, "materials_csv", "project", None).unwrap();
    assert_eq!(answer["coverage"]["component_rows"], 2);
    assert_eq!(answer["coverage"]["missing_or_unknown_designators"], 1);
}

#[test]
fn scopes_without_a_live_conflict_free_page_do_not_publish_either_format() {
    let (temp, src) = corpus();
    let data = src.join("sch/Sheets/data.esch2");
    for raw in [
        head("dev", "DEVICE"),
        [
            head("p1", "SCH_PAGE"),
            row("DELETE_DOC", "d", json!({"isDelete":true})),
        ]
        .join("\n"),
        [
            head("p1", "SCH_PAGE"),
            row("COMPONENT", "c", json!({})),
            row("TEXT", "t", json!({"value":"A"})),
            row("TEXT", "t", json!({"value":"B"})),
        ]
        .join("\n"),
    ] {
        fs::write(&data, raw).unwrap();
        for (format, name) in [
            ("materials_csv", "test.csv"),
            ("connections_json", "test.json"),
        ] {
            let out = temp.path().join(name);
            for (scope, id) in [("project", None), ("page", Some("p1"))] {
                let err = export(&src, &out, format, scope, id).unwrap_err();
                assert_eq!(err.code, "page_unavailable");
                assert!(!out.exists());
            }
        }
    }
}

#[test]
fn mixed_project_reports_omissions_by_reason_in_both_formats_and_on_disk() {
    let (temp, src) = corpus();
    fs::write(src.join("Sample.eprj3"),
        r#"{"format":"folder","profile":{"sheets":{"p1":{},"p2":{},"missing":{},"dev":{},"deleted":{}}}}"#).unwrap();
    let data = src.join("sch/Sheets/data.esch2");
    let rows = [
        fs::read_to_string(&data).unwrap(),
        row("TEXT", "t", json!({"value":"A"})),
        row("TEXT", "t", json!({"value":"B"})),
        head("deleted", "SCH_PAGE"),
        row("DELETE_DOC", "marker", json!({"isDelete":true})),
    ];
    fs::write(data, rows.join("\n")).unwrap();
    let csv = export(
        &src,
        &temp.path().join("items.csv"),
        "materials_csv",
        "project",
        None,
    )
    .unwrap();
    assert_eq!(csv["selected_pages"], 1);
    assert_eq!(csv["omitted_pages"], 4);
    assert_eq!(csv["coverage"]["component_rows"], 1);
    let expected = json!({"conflict_skipped":1,"deleted":1,"profile_only":1,"wrong_type":1,"unknown_document_state":0});
    assert_eq!(csv["coverage"]["omitted_pages_by_reason"], expected);
    let out = temp.path().join("groups.json");
    let answer = export(&src, &out, "connections_json", "project", None).unwrap();
    let file: Value = serde_json::from_slice(&fs::read(out).unwrap()).unwrap();
    assert_eq!(answer["coverage"]["omitted_pages_by_reason"], expected);
    assert_eq!(file["coverage"], answer["coverage"]);
    assert!(
        file["groups"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["document_id"] == "p1")
    );
    let page = export(
        &src,
        &temp.path().join("one.csv"),
        "materials_csv",
        "page",
        Some("p1"),
    )
    .unwrap();
    assert_eq!(page["omitted_pages"], 0);
    assert_eq!(
        page["coverage"]["omitted_pages_by_reason"]["conflict_skipped"],
        0
    );
}

#[test]
fn direct_designators_require_text_and_conflicting_templates_never_look_absent() {
    let (temp, src) = corpus();
    let rows = [
        head("dev", "DEVICE"),
        row("META", "m", json!({"attributes":{"Value":"first"}})),
        row("META", "m", json!({"attributes":{"Value":"second"}})),
        head("default", "DEVICE"),
        row("META", "m", json!({"attributes":{"Designator":"TEMPLATE"}})),
        head("p1", "SCH_PAGE"),
        row("COMPONENT", "a", json!({})),
        row(
            "ATTR",
            "da",
            json!({"parentId":"a","key":"Designator","value":42}),
        ),
        row(
            "ATTR",
            "dev",
            json!({"parentId":"a","key":"Device","value":"dev"}),
        ),
        row("COMPONENT", "b", json!({})),
        row(
            "ATTR",
            "db",
            json!({"parentId":"b","key":"Device","value":"default"}),
        ),
        row("COMPONENT", "c", json!({})),
        row("WIRE", "c", json!({})),
        row(
            "ATTR",
            "dc",
            json!({"parentId":"c","key":"Designator","value":"shared"}),
        ),
    ];
    fs::write(src.join("sch/Sheets/data.esch2"), rows.join("\n")).unwrap();
    let out = temp.path().join("components.csv");
    let result = export(&src, &out, "materials_csv", "project", None).unwrap();
    let coverage = &result["coverage"];
    assert_eq!(coverage["component_rows"], 3);
    assert_eq!(coverage["ambiguous_component_ids"], 1);
    assert_eq!(coverage["missing_or_unknown_designators"], 3);
    assert_eq!(coverage["field_source_counts"]["invalid_designator"], 1);
    let csv = fs::read_to_string(out).unwrap();
    assert!(csv.contains("\"\",\"uncertain_device\""));
    assert!(csv.contains("\"\",\"invalid_designator\""));
    assert!(csv.contains("\"\",\"ambiguous\""));
    assert!(!csv.contains("TEMPLATE"));
    assert!(!csv.contains("\"42\""));
    assert!(!csv.contains("shared"));
}
