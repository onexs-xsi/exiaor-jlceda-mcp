//! Reduce the document log separately from its physical order and original bytes.
use super::source::{LIMIT, Source};
use crate::{catalog::Problem, json_input::Unique};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const BAD_LINE: Problem = Problem {
    code: "invalid_project_record",
    message: "Invalid project record. Require unique JSON object keys in header and data. Check DOCHEAD, type, ID, ticket and separators.",
};
const BAD_DOC: Problem = Problem {
    code: "invalid_project_document",
    message: "A source needs a DOCHEAD with uuid and docType. A UUID cannot identify multiple document types.",
};

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Header,
    Effective,
    Superseded,
    Duplicate,
    Conflict,
    Tombstone,
    DocumentDeleted,
    DocumentConflict,
    DeletionMarker,
}

#[derive(Serialize)]
pub(super) struct Record {
    pub document_id: String,
    pub doc_type: String,
    pub client: Option<String>,
    pub file: String,
    pub line: usize,
    pub header: Value,
    // Added after pagination to keep large embedded resources out of default replies.
    #[serde(skip)]
    pub data: Value,
    pub status: Status,
}

#[derive(Serialize)]
pub(super) struct Document {
    pub id: String,
    pub doc_type: String,
    pub title: Option<String>,
    pub parent_id: Option<String>,
    pub deleted: Option<bool>,
    pub files: BTreeSet<String>,
    pub effective_records: usize,
    pub conflicts: usize,
}

#[derive(Default)]
pub(super) struct Log {
    pub docs: BTreeMap<String, Document>,
    pub records: Vec<Record>,
}

fn parse(line: &str, last: bool) -> Result<(Value, Value), Problem> {
    // Split after parsing the complete header, including any escaped quotes or pipes in its ID.
    let mut stream = serde_json::Deserializer::from_str(line).into_iter::<Unique>();
    let Unique(header) = stream.next().and_then(Result::ok).ok_or(BAD_LINE)?;
    let body = line[stream.byte_offset()..]
        .trim_start()
        .strip_prefix("||")
        .ok_or(BAD_LINE)?
        .trim();
    let data = match body.strip_suffix('|') {
        Some(s) => s.trim_end(),
        None if last => body,
        None => return Err(BAD_LINE),
    };
    let data = if data.is_empty() {
        Value::String(String::new())
    } else {
        serde_json::from_str::<Unique>(data)
            .map_err(|_| BAD_LINE)?
            .0
    };
    Ok((header, data))
}

fn text(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.trim().is_empty())
}

impl Log {
    pub fn read(sources: &[Source]) -> Result<Self, Problem> {
        let mut log = Self::default();
        for source in sources {
            // A schematic without assembly variants may have a zero-byte variant file.
            if source.raw.is_empty() && source.file.to_ascii_lowercase().ends_with(".evar") {
                continue;
            }
            let mut block = None;
            let mut lines = source
                .raw
                .trim_start_matches('\u{feff}')
                .trim_end()
                .lines()
                .enumerate()
                .peekable();
            while let Some((index, line)) = lines.next() {
                if line.trim().is_empty() {
                    continue;
                }
                if log.records.len() >= 250_000 {
                    return Err(LIMIT);
                }
                let (header, data) = parse(line, lines.peek().is_none())?;
                let kind = text(&header["type"]).ok_or(BAD_LINE)?;
                let status = if kind == "DOCHEAD" {
                    let id = text(&data["uuid"]).ok_or(BAD_DOC)?;
                    let doc_type = text(&data["docType"]).ok_or(BAD_DOC)?;
                    let client = text(&data["client"]);
                    if id.len() > 512
                        || doc_type.len() > 128
                        || client.is_some_and(|s| s.len() > 512)
                    {
                        return Err(BAD_DOC);
                    }
                    let doc = log.docs.entry(id.to_owned()).or_insert_with(|| Document {
                        id: id.into(),
                        doc_type: doc_type.into(),
                        title: None,
                        parent_id: None,
                        deleted: Some(false),
                        files: BTreeSet::new(),
                        effective_records: 0,
                        conflicts: 0,
                    });
                    if doc.doc_type != doc_type {
                        return Err(BAD_DOC);
                    }
                    doc.files.insert(source.file.clone());
                    block = Some((
                        id.to_owned(),
                        doc_type.to_owned(),
                        client.map(str::to_owned),
                    ));
                    Status::Header
                } else {
                    if header["ticket"].as_u64().is_none()
                        || header
                            .get("id")
                            .is_some_and(|id| !id.is_string() && !id.is_i64() && !id.is_u64())
                        || (kind == "DELETE_DOC" && !data["isDelete"].is_boolean() && data != "")
                    {
                        return Err(BAD_LINE);
                    }
                    Status::Superseded
                };
                let (document_id, doc_type, client) = block.clone().ok_or(BAD_DOC)?;
                log.records.push(Record {
                    document_id,
                    doc_type,
                    client,
                    file: source.file.clone(),
                    line: index + 1,
                    header,
                    data,
                    status,
                });
            }
            if block.is_none() {
                return Err(BAD_DOC);
            }
        }
        log.resolve();
        Ok(log)
    }

