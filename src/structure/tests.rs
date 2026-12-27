use super::*;

fn fixture() -> (Apply, Snapshot) {
    let request = Preview {
        project: "Demo".into(),
        project_id: "project".into(),
        window_id: None,
        document_id: "p".into(),
        kind: Kind::AddBoard,
        target_id: None,
        name: "供电".into(),
    };
    let list = Tree::parse(json!([
        ["page", "p", "Page", "s", false],
        ["pcb", "q", "Board file", null, false],
        ["schematic", "s", "Main", null, false]
    ]))
    .unwrap();
    let snap = Snapshot {
        info: Info {
            session: "editor".into(),
            project: "Demo".into(),
            project_id: "project".into(),
            editor_version: "current".into(),
            mode: "ONLINE".into(),
        },
        tab: "tab".into(),
        guard: "guard".into(),
        source: "data".into(),
        revision: "1".repeat(64),
        inventory_sha256: list.digest(),
        list,
    };
    (
        Apply {
            plan_id: request.plan(&snap, 100),
            request,
        },
        snap,
    )
}

#[test]
fn request_distinguishes_the_anchor_from_the_target_and_binds_the_tree() {
    let (mut a, mut s) = fixture();
    let r = &mut a.request;
    r.validate().unwrap();
    assert!(json!(r).get("target_id").is_none());
    r.target_id = Some("s".into());
    assert!(r.validate().is_err());
    r.kind = Kind::RenameSchematic;
    r.validate().unwrap();
    let plan = r.plan(&s, 100);
    assert_ne!(plan, a.plan_id);
    s.inventory_sha256 = "2".repeat(64);
    assert_ne!(plan, r.plan(&s, 100));
    s.inventory_sha256 = s.list.digest();
    s.tab = "another".into();
    assert_ne!(plan, r.plan(&s, 100));
    s.tab = "tab".into();
    s.revision = "3".repeat(64);
    assert_ne!(plan, r.plan(&s, 100));
    r.target_id = None;
    assert!(r.validate().is_err());
    for name in ["", " a", "a.", "a/b", "a\nb"] {
        assert!(!valid_name(name));
    }
    let mut args = json!(r);
    args["kind"] = json!("delete_board");
    assert!(serde_json::from_value::<Preview>(args).is_err());
}

#[test]
fn verify_the_new_board_and_only_its_children_even_after_a_tab_change() {
    let (a, s) = fixture();
    let intent = a.intent(&s, 1);
    assert!(is_operation(&intent) && valid_intent(&intent));
    let reply = json!({"state":"verified","verified":true,"id":"b","active_id":"d","tab":"added",
        "list":[["board","b","供电",null,false],["schematic","c","New","b",false],
        ["page","d","P","c",false],["pcb","e","PCB","b",false],
        ["page","p","Page","s",false],["pcb","q","Board file",null,false],
        ["schematic","s","Main",null,false]]});
    let verified = a.receipt(&s, &intent, reply.clone());
    assert!(consistent(&intent, &verified));
    assert_eq!(verified["target_schematic_id"], "c");
    assert_eq!(verified["target_pcb_id"], "e");
    assert_eq!(verified["board_id"], "b");
    assert_eq!(verified["added_pages"], 1);
    assert_eq!(verified["active_tab_changed"], true);
    for (row, key, bad) in [
        (0, 2, json!("Default")),
        (1, 4, json!(true)),
        (2, 3, json!("s")),
        (3, 3, Value::Null),
        (3, 1, json!("d")),
        (4, 2, json!("changed")),
        (5, 3, json!("b")),
    ] {
        let mut changed = reply.clone();
        changed["list"][row][key] = bad;
        assert_eq!(a.receipt(&s, &intent, changed)["state"], "unknown");
    }
    let partial = a.receipt(&s, &intent, json!({"state":"partial","id":"b"}));
    assert!(consistent(&intent, &partial));
    assert!(partial["name"].is_null());
    let existing = a.receipt(&s, &intent, json!({"state":"partial","id":"q"}));
    assert_eq!(existing["state"], "unknown");
}

#[test]
fn a_pcb_anchor_supports_rename_without_a_pcb_primitive_or_save_claim() {
    let (mut a, s) = fixture();
    a.request.kind = Kind::RenamePcb;
    a.request.target_id = Some("q".into());
    a.request.document_id = "q".into();
    let intent = a.intent(&s, 1);
    assert!(valid_intent(&intent));
    assert_eq!(intent["pcb_id"], "q");
    assert!(intent.get("page_id").is_none());
    let mut reply = json!({"state":"verified","verified":true,"id":"q","list":s.list,
        "active_id":"q","tab":"tab"});
    reply["list"][1][2] = json!("供电");
    let mut verified = a.receipt(&s, &intent, reply.clone());
    assert!(consistent(&intent, &verified));
    assert_eq!(verified["active_tab_changed"], false);
    assert!(verified.get("saved").is_none());
    verified["target_id"] = json!("p");
    assert!(!consistent(&intent, &verified));
    reply["id"] = json!("p");
    assert_eq!(a.receipt(&s, &intent, reply)["state"], "unknown");
}

