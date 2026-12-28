//! One user-wide desktop selection. It deliberately lives outside the
//! configurable operation log so two clients cannot choose different modes.
use crate::{
    catalog::{Channel, Problem},
    state::storage,
};
use serde::{Deserialize, Serialize};
#[cfg(any(test, all(windows, feature = "desktop")))]
use std::fs;
use std::{
    fs::{File, OpenOptions},
    path::{Path, PathBuf},
};

pub(crate) const IO: Problem = Problem {
    code: "desktop_state",
    message: "Cannot verify the current desktop selection. Check your local application data directory.",
};
pub(crate) const BUSY: Problem = Problem {
    code: "desktop_busy",
    message: "Another desktop operation or plugin session is active. Wait for completion or disconnect in the owning console.",
};
#[cfg(any(test, all(windows, feature = "desktop")))]
pub(crate) const CHANGED: Problem = Problem {
    code: "desktop_changed",
    message: "Desktop mode changed. Refresh the current selection and target.",
};
const OFF: Problem = Problem {
    code: "plugin_inactive",
    message: "Read-only plugin mode is inactive. Only the console user can change desktop mode.",
};
const READ_ONLY: Problem = Problem {
    code: "plugin_read_only",
    message: "Read-only plugin mode is selected. Desktop CLI access and editing are disabled. Use plugin.overview, plugin.search or plugin.assess.",
};

#[derive(Debug, Default, Copy, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Mode {
    #[default]
    Cli,
    Plugin,
}

#[derive(Debug, Default, Copy, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    pub mode: Mode,
    pub generation: u64,
}

impl Selection {
    pub fn allows(self, channel: Channel) -> bool {
        match channel {
            Channel::Local | Channel::File => true,
            Channel::Cli => self.mode == Mode::Cli,
            Channel::Plugin => self.mode == Mode::Plugin,
        }
    }
}

#[cfg(test)]
tokio::task_local! {pub(crate) static TEST_DIR:PathBuf;}

pub(crate) fn root() -> Result<PathBuf, Problem> {
    #[cfg(test)]
    if let Ok(dir) = TEST_DIR.try_with(Clone::clone) {
        return Ok(dir);
    }
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|v| PathBuf::from(v).join(".local/state")))
        .filter(|p| p.is_absolute())
        .map(|p| p.join(crate::NAME).join("desktop"))
        .ok_or(IO)
}

pub(crate) fn lock(dir: &Path, name: &str, shared: bool) -> Result<File, Problem> {
    storage::directory(dir)?;
    let path = dir.join(name);
    storage::check(&path, false)?;
    let mut opts = OpenOptions::new();
    storage::private_file(&mut opts);
    let f = opts
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
        .map_err(|_| IO)?;
    storage::regular(&f)?;
    let got = if shared {
        f.try_lock_shared()
    } else {
        f.try_lock()
    };
    got.map_err(|e| match e {
        std::fs::TryLockError::WouldBlock => BUSY,
        _ => IO,
    })?;
    Ok(f)
}

fn current(dir: &Path) -> Result<Selection, Problem> {
    let Some(data) = storage::read(&dir.join("mode.json"), 512)? else {
        return Ok(Selection::default());
    };
    let value: Selection = serde_json::from_slice(&data).map_err(|_| IO)?;
    if value.generation == 0 || value.generation >= (1 << 53) {
        return Err(IO);
    }
    Ok(value)
}

pub(crate) fn selection() -> Result<Selection, Problem> {
    current(&root()?)
}

#[derive(Debug)]
pub(crate) struct Guard {
    _lock: File,
    pub selected: Selection,
}

fn acquire_at(dir: &Path, channel: Channel) -> Result<Guard, Problem> {
    let file = lock(dir, "mode.lock", true)?;
    let selected = current(dir)?;
    if !selected.allows(channel) {
        return Err(if channel == Channel::Plugin {
            OFF
        } else {
            READ_ONLY
        });
    }
    Ok(Guard {
        _lock: file,
        selected,
    })
}

pub(crate) fn acquire(channel: Channel) -> Result<Guard, Problem> {
    acquire_at(&root()?, channel)
}

// Bind only desktop plans to the selection under which their execution runs.
// A file operation has no dependency on the desktop preference.
tokio::task_local! { pub(crate) static GENERATION: u64; }
pub(crate) fn plan(expires: u64, digest: String) -> String {
    let version = GENERATION.try_with(|g| *g).unwrap_or_default();
    if version == 0 {
        return format!("{expires}-{digest}");
    }
    let scoped = crate::outputs::sha256(format!("{version}:{digest}").as_bytes());
    format!("{expires}-{scoped}")
}

