//! Move a trusted manifest separately from the project. Never resolve paths from its contents.
#[cfg(test)]
mod tests;

use super::{
    Action, Outcome, Paging, Problem, Project, WORKER, edit,
    source::{Snapshot, Source, check_target},
    wiring::expected_source,
};
use crate::{catalog::Access, outputs};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

const FORMAT: &str = "exiaor-jlceda-mcp.folder-manifest.v1";
const MAX_BYTES: u64 = 10 * 1024 * 1024;
const INVALID: Problem = Problem {
    code: "invalid_manifest",
    message: "需要本机既有的 .json 清单，最多 10 MiB，内容必须是 file.manifest 生成的有效相对路径、大小和摘要。",
};
const DIGEST: Problem = Problem {
    code: "manifest_digest_mismatch",
    message: "清单内容与指定的 SHA-256 不一致。请核对独立保存的原始回执。",
};
const CHANGED: Problem = Problem {
    code: "source_changed",
    message: "工程与指定快照不一致或读取期间有变化，请重新核对目录。",
};
const UNVERIFIED: Problem = Problem {
    code: "manifest_unverified",
    message: "清单可能已经写出，但无法确认来源保持不变。请检查新文件和原工程，不要自动重试。",
};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Write {
    /// 已有 .eprj3 入口或目录的本机绝对路径。
    path: PathBuf,
    /// 工程目录之外的新 .json 文件绝对路径，父目录须已存在。
    output: PathBuf,
    /// 可传 file.inspect 的 project.sha256，或副本写入回执中的 output_sha256。
    #[serde(default, deserialize_with = "expected_source")]
    #[schemars(with="String",extend("pattern"="^[0-9a-f]{64}$"))]
    expected_source_sha256: Option<String>,
}

#[derive(Clone, Copy, Default, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// 只列缺失、增加、大小或内容变化的已识别文件。
    #[default]
    Differences,
    /// 全部已识别文件，含相同项。
    Files,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Verify {
    /// 待核对的 .eprj3 入口或已搬移的工程目录，本机绝对路径。
    path: PathBuf,
    /// 原始 JSON 清单的本机绝对路径。
    manifest_path: PathBuf,
    /// 原始回执的 manifest_sha256。请从可信渠道独立保存和取得。
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[0-9a-f]{64}$"))]
    manifest_sha256: String,
    #[serde(default)]
    view: View,
    /// 可传上次核对返回的 actual_sha256 防止两次分页期间已识别文件有变化。
    #[serde(default, deserialize_with = "expected_source")]
    #[schemars(with="String",extend("pattern"="^[0-9a-f]{64}$"))]
    expected_source_sha256: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    format: String,
    source_sha256: String,
    ignored_entries: usize,
    files: Vec<Source>,
}

fn digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b,b'0'..=b'9' | b'a'..=b'f'))
}

impl Manifest {
    fn validate(&self) -> Result<(), Problem> {
        let mut paths = BTreeSet::new();
        if self.format != FORMAT
            || self.files.is_empty()
            || self.files.len() > 8192
            || self.ignored_entries > 8192 - self.files.len()
            || self.files.iter().enumerate().any(|(i, row)| {
                !edit::valid_relative(&row.file)
                    || (i == 0) == row.file.contains('/')
                    || !paths.insert(&row.file)
                    || !digest(&row.sha256)
                    || row.bytes > 64 * 1024 * 1024
            })
            || self.files.iter().map(|s| s.bytes as u64).sum::<u64>() > 64 * 1024 * 1024
            || self.source_sha256 != Snapshot::fingerprint(&self.files)
        {
            return Err(INVALID);
        }
        Ok(())
    }

    fn read(path: &Path, hash: &str) -> Result<Self, Problem> {
        if !digest(hash)
            || !path
                .extension()
                .is_some_and(|x| x.eq_ignore_ascii_case("json"))
        {
            return Err(INVALID);
        }
        let meta = check_target(path).map_err(|_| INVALID)?;
        if !meta.is_file() || meta.len() > MAX_BYTES {
            return Err(INVALID);
        }
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|_| INVALID)?
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        if bytes.len() as u64 != meta.len() || outputs::sha256(&bytes) != hash {
            return Err(DIGEST);
        }
        // Typed structs reject repeated fields and unknown keys at both levels.
        let manifest: Self = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
        manifest.validate()?;
        Ok(manifest)
    }

    fn unchanged(&self, path: &Path) -> bool {
        Snapshot::read(path)
            .is_ok_and(|s| s.sha256 == self.source_sha256 && s.ignored == self.ignored_entries)
    }
}

