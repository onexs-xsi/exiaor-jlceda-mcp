use super::*;
use std::fs;
use tempfile::TempDir;

const BASE: &str = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"b","client":"c"}|
{"type":"META","ticket":1}||{"title":"board"}|
{"type":"LAYER","id":"[\"LAYER\",1]","ticket":2}||{"layerType":"TOP","layerName":"front","use":1}|
{"type":"LAYER","id":"[\"LAYER\",11]","ticket":3}||{"layerId":11,"layerType":"OUTLINE","layerName":"outline"}|
{"type":"LAYER_PHYS","id":"[\"LAYER_PHYS\",1]","ticket":4}||{"zIndex":9,"material":"copper","thickness":0.35}|
{"type":"BOARD","id":"BOARD","ticket":5}||{"path":[[0,0,"L",100,0,100,200,0,200]]}|"#;
const INSTANCE: &str = r#"{"type":"COMPONENT","id":"u","ticket":6}||{"layerId":1,"x":1000,"y":500,"angle":90}|
{"type":"ATTR","id":"ua","ticket":7}||{"parentId":"u","key":"Designator","value":"U8"}|
{"type":"ATTR","id":"ub","ticket":8}||{"parentId":"u","key":"Device","value":"dev"}|
{"type":"ATTR","id":"uc","ticket":9}||{"parentId":"u","key":"Footprint","value":"fp"}|
{"type":"PAD_NET","id":"[\"PAD_NET\",\"u\",\"01\",\"p\"]","ticket":10}||{"padNet":"PWR"}|
{"type":"FOOTPRINT_NET","id":"[\"FOOTPRINT_NET\",\"u\",\"f\"]","ticket":11}||{"net":"PWR"}|
{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"dev"}|
{"type":"DOCHEAD"}||{"docType":"FOOTPRINT","uuid":"fp"}|
{"type":"PAD","id":"p","ticket":12}||{"num":"01","centerX":5,"centerY":9,"netName":"LOCAL"}|
{"type":"FILL","id":"f","ticket":13}||{"netName":"LOCAL"}|"#;

