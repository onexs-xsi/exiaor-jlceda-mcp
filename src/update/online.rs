//! GitHub is contacted only by explicit desktop/terminal update actions.
//! Never hand a URL from JSON to the network layer or interpret release notes.
#[cfg(test)]
mod tests;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{STALE, SUPPORTED, VERSION, bundle, github, local, local_path, outputs, stage, status};
use crate::{
    catalog::{Outcome, Problem},
    json_input,
};

const API: &str = "https://api.github.com/repos/onexs-xsi/exiaor-jlceda-mcp";
const REPO: &str = env!("CARGO_PKG_REPOSITORY");
const INVALID: Problem = Problem {
    code: "update_remote_invalid",
    message: "This repository's public release, version tag or required assets could not be verified.",
};
const CHANGED: Problem = Problem {
    code: "update_release_changed",
    message: "The release differs from the one reviewed. Check the latest version and confirm its digest again.",
};

trait Source {
    fn latest(&self) -> Result<Vec<u8>, Problem>;
    fn tag(&self, version: &str) -> Result<Vec<u8>, Problem>;
    fn asset(&self, id: u64, size: u64) -> Result<Vec<u8>, Problem>;
}

struct GitHub;
impl Source for GitHub {
    fn latest(&self) -> Result<Vec<u8>, Problem> {
        github::latest()
    }
    fn tag(&self, version: &str) -> Result<Vec<u8>, Problem> {
        github::tag(version)
    }
    fn asset(&self, id: u64, size: u64) -> Result<Vec<u8>, Problem> {
        github::asset(id, size)
    }
}

#[derive(Serialize, PartialEq, Eq)]
struct Asset {
    id: u64,
    size: u64,
    sha256: String,
}

#[derive(Serialize, PartialEq, Eq)]
struct Release {
    id: u64,
    version: String,
    assets: BTreeMap<&'static str, Asset>,
}

fn positive(v: &Value) -> Result<u64, Problem> {
    v.as_u64().filter(|x| *x > 0).ok_or(INVALID)
}

impl Release {
    fn load(source: &impl Source) -> Result<Self, Problem> {
        let raw = source.latest()?;
        if raw.len() > 1024 * 1024 {
            return Err(INVALID);
        }
        let meta = json_input::parse(&raw).ok_or(INVALID)?;
        let id = positive(&meta["id"])?;
        let tag = meta["tag_name"].as_str().ok_or(INVALID)?;
        let version = tag.strip_prefix('v').ok_or(INVALID)?;
        bundle::version(version).map_err(|_| INVALID)?;
        if meta["draft"] != false
            || meta["prerelease"] != false
            || !meta["published_at"].as_str().is_some_and(|s| !s.is_empty())
            || meta["url"] != format!("{API}/releases/{id}")
            || meta["html_url"] != format!("{REPO}/releases/tag/{tag}")
        {
            return Err(INVALID);
        }
        let entries = meta["assets"].as_array().ok_or(INVALID)?;
        let mut ids = BTreeSet::new();
        let mut assets = BTreeMap::new();
        let required = [
            bundle::MANIFEST,
            bundle::NOTICES,
            bundle::INVENTORY,
            bundle::EXE,
        ];
        for row in entries {
            let id = positive(&row["id"])?;
            if !ids.insert(id) {
                return Err(INVALID);
            }
            let actual = row["name"].as_str().ok_or(INVALID)?;
            let Some(&name) = required
                .iter()
                .find(|name| name.eq_ignore_ascii_case(actual))
            else {
                continue; // The portable ZIP and checksums are for manual use.
            };
            let digest = row["digest"]
                .as_str()
                .and_then(|s| s.strip_prefix("sha256:"))
                .ok_or(INVALID)?;
            if name != actual
                || !bundle::hex(digest, 64)
                || row["state"] != "uploaded"
                || row["url"] != format!("{API}/releases/assets/{id}")
                || row["browser_download_url"] != format!("{REPO}/releases/download/{tag}/{name}")
            {
                return Err(INVALID);
            }
            let item = Asset {
                id,
                size: positive(&row["size"])?,
                sha256: digest.into(),
            };
            if item.size > bundle::MAX_PROGRAM || assets.insert(name, item).is_some() {
                return Err(INVALID);
            }
        }
        if assets.len() != required.len() || assets[bundle::MANIFEST].size > bundle::MAX_MANIFEST {
            return Err(INVALID);
        }
        Ok(Self {
            id,
            version: version.into(),
            assets,
        })
    }

