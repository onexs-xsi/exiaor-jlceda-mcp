use super::*;

fn obs(pcb: bool, parts: Value) -> Observation {
    serde_json::from_value(
        json!({"scope":if pcb{"active_pcb_pads_and_placements"}else{"project_or_parent_netlist"},
        "omitted":0,"parts":parts,"detached":[],"native_digest":"a".repeat(64),
        "pads_part_table":pcb.then_some(true),"opaque_part_entries":0}),
    )
    .unwrap()
}
fn part(r: &str, u: Option<&str>, pins: Value) -> Value {
    json!({"designator":r,"unique_id":u,"identity_conflict":false,"pins_known":true,"pins":pins})
}
fn pin(num: &str, net: &str, kind: &str) -> Value {
    json!({"number":num,"net":net,"kind":kind})
}
fn results(s: &Observation, b: &Observation) -> Value {
    compare::render(
        s,
        b,
        View::All,
        None,
        None,
        &Paging {
            offset: 0,
            limit: 100,
        },
    )
}
#[test]
fn parent_inventory_requires_a_complete_unique_component_and_pin_census() {
    let mut p = part("R3", Some("u1"), json!([pin("01", "NET", "schematic_pin")]));
    p["uid_in_netlist"] = json!(true);
    p["footprint"] = json!({"library_id":"local","id":"pkg"});
    let mut s = obs(false, json!([p]));
    s.scope = Scope::SinglePageParentInventoryVerified;
    assert!(s.valid(false));
    assert!(!s.valid(true));
    s.omitted = 1;
    assert!(!s.valid(false));
    s.omitted = 0;
    s.parts[0].pins[0].number = None;
    assert!(!s.valid(false));
    let mut duplicate = obs(false, json!([p, p]));
    duplicate.scope = Scope::SinglePageParentInventoryVerified;
    assert!(!duplicate.valid(false));
}
#[test]
fn exact_number_and_three_explicit_nets_are_independent() {
    let s = obs(
        false,
        json!([part(
            "U1",
            Some("stable"),
            json!([
                pin("01", "A", "schematic_pin"),
                pin("1", "B", "schematic_pin"),
                pin("2", "C", "schematic_pin")
            ])
        )]),
    );
    let b = obs(
        true,
        json!([part(
            "U1",
            Some("stable"),
            json!([
                pin("01", "A", "physical_pad"),
                pin("01", "A", "pads_terminal"),
                pin("1", "D", "physical_pad"),
                pin("1", "B", "pads_terminal"),
                pin("2", "E", "pads_terminal"),
                pin("2", "E", "physical_pad"),
                pin("", "", "unnumbered_component_hole")
            ])
        )]),
    );
    assert!(s.valid(false) && b.valid(true));
    let report = results(&s, &b);
    let counts = &report["unfiltered_status_counts"];
    for status in [
        "number_and_net_agree",
        "pcb_net_evidence_conflict",
        "declared_net_differs",
        "unnumbered_component_hole",
    ] {
        assert_eq!(counts[status], 1);
    }
    let filtered = compare::render(
        &s,
        &b,
        View::Findings,
        Some("U1"),
        Some("D"),
        &Paging {
            offset: 0,
            limit: 1,
        },
    );
    assert_eq!(filtered["total"], 1);
    assert_eq!(filtered["items"][0]["number"], "1");
    assert_eq!(filtered["unfiltered_status_counts"], *counts);
}
#[test]
fn duplicate_or_crossed_references_cannot_reuse_a_pcb_owner() {
    let s = obs(
        false,
        json!([
            part("U1", Some("two"), json!([])),
            part("U2", Some("one"), json!([]))
        ]),
    );
    let b = obs(
        true,
        json!([
            part("U1", Some("one"), json!([])),
            part("U2", Some("two"), json!([]))
        ]),
    );
    let counts = &results(&s, &b)["unfiltered_status_counts"];
    assert_eq!(counts["identity_conflict"], 2);
    assert_eq!(counts["pcb_component_unpaired"], 2);
    let s = obs(
        false,
        json!([part("U1", None, json!([])), part("U1", None, json!([]))]),
    );
    assert_eq!(
        results(&s, &b)["unfiltered_status_counts"]["identity_ambiguous"],
        2
    );
}
#[test]
fn renamed_pcb_reference_must_be_unique_before_pairing_terminals() {
    let s = obs(
        false,
        json!([part(
            "U1",
            Some("a"),
            json!([pin("1", "N", "schematic_pin")])
        )]),
    );
    let mut b = obs(
        true,
        json!([
            part("U2", Some("a"), json!([pin("1", "N", "physical_pad")])),
            part("U2", Some("b"), json!([]))
        ]),
    );
    let all = results(&s, &b);
    assert_eq!(all["items"][0]["status"], "identity_ambiguous");
    assert_eq!(all["items"][0]["terminal_pairing"], false);
    let pins = compare::render(
        &s,
        &b,
        View::Terminals,
        None,
        None,
        &Paging {
            offset: 0,
            limit: 10,
        },
    );
    assert_eq!(pins["total"], 2);
    assert_eq!(
        pins["unfiltered_status_counts"]["terminal_owner_unpaired"],
        2
    );

    b.parts[1].designator = Some("U3".into());
    let counts = &results(&s, &b)["unfiltered_status_counts"];
    assert_eq!(counts["uid_matches_reference_differs"], 1);
    assert_eq!(counts["no_pcb_declaration_observed"], 1);
}

