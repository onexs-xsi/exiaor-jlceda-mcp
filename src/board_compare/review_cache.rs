//! Short-lived, immutable PCB projections. A baseline cannot outlive its schematic capture.
use super::{IO_ERROR, project_lock_at, root, storage};
use crate::{
    board_compare::review::Baseline,
    catalog::Problem,
    edit::epoch,
    outputs::{publish, sha256},
};
use std::{
    fs,
    path::{Path, PathBuf},
};

const BYTES: u64 = 3 * 1024 * 1024;
const LIVE: usize = 16;
const INVALID: Problem = Problem {
    code: "eco_baseline_invalid",
    message: "Missing, damaged, expired or not yet valid ECO baseline. Capture the schematic again and make a fresh baseline.",
};
const FULL: Problem = Problem {
    code: "eco_baseline_capacity",
    message: "Too many live PCB baselines or the bounded PCB projection is too large. Reuse a live baseline to compare, or wait for expiry.",
};

fn directory() -> Result<PathBuf, Problem> {
    Ok(root()?.parent().ok_or(IO_ERROR)?.join("board-reviews"))
}
fn expiry(id: &str) -> Option<u64> {
    id.strip_prefix("eco-")
        .and_then(|s| super::parse_plan(s).ok())
}
fn decode(bytes: &[u8], id: &str) -> Result<Baseline, Problem> {
    let data: Baseline = serde_json::from_slice(bytes).map_err(|_| INVALID)?;
    if !data.valid() || id != format!("eco-{}-{}", data.expires, sha256(bytes)) {
        return Err(INVALID);
    }
    Ok(data)
}
// Sweep only regular records that pass the same contract used on retrieval.
// The capture cache owns the monotone clock and must be checked separately.
fn sweep(base: &Path, now: u64) -> Result<usize, Problem> {
    let mut count = 0;
    for (i, entry) in fs::read_dir(base).map_err(|_| IO_ERROR)?.enumerate() {
        if i >= 256 {
            return Err(FULL);
        }
        let entry = entry.map_err(|_| IO_ERROR)?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|s| s.strip_suffix(".json")) else {
            continue;
        };
        let Some(end) = expiry(id) else {
            continue;
        };
        if end > now {
            count += 1;
            continue;
        }
        let bytes = storage::read(&entry.path(), BYTES)?.ok_or(INVALID)?;
        decode(&bytes, id)?;
        fs::remove_file(entry.path()).map_err(|_| IO_ERROR)?;
    }
    Ok(count)
}
pub(crate) fn store(data: &Baseline) -> Result<String, Problem> {
    if !data.valid() {
        return Err(INVALID);
    }
    let bytes = serde_json::to_vec(data).map_err(|_| INVALID)?;
    if bytes.len() as u64 > BYTES {
        return Err(FULL);
    }
    let base = directory()?;
    let _lock = project_lock_at(&base, "board-eco-baseline")?;
    let now = epoch()?;
    if data.observed_at > now || data.expires <= now {
        return Err(INVALID);
    }
    let live = sweep(&base, now)?;
    let id = format!("eco-{}-{}", data.expires, sha256(&bytes));
    let path = base.join(format!("{id}.json"));
    match storage::read(&path, BYTES)? {
        Some(old) if old != bytes => return Err(INVALID),
        Some(_) => (),
        None if live >= LIVE => return Err(FULL),
        None => {
            publish(&path, &bytes)?;
        }
    }
    Ok(id)
}
pub(crate) fn load(id: &str) -> Result<Baseline, Problem> {
    let end = expiry(id).ok_or(INVALID)?;
    let base = directory()?;
    if !storage::check(&base, true)? {
        return Err(INVALID);
    }
    let _lock = project_lock_at(&base, "board-eco-baseline")?;
    let now = epoch()?;
    sweep(&base, now)?;
    if now >= end {
        return Err(INVALID);
    }
    let bytes = storage::read(&base.join(format!("{id}.json")), BYTES)?.ok_or(INVALID)?;
    let data = decode(&bytes, id)?;
    if data.observed_at > now {
        return Err(INVALID);
    }
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn never_remove_unowned_data_at_a_baseline_shaped_path() {
        let dir = tempfile::tempdir().unwrap();
        let id = format!("eco-10-{}", sha256(b"unowned"));
        let path = dir.path().join(format!("{id}.json"));
        fs::write(&path, b"unowned").unwrap();
        assert!(expiry("../eco-10").is_none());
        assert_eq!(sweep(dir.path(), 9).unwrap(), 1);
        assert!(sweep(dir.path(), 10).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"unowned");
    }
}
