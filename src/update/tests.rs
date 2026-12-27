use super::*;
use crate::outputs::sha256;

struct Fixture {
    root: tempfile::TempDir,
    data: Value,
}

fn current() -> Value {
    json!({"version":VERSION,"desktop":true,"sha256":"7".repeat(64),"revision":"unknown"})
}

impl Fixture {
    // A fabricated header and empty sections. This fixture is never executed.
    fn new() -> Self {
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
    fn request(&self) -> Request {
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
    for key in [
        "activated",
        "client_changed",
        "candidate_executed",
        "network_used",
    ] {
        assert_eq!(done[key], false);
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
