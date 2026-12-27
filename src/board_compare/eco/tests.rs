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
fn a_filtered_pin_candidate_explains_a_pending_rename_without_authorizing_either_edit() {
    let (mut s, mut b) = fixture();
    for (p, library) in [(&mut s.parts[0], "source"), (&mut b.parts[0], "project")] {
        p.footprint =
            Some(serde_json::from_value(json!({"library_id":library,"id":"pkg"})).unwrap());
    }
    for (number, net) in [("01", "P"), ("1", "P"), ("2", "Q")] {
        b.parts[0].pins.extend(
            serde_json::from_value::<Vec<Pin>>(json!([
                {"kind":"physical_pad","number":number,"net":net,
                 "source_assignment":{"status":"agrees","number":number,"net":net}},
                {"kind":"pads_terminal","number":number,"net":net}
            ]))
            .unwrap(),
        );
        s.parts[0].pins.push(
            serde_json::from_value(json!({
                "kind":"schematic_pin","number":number,"net":if number=="01"{"Q"}else{net}
            }))
            .unwrap(),
        );
    }
    let query: Compare = serde_json::from_value(json!({"project":"Demo","project_id":"p",
        "board_id":"b","pcb_id":"pcb","capture_id":"token","view":"changes","limit":1,
        "change_status":"pin_net_change_candidate"}))
    .unwrap();
    let raw = changes::render(&s, &b, &query);
    assert_eq!(raw["total"], 1);
    let mut page = raw.clone();
    handoff(&mut page, &s, &b);
    assert_eq!(
        page["items"][0]["evidence"]["eco"],
        json!({
            "eligible":false,"reason":"designator_change_pending","change":null,"requires_preview":true
        })
    );
    let mut incomplete = raw.clone();
    incomplete["items"][0]["evidence"]["pad_assignment"]["number"] = json!("1");
    handoff(&mut incomplete, &s, &b);
    assert!(incomplete["items"][0]["evidence"].get("eco").is_none());
    b.parts[0].source_reference_agrees = Some(false);
    let mut unverified = raw;
    handoff(&mut unverified, &s, &b);
    assert!(unverified["items"][0]["evidence"].get("eco").is_none());
    // Only fresh observations with matching references can reach pad eligibility.
    b.parts[0].source_reference_agrees = Some(true);
    b.parts[0].designator = Some("C12".into());
    let mut updated = changes::render(&s, &b, &query);
    handoff(&mut updated, &s, &b);
    let handoff = &updated["items"][0]["evidence"]["eco"];
    assert_eq!(handoff["eligible"], true);
    assert_eq!(handoff["change"]["kind"], "reassign_pad_net");
    assert_eq!(handoff["change"]["number"], "01");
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
fn pad_net_only_is_bound_to_one_physical_instance_and_exact_pad_assignment() {
    let change = Change::ReassignPadNet {
        unique_id: "uid".into(),
        designator: "C7".into(),
        number: "01".into(),
        from: "CLK".into(),
        to: "SDA_2".into(),
    };
    let mut request = json!({"project":"demo","project_id":"proj","board_id":"b","pcb_id":"p",
        "capture_id":format!("net-1-{}","e".repeat(64)),"change":change});
    let check = |r: &Value| {
        serde_json::from_value::<EcoPreview>(r.clone())
            .unwrap()
            .validate()
    };
    assert!(check(&request).is_err());
    request["expected_pcb_revision"] = json!("a".repeat(64));
    assert!(check(&request).is_ok());
    request["save"] = json!(true);
    assert!(check(&request).is_err());
    let before = json!({"component_id":"c","attribute_id":"ref","pad_id":"c-pad01","number":"01",
        "net":"CLK","pad_locked":false,"pads":2,"contacts":0});
    let line = |net: &str| {
        format!(
            r#"{{"type":"PAD_NET","id":"[\"PAD_NET\",\"c\",\"01\",\"-pad01\"]"}}||{{"padNet":"{net}","other":45}}|"#
        )
    };
    let extra = r#"{"type":"PAD_NET","id":["PAD_NET","c",1,"-pad1"]}||{"padNet":"CLK"}|"#;
    let board = |net: &str| format!("{}\n{}\n{extra}", source("C7"), line(net));
    let base = board("CLK");
    let bind = |text: &str, b: &Value| evidence::bind_pad(text, "p", b, &change);
    let m = bind(&base, &before).unwrap();
    let revision = |raw: &str| document_revision(raw, "p", "PCB").unwrap();
    let after = board("SDA_2");
    assert_eq!(m["expected_revision"], revision(&after));
    let duplicate = |raw: &str| {
        raw.replacen(
            r#""padNet":"#,
            r#""memo":{"padNet":"CLK"},"label":"CLK", "padNet" : "#,
            1,
        )
    };
    assert_eq!(
        bind(&duplicate(&base), &before).unwrap()["expected_revision"],
        revision(&duplicate(&after))
    );
    for field in [r#""C7""#, r#""""#, "null"] {
        let inline = |raw: &str| {
            raw.replacen(
                r#""attrs":{"#,
                &format!(r#""attrs":{{"Designator":{field},"#),
                1,
            )
        };
        assert_eq!(
            bind(&inline(&base), &before).unwrap()["expected_revision"],
            revision(&inline(&after))
        );
    }
    for raw in [
        base.replacen(r#""attrs":{"#, r#""attrs":{"Designator":"C8","#, 1),
        base.replacen(r#""attrs":{"#, r#""attrs":{"Designator":false,"#, 1),
        base.replace("-pad01", "-other"),
        base.replace("C7", "C8"),
        base.replace("uid", "other"),
        base.replace("CLK", "DIFF"),
        format!("{base}\n{}", line("CLK")),
        base.replace("false", "true"),
        base.replace("\"other\":45", "\"padNet\":\"CLK\""),
        base.replace("\"-pad1\"", "\"-pad01\""),
    ] {
        assert!(bind(&raw, &before).is_none());
    }
    for (field, v) in [
        ("pad_locked", json!(true)),
        ("contacts", json!(1)),
        ("number", json!("1")),
        ("net", json!("other")),
    ] {
        let mut b = before.clone();
        b[field] = v;
        assert!(bind(&base, &b).is_none());
    }
    let intent = json!({"operation":evidence::PAD_OP,"document_type":"pcb","pcb_id":"p","save":false,
        "revision":revision(&base),"eco_manifest":m});
    let observe = |raw: &str| evidence::observe(&intent, &base, &revision(raw))["relation"].clone();
    assert_eq!(observe(&base), "matches_original");
    assert_eq!(observe(&after), "matches_requested_pad_net_only");
    assert_eq!(
        observe(&after.replace("CLK", "SDA_2")),
        "other_or_additional_edits"
    );
    assert_eq!(
        observe(&after.replace("1.25", "1.26")),
        "other_or_additional_edits"
    );
    let done = json!({"primitive_id":"c","phase":"complete","accepted":true,"applied":true,"saved":false,
        "pad_net_verified":true,"other_records_unchanged":true,"pad_id":"c-pad01","number":"01",
        "net":"SDA_2","contacts":0,"after_revision":revision(&after)});
    assert!(evidence::confirmed(&intent, &done));
    for field in [
        "pad_net_verified",
        "net",
        "number",
        "contacts",
        "pad_id",
        "other_records_unchanged",
    ] {
        let mut bad = done.clone();
        bad[field] = Value::Null;
        assert!(!evidence::confirmed(&intent, &bad));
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
