use super::*;

#[test]
fn combined_observation_preserves_outer_board_and_rejects_conflicting_evidence() {
    let observation_json = json!({
        "tab":"t","revision":"a".repeat(64),"parts":[],
        "bom":"YWFh".repeat(700_000),"placement":"YmJi".repeat(700_000)
    });
    let bytes = serde_json::to_vec(&observation_json).unwrap();
    let encoded = STANDARD.encode(miniz_oxide::deflate::compress_to_vec_zlib(&bytes, 1));
    let mut envelope = json!({
        "pcb":{"id":"b"},
        "bundle":{"encoded":encoded,"size":bytes.len(),
            "transfer":{"method":"zlib_base64","crc32":crate::export::transfer::crc32(&bytes)}}
    });
    let mut restored = observation(envelope.clone()).unwrap();
    assert_eq!(
        restored.as_object_mut().unwrap().remove("pcb").unwrap()["id"],
        "b"
    );
    assert_eq!(restored, observation_json);
    envelope["parts"] = json!([]);
    assert!(observation(envelope.clone()).is_err());
    envelope.as_object_mut().unwrap().remove("parts");
    envelope["bundle"]["size"] = json!(bytes.len() - 1);
    assert!(observation(envelope).is_err());
}

fn observed(id: &str, name: Option<&str>, side: &str, bom: bool) -> Observed {
    Observed {
        id: id.into(),
        designator: name.map(str::to_owned),
        side: Some(side.into()),
        in_bom: Some(bom),
        evidence: if name.is_some() {
            "id_and_designator"
        } else {
            "designator_unverified"
        }
        .into(),
    }
}

#[test]
fn compares_grouped_bom_to_individual_placement_and_keeps_independent_reasons() {
    let parts = [
        observed("a", Some("R1"), "top", true),
        observed("b", Some("R2"), "bottom", true),
        observed("c", Some("M1"), "top", false),
        observed("d", Some("R3"), "top", true),
        observed("e", Some("R4"), "top", true),
        observed("f", Some("R4"), "top", true),
    ];
    let mut tables = table::Tables::board(&parts);
    tables
        .read(
            "数量\t位号\t名称\n2\tR1,R2\t\"参数\n备注\"\n1\tR4\t阻\n1\tR4\t阻".as_bytes(),
            false,
        )
        .unwrap();
    tables
        .read(
            b"Designator,Mid X,Mid Y,Layer\nR1,0,1,Top\nR2,1,2,Top\nM1,2,3,Top\nX1,0,0,Bottom",
            true,
        )
        .unwrap();
    let (rows, summary) = tables.report(&parts);
    let row = |name: &str| rows.iter().find(|r| r["designator"] == name).unwrap();
    assert_eq!(row("R1")["status"], "matched");
    assert_eq!(row("R2")["status"], "side_conflict");
    assert_eq!(row("M1")["status"], "excluded");
    assert_eq!(
        row("R3")["reasons"],
        json!(["absent_from_bom", "absent_from_placement"])
    );
    assert_eq!(
        row("R4")["reasons"],
        json!(["duplicate_board", "duplicate_bom", "absent_from_placement"])
    );
    assert_eq!(row("X1")["reasons"], json!(["absent_on_board"]));
    assert_eq!(summary["rows"], 6);
}

#[test]
fn preserves_unknown_identity_and_avoids_inventing_component_ranges_or_mount_exemptions() {
    let parts = [
        observed("a", Some("R1"), "top", true),
        observed("b", None, "bottom", false),
    ];
    let mut tables = table::Tables::board(&parts);
    tables.read(b"Designator,Qty\nR1-R8,8\n,1", false).unwrap();
    tables
        .read(
            b"Designator,X,Y,Layer,SMD\nR1,0,0,top,no\nX1,0,0,bottom,no",
            true,
        )
        .unwrap();
    let (rows, summary) = tables.report(&parts);
    assert_eq!(summary["bom_unresolved_rows"], 2);
    assert_eq!(summary["board_designator_unverified"], 1);
    assert_eq!(rows[0]["reasons"], json!(["bom_references_incomplete"]));
    assert_eq!(rows[1]["reasons"], json!(["board_identity_incomplete"]));
    assert!(rows[2]["designator"].is_null());
    assert!(rows[2]["bom_count"].is_null());
}

#[test]
fn mismatched_qty_preserves_literals_but_cannot_prove_missing_or_unique() {
    let parts = [
        observed("a", Some("X-1"), "top", true),
        observed("b", Some("x-1"), "top", true),
    ];
    let mut tables = table::Tables::board(&parts);
    tables.read(b"Designator,Qty\nX-1,2", false).unwrap();
    tables
        .read(b"Designator,X,Y,Layer\nX-1,1,2,Top\nx-1,1,3,Top", true)
        .unwrap();
    let (rows, summary) = tables.report(&parts);
    assert_eq!(summary["bom_unresolved_rows"], 1);
    assert_eq!(rows[0]["bom_count"], 1);
    assert_eq!(rows[1]["bom_count"], 0);
    assert!(rows.iter().all(|r| r["status"] == "unknown"));
}

#[test]
fn rejects_cpl_supplied_as_bom_and_changed_local_input() {
    let mut tables = table::Tables::default();
    let cpl = b"Designator,Mid X,Mid Y,Footprint\nR1,0,0,F";
    assert!(tables.read(cpl, false).is_err());
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("选定.csv");
    fs::write(&path, b"Designator,Qty\nA1,1").unwrap();
    let old = input(&path).unwrap();
    fs::write(&path, b"Designator,Qty\nB1,1").unwrap();
    assert_eq!(
        table_bytes(Some(&path), Some(old), &Value::Null),
        Err(STALE)
    );
    let sheet = path.with_extension("XLSX");
    assert_eq!(selected(None, Some(&sheet)), Ok(Some(sheet.as_path())));
    assert_eq!(selected(Some(&path), Some(&sheet)), Err(LOCAL));
    assert_eq!(selected(Some(&sheet), None), Err(LOCAL));
    assert_eq!(selected(None, Some(&path)), Err(LOCAL));
    assert_eq!(selected(None, Some(Path::new("local.xlsx"))), Err(LOCAL));
    assert!(workbook::rows(b"Designator,Qty\nB1,1").is_none());
}

#[test]
fn a_provably_unassigned_footprint_does_not_hide_named_component_matches() {
    let mut unassigned = observed("fid", None, "top", false);
    unassigned.evidence = "unassigned_designator".into();
    let parts = [unassigned, observed("part", Some("D1"), "top", true)];
    let mut tables = table::Tables::board(&parts);
    tables.read(b"Designator,Qty\nD1,1", false).unwrap();
    tables
        .read(b"Designator,X,Y,Layer\nD1,0,0,Top", true)
        .unwrap();
    let (rows, summary) = tables.report(&parts);
    assert_eq!(summary["board_designator_unassigned"], 1);
    assert_eq!(summary["board_designator_unverified"], 0);
    assert_eq!(rows[0]["status"], "matched");
    assert_eq!(rows[1]["reasons"], json!(["unassigned_designator"]));
}