    pub fn effective(&self) -> impl Iterator<Item = &Record> {
        self.records
            .iter()
            .filter(|r| r.status == Status::Effective)
    }

    fn resolve(&mut self) {
        let mut groups = BTreeMap::<_, Vec<usize>>::new();
        for (i, r) in self.records.iter().enumerate() {
            if r.status == Status::Header {
                continue;
            }
            let kind = r.header["type"].as_str().expect("validated type");
            let id = if kind == "DELETE_DOC" {
                String::new()
            } else {
                r.header["id"].to_string()
            };
            groups
                .entry((r.document_id.clone(), kind.to_owned(), id))
                .or_default()
                .push(i);
        }
        for ((uuid, kind, _), mut group) in groups {
            let doc = self.docs.get_mut(&uuid).expect("DOCHEAD");
            let rows = &mut self.records;
            let ticket = |i: &usize| {
                rows[*i].header["ticket"]
                    .as_u64()
                    .expect("validated ticket")
            };
            let newest = group.iter().map(ticket).max().expect("nonempty history");
            group.retain(|i| ticket(i) == newest);
            // With incomplete client metadata, never guess a winner between differing values.
            if group.iter().all(|&i| rows[i].client.is_some()) {
                let client = group
                    .iter()
                    .map(|&i| &rows[i].client)
                    .min()
                    .expect("client");
                group.retain(|&i| &rows[i].client == client);
            }
            let winner = group[0];
            if group.iter().any(|&i| rows[i].data != rows[winner].data) {
                doc.conflicts += 1;
                if kind == "DELETE_DOC" {
                    doc.deleted = None;
                }
                for i in group {
                    rows[i].status = Status::Conflict;
                }
                continue;
            }
            for &i in &group[1..] {
                rows[i].status = Status::Duplicate;
            }
            let row = &mut rows[winner];
            row.status = if kind == "DELETE_DOC" {
                doc.deleted = Some(row.data["isDelete"].as_bool().unwrap_or(false));
                Status::DeletionMarker
            } else if row.data == "" {
                Status::Tombstone
            } else {
                Status::Effective
            };
        }
        for row in &mut self.records {
            if row.status != Status::Effective {
                continue;
            }
            let doc = self.docs.get_mut(&row.document_id).expect("DOCHEAD");
            match doc.deleted {
                Some(true) => row.status = Status::DocumentDeleted,
                None => row.status = Status::DocumentConflict,
                Some(false) => {
                    doc.effective_records += 1;
                    if row.header["type"] == "META" && row.doc_type != "BLOB" {
                        doc.title = text(&row.data["title"])
                            .or_else(|| text(&row.data["name"]))
                            .map(str::to_owned);
                        doc.parent_id = ["schematic", "simSchematic", "board", "schematicId"]
                            .iter()
                            .find_map(|&key| text(&row.data[key]))
                            .map(str::to_owned);
                    }
                }
            }
        }
    }
}
