//! Show narrowly selected values without returning arbitrary record payloads.
use super::{Item, Key, Project, Record, Value, evidence, json};

pub(super) struct Spec {
    category: &'static str,
    fields: &'static [&'static str],
    unit: Option<&'static str>,
}

pub(super) fn spec(key: &Key) -> Option<Spec> {
    let (category, fields): (_, &'static [&'static str]) = match (key.doc_type, key.record_type) {
        ("SCH_PAGE", "META") => ("page_meta", &["title", "schematic", "zIndex"]),
        ("SCH_PAGE", "TEXT") => ("page_text", &["value", "x", "y", "rotation", "fontSize"]),
        ("SCH_PAGE", "ATTR") => (
            "attribute",
            &["parentId", "key", "value", "x", "y", "rotation"],
        ),
        ("SCH_PAGE", "WIRE") => ("wire", &["dots", "zIndex", "locked"]),
        ("SCH_PAGE", "LINE") => (
            "schematic_line",
            &["lineGroup", "startX", "startY", "endX", "endY"],
        ),
        ("PCB", "LINE") => (
            "pcb_line",
            &[
                "layerId", "netName", "startX", "startY", "endX", "endY", "width", "locked",
            ],
        ),
        ("PCB", "VIA") => (
            "pcb_via",
            &[
                "netName",
                "viaType",
                "centerX",
                "centerY",
                "viaDiameter",
                "holeDiameter",
                "locked",
            ],
        ),
        ("PCB", "STRING") => (
            "pcb_string",
            &[
                "layerId", "text", "x", "y", "angle", "fontSize", "mirror", "locked",
            ],
        ),
        _ => return None,
    };
    let unit = match category {
        "page_meta" | "wire" => None,
        _ if key.doc_type == "PCB" => Some("mil"),
        _ => Some("10 mil"),
    };
    Some(Spec {
        category,
        fields,
        unit,
    })
}

fn text(s: &str) -> bool {
    if s.len() > 512 || s.chars().any(char::is_control) {
        return false;
    }
    let s = s.trim().to_ascii_lowercase();
    !s.contains(['\\', '/'])
        && !s.contains("data:")
        && !s.contains("base64,")
        && !s.starts_with("file:")
        && !s.starts_with("mailto:")
        && !s.starts_with("javascript:")
}

fn label(v: &Value) -> bool {
    v.as_str().is_some_and(text)
}

fn identifier(v: &Value) -> bool {
    v.is_i64() || v.is_u64() || label(v)
}

fn allowed(r: &Record, field: &str, v: &Value) -> bool {
    if r.header["type"] == "ATTR" && matches!(field, "key" | "value") {
        return matches!(
            r.data["key"].as_str(),
            Some(
                "Designator"
                    | "Name"
                    | "Value"
                    | "NET"
                    | "Manufacturer"
                    | "Manufacturer Part"
                    | "Supplier"
                    | "Supplier Part"
                    | "Symbol"
                    | "Device"
                    | "Footprint"
                    | "Add into BOM"
                    | "Convert to PCB"
            )
        ) && (label(v) || v.is_boolean() || v.is_number());
    }
    match field {
        "dots" => false,
        "parentId" | "lineGroup" | "schematic" => identifier(v),
        "title" | "text" | "value" | "netName" | "viaType" => label(v),
        "locked" | "mirror" => v.is_boolean() || v == 0 || v == 1,
        _ => v.is_number(),
    }
}