#[test]
fn duplicate_pin_numbers_and_unknown_inventory_do_not_agree() {
    let s = obs(
        false,
        json!([part(
            "R1",
            None,
            json!([
                pin("1", "N", "schematic_pin"),
                pin("2", "N", "schematic_pin")
            ])
        )]),
    );
    let mut b = obs(
        true,
        json!([part(
            "R1",
            None,
            json!([
                pin("1", "N", "physical_pad"),
                pin("1", "N", "physical_pad"),
                pin("2", "N", "physical_pad")
            ])
        )]),
    );
    b.parts[0].pins_known = false;
    let counts = &results(&s, &b)["unfiltered_status_counts"];
    assert_eq!(counts["reference_match_uid_unverified"], 1);
    assert_eq!(counts["terminal_number_ambiguous"], 1);
    assert_eq!(counts["terminal_inventory_incomplete"], 1);
}
#[test]
fn subset_absence_and_unpaired_net_filter_are_exposed() {
    let mut s = obs(false, json!([]));
    s.scope = Scope::LoadedParentUidSubset;
    s.omitted = 3;
    let b = obs(
        true,
        json!([part("Q8", None, json!([pin("2", "OUT", "physical_pad")]))]),
    );
    let rows = compare::render(
        &s,
        &b,
        View::Findings,
        Some("Q8"),
        Some("OUT"),
        &Paging {
            offset: 0,
            limit: 2,
        },
    );
    assert_eq!(rows["items"][0]["status"], "terminal_owner_unpaired");
    assert_eq!(
        rows["unfiltered_status_counts"]["component_outside_captured_subset_or_absent"],
        1
    );
}
#[test]
fn schema_accepts_the_two_exact_target_shapes() {
    assert!(
        serde_json::from_value::<Capture>(
            json!({"project":"A","project_id":"p","board_id":"b","schematic_id":"s","page_id":"q"})
        )
        .is_ok()
    );
    assert!(serde_json::from_value::<Compare>(json!({"project":"A","project_id":"p","board_id":"b","pcb_id":"b1",
        "capture_id":"pending","view":"terminals","offset":20,"limit":5,"expected_snapshot":"e".repeat(64)})).is_ok());
    assert!(
        serde_json::from_value::<Compare>(
            json!({"project":"A","project_id":"p","board_id":"b","pcb_id":"b1",
        "capture_id":"pending","path":"another-folder"})
        )
        .is_err()
    );
}

