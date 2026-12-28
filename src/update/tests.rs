use super::*;
use crate::outputs::sha256;

pub(super) struct Fixture {
    pub(super) root: tempfile::TempDir,
    pub(super) data: Value,
}

pub(super) fn current() -> Value {
    json!({"version":VERSION,"desktop":true,"sha256":"7".repeat(64),"revision":"unknown"})
}

impl Fixture {
    // A fabricated header and empty sections. This fixture is never executed.
    pub(super) fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let mut pe = vec![0; 512];
        pe[..2].copy_from_slice(b"MZ");
        pe[60] = 64;
        pe[64..72].copy_from_slice(b"PE\0\0\x64\x86\x01\0");
        pe[84..90].copy_from_slice(&[240, 0, 2, 0, 11, 2]);
        let version = "1024.12.3";
        let app = json!({"name":NAME,"version":version,"desktop":true});
        let inventory=json!({"format_version":1,"target":TARGET,"application":app,"components":[{"name":"fixture"}]}).to_string();
        let notice = format!("{NAME} {version}  /  {TARGET}\n");
        let member = |name: &str, bytes: &[u8]| {
            fs::write(root.path().join(name), bytes).unwrap();
            json!({"bytes":bytes.len(),"sha256":sha256(bytes)})
        };
        let data = json!({"schema":1,"name":NAME,"repository":env!("CARGO_PKG_REPOSITORY"),
            "version":version,"revision":"a".repeat(40),"target":TARGET,"desktop":true,
            "program":member("exiaor-jlceda-mcp.exe",&pe),
            "inventory":member("THIRD-PARTY-COMPONENTS.json",inventory.as_bytes()),
            "notices":member("THIRD-PARTY-NOTICES.txt",notice.as_bytes())});
        Self { root, data }
    }
    pub(super) fn request(&self) -> Request {
        let manifest = self.root.path().join("update.json");
        let raw = self.data.to_string();
        fs::write(&manifest, &raw).unwrap();
        Request {
            manifest: manifest.to_str().unwrap().into(),
            sha256: sha256(raw.as_bytes()),
            dest: self.root.path().join("升级候选").to_str().unwrap().into(),
        }
    }
}

#[test]
fn stage_is_bound_to_the_review_and_never_activates_or_overwrites() {
    let package = Fixture::new();
    let mut req = package.request();
    fs::write(package.root.path().join("unlisted.dll"), b"excluded").unwrap();
    let preview = req.prepare(current(), None).unwrap();
    assert!(!Path::new(&req.dest).exists());
    let id = preview["plan_id"].as_str().unwrap();
    assert_eq!(preview["staged"], false);
    req.dest.push('2');
    assert_eq!(req.prepare(current(), Some(id)), Err(STALE));
    req.dest.pop();
    let mut other = current();
    other["sha256"] = json!("3".repeat(64));
    assert_eq!(req.prepare(other, Some(id)), Err(STALE));
    let done = req.prepare(current(), Some(id)).unwrap();
    assert_eq!(done["staged"], true);
    let staged = Path::new(&req.dest).join("update.json");
    assert_eq!(done["staged_manifest"], json!(staged));
    assert_eq!(done["verified_files"], 4);
    assert_eq!(done["manifest"], req.manifest);
    let verify: Verify = serde_json::from_value(
        json!({"manifest":done["staged_manifest"], "sha256":done["manifest_sha256"]}),
    )
    .unwrap();
    let result = verify.read(current()).unwrap();
    assert_eq!(result["operation"], "verify_update");
    assert_eq!(result["candidate"], done["candidate"]);
    assert_eq!(result["manifest"], done["staged_manifest"]);
    assert_eq!(result["manifest_sha256"], req.sha256);
    assert_eq!(result["verified_files"], 4);
    assert_eq!(result["verified"], true);
    assert_eq!(result["read_only"], true);
    assert!(result.get("plan_id").is_none() && result.get("staged").is_none());
    for key in [
        "activated",
        "client_changed",
        "candidate_executed",
        "network_used",
    ] {
        assert_eq!(done[key], false);
        assert_eq!(result[key], false);
    }
    let files = fs::read_dir(&req.dest)
        .unwrap()
        .map(|f| f.unwrap())
        .collect::<Vec<_>>();
    assert_eq!(files.len(), 4);
    for file in files {
        assert_ne!(file.file_name(), "unlisted.dll");
        assert_eq!(
            fs::read(file.path()).unwrap(),
            fs::read(package.root.path().join(file.file_name())).unwrap()
        );
    }
    assert_eq!(req.prepare(current(), Some(id)), Err(outputs::EXISTS));
}

