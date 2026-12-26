//! Local bounded storage for the projected schematic observation only.
use super::{IO_ERROR, project_lock_at, root, storage};
use crate::{
    board_compare::Captured,
    catalog::Problem,
    edit::epoch,
    outputs::{publish, sha256},
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(crate) const TTL: u64 = 900;
const BYTES: u64 = 2 * 1024 * 1024;
const LIVE: usize = 32;
const INVALID: Problem = Problem {
    code: "board_capture_invalid",
    message: "The local schematic capture is missing, damaged, expired or not yet valid. Capture the intended schematic again.",
};
const FULL: Problem = Problem {
    code: "board_capture_capacity",
    message: "The bounded private capture directory or projected schematic is too large. Live captures expire after 15 minutes.",
};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    issued: u64,
    expires: u64,
    data: Captured,
}

fn directory() -> Result<PathBuf, Problem> {
    Ok(root()?.parent().ok_or(IO_ERROR)?.join("board-observations"))
}

pub(crate) fn token(id: &str) -> bool {
    id.strip_prefix("net-")
        .and_then(|s| super::parse_plan(s).ok())
        .is_some()
}

fn decode(bytes: &[u8], id: &str) -> Result<Record, Problem> {
    let record: Record = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if record.version != 1
        || record.issued.checked_add(TTL) != Some(record.expires)
        || id != format!("net-{}-{}", record.issued, sha256(bytes))
        || !record.data.valid()
    {
        return Err(INVALID);
    }
    Ok(record)
}

// Append the newer clock marker before unlinking any older one. A crash can
// leave two owned markers, but cannot roll the durable time floor backwards.
// Never write to a preexisting file which could alias a different user file.
fn clock(base: &Path, now: u64) -> Result<(), Problem> {
    let marker = |t: u64| format!("board-observation-clock-v1 {t}\n");
    let mut old = Vec::new();
    let mut already = false;
    for (i, item) in fs::read_dir(base).map_err(|_| IO_ERROR)?.enumerate() {
        if i >= 256 {
            return Err(FULL);
        }
        let item = item.map_err(|_| IO_ERROR)?;
        let filename = item.file_name();
        let Some(stamp) = filename
            .to_str()
            .and_then(|s| s.strip_prefix("clock-"))
            .and_then(|s| s.strip_suffix(".stamp"))
        else {
            continue;
        };
        let Ok(t) = stamp.parse::<u64>() else {
            continue;
        };
        if stamp != t.to_string() {
            continue;
        }
        if storage::read(&item.path(), 64)?.as_deref() != Some(marker(t).as_bytes()) || t > now {
            return Err(INVALID);
        }
        if t == now {
            already = true;
        } else {
            old.push(item.path());
        }
    }
    if !already {
        publish(
            &base.join(format!("clock-{now}.stamp")),
            marker(now).as_bytes(),
        )?;
    }
    for p in old {
        fs::remove_file(p).map_err(|_| IO_ERROR)?;
    }
    Ok(())
}
// Only delete an expired regular capture whose entire contents and exact
// name satisfy our versioned contract. Other data is never deleted.
fn sweep(base: &Path, now: u64) -> Result<usize, Problem> {
    let mut live = 0;
    for (i, item) in fs::read_dir(base).map_err(|_| IO_ERROR)?.enumerate() {
        if i >= 256 {
            return Err(FULL);
        }
        let item = item.map_err(|_| IO_ERROR)?;
        let name = item.file_name();
        let Some(id) = name
            .to_str()
            .and_then(|s| s.strip_suffix(".json"))
            .filter(|id| token(id))
        else {
            continue;
        };
        let (issued, _) = id[4..].split_once('-').ok_or(INVALID)?;
        let issued = issued.parse::<u64>().map_err(|_| INVALID)?;
        if issued > now {
            return Err(INVALID);
        }
        if issued.checked_add(TTL).is_some_and(|end| now >= end) {
            let bytes = storage::read(&item.path(), BYTES)?.ok_or(INVALID)?;
            decode(&bytes, id)?;
            fs::remove_file(item.path()).map_err(|_| IO_ERROR)?;
        } else {
            live += 1;
        }
    }
    Ok(live)
}