fn change_query() -> Compare {
    serde_json::from_value(
        json!({"project":"A","project_id":"p","board_id":"b","pcb_id":"pcb","capture_id":"token",
        "view":"changes","limit":100}),
    )
    .unwrap()
}
fn eco_part(schematic: bool, r: &str, u: &str, pins: Value) -> Value {
    let mut p = part(r, Some(u), pins);
    if schematic {
        p["uid_in_netlist"] = json!(true);
    } else {
        p["source_reference_agrees"] = json!(true);
        for pin in p["pins"].as_array_mut().unwrap() {
            if pin["kind"] == "physical_pad" && pin.get("source_assignment").is_none() {
                pin["source_assignment"] =
                    json!({"status":"agrees","number":pin["number"],"net":pin["net"]});
            }
        }
    }
    p
}
#[test]
fn exact_change_status_intersects_filters_without_changing_global_evidence() {
    let s = obs(
        false,
        json!([
            eco_part(true, "R2", "u", json!([])),
            eco_part(true, "R4", "v", json!([])),
            eco_part(true, "R5", "w", json!([]))
        ]),
    );
    let b = obs(
        true,
        json!([
            eco_part(false, "R1", "u", json!([])),
            eco_part(false, "R3", "v", json!([]))
        ]),
    );
    let mut q = change_query();
    q.change_category = Some(ChangeCategory::Candidate);
    let all = changes::render(&s, &b, &q);
    let signature = q.snapshot("revision", &b).unwrap();
    assert_eq!(all["total"], 3);
    q.change_status = Some(serde_json::from_value(json!("reference_change_candidate")).unwrap());
    q.paging.limit = 1;
    let first = changes::render(&s, &b, &q);
    let selected = q.snapshot("revision", &b).unwrap();
    assert_ne!(signature, selected);
    assert_eq!(first["total"], 2);
    assert_eq!(first["next_offset"], 1);
    assert_eq!(first["items"][0]["status"], "reference_change_candidate");
    assert_eq!(
        first["unfiltered_status_counts"],
        all["unfiltered_status_counts"]
    );
    assert_eq!(first["change_scope"], all["change_scope"]);
    q.paging.offset = 1;
    let second = changes::render(&s, &b, &q);
    assert_ne!(
        second["items"][0]["pcb_unique_id"],
        first["items"][0]["pcb_unique_id"]
    );
    assert_eq!(q.snapshot("revision", &b).unwrap(), selected);
    q.paging.offset = 0;
    q.change_status = Some(changes::ChangeStatus::ComponentAddCandidate);
    assert_ne!(q.snapshot("revision", &b).unwrap(), selected);
    assert_eq!(changes::render(&s, &b, &q)["total"], 1);
    q.change_category = Some(ChangeCategory::Unknown);
    assert_eq!(changes::render(&s, &b, &q)["total"], 0);
    for invalid in [
        "reference_change",
        "REFERENCE_CHANGE_CANDIDATE",
        "uid_and_reference_agree",
    ] {
        assert!(
            serde_json::from_value::<Compare>(json!({
                "project":"A","project_id":"p","board_id":"b","pcb_id":"pcb","capture_id":"token",
                "view":"changes","change_status":invalid
            }))
            .is_err()
        );
    }
}