fn profile_status(p: &Project, r: &Record) -> &'static str {
    if p.log.docs[&r.document_id].conflicts != 0
        || p.log
            .effective()
            .filter(|m| m.document_id == r.document_id && m.header["type"] == "META")
            .nth(1)
            .is_some()
    {
        return "ambiguous";
    }
    let Some(row) = p
        .profile
        .iter()
        .find(|v| v["section"] == "sheets" && v["id"] == r.document_id)
    else {
        return "missing";
    };
    let fields = &row["fields"];
    if fields["uuid"] == r.document_id
        && r.data["title"]
            .as_str()
            .is_some_and(|t| !t.trim().is_empty())
        && r.data["schematic"]
            .as_str()
            .is_some_and(|s| !s.trim().is_empty())
        && r.data["zIndex"].as_u64().is_some_and(|i| i > 0)
        && fields["title"] == r.data["title"]
        && fields["zIndex"] == r.data["zIndex"]
        && fields["schematic_uuid"] == r.data["schematic"]
    {
        "consistent"
    } else {
        "inconsistent"
    }
}

fn record<'a>(item: Option<&Item<'a>>) -> Option<&'a Record> {
    match item {
        Some(Item::Record(r)) => Some(*r),
        _ => None,
    }
}

impl Spec {
    fn side(&self, p: &Project, r: &Record) -> Value {
        let mut result = evidence(r);
        let mut fields = json!({});
        let mut omitted = vec![];
        let mut selected = 0;
        for &field in self.fields {
            if let Some(v) = r.data.get(field) {
                selected += 1;
                if allowed(r, field, v) {
                    fields[field] = v.clone();
                } else {
                    omitted.push(field);
                }
            }
        }
        result["fields"] = fields;
        result["omitted_fields"] = json!(omitted);
        result["other_field_count"] = json!(r.data.as_object().map(|m| m.len() - selected));
        result["document_conflicts"] = json!(p.log.docs[&r.document_id].conflicts);
        if self.category == "page_meta" {
            result["profile_status"] = json!(profile_status(p, r));
        }
        result
    }

    pub(super) fn row(
        self,
        key: &Key,
        a: Option<&Item>,
        b: Option<&Item>,
        first: &Project,
        second: &Project,
    ) -> Value {
        let (left, right) = (record(a), record(b));
        let change = match (left, right) {
            (None, _) => "added",
            (_, None) => "removed",
            _ => "modified",
        };
        let before = left.and_then(|r| r.data.as_object());
        let after = right.and_then(|r| r.data.as_object());
        let changed: Vec<_> = self
            .fields
            .iter()
            .copied()
            .filter(|&k| before.and_then(|m| m.get(k)) != after.and_then(|m| m.get(k)))
            .collect();
        // Unknown names can themselves contain data. Count each difference once.
        let other = before
            .into_iter()
            .flatten()
            .filter(|(k, v)| {
                !self.fields.contains(&k.as_str()) && after.and_then(|m| m.get(*k)) != Some(*v)
            })
            .count()
            + after
                .into_iter()
                .flatten()
                .filter(|(k, _)| {
                    !self.fields.contains(&k.as_str()) && before.is_none_or(|m| !m.contains_key(*k))
                })
                .count();
        let id = &left.or(right).expect("at least one side").header["id"];
        let comparable =
            left.is_none_or(|r| r.data.is_object()) && right.is_none_or(|r| r.data.is_object());
        json!({
            "change":change,"category":self.category,"coordinate_unit":self.unit,
            "document_id":text(key.document_id).then_some(key.document_id),
            "doc_type":key.doc_type,"record_type":key.record_type,
            "record_id":identifier(id).then_some(id),"record_id_omitted":!id.is_null()&&!identifier(id),
            "before":left.map(|r|self.side(first,r)),"after":right.map(|r|self.side(second,r)),
            "changed_fields":changed,"other_changed_fields":comparable.then_some(other)
        })
    }
}

pub(super) fn scope(page: &mut Value) {
    for side in ["before", "after"] {
        if !label(&page[side]["name"]) {
            page[side]["name"] = Value::Null;
        }
    }
    page["scope"] = json!(
        "仅比较有效图元的指定字段。角度为度，线宽、孔径与坐标同单位。未列出的字段和冲突请查 records、profile 及 conflicts。记录变化不能证明编辑操作、实际连通或制造条件。"
    );
}
