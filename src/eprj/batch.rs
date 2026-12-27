//! Resolve every selector against a single input log. Write only the verified combined result.
mod order;
#[cfg(test)]
mod tests;
mod titles;

use super::{
    Action, Outcome, Problem, Project, WORKER,
    connections::Report,
    edit,
    source::{self, Snapshot, check_target},
    wiring::{self, impact},
};
use crate::{catalog::Access, outputs::sha256};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "一个批次需要 1 至 32 项变更。请按原工程指定图元和旧值，NET 属性改用 wiring。",
};
const CONFLICT: Problem = Problem {
    code: "conflicting_batch",
    message: "同一图页的目标重复、相互依赖或缺少唯一的未锁定器件归属。请按原工程指定互不重复的目标。",
};
const UNSUPPORTED: Problem = Problem {
    code: "unsupported_batch",
    message: "需要无冲突、无未识别文件的目录工程。每个目标图页必须独占一个 .esch2 中的图页范围。",
};
const STALE: Problem = Problem {
    code: "stale_source",
    message: "原工程与指定的快照不符。请重新读取并核对源工程。",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Change {
    /// 替换原有文字或器件属性，不能借属性换库、换件或改网。
    Edit {
        document_id: String,
        record_type: edit::Kind,
        /// 文字或属性自身的记录 ID。
        record_id: String,
        /// 仅 ATTR 必填，必须属于唯一的当前图页器件。
        #[serde(skip_serializing_if = "Option::is_none")]
        attribute_key: Option<String>,
        old_value: String,
        new_value: String,
    },
    /// 同 file.wiring_preview 的单段导线增、删、改名。坐标每单位 10 mil，Y 轴向上。
    Wiring {
        document_id: String,
        change: wiring::Change,
    },
    /// 同步更新图页索引、有效 META 标题和副本中的 .esch2 文件名，保留原 UUID。
    RenamePage {
        /// 原件中的完整 SCH_PAGE 文档 UUID。
        document_id: String,
        /// 原图页标题，须与 profile.sheets、META 和文件名完全一致。
        old_title: String,
        /// 新标题，另加 .esch2 后缀。须为 NFC 安全文件名，不得与同图原名或其他新名规范化后重名。
        new_title: String,
    },
    /// 同一原理图全部图页的现有顺序和期望顺序，均为完整 UUID 数组。每批至多一次。
    ReorderPages {
        schematic_id: String,
        old_order: Vec<String>,
        new_order: Vec<String>,
    },
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Request {
    /// 已有本机 .eprj3 入口或其目录的绝对路径。
    path: PathBuf,
    /// 目标为原工程以外的全新绝对目录，父目录须已存在。
    output_dir: PathBuf,
    /// 可选的 file.inspect 返回的 project.sha256。预览和执行均须匹配。
    #[serde(
        default,
        deserialize_with = "wiring::expected_source",
        skip_serializing_if = "Option::is_none"
    )]
    #[schemars(with = "String", extend("pattern" = "^[0-9a-f]{64}$"))]
    expected_source_sha256: Option<String>,
    /// 目标全部来自同一个原工程，不能引用前一项的输出。合并后整体校验。
    #[schemars(length(min = 1, max = 32))]
    changes: Vec<Change>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Apply {
    /// 原样传入 file.batch_preview 返回的 request。
    request: Request,
    /// 同次预览的计划 ID，有效期十分钟。
    plan_id: String,
}

struct Edit {
    request: edit::Request,
    revision: Value,
    data: Value,
}

struct Wires {
    before: Report,
    patches: Vec<wiring::Patch>,
    additions: u32,
}

#[derive(Default)]
struct Staged {
    edits: Vec<Edit>,
    wires: BTreeMap<String, Wires>,
    pages: order::Pages,
    changes: Vec<Value>,
    reserved: BTreeSet<(String, String)>,
}

impl Staged {
    fn reserve(&mut self, doc: &str, id: &str) -> Result<(), Problem> {
        if !self.reserved.insert((doc.to_owned(), id.to_owned())) {
            return Err(CONFLICT);
        }
        Ok(())
    }

    fn edit(
        &mut self,
        project: &mut Project,
        request: edit::Request,
        clock: &mut u64,
    ) -> Result<(), Problem> {
        let doc = &request.document_id;
        self.reserve(doc, &request.record_id)?;
        if request.attribute_key.as_deref() == Some("NET") {
            return Err(INVALID);
        }
        let row = {
            let mut rows = project
                .log
                .effective()
                .filter(|r| r.document_id == *doc && r.header["id"] == request.record_id);
            let row = rows.next().ok_or(CONFLICT)?;
            if rows.next().is_some()
                || row.header["type"] != json!(request.record_type)
                || !unlocked(&row.data)
            {
                return Err(CONFLICT);
            }
            row
        };
        if request.record_type == edit::Kind::Attr {
            let owner = row.data["parentId"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or(CONFLICT)?;
            if !project.log.effective().any(|r| {
                r.document_id == *doc && r.header["type"] == "COMPONENT" && r.header["id"] == owner
            }) {
                return Err(CONFLICT);
            }
        }
        let (revision, data) = request.stage(project, next(clock)?)?;
        self.changes.push(json!({"kind":"edit","document_id":doc,"record_type":request.record_type,
            "record_id":request.record_id,"attribute_key":request.attribute_key,"revision":revision}));
        self.edits.push(Edit {
            request,
            revision,
            data,
        });
        Ok(())
    }

    fn wire(
        &mut self,
        project: &mut Project,
        request: wiring::Request,
        clock: &mut u64,
    ) -> Result<(), Problem> {
        request.validate()?;
        let doc = &request.document_id;
        let prior = self.wires.get(doc).map_or(0, |w| w.additions);
        let patch = wiring::Patch::at(&request, project, *clock, prior)?;
        for id in patch.ids() {
            self.reserve(doc, id)?;
            if project
                .log
                .effective()
                .filter(|r| r.document_id == *doc && r.header["id"] == id)
                .nth(1)
                .is_some()
            {
                return Err(CONFLICT);
            }
        }
        let page = match self.wires.entry(doc.clone()) {
            std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::btree_map::Entry::Vacant(entry) => entry.insert(Wires {
                before: impact::analyze(project, doc, &patch.wire_id)?,
                patches: vec![],
                additions: 0,
            }),
        };
        impact::check_wire(&page.before, &patch.wire_id)?;
        patch.check(project, doc, &page.before, false)?;
        if matches!(&request.change, wiring::Change::Add { .. }) {
            page.additions += 1;
        }
        *clock += patch.appended_records as u64;
        let file = project
            .source
            .files
            .iter_mut()
            .find(|f| f.file == patch.file)
            .ok_or(UNSUPPORTED)?;
        patch.append(&mut file.raw);
        self.changes.push(json!({"kind":"wiring","document_id":doc,
            "operation":json!(request.change)["kind"],"revision":patch}));
        page.patches.push(patch);
        Ok(())
    }

    fn check(&self, project: &Project) -> Result<Vec<Value>, Problem> {
        if project.log.docs.values().any(|d| d.conflicts != 0) {
            return Err(CONFLICT);
        }
        for edit in &self.edits {
            // The revision receipt locates the original. A renamed page has
            // a different file in the copy, but the same document and record IDs.
            let mut revision = edit.revision.clone();
            if let Some(file) = self.pages.output_file(&edit.request.document_id) {
                revision["file"] = json!(file);
            }
            edit.request.verify(project, &revision, &edit.data)?;
        }
        self.pages.verify(project)?;
        let mut connections = vec![];
        for (doc, page) in &self.wires {
            let first = &page.patches[0].wire_id;
            let after = impact::analyze(project, doc, first)?;
            for patch in &page.patches {
                impact::check_wire(&after, &patch.wire_id)?;
                patch.check(project, doc, &after, true)?;
            }
            // The pin comparison covers all changes on this page together.
            let mut delta = impact::difference(&page.before, &after, first)?;
            for side in ["before", "after"] {
                delta[side]
                    .as_object_mut()
                    .expect("page evidence")
                    .remove("target_group");
            }
            delta["document_id"] = json!(doc);
            connections.push(delta);
        }
        Ok(connections)
    }
}

fn next(clock: &mut u64) -> Result<u64, Problem> {
    if *clock >= 9_007_199_254_740_991 {
        return Err(UNSUPPORTED);
    }
    *clock += 1;
    Ok(*clock)
}

fn unlocked(data: &Value) -> bool {
    (data["locked"].is_null() || data["locked"] == false || data["locked"] == 0)
        && (data["groupId"].is_null() || data["groupId"] == "" || data["groupId"] == 0)
}

fn sheet(project: &Project, id: &str) -> Result<(), Problem> {
    let doc = project
        .log
        .docs
        .get(id)
        .filter(|d| d.doc_type == "SCH_PAGE" && d.deleted == Some(false) && d.files.len() == 1)
        .ok_or(UNSUPPORTED)?;
    let file = doc.files.first().ok_or(UNSUPPORTED)?;
    if !file.to_ascii_lowercase().ends_with(".esch2")
        || project
            .log
            .docs
            .values()
            .any(|d| d.id != id && d.doc_type == "SCH_PAGE" && d.files.contains(file))
    {
        return Err(UNSUPPORTED);
    }
    Ok(())
}

struct Plan {
    source: PathBuf,
    output: PathBuf,
    fingerprint: String,
    expected: String,
    staged: Staged,
    connections: Vec<Value>,
    files: BTreeMap<String, String>,
}

impl Plan {
    fn result(&self) -> Value {
        json!({"source_sha256":self.fingerprint,"expected_output_sha256":self.expected,
            "changes":self.staged.changes,"change_count":self.staged.changes.len(),"connections":self.connections,
            "scope":"仅生成一个新目录。图页改名同步索引、META 和文件名，不改图面文字或外部引用。导线页逐页比较整批变更前后引脚和端点组，含位号变化，坐标单位 10 mil。未核实宿主、电气连通或制造条件。"})
    }
}

impl Request {
    fn prepare(&self) -> Result<Plan, Problem> {
        if !(1..=32).contains(&self.changes.len()) {
            return Err(INVALID);
        }
        let root = if check_target(&self.path)?.is_dir() {
            &self.path
        } else {
            self.path.parent().ok_or(INVALID)?
        };
        let output = edit::destination(&self.output_dir, Some(root))?;
        let source = root.canonicalize().map_err(|_| UNSUPPORTED)?;
        let mut p = Project::read(&self.path)?;
        let fingerprint = p.source.sha256.clone();
        if self
            .expected_source_sha256
            .as_ref()
            .is_some_and(|s| s != &fingerprint)
        {
            return Err(STALE);
        }
        if p.source.ignored != 0 || p.log.docs.values().any(|d| d.conflicts != 0) {
            return Err(UNSUPPORTED);
        }
        let mut clock = p
            .log
            .records
            .iter()
            .filter_map(|r| r.header["ticket"].as_u64())
            .max()
            .unwrap_or(0);
        let mut staged = Staged::default();
        for change in &self.changes {
            match change {
                Change::Edit {
                    document_id,
                    record_type,
                    record_id,
                    attribute_key,
                    old_value,
                    new_value,
                } => {
                    sheet(&p, document_id)?;
                    staged.edit(
                        &mut p,
                        edit::Request {
                            path: self.path.clone(),
                            output_dir: self.output_dir.clone(),
                            document_id: document_id.clone(),
                            record_type: *record_type,
                            record_id: record_id.clone(),
                            attribute_key: attribute_key.clone(),
                            old_value: old_value.clone(),
                            new_value: new_value.clone(),
                        },
                        &mut clock,
                    )?;
                }
                Change::Wiring {
                    document_id,
                    change,
                } => {
                    sheet(&p, document_id)?;
                    staged.wire(
                        &mut p,
                        wiring::Request {
                            path: self.path.clone(),
                            output_dir: self.output_dir.clone(),
                            document_id: document_id.clone(),
                            change: change.clone(),
                            expected_source_sha256: None,
                        },
                        &mut clock,
                    )?;
                }
                Change::RenamePage {
                    document_id,
                    old_title,
                    new_title,
                } => {
                    staged.changes.push(staged.pages.rename(
                        &p,
                        document_id,
                        old_title,
                        new_title,
                    )?);
                }
                Change::ReorderPages {
                    schematic_id,
                    old_order,
                    new_order,
                } => {
                    staged
                        .pages
                        .reorder(&p, schematic_id, old_order, new_order)?;
                    staged.changes.push(json!(change));
                }
            }
            if p.source.files.iter().map(|s| s.raw.len()).sum::<usize>() > 64 * 1024 * 1024 {
                return Err(source::LIMIT);
            }
        }
        staged.pages.stage(&mut p, &mut clock)?;
        p.source.refresh();
        let source_files = p.source;
        drop(p.log);
        let proposed = Project::parse(source_files)?;
        let connections = staged.check(&proposed)?;
        let files = proposed
            .source
            .files
            .into_iter()
            .map(|f| (f.file, f.raw))
            .collect();
        edit::validate(&files)?;
        Ok(Plan {
            source,
            output,
            fingerprint,
            expected: proposed.source.sha256,
            staged,
            connections,
            files,
        })
    }

    fn plan_id(&self, plan: &Plan, expires: u64) -> String {
        let binding = json!([
            "file.batch_preview",
            crate::VERSION,
            self,
            plan.source,
            plan.output,
            plan.fingerprint,
            plan.expected,
            plan.staged.changes,
            plan.connections,
            expires
        ]);
        format!("{expires}-{}", sha256(binding.to_string().as_bytes()))
    }

    fn preview(self) -> Outcome {
        let plan = self.prepare()?;
        let expires = edit::epoch()? + edit::VALIDITY;
        let mut result = plan.result();
        result["plan_id"] = json!(self.plan_id(&plan, expires));
        result["request"] = json!(self);
        result["expires_unix"] = json!(expires);
        result["applied"] = json!(false);
        Ok(result)
    }
}

impl Apply {
    fn apply(self) -> Outcome {
        let expires = crate::state::parse_plan(&self.plan_id)?;
        let now = edit::epoch()?;
        if expires <= now || expires > now + edit::VALIDITY {
            return Err(edit::STALE);
        }
        let req = &self.request;
        let plan = req.prepare()?;
        let unchanged = || {
            Snapshot::read(&req.path).is_ok_and(|s| s.ignored == 0 && s.sha256 == plan.fingerprint)
        };
        if req.plan_id(&plan, expires) != self.plan_id
            || !unchanged()
            || edit::destination(&req.output_dir, Some(&plan.source))? != plan.output
            || edit::epoch()? >= expires
        {
            return Err(edit::STALE);
        }
        let copy = edit::publish(&plan.output, &plan.files)?;
        if copy.source.sha256 != plan.expected
            || plan.staged.check(&copy).map_err(|_| edit::UNVERIFIED)? != plan.connections
            || !unchanged()
        {
            return Err(edit::UNVERIFIED);
        }
        let mut result = plan.result();
        result["plan_id"] = json!(self.plan_id);
        result["output_dir"] = json!(req.output_dir);
        result["entry"] = json!(copy.source.files[0].file);
        result["output_sha256"] = json!(copy.source.sha256);
        result["verified"] = json!(true);
        result["applied"] = json!(true);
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
