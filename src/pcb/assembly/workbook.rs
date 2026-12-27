use super::package;
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::{BTreeMap, BTreeSet};

const SHEET: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const RELS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPES: &str = "http://schemas.openxmlformats.org/package/2006/content-types";
const WORKBOOK: &str = "xl/workbook.xml";
const WORKSHEET: &str = "xl/worksheets/sheet1.xml";
const STRINGS: &str = "xl/sharedStrings.xml";
const ROWS: usize = 80_001;
const COLS: usize = 128;
const CELLS: usize = 500_000;
const TEXT: usize = 8 * 1024 * 1024;

pub(super) fn rows(bytes: &[u8]) -> Option<Vec<Vec<String>>> {
    read_parts(&package::xml(bytes)?)
}

fn parse(xml: &str, nodes: u32) -> Option<Document<'_>> {
    // Reject an empty DOCTYPE too. Check only the XML prolog, so a cell can
    // still contain the literal characters in its text or CDATA.
    let mut prolog = xml.trim_start_matches('\u{feff}');
    loop {
        prolog = prolog.trim_start_matches([' ', '\t', '\n', '\r']);
        if let Some(s) = prolog.strip_prefix("<?") {
            prolog = s.split_once("?>")?.1;
        } else if let Some(s) = prolog.strip_prefix("<!--") {
            prolog = s.split_once("-->")?.1;
        } else {
            if prolog.starts_with("<!DOCTYPE") {
                return None;
            }
            break;
        }
    }
    Document::parse_with_options(
        xml,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: nodes,
            ..ParsingOptions::default()
        },
    )
    .ok()
}

fn elements<'a, 'i>(n: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    n.children().filter(Node::is_element)
}

fn stray_text(n: Node<'_, '_>) -> bool {
    n.children()
        .any(|c| c.is_text() && c.text().is_some_and(|s| !s.trim().is_empty()))
}

fn one<'a, 'i>(node: Node<'a, 'i>, ns: &str, name: &str) -> Option<Node<'a, 'i>> {
    let mut matching = elements(node).filter(|child| child.has_tag_name((ns, name)));
    let first = matching.next()?;
    matching.next().is_none().then_some(first)
}

// Only IDs and internal package paths are used. No relationship is fetched.
fn links(xml: &str, root: bool) -> Option<BTreeMap<String, (String, String)>> {
    let doc = parse(xml, 4096)?;
    let parent = doc.root_element();
    if !parent.has_tag_name((RELS, "Relationships")) {
        return None;
    }
    let mut result = BTreeMap::new();
    for rel in elements(parent) {
        if !rel.has_tag_name((RELS, "Relationship"))
            || elements(rel).next().is_some()
            || stray_text(rel)
            || rel.attribute("TargetMode").unwrap_or("Internal") != "Internal"
        {
            return None;
        }
        let id = rel.attribute("Id")?;
        let kind = rel.attribute("Type")?;
        let target = rel.attribute("Target")?;
        if id.is_empty() || id.chars().any(char::is_whitespace) {
            return None;
        }
        let absolute = target.starts_with('/');
        let target = target.strip_prefix('/').unwrap_or(target);
        if target
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
            || target
                .bytes()
                .any(|c| !c.is_ascii_alphanumeric() && !b"-_./".contains(&c))
        {
            return None;
        }
        let path = if root || absolute {
            target.to_owned()
        } else {
            format!("xl/{target}")
        };
        let name = kind.strip_prefix(OFFICE).and_then(|s| s.strip_prefix('/'));
        let ok = match (root, name, path.as_str()) {
            (true, Some("officeDocument"), WORKBOOK)
            | (true, Some("extended-properties"), "docProps/app.xml")
            | (true, Some("custom-properties"), "docProps/custom.xml")
            | (false, Some("worksheet"), WORKSHEET)
            | (false, Some("sharedStrings"), STRINGS)
            | (false, Some("styles"), "xl/styles.xml")
            | (false, Some("theme"), "xl/theme/theme1.xml") => true,
            (true, None, "docProps/core.xml") => {
                kind == "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"
            }
            _ => false,
        };
        if !ok
            || result
                .insert(id.to_owned(), (kind.to_owned(), path))
                .is_some()
        {
            return None;
        }
    }
    let unique: BTreeSet<_> = result.values().map(|(_, p)| p).collect();
    (unique.len() == result.len()).then_some(result)
}

