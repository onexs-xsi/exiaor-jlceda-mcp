use super::*;

type TestRow<'a> = (&'a str, &'a str, Value);
fn board(rows: &[TestRow<'_>]) -> String {
    let mut out = String::from(
        "{\"type\":\"DOCHEAD\"}||{\"docType\":\"PCB\",\"uuid\":\"board\",\"version\":1}|",
    );
    for (i, (kind, id, data)) in rows.iter().enumerate() {
        let header = json!({"type":kind,"id":id,"ticket":i+1});
        out.push_str(&format!("\n{header}||{data}|"));
    }
    out
}
fn intent(op: &str, m: Value) -> Value {
    json!({"document_type":"pcb","pcb_id":"board","operation":op,"pcb_manifest":m})
}
fn can() -> TestRow<'static> {
    ("CANVAS", "canvas", json!({"x":0}))
}
fn named_rows() -> Vec<TestRow<'static>> {
    vec![
        (
            "NET",
            r#"["NET","A"]"#,
            json!({"netType":null,"specialColor":null,"retLine":true,
        "differentialName":null,"isPositiveNet":false,"equalLengthGroupName":null}),
        ),
        (
            "RULE_SELECTOR",
            r#"["RULE_SELECTOR",["NET","A"]]"#,
            json!({"ruleOrder":4,"ruleKeyValue":{},
            "copperValue":{},"innerPlaneValue":{},"parent":null}),
        ),
        ("VIA", "v1", json!({"netName":"A","centerX":20})),
        can(),
    ]
}

#[test]
fn net_pair_and_tickets_are_observations_bound_to_the_manifest() {
    let add = intent(
        "add_via",
        json!({"record_type":"VIA","net_effect":"create_named","net_sha256":sha256(b"A")}),
    );
    let del = intent(
        "remove",
        json!({"record_type":"VIA","target_id":"v1","net_effect":"remove_unused_named","net_sha256":sha256(b"A")}),
    );
    let result = json!({"accepted":true,"primitive_id":"v1"});
    let empty = board(&[can()]);
    let rows = named_rows();
    let full = board(&rows);
    for (m, old, now, relation, origin) in [
        (&add, &empty, &full, "added", "result"),
        (&del, &full, &empty, "removed", "intent"),
    ] {
        let r = compare(m, &result, old, now);
        assert_eq!(r["id_source"], origin);
        assert_eq!(r["target_relation"], relation);
        assert_eq!(r["net_relation"], relation);
        assert_eq!(r["other_records_unchanged"], true);
        assert_eq!(r["other_renumbered"], 1);
        assert_eq!(r["ticket_renumbering_only"], true);
        assert_eq!(r["derived_relation"], Value::Null);
    }
    let kept = board(&[rows[0].clone(), rows[1].clone(), can()]);
    let r = compare(&del, &result, &full, &kept);
    assert_eq!(r["net_relation"], "unchanged");
    assert_eq!(r["other_records_unchanged"], true);
    for live in [
        board(&[rows[0].clone(), can()]),
        board(&[rows[0].clone(), rows[0].clone(), rows[1].clone(), can()]),
    ] {
        let r = compare(&del, &result, &full, &live);
        assert_eq!(r["target_relation"], "removed");
        assert_eq!(r["net_relation"], "unverified");
        assert!(r["other_records_unchanged"].is_null());
    }
    let collateral = empty.replace("\"x\":0", "\"x\":1");
    assert_eq!(
        compare(&del, &result, &full, &collateral)["other_records_unchanged"],
        false
    );
    let irregular = full.replace("\"ticket\":4", "\"ticket\":7");
    assert_eq!(
        compare(&del, &result, &irregular, &empty)["other_records_unchanged"],
        false
    );
}

