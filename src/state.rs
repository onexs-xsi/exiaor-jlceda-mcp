//! Private per-user operation records. Never overwrite an intent, result or backup.
use std::{
    cell::Cell,
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};

use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    edit::{check_expiry, epoch},
    outputs::{publish, sha256},
};

pub(crate) mod observations;
pub(crate) mod pcb_evidence;
mod recheck;
mod records;
pub(crate) mod removal;
pub(crate) mod replacement;
pub use recheck::Recheck;
#[path = "board_compare/cache.rs"]
pub(crate) mod board_observations;
#[path = "board_compare/review_cache.rs"]
pub(crate) mod board_reviews;
pub(crate) mod storage;
pub use records::History;
use records::status;
use storage::{check, directory};

const IO_ERROR: Problem = Problem {
    code: "state_error",
    message: "Cannot access the private operation directory. Check EXIAOR_JLCEDA_STATE or the current user's local application data directory.",
};
const BUSY: Problem = Problem {
    code: "project_busy",
    message: "Another edit holds this project's local file lock. Check the other operation first.",
};
const CONSUMED: Problem = Problem {
    code: "plan_consumed",
    message: "This plan already has a record. Check operation.status. Do not replay it.",
};
pub const UNKNOWN: Problem = Problem {
    code: "outcome_unknown",
    message: "Cannot confirm the final result. Check operation.status and the live document before taking any further action. Do not retry this plan.",
};

pub fn parse_plan(id: &str) -> Result<u64, Problem> {
    let bad = Problem {
        code: "invalid_plan",
        message: "Use a complete plan ID from the preview.",
    };
    let (epoch, hash) = id.split_once('-').ok_or(bad)?;
    if epoch.is_empty()
        || (epoch.len() > 1 && epoch.starts_with('0'))
        || epoch.len() > 20
        || !epoch.bytes().all(|x| x.is_ascii_digit())
        || hash.len() != 64
        || !hash
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return Err(bad);
    }
    epoch.parse().map_err(|_| bad)
}

fn root() -> Result<PathBuf, Problem> {
    let base = std::env::var_os("EXIAOR_JLCEDA_STATE")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(|b| PathBuf::from(b).join(crate::NAME)))
        .or_else(|| {
            std::env::var_os("HOME")
                .map(|b| PathBuf::from(b).join(".local/state").join(crate::NAME))
        })
        .filter(|p| p.is_absolute())
        .ok_or(IO_ERROR)?;
    Ok(base.join("operations"))
}

// Lease::begin and operation.cancel share exactly one atomic claim. Neither
// creates a record on preview, and a crash never frees a consumed plan ID.
fn claim(path: &Path) -> Result<(), Problem> {
    if !check(path.parent().ok_or(IO_ERROR)?, true)? {
        return Err(IO_ERROR);
    }
    storage::builder().create(path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            CONSUMED
        } else {
            IO_ERROR
        }
    })?;
    check(path, true)?.then_some(()).ok_or(IO_ERROR)
}

// UI changes must not race a document save or another planned edit using
// the same state directory. They do not consume a document plan.
pub(crate) fn project_lock(project: &str) -> Result<File, Problem> {
    project_lock_at(&root()?, project)
}

fn project_lock_at(base: &Path, project: &str) -> Result<File, Problem> {
    directory(base)?;
    let lock = base.join(format!("{}.lock", sha256(project.as_bytes())));
    check(&lock, false)?;
    let mut options = OpenOptions::new();
    storage::private_file(&mut options);
    let file = options
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&lock)
        .map_err(|_| IO_ERROR)?;
    storage::regular(&file)?;
    file.try_lock().map_err(|_| BUSY)?;
    Ok(file)
}

pub struct Lease {
    _lock: File,
    path: PathBuf,
    started: Cell<bool>,
    pending: Cell<Option<PathBuf>>,
}

impl Lease {
    pub fn acquire(project: &str, id: &str) -> Result<Self, Problem> {
        Self::at(&root()?, project, id)
    }

