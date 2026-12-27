use super::*;
fn obs(pcb: bool, parts: Value) -> Observation {
    serde_json::from_value(
        json!({"scope":if pcb{"active_pcb_pads_and_placements"}else{"project_or_parent_netlist"},
        "omitted":0,"parts":parts,"detached":[],"native_digest":"a".repeat(64),
        "pads_part_table":pcb.then_some(true),"opaque_part_entries":0}),
    )
    .unwrap()
}
fn part(r: &str, u: Option<&str>, pins: Value) -> Value {
    json!({"designator":r,"unique_id":u,"identity_conflict":false,"pins_known":true,"pins":pins})
}
fn fixture() -> (Observation, Observation) {
    let mut s = obs(false, json!([part("C12", Some("sch-uid"), json!([]))]));
    s.parts[0].uid_in_netlist = Some(true);
    let mut b = obs(true, json!([part("C7", Some("sch-uid"), json!([]))]));
    b.parts[0].source_reference_agrees = Some(true);
    (s, b)
}

#[test]
fn change_handoff_rechecks_the_full_inventories_even_when_the_conflict_was_filtered_out() {
    let (mut s, mut b) = fixture();
    let mut page = json!({"items":[{"kind":"component","category":"candidate","status":"reference_change_candidate",
        "schematic_unique_id":"sch-uid","pcb_unique_id":"sch-uid","schematic_designator":"C12","pcb_designator":"C7",
        "evidence":{"matched_by":"unique_id","pcb_source_reference_agrees":true}},
        {"kind":"terminal","status":"pin_net_change_candidate","evidence":{}}]});
    handoff(&mut page, &s, &b);
    let candidate = &page["items"][0]["evidence"]["eco"];
    assert_eq!(candidate["eligible"], true);
    assert_eq!(
        candidate["change"],
        json!({"kind":"rename_designator","unique_id":"sch-uid","from":"C7","to":"C12"})
    );
    assert!(page["items"][1]["evidence"].get("eco").is_none());

    b.parts
        .push(serde_json::from_value(part("c12", Some("other"), json!([]))).unwrap());
    handoff(&mut page, &s, &b);
    assert_eq!(page["items"][0]["evidence"]["eco"]["eligible"], false);
    assert!(page["items"][0]["evidence"]["eco"]["change"].is_null());
    b.parts.pop();
    s.parts
        .push(serde_json::from_value(part("C7", Some("cross"), json!([]))).unwrap());
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_err());
}

#[test]
fn no_inferred_uid_case_only_name_or_opaque_board_assignment() {
    let (mut s, mut b) = fixture();
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_ok());
    s.scope = Scope::LoadedParentUidSubset;
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_ok());
    for pair in [
        ("C7", "c7"),
        ("C?", "C7"),
        ("C2", "C4.1"),
        ("C9", "X1 "),
        ("R0", "=D4"),
        ("U1", "U*"),
    ] {
        assert!(!eligibility::allowed("device", pair.0, pair.1));
    }
    s.parts[0].uid_in_netlist = Some(false);
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_err());
    s.parts[0].uid_in_netlist = Some(true);
    s.omitted = 1;
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_err());
    s.omitted = 0;
    b.parts[0].pins.push(
        serde_json::from_value(json!({"kind":"physical_pad","number":"1","net":"GND"})).unwrap(),
    );
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_err());
    b.parts[0].pins.clear();
    b.parts
        .push(serde_json::from_value(part("R3", Some("sch-uid"), json!([]))).unwrap());
    assert!(eligibility::check(&s, &b, "sch-uid", "C7", "C12").is_err());
}

