use super::*;

fn data() -> Value {
    json!({
        "component_check":"stable", "project":{"id":"project","name":"Sample"},
        "document":{"id":"page","name":"Power","kind":"schematic"},
        "components":[
            {"id":"one","designator":"R7","name":"电阻","value":"10K","footprint":"",
                "pins":[{"number":"1"},{"number":"2","net":""}]},
            {"id":"two","designator":"U2","footprint":"QFN","pins":[]},
            {"id":"three","designator":" u2 "}
        ]
    })
}

fn sample(input: Value) -> Page {
    let page: Page = serde_json::from_value(input).unwrap();
    page.validate().unwrap();
    page
}

#[test]
fn checks_allowed_reply_fields_identities_and_bounds() {
    let mut extra = data();
    extra["components"][0]["pins"][0]["command"] = json!("unexpected");
    assert!(serde_json::from_value::<Page>(extra).is_err());
    for (path, value) in [
        ("/project/id", json!("  ")),
        ("/document/name", json!("")),
        ("/components/0/id", json!("two")),
        ("/components/0/value", json!("x".repeat(1025))),
        ("/components/0/pins/0/number", json!("")),
    ] {
        let mut input = data();
        *input.pointer_mut(path).unwrap() = value;
        let page: Page = serde_json::from_value(input).unwrap();
        assert_eq!(page.validate(), Err(INVALID), "{path}");
    }
}

fn envelope(pages: &[Page]) -> Value {
    json!({"project": pages[0].project, "pages": pages, "session_id":"session"})
}

fn read(op: Op, pages: &[Page]) -> Reading {
    let target: Target = serde_json::from_value(json!({"scope":"project"})).unwrap();
    target
        .command(op)
        .unwrap()
        .decode(envelope(pages), None)
        .unwrap()
}

fn search(args: Value, pages: &[Page]) -> Outcome {
    let req: Search = serde_json::from_value(args).unwrap();
    let expected = req.continuation.check(&req.paging)?;
    let read = req.command()?.decode(envelope(pages), expected)?;
    Ok(query::render(&read, &req.paging, Some(&req)))
}

#[test]
fn directory_returns_metadata_only_and_checks_active_id() {
    let mut data = json!({"project":data()["project"], "session_id":"session",
        "documents":[data()["document"]],"active_document_id":"page"});
    assert_eq!(directory(data.clone()).unwrap(), data);
    data["active_document_id"] = json!("other");
    assert_eq!(directory(data.clone()).unwrap_err(), INVALID);
    data["active_document_id"] = Value::Null;
    assert_eq!(directory(data.clone()).unwrap(), data);
    data["documents"][0]["components"] = json!([]);
    assert_eq!(directory(data).unwrap_err(), INVALID);
}

#[test]
fn unknown_and_empty_values_remain_distinct_and_multi_part_refs_need_review() {
    let pages = [sample(data())];
    let view = describe(&read(Op::Overview, &pages));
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
    let view = query::render(
        &read(Op::Assess, &pages),
        &Paging {
            offset: 0,
            limit: 20,
        },
        None,
    );
    assert_eq!(view["total"], 4);
    assert!(view["coverage"].get("pins").is_none());
    let rows = &view["items"];
    assert_eq!(rows[0]["issue"], "empty_footprint");
    assert_eq!(rows[1]["issue"], "repeated_designator");
    assert_eq!(rows[1]["count"], 2);
    assert_eq!(rows[1]["level"], "review");
    assert_eq!(rows[2]["issue"], "unknown_footprint");
    assert_eq!(rows[2]["level"], "unknown");
    assert_eq!(rows[3]["id"], "three");
    let bom = describe(&read(Op::Bom, &pages));
    assert!(bom["coverage"].get("pins").is_none());
    assert!(bom["coverage"].get("objects").is_none());
}

