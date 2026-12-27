use super::*;
use std::fs;

fn component(designator: &str, code: &str, model: &str, package: &str, flag: &str) -> Value {
    json!({"props":{"Designator":designator,"Supplier Part":code,"Manufacturer Part":model,
        "FootprintName":package,"Add into BOM":flag,"ignored":"private-payload"},"pinInfoMap":{}})
}

fn sample() -> Value {
    json!({"projectId":"p","version":"2","components":{
        "a":component("R1","C1","M1","0603","yes"),
        "b":component("R2","C1","M1","0603","yes"),
        "c":component("R2","C2","M2","0402","yes"),
        "d":component("","C2","M3","0603","yes"),
        "e":component("C1","C3","","","unknown"),
        "f":component("C2","C3","","","no"),
        "g":component("X1","","","0603","yes"),
        "h":component("X2","","","0603","yes")
    }})
}

fn receipt() -> Value {
    json!({"editor":{"project":"示例","project_id":"p","editor_version":"4","window_id":"private-window"},
        "page":{"id":"s","name":"示例页"},"schematic_id":"diagram","page_ids":["s","t"],
        "source_stability":{"started_at":"2026-01-01T00:00:00Z","finished_at":"2026-01-01T00:00:01Z"},
        "save_scope":{"scope_id":"private-scope","open_documents":["unrelated"]},
        "format_check":{"check":"native"},"scope_basis":"schematic_context","coverage_verified":false})
}

fn expectations() -> Vec<Expected> {
    serde_json::from_value(json!([
        {"supplier_part":"C1","quantity":2,"manufacturer_part":"M1","footprint":"0603"},
        {"supplier_part":"C2","quantity":2},
        {"supplier_part":"C3","quantity":1},
        {"supplier_part":"C4","quantity":1}
    ]))
    .unwrap()
}

#[test]
fn input_requires_an_exact_target_grant_and_distinct_bounded_codes() {
    let args = json!({"project":"示例","project_id":"p","page_id":"s","format":"html","output":"unused.html",
        "confirmed_scope":"a".repeat(64),"expected":[{"supplier_part":"C1","quantity":0}]});
    let parse = |v| serde_json::from_value::<Report>(v);
    parse(args.clone()).unwrap().validate().unwrap();
    for k in ["confirmed_scope", "page_id", "project_id", "output"] {
        let mut v = args.clone();
        v.as_object_mut().unwrap().remove(k);
        assert!(parse(v).is_err());
    }
    for (k, x) in [
        ("confirmed_scope", json!("invalid")),
        (
            "expected",
            json!([{"supplier_part":"C1","quantity":1},{"supplier_part":"C1","quantity":2}]),
        ),
        ("expected", json!([{"supplier_part":" C1","quantity":1}])),
        (
            "expected",
            json!([{"supplier_part":"C1","quantity":1,"footprint":""}]),
        ),
    ] {
        let mut v = args.clone();
        v[k] = x;
        assert!(parse(v).unwrap().validate().is_err());
    }
    let mut v = args;
    v["expected"][0]["quantity"] = json!(-1);
    assert!(parse(v).is_err());
}

#[test]
fn equal_totals_across_variants_and_unknown_bom_flags_are_not_matches() {
    let report = analysis::analyze(&sample(), &expectations()).unwrap();
    let s = &report["summary"];
    assert_eq!(s["components"], 8);
    assert_eq!(s["bom_parts"], 6);
    assert_eq!(s["bom_groups"], 5);
    assert_eq!(s["missing_designators"], 1);
    assert_eq!(s["repeated_designators"], 1);
    assert_eq!(s["unknown_bom_flags"], 1);
    assert_eq!(s["excluded"], 1);
    assert_eq!(s["missing_supplier_parts"], 2);
    assert_eq!(s["supplier_part_conflicts"], 1);
    let checks = &report["expectations"];
    assert_eq!(checks[0]["status"], "observed_equal");
    assert_eq!(checks[1]["observed_quantity"], 2);
    assert_eq!(checks[1]["quantity_check"], "unresolved");
    assert_eq!(checks[2]["excluded"], 1);
    assert_eq!(checks[2]["unknown_bom_flags"], 1);
    assert_eq!(checks[2]["status"], "unresolved");
    assert_eq!(checks[3]["status"], "not_observed");
    let findings = report["findings"].as_array().unwrap();
    assert!(
        findings
            .iter()
            .any(|r| r["issue"] == "repeated_designator" && r["ids"] == json!(["b", "c"]))
    );
    assert!(
        findings
            .iter()
            .any(|r| r["issue"] == "supplier_part_conflict"
                && r["fields"] == json!(["manufacturer_part", "footprint"]))
    );
    let mut expected = expectations();
    expected[0].manufacturer_part = Some("wrong".into());
    expected[0].quantity = 3;
    let other = analysis::analyze(&sample(), &expected[..1]).unwrap();
    let row = &other["expectations"][0];
    assert_eq!(row["quantity_check"], "different");
    assert_eq!(row["manufacturer_part_check"], "different");
    assert_eq!(row["footprint_check"], "observed_equal");
    assert!(
        other["bom"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["listed"] == false)
    );
}

