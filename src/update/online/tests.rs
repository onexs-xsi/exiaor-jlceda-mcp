use super::*;
use crate::{
    outputs::sha256,
    update::tests::{Fixture, current},
};
use std::{cell::Cell, fs};

// Exercise the real release parser, manifest checks and disk publication
// without contacting any host or executing the synthetic program.
struct Mock {
    meta: Value,
    revision: Vec<u8>,
    bytes: Vec<Vec<u8>>,
    downloads: Cell<usize>,
    change_after_download: bool,
}

impl Mock {
    fn of(f: &Fixture) -> (Self, Download) {
        let request = f.request();
        let tag = format!("v{}", f.data["version"].as_str().unwrap());
        let mut meta = json!({
            "id":701,"url":format!("{API}/releases/701"),
            "html_url":format!("{REPO}/releases/tag/{tag}"),"tag_name":tag,
            "published_at":"2026-01-01T00:00:00Z","draft":false,"prerelease":false,
            "assets":[],"body":"ignored"
        });
        let mut bytes = vec![];
        for name in [
            bundle::MANIFEST,
            bundle::INVENTORY,
            bundle::NOTICES,
            bundle::EXE,
        ] {
            let item = fs::read(f.root.path().join(name)).unwrap();
            let id = bytes.len() + 1;
            meta["assets"].as_array_mut().unwrap().push(json!({
                "id":id,"size":item.len(),"name":name,"state":"uploaded",
                "url":format!("{API}/releases/assets/{id}"),
                "browser_download_url":format!("{REPO}/releases/download/{tag}/{name}"),
                "digest":format!("sha256:{}",sha256(&item))
            }));
            bytes.push(item);
        }
        (
            Self {
                meta,
                revision: vec![b'a'; 40],
                bytes,
                downloads: Cell::new(0),
                change_after_download: false,
            },
            Download {
                dest: request.dest,
                sha256: request.sha256,
            },
        )
    }
}

impl Source for Mock {
    fn latest(&self) -> Result<Vec<u8>, Problem> {
        let mut info = self.meta.clone();
        if self.change_after_download && self.downloads.get() > 0 {
            info["id"] = json!(702);
            info["url"] = json!(format!("{API}/releases/702"));
        }
        Ok(info.to_string().into_bytes())
    }
    fn asset(&self, id: u64, size: u64) -> Result<Vec<u8>, Problem> {
        let bytes = &self.bytes[(id - 1) as usize];
        if id != 1 {
            self.downloads.set(self.downloads.get() + 1);
        }
        assert_eq!(bytes.len() as u64, size);
        Ok(bytes.clone())
    }
    fn tag(&self, _: &str) -> Result<Vec<u8>, Problem> {
        Ok(self.revision.clone())
    }
}

#[test]
fn release_check_only_gets_the_manifest_and_a_confirmed_download_is_reopened() {
    let f = Fixture::new();
    let (source, mut req) = Mock::of(&f);
    let preview = req.run(&source, current(), None).unwrap();
    assert_eq!(preview["candidate"], f.data);
    assert_eq!(preview["state"], "newer");
    assert_eq!(preview["network_used"], true);
    assert!(preview.get("verified").is_none());
    assert_eq!(source.downloads.get(), 0);
    let plan = preview["plan_id"].as_str().unwrap();
    req.dest.push('x');
    assert_eq!(req.run(&source, current(), Some(plan)), Err(STALE));
    req.dest.pop();
    req.sha256 = "0".repeat(64);
    assert_eq!(req.run(&source, current(), Some(plan)), Err(CHANGED));
    req.sha256 = sha256(&source.bytes[0]);
    assert_eq!(source.downloads.get(), 0);
    assert!(!Path::new(&req.dest).exists());
    let result = req.run(&source, current(), Some(plan)).unwrap();
    assert_eq!(result["verified_files"], 4);
    assert_eq!(source.downloads.get(), 3);
    for key in ["activated", "client_changed", "candidate_executed"] {
        assert_eq!(result[key], false);
    }
    assert_eq!(result["verified"], true);
    assert_eq!(result["staged"], true);
    assert_eq!(
        std::fs::read(Path::new(&req.dest).join(bundle::EXE)).unwrap(),
        source.bytes[3]
    );
    assert_eq!(
        req.run(&source, current(), Some(plan)),
        Err(outputs::EXISTS)
    );
    assert_eq!(source.downloads.get(), 3);
}

