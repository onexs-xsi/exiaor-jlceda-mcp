//! Review one admitted plugin snapshot. Neither scoring nor search touches the editor.
use std::collections::{HashMap, HashSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    paging::Paging,
};

const INVALID: Problem = Problem {
    code: "invalid_snapshot",
    message: "Expected protocol 1, a project, one document and bounded components with unique IDs.",
};

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Snapshot {
    protocol: u8,
    pub(crate) project: Project,
    pub(crate) document: Document,
    pub(crate) components: Vec<Component>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Project {
    pub(crate) id: String,
    pub(crate) name: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Document {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) kind: DocumentKind,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DocumentKind {
    Schematic,
    Pcb,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Component {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    designator: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    footprint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pins: Option<Vec<Pin>>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    number: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    net: Option<String>,
}

fn label(s: &str) -> bool {
    s.len() <= 1024
        && !s
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

fn identifier(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.len() <= 256 && !s.chars().any(char::is_control)
}

impl Snapshot {
    pub(crate) fn validate(&self) -> Result<(), Problem> {
        if self.protocol != 1
            || !identifier(&self.project.id)
            || !identifier(&self.document.id)
            || [&self.project.name, &self.document.name]
                .iter()
                .any(|s| s.trim().is_empty() || !label(s))
            || self.components.len() > 10_000
        {
            return Err(INVALID);
        }
        let mut ids = HashSet::new();
        let mut remaining = 100_000_usize;
        for component in &self.components {
            let pins = component.pins.as_deref().unwrap_or_default();
            remaining = remaining.checked_sub(pins.len()).ok_or(INVALID)?;
            if !identifier(&component.id)
                || !ids.insert(&component.id)
                || [
                    &component.designator,
                    &component.name,
                    &component.value,
                    &component.footprint,
                ]
                .into_iter()
                .flatten()
                .any(|s| !label(s))
                || pins.iter().any(|p| {
                    p.number.trim().is_empty()
                        || !label(&p.number)
                        || p.net.as_deref().is_some_and(|s| !label(s))
                })
            {
                return Err(INVALID);
            }
        }
        Ok(())
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Overview {}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Search {
    /// Case-insensitive substring of ID, designator, name, value, footprint, pin number or net.
    /// An exact designator or component ID also lists the component's observed pins as separate rows.
    #[schemars(length(min = 1, max = 256))]
    query: String,
    /// Required for offset > 0. Use the same query and the snapshot_id returned by this plugin session.
    snapshot_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Assess {
    /// Required for offset > 0. Use the snapshot_id returned by this plugin session.
    snapshot_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Action for Overview {
    async fn run(self) -> Outcome {
        let (snapshot, captured_at, id) = crate::plugin::snapshot()?;
        Ok(snapshot.describe(captured_at, &id).0)
    }
}

impl Action for Search {
    async fn run(self) -> Outcome {
        if self.query.trim().is_empty()
            || self.query.chars().count() > 256
            || self.query.chars().any(char::is_control)
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use a nonblank query of at most 256 characters without control characters.",
            });
        }
        review(&self.paging, self.snapshot_id.as_deref(), Some(&self.query))
    }
}

impl Action for Assess {
    async fn run(self) -> Outcome {
        review(&self.paging, self.snapshot_id.as_deref(), None)
    }
}

fn review(paging: &Paging, expected: Option<&str>, query: Option<&str>) -> Outcome {
    paging.check()?;
    if paging.offset > 0 && expected.is_none() {
        return Err(Problem {
            code: "invalid_args",
            message: "Provide the snapshot_id from the first page before advancing the offset.",
        });
    }
    let (snapshot, captured_at, id) = crate::plugin::snapshot()?;
    if expected.is_some_and(|wanted| wanted != id) {
        return Err(Problem {
            code: "stale_snapshot",
            message: "The approved snapshot changed. Check plugin.overview and restart at offset 0.",
        });
    }
    Ok(snapshot.page(captured_at, &id, paging, query))
}

#[derive(Default, Serialize)]
struct Fields {
    present: usize,
    empty: usize,
    unknown: usize,
}

impl Fields {
    fn record(&mut self, field: &Option<String>) {
        match field.as_deref().map(str::trim) {
            None => self.unknown += 1,
            Some("") => self.empty += 1,
            Some(_) => self.present += 1,
        }
    }
}

type Occurrences = HashMap<String, usize>;

impl Snapshot {
    fn describe(&self, captured_at: u64, id: &str) -> (Value, Occurrences) {
        let mut counts = Occurrences::new();
        let mut designators = Fields::default();
        let mut footprints = Fields::default();
        let mut names = Fields::default();
        let mut values = Fields::default();
        let mut net_fields = Fields::default();
        let mut nets = HashSet::new();
        let mut pins = 0;
        let mut unavailable = 0;
        let mut empty = 0;
        for c in &self.components {
            designators.record(&c.designator);
            footprints.record(&c.footprint);
            names.record(&c.name);
            values.record(&c.value);
            if let Some(key) = c.key() {
                *counts.entry(key).or_default() += 1;
            }
            let Some(observed) = &c.pins else {
                unavailable += 1;
                continue;
            };
            if observed.is_empty() {
                empty += 1;
            }
            pins += observed.len();
            for pin in observed {
                net_fields.record(&pin.net);
                if let Some(net) = pin.net.as_deref().filter(|s| !s.trim().is_empty()) {
                    nets.insert(net);
                }
            }
        }
        let detail = match self.document.kind {
            DocumentKind::Schematic => {
                "仅含当前原理图页已采集的器件。未返回网络名的引脚无法判断是否连接。"
            }
            DocumentKind::Pcb => {
                "仅含当前 PCB 的已采集器件。引脚行表示焊盘，不包含走线或铜皮的连通检查。"
            }
        };
        let result = json!({
            "snapshot_id":id, "captured_at":captured_at,
            "scope":"document_snapshot", "project":self.project, "document":self.document,
            "coverage":{
                "components":self.components.len(), "pins":pins,
                "components_without_pins":unavailable+empty,
                "components_with_unknown_pins":unavailable,
                "components_with_empty_pins":empty,
                "nets":nets.len(), "net_fields":net_fields,
                "footprints":footprints, "designators":designators, "names":names, "values":values,
                "repeated_designators":counts.values().filter(|&&n| n>1).count()
            },
            "limitations":[
                "仅评估接收时的单张图纸快照，未核实后续修改或其他图纸。不能据此判定整机可投产。",
                detail,
                "仅核对字段。未区分器件分部、虚拟器件和装配排除项。封装字段非空不代表匹配正确。"
            ]
        });
        (result, counts)
    }

    fn page(&self, captured_at: u64, id: &str, paging: &Paging, query: Option<&str>) -> Value {
        let (mut result, counts) = self.describe(captured_at, id);
        let mut rows = Rows {
            paging,
            total: 0,
            items: Vec::new(),
        };
        if let Some(query) = query {
            let needle = query.trim().to_lowercase();
            for c in &self.components {
                c.search(&needle, &mut rows);
            }
        } else {
            for c in &self.components {
                c.assess(&counts, &mut rows);
            }
        }
        let end = paging.offset as usize + rows.items.len();
        result["total"] = json!(rows.total);
        result["offset"] = json!(paging.offset);
        result["next_offset"] = json!((end < rows.total).then_some(end));
        result["items"] = Value::Array(rows.items);
        result
    }
}

// Count all matches but materialize only the page. A single large component can
// otherwise repeat its full labels thousands of times for a pin number search.
struct Rows<'a> {
    paging: &'a Paging,
    total: usize,
    items: Vec<Value>,
}

impl Rows<'_> {
    fn push(&mut self, row: impl FnOnce() -> Value) {
        if self.total >= self.paging.offset as usize
            && self.items.len() < self.paging.limit as usize
        {
            self.items.push(row());
        }
        self.total += 1;
    }
}

impl Component {
    fn key(&self) -> Option<String> {
        self.designator
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_lowercase)
    }

    fn search(&self, needle: &str, rows: &mut Rows<'_>) {
        let fields = [
            ("id", Some(self.id.as_str())),
            ("designator", self.designator.as_deref()),
            ("name", self.name.as_deref()),
            ("value", self.value.as_deref()),
            ("footprint", self.footprint.as_deref()),
        ];
        let matched: Vec<_> = fields
            .into_iter()
            .filter_map(|(key, field)| {
                field
                    .filter(|s| s.to_lowercase().contains(needle))
                    .map(|_| key)
            })
            .collect();
        let row = |matched: &[&str]| {
            json!({
                "id":self.id, "designator":self.designator, "name":self.name,
                "value":self.value, "footprint":self.footprint, "matched":matched,
                "pin_count":self.pins.as_ref().map(Vec::len)
            })
        };
        if !matched.is_empty() {
            rows.push(|| row(&matched));
        }
        let by_id = self.id.to_lowercase() == needle;
        let by_ref = self.key().as_deref() == Some(needle);
        for pin in self.pins.iter().flatten() {
            let mut hit = Vec::new();
            if by_id {
                hit.push("id");
            }
            if by_ref {
                hit.push("designator");
            }
            if pin.number.to_lowercase().contains(needle) {
                hit.push("pin.number");
            }
            if pin
                .net
                .as_deref()
                .is_some_and(|s| s.to_lowercase().contains(needle))
            {
                hit.push("pin.net");
            }
            if !hit.is_empty() {
                rows.push(|| {
                    let mut result = row(&hit);
                    result["pin"] = json!(pin);
                    result
                });
            }
        }
    }

    fn assess(&self, counts: &Occurrences, rows: &mut Rows<'_>) {
        let mut finding = |issue: &str, level: &str, message: &str, count: Option<usize>| {
            rows.push(|| {
                json!({
                    "id":self.id, "designator":self.designator, "footprint":self.footprint,
                    "issue":issue, "level":level, "message":message, "count":count
                })
            });
        };
        match self.footprint.as_deref().map(str::trim) {
            None => finding(
                "unknown_footprint",
                "unknown",
                "未取得封装字段，无法判断是否已填写。",
                None,
            ),
            Some("") => finding(
                "empty_footprint",
                "review",
                "封装字段为空，请核对该器件是否需要封装。",
                None,
            ),
            _ => {}
        }
        match self.key() {
            None if self.designator.is_none() => finding(
                "unknown_designator",
                "unknown",
                "未取得位号字段，无法判断是否已分配。",
                None,
            ),
            None => finding(
                "empty_designator",
                "review",
                "位号字段为空，请核对是否需要分配。",
                None,
            ),
            Some(key) => {
                if let Some(&count) = counts.get(&key).filter(|&&n| n > 1) {
                    finding(
                        "repeated_designator",
                        "review",
                        "同一图纸中位号重复出现（忽略大小写与首尾空白），请先核对是否为同一器件的不同分部。",
                        Some(count),
                    );
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn data() -> Value {
        json!({
            "protocol":1, "project":{"id":"project","name":"Sample"},
            "document":{"id":"page","name":"Power","kind":"schematic"},
            "components":[
                {"id":"one","designator":"R7","name":"电阻","value":"10K","footprint":"",
                    "pins":[{"number":"1"},{"number":"2","net":""}]},
                {"id":"two","designator":"U2","footprint":"QFN","pins":[]},
                {"id":"three","designator":" u2 "}
            ]
        })
    }

    fn sample(input: Value) -> Snapshot {
        let snapshot: Snapshot = serde_json::from_value(input).unwrap();
        snapshot.validate().unwrap();
        snapshot
    }

    #[test]
    fn closes_the_protocol_and_checks_identities_and_bounds() {
        let mut extra = data();
        extra["components"][0]["pins"][0]["command"] = json!("unexpected");
        assert!(serde_json::from_value::<Snapshot>(extra).is_err());
        for (path, value) in [
            ("/protocol", json!(2)),
            ("/project/id", json!("  ")),
            ("/document/name", json!("")),
            ("/components/0/id", json!("two")),
            ("/components/0/value", json!("x".repeat(1025))),
            ("/components/0/pins/0/number", json!("")),
        ] {
            let mut input = data();
            *input.pointer_mut(path).unwrap() = value;
            let snapshot: Snapshot = serde_json::from_value(input).unwrap();
            assert_eq!(snapshot.validate(), Err(INVALID), "{path}");
        }
    }

    #[test]
    fn unknown_and_empty_values_remain_distinct_and_multi_part_refs_need_review() {
        let view = sample(data()).page(
            42,
            "current",
            &Paging {
                offset: 0,
                limit: 20,
            },
            None,
        );
        assert_eq!(view["scope"], "document_snapshot");
        assert_eq!(view["captured_at"], 42);
        let coverage = &view["coverage"];
        assert_eq!(
            coverage["footprints"],
            json!({"present":1,"empty":1,"unknown":1})
        );
        assert_eq!(
            coverage["net_fields"],
            json!({"present":0,"empty":1,"unknown":1})
        );
        assert_eq!(coverage["components_with_empty_pins"], 1);
        assert_eq!(coverage["components_with_unknown_pins"], 1);
        assert_eq!(coverage["repeated_designators"], 1);
        assert_eq!(view["total"], 4);
        let rows = &view["items"];
        assert_eq!(rows[0]["issue"], "empty_footprint");
        assert_eq!(rows[1]["issue"], "repeated_designator");
        assert_eq!(rows[1]["count"], 2);
        assert_eq!(rows[1]["level"], "review");
        assert_eq!(rows[2]["issue"], "unknown_footprint");
        assert_eq!(rows[2]["level"], "unknown");
        assert_eq!(rows[3]["id"], "three");
    }

    #[test]
    fn exact_component_includes_pin_evidence_with_independent_paging() {
        let snapshot = sample(data());
        let first = snapshot.page(
            42,
            "current",
            &Paging {
                offset: 0,
                limit: 2,
            },
            Some(" r7 "),
        );
        assert_eq!(first["total"], 3);
        assert_eq!(first["next_offset"], 2);
        assert_eq!(first["items"][0]["matched"], json!(["designator"]));
        assert_eq!(first["items"][1]["pin"]["number"], "1");
        assert!(first["items"][1]["pin"]["net"].is_null());
        let last = snapshot.page(
            42,
            "current",
            &Paging {
                offset: 2,
                limit: 2,
            },
            Some("R7"),
        );
        assert_eq!(last["items"][0]["pin"]["net"], "");
        assert!(last["next_offset"].is_null());
        assert_eq!(first["snapshot_id"], last["snapshot_id"]);
        assert_eq!(first["coverage"], last["coverage"]);

        let mut input = data();
        input["document"]["kind"] = json!("pcb");
        input["components"][0]["pins"][0]["net"] = json!("3V3");
        let nets = sample(input).page(
            42,
            "board",
            &Paging {
                offset: 0,
                limit: 20,
            },
            Some("3v3"),
        );
        assert_eq!(nets["items"][0]["matched"], json!(["pin.net"]));
        assert_eq!(nets["items"][0]["pin"]["number"], "1");
        assert_eq!(nets["coverage"]["nets"], 1);
    }

    #[test]
    fn strict_actions_refuse_unbound_continuation_before_access() {
        let search: Search = serde_json::from_value(json!({"query":"r7"})).unwrap();
        assert_eq!(search.paging.limit, 20);
        let assess: Assess = serde_json::from_value(json!({"offset":2})).unwrap();
        assert_eq!(
            review(&assess.paging, None, None).unwrap_err().code,
            "invalid_args"
        );
        assert!(serde_json::from_value::<Search>(json!({"query":"r7","write":true})).is_err());
    }
}
