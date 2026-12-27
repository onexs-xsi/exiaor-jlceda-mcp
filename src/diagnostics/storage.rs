//! Only inspect fixed slots, never enumerate or recursively remove a directory.
//! A partial or foreign file is left alone. Fresh writes always use create_new.
use std::{
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Read, Write},
    path::{Path, PathBuf},
};

use serde::Serialize;

use super::{Event, HOURS, LIMIT, MAX_HOUR, hour, revision, version_ok};

#[cfg(windows)]
#[path = "windows.rs"]
mod platform;

#[cfg(not(windows))]
mod platform {
    use super::*;

    pub(super) fn check(_: &Path) -> bool {
        true
    }

    pub(super) fn pin(_: &Path, _: &mut Vec<File>) -> io::Result<()> {
        Ok(())
    }

    pub(super) fn single(file: &File) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if file.metadata()?.nlink() != 1 {
                return Err(ErrorKind::InvalidData.into());
            }
        }
        file.try_lock()
            .map_err(|_| io::Error::from(ErrorKind::WouldBlock))
    }

    pub(super) fn remove(file: File, path: &Path) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let opened = file.metadata()?;
            let named = path.symlink_metadata()?;
            if opened.dev() != named.dev() || opened.ino() != named.ino() || named.nlink() != 1 {
                return Err(ErrorKind::InvalidData.into());
            }
        }
        fs::remove_file(path)
    }
}

const PREFIX: &[u8] = concat!(env!("CARGO_PKG_NAME"), "/panic/1\n").as_bytes();
const MAX_BYTES: u64 = 384;

pub(super) fn root() -> Option<PathBuf> {
    std::env::var_os("EXIAOR_JLCEDA_STATE")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("LOCALAPPDATA").map(|b| PathBuf::from(b).join(crate::NAME)))
        .or_else(|| {
            std::env::var_os("HOME")
                .map(|b| PathBuf::from(b).join(".local/state").join(crate::NAME))
        })
        .filter(|base| base.is_absolute() && base.file_name().is_some())
        .map(|base| base.join("diagnostics"))
}

fn plain(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 == 0 // FILE_ATTRIBUTE_REPARSE_POINT
    }
    #[cfg(not(windows))]
    {
        !meta.is_symlink()
    }
}

pub(crate) fn local(path: &Path) -> bool {
    crate::outputs::local::valid_path(path) && platform::check(path)
}

// On Windows the returned open directory handles prevent renaming ancestors
// between checking the path and deleting a validated record.
fn directory(path: &Path, create: bool) -> io::Result<Option<Vec<File>>> {
    if !local(path) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let mut pins = Vec::new();
    for p in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let meta = match p.symlink_metadata() {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound && !create => return Ok(None),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                let builder = fs::DirBuilder::new();
                #[cfg(unix)]
                let builder = {
                    use std::os::unix::fs::DirBuilderExt;
                    let mut restricted = builder;
                    restricted.mode(0o700);
                    restricted
                };
                builder.create(p)?;
                p.symlink_metadata()?
            }
            Err(e) => return Err(e),
        };
        if !meta.is_dir() || !plain(&meta) {
            return Err(ErrorKind::InvalidData.into());
        }
        platform::pin(p, &mut pins)?;
    }
    Ok(Some(pins))
}

fn candidate_pins(path: &Path) -> Option<Vec<File>> {
    if !local(path) {
        return None;
    }
    let pins = directory(path.parent()?, false).ok()??;
    let meta = path.symlink_metadata().ok()?;
    (meta.is_file() && plain(&meta)).then_some(pins)
}

#[cfg(any(test, all(windows, feature = "desktop")))]
pub(crate) fn local_file(path: &Path) -> bool {
    candidate_pins(path).is_some()
}

pub(super) fn probe_candidate(path: Option<&Path>) -> (bool, Option<String>) {
    let Some((path, _pins)) = path.and_then(|p| candidate_pins(p).map(|pins| (p, pins))) else {
        return (false, None);
    };
    #[cfg(windows)]
    let version = platform::file_version(path);
    #[cfg(not(windows))]
    let version = {
        let _ = path;
        None
    };
    (true, version)
}

pub(super) fn status(path: Option<&Path>) -> &'static str {
    match path.map(|path| directory(path, false)) {
        Some(Ok(Some(_))) => "available",
        Some(Ok(None)) => "absent",
        _ => "unavailable",
    }
}