    fn read(&self, source: &impl Source, name: &str, limit: u64) -> Result<Vec<u8>, Problem> {
        let item = self.assets.get(name).ok_or(INVALID)?;
        if item.size > limit {
            return Err(INVALID);
        }
        let data = source.asset(item.id, item.size)?;
        if data.len() as u64 != item.size {
            return Err(bundle::MISMATCH);
        }
        // Declaration::parse and Declaration::fetch check the exact digests.
        Ok(data)
    }

    fn verify_tag(&self, source: &impl Source, candidate: &Value) -> Result<(), Problem> {
        if source.tag(&self.version)? != candidate["revision"].as_str().ok_or(INVALID)?.as_bytes() {
            return Err(INVALID);
        }
        Ok(())
    }

    fn inspect(
        &self,
        source: &impl Source,
        current: &Value,
    ) -> Result<(bundle::Declaration, Value), Problem> {
        let digest = &self.assets[bundle::MANIFEST].sha256;
        let raw = self.read(source, bundle::MANIFEST, bundle::MAX_MANIFEST)?;
        let declaration = bundle::Declaration::parse(raw, digest, current)?;
        let candidate = declaration.summary();
        if candidate["version"] != self.version {
            return Err(INVALID);
        }
        for (name, bytes, hash) in declaration.members() {
            let file = self.assets.get(name).ok_or(INVALID)?;
            if bytes != file.size || hash != file.sha256 {
                return Err(bundle::MISMATCH);
            }
        }
        self.verify_tag(source, &candidate)?;
        let state = match bundle::version(&self.version)?.cmp(&bundle::version(VERSION)?) {
            std::cmp::Ordering::Less => "local_newer",
            std::cmp::Ordering::Equal if current["sha256"] == candidate["program"]["sha256"] => {
                "same_build"
            }
            std::cmp::Ordering::Equal => "same_version",
            std::cmp::Ordering::Greater => {
                declaration.require_newer(current)?;
                "newer"
            }
        };
        let review = json!({
            "operation":"check_release", "current":current, "state":state, "candidate":candidate,
            "tag":format!("v{}",self.version), "release_url":format!("{REPO}/releases/tag/v{}",self.version),
            "manifest_sha256":digest, "network_used":true, "staged":false,
            "activated":false, "client_changed":false,"candidate_executed":false
        });
        Ok((declaration, review))
    }
}

fn running() -> Outcome {
    if !SUPPORTED || !crate::build_info::DESKTOP {
        return Err(bundle::INCOMPATIBLE);
    }
    status()
}

pub(crate) fn check() -> Outcome {
    let current = running()?;
    let (_, review) = Release::load(&GitHub)?.inspect(&GitHub, &current)?;
    Ok(review)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Download {
    pub(super) dest: String,
    pub(super) sha256: String,
}

impl Download {
    pub(crate) fn check(&self, expected: Option<&str>) -> Outcome {
        self.run(&GitHub, running()?, expected)
    }

    fn run(&self, source: &impl Source, current: Value, expected: Option<&str>) -> Outcome {
        if !bundle::hex(&self.sha256, 64) || expected.is_some_and(|s| !bundle::hex(s, 64)) {
            return Err(super::USAGE);
        }
        let destination = Path::new(&self.dest);
        if !local_path(destination) {
            return Err(outputs::INVALID_PATH);
        }
        let dest = local::destination(destination)?;
        let release = Release::load(source)?;
        if release.assets[bundle::MANIFEST].sha256 != self.sha256 {
            return Err(CHANGED);
        }
        let (declaration, mut review) = release.inspect(source, &current)?;
        declaration.require_newer(&current)?;
        review["operation"] = json!("download_update");
        review["destination"] = json!(&self.dest);
        let digest =
            outputs::sha256(&serde_json::to_vec(&(&review, &release, &dest)).map_err(|_| INVALID)?);
        review["plan_id"] = json!(digest);
        let Some(id) = expected else {
            return Ok(review);
        };
        if id != digest {
            return Err(STALE);
        }
        // Keep untrusted data in memory until every member and the enclosing
        // release have been checked. Don't unpack archives or start programs.
        let package =
            declaration.fetch(&current, |name, limit| release.read(source, name, limit))?;
        if Release::load(source)? != release {
            return Err(CHANGED);
        }
        release.verify_tag(source, &review["candidate"])?;
        let mut result = stage(package, review, &dest, destination, &self.sha256, &current)?;
        result["verified"] = json!(true);
        Ok(result)
    }
}