fn check_types(xml: &str, shared: bool) -> Option<()> {
    let doc = parse(xml, 4096)?;
    let root = doc.root_element();
    if !root.has_tag_name((TYPES, "Types")) {
        return None;
    }
    let mut overrides = BTreeMap::new();
    let mut defaults = BTreeMap::new();
    for el in elements(root) {
        let mime = el.attribute("ContentType")?;
        if elements(el).next().is_some() {
            return None;
        }
        if el.has_tag_name((TYPES, "Override")) {
            let part = el.attribute("PartName")?.strip_prefix('/')?;
            if !matches!(
                part,
                WORKBOOK
                    | WORKSHEET
                    | STRINGS
                    | "xl/styles.xml"
                    | "xl/theme/theme1.xml"
                    | "docProps/app.xml"
                    | "docProps/core.xml"
                    | "docProps/custom.xml"
            ) || overrides.insert(part, mime).is_some()
            {
                return None;
            }
        } else if el.has_tag_name((TYPES, "Default")) {
            if defaults
                .insert(el.attribute("Extension")?.to_ascii_lowercase(), mime)
                .is_some()
            {
                return None;
            }
        } else {
            return None;
        }
    }
    let mime = |path| overrides.get(path).or_else(|| defaults.get("xml")).copied();
    (mime(WORKBOOK)
        == Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml")
        && mime(WORKSHEET)
            == Some("application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml")
        && (!shared
            || mime(STRINGS)
                == Some(
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml",
                ))
        && (shared || !overrides.contains_key(STRINGS)))
    .then_some(())
}

fn read_parts(parts: &BTreeMap<String, String>) -> Option<Vec<Vec<String>>> {
    let shared = parts.get(STRINGS);
    check_types(parts.get("[Content_Types].xml")?, shared.is_some())?;
    let root_links = links(parts.get("_rels/.rels")?, true)?;
    if !root_links.values().any(|(_, p)| p == WORKBOOK) {
        return None;
    }
    let rels = links(parts.get("xl/_rels/workbook.xml.rels")?, false)?;
    if shared.is_some() != rels.values().any(|(_, p)| p == STRINGS) {
        return None;
    }
    let book = parse(parts.get(WORKBOOK)?, 8192)?;
    let root = book.root_element();
    if !root.has_tag_name((SHEET, "workbook"))
        || elements(root).any(|e| {
            e.tag_name().namespace() != Some(SHEET)
                || !matches!(
                    e.tag_name().name(),
                    "fileVersion" | "workbookPr" | "bookViews" | "sheets" | "calcPr"
                )
        })
    {
        return None;
    }
    let sheets = one(root, SHEET, "sheets")?;
    if root
        .descendants()
        .filter(Node::is_element)
        .any(|n| match n.tag_name().name() {
            "workbook" => n != root,
            "sheets" => n != sheets,
            "sheet" => n.parent_element() != Some(sheets),
            "f" | "formula" | "definedName" | "externalReference" | "hyperlink" => true,
            _ => false,
        })
    {
        return None;
    }
    let mut it = elements(sheets);
    let tab = it.next()?;
    if it.next().is_some()
        || !tab.has_tag_name((SHEET, "sheet"))
        || elements(tab).next().is_some()
        || tab.attribute("name")?.trim().is_empty()
        || tab.attribute("sheetId")?.parse::<u32>().ok()? == 0
        || tab.attribute("state").unwrap_or("visible") != "visible"
        || rels.get(tab.attribute((OFFICE, "id"))?)?.1 != WORKSHEET
    {
        return None;
    }
    let (pool, references) = match shared {
        Some(xml) => shared_strings(xml)?,
        None => (Vec::new(), None),
    };
    sheet_rows(parts.get(WORKSHEET)?, &pool, references)
}

// ST_Xstring escapes are decoded once. The escape for '_' protects a literal
// following xNNNN_; supplementary characters may use two UTF-16 escapes.
fn unescape(value: String) -> Option<String> {
    let escape = |s: &str| {
        s.as_bytes().get(..7).and_then(|b| {
            if &b[..2] != b"_x" || b[6] != b'_' || !b[2..6].iter().all(u8::is_ascii_hexdigit) {
                return None;
            }
            u16::from_str_radix(std::str::from_utf8(&b[2..6]).ok()?, 16).ok()
        })
    };
    if !value.contains("_x") {
        return Some(value);
    }
    let mut rest = value.as_str();
    let mut out = String::with_capacity(rest.len());
    while let Some(at) = rest.find("_x") {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let Some(first) = escape(rest) else {
            out.push('_');
            rest = &rest[1..];
            continue;
        };
        rest = &rest[7..];
        let c = if (0xd800..=0xdbff).contains(&first) {
            let low = escape(rest)?;
            if !(0xdc00..=0xdfff).contains(&low) {
                return None;
            }
            rest = &rest[7..];
            char::from_u32(0x10000 + ((u32::from(first) - 0xd800) << 10) + u32::from(low) - 0xdc00)?
        } else {
            char::from_u32(u32::from(first))?
        };
        out.push(c);
    }
    out.push_str(rest);
    Some(out)
}

