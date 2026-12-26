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

#[test]
fn unsupported_axes_skip_only_geometry_and_never_publish_a_fully_skipped_scope() {
    let (temp, src) = corpus();
    let data = src.join("sch/Sheets/data.esch2");
    let second = [
        head("p2", "SCH_PAGE"),
        row("CANVAS", "c", json!({"yAxisDirection":"down"})),
        row("COMPONENT", "placed", json!({})),
        row("WIRE", "w1", json!({"dots":[[1,2,3,4]]})),
    ]
    .join("\n");
    // The first page is genuinely empty, still eligible for geometric inspection.
    fs::write(&data, format!("{}\n{second}", head("p1", "SCH_PAGE"))).unwrap();
    let mixed = temp.path().join("mixed.json");
    let result = export(&src, &mixed, "connections_json", "project", None).unwrap();
    assert_eq!(result["selected_pages"], 1);
    assert_eq!(result["omitted_pages"], 2); // also the profile-only page
    assert_eq!(
        result["coverage"]["omitted_pages_by_reason"]["unsupported_sheet_axis"],
        1
    );
    let file: Value = serde_json::from_slice(&fs::read(&mixed).unwrap()).unwrap();
    assert_eq!(file["coverage"], result["coverage"]);
    assert_eq!(file["segments"], json!([]));
    assert!(
        file["pages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["document_id"] == "p2" && v["status"] == "unsupported_sheet_axis")
    );
    let out = temp.path().join("none.json");
    fs::write(&data, second).unwrap();
    for (scope, id) in [("page", Some("p2")), ("project", None)] {
        assert_eq!(
            export(&src, &out, "connections_json", scope, id)
                .unwrap_err()
                .code,
            "page_unavailable"
        );
        assert!(!out.exists());
    }
    let csv = export(
        &src,
        &temp.path().join("all.csv"),
        "materials_csv",
        "page",
        Some("p2"),
    )
    .unwrap();
    assert_eq!(csv["coverage"]["component_rows"], 1);
}

#[test]
fn csv_preserves_distinct_formula_and_apostrophe_ids_and_refuses_unsafe_identities() {
    let (temp, src) = corpus();
    let data = src.join("sch/Sheets/data.esch2");
    let rows = [
        head("p1", "SCH_PAGE"),
        row("COMPONENT", "=X", json!({})),
        row("COMPONENT", "'=X", json!({})),
        row("COMPONENT", "''=X", json!({})),
    ]
    .join("\n");
    fs::write(&data, &rows).unwrap();
    let out = temp.path().join("distinct.csv");
    let result = export(&src, &out, "materials_csv", "project", None).unwrap();
    let csv = fs::read_to_string(out).unwrap();
    for escaped in ["'=X", "''=X", "'''=X"] {
        assert!(csv.contains(&format!("\"p1\",\"{escaped}\",")));
    }
    assert_eq!(result["coverage"]["formula_protected_cells"], 1);
    assert_eq!(result["coverage"]["escaped_apostrophe_cells"], 2);
    let rejected = temp.path().join("unsafe.csv");
    for id in ["prefix\0hidden", " data:text/plain,abc", &"a".repeat(4097)] {
        let bad = row("COMPONENT", id, json!({}));
        fs::write(&data, format!("{rows}\n{bad}")).unwrap();
        assert_eq!(
            export(&src, &rejected, "materials_csv", "project", None)
                .unwrap_err()
                .code,
            "unsafe_csv_identity"
        );
        assert!(!rejected.exists());
    }
}

#[tokio::test]
async fn shared_template_exports_each_placement_without_mixing_board_ids_or_sheet_coordinates() {
    use crate::eprj::{board, create::design};
    let temp = tempdir().unwrap();
    let src = temp.path().join("shared");
    let wire = json!({"start":[320,180],"end":[400,180],"net":"SIG"});
    let args = json!({
        "project":{"output_dir":src,"schematic":"S","pages":[
            {"title":"A","wires":[wire]},{"title":"B","wires":[wire]}]},
        "name":"pair","page":"A","designator":"J1","value":"first","x":260,"y":180,
        "body_width":80,"body_height":40,"pin_length":20,
        "additional_instances":[
            {"page":"A","designator":"J2","value":"second","x":460,"y":180},
            {"page":"B","designator":"J3","value":"third","x":260,"y":180}],
        "terminals":[
            {"number":"01","name":"IN","side":"left","pin_y":0,"pad_x":-50,"pad_y":0,"pad_width":32,"pad_height":45},
            {"number":"02","name":"OUT","side":"right","pin_y":0,"pad_x":50,"pad_y":0,"pad_width":32,"pad_height":45}]
    });
    let plan = serde_json::from_value::<design::Request>(args)
        .unwrap()
        .run()
        .await
        .unwrap();
    let design = serde_json::from_value::<design::Apply>(
        json!({"request":plan["request"],"plan_id":plan["plan_id"]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    let id = design["component_id"].as_str().unwrap();
    fs::create_dir_all(src.join("pcb")).unwrap();
    for doc in ["left", "right"] {
        let rows = [
            head(doc, "PCB"),
            row(
                "COMPONENT",
                id,
                json!({"layerId":1,"x":3200,"y":1800,"angle":0}),
            ),
            row(
                "ATTR",
                "designation",
                json!({"parentId":id,"key":"Designator","value":"J1"}),
            ),
            row(
                "ATTR",
                "value",
                json!({"parentId":id,"key":"Value","value":format!("board-only-{doc}")}),
            ),
        ];
        fs::write(src.join(format!("pcb/{doc}.epcb2")), rows.join("\n")).unwrap();
    }
    let unrelated = src.join("extra.bin");
    fs::write(&unrelated, [1, 0, 255]).unwrap();
    let snapshot = source::Snapshot::read(&src).unwrap();
    let boards = serde_json::from_value::<board::Inspect>(json!({"path":src,"view":"components"}))
        .unwrap()
        .run()
        .await
        .unwrap();
    assert_eq!(boards["units"]["coordinates"], "mil");
    assert_eq!(boards["total"], 2);
    for doc in ["left", "right"] {
        let part = boards["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["document_id"] == doc)
            .unwrap();
        assert_eq!(part["id"], id);
        assert_eq!(part["designator"], "J1");
        assert_eq!(part["value"], format!("board-only-{doc}"));
        assert_eq!(part["x"], 3200);
    }
    let out = temp.path().join("items.csv");
    let materials = export(&src, &out, "materials_csv", "project", None).unwrap();
    assert_eq!(materials["coverage"]["component_rows"], 3);
    let csv = fs::read_to_string(&out).unwrap();
    assert!(!csv.contains("board-only"));
    for (i, value) in ["first", "second", "third"].iter().enumerate() {
        let instance = &design["instances"][i];
        let key = format!("{},{},", instance["document_id"], instance["component_id"]);
        let line = csv.lines().find(|s| s.contains(&key)).unwrap();
        assert!(line.contains(&format!("{},\"component\"", instance["designator"])));
        assert!(line.contains(&format!("\"{value}\",\"component\"")));
    }

    let json = temp.path().join("pins.json");
    let result = export(&src, &json, "connections_json", "project", None).unwrap();
    let bytes = fs::read(json).unwrap();
    assert_eq!(result["sha256"], outputs::sha256(&bytes));
    let file: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(file["units"]["coordinates"], "10 mil");
    assert_eq!(file["coverage"]["pins"], 6);
    let groups = file["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 2);
    assert_ne!(groups[0]["document_id"], groups[1]["document_id"]);
    assert!(
        groups
            .iter()
            .all(|g| g["net"] == "SIG" && g["same_name_groups"] == 2)
    );
    for i in [0, 2] {
        let instance = &design["instances"][i];
        let pin = file["pins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["component_id"] == instance["component_id"] && p["number"] == "02")
            .unwrap();
        assert_eq!(pin["document_id"], instance["document_id"]);
        assert_eq!(pin["local"], json!([60, 0]));
        assert_eq!(pin["point"], json!([320, 180]));
        assert_eq!(pin["net"], "SIG");
    }
    assert_eq!(file["project"]["sha256"], snapshot.sha256);
    let after = source::Snapshot::read(&src).unwrap();
    assert_eq!(after.sha256, snapshot.sha256);
    assert_eq!(after.ignored, snapshot.ignored);
    assert_eq!(fs::read(unrelated).unwrap(), [1, 0, 255]);
}