#[test]
fn eco_source_conflicts_and_missing_evidence_are_local_to_the_affected_pad() {
    let mut bad = pin("01", "N", "physical_pad");
    bad["source_assignment"] = json!({"status":"net_conflict","number":"01","net":"SOURCE"});
    let mut not_bound = pin("2", "N", "physical_pad");
    not_bound["source_assignment"] = json!({"status":"unverified","number":null,"net":null});
    let s = obs(
        false,
        json!([eco_part(
            true,
            "R",
            "uid",
            json!([
                pin("01", "NEW", "schematic_pin"),
                pin("1", "NEW", "schematic_pin"),
                pin("2", "NEW", "schematic_pin")
            ])
        )]),
    );
    let b = obs(
        true,
        json!([eco_part(
            false,
            "R",
            "uid",
            json!([
                bad,
                pin("01", "N", "pads_terminal"),
                pin("1", "N", "physical_pad"),
                pin("1", "N", "pads_terminal"),
                not_bound,
                pin("2", "N", "pads_terminal")
            ])
        )]),
    );
    assert!(b.valid(true));
    let mut q = change_query();
    let all = changes::render(&s, &b, &q);
    for k in [
        "pcb_pad_assignment_conflict",
        "pcb_pad_assignment_unverified",
        "pin_net_change_candidate",
    ] {
        assert_eq!(all["unfiltered_status_counts"][k], 1);
    }
    q.net = Some("SOURCE".into());
    let r = changes::render(&s, &b, &q);
    assert_eq!(r["total"], 1);
    assert_eq!(r["items"][0]["category"], "ambiguous");
    assert_eq!(r["items"][0]["number"], "01");
    assert_eq!(r["items"][0]["evidence"]["pad_assignment"]["net"], "SOURCE");
}
#[test]
fn change_candidates_require_exact_component_identity_and_independent_terminal_evidence() {
    let mut a = eco_part(
        true,
        "U2",
        "stable",
        json!([
            pin("01", "NEW", "schematic_pin"),
            pin("1", "A", "schematic_pin")
        ]),
    );
    let mut z = eco_part(
        false,
        "U1",
        "stable",
        json!([
            pin("01", "OLD", "physical_pad"),
            pin("01", "OLD", "pads_terminal"),
            pin("1", "P", "physical_pad"),
            pin("1", "C", "pads_terminal"),
            pin("", "", "unnumbered_component_hole")
        ]),
    );
    a["footprint"] = json!({"library_id":"lib","id":"f2","project_reference_verified":true});
    z["footprint"] = json!({"library_id":"lib","id":"f1","project_reference_verified":true});
    let s = obs(false, json!([a, eco_part(true, "R1", "plus", json!([]))]));
    let b = obs(true, json!([z, eco_part(false, "C1", "extra", json!([]))]));
    assert!(s.valid(false) && b.valid(true));
    let mut q = change_query();
    let r = changes::render(&s, &b, &q);
    for code in [
        "reference_change_candidate",
        "footprint_reference_change_candidate",
        "pin_net_change_candidate",
        "component_add_candidate",
        "component_extra_candidate",
        "pcb_net_evidence_conflict",
    ] {
        assert_eq!(r["unfiltered_status_counts"][code], 1, "{code}");
    }
    assert_eq!(r["change_scope"]["unnumbered_mounting_holes_excluded"], 1);
    let saved = r["unfiltered_status_counts"].clone();
    q.net = Some("OLD".into());
    q.change_category = Some(ChangeCategory::Candidate);
    let filtered = changes::render(&s, &b, &q);
    assert_eq!(filtered["total"], 1);
    assert_eq!(filtered["items"][0]["number"], "01");
    assert_eq!(filtered["items"][0]["pcb_value"], "OLD");
    assert_eq!(filtered["items"][0]["schematic_value"], "NEW");
    assert_eq!(filtered["unfiltered_status_counts"], saved);
}
#[test]
fn crossed_ids_are_one_ambiguity_and_observational_subsets_never_suggest_removal() {
    let mut s = obs(
        false,
        json!([
            eco_part(true, "U1", "1", json!([])),
            eco_part(true, "U2", "2", json!([]))
        ]),
    );
    s.scope = Scope::LoadedParentUidSubset;
    s.omitted = 2;
    let b = obs(
        true,
        json!([
            eco_part(false, "U2", "1", json!([])),
            eco_part(false, "U1", "2", json!([])),
            eco_part(false, "R1", "r", json!([]))
        ]),
    );
    let mut q = change_query();
    q.designator = Some("U2".into());
    let r = changes::render(&s, &b, &q);
    assert_eq!(r["total"], 1);
    assert_eq!(r["items"][0]["status"], "component_identity_ambiguous");
    assert_eq!(r["items"][0]["pcb_value"]["count"], 2);
    assert_eq!(r["change_scope"]["paired_components"], 0);
    assert_eq!(r["change_scope"]["unpaired_schematic_components"], 2);
    assert_eq!(r["change_scope"]["unpaired_pcb_components"], 3);
    assert_eq!(r["change_scope"]["schematic_omitted"], 2);
    assert_eq!(r["change_scope"]["subset_only"], false);
    assert_eq!(
        r["unfiltered_status_counts"]["component_absence_unverified"],
        1
    );
    assert!(r["unfiltered_status_counts"]["component_extra_candidate"].is_null());
}
#[test]
fn foreign_footprint_namespaces_inferred_uids_blank_nets_and_opaque_terminals_are_not_edits() {
    let mut a = eco_part(
        true,
        "P1",
        "p",
        json!([
            pin("1", "  ", "schematic_pin"),
            pin("2", "NEW", "schematic_pin")
        ]),
    );
    let mut z = eco_part(
        false,
        "P1",
        "p",
        json!([
            pin("1", "NET", "physical_pad"),
            pin("1", "NET", "pads_terminal"),
            pin("2", "OLD", "physical_pad"),
            pin("2", "OLD", "pads_terminal")
        ]),
    );
    a["footprint"] = json!({"library_id":"other","id":"symbol"});
    z["footprint"] = json!({"library_id":"local","id":"symbol"});
    let mut s = obs(false, json!([a]));
    let mut b = obs(true, json!([z]));
    let q = change_query();
    let r = changes::render(&s, &b, &q);
    assert_eq!(
        r["unfiltered_status_counts"]["footprint_namespace_differs"],
        1
    );
    assert_eq!(r["unfiltered_status_counts"]["pin_net_unknown"], 1);
    b.detached.push(Detached {
        reason: "opaque_terminal".into(),
        designator: None,
        number: None,
        net: Some("N".into()),
    });
    assert!(changes::render(&s, &b, &q)["unfiltered_category_counts"]["candidate"].is_null());
    s.parts[0].uid_in_netlist = None;
    let legacy = changes::render(&s, &b, &q);
    assert_eq!(legacy["unfiltered_status_counts"]["uid_pair_unverified"], 1);
}

