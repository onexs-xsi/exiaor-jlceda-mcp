use super::*;

fn request(n: usize) -> Value {
    let targets: Vec<_> = (0..n)
        .map(|i| json!({"id":format!("t{i}"),"designator":format!("R{i}")}))
        .collect();
    json!({"project":"示例","project_id":"p","page_id":"sheet",
        "device_id":"system_device","expected_part":"C900","targets":targets})
}

fn snapshot(n: usize) -> Value {
    let items: Vec<_> = (0..n)
        .map(|i| {
            json!({"index":i,"id":format!("t{i}"),"designator":format!("R{i}"),
        "current_part":format!("C{}",100+i),"pin_count":2,"contact_count":1,"route_count":1,
        "reason":"preconditions_observed"})
        })
        .collect();
    json!({"candidate":{"issue":null,"device_id":"system_device","part":"C900","unit":"A","pin_count":2},
        "items":items})
}

#[test]
fn every_size_keeps_rows_and_order_within_native_limits_and_the_same_revision() {
    let window = "f".repeat(64);
    let revision = "a".repeat(64);
    for n in 2..=24 {
        let request: InspectBatch = serde_json::from_value(request(n)).unwrap();
        request.check().unwrap();
        let result = request
            .report(&snapshot(n), &window, &revision, true)
            .unwrap();
        assert_eq!(result["summary"]["for_preview"], n);
        assert_eq!(result["plan_created"], false);
        assert!(result.get("plan_id").is_none());
        let mut index = 0;
        for group in result["groups"].as_array().unwrap() {
            assert_eq!(group["preview"]["id"], "schematic.preview");
            let args = &group["preview"]["args"];
            assert_eq!(args["window_id"], window);
            assert_eq!(args["page_id"], "sheet");
            assert_eq!(args["expected_revision"], revision);
            assert_eq!(args["save"], true);
            let decoded: super::super::super::Request =
                serde_json::from_value(args.clone()).unwrap();
            decoded.validate().unwrap();
            assert_eq!(args["change"]["kind"], "replace_parts");
            assert!(args["change"].get("sub_part").is_none());
            let rows = args["change"]["targets"].as_array().unwrap();
            assert!((2..=6).contains(&rows.len()));
            for (i, row) in rows.iter().enumerate() {
                assert_eq!(group["indices"][i], index);
                assert_eq!(row["id"], format!("t{index}"));
                assert_eq!(row["designator"], format!("R{index}"));
                assert_eq!(row["current_part"], format!("C{}", index + 100));
                index += 1;
            }
        }
        assert_eq!(index, n);
    }
}

#[test]
fn ambiguous_inputs_and_write_options_are_rejected_before_any_query() {
    let valid = |v| serde_json::from_value::<InspectBatch>(v).is_ok_and(|q| q.check().is_ok());
    for n in [0, 1, 25] {
        assert!(!valid(request(n)));
    }
    for (field, value) in [
        ("id", json!("t0")),
        ("designator", json!("r0")),
        ("designator", json!("R?")),
        ("designator", json!(" R4")),
        ("current_part", json!("C100")),
    ] {
        let mut raw = request(2);
        raw["targets"][1][field] = value;
        assert!(!valid(raw));
    }
    for (field, value) in [
        ("expected_part", json!("wrong")),
        ("expected_revision", json!("A".repeat(64))),
        ("save", json!(true)),
        ("page_id", json!(" ")),
        ("sub_part", json!(" ")),
    ] {
        let mut raw = request(2);
        raw[field] = value;
        assert!(!valid(raw));
    }
}

#[test]
fn one_blocked_row_unknown_scope_or_selected_unit_mismatch_prevents_all_groups() {
    let mut req: InspectBatch = serde_json::from_value(request(7)).unwrap();
    for (reason, state) in [
        ("pin_position_mismatch", "incompatible"),
        ("current_part_unverified", "unknown"),
    ] {
        let mut raw = snapshot(7);
        raw["items"][4]["reason"] = json!(reason);
        let report = req.report(&raw, "w", "a", true).unwrap();
        assert_eq!(report["items"][4]["status"], state);
        assert_eq!(report["groups"], json!([]));
        assert_eq!(report["summary"]["for_preview"], 6);
    }
    let report = req.report(&snapshot(7), "w", "a", false).unwrap();
    assert_eq!(report["summary"]["unknown"], 7);
    assert_eq!(report["groups"], json!([]));
    req.sub_part = Some("B".into());
    assert!(req.report(&snapshot(7), "w", "a", true).is_err());
}

#[test]
fn malformed_or_out_of_order_host_evidence_never_constructs_a_review_request() {
    let req: InspectBatch = serde_json::from_value(request(2)).unwrap();
    for (path, value) in [
        ("/items/1/index", json!(0)),
        ("/items/1/designator", json!("R0")),
        ("/items/1/current_part", json!("C900")),
        ("/items/0/current_part", Value::Null),
        ("/items/0/pin_count", json!(1)),
        ("/items/0/route_count", json!(2)),
        ("/items/0/reason", json!("success")),
        ("/candidate/part", json!("C901")),
        ("/candidate/issue", json!("device_changed")),
    ] {
        let mut raw = snapshot(2);
        *raw.pointer_mut(path).unwrap() = value;
        assert!(req.report(&raw, "w", "a", true).is_err(), "{path}");
    }
}
