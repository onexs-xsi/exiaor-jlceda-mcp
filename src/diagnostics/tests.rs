use super::{
    storage::{self, Status, Task},
    *,
};
use std::{fs, path::Path};

const NOW: u64 = 500_000;

fn event(at: u64) -> Event {
    Event::new(Scene::Console, Some(("src/console/queue.rs", 17)), at)
}

#[test]
fn panic_projection_discards_external_locations_and_accepts_only_release_ids() {
    let entry = Event::new(
        Scene::Serve,
        Some(("personal/private-project.rs", 741)),
        NOW,
    );
    let value = json!(entry);
    assert_eq!(value.as_object().unwrap().len(), 9);
    assert_eq!(value["kind"], "panic");
    assert_eq!(value["scene"], "serve");
    assert_eq!(value["module"], "other");
    assert_eq!(value["site"], 0);
    assert_eq!(value["hour_utc"], NOW);
    assert!(!value.to_string().contains("personal"));
    assert_eq!(json!(event(NOW))["site"], 2);
    assert_eq!(json!(event(NOW))["module"], "console");
    assert_eq!(revision(Some("123456abcdef")), "123456abcdef");
    assert_eq!(revision(Some(&"a".repeat(40))), "aaaaaaaaaaaa");
    for rejected in [
        None,
        Some("abc"),
        Some("123456ABCDEF"),
        Some("123456abcdef-branch"),
        Some(&format!("{}X", "0".repeat(39))),
    ] {
        assert_eq!(revision(rejected), "unknown");
    }
}

#[test]
fn nested_sites_are_grouped_without_including_file_names_or_matching_unlisted_paths() {
    for (file, module) in [
        (r"src\editor\save\group.rs", "editor"),
        ("src/eprj/log.rs", "file"),
        ("src/pcb/export/pads.rs", "pcb"),
        ("src/state/recheck.rs", "state"),
        ("src/parts/quantity.rs", "parts"),
        ("src/report/analysis.rs", "schematic"),
        ("src/structure/evidence.rs", "project"),
        (r"src\terminal\batch\progress\status.rs", "terminal"),
        ("src/schematic_index.rs", "schematic"),
        ("src/edit/batch_replace/inspect.rs", "schematic"),
        ("src/review/archive/difference.rs", "schematic"),
        ("src/export/transfer.rs", "project"),
        ("src/parts/select.rs", "parts"),
        ("src/parts/binding.rs", "parts"),
        ("src/board_compare/changes.rs", "pcb"),
        ("src/pcb/assembly/table.rs", "pcb"),
        ("src/pcb/pad_route/group.rs", "pcb"),
        ("src/pcb/export/step.rs", "pcb"),
        ("src/eprj/batch/titles.rs", "file"),
        ("src/eprj/requirements/evidence.rs", "file"),
        ("src/pcb/pad_route/group/tests.rs", "other"),
        ("tests/export/transfer.rs", "other"),
        (r"external\src\export\transfer.rs", "other"),
        ("src/x/../export/transfer.rs", "other"),
        ("src/parts/unlisted.rs", "other"),
        ("src/eprj/unlisted.rs", "other"),
        ("external/src/eprj/log.rs", "other"),
    ] {
        let item = json!(Event::new(Scene::Serve, Some((file, 33)), NOW));
        assert_eq!(item["module"], module);
        assert_eq!(item["site"], if module == "other" { 0 } else { 3 });
        assert!(!item.to_string().contains(".rs"));
    }
}