#[test]
fn subset_scope_and_foreign_footprints_preserve_observed_terminal_evidence() {
    let mut a = eco_part(
        true,
        "U1",
        "u",
        json!([
            pin("01", "SIG", "schematic_pin"),
            pin("1", "NEW", "schematic_pin"),
            pin("2", "", "schematic_pin"),
            pin("3", "GND", "schematic_pin")
        ]),
    );
    let mut z = eco_part(
        false,
        "U1",
        "u",
        json!([
            pin("01", "SIG", "physical_pad"),
            pin("01", "SIG", "pads_terminal"),
            pin("1", "OLD", "physical_pad"),
            pin("1", "OLD", "pads_terminal"),
            pin("2", "", "physical_pad"),
            pin("3", "GND", "physical_pad"),
            pin("", "", "unnumbered_component_hole")
        ]),
    );
    a["footprint"] = json!({"library_id":"a","id":"same"});
    z["footprint"] = json!({"library_id":"b","id":"same"});
    let mut s = obs(
        false,
        json!([
            a,
            eco_part(true, "R1", "r", json!([pin("1", "SIG", "schematic_pin")]))
        ]),
    );
    s.scope = Scope::LoadedParentUidSubset;
    let mut b = obs(
        true,
        json!([
            z,
            eco_part(
                false,
                "R1",
                "r",
                json!([
                    pin("1", "SIG", "physical_pad"),
                    pin("1", "SIG", "pads_terminal")
                ])
            )
        ]),
    );
    let mut q = change_query();
    let all = changes::render(&s, &b, &q);
    let scope = &all["change_scope"];
    assert_eq!(scope["schematic_subset"], true);
    assert_eq!(scope["schematic_omitted"], 0);
    assert_eq!(scope["pads_part_table_present"], true);
    assert_eq!(scope["opaque_pads_part_entries"], 0);
    assert_eq!(scope["subset_only"], true);
    assert_eq!(scope["paired_components"], 2);
    assert_eq!(scope["unpaired_pcb_components"], 0);
    assert_eq!(
        scope["terminal_evidence"],
        json!({
            "number_groups":5,"paired_terminals":5,"net_agree":3,"net_differ":1,"unverified":1,
            "both_empty":1,"unknown_number_observations":0,"incomplete_inventories":0
        })
    );
    assert_eq!(all["items"][0]["status"], "part_scope_incomplete");
    assert_eq!(all["items"][0]["evidence"]["subset_only"], true);
    q.designator = Some("U1".into());
    q.paging.limit = 1;
    let page = changes::render(&s, &b, &q);
    assert_eq!(&page["change_scope"], scope);
    let row = &page["items"][0];
    assert_eq!(row["status"], "footprint_namespace_differs");
    assert_eq!(row["evidence"]["same_designator"], true);
    assert_eq!(
        row["evidence"]["terminal_evidence"],
        json!({
            "number_groups":4,"paired_terminals":4,"net_agree":2,"net_differ":1,"unverified":1,
            "both_empty":1,"unknown_number_observations":0,"incomplete_inventories":0
        })
    );
    q.change_category = Some(ChangeCategory::Candidate);
    let selected = changes::render(&s, &b, &q);
    assert_eq!(&selected["change_scope"], scope);
    assert_eq!(selected["items"][0]["status"], "pin_net_change_candidate");
    assert!(
        selected["items"][0]["evidence"]
            .get("terminal_evidence")
            .is_none()
    );

    b.pads_part_table = Some(false);
    assert_eq!(
        changes::render(&s, &b, &q)["change_scope"]["subset_only"],
        false
    );
}

