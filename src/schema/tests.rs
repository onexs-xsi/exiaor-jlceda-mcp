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
fn export_views_keep_every_other_field_and_the_selected_format_description() {
    for (id, count) in [
        ("pcb.export", 10),
        ("schematic.export", 6),
        ("file.export", 2),
        ("schematic.report", 2),
    ] {
        let cap = crate::catalog::lookup(id).unwrap();
        let full = cap.schema.clone();
        let choices = full["$defs"]["Format"]["oneOf"].as_array().unwrap();
        assert_eq!(choices.len(), count, "{id}");
        if id == "pcb.export" {
            for format in [
                "assembly_step",
                "bom_xlsx",
                "test_point_csv",
                "test_point_xlsx",
            ] {
                assert!(
                    choices.iter().any(|entry| entry["const"] == format),
                    "{format}"
                );
            }
        }
        assert_eq!(capability_variants(cap).len(), count, "{id}");
        for branch in choices {
            let name = branch["const"].as_str().unwrap();
            assert!(branch["description"].is_string());
            let mut expected = full.clone();
            expected["$defs"]["Format"]["oneOf"] = json!([branch]);
            let view = focused_input(cap, name).unwrap();
            assert_eq!(view, expected, "{id} {name}");
            assert_eq!(view_variants(cap, &view), [name]);
        }
        assert_eq!(*cap.schema, full);
        assert_eq!(focused_input(cap, "PRIVATE_INPUT"), Err(UNKNOWN));
    }
    // Identical names have tool-specific effects and distinct cached views.
    let export =
        focused_input(crate::catalog::lookup("schematic.export").unwrap(), "json").unwrap();
    let report =
        focused_input(crate::catalog::lookup("schematic.report").unwrap(), "json").unwrap();
    assert_ne!(export["$defs"]["Format"], report["$defs"]["Format"]);
}

#[test]
fn required_format_is_local_even_if_another_field_shares_its_reference() {
    let mut input = json!({"type":"object","required":["format"],
        "properties":{"format":{"$ref":"#/$defs/F","description":"Output format."},
            "other":{"$ref":"#/$defs/F"}},
        "$defs":{"F":{"type":"string","enum":["csv","json"]},"SelectedFormat":{"type":"integer"}}});
    let view = focus_format(&input, "json").unwrap();
    let field = &view["properties"]["format"];
    assert_eq!(field["description"], "Output format.");
    assert_eq!(
        resolve(&view, field, String::new()).unwrap().0["enum"],
        json!(["json"])
    );
    assert_eq!(view["properties"]["other"], input["properties"]["other"]);
    assert_eq!(view["$defs"]["F"], input["$defs"]["F"]);
    assert_eq!(
        view["$defs"]["SelectedFormat"],
        input["$defs"]["SelectedFormat"]
    );
    input["properties"]["format"] = json!({"enum":["pdf","png"],"type":"string"});
    let view = focus_format(&input, "pdf").unwrap();
    assert_eq!(view["properties"]["format"]["enum"], json!(["pdf"]));
    assert_eq!(view["$defs"], input["$defs"]);
}

