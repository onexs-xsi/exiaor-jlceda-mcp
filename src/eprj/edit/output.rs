//! Reserve a fresh directory exclusively, then publish its entry last.
use super::{Problem, Project};
use crate::eprj::source::check_target;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

const BAD_PATH: Problem = Problem {
    code: "invalid_output",
    message: "Choose a new absolute local directory outside the source, with an existing unlinked parent.",
};
pub(in crate::eprj) const UNVERIFIED: Problem = Problem {
    code: "output_unverified",
    message: "A new output directory may be incomplete or changed. Inspect it before any further action. No rollback or retry was attempted.",
};

fn valid_name(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with([' ', '.'])
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

fn comparable(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_owned()
    }
}

pub(in crate::eprj) fn destination(
    output: &Path,
    source: Option<&Path>,
) -> Result<PathBuf, Problem> {
    let name = output
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| valid_name(s))
        .ok_or(BAD_PATH)?;
    let parent = output.parent().ok_or(BAD_PATH)?;
    if !check_target(parent).map_err(|_| BAD_PATH)?.is_dir() {
        return Err(BAD_PATH);
    }
    let full = parent.canonicalize().map_err(|_| BAD_PATH)?.join(name);
    if let Some(source) = source {
        let source = comparable(&source.canonicalize().map_err(|_| BAD_PATH)?);
        let dest = comparable(&full);
        if source.starts_with(&dest) || dest.starts_with(&source) {
            return Err(BAD_PATH);
        }
    }
    match full.symlink_metadata() {
        Ok(_) => Err(crate::outputs::EXISTS),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(full),
        Err(_) => Err(BAD_PATH),
    }
}

fn valid_relative(file: &str) -> bool {
    let parts: Vec<_> = file.split('/').collect();
    if !parts.iter().all(|n| valid_name(n)) {
        return false;
    }
    let extension = Path::new(file)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        (parts.as_slice(), extension.as_str()),
        ([_], "eprj3")
            | (["sch", _, _], "esch2" | "ecfg" | "evar")
            | (["pcb", _], "epcb2")
            | (["panel", _], "epan2")
    )
}

fn check_directory(path: &Path) -> Result<(), Problem> {
    if !check_target(path)?.is_dir()
        || comparable(&path.canonicalize().map_err(|_| UNVERIFIED)?) != comparable(path)
    {
        return Err(UNVERIFIED);
    }
    Ok(())
}

fn write_files(output: &Path, files: &BTreeMap<String, String>) -> Result<Project, Problem> {
    let mut created = BTreeSet::new();
    let (entry, sources): (Vec<_>, Vec<_>) =
        files.iter().partition(|(file, _)| !file.contains('/'));
    for (name, data) in sources.into_iter().chain(entry) {
        let mut dir = output.to_owned();
        check_directory(&dir)?;
        let mut parts = name.split('/').peekable();
        while let Some(part) = parts.next() {
            if parts.peek().is_none() {
                let mut file = fs::File::create_new(dir.join(part)).map_err(|_| UNVERIFIED)?;
                file.write_all(data.as_bytes())
                    .and_then(|_| file.sync_all())
                    .map_err(|_| UNVERIFIED)?;
                break;
            }
            dir.push(part);
            if created.insert(dir.clone()) {
                fs::create_dir(&dir).map_err(|_| UNVERIFIED)?;
            }
            check_directory(&dir)?;
        }
    }
    let readback = Project::read(output)?;
    if readback.source.ignored != 0
        || readback.source.files.len() != files.len()
        || readback
            .source
            .files
            .iter()
            .any(|s| files.get(&s.file) != Some(&s.raw))
    {
        return Err(UNVERIFIED);
    }
    Ok(readback)
}

pub(in crate::eprj) fn validate(files: &BTreeMap<String, String>) -> Result<(), Problem> {
    if files.keys().any(|name| !valid_relative(name))
        || files.keys().filter(|name| !name.contains('/')).count() != 1
    {
        return Err(BAD_PATH);
    }
    if files.values().map(|file| file.len() as u64).sum::<u64>() > 64 * 1024 * 1024 {
        return Err(crate::eprj::source::LIMIT);
    }
    Ok(())
}

// Every failure after reservation is indeterminate to the caller. Never remove or overwrite paths.
pub(in crate::eprj) fn publish(
    output: &Path,
    files: &BTreeMap<String, String>,
) -> Result<Project, Problem> {
    validate(files)?;
    let output = destination(output, None)?;
    fs::create_dir(&output).map_err(|err| {
        if err.kind() == ErrorKind::AlreadyExists {
            crate::outputs::EXISTS
        } else {
            BAD_PATH
        }
    })?;
    write_files(&output, files).map_err(|_| UNVERIFIED)
}