#[test]
fn project_alias_reports_only_typed_metadata_for_unique_cross_namespace_pairs() {
    fn fp(library: &str, id: &str, owner: Option<&str>) -> Value {
        let mut result = json!({"library_id":library,"id":id});
        if let Some(owner) = owner {
            result["project_metadata_owner"] = json!({"reported_id":owner});
        }
        result
    }
    let private_owner = "unlisted-owner";
    let pairs = [
        (
            fp("project", "a", Some("declared")),
            fp("declared", "a", None),
            "matches_other_reference",
            "schematic",
        ),
        (
            fp("declared", "b", None),
            fp("project", "b", Some(private_owner)),
            "owner_differs",
            "pcb",
        ),
        (
            fp("declared", "c", None),
            fp("project", "c", None),
            "unverified",
            "pcb",
        ),
        (
            fp("one", "d", None),
            fp("two", "d", None),
            "not_applicable",
            "neither",
        ),
        (
            fp("project", "e", Some("declared")),
            fp("declared", "E", None),
            "not_applicable",
            "schematic",
        ),
    ];
    let mut schematic = Vec::new();
    let mut pcb = Vec::new();
    for (i, (a, b, _, _)) in pairs.iter().enumerate() {
        let reference = format!("U{i}");
        let uid = format!("uid-{i}");
        let mut s = eco_part(true, &reference, &uid, json!([]));
        let mut p = eco_part(false, &reference, &uid, json!([]));
        s["footprint"] = a.clone();
        p["footprint"] = b.clone();
        schematic.push(s);
        pcb.push(p);
    }
    let s = obs(false, json!(schematic));
    let b = obs(true, json!(pcb));
    assert!(s.valid(false) && b.valid(true));
    let saved = serde_json::to_string(&b).unwrap();
    assert!(!saved.contains(private_owner));
    assert!(saved.contains(&sha256(private_owner.as_bytes())));
    let restored: Observation = serde_json::from_str(&saved).unwrap();
    assert!(restored.valid(true));
    let mut q = change_query();
    let report = changes::render(&s, &restored, &q);
    assert!(!report.to_string().contains("project_metadata_owner"));
    assert!(!report.to_string().contains(private_owner));
    let summary = &report["change_scope"]["footprint_alias"];
    assert_eq!(
        summary,
        &json!({"pairs":5,"same_asset_id":4,"project_marker_side":{"schematic":2,"pcb":2,"neither":1},
        "project_definition_state":{"matches":0,"differs":0,"not_compared":5},
        "metadata_state":{"matches_other_reference":1,"owner_differs":1,"unverified":1,"not_applicable":2}})
    );
    assert_eq!(
        report["unfiltered_status_counts"]["footprint_namespace_differs"],
        5
    );
    for (i, (_, _, state, side)) in pairs.iter().enumerate() {
        q.designator = Some(format!("U{i}"));
        q.paging.limit = 1;
        let shown = changes::render(&s, &restored, &q);
        let row = &shown["items"][0];
        assert_eq!(&shown["change_scope"]["footprint_alias"], summary);
        assert_eq!(row["category"], "unknown");
        assert_eq!(row["evidence"]["geometry_compared"], false);
        assert_eq!(
            row["evidence"]["footprint_alias"],
            json!({"same_asset_id":i!=4,"project_marker_side":side,
            "project_definition_state":"not_compared",
            "metadata_state":state,"metadata_observations":(i<2).then_some(2),"association_verified":false})
        );
    }
    let mut invalid = serde_json::to_value(&restored).unwrap();
    invalid["parts"][1]["footprint"]["library_id"] = json!("another");
    assert!(
        !serde_json::from_value::<Observation>(invalid)
            .unwrap()
            .valid(true)
    );
}