impl Write {
    fn write(self) -> Outcome {
        let root = if check_target(&self.path)?.is_dir() {
            self.path.as_path()
        } else {
            self.path.parent().ok_or(outputs::INVALID_PATH)?
        };
        let output = outputs::check_file(&self.output, "json")?;
        if edit::destination(&self.output, Some(root))? != output {
            return Err(outputs::INVALID_PATH);
        }
        let snapshot = Project::read(&self.path)?.source;
        if self
            .expected_source_sha256
            .as_ref()
            .is_some_and(|s| s != &snapshot.sha256)
        {
            return Err(CHANGED);
        }
        let manifest = Manifest {
            format: FORMAT.into(),
            source_sha256: snapshot.sha256,
            ignored_entries: snapshot.ignored,
            files: snapshot.files,
        };
        manifest.validate()?;
        let bytes = serde_json::to_vec(&manifest).map_err(|_| INVALID)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(INVALID);
        }
        if !manifest.unchanged(&self.path) || edit::destination(&self.output, Some(root))? != output
        {
            return Err(CHANGED);
        }
        let hash = outputs::publish(&output, &bytes)?;
        if !manifest.unchanged(&self.path) {
            return Err(UNVERIFIED);
        }
        Ok(
            json!({"output":self.output,"bytes":bytes.len(),"manifest_sha256":hash,"readback_verified":true,
            "source_sha256":manifest.source_sha256,"entry":manifest.files[0].file,"file_count":manifest.files.len(),
            "ignored_entries":manifest.ignored_entries,"coverage_complete":manifest.ignored_entries==0,
            "scope":"仅含已识别文件的相对路径、字节数和 SHA-256，以及未识别项数量。请独立保存清单摘要。"}),
        )
    }
}

impl Verify {
    fn verify(self) -> Outcome {
        self.paging.check()?;
        let manifest = Manifest::read(&self.manifest_path, &self.manifest_sha256)?;
        // Enumerate the target independently. Missing rows can never nominate a path to read.
        let actual = Snapshot::read(&self.path)?;
        if self
            .expected_source_sha256
            .as_ref()
            .is_some_and(|s| s != &actual.sha256)
        {
            return Err(CHANGED);
        }
        let expected: BTreeMap<_, _> = manifest.files.iter().map(|f| (&f.file, f)).collect();
        let found: BTreeMap<_, _> = actual.files.iter().map(|f| (&f.file, f)).collect();
        let paths: BTreeSet<_> = expected.keys().chain(found.keys()).copied().collect();
        let mut counts = json!({"same":0,"changed":0,"missing":0,"added":0});
        let mut rows = vec![];
        for file in paths {
            let left = expected.get(file);
            let right = found.get(file);
            let status = match (left, right) {
                (Some(a), Some(b)) if a.bytes == b.bytes && a.sha256 == b.sha256 => "same",
                (Some(_), Some(_)) => "changed",
                (Some(_), None) => "missing",
                (None, Some(_)) => "added",
                (None, None) => unreachable!(),
            };
            counts[status] = json!(counts[status].as_u64().expect("status counter") + 1);
            if matches!(self.view, View::Files) || status != "same" {
                rows.push(json!({"file":file,"status":status,
                    "expected_bytes":left.map(|f|f.bytes),"expected_sha256":left.map(|f|&f.sha256),
                    "actual_bytes":right.map(|f|f.bytes),"actual_sha256":right.map(|f|&f.sha256)}));
            }
        }
        let confirmed = Snapshot::read(&self.path)?;
        if actual.sha256 != confirmed.sha256 || actual.ignored != confirmed.ignored {
            return Err(CHANGED);
        }
        let complete = manifest.ignored_entries == 0 && actual.ignored == 0;
        let equal = manifest.source_sha256 == actual.sha256
            && counts["same"] == expected.len()
            && expected.len() == found.len();
        let mut result = self.paging.rows(&rows);
        result["view"] = json!(self.view);
        result["manifest_sha256"] = json!(self.manifest_sha256);
        result["expected_sha256"] = json!(manifest.source_sha256);
        result["actual_sha256"] = json!(actual.sha256);
        result["expected_ignored_entries"] = json!(manifest.ignored_entries);
        result["actual_ignored_entries"] = json!(actual.ignored);
        result["counts"] = counts;
        result["recognized_match"] = json!(equal);
        result["coverage_complete"] = json!(complete);
        result["verified"] = json!(complete && equal);
        result["scope"] = json!(
            "按相对路径、字节数和 SHA-256 对照已识别文件。未识别项只计数量，未核对其名称或内容。未核验来源身份或电气设计。"
        );
        Ok(result)
    }
}

impl Action for Write {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.write())
            .await
            .map_err(|_| UNVERIFIED)?
    }
}
impl Action for Verify {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.verify())
            .await
            .map_err(|_| WORKER)?
    }
}
