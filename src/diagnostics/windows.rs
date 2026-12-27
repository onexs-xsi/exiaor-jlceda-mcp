//! Win32 file identity and deletion by handle. std has no stable Windows
//! hard-link count or delete-by-handle API. These three calls need no GUI.
use std::{
    ffi::c_void,
    fs::{File, OpenOptions},
    io::{self, ErrorKind},
    os::windows::{
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::Path,
};

const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_READ_ATTRIBUTES: u32 = 0x80;
const DELETE: u32 = 0x10000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const GENERIC_READ: u32 = 0x8000_0000;

#[repr(C)]
#[derive(Default)]
struct ByHandleFileInformation {
    attributes: u32,
    times: [[u32; 2]; 3],
    volume_serial: u32,
    size: [u32; 2],
    links: u32,
    index: [u32; 2],
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetDriveTypeW(root: *const u16) -> u32;
    fn GetFileInformationByHandle(file: *mut c_void, info: *mut ByHandleFileInformation) -> i32;
    fn SetFileInformationByHandle(
        file: *mut c_void,
        class: i32,
        info: *const c_void,
        size: u32,
    ) -> i32;
}

// Lexical path validation has already ruled out UNC, devices and ADS.
// Reject mapped remote drives too, before querying any directory entries.
pub(super) fn check(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let (Prefix::Disk(disk) | Prefix::VerbatimDisk(disk)) = prefix.kind() else {
        return false;
    };
    let root = [u16::from(disk), b':' as u16, b'\\' as u16, 0];
    // SAFETY: a fixed local drive designation, terminated and valid for the call.
    matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 6)
}

pub(super) fn pin(path: &Path, pins: &mut Vec<File>) -> io::Result<()> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(1 | 2) // FILE_SHARE_READ | FILE_SHARE_WRITE, never FILE_SHARE_DELETE
        .custom_flags(OPEN_REPARSE_POINT | BACKUP_SEMANTICS)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
        return Err(ErrorKind::InvalidData.into());
    }
    pins.push(file);
    Ok(())
}

pub(super) fn exclusive(options: &mut OpenOptions, create: bool) {
    options.share_mode(0).custom_flags(OPEN_REPARSE_POINT);
    let mode = if create { GENERIC_WRITE } else { GENERIC_READ };
    options.access_mode(mode | DELETE);
}

pub(super) fn single(file: &File) -> io::Result<()> {
    let mut info = ByHandleFileInformation::default();
    // SAFETY: the handle is borrowed for the call. info has the C layout
    // of BY_HANDLE_FILE_INFORMATION, with three pairs of FILETIME words.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if info.links != 1 {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(())
}

pub(super) fn remove(file: File, _: &Path) -> io::Result<()> {
    const DISPOSITION: i32 = 4; // FileDispositionInfo
    let delete: u8 = 1;
    // SAFETY: FILE_DISPOSITION_INFO is one BOOLEAN. Delete only the exact
    // ordinary, single-link file already held with exclusive access.
    let ok = unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            DISPOSITION,
            (&raw const delete).cast(),
            1,
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

// Query only the fixed binary resource. Never execute the candidate or
// return localized strings, names or paths from its version information.
pub(super) fn file_version(path: &Path) -> Option<String> {
    use std::{mem::size_of, os::windows::ffi::OsStrExt, ptr};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_VER_GET_NEUTRAL, GetFileVersionInfoExW, GetFileVersionInfoSizeExW, VS_FIXEDFILEINFO,
        VerQueryValueW,
    };

    let pin = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(1 | 2)
        .custom_flags(OPEN_REPARSE_POINT)
        .open(path)
        .ok()?;
    let meta = pin.metadata().ok()?;
    if !meta.is_file() || meta.file_attributes() & 0x400 != 0 {
        return None;
    }
    let name: Vec<_> = path.as_os_str().encode_wide().chain([0]).collect();
    let mut unused = 0;
    // SAFETY: name is a complete NUL-terminated local path. Its ancestors
    // and the file are held open without sharing delete access.
    let bytes =
        unsafe { GetFileVersionInfoSizeExW(FILE_VER_GET_NEUTRAL, name.as_ptr(), &mut unused) };
    if !(size_of::<VS_FIXEDFILEINFO>() as u32..=1024 * 1024).contains(&bytes) {
        return None;
    }
    let mut buf = vec![0u32; (bytes as usize).div_ceil(size_of::<u32>())];
    // SAFETY: the aligned buffer covers the requested byte count and outlives
    // the query below. The path is the same as for the size query.
    if unsafe {
        GetFileVersionInfoExW(
            FILE_VER_GET_NEUTRAL,
            name.as_ptr(),
            0,
            bytes,
            buf.as_mut_ptr().cast(),
        )
    } == 0
    {
        return None;
    }
    let mut view = ptr::null_mut();
    let mut length = 0;
    // SAFETY: query the root of the version block with live output slots.
    if unsafe {
        VerQueryValueW(
            buf.as_ptr().cast(),
            [b'\\' as u16, 0].as_ptr(),
            &mut view,
            &mut length,
        )
    } == 0
    {
        return None;
    }
    let offset = view.addr().checked_sub(buf.as_ptr().addr())?;
    if (length as usize) < size_of::<VS_FIXEDFILEINFO>()
        || offset.checked_add(length as usize)? > bytes as usize
    {
        return None;
    }
    // SAFETY: the complete fixed block fits in buf. Its fields are integers.
    let fixed = unsafe { view.cast::<VS_FIXEDFILEINFO>().read_unaligned() };
    let (ms, ls) = (fixed.dwFileVersionMS, fixed.dwFileVersionLS);
    if fixed.dwSignature != 0xfeef04bd || (ms == 0 && ls == 0) {
        return None;
    }
    let mut number = format!("{}.{}.{}", ms >> 16, ms & 0xffff, ls >> 16);
    if ls & 0xffff != 0 {
        number.push_str(&format!(".{}", ls & 0xffff));
    }
    Some(number)
}
