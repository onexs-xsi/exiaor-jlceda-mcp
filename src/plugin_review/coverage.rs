//! All counts refer to observations. No cross-document electrical joins.
use super::*;
use std::collections::BTreeMap;

#[derive(Default, Serialize)]
struct Inventory {
    available: usize,
    unavailable: usize,
    not_read: usize,
}

pub(super) fn designator_counts(data: &Page) -> Occurrences {
    let mut counts = Occurrences::new();
    for key in data.components.iter().filter_map(Component::key) {
        *counts.entry(key).or_default() += 1;
    }
    counts
}

// Search results are filtered in EDA. They cannot establish totals for the
// drawing, completeness of fields or duplicate designators.
fn matches(read: &Reading) -> Value {
    let mut components = 0;
    let mut objects = 0;
    let mut documents = Vec::new();
    for page in &read.pages {
        let mut doc = json!(page.document);
        components += page.components.len();
        doc["matched_components"] = json!(page.components.len());
        if let Some(hits) = &page.objects {
            objects += hits.len();
            doc["matched_objects"] = json!(hits.len());
            doc["unavailable"] = json!(page.unavailable);
        }
        documents.push(doc);
    }
    json!({
        "documents":documents,
        "coverage":{"basis":"matches", "matched_components":components, "matched_objects":objects},
        "limitations":[
            "仅统计本次检索命中的器件和图元，结果行可另含引脚或焊盘。不能据此推断整图数量或电气连通性。",
            "未取得的字段和图元类别无法参与匹配。"
        ]
    })
}

pub(super) fn describe(read: &Reading) -> Value {
    let mut result = if read.op == Op::Search {
        matches(read)
    } else {
        coverage(read)
    };
    let first = &read.pages[0];
    result["session_id"] = json!(read.session_id);
    result["revision"] = json!(read.revision);
    result["scope"] = json!(read.scope);
    result["project"] = json!(first.project);
    result["document"] = json!((read.pages.len() == 1).then_some(&first.document));
    result
}

fn coverage(read: &Reading) -> Value {
    let pages = &read.pages;
    let with_pins = matches!(read.op, Op::Overview | Op::Nets);
    let with_objects = with_pins || read.op == Op::Assess;
    let mut documents = Vec::new();
    let mut designators = Fields::default();
    let mut footprints = Fields::default();
    let mut names = Fields::default();
    let mut values = Fields::default();
    let mut net_fields = Fields::default();
    let mut object_net_fields = Fields::default();
    let mut nets = HashSet::new();
    let mut pins = 0;
    let mut unknown_pins = 0;
    let mut empty_pins = 0;
    let mut objects = 0;
    let mut unverified = 0;
    let mut missing_primitives = 0;
    let mut repeats = 0;
    let mut kinds = BTreeMap::<ObjectKind, usize>::new();
    let mut inventory = BTreeMap::<ObjectKind, Inventory>::new();
    for data in pages {
        let check = data.component_check;
        if check != ComponentCheck::Stable {
            unverified += 1;
        }
        let primitives = data.objects.as_deref().unwrap_or_default();
        let mut doc = json!(data.document);
        doc["component_check"] = json!(check);
        doc["components"] = json!(data.components.len());
        if with_objects && data.objects.is_some() {
            doc["objects"] = json!(primitives.len());
            doc["unavailable"] = json!(data.unavailable);
        }
        documents.push(doc);
        repeats += designator_counts(data).values().filter(|&&n| n > 1).count();
        for c in &data.components {
            designators.record(&c.designator);
            footprints.record(&c.footprint);
            names.record(&c.name);
            values.record(&c.value);
            if !with_pins {
                continue;
            }
            let Some(observed) = &c.pins else {
                unknown_pins += 1;
                continue;
            };
            if observed.is_empty() {
                empty_pins += 1;
            }
            pins += observed.len();
            for pin in observed {
                net_fields.record(&pin.net);
                if let Some(net) = pin.net.as_deref().filter(|s| !s.trim().is_empty()) {
                    nets.insert(net);
                }
            }
        }
        if !with_objects {
            continue;
        }
        if data.unavailable.is_none() {
            missing_primitives += 1;
        }
        for kind in data.document.kind.primitives() {
            let scan = inventory.entry(kind).or_default();
            match &data.unavailable {
                None => scan.not_read += 1,
                Some(unavailable) if unavailable.contains(&kind) => scan.unavailable += 1,
                Some(_) => {
                    scan.available += 1;
                    kinds.entry(kind).or_default();
                }
            }
        }
        objects += primitives.len();
        for object in primitives {
            *kinds.entry(object.kind).or_default() += 1;
            object_net_fields.record(&object.net);
            if let Some(net) = object.net.as_deref().filter(|n| !n.trim().is_empty()) {
                nets.insert(net);
            }
        }
    }
    let mut limitations = vec![
        "仅覆盖本次请求的图纸，各图纸读取时间可能不同。",
        "位号重复按单张图纸统计。未区分器件分部、虚拟器件和装配排除项。",
    ];
    let mut coverage = json!({
        "components":designators.present+designators.empty+designators.unknown,
        "designators":designators, "repeated_designators":repeats,
        "unverified_documents":unverified
    });
    if read.op != Op::Nets {
        coverage["footprints"] = json!(footprints);
    }
    if matches!(read.op, Op::Overview | Op::Bom) {
        coverage["names"] = json!(names);
        coverage["values"] = json!(values);
    }
    if with_pins {
        coverage["pins"] = json!(pins);
        coverage["components_without_pins"] = json!(unknown_pins + empty_pins);
        coverage["components_with_unknown_pins"] = json!(unknown_pins);
        coverage["components_with_empty_pins"] = json!(empty_pins);
        coverage["nets"] = json!(nets.len());
        coverage["net_fields"] = json!(net_fields);
        limitations.push(
            "网络数为已取得的不同非空名称数。不能据同名推断跨页连通，也不能据缺失网络名判定断路。",
        );
        if pages.iter().any(|p| p.document.kind == DocumentKind::Pcb) {
            limitations.push("PCB 引脚行表示焊盘。图元数据不能代替布线连通性检查或设计规则检查。");
        }
    }
    if with_objects {
        coverage["documents_without_inventory"] = json!(missing_primitives);
        coverage["primitive_coverage"] = json!(inventory);
        if missing_primitives < pages.len() {
            coverage["objects"] = json!(objects);
            coverage["object_kinds"] = json!(kinds);
            coverage["object_net_fields"] = json!(object_net_fields);
        }
    }
    if unverified != 0 {
        limitations.push("部分图纸未核实读取前后的器件 ID 集合。已复核也只能说明 ID 集合一致。");
    }
    if missing_primitives != 0 {
        limitations.push("部分图纸未读取图元，不能据此认定图元数量为零。");
    }
    json!({"documents":documents, "coverage":coverage, "limitations":limitations})
}
