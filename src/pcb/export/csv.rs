use serde_json::{Value, json};
use std::{borrow::Cow, collections::HashSet};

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
#[derive(Clone, Copy, Default)]
enum Column {
    #[default]
    Missing,
    Present(usize),
    Ambiguous,
}

impl Column {
    fn find(headers: &[String], labels: &[&str]) -> Self {
        let mut hits = headers
            .iter()
            .enumerate()
            .filter(|(_, s)| labels.contains(&s.as_str()));
        match (hits.next(), hits.next()) {
            (None, _) => Self::Missing,
            (Some((i, _)), None) => Self::Present(i),
            _ => Self::Ambiguous,
        }
    }
    fn index(self) -> Option<usize> {
        if let Self::Present(i) = self {
            Some(i)
        } else {
            None
        }
    }
    fn state(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::Present(_) => "present",
            Self::Ambiguous => "ambiguous",
        }
    }
    fn value(self, row: &[String]) -> &str {
        self.index().map_or("", |i| row[i].trim())
    }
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

#[derive(Default)]
struct CoordinatePair {
    axes: [Column; 2],
    units: [Option<&'static str>; 2],
    numeric: usize,
    mm: usize,
    other_unit: usize,
}

impl CoordinatePair {
    fn new(headers: &[String], bare: &[String], x: &[&str], y: &[&str]) -> Self {
        let axes = [Column::find(bare, x), Column::find(bare, y)];
        let units = axes.map(|c| c.index().and_then(|i| split_unit(&headers[i]).1));
        Self {
            axes,
            units,
            ..Self::default()
        }
    }
    fn columns(&self) -> &'static str {
        use Column::*;
        match self.axes {
            [Ambiguous, _] | [_, Ambiguous] => "ambiguous",
            [Present(_), Present(_)] => "both",
            [Missing, Missing] => "missing",
            _ => "partial",
        }
    }
    // Return the number of axes with mm evidence and whether a known
    // non-mm unit appeared. Unknown/missing optional pairs never fail a file.
    fn observe(&mut self, row: &[String]) -> Option<(usize, bool)> {
        let mut mm = 0;
        let mut other = false;
        for (axis, header) in self.axes.into_iter().zip(self.units) {
            let raw = row[axis.index()?].trim().to_ascii_lowercase();
            let (number, cell) = split_unit(&raw);
            if !number.parse::<f64>().ok()?.is_finite() {
                return None;
            }
            mm += usize::from(cell == Some("mm") || header == Some("mm"));
            other |= [header, cell].into_iter().flatten().any(|u| u != "mm");
        }
        self.numeric += 1;
        if other {
            self.other_unit += 1;
        } else if mm == 2 {
            self.mm += 1;
        }
        Some((mm, other))
    }
    fn summary(&self, rows: usize) -> Value {
        json!({"columns":self.columns(),"numeric_pairs":self.numeric,"unreadable_pairs":rows-self.numeric,
            "explicit_mm_pairs":self.mm,"non_mm_or_conflicting_pairs":self.other_unit,
            "unit_unconfirmed_pairs":self.numeric-self.mm-self.other_unit})
    }
}

#[derive(Default)]
struct Placement {
    ids: HashSet<String>,
    id_bytes: usize,
    ids_limited: bool,
    duplicates: usize,
    mid: CoordinatePair,
    reference: CoordinatePair,
    pad: CoordinatePair,
    side: Column,
    mount: Column,
    rotation: Column,
    top: usize,
    bottom: usize,
    smd: usize,
    non_smd: usize,
    angles: [usize; 5],
}

impl Placement {
    fn headers(names: &[String]) -> Self {
        let bare: Vec<_> = names.iter().map(|s| split_unit(s).0.to_owned()).collect();
        Self {
            mid: CoordinatePair::new(
                names,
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
            ),
            reference: CoordinatePair::new(
                names,
                &bare,
                &["refx", "referencex", "参考点x"],
                &["refy", "referencey", "参考点y"],
            ),
            pad: CoordinatePair::new(names, &bare, &["padx", "焊盘x"], &["pady", "焊盘y"]),
            side: Column::find(names, &["layer", "side", "层", "板面", "贴装面"]),
            mount: Column::find(names, &["smd", "是否贴片"]),
            rotation: Column::find(
                names,
                &[
                    "rotation",
                    "rotation(deg)",
                    "rotation(°)",
                    "rotation(度)",
                    "旋转",
                    "角度",
                    "旋转角度",
                ],
            ),
            ..Self::default()
        }
    }