#[test]
fn project_definition_evidence_is_optional_private_and_independent_of_namespace() {
    let mut a = eco_part(true, "U1", "uid", json!([]));
    let mut b = eco_part(false, "U1", "uid", json!([]));
    let value = sha256(b"observed definition");
    a["footprint"] = json!({"library_id":"source","id":"fp","project_definition_sha256":value});
    b["footprint"] = json!({"library_id":"board","id":"fp","project_definition_sha256":value});
    let mut s = obs(false, json!([a]));
    assert!(!s.valid(false));
    s.project_definitions_requested = true;
    assert!(s.valid(false));
    assert_eq!(s.counts()["project_definitions"], 1);
    for (id, hash, state) in [
        ("fp", Some(value.clone()), "matches"),
        ("fp", Some(sha256(b"other definition")), "differs"),
        ("another", Some(value.clone()), "not_compared"),
        ("fp", None, "not_compared"),
    ] {
        b["footprint"]["id"] = json!(id);
        b["footprint"]["project_definition_sha256"] = json!(hash);
        let mut p = obs(true, json!([b]));
        p.project_definitions_requested = true;
        assert!(p.valid(true));
        let report = changes::render(&s, &p, &change_query());
        let row = &report["items"][0];
        assert_eq!(row["status"], "footprint_namespace_differs");
        assert_eq!(row["category"], "unknown");
        assert_eq!(
            row["evidence"]["footprint_alias"]["project_definition_state"],
            state
        );
        assert_eq!(
            row["evidence"]["footprint_alias"]["association_verified"],
            false
        );
        assert_eq!(
            report["change_scope"]["footprint_alias"]["project_definition_state"][state],
            1
        );
        assert!(!report.to_string().contains(&value));
    }
    s.parts[0]
        .footprint
        .as_mut()
        .unwrap()
        .project_definition_sha256 = Some("invalid".into());
    assert!(!s.valid(false));
}

#[test]
fn verified_same_project_reference_survives_legacy_capture_without_metadata() {
    let mut a = eco_part(true, "U1", "uid", json!([]));
    let mut b = eco_part(false, "U1", "uid", json!([]));
    a["footprint"] = json!({"library_id":"project","id":"fp","project_reference_verified":true});
    b["footprint"] = a["footprint"].clone();
    b["footprint"]["project_metadata_owner"] = json!({"reported_id":"project"});
    let s = obs(false, json!([a]));
    let p = obs(true, json!([b]));
    assert!(s.valid(false) && p.valid(true));
    let report = changes::render(&s, &p, &change_query());
    assert_eq!(report["change_scope"]["paired_components"], 1);
    assert_eq!(report["change_scope"]["footprint_alias"]["pairs"], 0);
    assert!(report["unfiltered_status_counts"]["footprint_reference_change_candidate"].is_null());
}

#[test]
fn repeated_and_unknown_numbers_do_not_inflate_verified_pairs() {
    let mut blank = pin("", "", "physical_pad");
    blank["source_assignment"] = json!({"status":"unverified","number":null,"net":null});
    let s = obs(
        false,
        json!([eco_part(
            true,
            "R1",
            "r",
            json!([
                pin("1", "N", "schematic_pin"),
                pin("2", "N", "schematic_pin")
            ])
        )]),
    );
    let b = obs(
        true,
        json!([eco_part(
            false,
            "R1",
            "r",
            json!([
                pin("1", "N", "physical_pad"),
                pin("1", "N", "physical_pad"),
                pin("1", "N", "pads_terminal"),
                pin("2", "N", "physical_pad"),
                pin("2", "N", "pads_terminal"),
                blank
            ])
        )]),
    );
    assert!(s.valid(false) && b.valid(true));
    let r = changes::render(&s, &b, &change_query());
    assert_eq!(
        r["change_scope"]["terminal_evidence"],
        json!({
            "number_groups":2,"paired_terminals":1,"net_agree":0,"net_differ":0,"unverified":2,
            "both_empty":0,"unknown_number_observations":1,"incomplete_inventories":1
        })
    );
}