    fn at(base: &Path, project: &str, id: &str) -> Result<Self, Problem> {
        parse_plan(id)?;
        let file = project_lock_at(base, project)?;
        let path = base.join(id);
        if check(&path, true)? {
            return Err(CONSUMED);
        }
        Ok(Self {
            _lock: file,
            path,
            started: Cell::new(false),
            pending: Cell::new(None),
        })
    }

    pub fn begin(&self, source: &str, record: Value) -> Result<(), Problem> {
        self.begin_with_pages(source, record, &[])
    }

    // Sibling files use a fixed index. No filename comes from the editor.
    pub(crate) fn begin_with_pages(
        &self,
        source: &str,
        mut record: Value,
        pages: &[String],
    ) -> Result<(), Problem> {
        if !pages.is_empty()
            && (record["operation"] != "save_pages"
                || record["related_pages"]
                    .as_array()
                    .is_none_or(|a| a.len() != pages.len()))
        {
            return Err(IO_ERROR);
        }
        claim(&self.path)?;
        for (i, raw) in pages.iter().enumerate() {
            let path = self.path.join(format!("related-{i}.txt"));
            let hash = publish(&path, raw.as_bytes())?;
            record["related_pages"][i]["backup_sha256"] = json!(hash);
        }
        let hash = publish(&self.path.join("before.txt"), source.as_bytes())?;
        record["backup_sha256"] = json!(hash);
        publish(
            &self.path.join("intent.json"),
            record.to_string().as_bytes(),
        )?;
        let id = self
            .path
            .file_name()
            .and_then(|id| id.to_str())
            .ok_or(IO_ERROR)?;
        self.pending.set(crate::desktop::pending_edit(id)?);
        self.started.set(true);
        Ok(())
    }

