//! Reorder only when the live sheet META and the independent profile agree on a complete 1..N order.
use super::{Problem, Project, edit, json, next, sheet, unlocked};
use crate::eprj::log::{Record, Status};
use std::collections::BTreeSet;

const ORDER: Problem = Problem {
    code: "ambiguous_page_order",
    message: "请提供同一原理图全部 2 至 64 个图页的原顺序和新排列。需要 profile、有效 META 的标题、父图、唯一图页及从 1 开始的页序完全一致。",
};

fn meta<'a>(project: &'a Project, id: &str) -> Result<&'a Record, Problem> {
    let mut rows = project
        .log
        .effective()
        .filter(|r| r.document_id == id && r.header["type"] == "META");
    let row = rows.next().ok_or(ORDER)?;
    if rows.next().is_some() || !unlocked(&row.data) {
        return Err(ORDER);
    }
    Ok(row)
}

pub(super) fn check(p: &Project, schematic: &str, order: &[String]) -> Result<(), Problem> {
    let expected: BTreeSet<_> = order.iter().map(String::as_str).collect();
    if !(2..=64).contains(&order.len())
        || expected.len() != order.len()
        || !p
            .log
            .docs
            .get(schematic)
            .is_some_and(|d| d.doc_type == "SCH" && d.deleted == Some(false))
    {
        return Err(ORDER);
    }
    let parent = meta(p, schematic)?;
    let profile = p
        .profile
        .iter()
        .find(|row| row["section"] == "schematics" && row["id"] == schematic)
        .map(|row| &row["fields"])
        .ok_or(ORDER)?;
    if profile["uuid"] != schematic
        || !profile["name"].is_string()
        || profile["name"] != parent.data["title"]
        || !unlocked(profile)
    {
        return Err(ORDER);
    }
    let actual: BTreeSet<_> = p
        .log
        .docs
        .values()
        .filter(|d| {
            d.doc_type == "SCH_PAGE"
                && d.deleted == Some(false)
                && d.parent_id.as_deref() == Some(schematic)
        })
        .map(|d| d.id.as_str())
        .collect();
    let declared: BTreeSet<_> = p
        .profile
        .iter()
        .filter(|r| r["section"] == "sheets" && r["fields"]["schematic_uuid"] == schematic)
        .filter_map(|r| r["id"].as_str())
        .collect();
    if actual != expected || declared != expected {
        return Err(ORDER);
    }
    let mut titles = BTreeSet::new();
    for (i, id) in order.iter().enumerate() {
        sheet(p, id)?;
        let page = meta(p, id)?;
        let item = p
            .profile
            .iter()
            .find(|r| r["section"] == "sheets" && r["id"] == *id)
            .map(|r| &r["fields"])
            .ok_or(ORDER)?;
        let title = page.data["title"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .ok_or(ORDER)?;
        if !titles.insert(title.to_lowercase())
            || item["uuid"] != *id
            || item["title"] != title
            || page.data["schematic"] != schematic
            || page.data["zIndex"] != i + 1
            || item["zIndex"] != i + 1
            || !unlocked(item)
        {
            return Err(ORDER);
        }
    }
    Ok(())
}

pub(super) fn stage(
    p: &mut Project,
    schematic: &str,
    old: &[String],
    new: &[String],
    clock: &mut u64,
) -> Result<(), Problem> {
    if old == new
        || old.len() != new.len()
        || !(2..=64).contains(&new.len())
        || old.iter().collect::<BTreeSet<_>>() != new.iter().collect::<BTreeSet<_>>()
    {
        return Err(ORDER);
    }
    check(p, schematic, old)?;
    let index = &p.source.files[0].raw;
    let json = index.trim_start_matches('\u{feff}');
    let profile = edit::member_range(json, "profile")?;
    let sheets = edit::member_range(&json[profile.clone()], "sheets")?;
    let offset = index.len() - json.len() + profile.start + sheets.start;
    let raw = &index[offset..offset + sheets.len()];
    let mut replacements = vec![];
    for (i, id) in new.iter().enumerate() {
        if old[i] == *id {
            continue;
        }
        let range = edit::member_range(raw, id)?;
        let field = edit::member_range(&raw[range.clone()], "zIndex")?;
        let start = offset + range.start + field.start;
        replacements.push((start..start + field.len(), i + 1));
    }
    // Replace right-to-left so a change in digit count cannot shift the next span.
    replacements.sort_unstable_by_key(|(range, _)| std::cmp::Reverse(range.start));
    for (span, rank) in replacements {
        p.source.files[0].raw.replace_range(span, &rank.to_string());
    }
    for (i, id) in new.iter().enumerate() {
        if old[i] == *id {
            continue;
        }
        let row = p
            .log
            .effective()
            .find(|r| r.document_id == *id && r.header["type"] == "META")
            .ok_or(ORDER)?;
        let head = p
            .log
            .records
            .iter()
            .rfind(|h| h.status == Status::Header && h.file == row.file && h.line < row.line)
            .ok_or(ORDER)?;
        let file = p
            .source
            .files
            .iter_mut()
            .find(|f| f.file == row.file)
            .ok_or(ORDER)?;
        edit::append(
            &mut file.raw,
            head,
            row,
            next(clock)?,
            "zIndex",
            &json!(i + 1),
        )?;
    }
    Ok(())
}
