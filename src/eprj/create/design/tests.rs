use super::*;
use tempfile::TempDir;

fn example() -> (TempDir, Value) {
    let dir = tempfile::tempdir().unwrap();
    let args = json!({
        "project":{"output_dir":dir.path().join("design"),"schematic":"S",
            "pages":[{"title":"first","texts":[{"x":10,"y":20,"value":"标题||内容"}]},
                {"title":"second","wires":[{"start":[0,0],"end":[40,0],"net":"TEST"}]}]},
        "page":"second","name":"信号对","designator":"U1","value":"自定义||元件",
        "x":100,"y":-20,"body_width":80,"body_height":40,"pin_length":20,
        "terminals":[
            {"number":"01","name":"IN","side":"left","pin_y":0,"pad_x":-50,"pad_y":10,"pad_width":30,"pad_height":40},
            {"number":"02","name":"OUT","side":"right","pin_y":10,"pad_x":50,"pad_y":10,"pad_width":30,"pad_height":40}
        ]
    });
    (dir, args)
}

fn preview(args: &Value) -> Outcome {
    serde_json::from_value::<Request>(args.clone())
        .unwrap()
        .preview()
}

fn apply(plan: &Value) -> Outcome {
    serde_json::from_value::<Apply>(json!({"request":plan["request"],"plan_id":plan["plan_id"]}))
        .unwrap()
        .apply()
}