pub(crate) fn store(data: Captured) -> Result<(String, u64, u64), Problem> {
    if !data.valid() {
        return Err(INVALID);
    }
    let base = directory()?;
    let _lock = project_lock_at(&base, "board-netlist-capture")?;
    let now = epoch()?;
    clock(&base, now)?;
    let live = sweep(&base, now)?;
    let expires = now.checked_add(TTL).ok_or(INVALID)?;
    let bytes = serde_json::to_vec(&Record {
        version: 1,
        issued: now,
        expires,
        data,
    })
    .map_err(|_| INVALID)?;
    if bytes.len() as u64 > BYTES {
        return Err(FULL);
    }
    let id = format!("net-{now}-{}", sha256(&bytes));
    let path = base.join(format!("{id}.json"));
    match storage::read(&path, BYTES)? {
        Some(old) if old != bytes => return Err(INVALID),
        Some(_) => (),
        None if live >= LIVE => return Err(FULL),
        None => {
            publish(&path, &bytes)?;
        }
    }
    Ok((id, now, expires))
}

pub(crate) fn load(id: &str) -> Result<(Captured, u64, u64), Problem> {
    if !token(id) {
        return Err(INVALID);
    }
    let base = directory()?;
    if !storage::check(&base, true)? {
        return Err(INVALID);
    }
    let _lock = project_lock_at(&base, "board-netlist-capture")?;
    let now = epoch()?;
    clock(&base, now)?;
    sweep(&base, now)?;
    let bytes = storage::read(&base.join(format!("{id}.json")), BYTES)?.ok_or(INVALID)?;
    let record = decode(&bytes, id)?;
    if now < record.issued || now >= record.expires {
        return Err(INVALID);
    }
    Ok((record.data, record.issued, record.expires))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn payload() -> Captured {
        serde_json::from_value(json!({"project":"demo","project_id":"p","window_id":"a".repeat(64),"board_id":"b",
            "schematic_id":"s","page_id":"pg","revision":"b".repeat(64),"observation":{
            "scope":"project_or_parent_netlist","omitted":0,"parts":[],"detached":[],"native_digest":"c".repeat(64),
            "pads_part_table":null,"opaque_part_entries":0}})).unwrap()
    }
    #[test]
    fn sweep_unlinks_only_a_valid_matching_capture_at_the_expiry_boundary() {
        let dir = tempfile::tempdir().unwrap();
        let bytes = serde_json::to_vec(&Record {
            version: 1,
            issued: 10,
            expires: 10 + TTL,
            data: payload(),
        })
        .unwrap();
        let id = format!("net-10-{}", sha256(&bytes));
        let p = dir.path().join(format!("{id}.json"));
        fs::write(&p, &bytes).unwrap();
        let other = dir.path().join("unrelated.json");
        fs::write(&other, b"keep").unwrap();
        assert!(sweep(dir.path(), 9).is_err());
        assert_eq!(sweep(dir.path(), 10 + TTL - 1).unwrap(), 1);
        assert!(p.is_file());
        assert_eq!(sweep(dir.path(), 10 + TTL).unwrap(), 0);
        assert!(!p.exists());
        assert_eq!(fs::read(&other).unwrap(), b"keep");
        fs::write(&p, b"unrelated payload at a capture-shaped path").unwrap();
        assert!(sweep(dir.path(), 10 + TTL).is_err());
        assert!(p.is_file());
        assert!(!token("../net-1-abcdef"));
    }
    #[test]
    fn clock_rollback_keeps_the_latest_durable_marker() {
        let dir = tempfile::tempdir().unwrap();
        clock(dir.path(), 40).unwrap();
        clock(dir.path(), 41).unwrap();
        assert!(clock(dir.path(), 40).is_err());
        assert!(dir.path().join("clock-41.stamp").is_file());
        assert!(!dir.path().join("clock-40.stamp").exists());
        let foreign = dir.path().join("clock-42.stamp");
        fs::write(&foreign, b"keep").unwrap();
        assert!(clock(dir.path(), 43).is_err());
        assert_eq!(fs::read(foreign).unwrap(), b"keep");
    }
}
