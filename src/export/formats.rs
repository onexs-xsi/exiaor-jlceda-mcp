//! Bounded file checks. These do not establish drawing coverage or BOM contents.
use serde_json::{Value, json};

use super::Format;
use crate::{
    export::transfer::crc32,
    json_input::Unique,
    pcb::export::{bom_csv, png_size},
};

fn contains(bytes: &[u8], token: &[u8]) -> bool {
    bytes.windows(token.len()).any(|w| w == token)
}

fn pdf(bytes: &[u8]) -> Option<Value> {
    let header = bytes.strip_prefix(b"%PDF-")?;
    let version = std::str::from_utf8(header.get(..3)?).ok()?;
    if !matches!(
        version,
        "1.0" | "1.1" | "1.2" | "1.3" | "1.4" | "1.5" | "1.6" | "1.7" | "2.0"
    ) || !matches!(*header.get(3)?, b'\r' | b'\n')
    {
        return None;
    }
    let body = bytes
        .trim_ascii_end()
        .strip_suffix(b"%%EOF")?
        .trim_ascii_end();
    let tail = body.len().saturating_sub(128);
    let start = tail + body[tail..].windows(9).rposition(|s| s == b"startxref")?;
    let offset = std::str::from_utf8(body[start + 9..].trim_ascii())
        .ok()?
        .parse::<usize>()
        .ok()?;
    let section = body.get(offset..start)?;
    let form = if section.starts_with(b"xref")
        && section.get(4)?.is_ascii_whitespace()
        && contains(section, b"trailer")
        && contains(section, b"/Size")
        && contains(section, b"/Root")
    {
        "table"
    } else {
        let prefix = &section[..section.len().min(4096)];
        if !prefix.first()?.is_ascii_digit()
            || !contains(prefix, b" obj")
            || !contains(prefix, b"/XRef")
            || !contains(prefix, b"stream")
        {
            return None;
        }
        "stream"
    };
    Some(
        json!({"check":"pdf_header_xref_eof","version":version,"xref":form,"rendering_checked":false}),
    )
}

pub(crate) fn workbook(bytes: &[u8], proof: &Value) -> Option<Value> {
    // The static host script decodes bounded members and verifies worksheet
    // relationships. Check that the transferred bytes match that inspection.
    let tail = &bytes[bytes.len().saturating_sub(65535 + 22)..];
    let end = &tail[tail.windows(4).rposition(|s| s == b"PK\x05\x06")?..];
    let u16le = |at: usize| Some(u16::from_le_bytes(end.get(at..at + 2)?.try_into().ok()?));
    let count = u16le(10)?;
    if !bytes.starts_with(b"PK\x03\x04")
        || end.len() != 22 + usize::from(u16le(20)?)
        || u16le(4)? != 0
        || u16le(6)? != 0
        || count != u16le(8)?
        || !(5..=512).contains(&count)
        || proof["kind"] != "xlsx"
        || proof["zip_entries"] != count
        || proof["crc32"] != crc32(bytes)
        || !(1..=u64::from(count) - 4).contains(&proof["worksheets"].as_u64()?)
        || !(1..=96 * 1024 * 1024).contains(&proof["uncompressed_bytes"].as_u64()?)
        || proof["member_checksums_verified"] != true
        || proof["workbook_sheet_links_checked"] != true
    {
        return None;
    }
    Some(
        json!({"check":"xlsx_package_and_sheet_links","zip_entries":count,
        "worksheets":proof["worksheets"],"uncompressed_bytes":proof["uncompressed_bytes"],
        "member_checksums_verified":true,"component_inventory_compared":false}),
    )
}

// Decode for inspection only. Publish the exact original bytes.
fn text(bytes: &[u8]) -> Option<(&'static str, std::borrow::Cow<'_, str>)> {
    use std::borrow::Cow;
    if bytes.starts_with(b"\xff\xfe") || bytes.starts_with(b"\xfe\xff") {
        let little = bytes[0] == 0xff;
        let (words, tail) = bytes[2..].as_chunks::<2>();
        if !tail.is_empty() {
            return None;
        }
        let units = words.iter().copied().map(|w| {
            if little {
                u16::from_le_bytes(w)
            } else {
                u16::from_be_bytes(w)
            }
        });
        let value = char::decode_utf16(units)
            .collect::<Result<String, _>>()
            .ok()?;
        return Some((
            if little { "utf-16le" } else { "utf-16be" },
            Cow::Owned(value),
        ));
    }
    let utf8 = std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).ok()?;
    Some(("utf-8", Cow::Borrowed(utf8)))
}

