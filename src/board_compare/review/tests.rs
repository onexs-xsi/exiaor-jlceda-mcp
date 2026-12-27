use super::*;

fn pcb() -> Observation {
    serde_json::from_value(json!({"scope":"active_pcb_pads_and_placements","omitted":0,
       "parts":[{"designator":"C1","unique_id":"unit","identity_conflict":false,"pins_known":true,
           "pins":[],"source_reference_agrees":true}],"detached":[],"native_digest":"1".repeat(64),
       "pads_part_table":true,"opaque_part_entries":0}))
    .unwrap()
}

fn baseline() -> Baseline {
    Baseline {
        version: 1,
        capture_id: format!("net-101-{}", "a".repeat(64)),
        pcb_id: "pcb".into(),
        tab_id: "tab".into(),
        tree_digest: "a".repeat(64),
        revision: "b".repeat(64),
        guard: "c".repeat(64),
        snapshot_id: "d".repeat(64),
        observed_at: 120,
        expires: 1001,
        projection: pcb(),
    }
}

fn query() -> EcoReview {
    serde_json::from_value(
        json!({"project":"Synthetic","project_id":"p","board_id":"logic",
        "pcb_id":"pcb","capture_id":baseline().capture_id,"limit":1}),
    )
    .unwrap()
}

#[test]
fn additions_are_checked_across_all_pages_before_any_baseline_difference() {
    let mut live = baseline();
    live.projection.parts.clear();
    let pin = |number: Value, net: Value| json!({"kind":"schematic_pin","number":number,"net":net});
    let part = |id: &str, pins: Value| {
        json!({
            "unique_id":id,"designator":id,"uid_in_netlist":true,"identity_conflict":false,
            "pins_known":true,"pins":pins,"footprint":{"id":"fp","library_id":"project"}
        })
    };
    let mut parts = vec![
        part(
            "R1",
            json!([pin(json!("01"), json!("")), pin(json!("1"), json!("SIG"))]),
        ),
        part("R2", json!([pin(json!("1"), json!("SIG"))])),
    ];
    let mut req = query();
    req.paging.offset = 1;
    let summary = |parts: &[Value], live: &Baseline| {
        let saved: Captured = serde_json::from_value(json!({
            "project":"Synthetic","project_id":"p","window_id":"a".repeat(64),"board_id":"logic",
            "schematic_id":"s","page_id":"page","revision":"c".repeat(64),
            "observation":{"scope":"project_or_parent_netlist","omitted":0,
                "parts":parts,"detached":[],"native_digest":"a".repeat(64),
                "pads_part_table":null,"opaque_part_entries":0}
        }))
        .unwrap();
        assert!(saved.valid() && live.valid());
        let report = req.report(&saved.observation, &live.projection).unwrap();
        evidence_summary(&saved, live, 1, &report)
    };
    let valid = summary(&parts, &live);
    assert_eq!(valid["gaps"], json!([]));
    assert_eq!(valid["new_component_terminals"]["explicit_unassigned"], 1);
    assert_eq!(valid["new_component_terminals"]["candidates"], 2);
    assert_eq!(
        valid["change_scope"]["terminal_evidence"]["number_groups"],
        0
    );

    parts.push(part("J1", json!([])));
    parts.push(part("J2", json!([])));
    parts[3]["pins_known"] = json!(false);
    parts.push(part(
        "J3",
        json!([
            pin(json!("1"), json!("N")),
            pin(json!("1"), json!("N")),
            pin(Value::Null, json!("N")),
            pin(json!(" "), json!("N")),
            pin(json!(" 2"), json!("N"))
        ]),
    ));
    parts.push(part(
        "J4",
        json!([pin(json!("1"), Value::Null), pin(json!("2"), json!("  "))]),
    ));
    let blocked = summary(&parts, &live);
    assert_eq!(blocked["statuses"]["component_add_candidate"], 6);
    assert_eq!(
        blocked["new_component_terminals"],
        json!({
            "candidates":6,"unverified_components":4,"missing_inventories":1,"empty_inventories":1,
            "pin_observations":10,"invalid_numbers":3,"duplicate_number_rows":1,"unknown_nets":2,
            "explicit_unassigned":1
        })
    );
    assert!(
        blocked["gaps"]
            .as_array()
            .unwrap()
            .contains(&json!("new_component_terminals_unverified"))
    );
    let empty = summary(&[], &live);
    assert_eq!(empty["gaps"], json!(["schematic_inventory_empty"]));
    assert_eq!(empty["new_component_terminals"]["candidates"], 0);

    let mut populated = baseline();
    populated.projection.parts[0].footprint = Some(
        serde_json::from_value(
            json!({"id":"fp","library_id":"project","project_reference_verified":true}),
        )
        .unwrap(),
    );
    let extra = summary(&[], &populated);
    assert_eq!(extra["statuses"]["component_extra_candidate"], 1);
    assert_eq!(extra["gaps"], json!(["schematic_inventory_empty"]));

    // The same zero-pin observation on an already paired part is not a new addition.
    let mut paired = part("C1", json!([]));
    paired["unique_id"] = json!("unit");
    let existing = summary(&[paired], &populated);
    assert_eq!(existing["new_component_terminals"]["candidates"], 0);
    assert!(
        !existing["gaps"]
            .as_array()
            .unwrap()
            .contains(&json!("new_component_terminals_unverified"))
    );
}

