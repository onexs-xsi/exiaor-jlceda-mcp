use super::*;
use std::fs;
use tempfile::TempDir;

const PCB: &str = "pcb/B.epcb2";
const BOARD: &str = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b","client":"test"}|
{"type":"LAYER","id":"[\"LAYER\",1]","ticket":1}||{"layerType":"TOP","layerId":1,"use":1,"locked":0}|
{"type":"LAYER","id":"[\"LAYER\",2]","ticket":2}||{"layerType":"BOTTOM","use":true,"locked":false}|
{"type":"LAYER","id":"[\"LAYER\",3]","ticket":3}||{"layerType":"TOP_SILK","use":1,"locked":0}|
{"type":"CANVAS","id":"CANVAS","ticket":4}||{"unit":"mm"}|
{"type":"LINE","id":"track","ticket":5}||{"groupId":0,"locked":false,"layerId":1,"netName":"SIG","startX":8.0000,"startY":2,"endX":16,"endY":2,"width":6}|
{"type":"VIA","id":"v","ticket":6}||{"groupId":0,"locked":0,"viaType":"NORMAL","centerX":16,"centerY":2,"netName":"SIG","holeDiameter":10.000,"viaDiameter":20}|
{"type":"STRING","id":"mark","ticket":7}||{"groupId":0,"locked":false,"layerId":3,"x":6,"y":20,"fontSize":16,"fontFamily":"default","text":"REV A"}|
{"type":"FUTURE","id":"other","ticket":8}||{"opaque":[0.40,"a||b"]}|
{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"f","client":"test"}|
{"type":"LINE","id":"track","ticket":9}||{"width":6}"#;
const SCH: &str = r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"s"}|
{"type":"FUTURE","id":"x","ticket":16}||{"data":"||"}"#;

