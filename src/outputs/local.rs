//! Preflight a new file or directory. Publication must still reserve the final
//! name exclusively, because an independent process can change a checked path.
use std::{
    fs::{self, Metadata},
    io::ErrorKind,
    path::{Component, Path, PathBuf},
};

use super::{EXISTS, INVALID_PATH};
use crate::catalog::Problem;

/// A single portable output component, also used by folder-project writers.
pub(crate) fn valid_name(name: &str) -> bool {
    if name.is_empty()
        || name.ends_with([' ', '.'])
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let upper = name
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    !matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !["COM", "LPT"].iter().any(|prefix| {
        upper.strip_prefix(prefix).is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    })
}

// Inspect the original spelling too: Path::components normalizes internal
// dots and some trailing separators. Only verbatim *disk* paths are local.
#[cfg(any(windows, test))]
fn windows_path(raw: &str) -> bool {
    let verbatim = raw.strip_prefix(r"\\?\");
    let disk = verbatim.unwrap_or(raw);
    let [letter, b':', b'\\' | b'/', ..] = disk.as_bytes() else {
        return false;
    };
    if !letter.is_ascii_alphabetic()
        || verbatim.is_some() && disk.contains('/')
        || disk.ends_with(['/', '\\'])
    {
        return false;
    }
    disk[3..]
        .split(['/', '\\'])
        .filter(|s| !s.is_empty())
        .all(valid_name)
}

pub(crate) fn valid_path(path: &Path) -> bool {
    if !path.is_absolute()
        || path.file_name().is_none()
        || path.components().any(|c| matches!(c, Component::ParentDir))
    {
        return false;
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        matches!(path.components().next(), Some(Component::Prefix(p))
            if matches!(p.kind(),Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
            && path.to_str().is_some_and(windows_path)
    }
    #[cfg(not(windows))]
    {
        let bytes = path.as_os_str().as_encoded_bytes();
        !bytes.starts_with(b"//") && !bytes.contains(&0) && !bytes.ends_with(b"/.")
    }
}

#[cfg(any(windows, test))]
fn reparse(attributes: u32) -> bool {
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

fn redirected(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        reparse(metadata.file_attributes())
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

/// Require every existing ancestor, including the disk root, to be a plain
/// directory. No filesystem call is made before the entire path passes syntax checks.
pub(crate) fn checked_leaf(path: &Path) -> Result<PathBuf, Problem> {
    if !valid_path(path) {
        return Err(INVALID_PATH);
    }
    let parent = path.parent().ok_or(INVALID_PATH)?;
    let name = path.file_name().ok_or(INVALID_PATH)?;
    for dir in parent.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let metadata = dir.symlink_metadata().map_err(|_| INVALID_PATH)?;
        if redirected(&metadata) || !metadata.is_dir() {
            return Err(INVALID_PATH);
        }
    }
    // Resolve only the checked parent. Do not canonicalize the proposed leaf.
    let resolved = fs::canonicalize(parent)
        .map_err(|_| INVALID_PATH)?
        .join(name);
    if !valid_path(&resolved) {
        return Err(INVALID_PATH);
    }
    Ok(resolved)
}

pub(crate) fn destination(path: &Path) -> Result<PathBuf, Problem> {
    let resolved = checked_leaf(path)?;
    match resolved.symlink_metadata() {
        Ok(meta) if redirected(&meta) || (!meta.is_dir() && !meta.is_file()) => Err(INVALID_PATH),
        Ok(_) => Err(EXISTS),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(resolved),
        Err(_) => Err(INVALID_PATH),
    }
}

pub(crate) fn regular_file(path: &Path, size: u64) -> bool {
    checked_leaf(path).is_ok_and(|resolved| {
        resolved == path
            && resolved
                .symlink_metadata()
                .is_ok_and(|m| m.is_file() && !redirected(&m) && m.len() == size)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_native_and_verbatim_drive_paths_without_probing_the_disk() {
        for drive in ['X', 'a', 'Z'] {
            for good in [
                r"\result.csv",
                r"\图纸\电源.svg",
                "/dir/auxiliary.json",
                r"\A\.drawing\com10.svg",
            ] {
                assert!(windows_path(&format!("{drive}:{good}")));
            }
            assert!(windows_path(&format!(r"\\?\{drive}:\用户\输出目录")));
            assert!(!windows_path(&format!(r"\\.\{drive}:\project\dir")));
            assert!(!windows_path(&format!(r"\\?\{drive}:\dir/leaf")));
            assert!(!windows_path(&format!(r"\\?\{drive}:\dir\..\file")));
            for bad in [
                r"relative",
                r"\dir:stream\x.csv",
                r"\aux.txt\x.svg",
                r"\folder\PRN.dat",
                r"\folder\ConIn$",
                r"\CONOUT$.txt",
                r"\a\CoM1.svg",
                r"\folder\lpt².x",
                r"\nul .svg",
                r"\a.\file",
                r"\a \file",
                r"\a\b.",
                r"\a\b ",
                r"\..\file",
                r"\dir\.\file",
                r"\a\file.csv\",
                r"\a\*.csv",
                r"\a|b\x.svg",
                "\\dir\\a\u{0}.svg",
            ] {
                assert!(!windows_path(&format!("{drive}:{bad}")), "{bad}");
            }
        }
        for bad in [
            r"\\example.invalid\share\x.csv",
            r"\\?\UNC\host\share\file",
            r"\\?\GLOBALROOT\Device\Harddisk0\file",
            r"\\?\Volume{a}\file",
            r"\rooted",
            r"//example.invalid/share/x",
        ] {
            assert!(!windows_path(bad), "{bad}");
        }
    }

    #[test]
    fn reparse_bit_blocks_directory_and_file_variants() {
        for base in [0, 0x10, 0x20, 0x21] {
            assert!(!reparse(base));
            assert!(reparse(base | 0x400));
        }
    }

    #[test]
    fn fresh_leaf_and_ordinary_existing_destinations_are_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let location = dir.path().join("测试工程");
        assert_eq!(
            destination(&location).unwrap(),
            dir.path().canonicalize().unwrap().join("测试工程")
        );
        assert!(!location.exists());
        fs::create_dir(&location).unwrap();
        assert_eq!(destination(&location), Err(EXISTS));
        let file = location.join("drawing.svg");
        assert!(destination(&file).is_ok());
        fs::write(&file, b"existing").unwrap();
        assert_eq!(destination(&file), Err(EXISTS));
        assert_eq!(destination(&file.join("child")), Err(INVALID_PATH));
        assert_eq!(
            destination(&location.join("missing/new.svg")),
            Err(INVALID_PATH)
        );
        assert_eq!(
            destination(&location.join("../other.svg")),
            Err(INVALID_PATH)
        );
        assert_eq!(destination(Path::new("relative.csv")), Err(INVALID_PATH));
        assert_eq!(fs::read(file).unwrap(), b"existing");
    }

    #[cfg(unix)]
    #[test]
    fn neither_a_linked_ancestor_nor_a_dangling_leaf_is_a_fresh_path() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("plain");
        fs::create_dir(&nested).unwrap();
        let link = dir.path().join("alias");
        symlink(&nested, &link).unwrap();
        assert_eq!(destination(&link.join("sheet.json")), Err(INVALID_PATH));
        let missing = dir.path().join("missing.csv");
        symlink(nested.join("absent"), &missing).unwrap();
        assert_eq!(destination(&missing), Err(INVALID_PATH));
    }
}