#[test]
fn changing_either_side_invalidates_the_continuation() {
    let live = baseline();
    let before = page_snapshot("baseline-a", &live.snapshot_id);
    assert_ne!(before, page_snapshot("baseline-b", &live.snapshot_id));
    assert_ne!(before, page_snapshot("baseline-a", &"b".repeat(64)));
}

#[test]
fn row_multiplicity_and_weakened_evidence_survive_page_boundaries() {
    let a = json!({"kind":"terminal","status":"pin_net_change_candidate","number":"01","pcb_value":"SIG",
        "evidence":{"pad_assignment":{"status":"agrees"}}});
    let mut weaker = a.clone();
    weaker["status"] = json!("pcb_pad_assignment_unverified");
    weaker["evidence"]["pad_assignment"] = json!(null);
    let mut out = Vec::new();
    for i in 0..4 {
        let mut old = json!({"items":[a,a]});
        let mut new = json!({"items":[a,weaker]});
        let (totals, page) = difference(
            &mut old,
            &mut new,
            &Paging {
                limit: 1,
                offset: i,
            },
            None,
        )
        .unwrap();
        assert_eq!(
            (totals.remaining, totals.added, totals.disappeared),
            (1, 1, 1)
        );
        assert_eq!(page["total"], 3);
        assert!(page["target_observations"].is_null());
        assert!(
            page["items"]
                .as_array()
                .unwrap()
                .iter()
                .all(|row| row.get("target_observation").is_none())
        );
        assert_eq!(page["next_offset"], json!((i < 2).then_some(i + 1)));
        if i < 3 {
            out.push(page["items"][0].clone());
        } else {
            assert_eq!(page["items"], json!([]));
        }
    }
    for state in ["remaining", "added", "disappeared"] {
        let row = out.iter().find(|v| v["transition"] == state).unwrap();
        assert_eq!(row["number"], "01");
        assert_eq!(
            row["status"] == "pcb_pad_assignment_unverified",
            state == "added"
        );
    }
}
#[test]
fn baseline_roundtrip_requires_the_same_capture_document_tab_and_membership() {
    let old = baseline();
    let mut live: Baseline = serde_json::from_slice(&serde_json::to_vec(&old).unwrap()).unwrap();
    assert!(live.valid() && old.matches(&live));
    live.snapshot_id = "f".repeat(64);
    live.revision = "e".repeat(64);
    assert!(old.matches(&live));
    live.tab_id = "different".into();
    assert!(!old.matches(&live));
    live.tab_id = "tab".into();
    live.tree_digest = "0".repeat(64);
    assert!(!old.matches(&live));
    live.tree_digest = old.tree_digest.clone();
    live.capture_id = format!("net-101-{}", "b".repeat(64));
    assert!(!old.matches(&live));
    live.expires = live.observed_at;
    assert!(!live.valid());
    live.expires = live.observed_at + cache::TTL + 1;
    assert!(!live.valid());
}
#[test]
fn identical_uid_rename_closes_only_the_observed_row_and_keeps_unknown_footprint() {
    let request = query();
    let s: Observation =
        serde_json::from_value(json!({"scope":"project_or_parent_netlist","omitted":0,
        "parts":[{"designator":"C9","unique_id":"unit","identity_conflict":false,"pins_known":true,
            "pins":[],"uid_in_netlist":true}],"detached":[],"native_digest":"a".repeat(64),
        "pads_part_table":null,"opaque_part_entries":0}))
        .unwrap();
    let mut b = baseline();
    let mut old = request.report(&s, &b.projection).unwrap();
    assert_eq!(
        old["unfiltered_status_counts"]["reference_change_candidate"],
        1
    );
    b.projection.parts[0].designator = Some("C9".into());
    let mut new = request.report(&s, &b.projection).unwrap();
    assert_eq!(new["unfiltered_status_counts"]["footprint_unobserved"], 1);
    let saved = Captured {
        project: "Synthetic".into(),
        tab_id: Some("sch-tab".into()),
        project_id: "p".into(),
        window_id: "a".repeat(64),
        board_id: "logic".into(),
        schematic_id: "s".into(),
        page_id: "page".into(),
        revision: "c".repeat(64),
        observation: s,
    };
    let summary = evidence_summary(&saved, &b, 2, &new);
    assert_eq!(summary["schematic_live_verified"], false);
    let gaps = summary["gaps"].as_array().unwrap();
    for reason in [
        "multiple_parent_schematics",
        "footprint_reference_missing",
        "unknown_rows",
    ] {
        assert!(gaps.contains(&json!(reason)));
    }
    let (t, rows) = difference(
        &mut old,
        &mut new,
        &Paging {
            offset: 0,
            limit: 100,
        },
        Some(targets::Index::new(&saved.observation, &b.projection)),
    )
    .unwrap();
    // The surviving evidence now carries a different PCB reference as well.
    assert_eq!(t.remaining, 0);
    assert_eq!(t.added, 1);
    assert_eq!(rows["target_observations"]["matches"], 1);
    assert_eq!(rows["target_observations"]["total"], 1);
    assert!(
        rows["items"].as_array().unwrap().iter().any(
            |i| i["transition"] == "disappeared" && i["status"] == "reference_change_candidate"
        )
    );
}

