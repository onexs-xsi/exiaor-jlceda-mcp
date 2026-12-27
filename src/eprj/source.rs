//! Enumerate only the folder format's fixed locations. Metadata is never a path.
use crate::{catalog::Problem, outputs::sha256};
use serde::Serialize;
use std::{
    fs::{self, Metadata},
    io::Read,
    path::{Component, Path, PathBuf},
};

const UNSAFE: Problem = Problem {
    code: "unsafe_project_path",
    message: "Use a local absolute project path without traversal, links, reparse points or special files.",
};
const IO: Problem = Problem {
    code: "project_io",
    message: "Cannot read the specified project or a source changed during reading.",
};
const ENTRY: Problem = Problem {
    code: "project_entry",
    message: "Specify a folder with exactly one .eprj3 index, or that file itself.",
};
pub(super) const LIMIT: Problem = Problem {
    code: "project_limit",
    message: "A project can have at most 8192 directory entries, 64 MiB of recognized files and 250000 log lines.",
};

#[derive(Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Source {
    pub file: String,
    pub bytes: usize,
    pub sha256: String,
    #[serde(skip)]
    pub raw: String,
}

pub(super) struct Snapshot {
    pub files: Vec<Source>,
    pub ignored: usize,
    pub sha256: String,
}

#[cfg(any(windows, test))]
fn is_reparse_point(attributes: u32) -> bool {
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[test]
fn windows_reparse_bit_applies_to_files_and_directories() {
    for base in [0, 0x10, 0x20, 0x23] {
        assert!(!is_reparse_point(base));
        assert!(is_reparse_point(base | 0x400));
    }
}

fn check(path: &Path) -> Result<Metadata, Problem> {
    let meta = path.symlink_metadata().map_err(|_| IO)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if is_reparse_point(meta.file_attributes()) {
            return Err(UNSAFE);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.is_file() && meta.nlink() > 1 {
            return Err(UNSAFE);
        }
    }
    if !meta.is_dir() && !meta.is_file() {
        return Err(UNSAFE);
    }
    Ok(meta)
}

fn safe_name(name: &str) -> bool {
    !name.contains([':', '\\', '/']) && !name.ends_with([' ', '.'])
}

pub(super) fn check_target(path: &Path) -> Result<Metadata, Problem> {
    if !path.is_absolute() || path.file_name().is_none() {
        return Err(UNSAFE);
    }
    let mut prefix = PathBuf::new();
    for part in path.components() {
        match part {
            Component::RootDir => (),
            #[cfg(windows)]
            Component::Prefix(p)
                if matches!(
                    p.kind(),
                    std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)
                ) => {}
            Component::Normal(n) if n.to_str().is_some_and(safe_name) => {
                prefix.push(n);
                check(&prefix)?;
                continue;
            }
            _ => return Err(UNSAFE),
        }
        prefix.push(part);
    }
    check(path)
}

#[derive(Default)]
struct Layout {
    entries: usize,
    indexes: Vec<PathBuf>,
    sources: Vec<PathBuf>,
    ignored: usize,
}

impl Layout {
    fn scan(&mut self, root: &Path, folder: &str) -> Result<(), Problem> {
        let dir = root.join(folder);
        for child in fs::read_dir(dir).map_err(|_| IO)? {
            self.entries += 1;
            if self.entries > 8192 {
                return Err(LIMIT);
            }
            let path = child.map_err(|_| IO)?.path();
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .filter(|s| safe_name(s))
                .ok_or(UNSAFE)?;
            let meta = check(&path)?;
            if meta.is_dir() {
                if folder.is_empty() && matches!(name, "sch" | "pcb" | "panel") {
                    self.scan(root, name)?;
                } else if folder == "sch" {
                    self.scan(root, &format!("sch/{name}"))?;
                } else {
                    self.ignored += 1;
                }
                continue;
            }
            let ext = path
                .extension()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            match (folder, ext.as_str()) {
                ("", "eprj3") => self.indexes.push(path),
                ("pcb", "epcb2") | ("panel", "epan2") => self.sources.push(path),
                (sub, "esch2" | "ecfg" | "evar") if sub.starts_with("sch/") => {
                    self.sources.push(path)
                }
                _ => self.ignored += 1,
            }
        }
        Ok(())
    }
}

impl Snapshot {
    pub fn read(path: &Path) -> Result<Self, Problem> {
        let directory = check_target(path)?.is_dir();
        let root = if directory {
            path
        } else {
            path.parent().ok_or(ENTRY)?
        };
        if root.file_name().is_none()
            || (!directory
                && !path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("eprj3")))
        {
            return Err(ENTRY);
        }
        let mut layout = Layout::default();
        layout.scan(root, "")?;
        let [index] = layout.indexes.as_slice() else {
            return Err(ENTRY);
        };
        if !directory
            && path.canonicalize().map_err(|_| IO)? != index.canonicalize().map_err(|_| IO)?
        {
            return Err(ENTRY);
        }
        layout.sources.sort();
        let mut remaining = 64u64 * 1024 * 1024;
        let mut files = Vec::new();
        for source in std::iter::once(index).chain(&layout.sources) {
            let file = source
                .strip_prefix(root)
                .map_err(|_| UNSAFE)?
                .to_str()
                .ok_or(UNSAFE)?
                .replace('\\', "/");
            let before = check_target(source)?;
            if !before.is_file() || before.len() > remaining {
                return Err(LIMIT);
            }
            let mut bytes = Vec::new();
            fs::File::open(source)
                .map_err(|_| IO)?
                .take(before.len() + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| IO)?;
            let after = check_target(source)?;
            if bytes.len() as u64 != before.len()
                || after.len() != before.len()
                || before.modified().ok() != after.modified().ok()
            {
                return Err(IO);
            }
            remaining -= before.len();
            files.push(Source {
                file,
                bytes: bytes.len(),
                sha256: sha256(&bytes),
                raw: String::from_utf8(bytes).map_err(|_| Problem {
                    code: "project_encoding",
                    message: "The .eprj3 index and recognized sources must be UTF-8.",
                })?,
            });
        }
        let sha256 = Self::fingerprint(&files);
        Ok(Self {
            files,
            ignored: layout.ignored,
            sha256,
        })
    }

    pub(super) fn fingerprint(files: &[Source]) -> String {
        let manifest: Vec<_> = files.iter().map(|s| (&s.file, &s.sha256)).collect();
        sha256(&serde_json::to_vec(&manifest).expect("manifest strings"))
    }

    // Staging keeps the original relative file names and manifest order.
    pub(super) fn refresh(&mut self) {
        for f in &mut self.files {
            f.bytes = f.raw.len();
            f.sha256 = sha256(f.raw.as_bytes());
        }
        self.sha256 = Self::fingerprint(&self.files);
    }
}