#[test]
fn feature_entry_modules_have_reviewed_diagnostic_groups() {
    // Catch new conventional declarations at these feature entry points.
    // Use only build-time text in tests, never discover paths while reporting.
    for (dir, declarations) in [
        ("src", include_str!("../main.rs")),
        ("src/plugin", include_str!("../plugin.rs")),
        ("src/update", include_str!("../update.rs")),
        ("src/edit", include_str!("../edit.rs")),
        ("src/parts", include_str!("../parts.rs")),
        (
            "src/parts/library_create",
            include_str!("../parts/library_create.rs"),
        ),
        (
            "src/parts/library_place",
            include_str!("../parts/library_place.rs"),
        ),
        ("src/board_compare", include_str!("../board_compare.rs")),
        (
            "src/board_compare/eco",
            include_str!("../board_compare/eco.rs"),
        ),
        (
            "src/board_compare/eco/evidence",
            include_str!("../board_compare/eco/evidence.rs"),
        ),
        (
            "src/board_compare/review",
            include_str!("../board_compare/review.rs"),
        ),
        ("src/export", include_str!("../export.rs")),
        ("src/pcb", include_str!("../pcb.rs")),
        ("src/pcb/pad_route", include_str!("../pcb/pad_route.rs")),
        ("src/eprj", include_str!("../eprj.rs")),
    ] {
        for line in declarations.lines() {
            let item = line
                .trim_start_matches("pub(crate) ")
                .trim_start_matches("pub ");
            let Some(name) = item.strip_prefix("mod ").and_then(|s| s.strip_suffix(';')) else {
                continue;
            };
            // console_queue is a test alias. diagnostics uses mod.rs.
            if matches!(name, "tests" | "console_queue" | "diagnostics") {
                continue;
            }
            let file = format!("{dir}/{name}.rs");
            assert!(!matches!(classify(&file, 1).0, Module::Other), "{file}");
        }
    }
}

#[test]
fn reading_a_journal_never_infers_an_old_revision_from_a_new_event() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("diagnostics");
    let mut previous = event(NOW);
    previous.revision = "unknown".into();
    storage::record(&root, previous);
    let mut next = event(NOW);
    next.revision = "abc123def456".into();
    storage::record(&root, next);
    let mut revisions: Vec<_> = storage::run(Some(&root), Task::History(NOW))
        .events
        .into_iter()
        .map(|item| item.revision)
        .collect();
    revisions.sort();
    assert_eq!(revisions, ["abc123def456", "unknown"]);
}

#[test]
fn manual_probe_counts_catalog_without_executing_candidates_or_creating_state() {
    let tmp = tempfile::tempdir().unwrap();
    let store = tmp.path().join("diagnostics");
    let cli = tmp.path().join("local candidate.exe");
    fs::write(&cli, "private marker").unwrap();
    let value = snapshot(Some(&cli), Some(&store));
    assert_eq!(value["cli"], "available");
    assert_eq!(value["schema"], 2);
    assert_eq!(value.get("cli_file_version"), Some(&Value::Null));
    assert_eq!(value["storage"], "absent");
    assert!(!store.exists());
    assert!(!value.to_string().contains("private"));
    assert!(!value.to_string().contains("candidate"));
    let missing = snapshot(None, None);
    assert_eq!(missing["cli"], "unavailable");
    assert_eq!(missing.get("cli_file_version"), Some(&Value::Null));
    assert_eq!(
        snapshot(Some(Path::new("//invalid/share/application")), None)["cli"],
        "unavailable"
    );
    let total: u64 = value["capabilities"]
        .as_object()
        .unwrap()
        .values()
        .map(|v| v["read"].as_u64().unwrap() + v["write"].as_u64().unwrap())
        .sum();
    assert_eq!(total as usize, CATALOG.len());
}

#[test]
fn only_the_latest_slots_survive_and_expiry_never_creates_an_empty_folder() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("diagnostics");
    let run = |task| storage::run(Some(&root), task);
    assert!(run(Task::History(NOW)).events.is_empty());
    assert!(!root.exists());
    for i in 0..LIMIT + 2 {
        storage::record(&root, event(NOW + i as u64));
    }
    let actual = run(Task::History(NOW + LIMIT as u64 + 1));
    assert!(matches!(actual.status, Status::Ok));
    assert_eq!(actual.events.len(), LIMIT);
    assert_eq!(actual.events[0].hour_utc, NOW + LIMIT as u64 + 1);
    assert_eq!(actual.events.last().unwrap().hour_utc, NOW + 2);
    assert_eq!(run(Task::History(NOW + HOURS + 2)).removed, 1);
    assert_eq!(run(Task::Clear).removed, LIMIT - 1);
    assert_eq!(run(Task::Clear).removed, 0);
}

#[test]
fn a_clock_step_back_hides_an_event_without_purging_or_replacing_it() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("diagnostics");
    let run = |task| storage::run(Some(&root), task);
    storage::record(&root, event(NOW + 1));
    let early = run(Task::History(NOW));
    assert!(matches!(early.status, Status::Partial));
    assert!(early.events.is_empty());
    assert_eq!(early.removed, 0);
    for _ in 0..LIMIT {
        storage::record(&root, event(NOW));
    }
    let back = run(Task::History(NOW + 1));
    assert!(matches!(back.status, Status::Ok));
    assert_eq!(back.events.len(), LIMIT);
    assert_eq!(back.events[0].hour_utc, NOW + 1);
    assert_eq!(run(Task::Clear).removed, LIMIT);
}

