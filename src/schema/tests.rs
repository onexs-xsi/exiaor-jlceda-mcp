use super::*;
use serde_json::json;

fn action(kind: &str) -> Value {
    json!({"type":"object","properties":{"kind":{"type":"string","const":kind}},
        "required":["kind"],"additionalProperties":false})
}

fn nested() -> Value {
    let mut drawing = action("drawing");
    drawing["properties"]["edit"] = json!({"$ref":"#/$defs/Drawing"});
    drawing["required"] = json!(["kind", "edit"]);
    drawing["description"] = json!("An object on the active page.");
    let mut wire = action("add_wire");
    wire["properties"]["points"] = json!({"description":"Ordered [x,y] vertices in 10 mil.",
        "type":"array","items":{"$ref":"#/$defs/Point"},"minItems":2,"maxItems":16});
    wire["properties"]["pins"] = json!({"type":"array","default":[],
        "items":{"$ref":"#/$defs/Anchor"},"maxItems":2});
    wire["required"] = json!(["kind", "points"]);
    let mut port = action("add_port");
    port["properties"]["direction"] = json!({"$ref":"#/$defs/Direction"});
    json!({
        "$schema":"https://json-schema.org/draft/2020-12/schema",
        "type":"object","title":"Apply","additionalProperties":false,
        "required":["request","plan_id"],
        "properties":{"plan_id":{"type":"string","description":"Use only once."},
            "request":{"$ref":"#/$defs/Request","description":"Exact preview request."}},
        "$defs":{
            "Request":{"type":"object","additionalProperties":false,
                "properties":{
                    "project":{"type":"string"},
                    "project_id":{"type":"string"},
                    "page_id":{"type":"string"},
                    "save":{"type":"boolean","default":false,"description":"Includes pending changes."},
                    "change":{"$ref":"#/$defs/Change","description":"One operation."}
                },"required":["project","project_id","page_id","change"]},
            "Change":{"oneOf":[action("add_text"),drawing,action("save_document")]},
            "Drawing":{"description":"Graphic or wire","anyOf":[port,wire]},
            "Anchor":{"type":"object","required":["pin_id"],"properties":{
                "pin_id":{"$ref":"#/$defs/Id","description":"Exact endpoint."}}},
            "Id":{"type":"string","minLength":1},
            "Point":{"type":"array","items":{"type":"integer"},"minItems":2,"maxItems":2},
            "Direction":{"type":"string","enum":["IN","OUT","BI"]},
            "Unused":{"oneOf":[action("not_reachable")]}
        }
    })
}

#[test]
fn nested_apply_keeps_ancestors_defaults_units_and_only_live_references() {
    let full = nested();
    let initial = full.clone();
    assert_eq!(
        variants(&full),
        [
            "add_port",
            "add_text",
            "add_wire",
            "drawing",
            "save_document"
        ]
    );
    let narrowed = focus(&full, "add_wire").unwrap();
    assert_eq!(narrowed["properties"], full["properties"]);
    assert_eq!(narrowed["required"], full["required"]);
    assert_eq!(narrowed["additionalProperties"], false);
    let defs = &narrowed["$defs"];
    assert_eq!(defs["Request"], full["$defs"]["Request"]);
    assert_eq!(
        defs["Change"]["oneOf"],
        json!([full["$defs"]["Change"]["oneOf"][1]])
    );
    assert_eq!(
        defs["Drawing"]["anyOf"],
        json!([full["$defs"]["Drawing"]["anyOf"][1]])
    );
    assert_eq!(defs["Drawing"]["description"], "Graphic or wire");
    for name in ["Anchor", "Point", "Id"] {
        assert_eq!(defs[name], initial["$defs"][name]);
    }
    assert!(defs.get("Direction").is_none() && defs.get("Unused").is_none());
    assert_eq!(full, initial);
}

#[test]
fn selecting_a_parent_retains_all_legal_child_operations() {
    let full = nested();
    let group = focus(&full, "drawing").unwrap();
    assert_eq!(group["$defs"]["Drawing"], full["$defs"]["Drawing"]);
    assert!(group["$defs"]["Direction"].is_object());
    let unrelated = focus(&full, "add_text").unwrap();
    assert_eq!(unrelated["$defs"].as_object().unwrap().len(), 2);
    for name in ["IN", "not_reachable", "Add_text", "", " drawing"] {
        assert_eq!(focus(&full, name), Err(UNKNOWN));
    }
}

#[test]
fn inline_parent_indices_and_referenced_branch_names_survive_pruning() {
    let mut parent = action("layout");
    parent["properties"]["a/b~c"] = json!({"oneOf":[action("move"),{"$ref":"#/$defs/Track"}]});
    let mut track = action("add_track");
    track["properties"]["at"] = json!({"$ref":"#/$defs/A~1B~0C"});
    let input = json!({"anyOf":[action("erase"),parent],"$defs":{
        "Track":track,"A/B~C":{"$ref":"#/$defs/Units"},
        "Units":{"type":"object","description":"Coordinates in mil."},
        "Unused":{"type":"null"}
    }});
    let view = focus(&input, "add_track").unwrap();
    assert_eq!(view["anyOf"][0]["properties"]["kind"]["const"], "layout");
    assert_eq!(
        view["anyOf"][0]["properties"]["a/b~c"]["oneOf"],
        json!([{"$ref":"#/$defs/Track"}])
    );
    assert_eq!(view["$defs"].as_object().unwrap().len(), 3);
    assert_eq!(view["$defs"]["Units"]["description"], "Coordinates in mil.");
}

