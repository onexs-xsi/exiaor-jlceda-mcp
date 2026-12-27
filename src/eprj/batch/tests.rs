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
fn a_batch_cannot_introduce_a_reference_to_a_removed_wire_in_either_order() {
    let (dir, mut req) = fixture();
    let root = dir.path().join("original");
    let sheet = [r#"{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"dev"}|
{"type":"META","ticket":1}||{"attributes":{"Symbol":"sym","Footprint":"fp"}}|
{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp"}|
{"type":"PAD","ticket":1,"id":"pad"}||{"num":"1"}|
{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym"}|
{"type":"PART","ticket":1,"id":"unit"}||{}|
{"type":"PIN","ticket":2,"id":"pin"}||{"x":0,"y":0,"partId":"unit"}|
{"type":"ATTR","ticket":3,"id":"n"}||{"parentId":"pin","partId":"unit","key":"Pin Number","value":"1"}|
"#, A, r#"|
{"type":"COMPONENT","ticket":6,"id":"part"}||{"x":100,"y":100,"rotation":0,"isMirror":false,"partId":"unit"}|
{"type":"ATTR","ticket":7,"id":"d"}||{"parentId":"part","key":"Device","value":"dev"}|
{"type":"ATTR","ticket":8,"id":"ref"}||{"parentId":"part","key":"Designator","value":"J1"}|
{"type":"ATTR","ticket":9,"id":"link"}||{"parentId":"part","key":"Link","value":"old"}|"#].concat();
    fs::write(root.join("sch/演示/甲.esch2"), sheet).unwrap();
    req["expected_source_sha256"] = json!(Snapshot::read(&root).unwrap().sha256);
    let remove = json!({"kind":"wiring","document_id":"a","change":{"kind":"remove_wire","wire_id":"w","old_net":"A"}});
    let mut edit = json!({"kind":"edit","document_id":"a","record_type":"ATTR",
        "record_id":"link","attribute_key":"Link","old_value":"old","new_value":"unrelated"});
    req["changes"] = json!([edit, remove]);
    preview(&req).unwrap();
    for id in ["w", "l", "net"] {
        edit["new_value"] = json!(id);
        for changes in [json!([edit, remove]), json!([remove, edit])] {
            req["changes"] = changes;
            assert_eq!(preview(&req).unwrap_err().code, "unsupported_wiring");
        }
    }
    assert!(!dir.path().join("新副本").exists());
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

fn rename(id: &str, old: &str, new: &str) -> Value {
    json!({"kind":"rename_page","document_id":id,"old_title":old,"new_title":new})
}

#[test]
fn two_renames_and_order_share_one_meta_each_while_edits_and_wires_follow_the_uuid() {
    let (dir, mut req) = fixture();
    let original = dir.path().join("original");
    let a = A.replace(r#","future":9.7000"#, "");
    let index = INDEX.replace(r#","unknown":3.1000"#, "");
    fs::write(original.join("sch/演示/甲.esch2"), &a).unwrap();
    fs::write(original.join("sample.eprj3"), format!("\u{feff}{index}")).unwrap();
    let hash = Snapshot::read(&original).unwrap().sha256;
    req["expected_source_sha256"] = json!(hash);
    let changes = req["changes"].as_array_mut().unwrap();
    changes.insert(0, rename("a", "甲", "A 输入"));
    changes.push(rename("b", "乙", "Z 输出"));
    let plan = preview(&req).unwrap();
    let output = dir.path().join("新副本");
    assert!(!output.exists());
    assert_eq!(plan["changes"][0]["old_file"], "sch/演示/甲.esch2");
    assert_eq!(plan["changes"][0]["new_file"], "sch/演示/A 输入.esch2");
    let result = apply(&plan).unwrap();
    assert_eq!(result["output_sha256"], plan["expected_output_sha256"]);
    assert_eq!(result["changes"], plan["changes"]);
    assert_eq!(Snapshot::read(&original).unwrap().sha256, hash);
    let copy = Project::read(&output).unwrap();
    order::check(&copy, "s", &["b".into(), "a".into()]).unwrap();
    for (id, old, title, raw, rank) in [
        ("a", "甲", "A 输入", a.as_str(), 2),
        ("b", "乙", "Z 输出", B, 1),
    ] {
        assert!(!output.join(format!("sch/演示/{old}.esch2")).exists());
        let file = format!("sch/演示/{title}.esch2");
        assert!(
            fs::read_to_string(output.join(&file))
                .unwrap()
                .starts_with(raw)
        );
        let metas: Vec<_> = copy
            .log
            .records
            .iter()
            .filter(|r| r.document_id == id && r.header["type"] == "META")
            .collect();
        assert_eq!(metas.len(), 2);
        assert_eq!(metas[1].file, file);
        assert_eq!(metas[1].data["title"], title);
        assert_eq!(metas[1].data["zIndex"], rank);
    }
    assert!(copy.source.files[0].raw.starts_with('\u{feff}'));
    assert!(copy.source.files[0].raw.contains("1.2300"));
    assert!(
        copy.log
            .effective()
            .any(|r| r.document_id == "b" && r.data["value"] == "22k")
    );
    assert_eq!(result["connections"][0]["after"]["segments"], 3);
}

#[tokio::test]
async fn a_single_generated_page_renames_without_reordering_or_replacing_an_existing_file() {
    use crate::eprj::create;
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("示例");
    let first = serde_json::from_value::<create::Request>(json!({
        "output_dir":src,"schematic":"图","pages":[{"title":"Café"}]
    }))
    .unwrap()
    .run()
    .await
    .unwrap();
    let created = serde_json::from_value::<create::Apply>(json!({
        "request":first["request"],"plan_id":first["plan_id"]
    }))
    .unwrap()
    .run()
    .await
    .unwrap();
    let id = created["pages"][0]["document_id"].as_str().unwrap();
    let output = dir.path().join("输出");
    let mut req = json!({"path":src,"output_dir":output,"changes":[]});
    for title in [
        "CAFÉ",
        "Ｃａｆé",
        "新e\u{301}",
        " CON",
        "LPT¹",
        "a/b",
        "a\\b",
        "../x",
        "NUL.txt",
        "页.",
        "A:stream",
    ] {
        req["changes"] = json!([rename(id, "Café", title)]);
        assert_eq!(preview(&req).unwrap_err().code, "invalid_page_title");
    }
    req["changes"] = json!([rename(id, "Café", "新图页")]);
    let plan = preview(&req).unwrap();
    let mut stale = plan.clone();
    stale["request"]["changes"][0]["new_title"] = json!("另一图页");
    assert_eq!(apply(&stale).unwrap_err(), edit::STALE);
    assert!(!output.exists());
    let result = apply(&plan).unwrap();
    assert_eq!(result["verified"], true);
    assert!(src.join("sch/图/Café.esch2").exists());
    assert!(output.join("sch/图/新图页.esch2").exists());
    let copy = Project::read(&output).unwrap();
    assert_eq!(copy.log.docs[id].title.as_deref(), Some("新图页"));
    order::check(
        &copy,
        created["schematic_id"].as_str().unwrap(),
        &[id.into()],
    )
    .unwrap();
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);
}

#[test]
fn unknown_metadata_title_or_path_ambiguity_and_collision_block_the_whole_batch() {
    let (dir, mut req) = fixture();
    let root = dir.path().join("original");
    req.as_object_mut()
        .unwrap()
        .remove("expected_source_sha256");
    for changes in [
        json!([rename("a", "甲", "新名")]),
        json!([rename("b", "旧名不符", "新名")]),
        json!([rename("b", "乙", "甲")]),
        json!([rename("b", "乙", "新名"), rename("b", "乙", "更新")]),
    ] {
        req["changes"] = changes;
        assert!(preview(&req).is_err());
    }
    req["changes"] = json!([rename("b", "乙", "新名")]);
    preview(&req).unwrap();
    let sheet = root.join("sch/演示/乙.esch2");
    for extra in [
        r#""name":"乙""#,
        r#""locked":true"#,
        r#""source":"unknown""#,
        r#""schematicId":"other""#,
    ] {
        fs::write(
            &sheet,
            B.replace(r#""title":"乙""#, &format!(r#""title":"乙",{extra}"#)),
        )
        .unwrap();
        assert!(preview(&req).is_err());
    }
    fs::write(&sheet, B).unwrap();
    let entry = root.join("sample.eprj3");
    for bad in [
        INDEX.replace(r#""title":"乙""#, r#""title":"乙","file":"old.esch2""#),
        INDEX.replace(r#""title":"乙""#, r#""title":"别页""#),
        INDEX.replace(
            r#""format":"folder""#,
            r#""format":"folder","config":{"defaultSheet":"乙"}"#,
        ),
    ] {
        fs::write(&entry, bad).unwrap();
        assert!(preview(&req).is_err());
    }
    fs::write(&entry, INDEX.replace(r#","unknown":3.1000"#, "")).unwrap();
    fs::write(
        root.join("sch/演示/甲.esch2"),
        A.replace(r#","future":9.7000"#, ""),
    )
    .unwrap();
    req["changes"] = json!([
        rename("a", "甲", "Review"),
        rename("b", "乙", "ＲＥＶＩＥＷ")
    ]);
    assert_eq!(preview(&req).unwrap_err().code, "invalid_page_title");
    req["changes"] = json!([rename("b", "乙", "新名")]);
    fs::rename(&sheet, root.join("sch/演示/不一致.esch2")).unwrap();
    assert_eq!(preview(&req).unwrap_err().code, "unsupported_page_rename");
    assert!(!dir.path().join("新副本").exists());
}