#[test]
fn verify_reopens_every_staged_member_and_checks_same_length_changes() {
    for name in [
        "exiaor-jlceda-mcp.exe",
        "THIRD-PARTY-COMPONENTS.json",
        "THIRD-PARTY-NOTICES.txt",
        "update.json",
    ] {
        let package = Fixture::new();
        let request = package.request();
        let verify = Verify {
            manifest: request.manifest,
            sha256: request.sha256,
        };
        let member = package.root.path().join(name);
        let mut changed = fs::read(&member).unwrap();
        changed[0] ^= 1;
        fs::write(&member, &changed).unwrap();
        assert_eq!(
            verify.read(current()).unwrap_err().code,
            "update_digest_mismatch",
            "{name}"
        );
        assert_eq!(fs::read(&member).unwrap(), changed);
        assert!(!Path::new(&request.dest).exists());
    }
}

#[test]
fn verify_requires_an_exact_directory_and_does_not_accept_staging_parameters() {
    let package = Fixture::new();
    let request = package.request();
    let verify = Verify {
        manifest: request.manifest,
        sha256: request.sha256,
    };
    assert!(verify.read(current()).is_ok());
    for key in ["dest", "plan_id", "expected_plan"] {
        let mut args = json!({"manifest":verify.manifest,"sha256":verify.sha256});
        args[key] = json!("unused");
        assert!(serde_json::from_value::<Verify>(args).is_err());
    }
    assert_eq!(
        execute(&[
            "verify",
            "--manifest",
            &verify.manifest,
            "--sha256",
            &verify.sha256,
            "--dest",
            &request.dest
        ]),
        Err(USAGE)
    );
    let extra = package.root.path().join("unlisted.dll");
    fs::write(&extra, b"untouched").unwrap();
    assert_eq!(
        verify.read(current()).unwrap_err().code,
        "invalid_update_file"
    );
    assert_eq!(fs::read(&extra).unwrap(), b"untouched");
    fs::remove_file(extra).unwrap();
    fs::remove_file(package.root.path().join("THIRD-PARTY-NOTICES.txt")).unwrap();
    assert_eq!(
        verify.read(current()).unwrap_err().code,
        "invalid_update_file"
    );
    assert!(!Path::new(&request.dest).exists());
}

#[test]
fn mismatched_inputs_never_create_a_directory() {
    let package = Fixture::new();
    let mut req = package.request();
    let preview = req.prepare(current(), None).unwrap();
    let id = preview["plan_id"].as_str().unwrap();
    req.sha256 = "0".repeat(64);
    assert_eq!(
        req.prepare(current(), None).unwrap_err().code,
        "update_digest_mismatch"
    );
    let req = package.request();
    fs::write(
        package.root.path().join("THIRD-PARTY-NOTICES.txt"),
        b"changed",
    )
    .unwrap();
    assert_eq!(
        req.prepare(current(), Some(id)).unwrap_err().code,
        "update_digest_mismatch"
    );
    assert!(!Path::new(&req.dest).exists());
}

#[test]
fn package_identity_target_version_and_shape_are_required() {
    let mut fixture = Fixture::new();
    for (key, value, code) in [
        ("repository", json!("unrelated"), "invalid_update_manifest"),
        ("extra", json!(true), "invalid_update_manifest"),
        ("version", json!("1.0.0-preview"), "invalid_update_manifest"),
        ("version", json!("01.0.0"), "invalid_update_manifest"),
        ("version", json!(VERSION), "update_not_newer"),
        ("version", json!("0.0.0"), "update_not_newer"),
        ("version", json!("1025.0.0"), "invalid_update_manifest"),
        ("desktop", json!(false), "incompatible_update"),
        ("target", json!("arm"), "incompatible_update"),
    ] {
        let old = fixture.data.clone();
        fixture.data[key] = value;
        let req = fixture.request();
        assert_eq!(
            req.prepare(current(), None).unwrap_err().code,
            code,
            "{key}"
        );
        let verify = Verify {
            manifest: req.manifest,
            sha256: req.sha256,
        };
        assert_eq!(verify.read(current()).unwrap_err().code, code, "{key}");
        assert!(!Path::new(&req.dest).exists());
        fixture.data = old;
    }
    let bad_image = b"MZ";
    fs::write(fixture.root.path().join("exiaor-jlceda-mcp.exe"), bad_image).unwrap();
    fixture.data["program"] = json!({"bytes":2,"sha256":sha256(bad_image)});
    assert_eq!(
        fixture.request().prepare(current(), None),
        Err(bundle::INCOMPATIBLE)
    );
    assert_eq!(execute(&["stage"]), Err(USAGE));
    assert_eq!(execute(&["status", "--apply"]), Err(USAGE));
}