// Skip the XML declaration, comments and processing instructions. No XML
// entities are resolved and no external resource is opened.
fn skip_misc(mut doc: &str) -> Option<&str> {
    loop {
        doc = doc.trim_start();
        doc = if let Some(comment) = doc.strip_prefix("<!--") {
            comment.split_once("-->")?.1
        } else if let Some(instruction) = doc.strip_prefix("<?") {
            instruction.split_once("?>")?.1
        } else {
            return Some(doc);
        }
    }
}

fn root(mut doc: &str) -> Option<&str> {
    doc = skip_misc(doc)?;
    // Account for quoted system identifiers and internal DTD declarations.
    if let Some(decl) = doc.strip_prefix("<!DOCTYPE") {
        let mut quote = None;
        let mut subset = false;
        for (i, ch) in decl.char_indices() {
            if quote == Some(ch) {
                quote = None;
            } else if quote.is_none() {
                match ch {
                    '"' | '\'' => quote = Some(ch),
                    '[' => subset = true,
                    ']' => subset = false,
                    '>' if !subset => return skip_misc(&decl[i + 1..]),
                    _ => {}
                }
            }
        }
        return None;
    }
    Some(doc)
}

fn svg(bytes: &[u8]) -> Option<Value> {
    let (_, text) = text(bytes)?;
    let rest = root(&text)?.strip_prefix("<svg")?;
    if !rest.starts_with(['>', ' ', '\t', '\n', '\r']) || text.contains('\0') {
        return None;
    }
    let (drawing, tail) = rest.rsplit_once("</svg")?;
    if !drawing.contains('>') || !skip_misc(tail.trim_start().strip_prefix('>')?)?.is_empty() {
        return None;
    }
    Some(json!({"check":"svg_tags","rendering_checked":false}))
}

// Preserve custom native BOM layouts with unfamiliar column titles. Never
// describe a text-only check as a successful row or component comparison.
fn csv(bytes: &[u8]) -> Option<Value> {
    if let Some(v) = bom_csv(bytes) {
        return Some(v);
    }
    let (encoding, decoded) = text(bytes)?;
    let raw = decoded.trim();
    if raw.is_empty() || raw.contains('\0') {
        return None;
    }
    // Do not pass an editor error page or a complete JSON artifact through
    // the permissive custom-header path just because the encoding is valid.
    if raw.starts_with(['{', '[']) && serde_json::from_str::<serde::de::IgnoredAny>(raw).is_ok()
        || raw.starts_with("%PDF-") && raw.ends_with("%%EOF")
    {
        return None;
    }
    if raw.starts_with('<')
        && let Some(doc) = root(raw)
    {
        let is_root = |name: &str| {
            doc.get(..name.len())
                .is_some_and(|prefix| prefix.eq_ignore_ascii_case(name))
                && doc[name.len()..].starts_with(['>', ' ', '\t', '\n', '\r'])
        };
        if is_root("<html") || is_root("<svg") || is_root("<body") {
            return None;
        }
    }
    Some(
        json!({"check":"text_encoding_only","encoding":encoding,"all_records_parsed":false,
        "component_inventory_compared":false}),
    )
}

impl Format {
    pub(super) fn check(self, bytes: &[u8], proof: &Value, project_id: &str) -> Option<Value> {
        match self {
            Self::Pdf => pdf(bytes),
            Self::Xlsx => workbook(bytes, proof),
            Self::Csv => csv(bytes),
            Self::Png => {
                let mut info = png_size(bytes)?;
                info["check"] = json!("png_structure_and_chunk_checksums");
                Some(info)
            }
            Self::Svg => svg(bytes),
            Self::Json => {
                let Unique(doc) =
                    serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
                        .ok()?;
                let rows = doc["components"].as_object()?;
                if doc["projectId"] != project_id {
                    return None;
                }
                Some(
                    json!({"check":"jlceda_project_and_components","components":rows.len(),
                    "component_inventory_compared":false}),
                )
            }
        }
    }
}