    pub fn finish(&self, receipt: &Value) -> Result<(), Problem> {
        if !self.started.get() || !matches!(check(&self.path, true), Ok(true)) {
            return Err(UNKNOWN);
        }
        publish(
            &self.path.join("result.json"),
            receipt.to_string().as_bytes(),
        )
        .map_err(|_| UNKNOWN)?;
        if !crate::mcp::unverified_write(receipt)
            && let Some(path) = self.pending.take()
        {
            let _ = fs::remove_file(path);
        }
        Ok(())
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Status {
    /// Exact plan ID supplied to a desktop edit or local cancellation.
    /// Reads one local receipt. Checks the backup digest and original revision,
    /// without opening the editor, restoring content or repeating the operation.
    plan_id: String,
}

impl Action for Status {
    async fn run(self) -> Outcome {
        status(&root()?, &self.plan_id)
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Cancel {
    /// Complete unexpired plan ID from a desktop CLI edit preview.
    /// Anyone holding this exact ID can reserve it locally.
    /// Previews have no registry. The ID alone cannot prove origin or project.
    /// Applies only to this local state directory, never to file operations.
    plan_id: String,
}

fn cancel(base: &Path, id: &str) -> Outcome {
    check_expiry(id)?;
    directory(base)?;
    let path = base.join(id);
    let when = epoch()?;
    let expires = check_expiry(id)?;
    claim(&path)?;
    let result = json!({"plan_id":id,"state":"cancelled","time_unix":when,
        "expires_unix":expires,"scope":"local_desktop_plan_id","project_verified":false});
    publish(&path.join("cancel.json"), result.to_string().as_bytes()).map_err(|_| UNKNOWN)?;
    Ok(result)
}

impl Action for Cancel {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        cancel(&root()?, &self.plan_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn key() -> String {
        format!("1000-{}", "a".repeat(64))
    }
    #[test]
    fn operation_ids_do_not_accept_paths() {
        for bad in ["../outside", "123-ff", "--", "/root", "12-../../", "1-"] {
            assert!(parse_plan(bad).is_err());
        }
        assert_eq!(parse_plan(&key()).unwrap(), 1000);
    }
    #[test]
    fn project_lock_survives_competing_requests_and_prevents_plan_reuse() {
        let tmp = tempfile::tempdir().unwrap();
        let lease = Lease::at(tmp.path(), "project", &key()).unwrap();
        assert!(matches!(
            Lease::at(tmp.path(), "project", &key()),
            Err(BUSY)
        ));
        let (intent, result) = example(&key(), "project", 1);
        lease.begin("original", intent).unwrap();
        assert_eq!(
            status(tmp.path(), &key()).unwrap()["state"],
            "pending_or_unknown"
        );
        lease.finish(&result).unwrap();
        drop(lease);
        assert!(matches!(
            Lease::at(tmp.path(), "project", &key()),
            Err(CONSUMED)
        ));
        let after = status(tmp.path(), &key()).unwrap();
        assert_eq!(after["state"], "verified");
        assert_eq!(after["backup_verified"], true);
        fs::write(tmp.path().join(key()).join("before.txt"), "changed").unwrap();
        assert_eq!(
            status(tmp.path(), &key()).unwrap()["backup_verified"],
            false
        );
    }

    fn example(id: &str, project: &str, when: u64) -> (Value, Value) {
        let rev = sha256(b"revision");
        (
            json!({"time_unix":when,"operation":"add_text","save":true,"revision":rev,
            "project_id":project,"page_id":"p"}),
            json!({"plan_id":id,"page_id":"p","operation":"add_text","state":"verified",
            "before_revision":rev,"verified":true,"saved":true,"primitive_id":"t"}),
        )
    }

    fn fresh() -> String {
        format!("{}-{}", epoch().unwrap() + 300, "d".repeat(64))
    }

    #[test]
    fn local_cancel_and_begin_contend_for_one_atomic_claim() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        let id = fresh();
        let lease = Lease::at(base, "project", &id).unwrap();
        assert_eq!(cancel(base, &id).unwrap()["state"], "cancelled");
        let (intent, result) = example(&id, "project", 1);
        assert_eq!(lease.begin("source", intent), Err(CONSUMED));
        assert_eq!(lease.finish(&result), Err(UNKNOWN));
        assert_eq!(cancel(base, &id), Err(CONSUMED));
        let status = status(base, &id).unwrap();
        assert_eq!(status["state"], "cancelled");
        assert_eq!(status["result"]["project_verified"], false);
        assert!(!base.join(&id).join("before.txt").exists());
        assert!(cancel(base, &key()).is_err());
        assert!(!base.join(key()).exists());
        drop(lease);
        assert!(matches!(Lease::at(base, "project", &id), Err(CONSUMED)));
        let other = format!("{}-{}", epoch().unwrap() + 300, "e".repeat(64));
        let started = Lease::at(base, "project", &other).unwrap();
        started
            .begin("synthetic", example(&other, "project", 2).0)
            .unwrap();
        assert_eq!(cancel(base, &other), Err(CONSUMED));
    }

    #[test]
    fn simultaneous_abort_and_dispatch_cannot_both_win() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        let id = fresh();
        let lease = Lease::at(base, "p", &id).unwrap();
        let start = std::sync::Barrier::new(2);
        let (intent, _) = example(&id, "p", epoch().unwrap());
        let (written, cancelled) = std::thread::scope(|scope| {
            let other = scope.spawn(|| {
                start.wait();
                cancel(base, &id)
            });
            start.wait();
            (lease.begin("mock", intent), other.join().unwrap())
        });
        assert_ne!(written.is_ok(), cancelled.is_ok());
        let dir = base.join(&id);
        assert_eq!(dir.join("intent.json").is_file(), written.is_ok());
        assert_eq!(dir.join("cancel.json").is_file(), cancelled.is_ok());
        assert_eq!(dir.join("before.txt").is_file(), written.is_ok());
        assert_eq!(written.err().or(cancelled.err()), Some(CONSUMED));
    }

    #[test]
    fn history_is_project_scoped_paginated_and_excludes_private_contents() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        for (i, project) in [(1, "p"), (2, "P"), (3, "p"), (4, "p")] {
            let id = format!("{i}-{}", "0".repeat(64));
            let lease = Lease::at(base, project, &id).unwrap();
            let (intent, mut result) = example(&id, project, i);
            lease.begin("private body", intent).unwrap();
            if i == 3 {
                continue;
            }
            if i == 4 {
                result["state"] = json!("rejected");
                result["verified"] = json!(false);
                result["saved"] = json!(false);
            }
            lease.finish(&result).unwrap();
        }
        cancel(base, &fresh()).unwrap();
        let mut q: History = serde_json::from_value(json!({"project_id":"p","limit":2})).unwrap();
        let first = q.read(base).unwrap();
        assert_eq!(first["total"], 3);
        assert_eq!(first["incomplete"], false);
        assert_eq!(first["next_offset"], 2);
        assert_eq!(first["items"][0]["state"], "rejected");
        assert_eq!(first["items"][1]["state"], "pending_or_unknown");
        assert!(!first.to_string().contains("private body"));
        assert!(!first.to_string().contains("record"));
        q.paging.offset = 2;
        let last = q.read(base).unwrap();
        assert_eq!(last["items"][0]["state"], "verified");
        assert!(last["next_offset"].is_null());
    }

    #[test]
    fn contradictory_confirmation_flags_are_not_exposed_as_success() {
        for state in ["unknown", "save_failed"] {
            let tmp = tempfile::tempdir().unwrap();
            let base = tmp.path();
            let id = key();
            let lease = Lease::at(base, "p", &id).unwrap();
            let (intent, mut result) = example(&id, "p", 1);
            lease.begin("private", intent).unwrap();
            result["state"] = json!(state);
            result["saved"] = json!(false);
            lease.finish(&result).unwrap();
            let receipt = status(base, &id).unwrap();
            assert_eq!(receipt["state"], "corrupt");
            assert!(receipt["result"].is_null());
            let q: History = serde_json::from_value(json!({"project_id":"p"})).unwrap();
            assert_eq!(q.read(base).unwrap()["items"][0]["verified"], false);
        }
    }

    #[test]
    fn inconsistent_results_and_abandoned_claims_never_become_successes() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        let id = key();
        let lease = Lease::at(base, "p", &id).unwrap();
        let (intent, mut result) = example(&id, "p", 1);
        lease.begin("private", intent).unwrap();
        result["plan_id"] = json!("unrelated");
        lease.finish(&result).unwrap();
        assert_eq!(status(base, &id).unwrap()["state"], "corrupt");
        fs::write(base.join(&id).join("result.json"), "{").unwrap();
        assert_eq!(status(base, &id).unwrap_err().code, "invalid_record");
        let aborted = fresh();
        claim(&base.join(&aborted)).unwrap();
        assert_eq!(cancel(base, &aborted), Err(CONSUMED));
        assert_eq!(
            status(base, &aborted).unwrap()["state"],
            "pending_or_unknown"
        );
        let q: History = serde_json::from_value(json!({"project_id":"p"})).unwrap();
        let rows = q.read(base).unwrap();
        assert_eq!(rows["incomplete"], true);
        assert_eq!(rows["total"], 1);
        assert_eq!(rows["items"][0]["state"], "corrupt");
    }

    #[test]
    fn pcb_delta_flags_cannot_hide_arbitrary_nested_data_in_a_receipt() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path();
        let id = key();
        let lease = Lease::at(base, "p", &id).unwrap();
        let rev = "1".repeat(64);
        lease
            .begin(
                "private",
                json!({"project_id":"p","pcb_id":"board","document_type":"pcb",
            "revision":rev,"operation":"add_npth_pad","time_unix":1,"save":true}),
            )
            .unwrap();
        let mut receipt = json!({"plan_id":id,"pcb_id":"board","state":"verified","verified":true,
            "saved":true,"applied":true,"primitive_id":"pad","operation":"add_npth_pad","before_revision":rev,
            "source_delta":{"initialized_unassigned_net":true,"removed_unused_unassigned_net":false,"sequential_tickets":true}});
        lease.finish(&receipt).unwrap();
        let record = status(base, &id).unwrap();
        assert_eq!(record["result"], receipt);
        assert_eq!(record["state"], "verified");
        let path = base.join(&id).join("result.json");
        for (k, v) in [
            ("source", json!("forbidden")),
            ("sequential_tickets", json!(["forbidden"])),
            ("removed_unused_unassigned_net", json!(true)),
        ] {
            receipt["source_delta"] = record["result"]["source_delta"].clone();
            receipt["source_delta"][k] = v;
            fs::write(&path, receipt.to_string()).unwrap();
            assert_eq!(status(base, &id).unwrap_err().code, "invalid_record");
        }
    }