#[test]
fn grouped_and_direct_poured_records_are_compared_without_exposing_geometry() {
    let req = intent(
        "rebuild_pour",
        json!({"record_type":"POUR","target_id":"boundary"}),
    );
    let border = ("POUR", "boundary", json!({"netName":"A","layerId":1}));
    let old = board(&[border.clone(), can()]);
    let fill = json!({"id":"child","fill":true,"strokeWidth":0,"path":[0,0,"L",20,0,20,20,0,0]});
    let key = r#"["POURED","boundary"]"#;
    let grouped = ("POURED", key, json!({"pourFill":[fill.clone()]}));
    let current = board(&[border.clone(), grouped.clone(), can()]);
    let r = compare(&req, &Value::Null, &old, &current);
    assert_eq!(r["derived_relation"], "added");
    assert_eq!(r["target_relation"], "unchanged");
    assert_eq!(r["target_layer_current"], 1);
    assert_eq!(r["other_records_unchanged"], true);
    assert!(!r.to_string().contains("child"));
    assert!(!r.to_string().contains("strokeWidth"));
    let direct = (
        "POURED",
        "separate",
        json!({"targetId":"boundary","partitionId":null,"fill":1,"strokeWidth":0,"path":[[0,0,"L",1,0]]}),
    );
    let r = compare(
        &req,
        &Value::Null,
        &current,
        &board(&[border.clone(), direct.clone(), can()]),
    );
    assert_eq!(r["derived_relation"], "changed");
    assert_eq!(r["other_records_unchanged"], true);
    let again = compare(&req, &Value::Null, &current, &current);
    assert_eq!(again["derived_relation"], "unchanged");
    assert_eq!(again["ticket_renumbering_only"], false);
    let conflicting = board(&[border.clone(), grouped.clone(), direct, can()]);
    assert_eq!(
        compare(&req, &Value::Null, &old, &conflicting)["derived_relation"],
        "unverified"
    );
    let other = board(&[
        border.clone(),
        (
            "POURED",
            r#"["POURED","other"]"#,
            json!({"pourFill":[fill.clone()]}),
        ),
        can(),
    ]);
    assert_eq!(
        compare(&req, &Value::Null, &old, &other)["other_records_unchanged"],
        false
    );
    let invalid = board(&[
        border,
        ("POURED", key, json!({"pourFill":[fill.clone(),fill]})),
        can(),
    ]);
    assert_eq!(
        compare(&req, &Value::Null, &old, &invalid)["reason"],
        "derived_scope_unverified"
    );
}

#[test]
fn legacy_receipts_need_an_explicit_accepted_id_and_unique_observed_kind() {
    let mut req = json!({"pcb_id":"board","operation":"add_graphic_arc"});
    let empty = board(&[can()]);
    let result = json!({"primitive_id":"c","accepted":true});
    for kind in ["ARC", "POLY"] {
        let now = board(&[can(), (kind, "c", json!({"layerId":11}))]);
        let r = compare(&req, &result, &empty, &now);
        assert_eq!(r["record_type"], kind);
        assert_eq!(r["target_relation"], "added");
        assert_eq!(
            compare(&req, &Value::Null, &empty, &now)["reason"],
            "missing_target_id"
        );
        assert_eq!(
            compare(&req, &json!({"primitive_id":"c"}), &empty, &now)["reason"],
            "missing_target_id"
        );
    }
    req["operation"] = json!("remove");
    let mixed = board(&[("ARC", "c", json!({})), ("POLY", "c", json!({})), can()]);
    assert_eq!(
        compare(&req, &result, &mixed, &empty)["reason"],
        "ambiguous_target"
    );
    req["pcb_manifest"] = json!({"record_type":"ARC","target_id":"different"});
    assert_eq!(
        compare(&req, &result, &mixed, &empty)["reason"],
        "conflicting_target_id"
    );
    req["pcb_manifest"]["unused"] = json!("bad");
    assert_eq!(
        compare(&req, &result, &mixed, &empty)["reason"],
        "invalid_manifest"
    );
    assert_eq!(
        compare(
            &intent("remove", json!({"record_type":"ARC","target_id":"c"})),
            &result,
            &empty,
            &empty.replace("board", "other")
        )["reason"],
        "current_source_unavailable"
    );
}

#[test]
fn large_numeric_peer_payloads_and_invalid_source_records_never_alias() {
    let req = intent(
        "modify_track",
        json!({"record_type":"LINE","target_id":"t"}),
    );
    let raw = board(&[
        ("LINE", "t", json!({"width":4})),
        ("CANVAS", "q", json!({"v":"placeholder"})),
    ]);
    let old = raw.replace("\"placeholder\"", "9007199254740992.0");
    let new = raw
        .replace("\"placeholder\"", "9007199254740993.0")
        .replace("\"width\":4", "\"width\":6");
    let r = compare(&req, &Value::Null, &old, &new);
    assert_eq!(r["target_relation"], "changed");
    assert_eq!(r["other_records_unchanged"], false);
    let r = compare(
        &req,
        &Value::Null,
        &old,
        &new.replace("\"width\":6", "\"width\":6,\"width\":7"),
    );
    assert_eq!(r["reason"], "current_source_unavailable");
    assert_eq!(
        compare(
            &req,
            &Value::Null,
            &old,
            &old.replace("\"version\":1", "\"version\":5")
        )["other_records_unchanged"],
        true
    );
}
