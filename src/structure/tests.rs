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