#[test]
fn exact_component_includes_pin_evidence_and_revision_prevents_mixed_pages() {
    let mut hit = sample(data());
    hit.components.truncate(1);
    let mut pages = [hit];
    let first = search(json!({"query":" r7 ","limit":2}), &pages).unwrap();
    assert_eq!(first["scope"], "active");
    assert_eq!(first["total"], 3);
    assert_eq!(first["next_offset"], 2);
    assert_eq!(first["items"][0]["matched"], json!(["designator"]));
    assert_eq!(first["items"][1]["pin"]["number"], "1");
    assert!(first["items"][1]["pin"]["net"].is_null());
    assert_eq!(first["coverage"]["matched_components"], 1);
    assert!(first["coverage"].get("components").is_none());
    let next = json!({"query":"R7", "offset":2,"revision":first["revision"]});
    let last = search(next.clone(), &pages).unwrap();
    assert_eq!(last["items"][0]["pin"]["net"], "");
    assert!(last["next_offset"].is_null());
    assert_eq!(first["revision"], last["revision"]);
    assert_eq!(first["coverage"], last["coverage"]);
    let mut different = next.clone();
    different["field"] = json!("designator");
    assert_eq!(
        search(different, &pages).unwrap_err().code,
        "stale_revision"
    );
    pages[0].components[0].value = Some("20K".into());
    assert_eq!(search(next, &pages).unwrap_err().code, "stale_revision");

    let mut input = data();
    input["document"]["kind"] = json!("pcb");
    input["components"][0]["pins"][0]["net"] = json!("3V3");
    let nets = search(json!({"query":"3v3"}), &[sample(input)]).unwrap();
    assert_eq!(nets["items"][0]["matched"], json!(["pin.net"]));
    assert_eq!(nets["items"][0]["pin"]["number"], "1");

    let mut hit = data();
    hit["components"][0]["pin_count"] = json!(5);
    let pages = [sample(hit)];
    let pins = search(json!({"field":"pin","query":"1"}), &pages).unwrap();
    assert_eq!(pins["items"][0]["pin_count"], 5);
    assert_eq!(search(json!({"query":"R7"}), &pages).unwrap_err(), INVALID);
}

#[test]
fn strict_actions_validate_targets_and_continuations_before_access() {
    let search: Search = serde_json::from_value(json!({"query":"r7"})).unwrap();
    assert_eq!(search.paging.limit, 20);
    assert_eq!(
        search.command().unwrap().payload,
        json!({"op":"search","scope":"active","query":"r7","field":"all","exact":false})
    );
    let assess: Assess = serde_json::from_value(json!({"offset":2})).unwrap();
    assert_eq!(
        assess.continuation.check(&assess.paging).unwrap_err().code,
        "invalid_args"
    );
    for args in [
        json!({"scope":"project","document_id":"p"}),
        json!({"scope":"active", "document_id":"p"}),
        json!({"document_id":""}),
    ] {
        let overview: Overview = serde_json::from_value(args).unwrap();
        assert!(overview.target.command(Op::Overview).is_err());
    }
    assert!(serde_json::from_value::<Search>(json!({"query":"r7","write":true})).is_err());
    assert!(serde_json::from_value::<Overview>(json!({"scope":"board"})).is_err());
    assert!(serde_json::from_value::<ProjectInfo>(json!({"document_id":"a"})).is_err());
    assert!(serde_json::from_value::<Documents>(json!({"scope":"project"})).is_err());
}

#[test]
fn plugin_schemas_expose_only_relevant_arguments_and_read_actions() {
    for name in [
        "project",
        "documents",
        "overview",
        "search",
        "assess",
        "bom",
        "nets",
        "compare",
    ] {
        let cap = crate::catalog::lookup(&format!("plugin.{name}")).unwrap();
        let props = &cap.schema["properties"];
        assert_eq!(cap.schema["additionalProperties"], false);
        assert_eq!(cap.access.tool(), "eda_read");
        assert!(props["session_id"].is_object());
        let metadata = matches!(name, "project" | "documents");
        assert_eq!(
            props["document_id"].is_object(),
            !metadata && name != "compare"
        );
        assert_eq!(props["scope"].is_object(), !metadata && name != "compare");
        let paged = !metadata && name != "overview";
        for key in ["revision", "offset", "limit"] {
            assert_eq!(props[key].is_object(), paged, "{name} {key}");
        }
        assert_eq!(cap.returns.contains(&"revision"), !metadata);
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
        "project":sheet["project"],
        "document":{"id":"board","name":"Power","kind":"pcb"},
        "components":[{"id":"one","designator":"R7","footprint":"R0402",
                       "pins":[{"number":"1","net":"BUS"}]}],
        "component_check":"stable","unavailable":[],
        "objects":[{"kind":"via","id":"via-1","net":"BUSY"},
                   {"kind":"line","id":"line-1","layer":65535,"net":"BUS"}]
    });
    vec![sample(sheet), sample(pcb)]
}