#[test]
fn bursts_use_local_file_times_to_keep_recent_sites_without_more_report_fields() {
    use std::time::Duration;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("diagnostics");
    for i in 0..LIMIT + 2 {
        let mut item = event(NOW);
        item.site = (i + 1) as u16;
        storage::record(&root, item);
        // Keep ties deterministic, even on filesystems with a coarse clock.
        let slot = LIMIT - 1 - i % LIMIT;
        let file = fs::OpenOptions::new()
            .write(true)
            .open(root.join(format!("panic-{slot}.v1")))
            .unwrap();
        file.set_modified(UNIX_EPOCH + Duration::from_secs(1_700_000_000 + i as u64 * 10))
            .unwrap();
    }
    let recent = storage::run(Some(&root), Task::History(NOW));
    assert_eq!(
        recent.events.iter().map(|e| e.site).collect::<Vec<_>>(),
        [10, 9, 8, 7, 6, 5, 4, 3]
    );
    for entry in recent.events {
        assert_eq!(json!(entry).as_object().unwrap().len(), 9);
    }
}

#[test]
fn damaged_foreign_and_linked_records_do_not_become_events_or_deletion_targets() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("diagnostics");
    storage::record(&root, event(NOW));
    let own = root.join(format!("panic-{}.v1", LIMIT - 1));
    let raw = fs::read_to_string(&own).unwrap();
    let foreign = root.join("unrelated.txt");
    fs::write(&foreign, &raw).unwrap();
    fs::hard_link(&foreign, root.join("panic-0.v1")).unwrap();
    fs::write(root.join("panic-1.v1"), raw.replace(VERSION, "private")).unwrap();
    fs::write(
        root.join("panic-2.v1"),
        raw.replace("panic\",", "panic\",\"extra\":\"private\","),
    )
    .unwrap();
    fs::write(root.join("panic-3.v1"), "private").unwrap();
    fs::write(root.join("panic-4.v1"), vec![b'a'; 4096]).unwrap();
    fs::create_dir(root.join("panic-5.v1")).unwrap();
    let seen = storage::run(Some(&root), Task::History(NOW));
    assert!(matches!(seen.status, Status::Partial));
    assert_eq!(seen.events.len(), 1);
    let clear = storage::run(Some(&root), Task::Clear);
    assert!(matches!(clear.status, Status::Partial));
    assert_eq!(clear.removed, 1);
    assert_eq!(fs::read_to_string(foreign).unwrap(), raw);
    assert_eq!(fs::read_to_string(root.join("panic-0.v1")).unwrap(), raw);
    assert_eq!(
        fs::read_to_string(root.join("panic-3.v1")).unwrap(),
        "private"
    );
    assert!(!own.exists());
}

#[cfg(any(unix, windows))]
#[test]
fn redirection_cannot_export_or_delete_another_directories_records() {
    #[cfg(unix)]
    use std::os::unix::fs::symlink as link;
    #[cfg(windows)]
    use std::os::windows::fs::symlink_dir as link;
    let tmp = tempfile::tempdir().unwrap();
    let own = tmp.path().join("diagnostics");
    let redirected = tmp.path().join("linked");
    storage::record(&own, event(NOW));
    if let Err(e) = link(&own, &redirected) {
        if cfg!(windows) && e.raw_os_error() == Some(1314) {
            return; // No symlink privilege on this runner.
        }
        panic!("cannot create synthetic directory link");
    }
    let report = storage::run(Some(&redirected), Task::Clear);
    assert!(matches!(report.status, Status::Unavailable));
    storage::record(&redirected, event(NOW + 1));
    let seen = storage::run(Some(&own), Task::History(NOW + 1));
    assert_eq!(seen.events.len(), 1);
    assert_eq!(seen.events[0].hour_utc, NOW);
    let file = format!("panic-{}.v1", LIMIT - 1);
    assert!(local_cli_candidate(&own.join(&file)));
    assert!(!local_cli_candidate(&redirected.join(file)));
}
