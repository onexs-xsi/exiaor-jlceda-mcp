use serde_json::{Value, json};
use std::borrow::Cow;

fn decode(bytes: &[u8]) -> Option<(&'static str, Cow<'_, str>)> {
    if bytes.starts_with(&[0xff, 0xfe]) || bytes.starts_with(&[0xfe, 0xff]) {
        let little = bytes[0] == 0xff;
        let (raw, tail) = bytes[2..].as_chunks::<2>();
        if !tail.is_empty() {
            return None;
        }
        let units = raw.iter().copied().map(|c| {
            if little {
                u16::from_le_bytes(c)
            } else {
                u16::from_be_bytes(c)
            }
        });
        let s = char::decode_utf16(units)
            .collect::<Result<String, _>>()
            .ok()?;
        return Some((if little { "utf-16le" } else { "utf-16be" }, Cow::Owned(s)));
    }
    Some((
        "utf-8",
        Cow::Borrowed(
            std::str::from_utf8(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)).ok()?,
        ),
    ))
}

// Consume one logical record at a time so long exports do not allocate a second table.
fn records(
    text: &str,
    separator: char,
    mut consume: impl FnMut(&[String]) -> Option<()>,
) -> Option<()> {
    let mut chars = text.chars().peekable();
    let mut row = Vec::new();
    let mut field = String::new();
    let (mut quoted, mut closed, mut started) = (false, false, false);
    while let Some(c) = chars.next() {
        if c.is_control() && !matches!(c, '\n' | '\r' | '\t') {
            return None;
        }
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    quoted = false;
                    closed = true;
                }
            } else {
                field.push(c);
            }
        } else {
            match c {
                c if c == separator => {
                    row.push(std::mem::take(&mut field));
                    closed = false;
                    started = true;
                }
                '\r' | '\n' => {
                    if c == '\r' && chars.peek() == Some(&'\n') {
                        chars.next();
                    }
                    if started || !row.is_empty() {
                        row.push(std::mem::take(&mut field));
                        consume(&row)?;
                        row.clear();
                    }
                    started = false;
                    closed = false;
                }
                '"' if field.is_empty() && !closed => {
                    quoted = true;
                    started = true;
                }
                '"' => return None,
                _ if closed => return None,
                _ => {
                    field.push(c);
                    started = true;
                }
            }
        }
        if field.len() > 1024 * 1024 || row.len() > 1024 {
            return None;
        }
    }
    if quoted {
        return None;
    }
    if started || !row.is_empty() {
        row.push(field);
        consume(&row)?;
    }
    Some(())
}

fn clean(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace() && !matches!(c, '_' | '-'))
        .collect()
}
fn find(headers: &[String], labels: &[&str]) -> Option<usize> {
    let mut found = headers
        .iter()
        .enumerate()
        .filter(|(_, s)| labels.contains(&s.as_str()));
    let first = found.next()?.0;
    found.next().is_none().then_some(first)
}
fn split_unit(value: &str) -> (&str, Option<&'static str>) {
    for (suffix, unit) in [
        ("(mm)", "mm"),
        ("[mm]", "mm"),
        ("（mm）", "mm"),
        ("(毫米)", "mm"),
        ("（毫米）", "mm"),
        ("毫米", "mm"),
        ("mm", "mm"),
        ("(mil)", "mil"),
        ("[mil]", "mil"),
        ("mil", "mil"),
        ("(inch)", "inch"),
        ("inch", "inch"),
    ] {
        if let Some(s) = value.strip_suffix(suffix) {
            return (s.trim_end(), Some(unit));
        }
    }
    (value, None)
}

