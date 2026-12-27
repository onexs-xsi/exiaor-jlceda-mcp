use super::{
    Change, Problem, Project, Request, Serialize, TARGET, UNSUPPORTED, Value, connections::Report,
    edit, json, sha256,
};
use crate::{eprj::log::Record, json_input::Unique};

#[derive(Serialize)]
pub(in crate::eprj) struct Patch {
    pub file: String,
    pub wire_id: String,
    line_id: String,
    attribute_id: String,
    start: Value,
    end: Value,
    old_net: Option<String>,
    new_net: Option<String>,
    first_ticket: u64,
    pub appended_records: usize,
    #[serde(skip)]
    rows: Vec<String>,
}

fn record(kind: &str, id: &str, clock: u64, body: Value) -> String {
    let header = json!({"type":kind,"id":id,"ticket":clock});
    format!("{header}||{body}|")
}

fn exact_id(row: &Record) -> Result<&str, Problem> {
    row.header["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 512)
        .ok_or(TARGET)
}

fn unlocked(row: &Record) -> bool {
    let data = &row.data;
    data.is_object()
        && (data["locked"].is_null() || data["locked"] == false || data["locked"] == 0)
        && (data["groupId"].is_null() || data["groupId"] == "" || data["groupId"] == 0)
}

// Unrecognized maps may be keyed by primitive IDs, even inside arrays.
fn mentions(v: &Value, ids: &[&str]) -> bool {
    match v {
        Value::String(s) => ids.contains(&s.as_str()),
        Value::Array(a) => a.iter().any(|v| mentions(v, ids)),
        Value::Object(o) => o
            .iter()
            .any(|(k, v)| ids.contains(&k.as_str()) || mentions(v, ids)),
        _ => false,
    }
}

fn references(row: &Record, ids: &[&str]) -> bool {
    // Header field names and record types are structural. An opaque composite
    // ID, on the other hand, can embed a reference to another primitive.
    if let Some(id) = row.header["id"].as_str()
        && id.trim_start().starts_with(['[', '{'])
        && serde_json::from_str::<Unique>(id)
            .ok()
            .is_none_or(|value| mentions(&value.0, ids))
    {
        return true;
    }
    if row.header.as_object().is_none_or(|h| {
        h.iter()
            .any(|(key, value)| !matches!(key.as_str(), "type" | "ticket") && mentions(value, ids))
    }) {
        return true;
    }
    let kind = row.header["type"].as_str().unwrap_or_default();
    let Some(fields) = row.data.as_object() else {
        return mentions(&row.data, ids);
    };
    if !matches!(
        kind,
        "META" | "TEXT" | "ATTR" | "WIRE" | "LINE" | "COMPONENT"
    ) {
        return mentions(&row.data, ids);
    }
    fields.iter().any(|(key, value)| {
        // Only exempt direct literal strings. Nested objects and attributes
        // with unknown meanings still require conservative reference checks.
        let literal = match (kind, key.as_str()) {
            ("TEXT", "value" | "fontFamily") | ("META", "title" | "name") | ("ATTR", "key") => true,
            ("ATTR", "value") => matches!(
                row.data["key"].as_str(),
                Some("NET" | "Designator" | "Name" | "Value")
            ),
            _ => false,
        };
        !(literal && value.is_string()) && mentions(value, ids)
    })
}

fn revise(raw: &str, row: &Record, ticket: u64, value: Option<&str>) -> Result<String, Problem> {
    let line = raw.lines().nth(row.line - 1).ok_or(UNSUPPORTED)?;
    let (_, rest) = edit::take_json(line)?;
    let outer = edit::replace_member(&line[..line.len() - rest.len()], "ticket", &json!(ticket))?;
    let body = rest
        .trim_start()
        .strip_prefix("||")
        .ok_or(UNSUPPORTED)?
        .trim();
    let body = body.strip_suffix('|').unwrap_or(body);
    let data = match value {
        Some(s) => edit::replace_member(body, "value", &json!(s))?,
        None => String::new(),
    };
    Ok(format!("{outer}||{data}|"))
}

impl Patch {
    pub fn build(req: &Request, p: &Project) -> Result<Self, Problem> {
        let clock = p
            .log
            .records
            .iter()
            .filter_map(|r| r.header["ticket"].as_u64())
            .max()
            .unwrap_or(0);
        Self::at(req, p, clock, 0)
    }

    pub fn at(
        req: &Request,
        p: &Project,
        clock: u64,
        previous_additions: u32,
    ) -> Result<Self, Problem> {
        let doc = p
            .log
            .docs
            .get(&req.document_id)
            .filter(|d| d.doc_type == "SCH_PAGE" && d.deleted == Some(false) && d.files.len() == 1)
            .ok_or(UNSUPPORTED)?;
        let file = doc.files.first().ok_or(UNSUPPORTED)?.clone();
        let raw = &p
            .source
            .files
            .iter()
            .find(|f| f.file == file)
            .ok_or(UNSUPPORTED)?
            .raw;
        if !file.to_ascii_lowercase().ends_with(".esch2")
            || p.log
                .records
                .iter()
                .rfind(|r| r.file == file)
                .is_none_or(|r| r.document_id != doc.id)
        {
            return Err(UNSUPPORTED);
        }
        if clock > 9_007_199_254_740_988 {
            return Err(UNSUPPORTED);
        }
        let rows: Vec<_> = p
            .log
            .effective()
            .filter(|r| r.document_id == doc.id)
            .collect();
        match &req.change {
            Change::Add { start, end, net } => {
                let fresh = |kind: &str| {
                    let seed = json!(["wire", kind, p.source.sha256, req.document_id, req.change]);
                    let id = sha256(seed.to_string().as_bytes())[..16].to_owned();
                    if p.log.docs.contains_key(&id)
                        || p.log.records.iter().any(|r| r.header["id"] == id)
                    {
                        return Err(UNSUPPORTED);
                    }
                    Ok(id)
                };
                let wire_id = fresh("WIRE")?;
                let line_id = fresh("LINE")?;
                let attribute_id = fresh("ATTR")?;
                if wire_id == line_id || line_id == attribute_id || wire_id == attribute_id {
                    return Err(UNSUPPORTED);
                }
                let max = rows
                    .iter()
                    .filter_map(|r| r.data["zIndex"].as_f64())
                    .fold(0.0, f64::max);
                if max + f64::from(previous_additions) >= i32::MAX as f64 {
                    return Err(UNSUPPORTED);
                }
                let z = max.floor() as i64 + i64::from(previous_additions) + 1;
                let appended = vec![
                    record("WIRE", &wire_id, clock + 1, json!({"zIndex":z})),
                    record(
                        "LINE",
                        &line_id,
                        clock + 2,
                        json!({"lineGroup":wire_id,"startX":start[0],"startY":start[1],
                        "endX":end[0],"endY":end[1],"strokeColor":null,"strokeStyle":null,"strokeWidth":null,"fillColor":null,"fillStyle":null}),
                    ),
                    record(
                        "ATTR",
                        &attribute_id,
                        clock + 3,
                        json!({"key":"NET","value":net,"parentId":wire_id,
                        "keyVisible":false,"valueVisible":true,"rotation":0,"x":start[0],"y":start[1],"zIndex":z,
                        "align":null,"color":null,"fillColor":null,"fontFamily":null,"fontSize":null,"fontWeight":null,
                        "italic":null,"underline":null,"strikeout":null}),
                    ),
                ];
                Ok(Self {
                    file,
                    wire_id,
                    line_id,
                    attribute_id,
                    start: json!(start),
                    end: json!(end),
                    old_net: None,
                    new_net: Some(net.clone()),
                    first_ticket: clock + 1,
                    appended_records: 3,
                    rows: appended,
                })
            }
            Change::Rename {
                wire_id, old_net, ..
            }
            | Change::Remove { wire_id, old_net } => {
                let wire = rows
                    .iter()
                    .copied()
                    .find(|r| r.header["type"] == "WIRE" && r.header["id"] == *wire_id)
                    .ok_or(TARGET)?;
                let lines: Vec<_> = rows
                    .iter()
                    .copied()
                    .filter(|r| r.header["type"] == "LINE" && r.data["lineGroup"] == *wire_id)
                    .collect();
                let attrs: Vec<_> = rows
                    .iter()
                    .copied()
                    .filter(|r| {
                        r.header["type"] == "ATTR"
                            && r.data["parentId"] == *wire_id
                            && r.data["key"] == "NET"
                    })
                    .collect();
                let ([line], [attr]) = (lines.as_slice(), attrs.as_slice()) else {
                    return Err(UNSUPPORTED);
                };
                if attr.data["value"] != *old_net {
                    return Err(TARGET);
                }
                if !unlocked(wire)
                    || !unlocked(line)
                    || !unlocked(attr)
                    || wire.data.get("dots").is_some()
                {
                    return Err(UNSUPPORTED);
                }
                let line_id = exact_id(line)?;
                let attribute_id = exact_id(attr)?;
                if wire_id == line_id || line_id == attribute_id || wire_id == attribute_id {
                    return Err(UNSUPPORTED);
                }
                let start = json!([line.data["startX"], line.data["startY"]]);
                let end = json!([line.data["endX"], line.data["endY"]]);
                let (new_net, appended) = if let Change::Rename { new_net, .. } = &req.change {
                    (
                        Some(new_net.clone()),
                        vec![revise(raw, attr, clock + 1, Some(new_net))?],
                    )
                } else {
                    let ids = [wire_id.as_str(), line_id, attribute_id];
                    for r in &rows {
                        if r.line != wire.line
                            && r.line != line.line
                            && r.line != attr.line
                            && references(r, &ids)
                        {
                            return Err(UNSUPPORTED);
                        }
                    }
                    (
                        None,
                        vec![
                            revise(raw, attr, clock + 1, None)?,
                            revise(raw, line, clock + 2, None)?,
                            revise(raw, wire, clock + 3, None)?,
                        ],
                    )
                };
                Ok(Self {
                    file,
                    wire_id: wire_id.clone(),
                    line_id: line_id.to_owned(),
                    attribute_id: attribute_id.to_owned(),
                    start,
                    end,
                    old_net: Some(old_net.clone()),
                    new_net,
                    first_ticket: clock + 1,
                    appended_records: appended.len(),
                    rows: appended,
                })
            }
        }
    }

    pub fn append(&self, raw: &mut String) {
        let newline = if raw.contains("\r\n") { "\r\n" } else { "\n" };
        let last = raw.trim_end();
        if !last.ends_with('|') || (last.ends_with("||") && !last.ends_with("|||")) {
            raw.insert(last.len(), '|');
        }
        if !raw.ends_with('\n') {
            raw.push_str(newline);
        }
        for row in &self.rows {
            raw.push_str(row);
            raw.push_str(newline);
        }
    }

    pub fn ids(&self) -> [&str; 3] {
        [&self.wire_id, &self.line_id, &self.attribute_id]
    }

    pub fn check(
        &self,
        project: &Project,
        doc: &str,
        report: &Report,
        after: bool,
    ) -> Result<(), Problem> {
        let net = if after { &self.new_net } else { &self.old_net };
        let find = |kind: &str, id: &str| {
            project
                .log
                .effective()
                .find(|r| r.document_id == doc && r.header["type"] == kind && r.header["id"] == id)
        };
        let wire = find("WIRE", &self.wire_id);
        let line = find("LINE", &self.line_id);
        let attr = find("ATTR", &self.attribute_id);
        // A name inferred from a neighboring wire cannot substitute for a direct attribute.
        match (net, wire, line, attr) {
            (None, None, None, None) => {
                // Batch selectors all address the original. Another edit in
                // that batch can introduce a new dependency on a removed ID.
                if after {
                    let ids = self.ids();
                    if project
                        .log
                        .effective()
                        .any(|row| row.document_id == doc && references(row, &ids))
                    {
                        return Err(UNSUPPORTED);
                    }
                }
            }
            (Some(name), Some(_), Some(l), Some(a))
                if l.data["lineGroup"] == self.wire_id
                    && a.data["parentId"] == self.wire_id
                    && a.data["key"] == "NET"
                    && a.data["value"] == *name => {}
            _ => return Err(TARGET),
        }
        let mut segments = report
            .segments
            .iter()
            .filter(|s| s["wire_id"] == self.wire_id);
        match (net, segments.next()) {
            (None, None) => Ok(()),
            (Some(name), Some(s))
                if segments.next().is_none()
                    && s["source_id"] == self.line_id
                    && s["net"] == *name
                    && (0..2).all(|i| {
                        s["start"][i].as_f64() == self.start[i].as_f64()
                            && s["end"][i].as_f64() == self.end[i].as_f64()
                    }) =>
            {
                Ok(())
            }
            _ => Err(TARGET),
        }
    }
}