fn fixture() -> (TempDir, Value) {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("input");
    fs::create_dir_all(src.join("pcb")).unwrap();
    fs::create_dir_all(src.join("sch/S")).unwrap();
    fs::write(src.join("board.eprj3"), r#"{"format":"folder"}"#).unwrap();
    fs::write(src.join(PCB), BOARD).unwrap();
    fs::write(src.join("sch/S/A.esch2"), SCH).unwrap();
    let req = json!({"path":src,"output_dir":dir.path().join("copy"),"document_id":"b","record_id":"track",
        "change":{"kind":"line_width","layer_id":1,"net":"SIG","old_width_mil":6,"new_width_mil":8.25}});
    (dir, req)
}
fn preview(req: &Value) -> Outcome {
    serde_json::from_value::<Request>(req.clone())
        .unwrap()
        .preview()
}
fn apply(plan: &Value) -> Outcome {
    serde_json::from_value::<Apply>(json!({"request":plan["request"],"plan_id":plan["plan_id"]}))
        .unwrap()
        .apply()
}

#[test]
fn width_is_in_mil_and_only_one_board_line_changes_in_a_new_directory() {
    let (dir, mut req) = fixture();
    let input = dir.path().join("input");
    req["path"] = json!(input.join("board.eprj3"));
    let copy = dir.path().join("copy");
    let plan = preview(&req).unwrap();
    assert_eq!(plan["change"]["new_ticket"], 17);
    assert_eq!(plan["change"]["before"]["width"], 6);
    assert_eq!(plan["units"], "mil");
    assert!(!copy.exists());
    let out = apply(&plan).unwrap();
    assert_eq!(out["verified"], true);
    assert_ne!(out["source_sha256"], out["output_sha256"]);
    assert_eq!(fs::read_to_string(input.join(PCB)).unwrap(), BOARD);
    assert_eq!(fs::read_to_string(copy.join("sch/S/A.esch2")).unwrap(), SCH);
    let raw = fs::read_to_string(copy.join(PCB)).unwrap();
    assert!(raw.starts_with(BOARD));
    assert!(raw.lines().last().unwrap().contains(r#""startX":8.0000"#));
    let p = Project::read(&copy).unwrap();
    let width = |id: &str| {
        p.log
            .effective()
            .find(|r| r.document_id == id && r.header["id"] == "track")
            .unwrap()
            .data["width"]
            .clone()
    };
    assert_eq!(width("f"), 6);
    assert_eq!(width("b"), 8.25);
    assert!(
        p.log
            .records
            .iter()
            .any(|r| r.header["id"] == "track" && r.status == Status::Superseded)
    );
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);
}

#[test]
fn normal_via_changes_only_requested_diameters_and_preserves_numeric_spelling() {
    let (dir, mut req) = fixture();
    req["record_id"] = json!("v");
    req["change"] = json!({"kind":"via_size","net":"SIG","old_diameter_mil":20,"old_hole_mil":10,"new_diameter_mil":24,"new_hole_mil":10});
    let plan = preview(&req).unwrap();
    apply(&plan).unwrap();
    let raw = fs::read_to_string(dir.path().join("copy").join(PCB)).unwrap();
    let last = raw.lines().last().unwrap();
    assert!(last.contains(r#""holeDiameter":10.000"#));
    assert!(last.contains(r#""viaDiameter":24"#));
    req["output_dir"] = json!(dir.path().join("copy2"));
    req["change"]["new_hole_mil"] = json!(24);
    assert_eq!(preview(&req).unwrap_err(), INVALID);
    req["change"]["new_hole_mil"] = json!(12);
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(
        result["change"]["after"]["holeDiameter"].as_f64(),
        Some(12.0)
    );
    assert_eq!(
        result["change"]["after"]["viaDiameter"].as_f64(),
        Some(24.0)
    );
    req["output_dir"] = json!(dir.path().join("copy3"));
    for (old, new) in [
        ("NORMAL", "BLIND"),
        ("NORMAL", "SUTURE"),
        (r#""viaType""#, r#""ruleName":"R","viaType""#),
    ] {
        fs::write(dir.path().join("input").join(PCB), BOARD.replace(old, new)).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
}

#[test]
fn silk_text_escapes_delimiters_without_editing_embedded_objects() {
    let (dir, mut req) = fixture();
    req["record_id"] = json!("mark");
    req["change"] =
        json!({"kind":"silk_text","layer_id":3,"old_text":"REV A","new_text":"版本||\"B\""});
    let output = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(output["change"]["after"]["text"], "版本||\"B\"");
    req["output_dir"] = json!(dir.path().join("copy2"));
    fs::write(
        dir.path().join("input").join(PCB),
        BOARD.replace("default", "custom"),
    )
    .unwrap();
    assert_eq!(preview(&req).unwrap_err(), SCOPE);
    req["change"]["new_text"] = json!(" ");
    assert_eq!(preview(&req).unwrap_err(), INVALID);
}

#[test]
fn ambiguous_layers_locks_parentage_and_unrecognized_fields_block_preview() {
    let (dir, req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    for (old, new) in [
        (r#""locked":false"#, r#""locked":true"#),
        (r#""groupId":0"#, r#""groupId":"g""#),
        (r#""groupId":0"#, r#""groupId":0,"parentId":"component""#),
        (r#""groupId":0"#, r#""groupId":0,"unit":"mm""#),
        (r#""endX":16"#, r#""endX":8"#),
        (r#""opaque":["#, r#""parentId":"track","opaque":["#),
    ] {
        fs::write(&pcb, BOARD.replace(old, new)).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    for (old, new) in [
        (r#""use":1,"locked":0"#, r#""use":1,"locked":1,"locked":0"#),
        (r#""width":6"#, r#""width":3,"width":6"#),
    ] {
        fs::write(&pcb, BOARD.replace(old, new)).unwrap();
        assert_eq!(preview(&req).unwrap_err().code, "invalid_project_record");
    }
    for (old, new) in [
        (r#""TOP""#, r#""TOP_SILK""#),
        (r#""use":1"#, r#""use":0"#),
        (r#""locked":0"#, r#""locked":1"#),
        (r#""layerId":1,"use""#, r#""layerId":2,"use""#),
    ] {
        fs::write(&pcb, BOARD.replace(old, new)).unwrap();
        assert_eq!(preview(&req).unwrap_err(), LAYER);
    }
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn normal_via_rejects_locked_inner_copper_and_ambiguous_layer_keys() {
    let (dir, mut req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    req["record_id"] = json!("v");
    req["change"] = json!({"kind":"via_size","net":"SIG","old_diameter_mil":20,"old_hole_mil":10,"new_diameter_mil":24,"new_hole_mil":10});
    for layer in [
        r#"{"type":"LAYER","id":"[\"LAYER\",15]","ticket":18}||{"layerType":"SIGNAL","use":1,"locked":1}|"#,
        r#"{"type":"LAYER","id":"[\"LAYER\", 1]","ticket":18}||{"layerType":"TOP","use":1,"locked":0}|"#,
    ] {
        let raw = BOARD.replace(
            r#"{"type":"CANVAS""#,
            &format!("{layer}\n{}", r#"{"type":"CANVAS""#),
        );
        fs::write(&pcb, raw).unwrap();
        assert_eq!(preview(&req).unwrap_err(), LAYER);
    }
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn exact_identity_conflicts_and_tombstones_block_changes() {
    let (dir, req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    for (field, v) in [
        ("old_width_mil", json!(5)),
        ("net", json!("GND")),
        ("layer_id", json!(2)),
    ] {
        let mut bad = req.clone();
        bad["change"][field] = v;
        assert_eq!(preview(&bad).unwrap_err(), MISMATCH);
    }
    let mut bad = req.clone();
    bad["document_id"] = json!("f");
    assert_eq!(preview(&bad).unwrap_err(), MISMATCH);
    let header = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b","client":"test"}|"#;
    for (row, error) in [
        (
            r#"{"type":"LINE","id":"track","ticket":5}||{"width":12}"#,
            SCOPE,
        ),
        (r#"{"type":"LINE","id":"track","ticket":6}||"#, MISMATCH),
    ] {
        fs::write(&pcb, format!("{BOARD}|\n{header}\n{row}")).unwrap();
        assert_eq!(preview(&req).unwrap_err(), error);
    }
}

#[test]
fn stale_or_redirected_plans_do_not_publish() {
    let (dir, req) = fixture();
    let plan = preview(&req).unwrap();
    let mut bad = plan.clone();
    bad["request"]["change"]["new_width_mil"] = json!(10);
    assert_eq!(apply(&bad).unwrap_err(), edit::STALE);
    let mut bad = plan.clone();
    bad["plan_id"] = json!(format!("1-{}", "b".repeat(64)));
    assert_eq!(apply(&bad).unwrap_err(), edit::STALE);
    let mut nested = req.clone();
    nested["output_dir"] = json!(dir.path().join("input/new"));
    assert!(preview(&nested).is_err());
    fs::write(dir.path().join("input/sch/S/A.esch2"), format!("{SCH}\n")).unwrap();
    assert_eq!(apply(&plan).unwrap_err(), edit::STALE);
    fs::write(dir.path().join("input/extra.txt"), "unknown").unwrap();
    assert_eq!(preview(&req).unwrap_err(), SCOPE);
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn literal_silk_is_not_a_reference_but_unknown_and_link_fields_still_block() {
    let (dir, mut req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    let raw = BOARD.replace("REV A", "track");
    fs::write(&pcb, &raw).unwrap();
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(result["change"]["after"]["width"], 8.25);
    let out = fs::read_to_string(dir.path().join("copy").join(PCB)).unwrap();
    assert!(out.starts_with(&raw));
    assert!(out.contains(r#""text":"track""#));
    req["output_dir"] = json!(dir.path().join("other"));
    for extra in [
        raw.replace(r#""text":"track""#, r#""text":"track","parentId":"track""#),
        raw.replace(r#""opaque":["#, r#""text":"track","opaque":["#),
        raw.replace(r#""opaque":["#, r#""refs":["track"],"opaque":["#),
        raw.replace(r#""id":"other""#, r#""id":"[\"FUTURE\",\"track\"]""#),
        raw.replace(r#""locked":false"#, r#""locked":true"#),
    ] {
        fs::write(&pcb, extra).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    assert!(!dir.path().join("other").exists());
}

fn prefixed_id() -> String {
    let component = r#"{"type":"COMPONENT","id":"u","ticket":11}||{"locked":true,"footprintPrimitives":true}|
{"type":"ATTR","id":"ufp","ticket":12}||{"parentId":"u","key":"Footprint","value":"f"}|
{"type":"PAD_NET","id":"[\"PAD_NET\",\"u\",\"7\",\"land\"]","ticket":13}||{"padNet":"SIG"}|"#;
    let local = r#"{"type":"META","ticket":14}||{"name":"fixture"}|
{"type":"PAD","id":"land","ticket":15}||{"num":"7","centerX":1,"centerY":0}|"#;
    let prefix = r#"{"type":"DOCHEAD"}||{"docType":"FOOTPRINT""#;
    let board = BOARD
        .replacen(r#""id":"track""#, r#""id":"u7""#, 1)
        .replace(prefix, &format!("{component}\n{prefix}"));
    format!("{board}|\n{local}")
}

#[test]
fn component_prefix_with_distinct_local_ids_does_not_block_an_independent_line() {
    let (dir, mut req) = fixture();
    req["record_id"] = json!("u7");
    let raw = prefixed_id();
    let pcb = dir.path().join("input").join(PCB);
    fs::write(&pcb, &raw).unwrap();
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(result["change"]["record_id"], "u7");
    assert_eq!(result["change"]["after"]["width"], 8.25);
    assert_eq!(fs::read_to_string(pcb).unwrap(), raw);
}

#[test]
fn actual_composite_ids_or_unresolved_component_ownership_block_revision() {
    let (dir, mut req) = fixture();
    req["record_id"] = json!("u7");
    let raw = prefixed_id();
    let pcb = dir.path().join("input").join(PCB);
    let mapping = r#"{"type":"FOOTPRINT_NET","id":"[\"FOOTPRINT_NET\",\"u\",\"7\"]","ticket":16}||{"net":"SIG"}|"#;
    let start = r#"{"type":"PAD_NET""#;
    for linked in [
        raw.replace(r#""id":"track""#, r#""id":"7""#),
        raw.replace(r#"\"land\""#, r#"\"7\""#),
        raw.replace(start, &format!("{mapping}\n{start}")),
        raw.replace(
            r#""opaque":["#,
            r#""link":{"componentId":"u","primitiveId":"7"},"opaque":["#,
        ),
        raw.replace(r#""id":"other""#, r#""id":"[\"FUTURE\",\"u\",\"7\"]""#),
    ] {
        fs::write(&pcb, linked).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    for unclear in [
        raw.replace(r#""value":"f""#, r#""value":"missing""#),
        raw.replace(
            r#""footprintPrimitives":true"#,
            r#""footprintPrimitives":false"#,
        ),
        raw.replace(r#""key":"Footprint""#, r#""key":"Name""#),
    ] {
        fs::write(&pcb, unclear).unwrap();
        assert_eq!(preview(&req).unwrap_err(), target::OWNERSHIP);
    }
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn duplicate_target_headers_and_hidden_references_cannot_depend_on_record_order() {
    let (dir, req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    let line = BOARD
        .lines()
        .find(|s| s.contains(r#""ticket":5}"#))
        .unwrap();
    let extended = line.replace(r#""ticket":5"#, r#""ticket":5,"ownerId":"u""#);
    for pair in [format!("{line}\n{extended}"), format!("{extended}\n{line}")] {
        fs::write(&pcb, BOARD.replace(line, &pair)).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    let other = BOARD
        .lines()
        .find(|s| s.contains(r#""ticket":8}"#))
        .unwrap();
    let linked = other.replace(r#""ticket":8"#, r#""ticket":8,"parentId":"track""#);
    fs::write(&pcb, BOARD.replace(other, &format!("{other}\n{linked}"))).unwrap();
    assert_eq!(preview(&req).unwrap_err(), SCOPE);
    assert!(!dir.path().join("copy").exists());
    fs::write(&pcb, BOARD.replace(line, &format!("{line}\n{line}"))).unwrap();
    let output = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(output["verified"], true);
}

#[test]
fn nested_or_ambiguous_header_ids_and_split_header_references_block_revision() {
    let (dir, mut req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    for key in [
        r#"{"parentId":"track"}"#,
        r#"["FUTURE",{"links":{"track":1}}]"#,
        r#"["FUTURE",{"parentId":"track","parent\u0049d":"other"}]"#,
        r#"{"parentId":"track""#,
    ] {
        let raw = BOARD.replace(r#""id":"other""#, &format!(r#""id":{}"#, json!(key)));
        fs::write(&pcb, raw).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    req["record_id"] = json!("u7");
    for raw in [
        prefixed_id().replace(r#"\"7\",\"land\""#, r#"{\"parentId\":\"u7\"},\"land\""#),
        prefixed_id().replace(r#"\"land\""#, r#"\"\""#),
        prefixed_id().replace(
            r#""ticket":8"#,
            r#""ticket":8,"componentId":"u","primitiveId":"7""#,
        ),
        prefixed_id().replace(
            r#""id":"other""#,
            r#""id":"{\"componentId\":\"u\",\"localId\":\"7\"}""#,
        ),
    ] {
        fs::write(&pcb, raw).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    assert!(!dir.path().join("copy").exists());
}

#[test]
fn via_needs_inner_layer_state_when_geometry_or_the_physical_stack_mentions_it() {
    let (dir, mut req) = fixture();
    req["record_id"] = json!("v");
    req["change"] = json!({"kind":"via_size","net":"SIG","old_diameter_mil":20,"old_hole_mil":10,
        "new_diameter_mil":20,"new_hole_mil":12});
    let pcb = dir.path().join("input").join(PCB);
    let physical = r#"{"type":"LAYER_PHYS","id":"[\"LAYER_PHYS\",15]","ticket":18}||{"zIndex":2,"material":"copper","thickness":0.35}|"#;
    let track = r#"{"type":"LINE","id":"inner","ticket":19}||{"groupId":0,"locked":false,"layerId":15,"netName":"SIG","startX":0,"startY":2,"endX":16,"endY":2,"width":6}|"#;
    let layer = r#"{"type":"LAYER","id":"[\"LAYER\",15]","ticket":20}||{"layerType":"SIGNAL","use":1,"locked":0}|"#;
    let insert = |extra: &str| {
        let anchor = r#"{"type":"CANVAS""#;
        fs::write(&pcb, BOARD.replace(anchor, &format!("{extra}\n{anchor}"))).unwrap();
    };
    for evidence in [physical, track] {
        insert(evidence);
        assert_eq!(preview(&req).unwrap_err(), LAYER);
    }
    let complete = format!("{physical}\n{track}\n{layer}");
    insert(&complete.replace(r#""locked":0"#, r#""locked":1"#));
    assert_eq!(preview(&req).unwrap_err(), LAYER);
    assert!(!dir.path().join("copy").exists());
    insert(&complete);
    let output = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(output["change"]["after"], json!({"holeDiameter":12.0}));
}

#[test]
fn structural_field_names_are_not_links_but_opaque_keys_and_reference_values_are() {
    let (dir, mut req) = fixture();
    let pcb = dir.path().join("input").join(PCB);
    for id in ["x", "locked", "use", "unit"] {
        req["record_id"] = json!(id);
        let raw = BOARD.replacen(r#""id":"track""#, &format!(r#""id":"{id}""#), 1);
        fs::write(&pcb, &raw).unwrap();
        assert!(preview(&req).is_ok());
    }
    req["record_id"] = json!("x");
    let raw = BOARD.replacen(r#""id":"track""#, r#""id":"x""#, 1);
    for linked in [
        raw.replace(r#""opaque":["#, r#""refs":{"x":true},"opaque":["#),
        raw.replace(r#""opaque":["#, r#""x":1,"opaque":["#),
        raw.replace(r#""fontSize":16"#, r#""fontSize":16,"parentId":"x""#),
    ] {
        fs::write(&pcb, linked).unwrap();
        assert_eq!(preview(&req).unwrap_err(), SCOPE);
    }
    fs::write(&pcb, raw).unwrap();
    assert_eq!(
        apply(&preview(&req).unwrap()).unwrap()["change"]["record_id"],
        "x"
    );
}

#[test]
fn same_board_title_and_primitive_id_in_another_pcb_do_not_affect_the_target() {
    let (dir, req) = fixture();
    let source = dir.path().join("input");
    let other = "pcb/second.epcb2";
    let anchor = r#"{"type":"CANVAS""#;
    let first = BOARD.replace(
        anchor,
        &format!(
            "{}\n{anchor}",
            r#"{"type":"META","ticket":17}||{"title":"Shared"}|"#
        ),
    );
    let second = first
        .split_once(r#"{"type":"DOCHEAD"}||{"docType":"FOOTPRINT""#)
        .unwrap()
        .0
        .replace(r#""uuid":"b""#, r#""uuid":"b2""#)
        .replace(r#""opaque":["#, r#""parentId":"track","opaque":["#);
    fs::write(source.join(PCB), &first).unwrap();
    fs::write(source.join(other), &second).unwrap();
    let result = apply(&preview(&req).unwrap()).unwrap();
    assert_eq!(result["change"]["document_id"], "b");
    assert_eq!(result["change"]["file"], PCB);
    let output = dir.path().join("copy");
    assert_eq!(fs::read_to_string(source.join(PCB)).unwrap(), first);
    assert_eq!(fs::read_to_string(source.join(other)).unwrap(), second);
    assert_eq!(fs::read_to_string(output.join(other)).unwrap(), second);
    let copy = Project::read(&output).unwrap();
    for (doc, width) in [("b", 8.25), ("b2", 6.0)] {
        let row = copy
            .log
            .effective()
            .find(|r| r.document_id == doc && r.header["id"] == "track")
            .unwrap();
        assert_eq!(row.data["width"].as_f64(), Some(width));
    }
}

#[test]
fn equal_replacements_never_create_a_plan_or_destination() {
    let (dir, mut req) = fixture();
    req["change"]["new_width_mil"] = json!(6.0);
    assert_eq!(preview(&req).unwrap_err(), INVALID);
    req["record_id"] = json!("v");
    req["change"] = json!({"kind":"via_size","net":"SIG","old_diameter_mil":20,"old_hole_mil":10,
        "new_diameter_mil":20,"new_hole_mil":10});
    assert_eq!(preview(&req).unwrap_err(), INVALID);
    req["record_id"] = json!("mark");
    req["change"] = json!({"kind":"silk_text","layer_id":3,"old_text":"REV A","new_text":"REV A"});
    assert_eq!(preview(&req).unwrap_err(), INVALID);
    assert!(!dir.path().join("copy").exists());
}

fn board_batch() -> (TempDir, Value) {
    let (dir, single) = fixture();
    let input = dir.path().join("input");
    let other = BOARD
        .split_once(r#"{"type":"DOCHEAD"}||{"docType":"FOOTPRINT""#)
        .unwrap()
        .0
        .replace(r#""uuid":"b""#, r#""uuid":"b2""#);
    fs::write(input.join("pcb/second.epcb2"), other).unwrap();
    let request = json!({
        "path":input,"output_dir":single["output_dir"],
        "expected_source_sha256":Snapshot::read(&input).unwrap().sha256,
        "changes":[
            {"document_id":"b","record_id":"track","change":single["change"]},
            {"document_id":"b","record_id":"v","change":{"kind":"via_size","net":"SIG",
                "old_diameter_mil":20,"old_hole_mil":10,"new_diameter_mil":24,"new_hole_mil":10}},
            {"document_id":"b","record_id":"mark","change":{"kind":"silk_text","layer_id":3,
                "old_text":"REV A","new_text":"版本||B"}},
            {"document_id":"b2","record_id":"track","change":{"kind":"line_width","layer_id":1,
                "net":"SIG","old_width_mil":6,"new_width_mil":9}}
        ]
    });
    (dir, request)
}

async fn batch_preview(request: &Value) -> Outcome {
    serde_json::from_value::<batch::Request>(request.clone())
        .unwrap()
        .run()
        .await
}
async fn batch_apply(plan: &Value) -> Outcome {
    serde_json::from_value::<batch::Apply>(json!({
        "request":plan["request"], "plan_id":plan["plan_id"]
    }))
    .unwrap()
    .run()
    .await
}

#[tokio::test]
async fn board_batch_rereads_all_targets_across_boards_and_preserves_history() {
    let (dir, request) = board_batch();
    let input = dir.path().join("input");
    let output = dir.path().join("copy");
    let plan = batch_preview(&request).await.unwrap();
    assert_eq!(plan["applied"], false);
    assert_eq!(plan["source_sha256"], request["expected_source_sha256"]);
    assert_eq!(plan["change_count"], 4);
    for (i, change) in plan["changes"].as_array().unwrap().iter().enumerate() {
        assert_eq!(change["new_ticket"], 17 + i);
        assert_eq!(change["document_id"], request["changes"][i]["document_id"]);
        assert_eq!(change["record_id"], request["changes"][i]["record_id"]);
    }
    assert!(!output.exists());
    let result = batch_apply(&plan).await.unwrap();
    assert_eq!(result["verified"], true);
    assert_eq!(result["changes"], plan["changes"]);
    assert_eq!(result["output_sha256"], plan["expected_output_sha256"]);
    assert_eq!(
        plan["source_sha256"],
        Snapshot::read(&input).unwrap().sha256
    );
    assert_eq!(
        fs::read_to_string(output.join("sch/S/A.esch2")).unwrap(),
        SCH
    );
    let raw = fs::read_to_string(output.join(PCB)).unwrap();
    assert!(raw.starts_with(BOARD));
    assert!(raw[BOARD.len()..].contains(r#""holeDiameter":10.000"#));
    let copy = Project::read(&output).unwrap();
    let data = |doc: &str, id: &str| {
        copy.log
            .effective()
            .find(|r| r.document_id == doc && r.header["id"] == id)
            .unwrap()
            .data
            .clone()
    };
    for (doc, width) in [("b", 8.25), ("b2", 9.0), ("f", 6.0)] {
        assert_eq!(data(doc, "track")["width"].as_f64(), Some(width));
    }
    assert_eq!(data("b", "v")["viaDiameter"].as_f64(), Some(24.0));
    assert_eq!(data("b", "mark")["text"], "版本||B");
    assert_eq!(data("b2", "mark")["text"], "REV A");
    assert_eq!(
        batch_apply(&plan).await.unwrap_err(),
        crate::outputs::EXISTS
    );
}

#[tokio::test]
async fn board_batch_rejects_repeated_targets_stale_values_and_changed_order_or_source() {
    let (dir, mut request) = board_batch();
    for id in ["b", "B", "b "] {
        let mut duplicate = request.clone();
        duplicate["changes"][3]["document_id"] = json!(id);
        duplicate["changes"][3]["change"]["old_width_mil"] = json!(8.25);
        assert_eq!(
            batch_preview(&duplicate).await.unwrap_err().code,
            "invalid_args"
        );
    }
    let mut wrong = request.clone();
    wrong["changes"][3]["change"]["old_width_mil"] = json!(7);
    assert_eq!(batch_preview(&wrong).await.unwrap_err(), MISMATCH);
    let plan = batch_preview(&request).await.unwrap();
    let mut swapped = plan.clone();
    swapped["request"]["changes"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    assert_eq!(batch_apply(&swapped).await.unwrap_err(), edit::STALE);
    let mut stripped = plan.clone();
    stripped["request"]
        .as_object_mut()
        .unwrap()
        .remove("expected_source_sha256");
    assert_eq!(batch_apply(&stripped).await.unwrap_err(), edit::STALE);
    let other = dir.path().join("input/pcb/second.epcb2");
    let locked = fs::read_to_string(&other)
        .unwrap()
        .replace(r#""locked":0"#, r#""locked":1"#);
    fs::write(&other, locked).unwrap();
    assert_eq!(batch_apply(&plan).await.unwrap_err().code, "stale_source");
    assert_eq!(
        batch_preview(&request).await.unwrap_err().code,
        "stale_source"
    );
    request
        .as_object_mut()
        .unwrap()
        .remove("expected_source_sha256");
    assert_eq!(batch_preview(&request).await.unwrap_err(), LAYER);
    for bad in [Value::Null, json!("A".repeat(64))] {
        request["expected_source_sha256"] = bad;
        assert!(serde_json::from_value::<batch::Request>(request.clone()).is_err());
    }
    assert!(!dir.path().join("copy").exists());
}

#[tokio::test]
async fn board_batch_reserves_ticket_space_for_every_revision() {
    let (dir, mut request) = board_batch();
    request
        .as_object_mut()
        .unwrap()
        .remove("expected_source_sha256");
    let page = dir.path().join("input/sch/S/A.esch2");
    fs::write(&page, SCH.replace("16", "9007199254740988")).unwrap();
    assert_eq!(batch_preview(&request).await.unwrap_err(), SCOPE);
    request["changes"].as_array_mut().unwrap().pop();
    let plan = batch_preview(&request).await.unwrap();
    assert_eq!(plan["changes"][2]["new_ticket"], 9_007_199_254_740_991_u64);
    assert!(plan["request"].get("expected_source_sha256").is_none());
    fs::write(&page, SCH).unwrap();
    assert_eq!(batch_apply(&plan).await.unwrap_err(), edit::STALE);
    assert!(!dir.path().join("copy").exists());
}
