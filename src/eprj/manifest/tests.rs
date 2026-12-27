use super::*;
use serde_json::Value;
use std::fs;

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("待交付");
    let manifest = dir.path().join("对照.json");
    fs::create_dir_all(root.join("sch/演示")).unwrap();
    fs::write(
        root.join("项目.eprj3"),
        r#"{"format":"folder","unknown":"never-export-this"}"#,
    )
    .unwrap();
    fs::write(
        root.join("sch/演示/图纸.esch2"),
        r#"{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"a"}|"#,
    )
    .unwrap();
    fs::write(root.join("sch/演示/方案.evar"), "").unwrap();
    (dir, root, manifest)
}

fn write(path: &Path, output: &Path) -> Outcome {
    Write {
        path: path.to_owned(),
        output: output.to_owned(),
        expected_source_sha256: None,
    }
    .write()
}

fn verify(root: &Path, path: &Path, receipt: &Value) -> Outcome {
    serde_json::from_value::<Verify>(json!({"path":root,"manifest_path":path,
        "manifest_sha256":receipt["manifest_sha256"]}))
    .unwrap()
    .verify()
}

#[test]
fn portable_hashes_separate_unrecognized_entries_and_changed_files() {
    let (dir, root, path) = fixture();
    assert!(write(&root, &root.join("in-project.json")).is_err());
    let receipt = write(&root, &path).unwrap();
    assert_eq!(receipt["file_count"], 3);
    assert_eq!(write(&root, &path).unwrap_err(), outputs::EXISTS);
    let raw = fs::read_to_string(&path).unwrap();
    assert!(!raw.contains("待交付") && !raw.contains("never-export-this"));
    let moved = dir.path().join("已搬移");
    fs::rename(&root, &moved).unwrap();
    let complete = verify(&moved, &path, &receipt).unwrap();
    assert_eq!(complete["verified"], true);
    assert_eq!(complete["total"], 0);
    fs::write(moved.join("readme.txt"), "not in the manifest").unwrap();
    let extra = verify(&moved, &path, &receipt).unwrap();
    assert_eq!(extra["recognized_match"], true);
    assert_eq!(extra["verified"], false);
    assert_eq!(extra["actual_ignored_entries"], 1);
    assert_eq!(extra["total"], 0);
    fs::write(moved.join("sch/演示/图纸.esch2"), "truncated").unwrap();
    fs::rename(
        moved.join("sch/演示/方案.evar"),
        moved.join("sch/演示/备用.evar"),
    )
    .unwrap();
    let diff = verify(&moved, &path, &receipt).unwrap();
    assert_eq!(diff["recognized_match"], false);
    assert_eq!(
        diff["counts"],
        json!({"same":1,"changed":1,"missing":1,"added":1})
    );
    assert_eq!(diff["total"], 3);
}

#[test]
fn the_digest_and_relative_file_contract_are_independent_checks() {
    let (_dir, root, path) = fixture();
    let mut receipt = write(&root, &path).unwrap();
    let text = fs::read_to_string(&path).unwrap();
    fs::write(&path, format!("{text}\n")).unwrap();
    assert_eq!(verify(&root, &path, &receipt).unwrap_err(), DIGEST);
    let mut manifest: Manifest = serde_json::from_str(&text).unwrap();
    manifest.files[1].file = "sch/../outside.esch2".into();
    manifest.source_sha256 = Snapshot::fingerprint(&manifest.files);
    let bytes = serde_json::to_vec(&manifest).unwrap();
    fs::write(&path, &bytes).unwrap();
    receipt["manifest_sha256"] = json!(outputs::sha256(&bytes));
    assert_eq!(verify(&root, &path, &receipt).unwrap_err(), INVALID);
}