#[test]
fn primitive_inventory_is_atomic_and_conforms_to_its_document() {
    let mut input = data();
    input["objects"] = json!([{"kind":"wire","id":"trace"}]);
    let invalid = |value: Value| {
        if let Ok(page) = serde_json::from_value::<Page>(value) {
            assert_eq!(page.validate(), Err(INVALID));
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
fn selection_requires_the_requested_scope_and_consistent_identities() {
    let pages = drawings();
    let inspect = |args: Value, reply: Value| {
        let input: Overview = serde_json::from_value(args).unwrap();
        input.target.command(Op::Overview)?.decode(reply, None)
    };
    let mut wrong = pages.clone();
    wrong[1].project.id = "unrelated".into();
    assert_eq!(
        inspect(json!({"scope":"project"}), envelope(&wrong)).unwrap_err(),
        INVALID
    );
    let dup = vec![pages[0].clone(), pages[0].clone()];
    assert_eq!(
        inspect(json!({"scope":"project"}), envelope(&dup)).unwrap_err(),
        INVALID
    );
    assert_eq!(inspect(json!({}), envelope(&pages)).unwrap_err(), INVALID);
    assert_eq!(
        inspect(json!({"document_id":"page"}), envelope(&pages)).unwrap_err(),
        INVALID
    );
    assert_eq!(
        inspect(json!({"document_id":"board"}), envelope(&pages[..1])).unwrap_err(),
        INVALID
    );
    let sheet = inspect(json!({"document_id":"page"}), envelope(&pages[..1])).unwrap();
    let view = describe(&sheet);
    assert_eq!(view["scope"], "document");
    assert_eq!(view["session_id"], "session");
    assert_eq!(view["document"]["id"], "page");
    assert_eq!(view["coverage"]["objects"], 3);
    assert_eq!(view["documents"].as_array().unwrap().len(), 1);
}

#[test]
fn search_by_exact_net_layer_or_kind_preserves_all_sources_and_offsets() {
    let pages = drawings();
    let find = |mut args: Value| {
        args["scope"] = json!("project");
        search(args, &pages).unwrap()
    };
    let first = find(json!({"query":"bus","field":"net","exact":true,"limit":1}));
    assert_eq!(first["scope"], "project");
    assert!(first["document"].is_null());
    assert_eq!(first["items"][0]["document_id"], "page");
    assert_eq!(first["total"], 3);
    assert_eq!(first["next_offset"], 1);
    let second = find(
        json!({"query":"bus","field":"net","exact":true,"offset":1,"revision":first["revision"]}),
    );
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
fn distinguishes_unavailable_unread_and_zero_primitives_without_joining_sheets() {
    let mut pages = drawings();
    let mut other = sample(data());
    other.document.id = "other".into();
    other.component_check = ComponentCheck::Unverified;
    pages.push(other);
    let out = query::render(
        &read(Op::Assess, &pages),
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
    assert_eq!(describe(&read(Op::Overview, &pages))["coverage"]["nets"], 2);
    assert_eq!(
        coverage["object_net_fields"],
        json!({"present":3,"empty":1,"unknown":1})
    );
    assert_eq!(coverage["object_kinds"]["arc"], 0);
    assert!(coverage["object_kinds"].get("netflag").is_none());
    assert_eq!(
        coverage["primitive_coverage"]["netflag"],
        json!({"available":0,"unavailable":1,"not_read":1})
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
