use super::{Buffer, LIMIT, Problem, Project, Selection};
use crate::eprj::review::Index;
use serde_json::{Value, json};
use std::{borrow::Cow, collections::BTreeMap, io::Write};

const FIELDS: [(&str, &str); 11] = [
    ("Designator", "designator"),
    ("Device", "device"),
    ("Symbol", "symbol"),
    ("Footprint", "footprint"),
    ("Name", "name"),
    ("Value", "value"),
    ("Manufacturer", "manufacturer"),
    ("Manufacturer Part", "manufacturer_part"),
    ("Supplier", "supplier"),
    ("Supplier Part", "supplier_part"),
    ("Add into BOM", "add_into_bom"),
];

// Quoting protects cell boundaries. Prefix a literal apostrophe independently of quoting
// wherever a spreadsheet might interpret imported project text as a formula.
fn guarded(s: &str) -> bool {
    let invisible = |c: char| {
        c.is_whitespace()
            || c.is_control()
            || matches!(c,'\u{feff}'|'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2060}'..='\u{2069}')
    };
    s.starts_with(['\t', '\r', '\n'])
        || s.trim_start_matches(invisible)
            .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
}

struct Csv<'a> {
    out: &'a mut Buffer,
    first: bool,
    protected: usize,
    escaped_apostrophes: usize,
}
impl Csv<'_> {
    fn cell(&mut self, s: &str) -> Result<(), Problem> {
        if !self.first {
            self.out.write_all(b",").map_err(|_| LIMIT)?;
        }
        self.first = false;
        self.out.write_all(b"\"").map_err(|_| LIMIT)?;
        if guarded(s) {
            self.protected += 1;
            self.out.write_all(b"'").map_err(|_| LIMIT)?;
        } else if s.starts_with('\'') {
            // Otherwise e.g. =A and '=A would have the same exported ID.
            self.escaped_apostrophes += 1;
            self.out.write_all(b"'").map_err(|_| LIMIT)?;
        }
        for (i, piece) in s.split('"').enumerate() {
            if i > 0 {
                self.out.write_all(b"\"\"").map_err(|_| LIMIT)?;
            }
            self.out.write_all(piece.as_bytes()).map_err(|_| LIMIT)?;
        }
        self.out.write_all(b"\"").map_err(|_| LIMIT)
    }
    fn end(&mut self) -> Result<(), Problem> {
        self.first = true;
        self.out.write_all(b"\r\n").map_err(|_| LIMIT)
    }
}

fn unsafe_text(s: &str) -> bool {
    s.len() > 4096
        || s.trim_start()
            .get(..5)
            .is_some_and(|p| p.eq_ignore_ascii_case("data:"))
        || s.chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
}

fn scalar(value: Option<&Value>) -> (Cow<'_, str>, Option<&'static str>) {
    match value {
        None => (Cow::Borrowed(""), None),
        Some(Value::Null) => (Cow::Borrowed(""), Some("null")),
        Some(Value::String(s)) if unsafe_text(s) => (Cow::Borrowed(""), Some("omitted_text")),
        Some(Value::String(s)) => (Cow::Borrowed(s), None),
        Some(v @ (Value::Number(_) | Value::Bool(_))) => (Cow::Owned(v.to_string()), None),
        Some(_) => (Cow::Borrowed(""), Some("omitted_structure")),
    }
}