fn source(reference: &str) -> String {
    [
        r#"{"type":"DOCHEAD","id":"root"}||{"docType":"PCB","uuid":"p","client":"V"}|"#.to_string(),
        r#"{"type":"COMPONENT","id":"c"}||{"attrs":{"Unique ID":"uid"},"locked":false,"x":1.25}|"#.to_string(),
        format!(r#"{{"type":"ATTR","id":"ref"}}||{{"key":"Designator","parentId":"c","locked":false,"value":"{reference}"}}|"#),
        r#"{"type":"LINE","id":"wire"}||{"x":0.00000000000000000000000012345,"tag":"||"}|"#.to_string()
    ].join("\r\n")
}

#[test]
fn readback_and_live_observation_do_not_widen_the_expected_source_edit() {
    let raw = source("C7");
    let hit = json!({"component_id":"c","attribute_id":"ref"});
    let bound = |s: &str| evidence::bind(s, "p", &hit, "uid", "C7", "C12");
    let cap = bound(&raw).unwrap();
    for near in [
        raw.replace("\"locked\":false", "\"locked\":true"),
        raw.replace("\"uid\"", "\"other\""),
        raw.replace("\"parentId\":\"c\"", "\"parentId\":\"z\""),
        raw.replace(
            "\"value\":\"C7\"",
            "\"value\":\"C7\",\"v\\u0061lue\":\"C7\"",
        ),
        raw.replace("\"Designator\"", "\"Comment\""),
        raw.replace("\"id\":\"ref\"", "\"id\":\"new\""),
        format!("{raw}\n{}", raw.lines().nth(2).unwrap()),
    ] {
        assert!(bound(&near).is_none());
    }
    let intent = json!({"operation":evidence::OP,"document_type":"pcb","save":false,"pcb_id":"p",
        "revision":document_revision(&raw,"p","PCB").unwrap(),"eco_manifest":cap});
    let applied = source("C12");
    let live = document_revision(&applied, "p", "PCB").unwrap();
    assert_eq!(cap["expected_revision"], live);
    let seen =
        |s: &str| evidence::observe(&intent, &raw, &document_revision(s, "p", "PCB").unwrap());
    assert_eq!(
        seen(&applied)["relation"],
        "matches_requested_designator_only"
    );
    assert_eq!(seen(&raw)["relation"], "matches_original");
    for other in [
        applied.replace("12345", "12346"),
        applied.replace("1.25", "1.26"),
        applied.replace("C12", "C16"),
        applied.replace("\"uid\"", "\"renamed\""),
    ] {
        assert_eq!(seen(&other)["relation"], "other_or_additional_edits");
    }
    let result = json!({"primitive_id":"c","saved":false,"phase":"complete","designator_verified":true,
        "other_records_unchanged":true,"accepted":true,"applied":true,"after_revision":live});
    assert!(evidence::confirmed(&intent, &result));
    for field in [
        "accepted",
        "designator_verified",
        "other_records_unchanged",
        "applied",
        "phase",
        "primitive_id",
        "after_revision",
    ] {
        let mut corrupt = result.clone();
        corrupt[field] = Value::Null;
        assert!(!evidence::confirmed(&intent, &corrupt));
    }
}

#[test]
fn same_request_round_trips_without_enabling_save_import_or_implicit_confirmation() {
    let request = json!({"project":"demo","project_id":"proj","board_id":"b","pcb_id":"pcb","window_id":"d".repeat(64),
        "capture_id":format!("net-1-{}","e".repeat(64)),
        "change":{"kind":"rename_designator","unique_id":"uid","from":"X1","to":"X27"}});
    let read: EcoPreview = serde_json::from_value(request.clone()).unwrap();
    assert!(read.validate().is_ok());
    let payload = json!({"request":read,"plan_id":format!("1-{}","d".repeat(64))});
    let write: EcoApply = serde_json::from_value(payload.clone()).unwrap();
    assert_eq!(write.request.board.window_id, read.board.window_id);
    assert_eq!(payload["request"]["save"], false);
    for key in ["force", "import_all", "path", "plan_id"] {
        let mut wrong = request.clone();
        wrong[key] = json!(true);
        assert!(serde_json::from_value::<EcoPreview>(wrong).is_err());
    }
    let mut save = request;
    save["save"] = json!(true);
    assert!(
        serde_json::from_value::<EcoPreview>(save)
            .unwrap()
            .validate()
            .is_err()
    );
}