fn inventory(board: bool, nets: &[(&str, &str)]) -> Observation {
    let mut o = pcb();
    let p = &mut o.parts[0];
    if !board {
        o.scope = Scope::ProjectOrParentNetlist;
        o.pads_part_table = None;
        p.source_reference_agrees = None;
        p.uid_in_netlist = Some(true);
    }
    p.footprint = Some(
        serde_json::from_value(json!({"library_id":"project","id":"fp",
        "project_reference_verified":true}))
        .unwrap(),
    );
    for (number, net) in nets {
        if board {
            if !net.is_empty() {
                p.pins.push(
                    serde_json::from_value(
                        json!({"kind":"pads_terminal","number":number,"net":net}),
                    )
                    .unwrap(),
                );
            }
            p.pins.push(
                serde_json::from_value(json!({"kind":"physical_pad","number":number,"net":net,
                "source_assignment":{"status":"agrees","number":number,"net":net}}))
                .unwrap(),
            );
        } else {
            p.pins.push(
                serde_json::from_value(json!({"kind":"schematic_pin","number":number,"net":net}))
                    .unwrap(),
            );
        }
    }
    assert!(o.valid(board));
    o
}

fn compared(s: &Observation, old: &Observation, now: &Observation, offset: u32) -> Value {
    let q = query();
    assert!(now.valid(true));
    let mut before = q.report(s, old).unwrap();
    let mut current = q.report(s, now).unwrap();
    difference(
        &mut before,
        &mut current,
        &Paging { offset, limit: 1 },
        Some(targets::Index::new(s, now)),
    )
    .unwrap()
    .1
}

#[test]
fn terminal_targets_use_original_candidates_and_complete_counts_even_on_the_last_page() {
    let s = inventory(
        false,
        &[("01", "SIG"), ("1", "VCC"), ("2", "GND"), ("3", "A")],
    );
    let old = inventory(true, &[("01", "P"), ("1", "X"), ("2", "Q"), ("3", "B")]);
    let mut now = inventory(
        true,
        &[("01", "SIG"), ("1", "X"), ("2", "OTHER"), ("3", "A")],
    );
    now.parts[0].pins.last_mut().unwrap().source_assignment = None;
    let mut seen = BTreeMap::new();
    let first = compared(&s, &old, &now, 0);
    let totals = json!({"total":4,"matches":1,"unchanged":1,"differs":1,"unverified":1});
    assert_eq!(first["target_observations"], totals);
    for offset in 0..first["total"].as_u64().unwrap() as u32 {
        let page = compared(&s, &old, &now, offset);
        assert_eq!(page["target_observations"], totals);
        let row = &page["items"][0];
        if row["transition"] == "added" {
            assert!(row.get("target_observation").is_none());
            continue;
        }
        let key = row["number"].as_str().unwrap().to_owned();
        assert!(
            seen.insert(key, row["target_observation"].clone())
                .is_none()
        );
    }
    assert_eq!(seen["01"]["status"], "matches");
    assert_eq!(seen["1"]["status"], "unchanged");
    assert_eq!(seen["2"]["status"], "differs");
    assert_eq!(seen["2"]["observed_value"], "OTHER");
    assert_eq!(seen["3"]["status"], "unverified");
    assert!(seen["3"]["observed_value"].is_null());
}