    fn observe(&mut self, row: &[String], designator: &str) -> Option<usize> {
        let (mm, other) = self.mid.observe(row)?;
        if other {
            return None;
        }
        let _ = self.reference.observe(row);
        let _ = self.pad.observe(row);
        if !self.ids_limited {
            if self.ids.contains(designator) {
                self.duplicates += 1;
            } else if self.ids.len() >= 65_536 || self.id_bytes + designator.len() > 2 * 1024 * 1024
            {
                self.ids_limited = true;
                self.ids = HashSet::new();
            } else {
                self.id_bytes += designator.len();
                self.ids.insert(designator.to_owned());
            }
        }
        match placement_side(self.side.value(row)) {
            Some("top") => self.top += 1,
            Some("bottom") => self.bottom += 1,
            _ => {}
        }
        match self.mount.value(row).to_ascii_lowercase().as_str() {
            "yes" | "true" | "1" | "smd" | "是" => self.smd += 1,
            "no" | "false" | "0" | "non-smd" | "非贴片" | "否" => self.non_smd += 1,
            _ => {}
        }
        let raw = self.rotation.value(row).to_ascii_lowercase();
        let angle = raw
            .strip_suffix('°')
            .or_else(|| raw.strip_suffix("deg"))
            .unwrap_or(&raw)
            .trim_end();
        if let Ok(v) = angle.parse::<f64>()
            && v.is_finite()
        {
            let bucket = [0.0, 90.0, 180.0, 270.0]
                .iter()
                .position(|&a| v == a)
                .unwrap_or(4);
            self.angles[bucket] += 1;
        }
        Some(mm)
    }
    fn summary(&self, n: usize) -> Value {
        let [a, b, c, d, other] = self.angles;
        json!({"designators":{"complete":!self.ids_limited,
                "distinct":(!self.ids_limited).then_some(self.ids.len()),"duplicate_rows":(!self.ids_limited).then_some(self.duplicates)},
            "side":{"column":self.side.state(),"top":self.top,"bottom":self.bottom,"unknown":n-self.top-self.bottom},
            "mount":{"column":self.mount.state(),"smd":self.smd,"non_smd":self.non_smd,"unknown":n-self.smd-self.non_smd},
            "rotation":{"column":self.rotation.state(),"deg_0":a,"deg_90":b,"deg_180":c,"deg_270":d,
                "other":other,"unknown":n-self.angles.iter().sum::<usize>()},
            "coordinate_pairs":{"mid":self.mid.summary(n),"reference":self.reference.summary(n),"pad":self.pad.summary(n)},
            "coordinate_origin_checked":false,"component_inventory_compared":false})
    }
}

pub(super) fn validate(bytes: &[u8], placement: bool) -> Option<Value> {
    scan(Input::Csv(bytes), placement, false, |_, _, _| Some(()))
}

fn placement_side(cell: &str) -> Option<&'static str> {
    match cell.to_ascii_lowercase().as_str() {
        "top" | "toplayer" | "top layer" | "top side" | "t" | "顶层" | "顶面" => Some("top"),
        "bottom" | "bottomlayer" | "bottom layer" | "bottom side" | "b" | "底层" | "底面" => {
            Some("bottom")
        }
        _ => None,
    }
}

pub(in crate::pcb) enum Input<'a> {
    Csv(&'a [u8]),
    /// Native worksheet cells, including the header. No CSV unquoting or delimiter inference.
    Rows(Vec<Vec<String>>),
}

