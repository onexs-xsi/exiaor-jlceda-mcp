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
