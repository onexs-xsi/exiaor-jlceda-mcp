//! All counts refer to observations. No cross-document electrical joins.
use super::*;
use std::collections::BTreeMap;

#[derive(Default, Serialize)]
struct Inventory {
    available: usize,
    unavailable: usize,
    not_collected: usize,
}

pub(super) fn designator_counts(data: &Snapshot) -> Occurrences {
    let mut counts = Occurrences::new();
    for key in data.components.iter().filter_map(Component::key) {
        *counts.entry(key).or_default() += 1;
    }
    counts
}

// The transport verifies identity before admitting a page. The caller selects
// an exact subset before computing these totals or returning any source names.
pub(super) fn describe(pages: &[Page], captured_at: u64, id: &str) -> Value {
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
    for page in pages {
        let data = &page.data;
        let check = data.component_check.unwrap_or(ComponentCheck::Unverified);
        if check != ComponentCheck::Stable {
            unverified += 1;
        }
        let primitives = data.objects.as_deref().unwrap_or_default();
        let mut doc = json!(data.document);
        doc["captured_at"] = json!(page.captured_at);
        doc["component_check"] = json!(check);
        doc["components"] = json!(data.components.len());
        doc["objects"] = json!(primitives.len());
        doc["unavailable"] = json!(data.unavailable);
        documents.push(doc);
        repeats += designator_counts(data).values().filter(|&&n| n > 1).count();
        for c in &data.components {
            designators.record(&c.designator);
            footprints.record(&c.footprint);
            names.record(&c.name);
            values.record(&c.value);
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
        if data.unavailable.is_none() {
            missing_primitives += 1;
        }
        for kind in data.document.kind.primitives() {
            let scan = inventory.entry(kind).or_default();
            match &data.unavailable {
                None => scan.not_collected += 1,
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
        "仅覆盖已授权且符合筛选条件的图纸。各图纸读取时间可能不同，后续修改不会自动同步。",
        "网络数为已取得的不同非空名称数。不能据同名推断跨页连通，也不能据缺失网络名判定断路。",
        "位号重复按单张图纸统计。未区分器件分部、虚拟器件和装配排除项。封装字段非空不代表匹配正确。",
    ];
    if pages
        .iter()
        .any(|p| p.data.document.kind == DocumentKind::Pcb)
    {
        limitations.push("PCB 引脚行表示焊盘。图元数据不能代替布线连通性检查或设计规则检查。");
    }
    if unverified != 0 {
        limitations.push("部分图纸未核实读取前后的器件 ID 集合。已复核也只能说明 ID 集合一致。");
    }
    if missing_primitives != 0 {
        limitations.push("部分图纸没有图元清单。未读取相关类别，不能据此认定图元数量为零。");
    }
    let single = (pages.len() == 1).then(|| &pages[0]);
    json!({
        "snapshot_id":id,
        "captured_at":single.map_or(captured_at, |p| p.captured_at),
        "scope":if single.is_some() { "document_snapshot" } else { "document_set" },
        "project":pages.first().map(|p|&p.data.project),
        "document":single.map(|p|&p.data.document),
        "documents":documents,
        "coverage":{
            "components":designators.present+designators.empty+designators.unknown, "pins":pins,
            "components_without_pins":unknown_pins+empty_pins,
            "components_with_unknown_pins":unknown_pins,
            "components_with_empty_pins":empty_pins,
            "nets":nets.len(), "net_fields":net_fields,
            "footprints":footprints, "designators":designators, "names":names, "values":values,
            "repeated_designators":repeats, "objects":objects, "object_kinds":kinds,
            "object_net_fields":object_net_fields, "primitive_coverage":inventory,
            "unverified_documents":unverified,"documents_without_inventory":missing_primitives
        },
        "limitations":limitations
    })
}
