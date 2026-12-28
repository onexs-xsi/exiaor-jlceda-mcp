//! Explicit online checks and offline package inspection. Neither path
//! executes a candidate, edits a client or replaces a running program.
mod bundle;
mod github;
mod online;
pub(crate) use online::{Download, check as online_check};
#[cfg(test)]
mod tests;

use std::{
    fs,
    io::{self, Write},
    path::Path,
    process::ExitCode,
};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    NAME, VERSION, build_info,
    catalog::{Outcome, Problem},
    diagnostics::local_path,
    outputs::{self, local},
};

const TARGET: &str = "x86_64-pc-windows-msvc";
const SUPPORTED: bool = cfg!(all(
    target_os = "windows",
    target_arch = "x86_64",
    target_env = "msvc"
));
const USAGE: Problem = Problem {
    code: "invalid_arguments",
    message: "Use update status, check, prepare, download, inspect, stage or verify. See --help for arguments.",
};
const STALE: Problem = Problem {
    code: "update_changed",
    message: "The reviewed update does not match. Inspect the package and destination again.",
};
const PARTIAL: Problem = Problem {
    code: "update_incomplete",
    message: "A new directory was reserved but staging could not be verified. Do not use it. No activation was attempted.",
};

pub(crate) fn help() {
    println!("
Local program identity (no network):
  {NAME} update status

GitHub release updates (explicit network access, Windows x64 desktop):
  {NAME} update check
  {NAME} update prepare --sha256 <manifest digest> --dest <new directory>
  {NAME} update download --sha256 <manifest digest> --dest <new directory> --expect-plan <plan_id>
Check and prepare read the latest release, tag and manifest of this repository.
Download rechecks the plan and saves exactly four verified files in a new
directory. No credentials, editor data or local paths are sent to GitHub.

Offline update preparation (no network, client edits or launches):
  {NAME} update inspect --manifest <absolute update.json> --sha256 <trusted manifest digest> --dest <new directory>
  {NAME} update stage --manifest <absolute update.json> --sha256 <trusted manifest digest> --dest <new directory> --expect-plan <plan_id>
  {NAME} update verify --manifest <absolute staged update.json> --sha256 <trusted manifest digest>
Obtain the manifest SHA-256 independently. Inspect is read-only. Stage repeats the
checks and copies only the four verified files to a fresh local directory.
Use the original trusted program to verify a newer staged directory in place.
Verify reads exactly four files and grants no activation or staging permission.");
}

pub(crate) fn status() -> Outcome {
    const CURRENT: Problem = Problem {
        code: "current_program_unavailable",
        message: "Cannot read the current executable as a regular local file.",
    };
    let file = std::env::current_exe().map_err(|_| CURRENT)?;
    let bytes = bundle::read(&file, bundle::MAX_PROGRAM).map_err(|_| CURRENT)?;
    Ok(json!({
        "name":NAME, "version":VERSION, "revision":build_info::source_revision(),
        "desktop":build_info::DESKTOP, "sha256":outputs::sha256(&bytes), "bytes":bytes.len(),
        "target":SUPPORTED.then_some(TARGET), "staging_supported":SUPPORTED,
        "mode":"local_only", "network_checked":false, "activation_supported":false
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Verify {
    manifest: String,
    sha256: String,
}

impl Verify {
    pub(crate) fn check(&self) -> Outcome {
        if !SUPPORTED {
            return Err(bundle::INCOMPATIBLE);
        }
        self.read(status()?)
    }

    fn read(&self, current: Value) -> Outcome {
        let (candidate, count) =
            bundle::Package::verify(Path::new(&self.manifest), &self.sha256, &current)?;
        Ok(json!({
            "operation":"verify_update", "current":current, "candidate":candidate,
            "manifest":self.manifest, "manifest_sha256":self.sha256,
            "verified":true, "verified_files":count, "read_only":true,
            "activated":false, "client_changed":false, "candidate_executed":false,
            "network_used":false
        }))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    manifest: String,
    sha256: String,
    dest: String,
}

impl Request {
    pub(crate) fn check(&self, plan: Option<&str>) -> Outcome {
        if !SUPPORTED {
            return Err(bundle::INCOMPATIBLE);
        }
        self.prepare(status()?, plan)
    }

    fn prepare(&self, current: Value, expected: Option<&str>) -> Outcome {
        let destination = Path::new(&self.dest);
        if !local_path(destination) {
            return Err(outputs::INVALID_PATH);
        }
        let dest = local::destination(destination)?;
        let path = Path::new(&self.manifest);
        let package = bundle::Package::load(path, &self.sha256, &current)?;
        let mut review = json!({
            "operation":"stage_update", "current":current, "candidate":package.summary(),
            "manifest":self.manifest,"manifest_sha256":self.sha256,"destination":self.dest,
            "verified":true, "staged":false, "activated":false, "client_changed":false,
            "candidate_executed":false,"network_used":false
        });
        // Bind both the original user input and the checked filesystem locations.
        let digest = outputs::sha256(
            &serde_json::to_vec(&(&review, &dest, local::checked_leaf(path)?))
                .map_err(|_| USAGE)?,
        );
        review["plan_id"] = json!(digest);
        let Some(id) = expected else {
            return Ok(review);
        };
        if id != digest {
            return Err(STALE);
        }
        stage(package, review, &dest, destination, &self.sha256, &current)
    }
}

// Only this shared path may reserve a directory, publish an executable or
// report a successful stage. The same disk audit applies to either source.
fn stage(
    package: bundle::Package,
    mut review: Value,
    dest: &Path,
    destination: &Path,
    digest: &str,
    current: &Value,
) -> Outcome {
    if !local_path(destination) || !local_path(dest) || local::destination(destination)? != dest {
        return Err(STALE);
    }
    // Do not clean up on failure. Another writer could own a competing file.
    fs::create_dir(dest).map_err(|err| {
        if err.kind() == io::ErrorKind::AlreadyExists {
            outputs::EXISTS
        } else {
            outputs::INVALID_PATH
        }
    })?;
    package.publish(dest).map_err(|_| PARTIAL)?;
    // Reopen by the path returned to the user. Never report a successful
    // stage if that path stopped naming the reserved directory.
    let manifest = destination.join(bundle::MANIFEST);
    if !local_path(&manifest)
        || local::checked_leaf(&manifest).map_err(|_| PARTIAL)? != dest.join(bundle::MANIFEST)
    {
        return Err(PARTIAL);
    }
    let (_, count) = bundle::Package::verify(&manifest, digest, current).map_err(|_| PARTIAL)?;
    review["staged"] = json!(true);
    review["verified_files"] = json!(count);
    review["staged_manifest"] = json!(manifest);
    Ok(review)
}

fn execute(options: &[&str]) -> Outcome {
    match options {
        ["status"] => status(),
        ["check"] => online_check(),
        [op, "--sha256", sha256, "--dest", dest, rest @ ..] if bundle::hex(sha256, 64) => {
            let expected = match (*op, rest) {
                ("prepare", []) => None,
                ("download", ["--expect-plan", id]) if bundle::hex(id, 64) => Some(*id),
                _ => return Err(USAGE),
            };
            Download {
                sha256: (*sha256).into(),
                dest: (*dest).into(),
            }
            .check(expected)
        }
        ["verify", "--manifest", manifest, "--sha256", sha256] => Verify {
            manifest: (*manifest).into(),
            sha256: (*sha256).into(),
        }
        .check(),
        [
            op,
            "--manifest",
            manifest,
            "--sha256",
            sha256,
            "--dest",
            dest,
            rest @ ..,
        ] => {
            let expected = match (*op, rest) {
                ("inspect", []) => None,
                ("stage", ["--expect-plan", id]) if bundle::hex(id, 64) => Some(*id),
                _ => return Err(USAGE),
            };
            Request {
                manifest: (*manifest).into(),
                sha256: (*sha256).into(),
                dest: (*dest).into(),
            }
            .check(expected)
        }
        _ => Err(USAGE),
    }
}

pub(crate) fn run(options: &[&str]) -> ExitCode {
    match execute(options) {
        Ok(v) if writeln!(io::stdout().lock(), "{v}").is_ok() => ExitCode::SUCCESS,
        Ok(_) => {
            let _ = writeln!(
                io::stderr().lock(),
                "{}",
                json!({"code":"output_interrupted","message":"Check the destination before retrying."})
            );
            ExitCode::FAILURE
        }
        Err(problem) => {
            let _ = writeln!(
                io::stderr().lock(),
                "{}",
                json!({"code":problem.code,"message":problem.message})
            );
            if problem == USAGE {
                ExitCode::from(2)
            } else {
                ExitCode::FAILURE
            }
        }
    }
}
