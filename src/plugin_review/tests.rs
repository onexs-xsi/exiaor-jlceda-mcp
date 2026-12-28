use super::*;

fn data() -> Value {
    json!({
        "protocol":1, "project":{"id":"project","name":"Sample"},
        "document":{"id":"page","name":"Power","kind":"schematic"},
        "components":[
            {"id":"one","designator":"R7","name":"电阻","value":"10K","footprint":"",
                "pins":[{"number":"1"},{"number":"2","net":""}]},
            {"id":"two","designator":"U2","footprint":"QFN","pins":[]},
            {"id":"three","designator":" u2 "}
        ]
    })
}

fn sample(input: Value) -> Snapshot {
    let snapshot: Snapshot = serde_json::from_value(input).unwrap();
    snapshot.validate().unwrap();
    snapshot
}

#[test]
fn closes_the_protocol_and_checks_identities_and_bounds() {
    let mut extra = data();
    extra["components"][0]["pins"][0]["command"] = json!("unexpected");
    assert!(serde_json::from_value::<Snapshot>(extra).is_err());
    for (path, value) in [
        ("/protocol", json!(2)),
        ("/project/id", json!("  ")),
        ("/document/name", json!("")),
        ("/components/0/id", json!("two")),
        ("/components/0/value", json!("x".repeat(1025))),
        ("/components/0/pins/0/number", json!("")),
    ] {
        let mut input = data();
        *input.pointer_mut(path).unwrap() = value;
        let snapshot: Snapshot = serde_json::from_value(input).unwrap();
        assert_eq!(snapshot.validate(), Err(INVALID), "{path}");
    }
}

#[test]
fn unknown_and_empty_values_remain_distinct_and_multi_part_refs_need_review() {
    let view = sample(data()).page(
        42,
        "current",
        &Paging {
            offset: 0,
            limit: 20,
        },
        None,
    );
    assert_eq!(view["scope"], "document_snapshot");
    assert_eq!(view["captured_at"], 42);
    let coverage = &view["coverage"];
    assert_eq!(
        coverage["footprints"],
        json!({"present":1,"empty":1,"unknown":1})
    );
    assert_eq!(
        coverage["net_fields"],
        json!({"present":0,"empty":1,"unknown":1})
    );
    assert_eq!(coverage["components_with_empty_pins"], 1);
    assert_eq!(coverage["components_with_unknown_pins"], 1);
    assert_eq!(coverage["repeated_designators"], 1);
    assert_eq!(view["total"], 4);
    let rows = &view["items"];
    assert_eq!(rows[0]["issue"], "empty_footprint");
    assert_eq!(rows[1]["issue"], "repeated_designator");
    assert_eq!(rows[1]["count"], 2);
    assert_eq!(rows[1]["level"], "review");
    assert_eq!(rows[2]["issue"], "unknown_footprint");
    assert_eq!(rows[2]["level"], "unknown");
    assert_eq!(rows[3]["id"], "three");
}

#[test]
fn exact_component_includes_pin_evidence_with_independent_paging() {
    let snapshot = sample(data());
    let first = snapshot.page(
        42,
        "current",
        &Paging {
            offset: 0,
            limit: 2,
        },
        Some(" r7 "),
    );
    assert_eq!(first["total"], 3);
    assert_eq!(first["next_offset"], 2);
    assert_eq!(first["items"][0]["matched"], json!(["designator"]));
    assert_eq!(first["items"][1]["pin"]["number"], "1");
    assert!(first["items"][1]["pin"]["net"].is_null());
    let last = snapshot.page(
        42,
        "current",
        &Paging {
            offset: 2,
            limit: 2,
        },
        Some("R7"),
    );
    assert_eq!(last["items"][0]["pin"]["net"], "");
    assert!(last["next_offset"].is_null());
    assert_eq!(first["snapshot_id"], last["snapshot_id"]);
    assert_eq!(first["coverage"], last["coverage"]);

    let mut input = data();
    input["document"]["kind"] = json!("pcb");
    input["components"][0]["pins"][0]["net"] = json!("3V3");
    let nets = sample(input).page(
        42,
        "board",
        &Paging {
            offset: 0,
            limit: 20,
        },
        Some("3v3"),
    );
    assert_eq!(nets["items"][0]["matched"], json!(["pin.net"]));
    assert_eq!(nets["items"][0]["pin"]["number"], "1");
    assert_eq!(nets["coverage"]["nets"], 1);
}