fn fixture(extra: &str) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("pcb")).unwrap();
    fs::write(dir.path().join("sample.eprj3"), r#"{"format":"folder"}"#).unwrap();
    fs::write(
        dir.path().join("pcb/layout.epcb2"),
        format!("{BASE}\n{extra}"),
    )
    .unwrap();
    dir
}
fn query(dir: &TempDir, mut args: Value) -> Outcome {
    args["path"] = json!(dir.path());
    serde_json::from_value::<Inspect>(args).unwrap().read()
}
fn has_issue(result: &Value, reason: &str) -> bool {
    result["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["reason"] == reason)
}

#[test]
fn outline_candidates_and_stack_order_stay_separate_from_routing() {
    let dir = fixture(
        r#"{"type":"ARC","id":"edge","ticket":6}||{"layerId":11,"startX":0,"startY":0,"endX":4,"endY":6,"angle":30,"width":1}|
{"type":"POLY","id":"shape","ticket":7}||{"layerId":1,"polyType":"BOARD_OUTLINE","path":["CIRCLE",1,2,4]}|
{"type":"LINE","id":"trace","ticket":8}||{"layerId":1,"startX":0,"startY":0,"endX":10,"endY":0,"width":7,"netName":"S"}|"#,
    );
    let out = query(&dir, json!({"view":"outlines"})).unwrap();
    assert_eq!(out["total"], 3);
    assert_eq!(out["items"][0]["path_tokens"], 9);
    assert_eq!(out["items"][1]["evidence"], "outline_layer_candidate");
    assert_eq!(out["items"][2]["evidence"], "explicit_outline_polygon");
    let layers = query(
        &dir,
        json!({"view":"layers","layer_id":1,"offset":1,"limit":1}),
    )
    .unwrap();
    assert_eq!(layers["total"], 2);
    assert_eq!(layers["items"][0]["stack_index"], 9);
    assert_eq!(layers["items"][0]["thickness_raw"], 0.35);
    assert_eq!(layers["units"]["thickness_raw"], "0.1 mm");
    let tracks = query(&dir, json!({"view":"tracks","layer_id":1,"net":"S"})).unwrap();
    assert_eq!(tracks["total"], 1);
    assert_eq!(tracks["items"][0]["id"], "trace");
}

#[test]
fn mapped_local_pads_are_not_counted_as_board_pads_or_projected() {
    let dir = fixture(INSTANCE);
    let placements = query(&dir, json!({"view":"components"})).unwrap();
    assert_eq!(placements["items"][0]["designator"], "U8");
    assert_eq!(placements["items"][0]["footprint_resolved"], true);
    assert_eq!(query(&dir, json!({"view":"pads"})).unwrap()["total"], 0);
    let nets = query(&dir, json!({"view":"nets"})).unwrap();
    assert_eq!(nets["total"], 1);
    assert_eq!(nets["items"][0]["net"], "PWR");
    assert_eq!(nets["items"][0]["mappings"], 2);
    let mappings = query(&dir, json!({"view":"mappings","limit":1})).unwrap();
    assert_eq!(mappings["next_offset"], 1);
    assert_eq!(mappings["items"][0]["local_source"]["id"], "p");
    assert_eq!(mappings["items"][0]["pad_number"], "01");
    assert!(mappings["items"][0].get("center").is_none());
    assert_eq!(query(&dir, json!({"view":"issues"})).unwrap()["total"], 0);
}

#[test]
fn model_ids_are_board_local_and_independent_of_transform_syntax() {
    let first = model_rows(
        json!({"3D Model":"mesh_A","3D Model Transform":"1,2,3,4,5,6,7,8,9"}),
        json!({"3D Model":"mesh_B","3D Model Transform":"v2:opaque"}),
    );
    let next = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"other"}|
{"type":"COMPONENT","id":"u","ticket":6}||{"attrs":{"3D Model":"discarded"}}|
{"type":"COMPONENT","id":"u","ticket":9}||{"attrs":{"3D Model":"mesh_B","3D Model Transform":"1,2,NaN,4,5,6,7,8,9"}}|
{"type":"ATTR","id":"ub","ticket":8}||{"parentId":"u","key":"Device","value":"dev"}|"#;
    let dir = fixture(&format!("{first}\n{next}"));
    let path = dir.path().join("pcb/layout.epcb2");
    let original = fs::read(&path).unwrap();
    let page = query(&dir, json!({"view":"components","limit":1})).unwrap();
    assert_eq!(page["total"], 2);
    assert_eq!(page["next_offset"], 1);
    let evidence = &page["items"][0]["model_evidence"];
    assert_eq!(evidence["instance"]["source"]["document_id"], "b");
    assert_eq!(evidence["device"]["source"]["document_id"], "dev");
    assert_eq!(evidence["instance"]["model_id"], "mesh_A");
    assert_eq!(evidence["device"]["model_id"], "mesh_B");
    assert_eq!(evidence["instance"]["transform_format"], "nine_numbers");
    assert_eq!(evidence["device"]["transform_format"], "unsupported_matrix");
    assert_eq!(evidence["reference_comparison"], "different_id");
    assert_eq!(evidence["geometry_checked"], false);
    assert!(!page.to_string().contains("opaque"));
    let page = query(&dir, json!({"view":"components","document_id":"other"})).unwrap();
    let evidence = &page["items"][0]["model_evidence"];
    assert_eq!(evidence["instance"]["source"]["document_id"], "other");
    assert_eq!(evidence["instance"]["transform_format"], "invalid");
    assert_eq!(evidence["reference_comparison"], "same_id");
    assert_eq!(evidence["model_loaded"], false);
    assert_eq!(evidence["assembly_checked"], false);
    assert!(!page.to_string().contains("discarded"));
    assert_eq!(fs::read(path).unwrap(), original);
}

