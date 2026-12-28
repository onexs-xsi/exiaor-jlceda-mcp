//! A manifest with a pinned digest. Local and online sources supply bytes
//! only for fixed names. Never resolve a path or URL from a package.
use std::{fs, io::Read, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::TARGET;
use crate::{
    NAME, VERSION,
    catalog::Problem,
    diagnostics::local_path,
    json_input,
    outputs::{self, local},
};

pub(super) const MAX_PROGRAM: u64 = 256 * 1024 * 1024;
pub(super) const MAX_MANIFEST: u64 = 16 * 1024;
pub(super) const MANIFEST: &str = "update.json";
pub(super) const EXE: &str = "exiaor-jlceda-mcp.exe";
pub(super) const NOTICES: &str = "THIRD-PARTY-NOTICES.txt";
pub(super) const INVENTORY: &str = "THIRD-PARTY-COMPONENTS.json";
const INPUT: Problem = Problem {
    code: "invalid_update_file",
    message: "Use bounded, regular local files in a plain directory. Keep all package members together. Verify requires exactly the four package files.",
};
const INVALID: Problem = Problem {
    code: "invalid_update_manifest",
    message: "Check update.json, the application, repository, file declarations and matching component inventory.",
};
pub(super) const INCOMPATIBLE: Problem = Problem {
    code: "incompatible_update",
    message: "This package must be a Windows x64 MSVC build with the same desktop feature as this program.",
};
pub(super) const MISMATCH: Problem = Problem {
    code: "update_digest_mismatch",
    message: "A size or SHA-256 differs. Check the manifest digest against an independent trusted source.",
};
pub(super) const VERSION_ORDER: Problem = Problem {
    code: "update_not_newer",
    message: "Only a strictly higher numeric release version with a different executable can be staged.",
};

pub(super) fn read(path: &Path, limit: u64) -> Result<Vec<u8>, Problem> {
    // A mapped network share can look like an ordinary drive letter.
    // Reject it before checking ancestors, even for the running executable.
    if !local_path(path) {
        return Err(INPUT);
    }
    let path = local::checked_leaf(path).map_err(|_| INPUT)?;
    let size = fs::symlink_metadata(&path).map_err(|_| INPUT)?.len();
    if !(1..=limit).contains(&size) || !local::regular_file(&path, size) {
        return Err(INPUT);
    }
    let mut data = Vec::new();
    fs::File::open(&path)
        .map_err(|_| INPUT)?
        .take(size + 1)
        .read_to_end(&mut data)
        .map_err(|_| INPUT)?;
    if data.len() as u64 != size || !local::regular_file(&path, size) {
        return Err(INPUT);
    }
    Ok(data)
}

pub(super) fn hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

pub(super) fn version(s: &str) -> Result<[u32; 3], Problem> {
    let mut parts = s.split('.');
    let mut v = [0; 3];
    for value in &mut v {
        let text = parts.next().ok_or(INVALID)?;
        *value = text.parse().map_err(|_| INVALID)?;
        if text != value.to_string() {
            return Err(INVALID);
        }
    }
    if parts.next().is_some() {
        return Err(INVALID);
    }
    Ok(v)
}

// Check PE signature, AMD64 machine type, executable (not DLL) flag and PE32+.
// These checks describe the container, not its origin or runtime behavior.
fn executable(data: &[u8]) -> bool {
    if data.len() < 64 || !data.starts_with(b"MZ") {
        return false;
    }
    let offset = u32::from_le_bytes(data[60..64].try_into().unwrap()) as usize;
    let Some(h) = data.get(offset..) else {
        return false;
    };
    if offset < 64 || h.len() < 26 || !h.starts_with(b"PE\0\0\x64\x86") || h[24..26] != [0x0b, 0x02]
    {
        return false;
    }
    let word = |n: usize| u16::from_le_bytes([h[n], h[n + 1]]);
    let optional = word(20) as usize;
    word(22) & 0x2002 == 2
        && word(6) > 0
        && optional >= 112
        && h.len() >= 24 + optional + 40 * word(6) as usize
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct FileEntry {
    bytes: u64,
    sha256: String,
}

impl FileEntry {
    fn check(&self, limit: u64) -> Result<(), Problem> {
        if !hex(&self.sha256, 64) || !(1..=limit).contains(&self.bytes) {
            return Err(INVALID);
        }
        Ok(())
    }

    fn verify(&self, data: Vec<u8>) -> Result<Vec<u8>, Problem> {
        if self.bytes != data.len() as u64 || self.sha256 != outputs::sha256(&data) {
            return Err(MISMATCH);
        }
        Ok(data)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: u32,
    name: String,
    repository: String,
    version: String,
    revision: String,
    target: String,
    desktop: bool,
    program: FileEntry,
    inventory: FileEntry,
    notices: FileEntry,
}

const MAX_NOTICES: u64 = 16 * 1024 * 1024;
const MAX_INVENTORY: u64 = 8 * 1024 * 1024;

/// Keep the exact digest-checked bytes alongside the decoded declaration.
pub(super) struct Declaration {
    manifest: Manifest,
    raw: Vec<u8>,
}

impl Declaration {
    pub(super) fn parse(raw: Vec<u8>, trusted: &str, current: &Value) -> Result<Self, Problem> {
        if raw.is_empty() || raw.len() as u64 > MAX_MANIFEST || !hex(trusted, 64) {
            return Err(INVALID);
        }
        if outputs::sha256(&raw) != trusted {
            return Err(MISMATCH);
        }
        let manifest: Manifest =
            serde_json::from_value(json_input::parse(&raw).ok_or(INVALID)?).map_err(|_| INVALID)?;
        if manifest.schema != 1
            || manifest.name != NAME
            || manifest.repository != env!("CARGO_PKG_REPOSITORY")
            || !hex(&manifest.revision, 40)
            || manifest.revision.bytes().all(|c| c == b'0')
        {
            return Err(INVALID);
        }
        if manifest.target != TARGET || current["desktop"] != manifest.desktop {
            return Err(INCOMPATIBLE);
        }
        version(&manifest.version)?;
        manifest.inventory.check(MAX_INVENTORY)?;
        manifest.notices.check(MAX_NOTICES)?;
        manifest.program.check(MAX_PROGRAM)?;
        Ok(Self { manifest, raw })
    }

    pub(super) fn summary(&self) -> Value {
        json!(&self.manifest)
    }

    pub(super) fn members(&self) -> [(&'static str, u64, &str); 3] {
        let m = &self.manifest;
        [
            (EXE, m.program.bytes, &m.program.sha256),
            (INVENTORY, m.inventory.bytes, &m.inventory.sha256),
            (NOTICES, m.notices.bytes, &m.notices.sha256),
        ]
    }

    pub(super) fn require_newer(&self, current: &Value) -> Result<(), Problem> {
        if version(&self.manifest.version)? <= version(VERSION)?
            || current["sha256"] == self.manifest.program.sha256
        {
            return Err(VERSION_ORDER);
        }
        Ok(())
    }

    pub(super) fn fetch(
        self,
        current: &Value,
        mut fetch: impl FnMut(&str, u64) -> Result<Vec<u8>, Problem>,
    ) -> Result<Package, Problem> {
        self.require_newer(current)?;
        let Self { manifest, raw } = self;
        let inventory = manifest
            .inventory
            .verify(fetch(INVENTORY, MAX_INVENTORY)?)?;
        let report = json_input::parse(&inventory).ok_or(INVALID)?;
        let app = &report["application"];
        if report["format_version"] != 1
            || report["target"] != TARGET
            || app["name"] != NAME
            || app["version"] != manifest.version
            || app["desktop"] != manifest.desktop
            || !report["components"]
                .as_array()
                .is_some_and(|rows| !rows.is_empty())
        {
            return Err(INVALID);
        }
        let notices = manifest.notices.verify(fetch(NOTICES, MAX_NOTICES)?)?;
        let notice = std::str::from_utf8(&notices).map_err(|_| INVALID)?;
        if !notice
            .lines()
            .take(6)
            .any(|line| line.contains(&format!("{NAME} {}  /  {TARGET}", manifest.version)))
        {
            return Err(INVALID);
        }
        let program = manifest.program.verify(fetch(EXE, MAX_PROGRAM)?)?;
        if !executable(&program) {
            return Err(INCOMPATIBLE);
        }
        Ok(Package {
            manifest,
            files: [
                (NOTICES, notices),
                (INVENTORY, inventory),
                (MANIFEST, raw),
                (EXE, program),
            ],
        })
    }
}

pub(super) struct Package {
    manifest: Manifest,
    files: [(&'static str, Vec<u8>); 4],
}

impl Package {
    pub(super) fn load(path: &Path, trusted: &str, current: &Value) -> Result<Self, Problem> {
        if path.file_name() != Some(MANIFEST.as_ref()) || !hex(trusted, 64) {
            return Err(INVALID);
        }
        let base = path.parent().ok_or(INPUT)?;
        Declaration::parse(read(path, MAX_MANIFEST)?, trusted, current)?
            .fetch(current, |name, limit| read(&base.join(name), limit))
    }
    pub(super) fn summary(&self) -> Value {
        json!(&self.manifest)
    }

    pub(super) fn publish(self, dest: &Path) -> Result<(), Problem> {
        // Publish the executable last. Each member comes from the inspected
        // bytes. Release them before reopening the destination for verification.
        for (name, bytes) in self.files {
            outputs::publish(&dest.join(name), &bytes)?;
        }
        Ok(())
    }

    // An input folder can contain unrelated files. A staged folder must
    // contain exactly the declared set, with every digest checked from disk.
    pub(super) fn verify(
        path: &Path,
        trusted: &str,
        current: &Value,
    ) -> Result<(Value, usize), Problem> {
        if !local_path(path) {
            return Err(INPUT);
        }
        let resolved = local::checked_leaf(path).map_err(|_| INPUT)?;
        let package = Self::load(&resolved, trusted, current)?;
        let dest = resolved.parent().ok_or(INPUT)?;
        let entries = fs::read_dir(dest).map_err(|_| INPUT)?;
        let mut count = 0;
        for entry in entries {
            let item = entry.map_err(|_| INPUT)?;
            let Some((_, bytes)) = package
                .files
                .iter()
                .find(|(name, _)| item.file_name() == *name)
            else {
                return Err(INPUT);
            };
            if !local::regular_file(&item.path(), bytes.len() as u64) {
                return Err(INPUT);
            }
            count += 1;
        }
        if count != package.files.len()
            || !local_path(path)
            || local::checked_leaf(path).map_err(|_| INPUT)? != resolved
        {
            return Err(INPUT);
        }
        Ok((package.summary(), count))
    }
}