    #[test]
    fn pcb_revision_check_and_page_creation_receipt_use_the_native_shapes() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let id = key();
        let source = r#"{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|
private test body"#;
        let rev = crate::edit::document_revision(source, "board", "PCB").unwrap();
        let lease = Lease::at(base, "p", &id).unwrap();
        lease
            .begin(
                source,
                json!({"project_id":"p","pcb_id":"board","document_type":"pcb",
            "revision":rev,"operation":"add_line","time_unix":1,"save":false}),
            )
            .unwrap();
        lease.finish(&json!({"plan_id":id,"pcb_id":"board","state":"verified","verified":true,
            "saved":false,"applied":true,"primitive_id":"line","operation":"add_line","before_revision":rev})).unwrap();
        let record = status(base, &id).unwrap();
        assert_eq!(record["state"], "verified");
        assert_eq!(record["recovery"]["revision_matches"], true);
        assert!(!record.to_string().contains("private test body"));
        let path = base.join(&id).join("before.txt");
        fs::write(&path, source.replace("board", "different")).unwrap();
        let after = status(base, &id).unwrap();
        assert_eq!(after["backup_verified"], false);
        assert_eq!(after["recovery"]["backup"], "mismatch");
        drop(lease);

        let created = fresh();
        let sheet = Lease::at(base, "p", &created).unwrap();
        sheet
            .begin(
                "synthetic",
                json!({"time_unix":2,"project_id":"p","save":false,
            "operation":"add_page","schematic_id":"parent","page_id":"page","revision":rev,
            "inventory_sha256":sha256(b"tree")}),
            )
            .unwrap();
        sheet
            .finish(
                &json!({"plan_id":created,"operation":"add_page","page_id":"page",
            "schematic_id":"parent","target_page_id":"new_page","verified":false,
            "state":"partial","before_revision":rev,"name":"private name"}),
            )
            .unwrap();
        let q: History = serde_json::from_value(json!({"project_id":"p"})).unwrap();
        let rows = q.read(base).unwrap();
        assert_eq!(rows["items"][0]["state"], "partial");
        assert_eq!(rows["items"][0]["target_page_id"], "new_page");
        assert_eq!(rows["items"][1]["pcb_id"], "board");
        assert!(!rows.to_string().contains("private name"));
        assert_eq!(status(base, &created).unwrap()["state"], "partial");
    }

    #[cfg(any(windows, unix))]
    #[test]
    fn redirected_ancestors_and_metadata_files_are_never_followed() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let ordinary = base.join("plain");
        let link = base.join("redirected");
        fs::create_dir(&ordinary).unwrap();
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_dir(&ordinary, &link);
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&ordinary, &link);
        #[cfg(windows)]
        if matches!(&made,Err(e) if e.raw_os_error()==Some(1314)) {
            // Windows symlink creation can require a separate local privilege.
            return;
        }
        made.unwrap();
        assert!(matches!(
            Lease::at(&link.join("state"), "p", &key()),
            Err(IO_ERROR)
        ));
        assert_eq!(cancel(&link, &fresh()), Err(IO_ERROR));
        assert_eq!(fs::read_dir(&ordinary).unwrap().count(), 0);
        let record = base.join(key());
        claim(&record).unwrap();
        let external = ordinary.join("other");
        fs::write(&external, "{}").unwrap();
        let intent = record.join("intent.json");
        #[cfg(windows)]
        std::os::windows::fs::symlink_file(&external, &intent).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&external, &intent).unwrap();
        assert_eq!(status(base, &key()), Err(IO_ERROR));
    }
}
