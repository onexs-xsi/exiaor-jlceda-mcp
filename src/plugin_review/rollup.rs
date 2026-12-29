//! Group only observed fields. Document IDs stay part of every aggregation key.
use super::{
    Component, Continuation, DocumentKind, ObjectKind, Op, Page, Reading, Rows, Scope, Target,
    describe, identifier, needle,
};
use crate::{
    catalog::{Action, Outcome, Problem},
    paging::Paging,
};
use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Filter {
    #[serde(flatten)]
    target: Target,
    /// Case-insensitive substring of the net name (nets) or name, value, footprint or designator (bom).
    /// A designator selects the entire group, including its other members.
    #[schemars(length(min = 1, max = 256))]
    query: Option<String>,
    #[serde(flatten)]
    continuation: Continuation,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(transparent)]
pub(crate) struct Bom(Filter);

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(transparent)]
pub(crate) struct Nets(Filter);

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Compare {
    /// Require this exact live connection.
    session_id: Option<String>,
    /// Compare all schematic sheets with this PCB ID from plugin.documents. Required for multiple PCBs.
    pcb_id: Option<String>,
    /// Case-insensitive designator substring.
    #[schemars(length(min = 1, max = 256))]
    query: Option<String>,
    /// Show pairs with matching footprint text as well as review items. Counts include both.
    #[serde(default)]
    include_matches: bool,
    #[serde(flatten)]
    continuation: Continuation,
    #[serde(flatten)]
    paging: Paging,
}

fn note(out: &mut Value, text: &str) {
    if let Some(notes) = out["limitations"].as_array_mut() {
        notes.push(json!(text));
    }
}

impl Filter {
    async fn groups(
        &self,
        op: Op,
        collect: fn(&Page, &str, &mut Rows<'_>),
        caveat: &str,
    ) -> Outcome {
        let term = needle(self.query.as_deref())?;
        let mut req = self.target.command(op)?;
        req.filter = json!(term);
        let read = req.read(self.continuation.check(&self.paging)?).await?;
        let mut result = describe(&read);
        let mut rows = Rows::new(&self.paging);
        for page in &read.pages {
            collect(page, &term, &mut rows);
        }
        rows.finish(&mut result);
        note(&mut result, caveat);
        Ok(result)
    }
}

impl Action for Bom {
    async fn run(self) -> Outcome {
        self.0.groups(Op::Bom, bom, "同一张图内按名称、数值、封装文本分组，计数为器件记录数。未合并多分部或排除不装配项，不可直接作采购数量。位号最多示例 8 个。").await
    }
}
impl Action for Nets {
    async fn run(self) -> Outcome {
        self.0.groups(Op::Nets, nets, "逐图按实际返回的非空网络名分组，区分大小写。引脚或焊盘最多示例 6 个。图元归属不证明电气连通、线长、短路或开路。").await
    }
}

#[derive(Default)]
struct Parts<'a> {
    count: usize,
    unknown: usize,
    designators: Vec<&'a str>,
    hit: bool,
}

fn bom(page: &Page, term: &str, rows: &mut Rows<'_>) {
    let mut groups = BTreeMap::new();
    for c in &page.components {
        let fields = [
            c.name.as_deref(),
            c.value.as_deref(),
            c.footprint.as_deref(),
        ]
        .map(|s| s.map(str::trim));
        // No part description at all: keep each record separate.
        let fallback = fields
            .iter()
            .flatten()
            .all(|s| s.is_empty())
            .then_some(&c.id);
        let group = groups
            .entry((fields, fallback))
            .or_insert_with(Parts::default);
        group.count += 1;
        let reference = c
            .designator
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(r) = reference {
            if group.designators.len() < 8 {
                group.designators.push(r);
            }
        } else {
            group.unknown += 1;
        }
        group.hit |= term.is_empty()
            || fields
                .into_iter()
                .flatten()
                .chain(reference)
                .any(|s| s.to_lowercase().contains(term));
    }
    for (([name, value, footprint], fallback), g) in groups {
        if g.hit {
            rows.push(|| {
                json!({"document_id":page.document.id, "name":name,"value":value,
                "footprint":footprint,"count":g.count, "designators":g.designators,
                "unknown_designators":g.unknown, "ungrouped_id":fallback})
            });
        }
    }
}