const DEVICE_HEAD: &str = r#"{"type":"DOCHEAD"}||{"docType":"DEVICE","uuid":"dev"}|"#;
fn model_rows(instance: Value, device: Value) -> String {
    let meta = json!({"type":"META","ticket":1});
    let data = json!({"attributes":device});
    INSTANCE
        .replace(
            r#""angle":90"#,
            &format!(r#""angle":90,"attrs":{instance}"#),
        )
        .replace(DEVICE_HEAD, &format!("{DEVICE_HEAD}\n{meta}||{data}|"))
}

fn evidence(rows: &str) -> Value {
    let dir = fixture(rows);
    let result = query(&dir, json!({"view":"components"})).unwrap();
    result["items"][0]["model_evidence"].clone()
}

#[test]
fn ambiguous_or_deleted_model_sources_do_not_supply_a_comparison() {
    let rows = model_rows(json!({"3D Model":"same"}), json!({"3D Model":"same"}));
    let attr = r#"{"type":"ATTR","id":"second","ticket":17}||{"parentId":"u","key":"Device","value":"dev"}|"#;
    let add = |v: &str| rows.replace(DEVICE_HEAD, &format!("{v}\n{DEVICE_HEAD}"));
    let meta = r#"{"type":"META","ticket":1}||{"attributes":{"3D Model":"other"}}|"#;
    let insert = |v: &str| rows.replace(DEVICE_HEAD, &format!("{DEVICE_HEAD}\n{v}"));
    for (raw, reason) in [
        (add(attr), "ambiguous_or_invalid_device_reference"),
        (insert(meta), "conflict"),
        (
            insert(&meta.replace(r#""ticket":1"#, r#""ticket":1,"id":"extra""#)),
            "ambiguous_metadata",
        ),
        (
            insert(r#"{"type":"DELETE_DOC","ticket":20}||{"isDelete":true}|"#),
            "deleted",
        ),
    ] {
        let model = evidence(&raw);
        assert_eq!(model["device"]["status"], reason);
        assert_eq!(model["device"]["model_status"], "unavailable");
        assert_eq!(model["instance"]["model_id"], "same");
        assert_eq!(model["reference_comparison"], "unavailable");
    }
    let model = evidence(&add(&attr.replace("Device", "3D Model")));
    assert_eq!(model["instance"]["status"], "separate_model_attributes");
    assert_eq!(model["device"]["model_id"], "same");
    assert_eq!(model["reference_comparison"], "unavailable");
}

#[test]
fn placement_model_fields_omit_paths_payloads_and_one_sided_matches() {
    for (reference, expected) in [
        (json!("folder/hidden.step"), "value_omitted"),
        (json!("/fixtures/hidden.step"), "value_omitted"),
        (
            json!("data:application/octet-stream,hidden"),
            "value_omitted",
        ),
        (json!("hidden".repeat(1000)), "value_omitted"),
        (json!({"nested":"hidden"}), "invalid"),
        (Value::Null, "absent"),
    ] {
        let row = json!({"3D Model":reference,"3D Model Title":"hidden","3D Model Transform":"hidden".repeat(1000)});
        let model = evidence(&model_rows(row.clone(), row));
        for side in ["device", "instance"] {
            assert_eq!(model[side]["model_status"], expected);
            assert!(model[side]["model_id"].is_null());
            assert_eq!(model[side]["transform_format"], "value_omitted");
        }
        assert_eq!(model["reference_comparison"], "unavailable");
        assert!(!model.to_string().contains("hidden"));
    }
    let model = evidence(&model_rows(json!({}), json!({"3D Model":"mesh"})));
    assert_eq!(model["instance"]["model_status"], "absent");
    assert_eq!(model["device"]["model_status"], "declared");
    assert_eq!(model["reference_comparison"], "unavailable");
}

#[test]
fn settings_and_geometry_share_names_only_within_each_pcb() {
    let dir = fixture(
        r#"{"type":"NET","id":"[\"NET\",\"供||电\"]","ticket":6}||{"netType":null}|
{"type":"PAD","id":"p","ticket":7}||{"layerId":1,"centerX":1,"centerY":2,"num":"8","defaultPad":{"padType":"RECT","width":15,"height":22},"netName":"供||电"}|
{"type":"VIA","id":"v","ticket":8}||{"centerX":4,"centerY":6,"viaDiameter":10,"holeDiameter":5,"netName":"old"}|
{"type":"VIA","id":"v","ticket":9}||{"centerX":4,"centerY":6,"viaDiameter":12,"holeDiameter":5,"netName":"供||电"}|
{"type":"VIA","id":"gone","ticket":10}||{"netName":"removed"}|
{"type":"VIA","id":"gone","ticket":11}|||
{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"other"}|
{"type":"NET","id":"[\"NET\",\"供||电\"]","ticket":1}||{}|"#,
    );
    let n = query(&dir, json!({"view":"nets","net":"供||电"})).unwrap();
    assert_eq!(n["total"], 2);
    assert_eq!(n["items"][0]["pads"], 1);
    assert_eq!(n["items"][0]["vias"], 1);
    assert_eq!(n["items"][0]["settings"], 1);
    assert_eq!(n["items"][1]["vias"], 0);
    let via = query(&dir, json!({"view":"vias","document_id":"b"})).unwrap();
    assert_eq!(via["total"], 1);
    assert_eq!(via["items"][0]["diameter"], 12);
    assert_eq!(via["items"][0]["center"], json!([4, 6]));
    let pads = query(&dir, json!({"view":"pads","document_id":"b"})).unwrap();
    assert_eq!(pads["items"][0]["width"], 15);
    assert!(query(&dir, json!({"view":"vias","layer_id":1})).is_err());
    assert!(query(&dir, json!({"document_id":"missing"})).is_err());
}

#[test]
fn incomplete_links_and_nonrouting_graphics_stay_visible() {
    let dir = fixture(
        r#"{"type":"COMPONENT","id":"c","ticket":6}||{"layerId":1,"angle":0,"x":1,"y":2}|
{"type":"PAD_NET","id":"[\"PAD_NET\",\"missing\",\"2\",\"\"]","ticket":7}||{"padNet":"GND"}|
{"type":"LAYER","id":"[\"LAYER\",3]","ticket":8}||{"layerType":"TOP_SILK","layerName":"silk"}|
{"type":"LINE","id":"art","ticket":9}||{"layerId":3,"netName":"ignored"}|
{"type":"FUTURE","id":"x","ticket":10}||{"value":"opaque"}|
{"type":"NET","id":"bad","ticket":11}||{}|"#,
    );
    let issues = query(&dir, json!({"view":"issues"})).unwrap();
    for reason in [
        "unresolved_device",
        "unresolved_footprint",
        "unresolved_mapping_component",
        "invalid_net_key",
    ] {
        assert!(has_issue(&issues, reason));
    }
    let unknown = query(&dir, json!({"view":"unknown"})).unwrap();
    assert_eq!(unknown["total"], 2);
    assert_eq!(unknown["items"][0]["id"], "art");
    assert!(!unknown.to_string().contains("opaque"));
    assert_eq!(query(&dir, json!({"view":"tracks"})).unwrap()["total"], 0);
}

#[test]
fn conflicting_pages_and_mismatched_local_numbers_cannot_look_resolved() {
    let dir = fixture(
        r#"{"type":"VIA","id":"v","ticket":9}||{"centerX":1}|
{"type":"VIA","id":"v","ticket":9}||{"centerX":2}|"#,
    );
    let result = query(&dir, json!({})).unwrap();
    assert_eq!(result["items"][0]["skipped"], true);
    assert_eq!(query(&dir, json!({"view":"layers"})).unwrap()["total"], 0);
    let dir = fixture(&INSTANCE.replace(r#""num":"01""#, r#""num":"1""#));
    assert!(has_issue(
        &query(&dir, json!({"view":"issues"})).unwrap(),
        "pad_identity_mismatch"
    ));
}

fn mapped_pad(key: Value, local_number: Value, extra: &str) -> Value {
    let mapping = json!({"type":"PAD_NET","ticket":10,"id":key.to_string()});
    let rows = INSTANCE
        .lines()
        .map(|line| {
            if line.starts_with(r#"{"type":"PAD_NET""#) {
                format!(r#"{mapping}||{{"padNet":"PWR"}}|"#)
            } else if line.starts_with(r#"{"type":"PAD""#) {
                line.replace(r#""num":"01""#, &format!(r#""num":{local_number}"#))
            } else {
                line.to_owned()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let dir = fixture(&format!("{rows}\n{extra}"));
    let result = query(&dir, json!({"view":"mappings"})).unwrap();
    result["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["type"] == "PAD_NET")
        .unwrap()
        .clone()
}

#[test]
fn mapping_normalizes_only_integer_pad_numbers_and_still_requires_the_exact_local_id() {
    for (mapping, local, status, shown) in [
        (json!(1), json!("1"), "local_id_match", json!("1")),
        (json!("1"), json!(1), "local_id_match", json!("1")),
        (json!(1), json!(1), "local_id_match", json!("1")),
        (json!(0), json!("0"), "local_id_match", json!("0")),
        (json!("01"), json!(1), "pad_identity_mismatch", json!("01")),
        (json!(1), json!("01"), "pad_identity_mismatch", json!("1")),
        (
            json!(" 1 "),
            json!(1),
            "pad_identity_mismatch",
            json!(" 1 "),
        ),
        (
            json!("甲-01"),
            json!("甲-01"),
            "local_id_match",
            json!("甲-01"),
        ),
        (json!(""), json!(""), "invalid_mapping_key", Value::Null),
        (
            json!(false),
            json!(false),
            "invalid_mapping_key",
            Value::Null,
        ),
        (json!({"n":1}), json!(1), "invalid_mapping_key", Value::Null),
        (json!(1), json!([1]), "pad_identity_mismatch", json!("1")),
        (json!(1.0), json!("1"), "invalid_mapping_key", Value::Null),
        (
            json!("x".repeat(513)),
            json!("x".repeat(513)),
            "invalid_mapping_key",
            Value::Null,
        ),
    ] {
        let row = mapped_pad(json!(["PAD_NET", "u", mapping, "p"]), local, "");
        assert_eq!(row["status"], status);
        assert_eq!(row["pad_number"], shown);
        assert_eq!(row["local_source"].is_object(), status == "local_id_match");
    }
    for (key, status) in [
        (json!(["PAD_NET", 1, 1, "p"]), "invalid_mapping_key"),
        (json!(["PAD_NET", "u", 1, 1]), "missing_local_id"),
        (
            json!(["PAD_NET", "u", 1, "absent"]),
            "missing_or_ambiguous_local_primitive",
        ),
        (json!(["PAD_NET", "u", 1, "f"]), "pad_identity_mismatch"),
    ] {
        assert_eq!(mapped_pad(key, json!(1), "")["status"], status);
    }
    let key = json!(["PAD_NET", "u", 1, "p"]);
    let duplicate = r#"{"type":"PAD","id":"p2","ticket":14}||{"num":"1"}|"#;
    assert_eq!(
        mapped_pad(key.clone(), json!(1), duplicate)["local_source"]["id"],
        "p"
    );
    let ambiguous = r#"{"type":"FILL","id":"p","ticket":14}||{}|"#;
    let row = mapped_pad(key, json!(1), ambiguous);
    assert_eq!(row["status"], "missing_or_ambiguous_local_primitive");
    assert!(row.get("local_source").is_none());
}

#[test]
fn direct_pad_numbers_report_exact_text_and_distinguish_missing_from_unsupported_values() {
    let too_large = serde_json::from_str::<Value>("18446744073709551616").unwrap();
    let samples = [
        (json!(1), json!("1"), "present"),
        (json!("01"), json!("01"), "present"),
        (json!(" A-1 "), json!(" A-1 "), "present"),
        (json!(""), Value::Null, "missing"),
        (Value::Null, Value::Null, "missing"),
        (json!("  "), Value::Null, "missing"),
        (json!(u64::MAX), json!(u64::MAX.to_string()), "present"),
        (json!(i64::MIN), json!(i64::MIN.to_string()), "present"),
        (json!(1.5), Value::Null, "invalid"),
        (too_large, Value::Null, "invalid"),
        (json!(["1"]), Value::Null, "invalid"),
        (json!(true), Value::Null, "invalid"),
        (json!("x".repeat(513)), Value::Null, "invalid"),
    ];
    let rows = samples
        .iter()
        .enumerate()
        .map(|(i, (input, _, _))| {
            let head = json!({"type":"PAD","id":format!("p{i}"),"ticket":i+6});
            let data = json!({"num":input,"centerX":1,"centerY":2,"layerId":1,"netName":"SIG",
            "defaultPad":{"padType":"RECT","width":3,"height":4}});
            format!("{head}||{data}|")
        })
        .collect::<Vec<_>>()
        .join("\n");
    let dir = fixture(&rows);
    let result = query(&dir, json!({"view":"pads","limit":32})).unwrap();
    assert_eq!(result["total"], samples.len());
    for (i, (_, shown, status)) in samples.iter().enumerate() {
        let id = format!("p{i}");
        let row = result["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id.as_str())
            .unwrap();
        assert_eq!(&row["number"], shown);
        assert_eq!(row["number_status"], *status);
        assert_eq!(row["center"], json!([1, 2]));
        assert_eq!(row["net"], "SIG");
    }
}

#[test]
fn profile_only_entries_are_not_live_boards() {
    let dir = fixture("");
    fs::write(
        dir.path().join("sample.eprj3"),
        r#"{"format":"folder","profile":{"pcbs":{"absent":{"title":"missing"}}}}"#,
    )
    .unwrap();
    let result = query(&dir, json!({"view":"issues"})).unwrap();
    assert!(has_issue(&result, "unresolved_profile_pcb"));
    assert_eq!(result["summary"]["boards"], 1);
    assert_eq!(result["summary"]["vias"], 0);
}
