//! Private per-user operation records. Never overwrite an intent, result or backup.
use std::{
    fs::{self, File, OpenOptions},
    path::{Path, PathBuf},
};

use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    outputs::{publish, sha256},
};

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

fn directory(path: &Path) -> Result<(), Problem> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path).map_err(|_| IO_ERROR)?;
    let meta = path.symlink_metadata().map_err(|_| IO_ERROR)?;
    if meta.is_symlink() || !meta.is_dir() {
        return Err(IO_ERROR);
    }
    Ok(())
}

pub struct Lease {
    _lock: File,
    path: PathBuf,
}

impl Lease {
    pub fn acquire(project: &str, id: &str) -> Result<Self, Problem> {
        Self::at(&root()?, project, id)
    }

    fn at(base: &Path, project: &str, id: &str) -> Result<Self, Problem> {
        parse_plan(id)?;
        directory(base)?;
        let lock = base.join(format!("{}.lock", sha256(project.as_bytes())));
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(lock)
            .map_err(|_| IO_ERROR)?;
        file.try_lock().map_err(|_| BUSY)?;
        let path = base.join(id);
        if path.try_exists().map_err(|_| IO_ERROR)? {
            return Err(CONSUMED);
        }
        Ok(Self { _lock: file, path })
    }

    pub fn begin(&self, source: &str, mut record: Value) -> Result<(), Problem> {
        fs::create_dir(&self.path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                CONSUMED
            } else {
                IO_ERROR
            }
        })?;
        let hash = publish(&self.path.join("before.txt"), source.as_bytes())?;
        record["backup_sha256"] = json!(hash);
        publish(
            &self.path.join("intent.json"),
            record.to_string().as_bytes(),
        )?;
        Ok(())
    }

    pub fn finish(&self, receipt: &Value) -> Result<(), Problem> {
        publish(
            &self.path.join("result.json"),
            receipt.to_string().as_bytes(),
        )
        .map_err(|_| UNKNOWN)?;
        Ok(())
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Status {
    /// Exact plan ID supplied to the write request.
    plan_id: String,
}

fn status(base: &Path, id: &str) -> Outcome {
    parse_plan(id)?;
    let path = base.join(id);
    if !path.try_exists().map_err(|_| IO_ERROR)? {
        return Err(Problem {
            code: "no_record",
            message: "No local operation record for this plan ID. Check the server's state directory.",
        });
    }
    let read = |name: &str| -> Result<Option<Value>, Problem> {
        let file = path.join(name);
        if !file.try_exists().map_err(|_| IO_ERROR)? {
            return Ok(None);
        }
        let data = fs::read(file).map_err(|_| IO_ERROR)?;
        serde_json::from_slice(&data)
            .map(Some)
            .map_err(|_| IO_ERROR)
    };
    let intent = read("intent.json")?;
    let result = read("result.json")?;
    let verified = intent
        .as_ref()
        .and_then(|i| i["backup_sha256"].as_str())
        .is_some_and(|expected| {
            fs::read(path.join("before.txt")).is_ok_and(|b| sha256(&b) == expected)
        });
    Ok(
        json!({"plan_id":id,"record":path,"backup_verified":verified,"intent":intent,
        "state":result.as_ref().and_then(|r|r["state"].as_str()).unwrap_or("pending_or_unknown"),"result":result}),
    )
}
impl Action for Status {
    async fn run(self) -> Outcome {
        status(&root()?, &self.plan_id)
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
        lease.begin("original", json!({"save":true})).unwrap();
        assert_eq!(
            status(tmp.path(), &key()).unwrap()["state"],
            "pending_or_unknown"
        );
        lease.finish(&json!({"state":"verified"})).unwrap();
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
}
