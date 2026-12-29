//! Bounded evidence rows for the approved selection.
use super::*;

pub(super) fn render(
    pages: &[Page],
    captured_at: u64,
    id: &str,
    paging: &Paging,
    search: Option<&Search>,
) -> Value {
    let mut result = describe(pages, captured_at, id);
    let mut rows = Rows::new(paging);
    if let Some(search) = search {
        let filter = Filter {
            needle: search.query.trim().to_lowercase(),
            field: search.field,
            exact: search.exact,
        };
        for page in pages {
            for c in &page.data.components {
                c.search(page, &filter, &mut rows);
            }
            for o in page.data.objects.iter().flatten() {
                o.search(page, &filter, &mut rows);
            }
        }
    } else {
        for page in pages {
            let counts = coverage::designator_counts(&page.data);
            for c in &page.data.components {
                c.assess(page, &counts, &mut rows);
            }
            assess_inventory(page, &mut rows);
        }
    }
    rows.finish(&mut result);
    result
}

struct Filter {
    needle: String,
    field: Field,
    exact: bool,
}

impl Filter {
    fn accepts(&self, field: Field) -> bool {
        self.field == Field::All || self.field == field
    }

    fn matches(&self, field: Field, value: Option<&str>) -> bool {
        self.accepts(field)
            && value.is_some_and(|v| {
                let value = v.trim().to_lowercase();
                if self.exact {
                    value == self.needle
                } else {
                    value.contains(&self.needle)
                }
            })
    }
}

impl ObjectKind {
    fn label(self) -> &'static str {
        match self {
            Self::Wire => "wire",
            Self::Netflag => "netflag",
            Self::Netport => "netport",
            Self::Netlabel => "netlabel",
            Self::Line => "line",
            Self::Arc => "arc",
            Self::Via => "via",
            Self::Pour => "pour",
        }
    }
}

impl Object {
    fn row(&self) -> Value {
        json!({"target":"object","object_kind":self.kind,"id":self.id,"net":self.net,"layer":self.layer})
    }

    fn search(&self, page: &Page, filter: &Filter, rows: &mut Rows<'_>) {
        let mut matched = Vec::new();
        if filter.matches(Field::Id, Some(&self.id)) {
            matched.push("id");
        }
        if filter.matches(Field::Kind, Some(self.kind.label())) {
            matched.push("kind");
        }
        if filter.matches(Field::Net, self.net.as_deref()) {
            matched.push("net");
        }
        if filter.accepts(Field::Layer)
            && self
                .layer
                .is_some_and(|v| filter.matches(Field::Layer, Some(&v.to_string())))
        {
            matched.push("layer");
        }
        if !matched.is_empty() {
            rows.sourced(page, || {
                let mut row = self.row();
                row["matched"] = json!(matched);
                row
            });
        }
    }
}

impl Component {
    fn search(&self, page: &Page, filter: &Filter, rows: &mut Rows<'_>) {
        let fields = [
            (Field::Id, "id", Some(self.id.as_str())),
            (Field::Designator, "designator", self.designator.as_deref()),
            (Field::Name, "name", self.name.as_deref()),
            (Field::Value, "value", self.value.as_deref()),
            (Field::Footprint, "footprint", self.footprint.as_deref()),
        ];
        let matched: Vec<_> = fields
            .into_iter()
            .filter_map(|(field, key, value)| filter.matches(field, value).then_some(key))
            .collect();
        let row = |target: &str, matched: &[&str]| {
            json!({
                "target":target,"id":self.id, "designator":self.designator, "name":self.name,
                "value":self.value, "footprint":self.footprint, "matched":matched,
                "pin_count":self.pins.as_ref().map(Vec::len)
            })
        };
        if !matched.is_empty() {
            rows.sourced(page, || row("component", &matched));
        }
        let by_id = filter.accepts(Field::Id) && self.id.to_lowercase() == filter.needle;
        let by_ref = filter.accepts(Field::Designator)
            && self.key().as_deref() == Some(filter.needle.as_str());
        if !by_id && !by_ref && !filter.accepts(Field::Pin) && !filter.accepts(Field::Net) {
            return;
        }
        for pin in self.pins.iter().flatten() {
            let mut hit = Vec::new();
            if by_id {
                hit.push("id");
            }
            if by_ref {
                hit.push("designator");
            }
            if filter.matches(Field::Pin, Some(&pin.number)) {
                hit.push("pin.number");
            }
            if filter.matches(Field::Net, pin.net.as_deref()) {
                hit.push("pin.net");
            }
            if !hit.is_empty() {
                rows.sourced(page, || {
                    let mut result = row("pin", &hit);
                    result["pin"] = json!(pin);
                    result
                });
            }
        }
    }

    fn assess(&self, page: &Page, counts: &Occurrences, rows: &mut Rows<'_>) {
        let mut finding = |issue: &str, level: &str, message: &str, count: Option<usize>| {
            rows.sourced(page,|| {
                json!({
                    "target":"component", "id":self.id, "designator":self.designator, "footprint":self.footprint,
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

fn assess_inventory(page: &Page, rows: &mut Rows<'_>) {
    let data = &page.data;
    if data.component_check != Some(ComponentCheck::Stable)
        && (data.component_check.is_some() || data.objects.is_some())
    {
        rows.sourced(page,||json!({
            "id":data.document.id, "target":"document", "level":"unknown",
            "issue":"component_check_unverified","message":"未能复核读取前后的器件 ID 集合，数量与位号仅供参考。"
        }));
    }
    for kind in data.unavailable.iter().flatten() {
        rows.sourced(page, || {
            json!({
                "id":data.document.id, "target":"document", "object_kind":kind, "level":"unknown",
                "issue":"object_kind_unavailable","message":"这一类图元无法完整读取，数量未知。"
            })
        });
    }
    for o in data.objects.iter().flatten() {
        if matches!(
            o.kind,
            ObjectKind::Netlabel | ObjectKind::Netflag | ObjectKind::Netport
        ) && o.net.as_deref().is_some_and(|net| net.trim().is_empty())
        {
            rows.sourced(page, || {
                let mut row = o.row();
                row["level"] = json!("review");
                row["issue"] = json!("object_net_empty");
                row["message"] =
                    json!("图元的网络名字段为空，请核对原图标注。不能据此判断引脚断路。");
                row
            });
        }
    }
}