fn plain(node: Node<'_, '_>) -> Option<String> {
    if elements(node).next().is_some() {
        return None;
    }
    let mut value = String::new();
    for text in node.children().filter(Node::is_text) {
        let s = text.text()?;
        if value.len().checked_add(s.len())? > TEXT {
            return None;
        }
        value.push_str(s);
    }
    Some(value)
}

fn rich(node: Node<'_, '_>) -> Option<String> {
    if stray_text(node) {
        return None;
    }
    let mut result = String::new();
    let mut has_plain = false;
    let mut has_runs = false;
    for child in elements(node) {
        let t = if child.has_tag_name((SHEET, "t")) && !has_plain && !has_runs {
            has_plain = true;
            child
        } else if child.has_tag_name((SHEET, "r")) && !has_plain {
            if stray_text(child) {
                return None;
            }
            has_runs = true;
            let mut children = elements(child);
            let mut t = children.next()?;
            if t.has_tag_name((SHEET, "rPr")) {
                if elements(t).any(|p| {
                    p.tag_name().namespace() != Some(SHEET)
                        || elements(p).next().is_some()
                        || !matches!(
                            p.tag_name().name(),
                            "rFont"
                                | "charset"
                                | "family"
                                | "b"
                                | "i"
                                | "strike"
                                | "outline"
                                | "shadow"
                                | "condense"
                                | "extend"
                                | "color"
                                | "sz"
                                | "u"
                                | "vertAlign"
                                | "scheme"
                        )
                }) {
                    return None;
                }
                t = children.next()?;
            }
            if !t.has_tag_name((SHEET, "t")) || children.next().is_some() {
                return None;
            }
            t
        } else {
            return None;
        };
        let part = unescape(plain(t)?)?;
        if result.len().checked_add(part.len())? > TEXT {
            return None;
        }
        result.push_str(&part);
    }
    Some(result)
}

fn shared_strings(xml: &str) -> Option<(Vec<String>, Option<usize>)> {
    let doc = parse(xml, 2_100_000)?;
    let sst = doc.root_element();
    if !sst.has_tag_name((SHEET, "sst")) {
        return None;
    }
    let mut result = Vec::new();
    let mut bytes = 0usize;
    for si in elements(sst) {
        if !si.has_tag_name((SHEET, "si")) || result.len() >= CELLS {
            return None;
        }
        let s = rich(si)?;
        bytes = bytes.checked_add(s.len())?;
        if bytes > TEXT {
            return None;
        }
        result.push(s);
    }
    if let Some(n) = sst.attribute("uniqueCount")
        && n.parse::<usize>().ok()? != result.len()
    {
        return None;
    }
    let references = match sst.attribute("count") {
        Some(n) => Some(n.parse::<usize>().ok().filter(|&n| n <= CELLS)?),
        None => None,
    };
    Some((result, references))
}

fn address(s: &str) -> Option<(usize, usize)> {
    let n = s.bytes().take_while(u8::is_ascii_uppercase).count();
    if n == 0 || n > 2 {
        return None;
    }
    let col = s.as_bytes()[..n]
        .iter()
        .fold(0usize, |v, &b| v * 26 + usize::from(b - b'A') + 1);
    let row = positive(&s[n..], ROWS)?;
    (col <= COLS).then_some((row, col))
}
fn positive(s: &str, max: usize) -> Option<usize> {
    if s.starts_with('0') || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    s.parse::<usize>().ok().filter(|&n| (1..=max).contains(&n))
}

fn cell(node: Node<'_, '_>, pool: &[String], budget: &mut usize) -> Option<String> {
    if stray_text(node) {
        return None;
    }
    let kind = node.attribute("t").unwrap_or("n");
    let mut children = elements(node);
    let v = children.next();
    if children.next().is_some() {
        return None;
    }
    let value = match (kind, v) {
        ("n", None) => String::new(),
        ("inlineStr", Some(is)) if is.has_tag_name((SHEET, "is")) => rich(is)?,
        (_, Some(v)) if v.has_tag_name((SHEET, "v")) => {
            let raw = plain(v)?;
            match kind {
                "n" if raw.parse::<f64>().ok()?.is_finite() => raw,
                "str" => unescape(raw)?,
                "s" if raw.bytes().all(|b| b.is_ascii_digit()) => {
                    let text = pool.get(raw.parse::<usize>().ok()?)?;
                    if text.len() > *budget {
                        return None;
                    }
                    text.clone()
                }
                _ => return None,
            }
        }
        _ => return None,
    };
    *budget = budget.checked_sub(value.len())?;
    Some(value)
}

