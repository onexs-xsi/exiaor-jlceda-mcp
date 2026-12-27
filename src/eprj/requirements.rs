//! Check an explicit list against one local project. No editor, BOM generation or inferred netlist.
mod evidence;
#[cfg(test)]
mod tests;

use super::{
    Action, Outcome, Paging, Problem, Project, WORKER, connections, review, wiring::expected_source,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::PathBuf,
};

const INVALID: Problem = Problem {
    code: "invalid_args",
    message: "请提供 1 至 100 条要求。材料至少指定一项，针脚须指定 net 或 unconnected:true 其中之一。标识和比较文本须为非空、无控制字符的短文本。",
};

// An explicit null must not silently remove a condition from a checklist.
fn supplied<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Choice {
    Yes,
    No,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(untagged)]
enum Flag {
    Text(Choice),
    Boolean(bool),
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Check {
    /// 逐实例核对材料字段。按文件中声明的原值与类型逐项比较，不读取库存或装配变体。
    Material {
        document_id: String,
        designator: String,
        /// 可选的实例 partId，同页同位号的多个分部需明确指定。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        part_id: Option<String>,
        /// Supplier Part 原值。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        supplier_part: Option<String>,
        /// Manufacturer Part 原值。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        manufacturer_part: Option<String>,
        /// Footprint 引用的有效内嵌封装 UUID。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        footprint_id: Option<String>,
        /// 内嵌封装唯一有效 META.title，非显示别名。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        footprint_title: Option<String>,
        /// Add into BOM，精确的 yes/no 文本或 JSON 布尔值。两种类型不相互换算。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "Flag")]
        add_into_bom: Option<Flag>,
        /// Convert to PCB，精确的 yes/no 文本或 JSON 布尔值。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "Flag")]
        convert_to_pcb: Option<Flag>,
    },
    /// 按图页、位号、可选 partId 和针号核对 file.connections 的同页端点几何。
    Pin {
        document_id: String,
        designator: String,
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        part_id: Option<String>,
        /// 图面引脚编号文本，保留前导零。不是 pin_id。
        pin_number: String,
        /// 期望的非空同页端点组网络名。与 unconnected:true 二选一。
        #[serde(
            default,
            deserialize_with = "supplied",
            skip_serializing_if = "Option::is_none"
        )]
        #[schemars(with = "String")]
        net: Option<String>,
        /// true 要求文件中没有同页导线接触或重合引脚证据。不能证明电气悬空。
        #[serde(default)]
        unconnected: bool,
    },
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// 本机已有 .eprj3 入口或目录的绝对路径。
    path: PathBuf,
    /// 可指定 file.inspect 的 project.sha256 或副本回执的 output_sha256。
    #[serde(default, deserialize_with = "expected_source")]
    #[schemars(with="String",extend("pattern"="^[0-9a-f]{64}$"))]
    expected_source_sha256: Option<String>,
    /// 1 至 100 项。按输入次序分页，汇总始终覆盖全表。
    #[schemars(length(min = 1, max = 100))]
    checks: Vec<Check>,
    #[serde(flatten)]
    paging: Paging,
}

// For multi-field requirements keep the strongest finding, while always returning each field.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
enum Status {
    Matched,
    Unknown,
    Ambiguous,
    Missing,
    Mismatch,
    Conflict,
}

fn short(s: &str) -> bool {
    !s.trim().is_empty()
        && s.len() <= 512
        && !s.chars().any(char::is_control)
        && s.trim_start()
            .get(..5)
            .is_none_or(|p| !p.eq_ignore_ascii_case("data:"))
}

impl Check {
    fn selector(&self) -> (&str, &str, Option<&str>) {
        match self {
            Self::Material {
                document_id,
                designator,
                part_id,
                ..
            }
            | Self::Pin {
                document_id,
                designator,
                part_id,
                ..
            } => (document_id, designator, part_id.as_deref()),
        }
    }
    fn valid(&self) -> bool {
        let (doc, name, unit) = self.selector();
        if !short(doc) || !short(name) || unit.is_some_and(|s| !short(s)) {
            return false;
        }
        match self {
            Self::Material {
                supplier_part,
                manufacturer_part,
                footprint_id,
                footprint_title,
                add_into_bom,
                convert_to_pcb,
                ..
            } => {
                let fields = [
                    supplier_part,
                    manufacturer_part,
                    footprint_id,
                    footprint_title,
                ];
                (fields.iter().any(|v| v.is_some())
                    || add_into_bom.is_some()
                    || convert_to_pcb.is_some())
                    && fields.into_iter().flatten().all(|s| short(s))
            }
            Self::Pin {
                pin_number,
                net,
                unconnected,
                ..
            } => {
                short(pin_number)
                    && pin_number.trim() == pin_number
                    && (net.is_some() != *unconnected)
                    && net.as_deref().is_none_or(short)
            }
        }
    }
}

struct Inventory<'a> {
    project: &'a Project,
    index: review::Index<'a>,
    names: BTreeMap<(&'a str, &'a str), BTreeSet<Option<&'a str>>>,
}