/// Consume exact reference cells, optional declared BOM quantity, and recognized CPL side.
/// The ordinary export receipt is unchanged.
pub(in crate::pcb) fn visit(
    input: Input<'_>,
    placement: bool,
    observe: impl FnMut(&str, Option<&str>, Option<&'static str>) -> Option<()>,
) -> Option<Value> {
    scan(input, placement, true, observe)
}

fn header_separator(s: &str) -> Option<char> {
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
    sep
}

pub(super) fn test_points(bytes: &[u8]) -> Option<Value> {
    let (encoding, text) = decode(bytes)?;
    let separator = header_separator(&text)?;
    let mut layout: Option<(usize, [usize; 2])> = None;
    let mut count = 0usize;
    records(&text, separator, |row| {
        if let Some((width, [x, y])) = layout {
            if count >= 100_000 || row.len() != width {
                return None;
            }
            for cell in [x, y] {
                let raw = row.get(cell)?.as_str().trim().to_ascii_lowercase();
                if !split_unit(&raw).0.parse::<f64>().ok()?.is_finite() {
                    return None;
                }
            }
            count += 1;
        } else {
            if !(6..=1024).contains(&row.len()) {
                return None;
            }
            let names: Vec<_> = row
                .iter()
                .map(|cell| cell.trim().to_ascii_lowercase())
                .collect();
            let index = |name: &str| Column::find(&names, &[name]).index();
            // These six columns identify the native report. Neither a BOM
            // reference nor a pick-and-place midpoint is a test-point key.
            for name in ["number", "net", "layer", "hole size"] {
                index(name)?;
            }
            layout = Some((row.len(), [index("center x")?, index("center y")?]));
        }
        Some(())
    })?;
    let (width, _) = layout?;
    Some(
        json!({"check":"test_point_csv_records","report_kind":"test_points","encoding":encoding,
        "delimiter":if separator=='\t'{"tab"}else{"comma"},"header_columns":width,
        "all_records_parsed":true,"data_rows":count,"numeric_coordinate_rows":count,"header_only":count==0,
        "coordinate_units_checked":false,"coordinate_origin_checked":false,"test_point_inventory_compared":false}),
    )
}

fn scan(
    input: Input<'_>,
    placement: bool,
    compare: bool,
    mut observe: impl FnMut(&str, Option<&str>, Option<&'static str>) -> Option<()>,
) -> Option<Value> {
    let mut fields = 0;
    let mut ref_col = 0;
    let mut quantity = Column::Missing;
    let mut placement_data = None;
    let mut count = 0usize;
    let mut explicit = 0usize;
    let mut consume = |row: &[String]| {
        if fields == 0 {
            if row.len() < 2 {
                return None;
            }
            let names: Vec<_> = row.iter().map(|s| clean(s)).collect();
            ref_col = Column::find(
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
            )
            .index()?;
            if placement {
                let data = Placement::headers(&names);
                if data.mid.columns() != "both"
                    || data.mid.units.iter().flatten().any(|u| *u != "mm")
                {
                    return None;
                }
                placement_data = Some(data);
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
            // A CPL often also has a Footprint or Name column. Its reference
            // rows cannot serve as independent BOM evidence.
            if compare && !placement && Placement::headers(&names).mid.columns() == "both" {
                return None;
            }
            quantity = Column::find(&names, &["quantity", "qty", "数量", "用量"]);
            return Some(());
        }
        if row.len() != fields || !compare && row[ref_col].trim().is_empty() {
            return None;
        }
        if let Some(data) = &mut placement_data {
            explicit += data.observe(row, row[ref_col].trim())?;
            observe(&row[ref_col], None, placement_side(data.side.value(row)))?;
        } else {
            let declared = match quantity {
                Column::Missing => None,
                Column::Present(i) => Some(row[i].trim()),
                Column::Ambiguous => Some(""),
            };
            observe(&row[ref_col], declared, None)?;
        }
        count += 1;
        Some(())
    };
    let (encoding, delimiter) = match input {
        Input::Csv(bytes) => {
            let (encoding, text) = decode(bytes)?;
            let separator = header_separator(&text)?;
            records(&text, separator, consume)?;
            (
                Some(encoding),
                Some(if separator == '\t' { "tab" } else { "comma" }),
            )
        }
        Input::Rows(mut rows) => {
            // The native workbook can retain an empty formatting row at the
            // end. A missing reference in any populated row is still evidence.
            while rows
                .last()
                .is_some_and(|row| row.iter().all(String::is_empty))
            {
                rows.pop();
            }
            for row in rows {
                if row.len() > 1024
                    || row.iter().any(|cell| {
                        cell.len() > 1024 * 1024
                            || cell
                                .chars()
                                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                    })
                {
                    return None;
                }
                consume(&row)?;
            }
            (None, None)
        }
    };
    if fields == 0 {
        return None;
    }
    let mut result = json!({"encoding":encoding,"delimiter":delimiter,"header_columns":fields,"data_rows":count,"all_records_parsed":true,
        "check":if placement{"placement_headers_and_numeric_coordinates"}else{"bom_headers_and_record_widths"},
        "component_inventory_compared":false});
    if let Some(data) = placement_data {
        result["placement_summary"] = data.summary(count);
        result["explicit_mm_values"] = json!(explicit);
        // Only native export knows that an API request specified millimetres.
        if compare {
            return Some(result);
        }
        result["coordinate_unit_requested"] = json!("mm");
        result["coordinate_units_evidence"] = json!(if data.mid.units == [Some("mm"), Some("mm")]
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
    fn material_or_placement_reports_are_not_test_point_reports() {
        for other in [
            b"Designator,Quantity,Footprint\nR1,1,Small\n".as_slice(),
            b"Designator,Mid X,Mid Y,Layer,Rotation\nR1,1,2,Top,90\n",
            b"PK\x03\x04",
            b"",
        ] {
            assert!(test_points(other).is_none());
        }
    }
    #[test]
    fn native_test_point_header_only_is_a_valid_report_with_unknown_board_coverage() {
        let header = b"Number,Net,Center X,Center Y,Layer,Hole Size";
        assert_eq!(
            test_points(header).unwrap(),
            json!({"check":"test_point_csv_records",
            "report_kind":"test_points","encoding":"utf-8","delimiter":"comma","header_columns":6,
            "data_rows":0,"numeric_coordinate_rows":0,"header_only":true,"all_records_parsed":true,
            "coordinate_units_checked":false,"coordinate_origin_checked":false,"test_point_inventory_compared":false})
        );
        for invalid in [
            "Number,Net,Center X,Center X,Layer,Hole Size",
            "Number,Net,Center X,Center Y,Layer,Hole Size,Net",
            "Number,Net,Center X,Center Y,Layer,Hole Size\n1,N,,3,Top,",
            "Number,Net,Center X,Center Y,Layer,Hole Size\n1,N,4,Inf,Top,",
            "Number,Net,Center X,Center Y,Layer,Hole Size\n1,N,4,3,Top",
        ] {
            assert!(test_points(invalid.as_bytes()).is_none());
        }
    }
    #[test]
    fn test_point_csv_accepts_reordered_columns_and_quoted_extra_data_without_publishing_cells() {
        let table = "Net\tNumber\tLayer\tCenter Y\tHole Size\tCenter X\tComment\r\n信号\t1\tTop\t-1.5\t\t2.5mm\t\"line1\nline2\"";
        let bytes: Vec<_> = [0xff, 0xfe]
            .into_iter()
            .chain(table.encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        let check = test_points(&bytes).unwrap();
        assert_eq!(check["encoding"], "utf-16le");
        assert_eq!(check["delimiter"], "tab");
        assert_eq!(check["header_columns"], 7);
        assert_eq!(check["data_rows"], 1);
        assert_eq!(check["numeric_coordinate_rows"], 1);
        assert_eq!(check["header_only"], false);
        assert_eq!(check["coordinate_units_checked"], false);
        assert!(!check.to_string().contains("信号"));
    }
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

    #[test]
    fn placement_summary_counts_only_observed_rows_and_distinguishes_each_axis_pair() {
        let data = concat!(
            "Designator,Mid X,Mid Y,Ref X(mm),Ref Y(mm),Pad X,Pad Y,Layer,Rotation,SMD\r\n",
            " PRIVATE1 ,1mm,2mm,3,4,5mil,6mil,Top,0,Yes\r\n",
            "PRIVATE1,1mm,2mm,3mil,4,5mm,6,Bottom,90deg,No\r\n",
            "private1,-1,0,3,,5mm,6mm,Inner1,180°,maybe\r\n",
            "PRIVATE2,0,0,3,4,,,顶层,270,是\r\n",
            "PRIVATE3,0,0,3,4,5,6,底层,-90,false\r\n",
            "PRIVATE4,0,0,?,4,5,Inf,,?,\r\n"
        );
        let check = validate(data.as_bytes(), true).unwrap();
        let p = &check["placement_summary"];
        assert_eq!(check["explicit_mm_values"], 4);
        assert_eq!(
            p["designators"],
            json!({"complete":true,"distinct":5,"duplicate_rows":1})
        );
        assert_eq!(
            p["side"],
            json!({"column":"present","top":2,"bottom":2,"unknown":2})
        );
        assert_eq!(
            p["mount"],
            json!({"column":"present","smd":2,"non_smd":2,"unknown":2})
        );
        assert_eq!(
            p["rotation"],
            json!({"column":"present","deg_0":1,"deg_90":1,"deg_180":1,"deg_270":1,"other":1,"unknown":1})
        );
        for (key, numeric, mm, non_mm, unknown) in [
            ("mid", 6, 2, 0, 4),
            ("reference", 4, 3, 1, 0),
            ("pad", 4, 1, 1, 2),
        ] {
            assert_eq!(
                p["coordinate_pairs"][key],
                json!({"columns":"both","numeric_pairs":numeric,
                "unreadable_pairs":6-numeric,"explicit_mm_pairs":mm,"non_mm_or_conflicting_pairs":non_mm,
                "unit_unconfirmed_pairs":unknown})
            );
        }
        assert_eq!(p["coordinate_origin_checked"], false);
        assert_eq!(p["component_inventory_compared"], false);
        assert!(!p.to_string().to_lowercase().contains("private"));
    }

    #[test]
    fn absent_ambiguous_or_partial_optional_columns_do_not_block_native_files() {
        let check = validate(
            b"Designator,X,Y,Ref X,Ref X,Ref Y,Pad X,Layer,Side\nX,0,1,4,4,5,6,Top,Top",
            true,
        )
        .unwrap();
        let p = &check["placement_summary"];
        assert_eq!(p["coordinate_pairs"]["reference"]["columns"], "ambiguous");
        assert_eq!(p["coordinate_pairs"]["pad"]["columns"], "partial");
        assert_eq!(
            p["side"],
            json!({"column":"ambiguous","top":0,"bottom":0,"unknown":1})
        );
        assert_eq!(p["mount"]["column"], "missing");
        assert_eq!(p["rotation"]["unknown"], 1);
        let empty = validate(b"Designator,X,Y\n", true).unwrap();
        assert_eq!(
            empty["placement_summary"]["coordinate_pairs"]["pad"]["columns"],
            "missing"
        );
        assert_eq!(empty["placement_summary"]["designators"]["distinct"], 0);
        assert!(
            validate(b"Designator,Qty\nX,2", false)
                .unwrap()
                .get("placement_summary")
                .is_none()
        );
    }

    #[test]
    fn designator_limit_suppresses_partial_totals_without_losing_other_counts() {
        let raw = "Designator,X,Y,Layer"
            .split(',')
            .map(clean)
            .collect::<Vec<_>>();
        let row = ["X", "1mm", "2mm", "Top"].map(String::from);
        let mut placement = Placement::headers(&raw);
        placement.id_bytes = 2 * 1024 * 1024;
        assert_eq!(placement.observe(&row, "X"), Some(2));
        let summary = placement.summary(1);
        assert_eq!(
            summary["designators"],
            json!({"complete":false,"distinct":null,"duplicate_rows":null})
        );
        assert_eq!(summary["side"]["top"], 1);
        assert_eq!(summary["coordinate_pairs"]["mid"]["explicit_mm_pairs"], 1);
    }
}
