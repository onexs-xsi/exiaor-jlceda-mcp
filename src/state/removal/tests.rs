use super::*;

const HEAD: &str = r#"{"type":"DOCHEAD","note":"a||b"}||{"docType":"SCH_PAGE","uuid":"page","client":"old","tag":"x||y","opaque":1.00000000000000001}|"#;
const NOTE: &str = r#"{"x":2.0,"y":-0.45,"value":"private || annotation","nested":{"opaque":1.00000000000000001}}"#;

fn row(kind: &str, id: &str, ticket: usize, body: &str) -> String {
    format!("{}||{body}", json!({"type":kind,"id":id,"ticket":ticket}))
}

fn page(rows: &[String]) -> String {
    format!("{HEAD}\r\n{}", rows.join("|\r\n"))
}

fn part() -> (Value, String, String) {
    let plan = json!({"operation":"remove_part","page_id":"page"});
    let mut rows = (1..=6)
        .map(|i| row("TEXT", &format!("n{i}"), i, NOTE))
        .collect::<Vec<_>>();
    let mut live = rows.clone();
    rows.push(row("COMPONENT", "c", 7, r#"{"partId":"U"}"#));
    for i in 0..31 {
        let key = ["Device", "Symbol", "Unique ID", "Designator"]
            .get(i)
            .copied()
            .unwrap_or("Note");
        let value = if key == "Unique ID" {
            ""
        } else {
            "private || value"
        };
        rows.push(row(
            "ATTR",
            &format!("a{i}"),
            i + 8,
            &json!({"parentId":"c","key":key,"value":value}).to_string(),
        ));
    }
    rows.push(row("TEXT", "next", 39, NOTE));
    live.push(row("TEXT", "next", 7, NOTE));
    (plan, page(&rows), page(&live).replace("\"old\"", "\"new\""))
}

#[test]
fn legacy_result_checked_against_backup_and_whole_numbering() {
    let (plan, backup, live) = part();
    let result = json!({"primitive_id":"c","saved":false,"state":"unknown"});
    let report = compare(&plan, &result, &backup, &live);
    assert_eq!(report["id_source"], "result");
    assert_eq!(report["relation"], "removed_with_ticket_compaction");
    assert_eq!(report["before_records"], 39);
    assert_eq!(report["current_records"], 7);
    assert_eq!(report["direct_attributes_before"], 31);
    assert_eq!(report["direct_attributes_remaining"], 0);
    assert_eq!(report["target_present"], false);
    assert_eq!(report["renumbered_records"], 1);
    assert_eq!(report["ticket_compaction_only"], true);
    assert_eq!(report["neighbors_unchanged"], false);
    for private in [
        "private",
        "Designator",
        "tag",
        "next",
        "a30",
        "primitive_id",
        "saved",
        "page",
    ] {
        assert!(!report.to_string().contains(private));
    }
    let unchanged = live.replace(r#""ticket":7"#, r#""ticket":39"#);
    let diff = compare(&plan, &result, &backup, &unchanged);
    assert_eq!(diff["relation"], "removed_only");
    assert_eq!(diff["neighbors_unchanged"], true);
    assert_eq!(diff["ticket_compaction_only"], false);
    assert_eq!(diff["renumbered_records"], 0);
}

#[test]
fn never_round_coordinates_or_unrecognized_fields_into_a_match() {
    let (plan, backup, live) = part();
    let result = json!({"primitive_id":"c"});
    for current in [
        live.replace(r#""ticket":7"#, r#""ticket":8"#),
        live.replace(r#""ticket":7"#, r#""ticket":7.00000000000000001"#),
        live.replace(r#""ticket":7"#, r#""ticket":7,"extra":true"#),
        live.replace("1.00000000000000001", "1.00000000000000002"),
        live.replacen("1.00000000000000001", "1.00000000000000002", 1),
        live.replace("-0.45", "-0.450000000000000001"),
        live.replace("next", "other"),
        live.replace("n1", "n100")
            .replace("n2", "n1")
            .replace("n100", "n2"),
        live.replace("x||y", "x"),
        format!("{live}|\n{}", row("TEXT", "more", 8, NOTE)),
    ] {
        let evidence = compare(&plan, &result, &backup, &current);
        assert_eq!(evidence["relation"], "neighbors_changed");
        assert_eq!(evidence["ticket_compaction_only"], false);
        assert!(evidence["renumbered_records"].is_null());
    }
    let gap = backup.replace(r#""ticket":15"#, r#""ticket":77"#);
    assert_eq!(
        compare(&plan, &result, &gap, &live)["relation"],
        "neighbors_changed"
    );
    // An unknown field in a moving header cannot authorize compaction,
    // even when the unknown field has the same value in both snapshots.
    let old = backup.replace(r#""ticket":39"#, r#""ticket":39,"extra":0"#);
    let now = live.replace(r#""ticket":7"#, r#""ticket":7,"extra":0"#);
    assert_eq!(
        compare(&plan, &result, &old, &now)["relation"],
        "neighbors_changed"
    );
}

#[test]
fn distinguish_original_ids_from_new_children_and_reused_ids() {
    let (plan, backup, live) = part();
    let result = json!({"primitive_id":"c"});
    let read = |now: &str| compare(&plan, &result, &backup, now);
    let present = read(&backup);
    assert_eq!(present["relation"], "target_present");
    assert_eq!(present["direct_attributes_remaining"], 31);
    for (id, parent, remaining, current) in [
        ("a0", "c", 1, 1),
        ("a0", "different", 1, 0),
        ("new", "c", 0, 1),
    ] {
        let attr = row(
            "ATTR",
            id,
            8,
            &json!({"parentId":parent,"key":"Name"}).to_string(),
        );
        let evidence = read(&format!("{live}|\n{attr}"));
        assert_eq!(evidence["relation"], "residual");
        assert_eq!(evidence["direct_attributes_remaining"], remaining);
        assert_eq!(evidence["current_direct_attributes"], current);
    }
    let owner = read(&format!(
        "{live}|\n{}",
        row("TEXT", "other", 8, r#"{"partId":"a0"}"#)
    ));
    assert_eq!(owner["relation"], "residual");
    assert_eq!(owner["residual_references"], 1);
}

#[test]
fn no_result_or_id_conflicts_never_trigger_snapshot_guessing() {
    let (mut intent, backup, live) = part();
    let absent = compare(&intent, &Value::Null, &backup, &live);
    assert_eq!(absent["id_source"], "missing");
    assert_eq!(absent["relation"], "unverified");
    assert!(absent["target_present"].is_null());
    let binding = manifest(&json!({"kind":"remove_part","id":"c","private":"text"})).unwrap();
    assert!(valid(&binding, &json!("remove_part")));
    assert!(!valid(&binding, &json!("remove_text")));
    assert!(manifest(&json!({"kind":"remove_wire","id":"c"})).is_none());
    for id in [
        "",
        " ",
        "\t",
        "\0",
        "x\ntext",
        &"a".repeat(513),
        &"图".repeat(171),
    ] {
        assert!(manifest(&json!({"kind":"remove_part","id":id})).is_none());
    }
    assert!(!valid(
        &json!({"kind":"remove_part","primitive_id":"c","extra":0}),
        &json!("remove_part")
    ));
    for exact in [
        "a || b",
        "实例 / 器件 #1",
        "  exact ",
        ".",
        "..",
        &"图".repeat(170),
        &"a".repeat(512),
    ] {
        let value = manifest(&json!({"kind":"remove_part","id":exact})).unwrap();
        assert_eq!(value["primitive_id"], exact);
    }
    intent["removal_manifest"] = binding;
    let fresh = compare(&intent, &Value::Null, &backup, &live);
    assert_eq!(fresh["id_source"], "intent");
    assert_eq!(fresh["relation"], "removed_with_ticket_compaction");
    let conflict = compare(&intent, &json!({"primitive_id":"other"}), &backup, &live);
    assert_eq!(conflict["id_source"], "conflict");
    assert_eq!(conflict["relation"], "unverified");
    assert_eq!(
        compare(&intent, &json!({"primitive_id":null}), &backup, &live),
        fresh
    );
}

#[test]
fn conflicting_keys_ownership_or_role_cannot_identify_an_ordinary_part() {
    let (plan, backup, live) = part();
    let result = json!({"primitive_id":"c"});
    for bad in [
        backup.replace("Device", "NET"),
        backup.replace("Symbol", "Device"),
        backup.replace(r#""partId":"U""#, r#""parentId":"other""#),
        backup.replace(r#""partId":"U""#, r#""locked":true"#),
        backup.replace("COMPONENT", "TEXT"),
        backup.replace(r#""id":"a0""#, r#""id":"c""#),
        backup.replace(
            r#""parentId":"c""#,
            r#""parentId":"c","parent\u0049d":"not-c""#,
        ),
        format!(
            "{backup}|\n{}",
            row("LINE", "line", 40, r#"{"lineGroup":"a0"}"#)
        ),
        backup.replace("SCH_PAGE", "PCB"),
    ] {
        assert_eq!(
            compare(&plan, &result, &bad, &live)["relation"],
            "unverified"
        );
    }
    for bad in [
        live.replace("next", "n1"),
        live.replace(r#""id":"next""#, r#""id":"next","\u0069d":"new""#),
        live.replace(r#""x":2.0"#, r#""x":2.0,"x":2"#),
        live.replace(r#""uuid":"page""#, r#""uuid":"other""#),
        live.replace("||", "|"),
    ] {
        assert_eq!(
            compare(&plan, &result, &backup, &bad)["relation"],
            "unverified"
        );
    }
}

#[test]
fn explicit_native_pending_pair_is_the_only_nullable_designator() {
    let (intent, original, live) = part();
    let result = json!({"primitive_id":"c"});
    // Set an attribute without depending on the JSON map's iteration order.
    // None means the field is absent, distinct from Some(Value::Null).
    let change = |source: &str, key: &str, new: Option<Value>| -> String {
        let mut rows = source.lines().map(str::to_owned).collect::<Vec<_>>();
        let line = rows
            .iter_mut()
            .find(|line| line.contains(&format!(r#""key":"{key}""#)))
            .unwrap();
        let (header, mut body, _) = record_with_payload(line.trim_end_matches('|')).unwrap();
        if let Some(value) = new {
            body["value"] = value;
        } else {
            body.as_object_mut().unwrap().remove("value");
        }
        *line = format!("{header}||{body}|");
        rows.join("\n")
    };
    let pending = change(&original, "Designator", Some(Value::Null));
    let check = |before: &str| compare(&intent, &result, before, &live);
    let report = check(&pending);
    assert_eq!(report["relation"], "removed_with_ticket_compaction");
    assert_eq!(report["direct_attributes_before"], 31);
    let known = change(&original, "Unique ID", Some(json!("assigned")));
    assert_eq!(check(&known)["relation"], "removed_with_ticket_compaction");
    for ambiguous in [
        change(&pending, "Unique ID", None),
        change(&pending, "Unique ID", Some(Value::Null)),
        change(&pending, "Unique ID", Some(json!(" "))),
        change(&pending, "Unique ID", Some(json!("assigned"))),
        change(&pending, "Designator", None),
        change(&pending, "Designator", Some(json!(""))),
        change(&pending, "Designator", Some(json!(" "))),
        change(&pending, "Device", Some(Value::Null)),
        change(&pending, "Symbol", Some(json!(""))),
        pending.replacen(r#""key":"Note""#, r#""key":"Designator""#, 1),
        pending.replacen(r#""key":"Note""#, r#""key":"Unique ID""#, 1),
        pending.replace("Designator", "Gone"),
        pending.replace("Unique ID", "Gone"),
    ] {
        assert_eq!(check(&ambiguous)["relation"], "unverified");
    }
}

#[test]
fn legacy_text_requires_a_single_standalone_record_at_the_exact_id() {
    let intent = json!({"operation":"remove_text","page_id":"page"});
    let result = json!({"primitive_id":"t"});
    let current = page(&[row("CANVAS", "sheet", 1, "{}")]);
    let backup = format!("{current}|\n{}", row("TEXT", "t", 2, NOTE));
    let report = compare(&intent, &result, &backup, &current);
    assert_eq!(report["relation"], "removed_only");
    assert_eq!(report["direct_attributes_before"], 0);
    for bad in [
        backup.replace(r#""x":2.0"#, r#""parentId":"c","x":2.0"#),
        backup.replace("TEXT", "ATTR"),
        format!("{backup}|\n{}", row("ATTR", "a", 3, r#"{"parentId":"t"}"#)),
    ] {
        assert_eq!(
            compare(&intent, &result, &bad, &current)["relation"],
            "unverified"
        );
    }
}

#[test]
fn local_receipt_remains_unknown_and_the_verified_bytes_are_required() {
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path();
    let id = format!("1000-{}", "a".repeat(64));
    let dir = base.join(&id);
    let (mut intent, before, current) = part();
    let revision = crate::edit::document_revision(&before, "page", "SCH_PAGE").unwrap();
    intent["time_unix"] = json!(1);
    intent["project_id"] = json!("p");
    intent["save"] = json!(true);
    intent["revision"] = json!(revision);
    intent["removal_manifest"] = manifest(&json!({"kind":"remove_part","id":"c"})).unwrap();
    let lease = crate::state::Lease::at(base, "p", &id).unwrap();
    lease.begin(&before, intent).unwrap();
    let local = super::super::status(base, &id).unwrap();
    assert_eq!(local["state"], "pending_or_unknown");
    let report = recheck(&dir, &local, &current).unwrap();
    assert_eq!(report["id_source"], "intent");
    assert_eq!(report["relation"], "removed_with_ticket_compaction");
    assert_eq!(super::super::status(base, &id).unwrap(), local);
    assert!(!dir.join("result.json").exists());

    lease
        .finish(
            &json!({"operation":"remove_part","plan_id":id,"page_id":"page",
        "before_revision":revision,"phase":"readback","state":"unknown","primitive_id":"c",
        "saved":false,"verified":false}),
        )
        .unwrap();
    let recorded = super::super::status(base, &id).unwrap();
    assert_eq!(recorded["state"], "unknown");
    assert_eq!(recheck(&dir, &recorded, &current).unwrap(), report);
    assert_eq!(super::super::status(base, &id).unwrap(), recorded);
    assert!(!recorded.to_string().contains("private ||"));

    std::fs::write(dir.join("before.txt"), current.as_bytes()).unwrap();
    assert!(recheck(&dir, &recorded, &current).is_err());
    let mut substituted = recorded;
    substituted["intent"]["backup_sha256"] = json!(crate::outputs::sha256(current.as_bytes()));
    assert!(recheck(&dir, &substituted, &current).is_err());
}
