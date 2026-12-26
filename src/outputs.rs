//! Publish complete files without overwriting an existing destination.
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
};
use tempfile::NamedTempFile;

use crate::catalog::Problem;

pub fn sha256(data: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut hash = String::with_capacity(64);
    for byte in Sha256::digest(data) {
        write!(&mut hash, "{byte:02x}").expect("writing into String");
    }
    hash
}

pub const EXISTS: Problem = Problem {
    code: "output_exists",
    message: "The destination already exists. Use a new output path.",
};
pub const INVALID_PATH: Problem = Problem {
    code: "invalid_output",
    message: "Specify a new absolute file path with the required extension in an existing directory.",
};
const WRITE_FAILED: Problem = Problem {
    code: "write_failed",
    message: "Could not publish the output. Check permissions and available space.",
};
const VERIFY_FAILED: Problem = Problem {
    code: "verify_failed",
    message: "The output was published but verification failed. Inspect the destination before retrying.",
};

pub fn check_file(path: &Path, extension: &str) -> Result<(), Problem> {
    if !path.is_absolute()
        || !path.parent().is_some_and(Path::is_dir)
        || !path
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        || path
            .file_name()
            .is_none_or(|name| name.to_string_lossy().contains(':'))
    {
        return Err(INVALID_PATH);
    }
    match path.symlink_metadata() {
        Ok(_) => Err(EXISTS),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err(INVALID_PATH),
    }
}

pub fn publish(path: &Path, bytes: &[u8]) -> Result<String, Problem> {
    let parent = path.parent().ok_or(INVALID_PATH)?;
    let mut file = NamedTempFile::new_in(parent).map_err(|_| WRITE_FAILED)?;
    file.write_all(bytes).map_err(|_| WRITE_FAILED)?;
    file.as_file().sync_all().map_err(|_| WRITE_FAILED)?;
    file.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == ErrorKind::AlreadyExists {
            EXISTS
        } else {
            WRITE_FAILED
        }
    })?;
    let original = sha256(bytes);
    let actual = fs::read(path).map_err(|_| VERIFY_FAILED)?;
    if actual.len() != bytes.len() || sha256(&actual) != original {
        return Err(VERIFY_FAILED);
    }
    Ok(original)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn published_file_matches_input_and_cannot_be_replaced() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("物料.csv");
        check_file(&out, "csv").unwrap();
        fs::write(&out, "user").unwrap();
        assert_eq!(publish(&out, b"other"), Err(EXISTS));
        assert_eq!(fs::read(&out).unwrap(), b"user");
        let result = dir.path().join("result.csv");
        let bytes = [0xff, 0xfe, b'A', 0];
        assert_eq!(publish(&result, &bytes).unwrap(), sha256(&bytes));
        assert_eq!(fs::read(&result).unwrap(), bytes);
        assert_eq!(check_file(&result, "csv"), Err(EXISTS));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }
    #[test]
    fn checks_extension_and_rejects_relative_paths() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            check_file(&dir.path().join("name.txt"), "json"),
            Err(INVALID_PATH)
        );
        assert_eq!(
            check_file(Path::new("result.json"), "json"),
            Err(INVALID_PATH)
        );
    }
}
