//! Collect page changes first. A title and a rank on the same page share one META revision.
use super::{CONFLICT, Problem, Project, Value, edit, json, next, sheet, titles, unlocked};
use crate::eprj::log::{Record, Status};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

const ORDER: Problem = Problem {
    code: "ambiguous_page_order",
    message: "需要 profile、有效 META 的标题、父图、唯一图页及从 1 开始的页序完全一致。改名支持同图 1 至 64 页，调整页序须指定全部 2 至 64 页。",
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
    if !(1..=64).contains(&order.len())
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
    let mut upper = BTreeSet::new();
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
            || !upper.insert(title.to_uppercase())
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

#[derive(Default)]
pub(super) struct Pages {
    expected: BTreeMap<String, Vec<String>>,
    ranks: BTreeMap<String, usize>,
    names: BTreeMap<String, titles::Rename>,
}

impl Pages {
    pub(super) fn reorder(
        &mut self,
        p: &Project,
        schematic: &str,
        old: &[String],
        new: &[String],
    ) -> Result<(), Problem> {
        if !self.ranks.is_empty() {
            return Err(CONFLICT);
        }
        if old == new
            || old.len() != new.len()
            || !(2..=64).contains(&new.len())
            || old.iter().collect::<BTreeSet<_>>() != new.iter().collect::<BTreeSet<_>>()
        {
            return Err(ORDER);
        }
        check(p, schematic, old)?;
        self.expected.insert(schematic.into(), new.to_vec());
        for (i, id) in new.iter().enumerate() {
            if old[i] != *id {
                self.ranks.insert(id.clone(), i + 1);
            }
        }
        Ok(())
    }

    pub(super) fn rename(
        &mut self,
        p: &Project,
        id: &str,
        old: &str,
        new: &str,
    ) -> Result<Value, Problem> {
        if self.names.contains_key(id) {
            return Err(CONFLICT);
        }
        sheet(p, id)?;
        let row = meta(p, id)?;
        let schematic = row.data["schematic"].as_str().ok_or(ORDER)?;
        if let std::collections::btree_map::Entry::Vacant(slot) =
            self.expected.entry(schematic.to_owned())
        {
            let mut pages: Vec<_> = p
                .profile
                .iter()
                .filter(|r| r["section"] == "sheets" && r["fields"]["schematic_uuid"] == schematic)
                .collect();
            pages.sort_by_key(|r| r["fields"]["zIndex"].as_u64());
            let order = pages
                .into_iter()
                .map(|r| r["id"].as_str().ok_or(ORDER).map(str::to_owned))
                .collect::<Result<Vec<_>, _>>()?;
            check(p, schematic, &order)?;
            slot.insert(order);
        }
        let name = titles::Rename::resolve(p, row, schematic, old, new, &self.names)?;
        let details = json!({"kind":"rename_page","document_id":id,"schematic_id":schematic,
        "old_title":old,"new_title":new,"old_file":row.file,"new_file":name.file});
        self.names.insert(id.to_owned(), name);
        Ok(details)
    }

    pub(super) fn output_file(&self, id: &str) -> Option<&str> {
        self.names.get(id).map(|name| name.file.as_str())
    }

    pub(super) fn verify(&self, p: &Project) -> Result<(), Problem> {
        for (schematic, order) in &self.expected {
            check(p, schematic, order)?;
        }
        for (id, name) in &self.names {
            let row = meta(p, id)?;
            if row.data["title"] != name.title || row.file != name.file {
                return Err(titles::UNSUPPORTED);
            }
        }
        Ok(())
    }

    pub(super) fn stage(&self, p: &mut Project, clock: &mut u64) -> Result<(), Problem> {
        let ids: BTreeSet<_> = self.ranks.keys().chain(self.names.keys()).collect();
        if ids.is_empty() {
            return Ok(());
        }
        if !self.names.is_empty() {
            titles::check_index(p)?;
        }
        let index = &p.source.files[0].raw;
        let json = index.trim_start_matches('\u{feff}');
        let profile = edit::member_range(json, "profile")?;
        let sheets = edit::member_range(&json[profile.clone()], "sheets")?;
        let offset = index.len() - json.len() + profile.start + sheets.start;
        let raw = &index[offset..offset + sheets.len()];
        let mut replacements = vec![];
        for &id in &ids {
            let range = edit::member_range(raw, id)?;
            let mut replace = |key: &str, value: Value| -> Result<(), Problem> {
                let field = edit::member_range(&raw[range.clone()], key)?;
                let start = offset + range.start + field.start;
                replacements.push((start..start + field.len(), value));
                Ok(())
            };
            if let Some(name) = self.names.get(id) {
                replace("title", json!(name.title))?;
            }
            if let Some(rank) = self.ranks.get(id) {
                replace("zIndex", json!(rank))?;
            }
        }
        // Replace right-to-left so a change in digit count cannot shift the next span.
        replacements.sort_unstable_by_key(|(range, _)| std::cmp::Reverse(range.start));
        for (span, value) in replacements {
            p.source.files[0]
                .raw
                .replace_range(span, &value.to_string());
        }
        for id in ids {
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
            let rank = self.ranks.get(id);
            let ticket = next(clock)?;
            if let Some(name) = self.names.get(id) {
                edit::append(
                    &mut file.raw,
                    head,
                    row,
                    ticket,
                    "title",
                    &json!(name.title),
                )?;
                if let Some(rank) = rank {
                    // Update only the newly appended record. The source history
                    // and any differently formatted numbers in the META stay intact.
                    let end = file.raw.trim_end();
                    let line = end.lines().next_back().ok_or(ORDER)?;
                    let (_, tail) = edit::take_json(line)?;
                    let data = tail
                        .trim_start()
                        .strip_prefix("||")
                        .and_then(|s| s.strip_suffix('|'))
                        .ok_or(ORDER)?;
                    let field = edit::member_range(data, "zIndex")?;
                    let start = end.len() - 1 - data.len() + field.start;
                    file.raw
                        .replace_range(start..start + field.len(), &rank.to_string());
                }
                file.file.clone_from(&name.file);
            } else {
                edit::append(
                    &mut file.raw,
                    head,
                    row,
                    ticket,
                    "zIndex",
                    &json!(rank.ok_or(ORDER)?),
                )?;
            }
            if p.source.files.iter().map(|s| s.raw.len()).sum::<usize>() > 64 * 1024 * 1024 {
                return Err(super::source::LIMIT);
            }
        }
        // Snapshot::read sorts by native path with the project index always first.
        if !self.names.is_empty() {
            p.source.files[1..].sort_by(|a, b| Path::new(&a.file).cmp(Path::new(&b.file)));
        }
        Ok(())
    }
}