fn encode(event: &Event) -> io::Result<Vec<u8>> {
    if !version_ok(&event.version)
        || event.hour_utc > MAX_HOUR
        || revision(Some(&event.revision)) != event.revision
    {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut bytes = PREFIX.to_vec();
    serde_json::to_writer(&mut bytes, event)?;
    Ok(bytes)
}

fn inspect(path: &Path) -> io::Result<Option<(File, Event)>> {
    let meta = match path.symlink_metadata() {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    if !meta.is_file() || !plain(&meta) || meta.len() > MAX_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    platform::exclusive(&mut options, false);
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || !plain(&meta) || meta.len() > MAX_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    platform::single(&file)?;
    let mut bytes = Vec::new();
    (&file).take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    let body = bytes.strip_prefix(PREFIX).ok_or(ErrorKind::InvalidData)?;
    let event: Event = serde_json::from_slice(body)?;
    if encode(&event)? != bytes {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(Some((file, event)))
}

fn write_new(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    platform::exclusive(&mut options, true);
    let mut file = options.open(path)?;
    platform::single(&file)?;
    if let Err(error) = file.write_all(bytes) {
        let _ = platform::remove(file, path);
        return Err(error);
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Ok,
    Partial,
    Unavailable,
}

pub(super) struct Report {
    pub(super) status: Status,
    pub(super) events: Vec<Event>,
    pub(super) removed: usize,
}

pub(super) enum Task {
    History(u64),
    Clear,
    Record(Event),
}

pub(super) fn run(root: Option<&Path>, task: Task) -> Report {
    let mut report = Report {
        status: Status::Unavailable,
        events: Vec::new(),
        removed: 0,
    };
    let Some(root) = root else { return report };
    let Ok(pins) = directory(root, matches!(task, Task::Record(_))) else {
        return report;
    };
    report.status = Status::Ok;
    let Some(_pins) = pins else { return report };
    let mut vacant = None;
    let mut oldest = None;
    let mut visible = Vec::new();
    let now = match &task {
        Task::Clear => None,
        Task::History(hour) => Some(*hour),
        Task::Record(new) => Some(new.hour_utc),
    };
    for index in 0..LIMIT {
        let path = root.join(format!("panic-{index}.v1"));
        match inspect(&path) {
            Ok(None) => vacant = Some(path),
            // A clock correction can move the current hour backwards. Hide
            // these entries until the clock catches up. Only Clear removes them.
            Ok(Some((_, event))) if now.is_some_and(|hour| event.hour_utc > hour) => {
                report.status = Status::Partial;
            }
            Ok(Some((file, event))) if now.is_none_or(|hour| hour - event.hour_utc >= HOURS) => {
                if platform::remove(file, &path).is_ok() {
                    report.removed += 1;
                    vacant = Some(path);
                } else {
                    report.status = Status::Partial;
                }
            }
            Ok(Some((file, event))) => {
                // The journal deliberately stores only hours. Break same-hour
                // ties locally using the open file, never in a report payload.
                let order = (
                    event.hour_utc,
                    file.metadata().and_then(|m| m.modified()).ok(),
                );
                if matches!(task, Task::Record(_))
                    && oldest.as_ref().is_none_or(|(_, _, time)| order < *time)
                {
                    oldest = Some((file, path, order));
                }
                visible.push((order, event));
            }
            Err(_) => report.status = Status::Partial,
        }
    }
    if let Task::Record(event) = task {
        let destination = vacant.or_else(|| {
            let (file, path, _) = oldest?;
            platform::remove(file, &path).ok()?;
            Some(path)
        });
        if let Some(path) = destination {
            if encode(&event)
                .and_then(|bytes| write_new(&path, &bytes))
                .is_err()
            {
                report.status = Status::Partial;
            }
        } else {
            report.status = Status::Partial;
        }
    }
    visible.sort_by_key(|(order, _)| std::cmp::Reverse(*order));
    report.events = visible.into_iter().map(|(_, event)| event).collect();
    report
}

pub(super) fn record(root: &Path, event: Event) {
    run(Some(root), Task::Record(event));
}

pub(super) fn history() -> Report {
    let Some(now) = hour() else {
        return Report {
            status: Status::Unavailable,
            events: Vec::new(),
            removed: 0,
        };
    };
    run(root().as_deref(), Task::History(now))
}

pub(super) fn clear() -> Report {
    run(root().as_deref(), Task::Clear)
}

pub(super) fn purge() {
    history();
}
