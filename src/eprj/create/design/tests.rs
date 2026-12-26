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
