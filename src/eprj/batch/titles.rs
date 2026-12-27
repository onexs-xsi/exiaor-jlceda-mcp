//! Only the unambiguous folder layout where the profile, page META and stem agree.
use super::{Problem, Project, Value};
use crate::{
    eprj::log::{Record, Status},
    outputs::local::valid_name,
};
use std::collections::{BTreeMap, BTreeSet};
use unicode_normalization::{UnicodeNormalization, is_nfc};

pub(super) const UNSUPPORTED: Problem = Problem {
    code: "unsupported_page_rename",
    message: "只支持标题、父图和源文件名一致的独立图页。请核对 profile.sheets、图页 DOCHEAD 和 META、来源及默认图页设置。未知的图页元数据不能自动改名。",
};
const NAME: Problem = Problem {
    code: "invalid_page_title",
    message: "请给出准确旧标题和可用作文件名的 NFC 新标题。不能只改大小写，或与同图原名、其他新名及已有文件规范化后重名。",
};

pub(super) struct Rename {
    pub title: String,
    pub file: String,
}

fn valid(title: &str) -> bool {
    if title.encode_utf16().take(250).count() > 249
        || !is_nfc(title)
        || title.trim() != title
        || !valid_name(title)
    {
        return false;
    }
    let folded = title.nfkc().collect::<String>();
    folded.trim() == folded && valid_name(&folded)
}

fn alias(a: &str, b: &str) -> bool {
    let a = a.nfkc().collect::<String>();
    let b = b.nfkc().collect::<String>();
    a.to_uppercase() == b.to_uppercase() || a.to_lowercase() == b.to_lowercase()
}

fn known(value: &Value, fields: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|m| m.keys().all(|k| fields.contains(&k.as_str())))
}

// A non-empty defaultSheet may be keyed by a title or a path. Never rewrite
// such references by guessing, even when a value resembles a document UUID.
pub(super) fn check_index(p: &Project) -> Result<(), Problem> {
    let index = p.source.files[0].raw.trim_start_matches('\u{feff}');
    let index = crate::json_input::parse(index.as_bytes()).ok_or(UNSUPPORTED)?;
    if index
        .get("config")
        .is_some_and(|cfg| !cfg.is_object() || cfg.get("defaultSheet").is_some_and(|v| v != ""))
    {
        return Err(UNSUPPORTED);
    }
    Ok(())
}

impl Rename {
    pub(super) fn resolve(
        p: &Project,
        row: &Record,
        schematic: &str,
        old: &str,
        new: &str,
        pending: &BTreeMap<String, Self>,
    ) -> Result<Self, Problem> {
        if !valid(old) || !valid(new) || row.data["title"] != old {
            return Err(NAME);
        }
        let parent = p.log.docs.get(schematic).ok_or(UNSUPPORTED)?;
        let folder = parent
            .title
            .as_deref()
            .filter(|name| valid(name))
            .ok_or(UNSUPPORTED)?;
        let prefix = format!("sch/{folder}/");
        let file = format!("{prefix}{new}.esch2");
        if row.file != format!("{prefix}{old}.esch2")
            || parent.files.len() != 1
            || !parent
                .files
                .iter()
                .any(|f| f.starts_with(&prefix) && f.ends_with(".ecfg"))
            || p.log
                .docs
                .values()
                .any(|d| d.files.contains(&row.file) && d.files.len() != 1)
            || p.profile.iter().any(|r| match r["section"].as_str() {
                Some("sheets") => {
                    r["id"] != row.document_id && r["fields"]["uuid"] == row.document_id
                }
                Some("schematics") => {
                    r["id"] != schematic
                        && (r["fields"]["uuid"] == schematic
                            || r["fields"]["name"]
                                .as_str()
                                .is_some_and(|s| alias(s, folder)))
                }
                _ => false,
            })
        {
            return Err(UNSUPPORTED);
        }
        let mut upper = BTreeSet::new();
        let mut lower = BTreeSet::new();
        for sibling in p
            .profile
            .iter()
            .filter(|r| r["section"] == "sheets" && r["fields"]["schematic_uuid"] == schematic)
        {
            let title = sibling["fields"]["title"]
                .as_str()
                .filter(|s| valid(s))
                .ok_or(NAME)?;
            let folded = title.nfkc().collect::<String>();
            if !upper.insert(folded.to_uppercase())
                || !lower.insert(folded.to_lowercase())
                || alias(title, new)
            {
                return Err(NAME);
            }
        }
        if p.source
            .files
            .iter()
            .any(|s| alias(&file, &s.file) || (s.file != row.file && alias(&row.file, &s.file)))
            || pending.values().any(|name| alias(&file, &name.file))
        {
            return Err(NAME);
        }
        let fields = p
            .profile
            .iter()
            .find(|r| r["section"] == "sheets" && r["id"] == row.document_id)
            .map(|r| &r["fields"])
            .ok_or(UNSUPPORTED)?;
        if !known(
            fields,
            &[
                "uuid",
                "title",
                "schematic_uuid",
                "source",
                "zIndex",
                "version",
                "updateTime",
                "locked",
                "groupId",
            ],
        ) || !known(&row.header, &["type", "id", "ticket"])
            || fields.get("version").is_some_and(|v| !v.is_string())
            || fields.get("updateTime").is_some_and(|v| !v.is_u64())
            || row.header.get("id").is_some_and(|id| id != "META")
            || !known(
                &row.data,
                &[
                    "title",
                    "schematic",
                    "zIndex",
                    "source",
                    "locked",
                    "groupId",
                ],
            )
            || [fields, &row.data]
                .iter()
                .any(|v| v.get("source").is_some_and(|s| s != ""))
        {
            return Err(UNSUPPORTED);
        }
        for r in p
            .log
            .records
            .iter()
            .filter(|r| r.document_id == row.document_id)
        {
            if (r.status == Status::Header
                && (!known(&r.header, &["type"])
                    || !known(
                        &r.data,
                        &[
                            "docType",
                            "uuid",
                            "client",
                            "version",
                            "updateTime",
                            "editVersion",
                            "user",
                        ],
                    )))
                || (r.status == Status::Duplicate
                    && r.header["type"] == "META"
                    && r.header != row.header)
            {
                return Err(UNSUPPORTED);
            }
        }
        Ok(Self {
            title: new.into(),
            file,
        })
    }
}
