//! Publish complete files without overwriting an existing destination.
pub(crate) mod local;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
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

pub fn check_file(path: &Path, extension: &str) -> Result<PathBuf, Problem> {
    // Path::file_name normalizes a trailing slash away on Unix. Do not turn
    // a directory spelling into a file by joining its final component.
    if path.as_os_str().as_encoded_bytes().ends_with(b"/") {
        return Err(INVALID_PATH);
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(INVALID_PATH);
    }
    local::destination(path)
}

pub fn publish(path: &Path, bytes: &[u8]) -> Result<String, Problem> {
    let resolved = local::destination(path)?;
    let path = resolved.as_path();
    let parent = path.parent().ok_or(INVALID_PATH)?;
    let mut file = NamedTempFile::new_in(parent).map_err(|_| WRITE_FAILED)?;
    file.write_all(bytes).map_err(|_| WRITE_FAILED)?;
    file.as_file().sync_all().map_err(|_| WRITE_FAILED)?;
    if local::destination(path)? != resolved {
        return Err(INVALID_PATH);
    }
    file.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == ErrorKind::AlreadyExists {
            EXISTS
        } else {
            WRITE_FAILED
        }
    })?;
    if !local::regular_file(path, bytes.len() as u64) {
        return Err(VERIFY_FAILED);
    }
    let file = fs::File::open(path).map_err(|_| VERIFY_FAILED)?;
    verify_readback(file, bytes)?;
    Ok(sha256(bytes))
}

fn verify_readback(mut file: impl Read, expected: &[u8]) -> Result<(), Problem> {
    let mut buf = [0; 32 * 1024];
    for chunk in expected.chunks(buf.len()) {
        let actual = &mut buf[..chunk.len()];
        file.read_exact(actual).map_err(|_| VERIFY_FAILED)?;
        if actual != chunk {
            return Err(VERIFY_FAILED);
        }
    }
    if file.read(&mut buf[..1]).map_err(|_| VERIFY_FAILED)? != 0 {
        return Err(VERIFY_FAILED);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chunked_readback_requires_exact_content_and_eof() {
        let expected = vec![13; 65_537];
        assert!(verify_readback(expected.as_slice(), &expected).is_ok());
        assert_eq!(
            verify_readback(&expected[..65_536], &expected),
            Err(VERIFY_FAILED)
        );
        assert_eq!(
            verify_readback(expected.as_slice(), &expected[..65_536]),
            Err(VERIFY_FAILED)
        );
        let mut changed = expected.clone();
        changed[32_768] ^= 1;
        assert_eq!(
            verify_readback(changed.as_slice(), &expected),
            Err(VERIFY_FAILED)
        );
    }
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
    fn a_directory_spelling_never_reserves_its_leaf_as_an_output_file() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("result.json");
        let supplied = format!("{}/", file.display());
        assert_eq!(check_file(Path::new(&supplied), "json"), Err(INVALID_PATH));
        assert!(!file.exists());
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
