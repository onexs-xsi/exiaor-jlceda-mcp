//! One source, one ordered list of board revisions and one destination.
use super::{
    Access, Action, Change, Deserialize, Outcome, PathBuf, Plan, Problem, Request as Single,
    Serialize, Value, WORKER, edit, json, schemars, sha256,
};
use crate::eprj::wiring;
use std::collections::BTreeSet;

const INVALID_BATCH: Problem = Problem {
    code: "invalid_args",
    message: "请列出 1 至 32 项板级修订。每项须使用原件中的 PCB 文档 ID 和图元 ID，同一目标只能出现一次。",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Item {
    /// file.board 中 PCB 文档的精确 UUID，不能使用逻辑板或封装的 ID。
    document_id: String,
    /// 板上独立图元的原始 ID，1 至 16 个小写英文字母或数字。
    record_id: String,
    /// 与 file.board_preview 相同，仅支持线宽、普通过孔尺寸或独立丝印。尺寸单位为 mil。
    change: Change,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// 本机已有 .eprj3 入口文件或其目录的绝对路径。
    path: PathBuf,
    /// 原工程之外的全新目录绝对路径。父目录须已存在。
    output_dir: PathBuf,
    /// 可选的 file.board 返回的 project.sha256。预览和写出均核对。
    #[serde(
        default,
        deserialize_with = "wiring::expected_source",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String", extend("pattern" = "^[0-9a-f]{64}$"))]
    expected_source_sha256: Option<String>,
    /// 全部旧值来自同一快照。允许同一工程中的不同 PCB 文档。
    #[schemars(length(min = 1, max = 32))]
    changes: Vec<Item>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// 原样传入 file.board_batch_preview 的 request。
    request: Request,
    /// 同一次预览的计划标识，十分钟内有效。
    plan_id: String,
}

impl Request {
    fn prepare(&self) -> Result<(Vec<Single>, Plan), Problem> {
        if !(1..=32).contains(&self.changes.len()) {
            return Err(INVALID_BATCH);
        }
        let mut seen = BTreeSet::new();
        let mut requests = Vec::with_capacity(self.changes.len());
        for item in &self.changes {
            // Fold case only to reject aliasing. Lookup never rewrites an ID.
            if item.document_id.trim() != item.document_id
                || !seen.insert((item.document_id.to_ascii_lowercase(), &item.record_id))
            {
                return Err(INVALID_BATCH);
            }
            requests.push(Single {
                path: self.path.clone(),
                output_dir: self.output_dir.clone(),
                document_id: item.document_id.clone(),
                record_id: item.record_id.clone(),
                change: item.change.clone(),
            });
        }
        let plan = Plan::prepare(&requests, self.expected_source_sha256.as_deref())?;
        Ok((requests, plan))
    }

    fn plan_id(&self, plan: &Plan, expires: u64) -> String {
        let binding = json!([
            "file.board_batch_preview",
            crate::VERSION,
            self,
            plan.source,
            plan.output,
            plan.fingerprint,
            plan.expected,
            expires
        ]);
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
    }

    fn preview(self) -> Outcome {
        let (_, plan) = self.prepare()?;
        let expires = edit::epoch()? + edit::VALIDITY;
        let mut result = summary(&plan);
        result["request"] = json!(self);
        result["plan_id"] = json!(self.plan_id(&plan, expires));
        result["expires_unix"] = json!(expires);
        result["applied"] = json!(false);
        Ok(result)
    }
}

fn summary(plan: &Plan) -> Value {
    let changes: Vec<_> = plan.revisions.iter().map(|r| &r.details).collect();
    json!({
        "source_sha256":plan.fingerprint, "expected_output_sha256":plan.expected,
        "change_count":changes.len(), "changes":changes, "units":"mil",
        "scope":"仅核对文件中的板级记录。不重新布线、重铺铜、渲染文字或启动编辑器，不验证电气连接、间距或制造规则。"
    })
}

impl Apply {
    fn apply(self) -> Outcome {
        let expires = crate::state::parse_plan(&self.plan_id)?;
        let now = edit::epoch()?;
        if expires <= now || expires > now + edit::VALIDITY {
            return Err(edit::STALE);
        }
        let (requests, plan) = self.request.prepare()?;
        if self.request.plan_id(&plan, expires) != self.plan_id {
            return Err(edit::STALE);
        }
        let copy = plan.publish(&requests, expires)?;
        let mut result = summary(&plan);
        result["applied"] = json!(true);
        result["verified"] = json!(true);
        result["plan_id"] = json!(self.plan_id);
        result["entry"] = json!(copy.source.files[0].file);
        result["output_dir"] = json!(self.request.output_dir);
        result["output_sha256"] = json!(copy.source.sha256);
        Ok(result)
    }
}

impl Action for Request {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.preview())
            .await
            .map_err(|_| WORKER)?
    }
}

impl Action for Apply {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.apply())
            .await
            .map_err(|_| edit::UNVERIFIED)?
    }
}
