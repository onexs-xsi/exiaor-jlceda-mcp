use super::*;

fn row(rule: &str, ids: &[&str]) -> Value {
    let objects: Vec<_> = ids
        .iter()
        .map(|id| json!({"id":id,"sheet":"page","object_type":null,"net":null,"verified":true}))
        .collect();
    json!({"rule":rule,"native_type":"connectivity","net":null,"objects":objects,"objects_complete":!ids.is_empty()})
}
fn archive(rows: Vec<Value>, gate: bool) -> Archive {
    let count = rows.len();
    serde_json::from_value(json!({"format":FORMAT,"project_id":"p","document":{"kind":"schematic","schematic_id":"s","page_id":"page"},
        "editor_version":"4.1","mode":"ONLINE","captured_at":10,"source_revision":"a".repeat(64),
        "result_digest":if count==0{outputs::sha256(b"[]")}else{"d".repeat(64)}, "batch_id":"b".repeat(64),
        "native":{"method":"schematic_strict_details_gate_details","gate_passed":gate},
        "native_scope":"current_schematic","source_guard_scope":"active_page_only","detail_count":count,"rows":rows})).unwrap()
}
fn query() -> Compare {
    serde_json::from_value(json!({"current":{"path":"unused.json","sha256":"a".repeat(64)}}))
        .unwrap()
}

#[test]
fn membership_is_order_independent_and_unique_rows_compare_in_either_direction() {
    let before = archive(vec![row("shared", &["a", "b"]), row("old", &["c"])], false);
    let after = archive(vec![row("new", &["d"]), row("shared", &["b", "a"])], false);
    assert!(before.valid() && after.valid());
    let r = difference::report(&after, Some(&before), &query());
    assert_eq!(
        r["summary"],
        json!({"appeared":1,"persisted":1,"disappeared":1,"observed":0,"unknown":0})
    );
    let mut q = query();
    q.object_id = Some("c".into());
    q.status = Some(Status::Disappeared);
    let filtered = difference::report(&after, Some(&before), &q);
    assert_eq!(filtered["total"], 1);
    assert_eq!(filtered["items"][0]["current_count"], 0);
    assert!(filtered["items"][0]["current"].is_null());
    assert_eq!(filtered["summary"], r["summary"]);
    assert_eq!(
        difference::report(&after, None, &query())["summary"]["observed"],
        2
    );
}
#[test]
fn ambiguous_unknown_membership_does_not_manufacture_disappearances() {
    let before = archive(
        vec![row("r", &["x"]), row("r", &["x"]), row("s", &["y"])],
        false,
    );
    let after = archive(
        vec![row("r", &["x"]), row("s", &[]), row("other", &["a"])],
        false,
    );
    let r = difference::report(&after, Some(&before), &query());
    assert_eq!(r["summary"]["appeared"], 1);
    assert_eq!(r["summary"]["unknown"], 3);
    let rows = r["items"].as_array().unwrap();
    let duplicate = rows
        .iter()
        .find(|r| r["reason"] == "duplicate_identity")
        .unwrap();
    assert_eq!(duplicate["previous_count"], 2);
    assert_eq!(duplicate["current_count"], 1);
    let unresolved = rows
        .iter()
        .find(|r| r["reason"] == "unresolved_matching_rule")
        .unwrap();
    assert!(unresolved["current_count"].is_null());
    let mut q = query();
    q.status = Some(Status::Unknown);
    q.page.limit = 1;
    let first = difference::report(&after, Some(&before), &q);
    assert_eq!(first["next_offset"], 1);
    q.page.offset = 1;
    assert_ne!(
        difference::report(&after, Some(&before), &q)["items"],
        first["items"]
    );
}
#[test]
fn count_only_or_missing_timestamp_and_partial_rules_cannot_assert_absence() {
    let empty = archive(vec![], false);
    let partial = difference::report(&empty, None, &query());
    assert_eq!(partial["items"][0]["reason"], "native_check_incomplete");
    assert!(partial["items"][0]["current_count"].is_null());
    let complete = archive(vec![row("r", &["p"])], false);
    assert_eq!(
        difference::report(&empty, Some(&complete), &query())["summary"]["disappeared"],
        0
    );
    let mut pcb = archive(vec![], true);
    pcb.document = Document::Pcb {
        pcb_id: "b".to_string(),
    };
    pcb.native_scope = "active_pcb".into();
    pcb.source_guard_scope = "active_pcb".into();
    for (state, failed, reported, stamp, ok) in [
        ("passed", 0, 0, Some(5), true),
        ("passed", 0, 0, None, false),
        ("failed", 0, 3, Some(5), false),
        ("incomplete", 1, 0, Some(5), false),
    ] {
        pcb.native = Native::PcbFreshDetailedReadback {
            state: state.into(),
            failed_rules: failed,
            reported_violations: reported,
            checked_at: stamp,
        };
        pcb.batch_id = stamp.map(|_| "c".repeat(64));
        assert!(pcb.valid());
        assert_eq!(pcb.complete(), ok);
    }
}

fn write_capture(dir: &std::path::Path, name: &str, a: &Archive) -> Value {
    let path = dir.join(name);
    let bytes = serde_json::to_vec(a).unwrap();
    let hash = outputs::publish(&outputs::check_file(&path, "json").unwrap(), &bytes).unwrap();
    json!({"path":path,"sha256":hash})
}
#[tokio::test]
async fn compare_rereads_digests_scope_filters_and_snapshot_and_rejects_duplicate_fields() {
    let temp = tempfile::tempdir().unwrap();
    let mut a = archive(vec![row("r", &["a"]), row("s", &["b"])], false);
    let file = write_capture(temp.path(), "first.json", &a);
    let run = |args: Value| serde_json::from_value::<Compare>(args).unwrap().run();
    let r = run(json!({"current":file,"limit":1})).await.unwrap();
    assert_eq!(r["next_offset"], 1);
    let s = &r["snapshot_id"];
    assert!(
        run(json!({"current":file,"expected_snapshot":s,"limit":1,"offset":1}))
            .await
            .is_ok()
    );
    assert_eq!(
        run(json!({"current":file,"expected_snapshot":s,"rule":"r"}))
            .await
            .unwrap_err()
            .code,
        "drc_archive_snapshot_changed"
    );
    let mut bad = file.clone();
    bad["sha256"] = json!("0".repeat(64));
    assert_eq!(
        run(json!({"current":bad})).await.unwrap_err().code,
        "drc_archive_digest_mismatch"
    );
    a.project_id = "another".into();
    let other = write_capture(temp.path(), "other.json", &a);
    assert_eq!(
        run(json!({"current":other,"previous":file}))
            .await
            .unwrap_err()
            .code,
        "drc_archive_scope_mismatch"
    );
    let raw = serde_json::to_string(&a).unwrap().replacen(
        "\"captured_at\":10",
        "\"captured_at\":10,\"captured_at\":10",
        1,
    );
    let p = temp.path().join("invalid.json");
    fs::write(&p, raw.as_bytes()).unwrap();
    assert_eq!(
        run(json!({"current":{"path":p,"sha256":outputs::sha256(raw.as_bytes())}}))
            .await
            .unwrap_err()
            .code,
        "invalid_drc_archive"
    );
}
