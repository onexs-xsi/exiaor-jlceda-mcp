//! Windows page-file backed snapshot. No project data is serialized to a
//! project directory, port, registry key, or persistent state file.
use super::{Page, Problem, UNAVAILABLE};
#[cfg(feature = "desktop")]
use crate::desktop::{self, IO};
use crate::state::storage;
use serde::{Deserialize, Serialize};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    path::Path,
    ptr,
};
use windows_sys::Win32::{Foundation::*, System::Memory::*};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Descriptor {
    generation: u64,
    captured_at: u64,
    id: String,
    name: String,
    length: usize,
    sha256: String,
}

fn name(s: &str) -> Result<Vec<u16>, Problem> {
    if s.len() != 32 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(UNAVAILABLE);
    }
    Ok(format!("Local\\{}-{s}\0", crate::NAME)
        .encode_utf16()
        .collect())
}

pub(super) const MAX: usize = 16 * 1024 * 1024;
const RECORD: &str = "snapshot.json";

#[cfg(feature = "desktop")]
pub(super) fn publish(
    dir: &Path,
    generation: u64,
    at: u64,
    id: &str,
    data: &[&Page],
) -> Result<OwnedHandle, Problem> {
    let bytes = serde_json::to_vec(data).map_err(|_| IO)?;
    if bytes.is_empty() || bytes.len() > MAX {
        return Err(IO);
    }
    let nonce = super::token()?;
    let wide = name(&nonce)?;
    // SAFETY: local page-file mapping of a checked non-zero size. No handle
    // inheritance. A name collision must never reuse another mapping.
    let handle = unsafe {
        let raw = CreateFileMappingW(
            INVALID_HANDLE_VALUE,
            ptr::null(),
            PAGE_READWRITE,
            0,
            bytes.len() as u32,
            wide.as_ptr(),
        );
        if raw.is_null() {
            return Err(IO);
        }
        let collision = GetLastError() == ERROR_ALREADY_EXISTS;
        let h = OwnedHandle::from_raw_handle(raw);
        if collision {
            return Err(IO);
        }
        let view = MapViewOfFile(h.as_raw_handle(), FILE_MAP_WRITE, 0, 0, bytes.len());
        if view.Value.is_null() {
            return Err(IO);
        }
        ptr::copy_nonoverlapping(bytes.as_ptr(), view.Value.cast(), bytes.len());
        UnmapViewOfFile(view);
        h
    };
    let d = Descriptor {
        generation,
        captured_at: at,
        id: id.to_owned(),
        name: nonce,
        length: bytes.len(),
        sha256: crate::outputs::sha256(&bytes),
    };
    desktop::store(dir, RECORD, &serde_json::to_vec(&d).map_err(|_| IO)?)?;
    Ok(handle)
}

fn descriptor(dir: &Path, generation: u64) -> Result<Descriptor, Problem> {
    let d: Descriptor =
        serde_json::from_slice(&storage::read(&dir.join(RECORD), 1024)?.ok_or(UNAVAILABLE)?)
            .map_err(|_| UNAVAILABLE)?;
    if d.generation != generation
        || d.length == 0
        || d.length > MAX
        || d.id.len() != 32
        || !d.id.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err(UNAVAILABLE);
    }
    Ok(d)
}

pub(super) fn available(dir: &Path, generation: u64) -> bool {
    let Ok(wide) = descriptor(dir, generation).and_then(|d| name(&d.name)) else {
        return false;
    };
    // SAFETY: terminated name, no inheritance, close the probe handle immediately.
    unsafe {
        let h = OpenFileMappingW(FILE_MAP_READ, 0, wide.as_ptr());
        if h.is_null() {
            return false;
        }
        CloseHandle(h);
        true
    }
}

pub(super) fn read(dir: &Path, generation: u64) -> Result<(Vec<Page>, u64, String), Problem> {
    let d = descriptor(dir, generation)?;
    let wide = name(&d.name)?;
    let mut bytes = vec![0u8; d.length];
    // SAFETY: request exactly the checked size and make an owned copy while
    // the read-only view is mapped. Never deserialize from shared memory.
    unsafe {
        let raw = OpenFileMappingW(FILE_MAP_READ, 0, wide.as_ptr());
        if raw.is_null() {
            return Err(UNAVAILABLE);
        }
        let h = OwnedHandle::from_raw_handle(raw);
        let view = MapViewOfFile(h.as_raw_handle(), FILE_MAP_READ, 0, 0, bytes.len());
        if view.Value.is_null() {
            return Err(UNAVAILABLE);
        }
        ptr::copy_nonoverlapping(view.Value.cast(), bytes.as_mut_ptr(), bytes.len());
        UnmapViewOfFile(view);
    }
    if crate::outputs::sha256(&bytes) != d.sha256 {
        return Err(UNAVAILABLE);
    }
    let pages: Vec<Page> = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    if pages
        .last()
        .is_none_or(|page| page.captured_at != d.captured_at)
        || descriptor(dir, generation)?.id != d.id
    {
        return Err(UNAVAILABLE);
    }
    for (i, page) in pages.iter().enumerate() {
        page.data.validate()?;
        super::check_append(&pages[..i], &page.data)?;
    }
    Ok((pages, d.captured_at, d.id))
}

#[cfg(feature = "desktop")]
pub(super) fn clear(dir: &Path) {
    let path = dir.join(RECORD);
    if storage::check(&path, false) == Ok(true) {
        let _ = std::fs::remove_file(path);
    }
}