impl<'a> Inventory<'a> {
    fn build(project: &'a Project) -> Self {
        let mut this = Self {
            project,
            index: review::Index::build(project),
            names: BTreeMap::new(),
        };
        // A competing Designator value must remain visible even when the normal
        // component summary had to omit its ambiguous effective value.
        for r in project.log.effective().filter(|r| {
            r.doc_type == "SCH_PAGE" && r.header["type"] == "ATTR" && r.data["key"] == "Designator"
        }) {
            if let Some(name) = review::designator_text(&r.data["value"]) {
                this.names
                    .entry((&r.document_id, name))
                    .or_default()
                    .insert(r.data["parentId"].as_str());
            }
        }
        this
    }

    fn find(&self, check: &Check) -> Result<(&'a str, &'a str), (Status, &'static str)> {
        let (doc, name, unit) = check.selector();
        let page = self
            .project
            .log
            .docs
            .get(doc)
            .filter(|d| d.doc_type == "SCH_PAGE" && d.deleted != Some(true))
            .ok_or((Status::Missing, "page_missing"))?;
        if page.conflicts != 0 || page.deleted.is_none() {
            return Err((Status::Conflict, "page_conflict"));
        }
        let candidates = self
            .names
            .get(&(doc, name))
            .ok_or((Status::Missing, "designator_missing"))?;
        let mut match_key = None;
        for id in candidates {
            let id = id
                .filter(|s| short(s))
                .ok_or((Status::Unknown, "invalid_owner"))?;
            let key = (page.id.as_str(), id);
            let r = self
                .index
                .components
                .get(&key)
                .ok_or((Status::Unknown, "component_unresolved"))?;
            if let Some(want) = unit {
                let actual = r.data["partId"]
                    .as_str()
                    .filter(|s| short(s))
                    .ok_or((Status::Unknown, "unit_unknown"))?;
                if actual != want {
                    continue;
                }
            }
            if self
                .index
                .parts(self.project, key, "Designator")
                .1
                .and_then(Value::as_str)
                != Some(name)
            {
                return Err((Status::Ambiguous, "designator_ambiguous"));
            }
            if match_key.replace(key).is_some() {
                return Err((Status::Ambiguous, "multiple_components"));
            }
        }
        match_key.ok_or((Status::Missing, "unit_missing"))
    }
}

impl Inspect {
    fn read(self) -> Outcome {
        self.paging.check()?;
        if !(1..=100).contains(&self.checks.len()) || !self.checks.iter().all(Check::valid) {
            return Err(INVALID);
        }
        let p = Project::read(&self.path)?;
        if self
            .expected_source_sha256
            .as_ref()
            .is_some_and(|s| s != &p.source.sha256)
        {
            return Err(Problem {
                code: "stale_source",
                message: "工程与指定的指纹不一致，请重新读入工程再核对。",
            });
        }
        let inventory = Inventory::build(&p);
        let index = self
            .checks
            .iter()
            .any(|c| matches!(c, Check::Pin { .. }))
            .then(|| connections::Index::build(&p));
        let mut grouped = BTreeMap::<_, Vec<_>>::new();
        for (i, check) in self.checks.iter().enumerate() {
            grouped
                .entry(check.selector().0)
                .or_default()
                .push((i, check));
        }
        let mut rows = vec![Value::Null; self.checks.len()];
        use Status::*;
        let mut summary = BTreeMap::from([
            (Matched, 0usize),
            (Unknown, 0),
            (Ambiguous, 0),
            (Missing, 0),
            (Mismatch, 0),
            (Conflict, 0),
        ]);
        // Keep at most one page of geometry evidence in memory, regardless of request order.
        for (doc, checks) in grouped {
            let mut report = None;
            for (i, check) in checks {
                let mut item = json!({"index":i,"check":check});
                let status = match inventory.find(check) {
                    Err((status, reason)) => {
                        item["reason"] = json!(reason);
                        status
                    }
                    Ok(key) => {
                        item["component_id"] = json!(key.1);
                        item["part_id"] = json!(
                            inventory.index.components[&key].data["partId"]
                                .as_str()
                                .filter(|s| short(s))
                        );
                        match check {
                            Check::Material { .. } => inventory.material(key, &mut item),
                            Check::Pin {
                                pin_number, net, ..
                            } => {
                                let evidence = report.get_or_insert_with(|| {
                                    connections::Report::analyze(
                                        index.as_ref().expect("pin index"),
                                        &Some(doc.to_owned()),
                                    )
                                });
                                match evidence {
                                    Ok(r) => evidence::pin(
                                        r,
                                        key.1,
                                        pin_number,
                                        net.as_deref(),
                                        &mut item,
                                    ),
                                    Err(error) => {
                                        item["reason"] = json!(error.code);
                                        Unknown
                                    }
                                }
                            }
                        }
                    }
                };
                item["status"] = json!(status);
                *summary.entry(status).or_default() += 1;
                rows[i] = item;
            }
        }
        let mut result = self.paging.rows(&rows);
        result["all_matched"] = json!(summary[&Matched] == self.checks.len());
        result["summary"] = json!(summary);
        result["scope"] = json!(
            "只核对清单明确指定的属性和图页端点。坐标为 10 mil，同名网络不跨页合并。未验证装配变体、库存、采购或电气连通。"
        );
        Ok(p.report(result))
    }
}
impl Action for Inspect {
    async fn run(self) -> Outcome {
        tokio::task::spawn_blocking(move || self.read())
            .await
            .map_err(|_| WORKER)?
    }
}