#[test]
fn blank_fields_are_not_conflicts_and_missing_networks_are_not_empty_strings() {
    let mut doc = sample();
    let c = &mut doc["components"];
    c["d"] = component("R3", "C2", "", "0402", "yes");
    c["a"]["pinInfoMap"] = json!({"one":{"number":"01","net":"A"},"two":{"number":"2","net":""},
        "three":{"number":"3"},"four":{"number":"4","net":"B"},
        "five":{"number":"5","net":" \t\u{3000}"},"six":{"number":"6","net":"\u{feff}"}});
    c["b"]["pinInfoMap"] = json!({"one":{"number":"1","net":"B"}});
    c["c"]["pinInfoMap"] = Value::Null;
    let report = analysis::analyze(&doc, &expectations()).unwrap();
    let s = &report["summary"];
    assert_eq!(s["supplier_part_conflicts"], 0);
    assert_eq!(s["pins"], 7);
    assert_eq!(s["nets"], 2);
    assert_eq!(s["single_pin_nets"], 1);
    assert_eq!(s["pins_without_net"], 1);
    assert_eq!(s["unknown_pin_nets"], 3);
    let pin_numbers = |issue: &str| {
        report["findings"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|f| f["issue"] == issue && f["id"] == "a")
            .flat_map(|f| f["pins"].as_array().unwrap())
            .map(|p| p["number"].as_str().unwrap())
            .collect::<std::collections::BTreeSet<_>>()
    };
    assert_eq!(pin_numbers("pin_without_net"), ["2"].into_iter().collect());
    assert_eq!(
        pin_numbers("pin_net_unknown"),
        ["3", "5", "6"].into_iter().collect()
    );
    assert_eq!(s["missing_pin_maps"], 1);
    assert_eq!(report["expectations"][1]["status"], "unresolved");
}

#[test]
fn html_is_inert_and_json_has_the_same_source_and_summary_without_scope_secrets() {
    let mut doc = sample();
    doc["components"]["a"]["props"]["Designator"] = json!("</td><script>alert('x')</script>&");
    let mut meta = receipt();
    meta["page"]["name"] = json!("</header><img src=x>");
    let native = serde_json::to_vec(&doc).unwrap();
    let mut html_receipt = meta.clone();
    let bytes = generate(&native, &mut html_receipt, &expectations(), Format::Html).unwrap();
    let html = String::from_utf8(bytes).unwrap();
    assert!(html.contains("default-src 'none'"));
    assert!(html.contains("@media print"));
    assert!(html.contains("&lt;script&gt;"));
    assert!(html.contains("&lt;img src=x&gt;"));
    assert!(!html.contains("<img") && !html.contains("<script"));
    assert!(html.contains(&outputs::sha256(&native)));
    assert!(html.ends_with("</html>"));
    let json = generate(&native, &mut meta, &expectations(), Format::Json).unwrap();
    let text = std::str::from_utf8(&json).unwrap();
    for hidden in [
        "private-window",
        "private-payload",
        "private-scope",
        "unrelated",
    ] {
        assert!(!html.contains(hidden) && !text.contains(hidden));
    }
    let report: Value = serde_json::from_slice(&json).unwrap();
    assert_eq!(report["summary"], html_receipt["summary"]);
    assert_eq!(report["source"]["coverage_verified"], false);
    assert_eq!(report["source"]["context_pages"], 2);
    assert!(report["source"]["host_saved"].is_null());
    assert_eq!(meta["netlist_sha256"], outputs::sha256(&native));
    assert!(meta.get("format_check").is_none());
}

#[test]
fn reject_cross_project_or_ambiguous_records_before_publishing() {
    for input in [
        r#"{"version":"2","projectId":"q","components":{}}"#,
        r#"{"version":"2","projectId":"p","components":{"x":{"props":{},"props":{}}}}"#,
        r#"{"version":"2","projectId":"p","components":{"x":{}}}"#,
        r#"{"version":"2","projectId":"p","components":{"x":{"props":{"Designator":[]}}}}"#,
    ] {
        assert_eq!(
            generate(input.as_bytes(), &mut receipt(), &[], Format::Json),
            Err(INVALID)
        );
    }
}

#[test]
fn publish_checks_readback_and_rejects_an_intervening_destination() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("器件核对.html");
    let checked = outputs::check_file(&path, "html").unwrap();
    let mut meta = receipt();
    let source_bytes = sample().to_string().len();
    meta["transfer"] = json!({"method":"inline_base64","payload_bytes":source_bytes,
        "blob_crc32_verified":false});
    let bytes = generate(
        sample().to_string().as_bytes(),
        &mut meta,
        &[],
        Format::Html,
    )
    .unwrap();
    let result = export::publish(&path, &checked, "html", &bytes, meta.clone()).unwrap();
    assert_eq!(result["sha256"], outputs::sha256(&fs::read(&path).unwrap()));
    assert_eq!(result["netlist_bytes"], source_bytes);
    assert_eq!(result["netlist_transfer"]["payload_bytes"], source_bytes);
    assert!(result.get("transfer").is_none());
    assert_eq!(result["bytes"], bytes.len());
    assert_eq!(result["verified"], true);
    let other = dir.path().join("other.html");
    let checked = outputs::check_file(&other, "html").unwrap();
    fs::write(&other, b"existing").unwrap();
    assert_eq!(
        export::publish(&other, &checked, "html", &bytes, meta),
        Err(outputs::EXISTS)
    );
    assert_eq!(fs::read(&other).unwrap(), b"existing");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}