#[derive(Default)]
struct Net<'a> {
    pins: usize,
    objects: usize,
    kinds: BTreeMap<ObjectKind, usize>,
    samples: Vec<(&'a str, &'a str)>,
}

fn nonblank(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|v| !v.trim().is_empty())
}

fn nets(page: &Page, term: &str, rows: &mut Rows<'_>) {
    let mut groups = BTreeMap::new();
    for c in &page.components {
        let reference = c
            .designator
            .as_deref()
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .unwrap_or(&c.id);
        for pin in c.pins.iter().flatten() {
            let Some(name) = nonblank(&pin.net) else {
                continue;
            };
            let group = groups.entry(name).or_insert_with(Net::default);
            group.pins += 1;
            if group.samples.len() < 6 {
                group.samples.push((reference, &pin.number));
            }
        }
    }
    for object in page.objects.iter().flatten() {
        let Some(name) = nonblank(&object.net) else {
            continue;
        };
        let group = groups.entry(name).or_default();
        group.objects += 1;
        *group.kinds.entry(object.kind).or_default() += 1;
    }
    for (net, g) in groups {
        if term.is_empty() || net.to_lowercase().contains(term) {
            rows.push(|| {
                json!({"document_id":page.document.id,"net":net,
                "pins":g.pins,"objects":g.objects,"kinds":g.kinds,
                "samples":g.samples.iter().map(|(r,p)|format!("{r}.{p}")).collect::<Vec<_>>()})
            });
        }
    }
}

#[derive(Default)]
struct Pair<'a> {
    schematic: Vec<(&'a str, &'a Component)>,
    pcb: Vec<(&'a str, &'a Component)>,
}

impl Pair<'_> {
    fn status(&self) -> (&'static str, &'static str) {
        if self.schematic.len() > 1 || self.pcb.len() > 1 {
            return (
                "ambiguous",
                "位号在同侧出现多次，需核对分部、重复位号或跨页复用。",
            );
        }
        let Some((_, a)) = self.schematic.first() else {
            return (
                "pcb_only",
                "只在所选 PCB 中观察到，需确认图纸是否齐全或为板级器件。",
            );
        };
        let Some((_, b)) = self.pcb.first() else {
            return (
                "schematic_only",
                "只在本次读取的原理图中观察到，需确认是否应上板。",
            );
        };
        match (
            nonblank(&a.footprint).map(str::trim),
            nonblank(&b.footprint).map(str::trim),
        ) {
            (Some(x), Some(y)) if x == y => {
                ("match", "位号对应且封装字段文本相同，未校验封装几何。")
            }
            (Some(x), Some(y)) if x.starts_with("uuid:") == y.starts_with("uuid:") => {
                ("footprint_diff", "两侧封装字段文本不同，请核对引用。")
            }
            _ => (
                "footprint_unknown",
                "封装未取得、内容为空或引用类型不同，无法比较。",
            ),
        }
    }
}

fn examples(entries: &[(&str, &Component)]) -> Vec<Value> {
    entries
        .iter()
        .take(4)
        .map(|(document_id, c)| {
            json!({
                "document_id":document_id,"id":c.id,"footprint":c.footprint
            })
        })
        .collect()
}

impl Action for Compare {
    async fn run(self) -> Outcome {
        let term = needle(self.query.as_deref())?;
        let mut req = Target {
            scope: Some(Scope::Project),
            document_id: None,
            session_id: self.session_id.clone(),
        }
        .command(Op::Compare)?;
        if let Some(id) = &self.pcb_id {
            if !identifier(id) {
                return Err(Problem {
                    code: "invalid_args",
                    message: "Use a PCB ID from plugin.documents.",
                });
            }
            req.payload["pcb_id"] = json!(id);
        }
        req.filter = json!([term, self.include_matches]);
        let read = req.read(self.continuation.check(&self.paging)?).await?;
        self.compare(&read, &term)
    }
}

