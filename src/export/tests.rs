use super::*;

fn request(format: &str, scope: Option<&str>) -> Export {
    serde_json::from_value(json!({"project":"Example","project_id":"project",
        "page_id":"page","schematic_id":"diagram","scope":scope,"format":format,"output":"unused"}))
    .unwrap()
}

#[test]
fn page_selection_and_possible_save_are_independent_checks() {
    for (format, scope) in [
        ("png", Some("page")),
        ("png", Some("schematic")),
        ("pdf", None),
        ("svg", None),
        ("svg", Some("page")),
        ("json", None),
    ] {
        let mut req = request(format, scope);
        assert_eq!(req.validate().err().unwrap().code, "save_scope_required");
        req.confirmed_scope = Some("b".repeat(64));
        assert!(req.validate().unwrap().guarded());
    }
    for format in ["csv", "xlsx", "json"] {
        assert_eq!(
            request(format, Some("page")).validate().err().unwrap().code,
            "invalid_args"
        );
    }
    for format in ["png", "csv", "xlsx"] {
        assert!(!request(format, None).validate().unwrap().guarded());
    }
    assert_eq!(Format::Pdf.plan(None).unwrap().scope, "page");
}

#[test]
fn scope_receipts_distinguish_explicit_pages_from_unscoped_generators() {
    let mut data = json!({"page":{"id":"page","schematic_id":"diagram"},"schematic_id":"diagram",
        "schematic_page_ids":["page","other"],"source_stability":{
            "body_equal":true,"canonical_header_equal":true,"inventory_equal":true}});
    for (scope, expected) in [
        (None, Value::Null),
        (Some("page"), json!(["page"])),
        (Some("schematic"), json!(["page", "other"])),
    ] {
        let req = request("png", scope);
        let plan = req.format.plan(req.scope).unwrap();
        data["method"] = json!(plan.method);
        data["scope"] = json!(plan.scope);
        assert_eq!(req.verify_scope(&plan, &data).unwrap(), expected);
        let mut stale = data.clone();
        stale["schematic_page_ids"] = json!(["page", "page"]);
        assert!(req.verify_scope(&plan, &stale).is_err());
        stale["schematic_page_ids"] = json!(["other"]);
        assert!(req.verify_scope(&plan, &stale).is_err());
        let mut changed = data.clone();
        changed["page"]["schematic_id"] = json!("wrong");
        assert_eq!(
            req.verify_scope(&plan, &changed).unwrap_err().code,
            "target_mismatch"
        );
    }
}

#[test]
fn checks_native_format_before_publishing() {
    let check = |f: Format, b: &[u8]| f.check(b, &Value::Null, "project");
    assert!(check(Format::Png, b"not an image").is_none());
    assert!(check(Format::Svg, b"<svg>").is_none());
    assert!(check(Format::Svg, b"<svg></svg>").is_some());
    assert!(check(Format::Json, br#"{"projectId":"project","components":{}}"#).is_some());
    for v in [
        r#"{}"#,
        r#"[]"#,
        r#"{"projectId":"wrong","components":{}}"#,
        r#"{"projectId":"wrong","projectId":"project","components":{}}"#,
    ] {
        assert!(check(Format::Json, v.as_bytes()).is_none());
    }
    assert_eq!(
        check(Format::Csv, b"\xff\xfeA\x00").unwrap()["check"],
        "text_encoding_only"
    );
    assert!(check(Format::Csv, b"\xff\xfeA").is_none());
    assert_eq!(
        check(Format::Csv, b"Designator,Quantity\nU1,1\n").unwrap()["data_rows"],
        1
    );
    assert!(check(Format::Xlsx, b"PK\x03\x04").is_none());
}

#[test]
fn pdf_checks_the_cross_reference_offset_and_final_marker() {
    let prefix = "%PDF-1.4\n1 0 obj\n<</Type /Catalog>>\nendobj\n";
    let pdf = format!(
        "{prefix}xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer\n<</Size 2 /Root 1 0 R>>\nstartxref\n{}\n%%EOF\n",
        prefix.len()
    );
    let inspect = |s: &str| Format::Pdf.check(s.as_bytes(), &Value::Null, "project");
    assert_eq!(inspect(&pdf).unwrap()["xref"], "table");
    assert!(inspect(&pdf.replace("%%EOF", "")).is_none());
    assert!(inspect(&pdf.replace(&format!("{}\n%%EOF", prefix.len()), "9\n%%EOF")).is_none());
    assert!(inspect(&pdf.replace("trailer", "broken")).is_none());
}
