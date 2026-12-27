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
fn manual_probe_counts_the_compiled_catalog_without_reading_files_or_creating_state() {
    let tmp = tempfile::tempdir().unwrap();
    let store = tmp.path().join("diagnostics");
    let cli = tmp.path().join("local candidate.exe");
    fs::write(&cli, "private marker").unwrap();
    let value = snapshot(Some(&cli), Some(&store));
    assert_eq!(value["cli"], "available");
    assert_eq!(value["storage"], "absent");
    assert!(!store.exists());
    assert!(!value.to_string().contains("private"));
    assert!(!value.to_string().contains("candidate"));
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
}
