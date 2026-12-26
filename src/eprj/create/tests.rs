use super::*;
use std::fs;
use tempfile::TempDir;

fn project() -> (TempDir, Value) {
    let root = tempfile::tempdir().unwrap();
    let args = json!({"output_dir":root.path().join("目录工程"),"schematic":"方案甲","pages":[
        {"title":"P1","texts":[{"x":12,"y":-24,"value":"信号||电源\n\"A\""}],
         "wires":[{"start":[20,-20],"end":[160,-20],"net":"信号|A"}]},
        {"title":"第二页","wires":[{"start":[0,5],"end":[0,40],"net":"信号|A"}]}
    ]});
    (root, args)
}

fn preview(args: &Value) -> Outcome {
    serde_json::from_value::<Request>(args.clone())
        .unwrap()
        .preview()
}

fn apply(preview: &Value) -> Outcome {
    serde_json::from_value::<Apply>(
        json!({"request":preview["request"],"plan_id":preview["plan_id"]}),
    )
    .unwrap()
    .apply()
}

#[test]
fn net_names_use_utf8_bytes_and_preserve_only_editable_exact_names() {
    let (dir, mut args) = project();
    for name in [
        "n".repeat(512),
        format!("{}ab", "电".repeat(170)),
        "电 源".into(),
        "DaTa:信号".into(),
    ] {
        args["pages"][0]["wires"][0]["net"] = json!(name);
        assert_eq!(
            preview(&args).unwrap()["request"]["pages"][0]["wires"][0]["net"],
            name
        );
    }
    for name in [
        "n".repeat(513),
        "电".repeat(171),
        "".into(),
        "　".into(),
        " NET".into(),
        "NET　".into(),
        "A\tB".into(),
        "A\nB".into(),
        "A\0B".into(),
        "A\u{0085}B".into(),
    ] {
        args["pages"][0]["wires"][0]["net"] = json!(name);
        assert_eq!(preview(&args).unwrap_err(), INVALID);
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[tokio::test]
async fn only_exact_shared_endpoints_on_one_sheet_require_equal_explicit_names() {
    let (dir, mut args) = project();
    args["pages"][0]["wires"] = json!([
        {"start":[0,0],"end":[10,0],"net":"SIG"},
        {"start":[0,10],"end":[0,0],"net":"sig"},
        {"start":[0,0],"end":[-10,0],"net":"OTHER"}
    ]);
    assert_eq!(preview(&args).unwrap_err(), NET_CONFLICT);
    args["pages"][0]["wires"][2]["net"] = json!("SIG");
    assert_eq!(preview(&args).unwrap_err(), NET_CONFLICT);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);

    args["pages"][0]["wires"][1]["net"] = json!("SIG");
    let wires = args["pages"][0]["wires"].as_array_mut().unwrap();
    wires.push(json!({"start":[3,-5],"end":[3,5],"net":"CROSS"}));
    wires.push(json!({"start":[7,0],"end":[7,5],"net":"TOUCH"}));
    args["pages"][1]["wires"] = json!([{"start":[0,0],"end":[10,0],"net":"OTHER"}]);
    let plan = preview(&args).unwrap();
    let mut changed = plan.clone();
    changed["request"]["pages"][0]["wires"][2]["net"] = json!("OTHER");
    assert_eq!(apply(&changed).unwrap_err(), NET_CONFLICT);
    let result = apply(&plan).unwrap();
    assert_eq!(result["verified"], true);
    let groups = serde_json::from_value::<crate::eprj::connections::Inspect>(
        json!({"path":args["output_dir"],"view":"nets"}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    assert_eq!(groups["total"], 4);
    assert_eq!(groups["summary"]["issues"], 0);
    assert!(
        groups["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|g| g["net"] == "SIG" && g["segments"] == 3)
    );
}

#[tokio::test]
async fn a_full_length_multibyte_net_round_trips_through_review_connections_and_rename() {
    let (dir, mut args) = project();
    let name = format!("DaTa: {}AB", "线".repeat(168));
    assert_eq!(name.len(), 512);
    args["pages"][0]["wires"][0]["net"] = json!(name);
    let created = apply(&preview(&args).unwrap()).unwrap();
    assert_eq!(created["verified"], true);
    let page = &created["pages"][0];
    let read = json!({"path":args["output_dir"],"document_id":page["document_id"],"view":"nets","net":name});
    let review = serde_json::from_value::<crate::eprj::review::Review>(read.clone())
        .unwrap()
        .run()
        .await
        .unwrap();
    let groups = serde_json::from_value::<crate::eprj::connections::Inspect>(read)
        .unwrap()
        .run()
        .await
        .unwrap();
    for result in [review, groups] {
        assert_eq!(result["total"], 1);
        assert_eq!(result["items"][0]["net"], name);
    }
    let rename=serde_json::from_value::<crate::eprj::wiring::Request>(json!({
        "path":args["output_dir"],"output_dir":dir.path().join("renamed"),"document_id":page["document_id"],
        "change":{"kind":"rename_wire","wire_id":page["wires"][0]["wire_id"],"old_net":name,"new_net":"电源"}
    })).unwrap().run().await.unwrap();
    let result = serde_json::from_value::<crate::eprj::wiring::Apply>(json!({
        "request":rename["request"],"plan_id":rename["plan_id"]
    }))
    .unwrap()
    .run()
    .await
    .unwrap();
    assert_eq!(result["verified"], true);
    assert_eq!(result["change"]["old_net"], name);
    assert_eq!(
        result["connections"]["after"]["target_group"]["net"],
        "电源"
    );
}

#[tokio::test]
async fn two_pages_round_trip_and_work_with_existing_file_views() {
    let (dir, args) = project();
    let output = dir.path().join("目录工程");
    let plan = preview(&args).unwrap();
    assert!(!output.exists());
    let result = apply(&plan).unwrap();
    assert_eq!(result["verified"], true);
    assert_eq!(result["pages"], plan["pages"]);
    let entry = output.join("目录工程.eprj3");
    let project = Project::read(&entry).unwrap();
    assert_eq!(project.name, "目录工程");
    assert_eq!(project.source.sha256, result["output_sha256"]);
    assert_eq!(project.source.files.len(), 5);
    assert_eq!(
        fs::metadata(output.join("sch/方案甲/方案甲.evar"))
            .unwrap()
            .len(),
        0
    );
    let net = serde_json::from_value::<crate::eprj::review::Review>(
        json!({"path":entry,"view":"nets","net":"信号|A"}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    assert_eq!(net["total"], 2);
    assert_eq!(net["items"][0]["same_name_page_count"], 2);
    let text = serde_json::from_value::<crate::eprj::Records>(
        json!({"path":output,"document_id":result["pages"][0]["document_id"],
        "record_id":result["pages"][0]["text_ids"][0]}),
    )
    .unwrap()
    .run()
    .await
    .unwrap();
    assert_eq!(
        text["items"][0]["data"]["value"],
        args["pages"][0]["texts"][0]["value"]
    );
    assert_eq!(apply(&plan).unwrap_err(), crate::outputs::EXISTS);
}

#[test]
fn deterministic_distinct_ids_and_explicit_parent_links() {
    let (_dir, args) = project();
    let request = serde_json::from_value::<Request>(args).unwrap();
    let plan = request.prepare(1_234_567_890).unwrap();
    let other = request.prepare(1_234_567_891).unwrap();
    assert_ne!(plan.id, other.id);
    assert_eq!(json!(plan.pages), json!(other.pages));
    let ids = &plan.pages[0].wires[0];
    let mut seen = BTreeSet::new();
    for id in [
        &plan.board,
        &plan.schematic,
        &plan.pages[0].document_id,
        &plan.pages[1].document_id,
        &ids.wire_id,
        &ids.line_id,
        &ids.attribute_id,
        &plan.pages[0].text_ids[0],
    ] {
        assert!(seen.insert(id));
        assert_eq!(id.len(), 16);
        assert!(
            id.bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        );
    }
    let mut output = edit::publish(&plan.output, &plan.files).unwrap();
    assert!(plan.verified(&request, &output));
    let line = output
        .log
        .records
        .iter_mut()
        .find(|r| r.header["id"] == ids.line_id)
        .unwrap();
    line.data["lineGroup"] = json!("wrong");
    assert!(!plan.verified(&request, &output));
    output
        .log
        .records
        .iter_mut()
        .find(|r| r.header["id"] == ids.line_id)
        .unwrap()
        .data["lineGroup"] = json!(ids.wire_id);
    output
        .profile
        .iter_mut()
        .find(|r| r["id"] == plan.pages[0].document_id)
        .unwrap()["fields"]["schematic_uuid"] = json!("wrong");
    assert!(!plan.verified(&request, &output));
}

#[test]
fn rejects_invalid_paths_unsafe_or_duplicate_names_and_degenerate_wires() {
    let (dir, args) = project();
    for title in [
        "",
        "p1",
        "../escape",
        "..",
        "CON",
        "bad:name",
        "bad/part",
        " AUX",
        "x.",
    ] {
        let mut bad = args.clone();
        bad["pages"][1]["title"] = json!(title);
        assert!(preview(&bad).is_err(), "{title}");
    }
    for path in ["relative", "missing/child", "parent/../new"] {
        let mut bad = args.clone();
        bad["output_dir"] = if path == "relative" {
            json!(path)
        } else {
            json!(dir.path().join(path))
        };
        assert!(preview(&bad).is_err());
    }
    let mut bad = args.clone();
    bad["pages"][0]["wires"][0]["end"] = json!([20, -20]);
    assert_eq!(preview(&bad).unwrap_err(), INVALID);
    bad["pages"] = json!([]);
    assert_eq!(preview(&bad).unwrap_err(), INVALID);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn expired_or_changed_creation_never_publishes() {
    let (dir, mut args) = project();
    args["pages"] = json!([{"title":"空白页"}]);
    let plan = preview(&args).unwrap();
    let mut expired = plan.clone();
    expired["plan_id"] = json!(format!("1-{}", "a".repeat(64)));
    assert_eq!(apply(&expired).unwrap_err(), STALE);
    let mut changed = plan.clone();
    changed["request"]["pages"][0]["title"] = json!("其他");
    assert_eq!(apply(&changed).unwrap_err(), STALE);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    assert_eq!(apply(&plan).unwrap()["verified"], true);
}