#[test]
fn strict_actions_refuse_unbound_continuation_before_access() {
    let search: Search = serde_json::from_value(json!({"query":"r7"})).unwrap();
    assert_eq!(search.paging.limit, 20);
    let assess: Assess = serde_json::from_value(json!({"offset":2})).unwrap();
    assert_eq!(
        load(&assess.paging, None, None).unwrap_err().code,
        "invalid_args"
    );
    assert!(serde_json::from_value::<Search>(json!({"query":"r7","write":true})).is_err());
}

impl Snapshot {
    fn page(&self, at: u64, id: &str, paging: &Paging, term: Option<&str>) -> Value {
        let search = term.map(|t| serde_json::from_value::<Search>(json!({"query":t})).unwrap());
        query::render(
            &[Page {
                data: self.clone(),
                captured_at: at,
            }],
            at,
            id,
            paging,
            search.as_ref(),
        )
    }
}

fn drawings() -> Vec<Page> {
    let mut sheet = data();
    sheet["objects"] = json!([
        {"id":"wire-1","kind":"wire","net":"BUS"},
        {"id":"port","kind":"netport","net":""},
        {"id":"label","kind":"netlabel"}
    ]);
    sheet["unavailable"] = json!(["netflag"]);
    sheet["component_check"] = json!("unverified");
    let pcb = json!({
        "protocol":1, "project":sheet["project"],
        "document":{"id":"board","name":"Power","kind":"pcb"},
        "components":[{"id":"one","designator":"R7","footprint":"R0402",
                       "pins":[{"number":"1","net":"BUS"}]}],
        "component_check":"stable","unavailable":[],
        "objects":[{"kind":"via","id":"via-1","net":"BUSY"},
                   {"kind":"line","id":"line-1","layer":65535,"net":"BUS"}]
    });
    vec![
        Page {
            data: sample(sheet),
            captured_at: 41,
        },
        Page {
            data: sample(pcb),
            captured_at: 42,
        },
    ]
}

#[test]
fn primitive_inventory_is_atomic_and_conforms_to_its_document() {
    let mut input = data();
    input["objects"] = json!([{"kind":"wire","id":"trace"}]);
    let invalid = |value: Value| {
        if let Ok(snapshot) = serde_json::from_value::<Snapshot>(value) {
            assert_eq!(snapshot.validate(), Err(INVALID));
        }
    };
    invalid(input.clone());
    input["unavailable"] = json!([]);
    for (path, replacement) in [
        ("/objects/0/id", json!("one")),
        ("/objects/0/kind", json!("line")),
        ("/objects/0/kind", json!("unsupported")),
        ("/objects", Value::Null),
        ("/unavailable", json!(["netport", "netport"])),
        ("/unavailable", json!(["wire"])),
        ("/unavailable", json!(["pour"])),
    ] {
        let mut value = input.clone();
        *value.pointer_mut(path).unwrap() = replacement;
        invalid(value);
    }
    for (doc, kind) in [
        ("schematic", "wire"),
        ("schematic", "netflag"),
        ("schematic", "netport"),
        ("schematic", "netlabel"),
        ("pcb", "via"),
    ] {
        let mut value = input.clone();
        value["document"]["kind"] = json!(doc);
        value["objects"][0]["kind"] = json!(kind);
        value["objects"][0]["layer"] = json!(1);
        invalid(value);
    }
    let mut layered = input.clone();
    layered["document"]["kind"] = json!("pcb");
    for kind in ["line", "arc", "pour"] {
        layered["objects"][0]["kind"] = json!(kind);
        for layer in [0, 65535] {
            layered["objects"][0]["layer"] = json!(layer);
            sample(layered.clone());
        }
    }
    for layer in [json!(65536), json!(-1), json!(0.1), Value::Null] {
        let mut value = layered.clone();
        value["objects"][0]["layer"] = layer;
        invalid(value);
    }
    let mut sheet = sample(input);
    let objects = sheet.objects.as_mut().unwrap();
    objects.push(objects[0].clone());
    assert_eq!(sheet.validate(), Err(INVALID));
}