#[test]
fn remote_metadata_and_tag_must_be_bound_to_exactly_one_public_asset_set() {
    let f = Fixture::new();
    let (mut source, req) = Mock::of(&f);
    for (key, value) in [
        ("draft", json!(true)),
        ("prerelease", json!(true)),
        ("published_at", Value::Null),
        ("tag_name", json!("v01.0.0")),
        ("url", json!("https://example.invalid/other")),
        ("html_url", json!(REPO)),
    ] {
        let old = source.meta[key].take();
        source.meta[key] = value;
        assert_eq!(req.run(&source, current(), None), Err(INVALID));
        source.meta[key] = old;
    }
    for (key, value) in [
        ("state", json!("starter")),
        ("size", json!(0)),
        ("id", json!(1)),
        ("name", json!("extra.exe")),
        ("digest", Value::Null),
        (
            "browser_download_url",
            json!("https://example.invalid/other"),
        ),
    ] {
        let old = source.meta["assets"][3][key].take();
        source.meta["assets"][3][key] = value;
        assert_eq!(req.run(&source, current(), None), Err(INVALID));
        source.meta["assets"][3][key] = old;
    }
    source.revision[0] = b'b';
    assert_eq!(req.run(&source, current(), None), Err(INVALID));
    source.revision[0] = b'a';
    source.meta["assets"][3]["digest"] = json!(format!("sha256:{}", "0".repeat(64)));
    assert_eq!(req.run(&source, current(), None), Err(bundle::MISMATCH));
    assert_eq!(source.downloads.get(), 0);
}

#[test]
fn no_output_when_program_bytes_or_release_change_during_download() {
    let f = Fixture::new();
    let (mut source, req) = Mock::of(&f);
    let preview = req.run(&source, current(), None).unwrap();
    let plan = preview["plan_id"].as_str().unwrap();
    source.change_after_download = true;
    assert_eq!(req.run(&source, current(), Some(plan)), Err(CHANGED));
    source.change_after_download = false;
    source.bytes[3][250] ^= 1;
    assert_eq!(
        req.run(&source, current(), Some(plan)),
        Err(bundle::MISMATCH)
    );
    assert!(!Path::new(&req.dest).exists());
}

#[test]
fn a_rebuild_of_the_same_version_and_a_downgrade_are_reported_but_never_staged() {
    let mut f = Fixture::new();
    for (version, same, state) in [
        (VERSION, false, "same_version"),
        (VERSION, true, "same_build"),
        ("0.0.0", false, "local_newer"),
    ] {
        f.data["version"] = json!(version);
        let (source, req) = Mock::of(&f);
        let mut info = current();
        if same {
            info["sha256"] = f.data["program"]["sha256"].clone();
        }
        let (_, report) = Release::load(&source)
            .unwrap()
            .inspect(&source, &info)
            .unwrap();
        assert_eq!(report["state"], state);
        assert_eq!(req.run(&source, info, None), Err(bundle::VERSION_ORDER));
        assert_eq!(source.downloads.get(), 0);
    }
    for args in [
        vec!["check", "--url", "https://example.invalid"],
        vec!["prepare", "--dest", "dir"],
        vec!["download", "--sha256", &"a".repeat(64), "--dest", "dest"],
    ] {
        assert_eq!(super::super::execute(&args), Err(super::super::USAGE));
    }
}