// A dispatched edit without a conclusive receipt is a reason to stop at the
// mode boundary. Only opaque plan hashes are needed; keep project data out.
pub(crate) fn pending_edit(id: &str) -> Result<Option<PathBuf>, Problem> {
    let Ok(generation) = GENERATION.try_with(|g| *g) else {
        return Ok(None);
    };
    let dir = root()?.join(format!("pending-{generation}"));
    storage::directory(&dir)?;
    let path = dir.join(crate::outputs::sha256(id.as_bytes()));
    let mut opts = OpenOptions::new();
    storage::private_file(&mut opts);
    opts.write(true)
        .create_new(true)
        .open(&path)
        .map_err(|_| IO)?;
    Ok(Some(path))
}

#[cfg(any(test, all(windows, feature = "desktop")))]
mod settings {
    use super::*;
    use std::io::Write;

    pub(crate) fn pending(dir: &Path, sel: Selection) -> Result<(usize, Option<String>), Problem> {
        let path = dir.join(format!("pending-{}", sel.generation));
        if !storage::check(&path, true)? {
            return Ok((0, None));
        }
        let mut entries = fs::read_dir(&path)
            .map_err(|_| IO)?
            .map(|entry| {
                let name = entry
                    .map_err(|_| IO)?
                    .file_name()
                    .into_string()
                    .map_err(|_| IO)?;
                if name.len() != 64 || !name.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return Err(IO);
                }
                Ok(name)
            })
            .collect::<Result<Vec<_>, _>>()?;
        entries.sort_unstable();
        Ok((
            entries.len(),
            (!entries.is_empty()).then(|| crate::outputs::sha256(entries.concat().as_bytes())),
        ))
    }

    pub(crate) fn store(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), Problem> {
        let path = dir.join(name);
        storage::check(&path, false)?;
        let mut file = tempfile::NamedTempFile::new_in(dir).map_err(|_| IO)?;
        file.write_all(bytes).map_err(|_| IO)?;
        file.as_file().sync_all().map_err(|_| IO)?;
        file.persist(path).map_err(|_| IO)?;
        Ok(())
    }

    pub(crate) fn switch(
        dir: &Path,
        mode: Mode,
        expected: u64,
        reviewed: Option<String>,
    ) -> Result<(), Problem> {
        let _exclusive = lock(dir, "mode.lock", false)?;
        let old = current(dir)?;
        if old.generation != expected || old.mode == mode || expected >= (1 << 53) - 1 {
            return Err(CHANGED);
        }
        if pending(dir, old)?.1 != reviewed {
            return Err(Problem {
                code: "review_required",
                message: "Check unresolved CLI operations in the original editor before changing mode.",
            });
        }
        let new = Selection {
            mode,
            generation: old.generation + 1,
        };
        store(dir, "mode.json", &serde_json::to_vec(&new).map_err(|_| IO)?)
    }
}
#[cfg(all(windows, feature = "desktop"))]
pub(crate) use settings::store;
#[cfg(any(test, all(windows, feature = "desktop")))]
pub(crate) use settings::{pending, switch};

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_one_mode_and_stale_transitions_fail_closed() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path();
        assert_eq!(current(d).unwrap().mode, Mode::Cli);
        let task = acquire_at(d, Channel::Cli).unwrap();
        assert_eq!(switch(d, Mode::Plugin, 0, None), Err(BUSY));
        drop(task);
        let path = d.join("pending-0");
        fs::create_dir(&path).unwrap();
        fs::write(path.join("a".repeat(64)), []).unwrap();
        assert_eq!(
            switch(d, Mode::Plugin, 0, None).unwrap_err().code,
            "review_required"
        );
        let token = pending(d, Selection::default()).unwrap().1;
        switch(d, Mode::Plugin, 0, token).unwrap();
        assert!(matches!(acquire_at(d, Channel::Cli), Err(READ_ONLY)));
        let active = acquire_at(d, Channel::Plugin).unwrap();
        assert_eq!(switch(d, Mode::Cli, 1, None), Err(BUSY));
        drop(active);
        assert_eq!(switch(d, Mode::Cli, 0, None), Err(CHANGED));
        switch(d, Mode::Cli, 1, None).unwrap();
        assert_eq!(current(d).unwrap().generation, 2);
        fs::write(d.join("mode.json"), b"invalid").unwrap();
        assert!(acquire_at(d, Channel::Cli).is_err());
        assert!(acquire_at(d, Channel::Plugin).is_err());
    }
    #[tokio::test]
    async fn plan_cannot_follow_a_round_trip() {
        let first = GENERATION
            .scope(0, async { plan(12, "a".repeat(64)) })
            .await;
        let second = GENERATION
            .scope(2, async { plan(12, "a".repeat(64)) })
            .await;
        assert_ne!(first, second);
        assert_eq!(crate::state::parse_plan(&second), Ok(12));
    }
}