#[test]
fn new_component_needs_a_unique_identity_footprint_and_independent_terminals() {
    let s = inventory(false, &[("1", "VCC"), ("2", "")]);
    let mut empty = pcb();
    empty.parts.clear();
    let observe = |now: &Observation| {
        let request = query();
        let report = request.report(&s, &empty).unwrap();
        assert!(now.valid(true));
        assert_eq!(report["items"][0]["status"], "component_add_candidate");
        targets::Index::new(&s, now).observe(&report["items"][0])
    };
    assert_eq!(observe(&empty)["status"], "unchanged");
    let mut b = inventory(true, &[("1", "VCC"), ("2", "")]);
    assert_eq!(observe(&b)["status"], "matches");
    assert_eq!(
        observe(&b)["terminals"],
        json!({"expected":2,"matches":2,"differs":0,"unverified":0,"extra":0})
    );
    b.parts[0].footprint.as_mut().unwrap().library_id = "elsewhere".to_string();
    assert_eq!(observe(&b)["reason"], "footprint_unverified");
    b.parts[0].footprint.as_mut().unwrap().library_id = "project".to_string();
    // PAD_NET and the getter still agree, but PADS now declares a third net.
    b.parts[0].pins[0].net = Some("GND".into());
    assert_eq!(observe(&b)["terminals"]["unverified"], 1);
    b.parts[0].pins.remove(0);
    assert_eq!(observe(&b)["reason"], "terminals_unverified");
    b.parts[0].pins.clear();
    assert_eq!(observe(&b)["status"], "unverified");
    let mut b = inventory(true, &[("1", "OTHER"), ("2", "")]);
    assert_eq!(observe(&b)["reason"], "terminals_differ");
    b.parts.extend(pcb().parts);
    assert_eq!(observe(&b)["reason"], "identity_unverified");
    let b = inventory(true, &[("1", "VCC"), ("1", "VCC"), ("2", ""), ("3", "A")]);
    assert_eq!(observe(&b)["terminals"]["extra"], 1);
    assert_eq!(observe(&b)["status"], "unverified");
}

#[test]
fn footprint_target_keeps_namespace_and_current_identity_requirements() {
    let s = inventory(false, &[]);
    let mut old = inventory(true, &[]);
    old.parts[0].footprint.as_mut().unwrap().id = "old".into();
    let mut now = inventory(true, &[]);
    let observations =
        |now: &Observation| compared(&s, &old, now, 0)["target_observations"].clone();
    assert_eq!(observations(&old)["unchanged"], 1);
    assert_eq!(observations(&now)["matches"], 1);
    now.parts[0].footprint.as_mut().unwrap().library_id = "external".into();
    now.parts[0]
        .footprint
        .as_mut()
        .unwrap()
        .project_reference_verified = None;
    assert_eq!(observations(&now)["unverified"], 1);
    let mut now = inventory(true, &[]);
    now.parts[0].source_reference_agrees = Some(false);
    assert_eq!(observations(&now)["unverified"], 1);
    let mut now = inventory(true, &[]);
    let mut alias = pcb();
    alias.parts[0].unique_id = Some("different".into());
    alias.parts[0].designator = Some("c1".into());
    now.parts.extend(alias.parts);
    assert_eq!(observations(&now)["unverified"], 1);
}

#[test]
fn disappearing_extra_part_does_not_certify_deletion() {
    let mut s = inventory(false, &[]);
    s.parts.clear();
    let b = inventory(true, &[]);
    let mut empty = pcb();
    empty.parts.clear();
    assert_eq!(
        compared(&s, &b, &b, 0)["target_observations"]["unchanged"],
        1
    );
    let v = compared(&s, &b, &empty, 0);
    assert_eq!(v["target_observations"]["unverified"], 1);
    assert_eq!(
        v["items"][0]["target_observation"]["reason"],
        "component_unobserved"
    );
}