#[test]
fn only_kind_string_options_are_operations() {
    let input = json!({"type":"object","required":["kind","mode"],
    "properties":{"kind":{"$ref":"#/$defs/Kind"},"mode":{"$ref":"#/$defs/Mode"}},
    "$defs":{
        "Mode":{"oneOf":[{"const":"first"},{"const":"second"}]},
        "Kind":{"oneOf":[{"const":"create","description":"Opens a new tab."},{"const":"rename"}]}
    }});
    assert_eq!(variants(&input), ["create", "rename"]);
    let filtered = focus(&input, "create").unwrap();
    assert_eq!(
        filtered["$defs"]["Kind"]["oneOf"],
        json!([{"const":"create","description":"Opens a new tab."}])
    );
    assert_eq!(filtered["$defs"]["Mode"], input["$defs"]["Mode"]);
    let flat = json!({"properties":{"kind":{"enum":["read","edit"]}},"required":["kind"]});
    assert_eq!(
        focus(&flat, "read").unwrap()["properties"]["kind"]["enum"],
        json!(["read"])
    );
}

#[test]
fn ambiguous_and_non_disjoint_unions_fail_instead_of_broadening_inputs() {
    let duplicate = json!({"oneOf":[action("x"),action("x")]});
    assert_eq!(focus(&duplicate, "x"), Err(AMBIGUOUS));
    let reused = json!({"properties":{"a":{"$ref":"#/$defs/C"},"b":{"$ref":"#/$defs/C"}},
        "$defs":{"C":{"oneOf":[action("shared")]}}});
    assert_eq!(focus(&reused, "shared"), Err(AMBIGUOUS));
    assert!(variants(&reused).is_empty());
    let mut negative = nested();
    negative["not"] = json!({"$ref":"#/$defs/Change"});
    assert_eq!(focus(&negative, "add_wire"), Err(UNSUPPORTED));
    let mut optional = action("optional");
    optional["required"] = json!([]);
    for other in [
        json!({}),
        optional,
        json!({"type":"null"}),
        json!({"$ref":"#/$defs/missing"}),
    ] {
        let input = json!({"oneOf":[action("a"),other]});
        assert_eq!(focus(&input, "a"), Err(UNSUPPORTED));
    }
}

#[test]
fn reference_cycles_and_literal_data_do_not_invent_operations_or_drop_required_defs() {
    let bad = json!({"$ref":"#/$defs/Loop","$defs":{"Loop":{"$ref":"#/$defs/Loop"}}});
    assert_eq!(focus(&bad, "loop"), Err(UNSUPPORTED));
    let mut input = nested();
    input["$defs"]["Anchor"]["properties"]["next"] = json!({"$ref":"#/$defs/Anchor"});
    input["examples"] = json!([{"$ref":"#/$defs/Unused"}]);
    let kept = focus(&input, "add_wire").unwrap();
    assert_eq!(kept["examples"], input["examples"]);
    assert_eq!(kept["$defs"]["Anchor"], input["$defs"]["Anchor"]);
    assert!(kept["$defs"].get("Unused").is_none());
    input["$defs"]["Anchor"]["properties"]["next"] = json!({"$ref":"https://example.org/schema"});
    assert_eq!(focus(&input, "add_wire"), Err(UNSUPPORTED));
}

fn catalog_schema(id: &str) -> &'static Value {
    &crate::catalog::lookup(id).unwrap().schema
}

#[test]
fn concurrent_focus_reuses_only_the_same_capability_and_exact_kind() {
    let cache = Views::default();
    let operations = [
        ("schematic.preview", "add_part"),
        ("schematic.preview", "add_part"),
        ("schematic.apply", "add_part"),
        ("schematic.preview", "save_document"),
    ];
    let start = std::sync::Barrier::new(operations.len());
    let views = std::thread::scope(|scope| {
        let jobs = operations.map(|(id, kind)| {
            let (cache, start) = (&cache, &start);
            scope.spawn(move || {
                start.wait();
                cache
                    .get(crate::catalog::lookup(id).unwrap(), kind)
                    .unwrap()
            })
        });
        jobs.map(|job| job.join().unwrap())
    });
    assert!(Arc::ptr_eq(&views[0], &views[1]));
    assert_eq!(cache.0.lock().unwrap().len(), 3);
    for ((id, kind), view) in operations.into_iter().zip(views) {
        assert_eq!(*view, focus(catalog_schema(id), kind).unwrap());
    }
}

#[test]
fn unknown_kinds_and_search_aliases_never_create_cache_entries() {
    let cache = Views::default();
    let cap = crate::catalog::lookup("schematic.preview").unwrap();
    for name in [
        "",
        "add_wire ",
        "ADD_WIRE",
        "draw_wire",
        "画导线",
        "PRIVATE_INPUT",
    ] {
        assert_eq!(cache.get(cap, name), Err(UNKNOWN));
    }
    let filter = crate::catalog::lookup("project.documents").unwrap();
    assert_eq!(cache.get(filter, "page"), Err(UNKNOWN));
    assert!(cache.0.lock().unwrap().is_empty());
}

#[test]
fn editing_a_reply_cannot_change_another_reply_or_the_complete_schema() {
    let cap = crate::catalog::lookup("schematic.apply").unwrap();
    let original = cap.schema.clone();
    let mut reply = focused_input(cap, "save_document").unwrap();
    reply["properties"]["plan_id"] = json!("PRIVATE_INPUT");
    assert_eq!(
        focused_input(cap, "save_document"),
        focus(&original, "save_document")
    );
    assert_eq!(*cap.schema, original);
}