#[test]
fn collection_identity_and_selection_bind_scope_before_aggregation() {
    let pages = drawings();
    assert_eq!(
        select(pages.clone(), "current", Some("stale"), None)
            .unwrap_err()
            .code,
        "stale_snapshot"
    );
    assert_eq!(
        select(pages.clone(), "current", None, Some("Power"))
            .unwrap_err()
            .code,
        "unknown_document"
    );
    let mut wrong = pages.clone();
    wrong[1].data.project.id = "unrelated".into();
    assert_eq!(
        select(wrong, "current", None, Some("page")).unwrap_err(),
        INVALID
    );
    let dup = vec![pages[0].clone(), pages[0].clone()];
    assert_eq!(select(dup, "current", None, None).unwrap_err(), INVALID);
    let only_sheet = select(pages, "current", Some("current"), Some("page")).unwrap();
    let view = describe(&only_sheet, 42, "current");
    assert_eq!(view["scope"], "document_snapshot");
    assert_eq!(view["captured_at"], 41);
    assert_eq!(view["document"]["id"], "page");
    assert_eq!(view["coverage"]["objects"], 3);
    assert_eq!(view["documents"].as_array().unwrap().len(), 1);
}

#[test]
fn search_by_exact_net_layer_or_kind_preserves_all_sources_and_offsets() {
    let pages = drawings();
    let find = |args| {
        let req: Search = serde_json::from_value(args).unwrap();
        query::render(&pages, 42, "current", &req.paging, Some(&req))
    };
    let first = find(json!({"query":"bus","field":"net","exact":true,"limit":1}));
    assert_eq!(first["scope"], "document_set");
    assert!(first["document"].is_null());
    assert_eq!(first["items"][0]["document_id"], "page");
    assert_eq!(first["items"][0]["captured_at"], 41);
    assert_eq!(first["total"], 3);
    assert_eq!(first["next_offset"], 1);
    let second =
        find(json!({"query":"bus","field":"net","exact":true,"offset":1,"snapshot_id":"current"}));
    assert_eq!(second["items"][0]["target"], "pin");
    assert_eq!(second["items"][1]["object_kind"], "line");
    assert_eq!(second["items"][1]["document_id"], "board");
    assert_eq!(find(json!({"query":"BUS","field":"net"}))["total"], 4);
    assert_eq!(
        find(json!({"query":"65535","field":"layer"}))["items"][0]["id"],
        "line-1"
    );
    assert_eq!(
        find(json!({"query":"wire","field":"kind"}))["items"][0]["net"],
        "BUS"
    );
    assert_eq!(find(json!({"query":"BUS","field":"value"}))["total"], 0);
    assert!(serde_json::from_value::<Search>(json!({"query":"x","field":"script"})).is_err());
}

#[test]
fn distinguishes_unavailable_uncollected_and_zero_primitives_without_joining_sheets() {
    let mut pages = drawings();
    let mut legacy = sample(data());
    legacy.document.id = "other".into();
    pages.push(Page {
        data: legacy,
        captured_at: 45,
    });
    let out = query::render(
        &pages,
        45,
        "current",
        &Paging {
            offset: 0,
            limit: 50,
        },
        None,
    );
    let coverage = &out["coverage"];
    assert_eq!(coverage["unverified_documents"], 2);
    assert_eq!(coverage["repeated_designators"], 2);
    assert_eq!(coverage["objects"], 5);
    assert_eq!(coverage["nets"], 2);
    assert_eq!(
        coverage["object_net_fields"],
        json!({"present":3,"empty":1,"unknown":1})
    );
    assert_eq!(coverage["object_kinds"]["arc"], 0);
    assert!(coverage["object_kinds"].get("netflag").is_none());
    assert_eq!(
        coverage["primitive_coverage"]["netflag"],
        json!({"available":0,"unavailable":1,"not_collected":1})
    );
    let rows = out["items"].as_array().unwrap();
    assert!(rows.iter().all(|r| r["document_id"] != "board"));
    assert!(
        rows.iter()
            .any(|r| r["issue"] == "object_kind_unavailable" && r["object_kind"] == "netflag")
    );
    assert!(
        rows.iter()
            .any(|r| r["issue"] == "component_check_unverified" && r["document_id"] == "page")
    );
    assert!(
        rows.iter()
            .any(|r| r["issue"] == "object_net_empty" && r["id"] == "port")
    );
    assert!(!rows.iter().any(|r| r["id"] == "label"));
}