impl Compare {
    fn compare(&self, read: &Reading, term: &str) -> Outcome {
        let pages = &read.pages;
        let mut boards = pages
            .iter()
            .filter(|p| p.document.kind == DocumentKind::Pcb);
        if pages.len() < 2
            || boards
                .next()
                .is_none_or(|p| self.pcb_id.as_ref().is_some_and(|id| id != &p.document.id))
            || boards.next().is_some()
        {
            return Err(Problem {
                code: "comparison_scope",
                message: "Need at least one schematic and one PCB. For multiple boards, supply one exact pcb_id from plugin.documents.",
            });
        }
        let mut result = describe(read);
        let mut unknown = 0;
        let mut pairs = BTreeMap::new();
        for p in pages {
            for c in &p.components {
                let Some(key) = c.key().filter(|k| !k.contains('?')) else {
                    unknown += 1;
                    continue;
                };
                if !key.contains(term) {
                    continue;
                }
                let pair = pairs.entry(key).or_insert_with(Pair::default);
                let entries = match p.document.kind {
                    DocumentKind::Pcb => &mut pair.pcb,
                    DocumentKind::Schematic => &mut pair.schematic,
                };
                entries.push((p.document.id.as_str(), c));
            }
        }
        let mut matched = 0;
        let mut review = 0;
        let mut rows = Rows::new(&self.paging);
        for pair in pairs.into_values() {
            let (status, message) = pair.status();
            if status == "match" {
                matched += 1;
                if !self.include_matches {
                    continue;
                }
            } else {
                review += 1;
            }
            rows.push(|| {
                let designator = pair
                    .schematic
                    .first()
                    .or_else(|| pair.pcb.first())
                    .and_then(|(_, c)| c.designator.as_deref());
                json!({"designator":designator, "status":status, "message":message,
                    "schematic_count":pair.schematic.len(),"pcb_count":pair.pcb.len(),
                    "schematic":examples(&pair.schematic),"pcb":examples(&pair.pcb)})
            });
        }
        rows.finish(&mut result);
        result["summary"] =
            json!({"matched":matched,"review":review,"unknown_designators":unknown});
        note(
            &mut result,
            "只对照本次读取的原理图和选定 PCB，不确认板归属、装配状态或版本同步。各图读取时间可能不同，单侧出现不能认定缺件。每侧最多展示 4 个来源。",
        );
        note(
            &mut result,
            "位号忽略首尾空白和大小写。未取得、空白或含问号的位号不参与比较，单独统计在整个范围的 unknown_designators 中。匹配与待复核数量按查询条件统计。",
        );
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(id: &str, kind: &str, components: Value) -> Page {
        let p: Page = serde_json::from_value(json!({
            "component_check":"stable","project":{"id":"p","name":"Example"},
            "document":{"id":id,"name":id,"kind":kind},"components":components
        }))
        .unwrap();
        p.validate().unwrap();
        p
    }

    #[test]
    fn net_evidence_preserves_case_and_bom_filters_whole_groups() {
        let mut p = page(
            "board",
            "pcb",
            json!([
                {"id":"1","designator":"R1","value":"10k","footprint":"0402","pins":[{"number":"A","net":"PWM"},{"number":"B","net":""}]},
                {"id":"2","designator":"R2","value":"10k","footprint":"0402","pins":[{"number":"A","net":"pwm"},{"number":"B"}]},
                {"id":"3","value":"10K","footprint":"0402"}
            ]),
        );
        p.objects = Some(
            serde_json::from_value(json!([
            {"id":"L","kind":"line","net":"PWM","layer":1},
            {"id":"V","kind":"via","net":"PWM"},
            {"id":"A","kind":"arc"}]))
            .unwrap(),
        );
        p.unavailable = Some(vec![ObjectKind::Pour]);
        p.validate().unwrap();
        let paging = Paging {
            offset: 0,
            limit: 1,
        };
        let mut rows = Rows::new(&paging);
        nets(&p, "pwm", &mut rows);
        let mut out = json!({});
        rows.finish(&mut out);
        assert_eq!(out["total"], 2);
        assert_eq!(out["next_offset"], 1);
        assert_eq!(out["items"][0]["kinds"], json!({"line":1,"via":1}));
        assert_eq!(out["items"][0]["samples"], json!(["R1.A"]));
        let mut rows = Rows::new(&paging);
        bom(&p, "r2", &mut rows);
        rows.finish(&mut out);
        assert_eq!(out["total"], 1);
        assert_eq!(out["items"][0]["designators"], json!(["R1", "R2"]));
        assert_eq!(out["items"][0]["count"], 2);
    }

    #[test]
    fn comparison_requires_one_target_and_keeps_ambiguous_refs_separate() {
        let sheets = vec![
            page(
                "s",
                "schematic",
                json!([
                    {"id":"1","designator":"r1","footprint":"0402"},
                    {"id":"2","designator":"R2","footprint":"0603"},
                    {"id":"3","designator":"R3","footprint":"uuid:x"},
                    {"id":"4","designator":"R4"},
                    {"id":"5","designator":"R5"},
                    {"id":"6","designator":"R?"}
                ]),
            ),
            page("s2", "schematic", json!([{"id":"4","designator":"R4"}])),
            page(
                "b",
                "pcb",
                json!([
                    {"id":"1","designator":" R1 ","footprint":"0402"},
                    {"id":"2","designator":"R2","footprint":"0402"},
                    {"id":"3","designator":"R3","footprint":"0402"},
                    {"id":"6","designator":"R6"}
                ]),
            ),
            page("alt", "pcb", json!([])),
        ];
        let mut read = Reading {
            op: Op::Compare,
            scope: "project",
            session_id: "s".into(),
            revision: "x".repeat(64),
            pages: sheets,
        };
        let mut args: Compare = serde_json::from_value(json!({})).unwrap();
        assert_eq!(
            args.compare(&read, "").unwrap_err().code,
            "comparison_scope"
        );
        read.pages.pop();
        args.pcb_id = Some("s2".into());
        assert!(args.compare(&read, "").is_err());
        args.pcb_id = Some("b".into());
        let out = args.compare(&read, "").unwrap();
        assert_eq!(
            out["summary"],
            json!({"matched":1,"review":5,"unknown_designators":1})
        );
        assert_eq!(out["documents"].as_array().unwrap().len(), 3);
        let codes: Vec<_> = out["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["status"].as_str().unwrap())
            .collect();
        assert_eq!(
            codes,
            [
                "footprint_diff",
                "footprint_unknown",
                "ambiguous",
                "schematic_only",
                "pcb_only"
            ]
        );
        assert_eq!(out["items"][2]["schematic_count"], 2);
    }

    #[test]
    fn rollup_queries_reject_actions_or_extra_parameters() {
        assert!(serde_json::from_value::<Bom>(json!({"mode":"save"})).is_err());
        assert!(serde_json::from_value::<Nets>(json!({"pcb_id":"x"})).is_err());
        assert!(serde_json::from_value::<Compare>(json!({"document_id":"x"})).is_err());
        assert!(needle(Some("  ")).is_err());
        for id in ["plugin.bom", "plugin.nets", "plugin.compare"] {
            let cap = crate::catalog::lookup(id).unwrap();
            assert_eq!(cap.access.tool(), "eda_read");
            assert!(cap.schema["properties"]["revision"].is_object());
            assert!(cap.schema["properties"]["session_id"].is_object());
        }
    }
}