fn linked() -> Value {
    json!([
        ["board", "board-x", "private board", null, false],
        [
            "schematic",
            "child-a",
            "private schematic",
            "board-x",
            false
        ],
        ["pcb", "child-b", "private pcb", "board-x", false],
        ["page", "child-p", "private page", "child-a", false],
        ["page", "p", "Page", "s", false],
        ["pcb", "q", "Board file", null, false],
        ["schematic", "s", "Main", null, false]
    ])
}

fn snapshots(kind: Kind) -> (Value, Value, Value, Value) {
    let (mut action, mut initial) = fixture();
    action.request.kind = kind;
    action.request.name = "private requested".into();
    let id = match kind.item() {
        "board" => "board-x",
        "schematic" => "child-a",
        _ => "child-b",
    };
    if !kind.adding() {
        action.request.target_id = Some(id.into());
        initial.list = Tree::parse(linked()).unwrap();
        initial.inventory_sha256 = initial.list.digest();
    }
    let intent = action.intent(&initial, 1);
    assert!(valid_intent(&intent));
    let mut live = linked();
    let row = live
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|row| row[1] == id)
        .unwrap();
    row[2] = json!(action.request.name);
    let receipt = action.receipt(
        &initial,
        &intent,
        json!({"state":"verified","verified":true,"id":id,
        "list":live,"active_id":"p","tab":"tab"}),
    );
    assert!(consistent(&intent, &receipt));
    (intent, receipt, json!(initial.list), live)
}

#[test]
fn compare_all_recorded_actions_without_disclosing_project_rows() {
    for kind in [
        Kind::AddBoard,
        Kind::AddSchematic,
        Kind::AddPcb,
        Kind::RenameBoard,
        Kind::RenameSchematic,
        Kind::RenamePcb,
    ] {
        let (intent, result, before, live) = snapshots(kind);
        let now = recheck::compare(&intent, &result, live.clone()).unwrap();
        assert_eq!(now["relation"], "matches_recorded_after");
        assert_eq!(now["links_match_recorded"], true);
        assert_eq!(now["anchor_parent_matches"], true);
        assert_eq!(now["matches_requested_name"], true);
        assert_eq!(now["isolated_delta"], true);
        assert_eq!(
            now["target_id_source"],
            if kind.adding() { "result" } else { "intent" }
        );
        for secret in [
            "private",
            "child-b",
            "board-x",
            "child-a",
            "sha256",
            "Main",
            "Page",
            "name\" : \"",
            "saved",
        ] {
            assert!(!now.to_string().contains(secret));
        }
        let old = recheck::compare(&intent, &result, before).unwrap();
        assert_eq!(old["inventory_relation"], "matches_before");
        assert_eq!(
            old["relation"],
            if kind.adding() {
                "target_missing"
            } else {
                "matches_before"
            }
        );

        let mut unrelated = live;
        unrelated[5][2] = json!("private update");
        let changed = recheck::compare(&intent, &result, unrelated).unwrap();
        assert_eq!(changed["relation"], "inventory_changed");
        assert_eq!(changed["isolated_delta"], false);
        assert_eq!(changed["links_match_recorded"], true);
        assert_eq!(changed["inventory_relation"], "differs_from_both");
    }
}

#[test]
fn missing_creation_id_cannot_be_recovered_by_title_even_when_the_delta_looks_right() {
    let (intent, verified, _, live) = snapshots(Kind::AddBoard);
    let missing = recheck::compare(&intent, &Value::Null, live.clone()).unwrap();
    assert_eq!(missing["relation"], "unverified");
    assert_eq!(missing["target_id_source"], "missing");
    assert!(missing["target_present"].is_null());
    let partial = json!({"operation":"add_board","target_id":verified["target_id"],
        "inventory_sha256":intent["inventory_sha256"],"state":"partial","verified":false});
    assert!(consistent(&intent, &partial));
    let now = recheck::compare(&intent, &partial, live.clone()).unwrap();
    assert_eq!(now["relation"], "matches_requested_delta");
    assert!(now["links_match_recorded"].is_null());
    assert!(now["added_pages_match"].is_null());
    let mut same_title = live.clone();
    same_title[0][1] = json!("board-y");
    same_title[1][3] = json!("board-y");
    same_title[2][3] = json!("board-y");
    assert_eq!(
        recheck::compare(&intent, &partial, same_title).unwrap()["relation"],
        "target_missing"
    );
    let mut conflict = partial;
    conflict["target_id"] = json!("p");
    assert_eq!(
        recheck::compare(&intent, &conflict, live).unwrap()["target_id_source"],
        "conflict"
    );
}