fn sheet_rows(xml: &str, pool: &[String], references: Option<usize>) -> Option<Vec<Vec<String>>> {
    let doc = parse(xml, 2_100_000)?;
    let root = doc.root_element();
    if !root.has_tag_name((SHEET, "worksheet"))
        || elements(root).any(|e| {
            e.tag_name().namespace() != Some(SHEET)
                || !matches!(
                    e.tag_name().name(),
                    "sheetPr"
                        | "dimension"
                        | "sheetViews"
                        | "sheetFormatPr"
                        | "cols"
                        | "sheetData"
                        | "printOptions"
                        | "pageMargins"
                        | "pageSetup"
                        | "headerFooter"
                )
        })
    {
        return None;
    }
    let data = one(root, SHEET, "sheetData")?;
    if stray_text(data) {
        return None;
    }
    // Layout metadata cannot supply a second grid, hidden values or cached formulas.
    for n in root.descendants().filter(Node::is_element) {
        let name = n.tag_name().name();
        let parent = n.parent_element();
        let attached = match name {
            "worksheet" => n == root,
            "sheetData" => n == data,
            "dimension" => parent == Some(root),
            "row" => parent == Some(data),
            "c" => parent.is_some_and(|p| {
                p.has_tag_name((SHEET, "row")) && p.parent_element() == Some(data)
            }),
            _ => true,
        };
        if !attached {
            return None;
        }
        if matches!(
            name,
            "f" | "formula" | "hyperlink" | "mergeCell" | "externalReference"
        ) || (matches!(name, "row" | "col")
            && !matches!(n.attribute("hidden"), None | Some("false" | "0")))
            || (name == "sheetFormatPr"
                && !matches!(n.attribute("zeroHeight"), None | Some("false" | "0")))
        {
            return None;
        }
    }
    let mut dimensions = elements(root).filter(|e| e.has_tag_name((SHEET, "dimension")));
    let range = if let Some(d) = dimensions.next() {
        let span = d.attribute("ref")?;
        let (start, end) = span.split_once(':').unwrap_or((span, span));
        let (start, end) = (address(start)?, address(end)?);
        if dimensions.next().is_some()
            || start.0 > end.0
            || start.1 > end.1
            || end.0 * end.1 > CELLS
        {
            return None;
        }
        Some((start, end))
    } else {
        None
    };
    let mut grid: Vec<Vec<String>> = Vec::new();
    let mut width = range.map_or(0, |(_, end)| end.1);
    let mut remaining = TEXT;
    let mut shared_cells = 0usize;
    for row in elements(data) {
        if !row.has_tag_name((SHEET, "row")) || stray_text(row) {
            return None;
        }
        let y = match row.attribute("r") {
            Some(s) => positive(s, ROWS)?,
            None => grid.len() + 1,
        };
        if y <= grid.len()
            || y > ROWS
            || y * width > CELLS
            || range.is_some_and(|(_, end)| y > end.0)
        {
            return None;
        }
        let mut line = Vec::new();
        for c in elements(row) {
            if !c.has_tag_name((SHEET, "c")) {
                return None;
            }
            let (r, x) = match c.attribute("r") {
                Some(s) => address(s)?,
                None => (y, line.len() + 1),
            };
            if r != y
                || x <= line.len()
                || x > COLS
                || y * x > CELLS
                || range.is_some_and(|(start, end)| y < start.0 || x < start.1 || x > end.1)
            {
                return None;
            }
            width = width.max(x);
            line.resize_with(x - 1, String::new);
            line.push(cell(c, pool, &mut remaining)?);
            shared_cells += usize::from(c.attribute("t") == Some("s"));
        }
        grid.resize_with(y - 1, Vec::new);
        grid.push(line);
    }
    if width == 0 || grid.is_empty() || references.is_some_and(|count| count != shared_cells) {
        return None;
    }
    let height = range.map_or(grid.len(), |(_, end)| end.0);
    if height * width > CELLS {
        return None;
    }
    grid.resize_with(height, Vec::new);
    for row in &mut grid {
        row.resize_with(width, String::new);
    }
    Some(grid)
}

#[cfg(test)]
mod tests;