#[tokio::test]
async fn terminal_limits_match_pin_queries_and_ids_keep_the_full_escaped_name() {
    let (_dir, mut args) = example();
    let label = "端".repeat(170) + "01";
    args["name"] = json!(format!("带引号的\"名称\\{}", "甲".repeat(4096)));
    args["additional_instances"] = json!([]);
    for key in ["number", "name"] {
        args["terminals"][0][key] = json!(format!("{label}1"));
        assert_eq!(preview(&args).unwrap_err().code, "invalid_args");
        args["terminals"][0][key] = json!(label);
    }
    let plan = preview(&args).unwrap();
    assert_eq!(plan["request"]["additional_instances"], json!([]));
    let seed = json!([
        "embedded",
        plan["document_id"],
        args["name"],
        "component",
        0
    ]);
    assert_eq!(
        plan["component_id"],
        &sha256(seed.to_string().as_bytes())[..16]
    );
    assert_eq!(apply(&plan).unwrap()["verified"], true);
    let pins = serde_json::from_value::<crate::eprj::connections::Inspect>(
        json!({"path":args["project"]["output_dir"], "view":"pins"}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    let pin = pins["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["number"] == label)
        .unwrap();
    assert_eq!(pin["name"], label);
    assert_eq!(pin["pad_mapping"], "number_match");
}

#[tokio::test]
async fn designator_byte_boundary_round_trips_through_review_and_pin_filters() {
    let (dir, mut args) = example();
    let longest = format!("{}1", "U".repeat(511));
    for bad in [
        format!("{longest}0"),
        "U甲1".into(),
        "U１".into(),
        " U1".into(),
        "U1 ".into(),
        "U\t1".into(),
        "DaTa:U1".into(),
        "U".into(),
        "1".into(),
        String::new(),
    ] {
        args["designator"] = json!(bad);
        assert_eq!(preview(&args).unwrap_err(), INVALID);
    }
    assert!(!dir.path().join("design").exists());
    args["designator"] = json!(longest);
    let created = apply(&preview(&args).unwrap()).unwrap();
    assert_eq!(created["verified"], true);
    let mut read = json!({"path":args["project"]["output_dir"],"document_id":created["document_id"],
        "view":"components","designator":longest});
    let review = serde_json::from_value::<crate::eprj::review::Review>(read.clone())
        .unwrap()
        .run()
        .await
        .unwrap();
    assert_eq!(review["total"], 1);
    assert_eq!(review["items"][0]["designator"], longest);
    assert_eq!(review["items"][0]["designator_source"], "component");
    read["view"] = json!("pins");
    let pins = serde_json::from_value::<crate::eprj::connections::Inspect>(read)
        .unwrap()
        .run()
        .await
        .unwrap();
    assert_eq!(pins["total"], 2);
    for pin in pins["items"].as_array().unwrap() {
        assert_eq!(pin["designator"], longest);
        assert_eq!(pin["component_id"], created["component_id"]);
    }
}

#[tokio::test]
async fn generated_device_has_resolvable_links_and_an_editable_placement() {
    let (dir, args) = example();
    let plan = preview(&args).unwrap();
    let path = dir.path().join("design");
    assert!(!path.exists());
    assert_eq!(plan["terminals"][0]["page_x"], 40);
    assert_eq!(plan["terminals"][1]["page_y"], -10);
    let result = apply(&plan).unwrap();
    assert_eq!(plan["device_id"], result["device_id"]);
    assert_eq!(plan["document_id"], result["pages"][1]["document_id"]);
    assert_eq!(result["verified"], true);
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);

    let library = serde_json::from_value::<crate::eprj::library::Inspect>(json!({"path":path}))
        .unwrap()
        .run()
        .await
        .unwrap();
    let device = &library["items"][0];
    assert_eq!(device["id"], plan["device_id"]);
    assert_eq!(device["symbol"]["terminals"], 2);
    assert_eq!(device["footprint"]["terminals"], 2);
    assert_eq!(device["comparison_status"], "compared");
    assert_eq!(device["number_comparison"]["pins_without_pad"], json!([]));
    let project = Project::read(&path).unwrap();
    assert!(
        project
            .log
            .effective()
            .any(|r| r.header["type"] == "TEXT" && r.data["value"] == "标题||内容")
    );
    assert!(
        project
            .log
            .effective()
            .any(|r| r.data["key"] == "NET" && r.data["value"] == "TEST")
    );

    let output = dir.path().join("changed");
    let edit=serde_json::from_value::<edit::Request>(json!({"path":path,"output_dir":output,
        "document_id":result["document_id"],"record_type":"ATTR","record_id":result["value_attribute_id"],
        "attribute_key":"Value","old_value":args["value"],"new_value":"新值"})).unwrap().run().await.unwrap();
    serde_json::from_value::<edit::Apply>(
        json!({"request":edit["request"],"plan_id":edit["plan_id"]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    let material = serde_json::from_value::<crate::eprj::review::Review>(
        json!({"path":output,"view":"materials","designator":"U1"}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    assert_eq!(material["items"][0]["fields"]["Value"], "新值");
    assert_eq!(
        material["items"][0]["fields"]["Device"],
        result["device_id"]
    );
}

#[test]
fn rejects_ambiguous_or_touching_geometry_and_duplicate_numbers() {
    let (dir, args) = example();
    for (field, value) in [
        ("side", json!("left")),
        ("number", json!("01")),
        ("pin_y", json!(-20)),
        ("pad_x", json!(-20)),
        ("pad_x", json!(-30)),
        ("pad_width", json!(0)),
    ] {
        let mut invalid = args.clone();
        invalid["terminals"][1][field] = value;
        if field == "side" {
            invalid["terminals"][1]["pin_y"] = json!(0);
        }
        assert_eq!(preview(&invalid).unwrap_err(), INVALID);
    }
    for (field, value) in [
        ("page", json!("no-page")),
        ("x", json!(i32::MAX)),
        ("y", json!(i32::MIN)),
        ("pin_length", json!(i32::MAX)),
        ("body_height", json!(11)),
        ("designator", json!("X?")),
    ] {
        let mut invalid = args.clone();
        invalid[field] = value;
        assert_eq!(preview(&invalid).unwrap_err(), INVALID);
    }
    assert!(!dir.path().join("design").exists());
}

#[test]
fn changing_the_footprint_or_the_expiry_invalidates_the_plan() {
    let (dir, args) = example();
    let mut changed = preview(&args).unwrap();
    changed["request"]["terminals"][0]["pad_height"] = json!(41);
    assert_eq!(apply(&changed).unwrap_err(), STALE);
    changed["plan_id"] = json!(format!("1-{}", "a".repeat(64)));
    assert_eq!(apply(&changed).unwrap_err(), STALE);
    assert!(!dir.path().join("design").exists());
}

fn repeated() -> (TempDir, Value) {
    let (dir, mut args) = example();
    args["y"] = json!(100);
    args["value"] = json!("10k");
    args["terminals"][1]["pin_y"] = json!(0);
    for page in args["project"]["pages"].as_array_mut().unwrap() {
        page["wires"] = json!([{"start":[160,100],"end":[240,100],"net":"共享名称"}]);
    }
    args["additional_instances"] = json!([
        {"page":"second","designator":"U2","value":"22k","x":300,"y":100},
        {"page":"first","designator":"R3","value":"10k","x":100,"y":100}
    ]);
    (dir, args)
}

#[tokio::test]
async fn shared_device_keeps_independent_instances_and_sheet_local_endpoints() {
    use crate::eprj::{connections, library};
    let (dir, args) = repeated();
    let path = dir.path().join("design");
    let mut first = args.clone();
    first
        .as_object_mut()
        .unwrap()
        .remove("additional_instances");
    let single = preview(&first).unwrap();
    let plan = preview(&args).unwrap();
    assert!(!path.exists());
    for key in [
        "document_id",
        "device_id",
        "component_id",
        "value_attribute_id",
        "terminals",
    ] {
        assert_eq!(plan[key], single[key]);
    }
    let created = apply(&plan).unwrap();
    assert_eq!(created["verified"], true);
    assert_eq!(plan["instances"], created["instances"]);
    let slots = created["instances"].as_array().unwrap();
    assert_eq!(slots.len(), 3);
    let mut ids = BTreeSet::new();
    for (i, name) in ["U1", "U2", "R3"].into_iter().enumerate() {
        assert_eq!(slots[i]["designator"], name);
        let page = if i == 2 { 0 } else { 1 };
        assert_eq!(
            slots[i]["document_id"],
            created["pages"][page]["document_id"]
        );
        for field in ["component_id", "value_attribute_id"] {
            assert!(ids.insert(slots[i][field].as_str().unwrap()));
        }
    }
    let library = serde_json::from_value::<library::Inspect>(json!({"path":path}))
        .unwrap()
        .run()
        .await
        .unwrap();
    assert_eq!(library["total"], 1);
    assert_eq!(library["items"][0]["id"], created["device_id"]);
    let pins = serde_json::from_value::<connections::Inspect>(json!({"path":path,"view":"pins"}))
        .unwrap()
        .run()
        .await
        .unwrap();
    assert_eq!(pins["total"], 6);
    assert_eq!(pins["summary"]["issues"], 0);
    assert_eq!(pins["summary"]["pins_without_endpoint"], 3);
    for pin in pins["items"].as_array().unwrap() {
        assert_eq!(pin["pad_mapping"], "number_match");
        assert_eq!(pin["device_id"], created["device_id"]);
        let n = if pin["designator"] == "U2" {
            "01"
        } else {
            "02"
        };
        assert_eq!(pin["contact"] == "wire_endpoint", pin["number"] == n);
    }
    let nets =
        serde_json::from_value::<connections::Inspect>(json!({"path":path,"net":"共享名称"}))
            .unwrap()
            .run()
            .await
            .unwrap();
    assert_eq!(nets["total"], 2);
    assert_ne!(
        nets["items"][0]["document_id"],
        nets["items"][1]["document_id"]
    );
    for net in nets["items"].as_array().unwrap() {
        assert_eq!(net["same_name_groups"], 2);
        assert_eq!(
            net["pins"],
            if net["document_id"] == slots[0]["document_id"] {
                2
            } else {
                1
            }
        );
    }
}

#[tokio::test]
async fn editing_one_instance_keeps_template_and_other_values() {
    use crate::eprj::{compare_library, review};
    let (dir, args) = repeated();
    let created = apply(&preview(&args).unwrap()).unwrap();
    let path = dir.path().join("design");
    let output = dir.path().join("changed");
    let slot = &created["instances"][1];
    let plan = serde_json::from_value::<edit::Request>(json!({"path":path,"output_dir":output,
        "document_id":slot["document_id"],"record_type":"ATTR","record_id":slot["value_attribute_id"],
        "attribute_key":"Value","old_value":"22k","new_value":"33k"}))
        .unwrap().run().await.unwrap();
    let result = serde_json::from_value::<edit::Apply>(
        json!({"request":plan["request"],"plan_id":plan["plan_id"]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    assert_eq!(result["verified"], true);
    assert_eq!(
        created["output_sha256"],
        Project::read(&path).unwrap().source.sha256
    );
    let materials =
        serde_json::from_value::<review::Review>(json!({"path":output,"view":"materials"}))
            .unwrap()
            .run()
            .await
            .unwrap();
    assert_eq!(materials["total"], 3);
    assert_eq!(materials["summary"]["duplicate_designators"], 0);
    for row in materials["items"].as_array().unwrap() {
        let expected = if row["designator"] == "U2" {
            "33k"
        } else {
            "10k"
        };
        assert_eq!(row["fields"]["Value"], expected);
        assert_eq!(row["fields"]["Device"], created["device_id"]);
    }
    let copy = Project::read(&output).unwrap();
    let meta = copy
        .log
        .effective()
        .find(|r| r.doc_type == "DEVICE" && r.header["type"] == "META")
        .unwrap();
    assert_eq!(meta.data["attributes"]["Value"], "10k");
    assert_eq!(meta.data["attributes"]["Designator"], "U?");
    for view in ["pins", "pads"] {
        let comparison = serde_json::from_value::<compare_library::Compare>(json!({
            "path":path,"other_path":output,"device_id":created["device_id"],
            "other_device_id":created["device_id"],"view":view
        }))
        .unwrap()
        .run()
        .await
        .unwrap();
        assert_eq!(comparison["total"], 2);
        assert!(
            comparison["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|v| v["status"] == "same_fields")
        );
    }
}

#[test]
fn extra_instances_require_exact_pages_unique_names_and_representable_coordinates() {
    let (dir, args) = repeated();
    for (i, key, value) in [
        (0, "x", json!(100)), // Same center as U1 on the same page.
        (0, "page", json!("Second")),
        (0, "value", json!(" ")),
        (1, "designator", json!("U1")),
        (1, "designator", json!("U2")),
        (1, "designator", json!(format!("{}1", "A".repeat(512)))),
        (1, "designator", json!("R?")),
        (1, "x", json!(i32::MAX)),
        (1, "x", json!(i32::MIN)),
        (1, "y", json!(i32::MAX)),
        (1, "y", json!(i32::MIN)),
    ] {
        let mut bad = args.clone();
        bad["additional_instances"][i][key] = value;
        assert_eq!(preview(&bad).unwrap_err(), INVALID);
    }
    let mut changed = preview(&args).unwrap();
    changed["request"]["additional_instances"][1]["x"] = json!(101);
    assert_eq!(apply(&changed).unwrap_err(), STALE);
    assert!(!dir.path().join("design").exists());
}

#[test]
fn readback_checks_other_pages_and_each_attribute_identity() {
    let (_dir, args) = repeated();
    let request = serde_json::from_value::<Request>(args).unwrap();
    let design = request.prepare(1_234_567_890).unwrap();
    let p = edit::publish(&design.base.output, &design.base.files).unwrap();
    assert!(design.verified(&request, &p));
    let extra = &design.instances[2];
    for (id, key) in [
        (&extra.component_id, "x"),
        (&extra.value_attribute_id, "parentId"),
        (&design.base.pages[0].wires[0].line_id, "lineGroup"),
        (&design.base.pages[0].text_ids[0], "value"),
    ] {
        let mut changed = Project::read(&design.base.output).unwrap();
        let record = changed
            .log
            .records
            .iter_mut()
            .find(|row| row.header["id"] == *id)
            .unwrap();
        record.data[key] = json!("changed");
        assert!(!design.verified(&request, &changed));
    }
}