pub(super) fn validate(bytes: &[u8], placement: bool) -> Option<Value> {
    let (encoding, s) = decode(bytes)?;
    let mut fields = 0;
    let (mut ref_col, mut x_col, mut y_col) = (0, 0, 0);
    let mut declared = [None; 2];
    let mut count = 0usize;
    let mut explicit = 0usize;
    // The desktop can label a UTF-16 tab-separated table as a CSV.
    // Decide once from the header, ignoring delimiters inside quoted fields.
    let mut quoted = false;
    let mut sep = None;
    for ch in s.chars() {
        match ch {
            '"' => quoted = !quoted,
            '\t' | ',' if !quoted => match sep {
                None => sep = Some(ch),
                Some(prev) if prev != ch => return None,
                _ => {}
            },
            '\r' | '\n' if !quoted && sep.is_some() => break,
            _ => {}
        }
    }
    let separator = sep?;
    records(&s, separator, |row| {
        if fields == 0 {
            if row.len() < 2 {
                return None;
            }
            let names: Vec<_> = row.iter().map(|s| clean(s)).collect();
            ref_col = find(
                &names,
                &[
                    "designator",
                    "designators",
                    "reference",
                    "references",
                    "referencedesignator",
                    "refdes",
                    "位号",
                    "器件位号",
                    "元件位号",
                ],
            )?;
            if placement {
                let bare: Vec<_> = names.iter().map(|s| split_unit(s).0.to_owned()).collect();
                x_col = find(
                    &bare,
                    &[
                        "midx",
                        "centerx",
                        "centrex",
                        "x",
                        "中心x",
                        "中心坐标x",
                        "x坐标",
                        "中心点x",
                    ],
                )?;
                y_col = find(
                    &bare,
                    &[
                        "midy",
                        "centery",
                        "centrey",
                        "y",
                        "中心y",
                        "中心坐标y",
                        "y坐标",
                        "中心点y",
                    ],
                )?;
                declared = [split_unit(&names[x_col]).1, split_unit(&names[y_col]).1];
                if declared.iter().flatten().any(|u| *u != "mm") {
                    return None;
                }
            } else if !names.iter().any(|s| {
                [
                    "quantity",
                    "qty",
                    "数量",
                    "用量",
                    "footprint",
                    "package",
                    "封装",
                    "value",
                    "值",
                    "supplierpart",
                    "supplierpartnumber",
                    "supplier",
                    "名称",
                    "器件名称",
                    "name",
                    "manufacturerpart",
                ]
                .contains(&s.as_str())
            }) {
                return None;
            }
            fields = row.len();
            return Some(());
        }
        if row.len() != fields || row[ref_col].trim().is_empty() {
            return None;
        }
        if placement {
            for (axis, col) in [x_col, y_col].into_iter().enumerate() {
                let raw = row[col].trim().to_ascii_lowercase();
                let (v, unit) = split_unit(&raw);
                if !v.parse::<f64>().ok()?.is_finite() || unit.is_some_and(|u| u != "mm") {
                    return None;
                }
                if unit.is_some() || declared[axis].is_some() {
                    explicit += 1;
                }
            }
        }
        count += 1;
        Some(())
    })?;
    if fields == 0 {
        return None;
    }
    let mut result = json!({"encoding":encoding,"delimiter":if separator=='\t'{"tab"}else{"comma"},"header_columns":fields,"data_rows":count,"all_records_parsed":true,
        "check":if placement{"placement_headers_and_numeric_coordinates"}else{"bom_headers_and_record_widths"},
        "component_inventory_compared":false});
    if placement {
        result["coordinate_unit_requested"] = json!("mm");
        result["explicit_mm_values"] = json!(explicit);
        result["coordinate_units_evidence"] = json!(if declared == [Some("mm"), Some("mm")]
            || (count > 0 && explicit == count * 2)
        {
            "file_confirms_mm"
        } else if explicit > 0 {
            "partial_file_labels_plus_api_request"
        } else {
            "api_request_only"
        });
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn multiline_and_escaped_names_preserve_empty_fields_and_original_encoding() {
        let mut bytes = vec![0xff, 0xfe];
        bytes.extend(
            "位号,数量,名称,备注\r\nR1,2,\"a,\"\"b\"\"\npart\",\r\n"
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        );
        let r = validate(&bytes, false).unwrap();
        assert_eq!(r["data_rows"], 1);
        assert_eq!(r["encoding"], "utf-16le");
        assert!(validate(&bytes, true).is_none());
        assert!(validate(b"Designator,Qty\nR1,\"open", false).is_none());
        assert!(validate(b"Designator,Qty\nR1,\"x\"junk", false).is_none());
        assert!(validate(b"Designator,Qty\nR1,2,extra", false).is_none());
    }
    #[test]
    fn native_tab_tables_use_one_separator_for_all_logical_records() {
        let mut raw = vec![0xff, 0xfe];
        raw.extend(
            "No.\tQuantity\tDesignator\tValue\r\n1\t2\tR1,R2\t\"a\tb\"\r\n"
                .encode_utf16()
                .flat_map(u16::to_le_bytes),
        );
        let info = validate(&raw, false).unwrap();
        assert_eq!(info["delimiter"], "tab");
        assert_eq!(info["data_rows"], 1);
        assert_eq!(info["header_columns"], 4);
        let axes = validate(b"Designator\tMid X\tMid Y\r\nU1\t-12.3mm\t1mm", true).unwrap();
        assert_eq!(axes["explicit_mm_values"], 2);
        assert!(validate(b"Designator\tQty\nR1,3", false).is_none());
        assert!(validate(b"Designator\tQty,Name\nR1\t3,xyz", false).is_none());
    }
    #[test]
    fn placement_requires_both_numeric_axes_and_separates_labeled_units_from_requested_units() {
        let r = validate(b"Designator,Mid X,Mid Y\nU1,-2mm,1.5mm", true).unwrap();
        assert_eq!(r["coordinate_units_evidence"], "file_confirms_mm");
        let r = validate(b"Designator,Mid X,Mid Y\nU1,-2,1.5", true).unwrap();
        assert_eq!(r["coordinate_units_evidence"], "api_request_only");
        assert!(validate(b"Designator,Mid X,Mid Y\nU1,3mil,0", true).is_none());
        assert!(validate(b"Designator,Mid X,Mid Y\nU1,NaN,0", true).is_none());
        assert!(validate(b"Designator,Mid X,Mid Y,Mid X\nU1,3,0,3", true).is_none());
        assert_eq!(
            validate(b"Designator,X(mm),Y(mm)\r\n", true).unwrap()["data_rows"],
            0
        );
    }
}