pub(super) fn write(
    project: &Project,
    selected: &Selection,
    out: &mut Buffer,
) -> Result<Value, Problem> {
    let index = Index::build(project);
    let mut states = BTreeMap::<String, usize>::new();
    let mut rows = 0;
    let mut missing_designators = 0;
    let mut ambiguous_components = 0;
    out.write_all(b"\xef\xbb\xbf").map_err(|_| LIMIT)?;
    let mut csv = Csv {
        out,
        first: true,
        protected: 0,
        escaped_apostrophes: 0,
    };
    for name in [
        "project_snapshot_sha256",
        "document_id",
        "component_id",
        "component_file",
        "component_line",
        "part_id",
        "part_id_status",
    ] {
        csv.cell(name)?;
    }
    for (_, header) in FIELDS {
        csv.cell(header)?;
        csv.cell(&format!("{header}_source"))?;
    }
    csv.end()?;
    for (&(doc, id), &record) in &index.components {
        if !selected.pages.contains(doc) {
            continue;
        }
        // A material value can be omitted with its status, an identity cannot.
        if [doc, id, record.file.as_str()].into_iter().any(unsafe_text) {
            return Err(Problem {
                code: "unsafe_csv_identity",
                message: "A document ID, component ID or source filename would require omission. CSV identities cannot contain data URIs, text over 4096 UTF-8 bytes or controls other than tabs and newlines. No file was published.",
            });
        }
        if index.ambiguous_parent((doc, id)) {
            ambiguous_components += 1;
        }
        let (part, part_status) = scalar(record.data.get("partId"));
        for s in [
            &project.source.sha256,
            doc,
            id,
            &record.file,
            &record.line.to_string(),
            &part,
            part_status.unwrap_or(if record.data.get("partId").is_some() {
                "component"
            } else {
                "absent"
            }),
        ] {
            csv.cell(s)?;
        }
        for (name, _) in FIELDS {
            let (source, value) = index.parts(project, (doc, id), name);
            let (text, extra) = scalar(value);
            if name == "Designator" && text.trim().is_empty() {
                missing_designators += 1;
            }
            let state = if let Some(extra) = extra {
                format!("{source}:{extra}")
            } else {
                source.to_owned()
            };
            csv.cell(&text)?;
            csv.cell(&state)?;
            *states.entry(state).or_default() += 1;
        }
        csv.end()?;
        rows += 1;
    }
    let ignored_ids = project
        .log
        .effective()
        .filter(|r| {
            r.doc_type == "SCH_PAGE"
                && selected.pages.contains(r.document_id.as_str())
                && r.header["type"] == "COMPONENT"
                && r.header["id"].as_str().is_none_or(|s| s.trim().is_empty())
        })
        .count();
    Ok(
        json!({"component_rows":rows,"missing_or_unknown_designators":missing_designators,"field_source_counts":states,
        "unsupported_component_ids_omitted":ignored_ids,"ambiguous_component_ids":ambiguous_components,
        "encoding":"UTF-8 with BOM","formula_protected_cells":csv.protected,
        "escaped_apostrophe_cells":csv.escaped_apostrophes,
        "formula_handling":"CSV doubles embedded quotes. Formula-like cells, including after leading whitespace, and cells starting with an apostrophe receive one extra leading apostrophe. To recover text after CSV parsing, remove exactly one leading apostrophe if present.",
        "scope":"One row per effective text-ID COMPONENT on the selected conflict-free pages, including frames and flags. Direct fields override device attributes. IDs shared with a wire or bus leave direct attributes ambiguous.",
        "field_limit":"Designators require nonblank placement text up to 512 UTF-8 bytes, excluding controls and data URIs. Other material fields omit data URIs, text over 4096 UTF-8 bytes, controls except tabs and newlines, and structured values with a source status.",
        "excluded":["grouped purchasing quantities","assembly variants","BOM eligibility filtering","stock and catalog verification"]}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cells_are_quoted_and_formula_prefixes_cover_controls_and_unicode_spellings() {
        for s in [
            "=1+1",
            "  -5+2",
            "\u{feff}@x",
            "\u{200b}＋1",
            "\tlabel",
            "\rfirst",
            "\nnext",
            "－x",
        ] {
            assert!(guarded(s));
        }
        assert!(!guarded("part-03"));
        let mut output = Buffer::default();
        let mut csv = Csv {
            out: &mut output,
            first: true,
            protected: 0,
            escaped_apostrophes: 0,
        };
        csv.cell("a,\"b\"\r\nc").unwrap();
        csv.cell("＝1").unwrap();
        csv.end().unwrap();
        assert_eq!(csv.protected, 1);
        assert_eq!(output.0, "\"a,\"\"b\"\"\r\nc\",\"'＝1\"\r\n".as_bytes());
    }
}
