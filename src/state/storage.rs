//! State is local to the configured user directory. Never follow a redirected
//! component into a different directory, including Windows mount points.
use std::{
    fs::{self, File, Metadata, OpenOptions},
    io::{ErrorKind, Read},
    path::Path,
};

use super::{IO_ERROR, Problem};

fn redirected(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

/// Missing is distinct from an inaccessible or redirected location.
pub(crate) fn check(path: &Path, directory: bool) -> Result<bool, Problem> {
    // Validate the spelling before even querying metadata on a network path.
    if !crate::outputs::local::valid_path(path) {
        return Err(IO_ERROR);
    }
    for item in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let meta = match item.symlink_metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(IO_ERROR),
        };
        let expected_type = if item == path && !directory {
            meta.is_file()
        } else {
            meta.is_dir()
        };
        if redirected(&meta) || !expected_type {
            return Err(IO_ERROR);
        }
    }
    Ok(true)
}

pub(super) fn builder() -> fs::DirBuilder {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        let mut builder = fs::DirBuilder::new();
        builder.mode(0o700);
        builder
    }
    #[cfg(not(unix))]
    fs::DirBuilder::new()
}

pub(crate) fn directory(path: &Path) -> Result<(), Problem> {
    if check(path, true)? {
        return Ok(());
    }
    builder()
        .recursive(true)
        .create(path)
        .map_err(|_| IO_ERROR)?;
    check(path, true)?.then_some(()).ok_or(IO_ERROR)
}

pub(crate) fn private_file(options: &mut OpenOptions) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const OPEN_REPARSE_POINT: u32 = 0x00200000;
        options.custom_flags(OPEN_REPARSE_POINT);
    }
    #[cfg(not(any(windows, unix)))]
    let _ = options;
}

pub(crate) fn regular(file: &File) -> Result<(), Problem> {
    let metadata = file.metadata().map_err(|_| IO_ERROR)?;
    if !metadata.is_file() || redirected(&metadata) {
        return Err(IO_ERROR);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.nlink() != 1 {
            return Err(IO_ERROR);
        }
    }
    Ok(())
}

pub(crate) fn read(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, Problem> {
    if !check(path, false)? {
        return Ok(None);
    }
    let mut options = OpenOptions::new();
    private_file(&mut options);
    let file = options.read(true).open(path).map_err(|_| IO_ERROR)?;
    regular(&file)?;
    let mut data = Vec::new();
    if file
        .take(limit + 1)
        .read_to_end(&mut data)
        .map_err(|_| IO_ERROR)?
        > limit as usize
    {
        return Err(IO_ERROR);
    }
    Ok(Some(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn state_rejects_redirected_prefixes_before_opening_an_ancestor() {
        assert_eq!(
            check(Path::new("//example.invalid/share/operations"), true),
            Err(IO_ERROR)
        );
        #[cfg(windows)]
        for name in [
            r"\\?\UNC\example.invalid\share\operations",
            r"\\.\pipe\operations",
            r"\\?\GLOBALROOT\Device\operations",
        ] {
            assert_eq!(check(Path::new(name), true), Err(IO_ERROR));
        }
    }
}
