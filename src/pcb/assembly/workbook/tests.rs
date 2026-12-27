use super::*;

fn parts(rows: &str) -> BTreeMap<String, String> {
    let content = "application/vnd.openxmlformats-officedocument.spreadsheetml";
    BTreeMap::from([
        (
            "[Content_Types].xml".into(),
            format!(
                r#"<Types xmlns="{TYPES}"><Override PartName="/{WORKBOOK}" ContentType="{content}.sheet.main+xml"/><Override PartName="/{WORKSHEET}" ContentType="{content}.worksheet+xml"/><Override PartName="/{STRINGS}" ContentType="{content}.sharedStrings+xml"/></Types>"#
            ),
        ),
        (
            "_rels/.rels".into(),
            format!(
                r#"<Relationships xmlns="{RELS}"><Relationship Id="r1" Type="{OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
            ),
        ),
        (
            "xl/_rels/workbook.xml.rels".into(),
            format!(
                r#"<Relationships xmlns="{RELS}"><Relationship Id="sheet" Type="{OFFICE}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="strings" Type="{OFFICE}/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#
            ),
        ),
        (
            WORKBOOK.into(),
            format!(
                r#"<workbook xmlns="{SHEET}" xmlns:o="{OFFICE}"><sheets><sheet name="Data" sheetId="1" o:id="sheet"/></sheets></workbook>"#
            ),
        ),
        (
            WORKSHEET.into(),
            format!(r#"<worksheet xmlns="{SHEET}">{rows}</worksheet>"#),
        ),
        (
            STRINGS.into(),
            format!(
                r#"<sst xmlns="{SHEET}" uniqueCount="1"><si><r><t xml:space="preserve">  A</t></r><r><t>&amp;中_x005F_x0041_</t></r></si></sst>"#
            ),
        ),
    ])
}

#[test]
fn sparse_values_keep_cell_positions_lexical_values_and_whitespace() {
    let input = parts(
        r#"<dimension ref="A1:D4"/><sheetData>
        <row r="1"><c r="B1" t="s"><v>0</v></c><c r="D1"><v>-0.0100</v></c></row>
        <row r="3"><c t="inlineStr"><is><t>01</t></is></c><c r="C3" t="str"><v>escaped &amp; text</v></c></row>
        </sheetData>"#,
    );
    assert_eq!(
        read_parts(&input).unwrap(),
        vec![
            vec!["", "  A&中_x0041_", "", "-0.0100"],
            vec!["", "", "", ""],
            vec!["01", "", "escaped & text", ""],
            vec!["", "", "", ""]
        ]
    );
}

#[test]
fn inline_only_sheet_needs_no_shared_strings_or_declared_dimension() {
    let mut p = parts(
        r#"<sheetData><row><c t="inlineStr"><is><t>002</t></is></c><c r="C1" t="inlineStr"><is/></c></row></sheetData>"#,
    );
    p.remove(STRINGS);
    for key in ["[Content_Types].xml", "xl/_rels/workbook.xml.rels"] {
        let xml = p.get_mut(key).unwrap();
        let pos = xml.find("sharedStrings").unwrap();
        let from = xml[..pos].rfind('<').unwrap();
        let to = pos + xml[pos..].find("/>").unwrap() + 2;
        xml.replace_range(from..to, "");
    }
    assert_eq!(read_parts(&p).unwrap(), vec![vec!["002", "", ""]]);
}

#[test]
fn cells_must_belong_to_the_single_internal_visible_sheet() {
    let valid = parts(r#"<sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData>"#);
    for (part, a, b) in [
        (
            "xl/_rels/workbook.xml.rels",
            "Target=\"worksheets/sheet1.xml\"",
            "TargetMode=\"External\" Target=\"worksheets/sheet1.xml\"",
        ),
        (
            "_rels/.rels",
            "Target=\"xl/workbook.xml\"",
            "Target=\"../xl/workbook.xml\"",
        ),
        (WORKBOOK, "o:id=\"sheet\"", "o:id=\"strings\""),
        (WORKBOOK, "sheetId=\"1\"", "state=\"hidden\" sheetId=\"1\""),
        (
            WORKBOOK,
            "</sheets>",
            "<sheet name=\"Other\" sheetId=\"2\" o:id=\"sheet\"/></sheets>",
        ),
        (WORKSHEET, "<v>0</v>", "<f>1+1</f><v>0</v>"),
        (WORKSHEET, "<v>0</v>", "<v>1</v>"),
        (
            STRINGS,
            "uniqueCount=\"1\"",
            "uniqueCount=\"1\" count=\"2\"",
        ),
        (WORKSHEET, "<row r=\"1\">", "<row hidden=\"1\" r=\"1\">"),
        (
            WORKSHEET,
            "<sheetData>",
            "<dimension ref=\"B1:C2\"/><sheetData>",
        ),
        (
            WORKSHEET,
            "<sheetData>",
            "<dimension ref=\"A1:DX80001\"/><sheetData>",
        ),
        (WORKSHEET, "</c>", "</c><c r=\"A1\"><v>2</v></c>"),
        (
            WORKSHEET,
            "</sheetData>",
            "</sheetData><sheetPr><worksheet><sheetData/></worksheet></sheetPr>",
        ),
        ("[Content_Types].xml", ".worksheet+xml", ".chartsheet+xml"),
    ] {
        let mut bad = valid.clone();
        let value = bad.get_mut(part).unwrap();
        assert!(value.contains(a));
        *value = value.replace(a, b);
        assert!(read_parts(&bad).is_none(), "{part}: {a}");
    }
}

#[test]
fn dtd_and_repeated_shared_string_expansion_are_bounded() {
    let reference = |n| format!(r#"<c r="A{n}" t="s"><v>0</v></c>"#);
    let grid = (1..=9)
        .map(|i| format!("<row>{}</row>", reference(i)))
        .collect::<String>();
    let mut input = parts(&format!("<sheetData>{grid}</sheetData>"));
    input.insert(
        STRINGS.into(),
        format!(
            r#"<sst xmlns="{SHEET}"><si><t>{}</t></si></sst>"#,
            "x".repeat(TEXT / 8)
        ),
    );
    assert!(read_parts(&input).is_none());
    let dtd = format!(
        r#"<!DOCTYPE sst [<!ENTITY injected "fake">]><sst xmlns="{SHEET}"><si><t>&injected;</t></si></sst>"#
    );
    assert!(shared_strings(&dtd).is_none());
    let empty = format!("<!-- harmless prolog -->\n<!DOCTYPE sst><sst xmlns=\"{SHEET}\"/>");
    assert!(shared_strings(&empty).is_none());
}