#[test]
fn optional_nested_and_non_finite_format_selectors_do_not_become_operations() {
    let mut input = json!({"type":"object","properties":{
        "format":{"enum":["a","b"]},
        "nested":{"type":"object","required":["format"],"properties":{"format":{"enum":["a","b"]}}}
    }});
    assert_eq!(focus_format(&input, "a"), Err(UNKNOWN));
    input["properties"]
        .as_object_mut()
        .unwrap()
        .remove("format");
    assert_eq!(focus_format(&input, "a"), Err(UNKNOWN));
    input["required"] = json!(["format"]);
    for field in [
        json!({"type":"string"}),
        json!({"enum":["a",null]}),
        json!({"enum":["a","a"]}),
        json!({"enum":["a"," "]}),
        json!({"enum":["a"],"const":"b"}),
        json!({"enum":["a"],"oneOf":[{"const":"b"}]}),
        json!({"type":["null","string"],"enum":["a"]}),
        json!({"anyOf":[{"const":"a"},{"const":"b"}]}),
        json!({"oneOf":[{"const":"a"},{"const":"a"}]}),
        json!({"oneOf":[{"const":"a"},{"type":"string"}]}),
        json!({"oneOf":[{"const":"a"},{"const":0}]}),
        json!({"$ref":"#/$defs/missing"}),
    ] {
        input["properties"]["format"] = field;
        assert!(focus_format(&input, "a").is_err());
    }
    input["properties"]["format"] = json!({"enum":["a","b"]});
    assert_eq!(focus(&input, "a"), Err(UNKNOWN));
    assert!(view_variants(crate::catalog::lookup("project.documents").unwrap(), &input).is_empty());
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

fn document(schema: &Value) -> &Value {
    let Some(inner) = schema.pointer("/properties/request") else {
        return schema;
    };
    resolve(schema, inner, String::new()).unwrap().0
}

#[test]
fn structure_actions_only_request_an_existing_id_when_renaming() {
    for id in ["project.structure_preview", "project.structure_apply"] {
        let schema = catalog_schema(id);
        for item in ["board", "pcb", "schematic"] {
            let add = focus(schema, &format!("add_{item}")).unwrap();
            let rename = focus(schema, &format!("rename_{item}")).unwrap();
            let adding = document(&add);
            let renaming = document(&rename);
            assert!(adding["properties"].get("target_id").is_none());
            assert_eq!(renaming["properties"]["target_id"]["type"], "string");
            for (form, rename) in [(adding, false), (renaming, true)] {
                assert!(form.get("if").is_none());
                let required = form["required"].as_array().unwrap();
                assert!(
                    required.contains(&json!("document_id")) && required.contains(&json!("name"))
                );
                assert_eq!(required.contains(&json!("target_id")), rename);
            }
        }
    }
}

#[test]
fn native_save_requires_a_positive_choice_without_defaulting_to_consent() {
    for id in ["schematic.preview", "schematic.apply"] {
        let schema = catalog_schema(id);
        let full = document(schema);
        assert_eq!(
            full["if"]["properties"]["change"]["properties"]["kind"]["enum"],
            json!(["save_document", "replace_part", "replace_parts"])
        );
        assert_eq!(full["then"]["required"], json!(["save"]));
        assert_eq!(full["then"]["properties"]["save"], json!({"const":true}));
        for kind in variants(schema) {
            let selected = focused_input(crate::catalog::lookup(id).unwrap(), &kind).unwrap();
            let node = document(&selected);
            let save = &node["properties"]["save"];
            let must = matches!(
                kind.as_str(),
                "save_document" | "replace_part" | "replace_parts"
            );
            assert_eq!(
                node["required"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|k| k == "save"),
                must,
                "{id} {kind}"
            );
            assert_eq!(save["type"], "boolean");
            assert_eq!(save.get("const"), must.then_some(&Value::Bool(true)));
            assert_eq!(save.get("default"), (!must).then_some(&Value::Bool(false)));
            assert!(node.get("if").is_none() && node.get("then").is_none());
            if id == "schematic.apply" {
                assert_eq!(selected["required"], json!(["request", "plan_id"]));
                assert_eq!(selected["properties"], schema["properties"]);
            }
        }
        assert_eq!(document(schema)["properties"]["save"]["default"], false);
    }
}

#[test]
fn a_foreign_condition_or_optional_change_cannot_be_weakened_by_specialization() {
    let mut foreign = catalog_schema("schematic.preview").clone();
    foreign["if"] = json!({"$ref":"#/$defs/Change"});
    assert_eq!(focus(&foreign, "save_document"), Err(UNSUPPORTED));

    let mut optional = catalog_schema("schematic.preview").clone();
    optional["required"] = json!(["project", "project_id", "page_id"]);
    assert_eq!(focus(&optional, "add_part"), Err(UNSUPPORTED));
}

#[test]
fn the_same_rotations_reach_both_edit_wrappers_and_the_shared_module() {
    for id in ["schematic.preview", "schematic.apply"] {
        for kind in ["add_part", "update_part"] {
            let view = focused_input(crate::catalog::lookup(id).unwrap(), kind).unwrap();
            let field = &view["$defs"]["Change"]["oneOf"][0]["properties"]["rotation"];
            let expected = if kind == "add_part" {
                json!([0, 90, 180, 270])
            } else {
                json!([0, 90, 180, 270, null])
            };
            assert_eq!(field["enum"], expected, "{id} {kind}");
            assert!(field["description"].is_string());
        }
    }
    let module = catalog_schema("schematic.module");
    let field = &module["$defs"]["Part"]["properties"]["rotation"];
    assert_eq!(field["enum"], json!([0, 90, 180, 270]));
    assert_eq!(field["default"], 0);
}

#[test]
fn a_lookup_keeps_the_form_flat_and_codes_pin_the_native_pagination_defaults() {
    let schema = catalog_schema("parts.search");
    let inputs = &schema["properties"];
    assert_eq!(schema["required"], json!(["project"]));
    assert_eq!(inputs["codes"]["maxItems"], 20);
    assert_eq!(inputs["attributes"]["maxItems"], 12);
    let [keyword, exact] = schema["oneOf"].as_array().unwrap().as_slice() else {
        panic!("expected the two native search modes");
    };
    assert_eq!(keyword["required"], json!(["query"]));
    assert_eq!(
        keyword["properties"]["query"],
        json!({"type":"string","pattern":r"\S"})
    );
    assert_eq!(keyword["properties"]["codes"]["maxItems"], 0);
    assert_eq!(exact["required"], json!(["codes"]));
    assert_eq!(exact["properties"]["query"]["type"], "null");
    let codes = &exact["properties"]["codes"];
    assert_eq!(codes["minItems"], 1);
    assert_eq!(codes["uniqueItems"], true);
    assert_eq!(codes["items"]["pattern"], "^[Cc][0-9]+$");
    for field in ["page", "page_size"] {
        assert_eq!(
            exact["properties"][field]["const"],
            inputs[field]["default"]
        );
    }
    assert!(variants(schema).is_empty());
}