#[test]
fn binding_and_reuse_are_independent_of_the_target_name() {
    let (intent, receipt, _, live) = snapshots(Kind::RenameSchematic);
    let mut moved = live.clone();
    moved[1][3] = Value::Null;
    for result in [receipt.clone(), Value::Null] {
        let evidence = recheck::compare(&intent, &result, moved.clone()).unwrap();
        assert_eq!(evidence["relation"], "links_changed");
        assert_eq!(evidence["matches_requested_name"], true);
        assert_eq!(evidence["links_match_recorded"], false);
    }
    let mut legacy = intent.clone();
    legacy
        .as_object_mut()
        .unwrap()
        .remove("previous_links_sha256");
    legacy
        .as_object_mut()
        .unwrap()
        .remove("anchor_binding_sha256");
    let prior = recheck::compare(&legacy, &Value::Null, live.clone()).unwrap();
    assert_eq!(prior["relation"], "matches_requested_delta");
    let drift = recheck::compare(&legacy, &Value::Null, moved).unwrap();
    assert_eq!(drift["relation"], "inventory_changed");
    assert!(drift["links_match_recorded"].is_null());
    assert!(drift["anchor_parent_matches"].is_null());
    let mut redirected = live.clone();
    redirected[4][3] = json!("child-a");
    let changed = recheck::compare(&intent, &receipt, redirected).unwrap();
    assert_eq!(changed["anchor_parent_matches"], false);
    assert_eq!(changed["relation"], "unverified");
    let mut reused = live.clone();
    reused[2][4] = json!(true);
    assert_eq!(
        recheck::compare(&intent, &receipt, reused).unwrap()["reuse_detected"],
        true
    );
    let mut changed = live.clone();
    changed[1][2] = json!("PRIVATE REQUESTED");
    assert_eq!(
        recheck::compare(&intent, &receipt, changed).unwrap()["relation"],
        "name_differs"
    );
    let mut conflict = receipt;
    conflict["target_id"] = json!("other");
    assert_eq!(
        recheck::compare(&intent, &conflict, live).unwrap()["relation"],
        "unverified"
    );
}

#[test]
fn malformed_tree_and_inconsistent_receipt_cannot_confirm_a_graph() {
    let (intent, result, _, live) = snapshots(Kind::AddSchematic);
    for (i, k, v) in [
        (0, 1, json!("child-a")),
        (3, 3, json!("missing")),
        (4, 0, json!("pcb")),
    ] {
        let mut invalid = live.clone();
        invalid[i][k] = v;
        assert!(recheck::compare(&intent, &result, invalid).is_none());
    }
    for (field, value) in [
        ("target_pcb_id", json!("elsewhere")),
        ("added_pages", json!(2)),
    ] {
        let mut receipt = result.clone();
        receipt[field] = value;
        let report = recheck::compare(&intent, &receipt, live.clone()).unwrap();
        assert_eq!(report["relation"], "unverified");
        assert_eq!(report["reason"], "receipt_conflict");
    }
    let mut changed = result.clone();
    changed["active_document_id"] = json!("q");
    changed["active_tab_changed"] = json!(true);
    assert!(consistent(&intent, &changed));
    assert_eq!(
        recheck::compare(&intent, &changed, live.clone()).unwrap()["reason"],
        "receipt_conflict"
    );
    changed["active_document_id"] = json!("child-p");
    assert_eq!(
        recheck::compare(&intent, &changed, live).unwrap()["relation"],
        "matches_recorded_after"
    );
}

#[test]
fn standalone_creation_can_own_default_pages_without_a_parent_board() {
    let (mut apply, scope) = fixture();
    apply.request.kind = Kind::AddSchematic;
    let intent = apply.intent(&scope, 1);
    let snapshot = json!([
        ["schematic", "new", apply.request.name, null, false],
        ["page", "new-page", "private page", "new", false],
        ["page", "p", "Page", "s", false],
        ["pcb", "q", "Board file", null, false],
        ["schematic", "s", "Main", null, false]
    ]);
    let verified = apply.receipt(
        &scope,
        &intent,
        json!({"state":"verified","verified":true,
        "id":"new","active_id":"new-page","tab":"new-tab","list":snapshot}),
    );
    assert!(consistent(&intent, &verified));
    let check = recheck::compare(&intent, &verified, snapshot).unwrap();
    assert_eq!(check["relation"], "matches_recorded_after");
    assert_eq!(check["links_match_recorded"], true);
    assert_eq!(check["added_pages_match"], true);
}
