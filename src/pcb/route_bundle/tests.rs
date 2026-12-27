use super::*;

fn base() -> Value {
    let lanes: Vec<_> = (0..3)
        .map(|i| {
            json!({"net":format!("N{i}"),"line_width":4,
        "start":{"x":0,"y":20*i},"end":{"x":100,"y":20*i+30},
        "start_pad":{"component_id":"U","pad_id":format!("Up{i}")},
        "end_pad":{"component_id":"V","pad_id":format!("Vp{i}")}})
        })
        .collect();
    json!({"project":"board","project_id":"p","pcb_id":"b","axis":"x","layer":1,"bend":"orthogonal",
        "lanes":lanes,"min_lane_gap_mil":5,"min_foreign_copper_gap_mil":4,"min_outline_gap_mil":1})
}
fn read(v: Value) -> Inspect {
    serde_json::from_value(v).unwrap()
}
#[test]
fn choosing_another_station_moves_the_bend_without_moving_endpoints_or_accepting_old_copper() {
    let mut input = base();
    for i in 0..3 {
        input["lanes"][i]["start"]["y"] = json!(i * 60);
        input["lanes"][i]["end"]["y"] = json!(i * 60 + 20);
    }
    let middle = plan::choose(&read(input.clone())).unwrap();
    assert_eq!(middle.planning["station_choice"], "middle");
    assert!(middle.planning["requested_station_choice"].is_null());
    assert_eq!(middle.points[0][1].x, 50.);
    for (station, x) in [("first_quarter", 25.), ("last_quarter", 75.)] {
        input["station_choice"] = json!(station);
        let plan = plan::choose(&read(input.clone())).unwrap();
        assert!(plan.met);
        assert_eq!(plan.points[0][1].x, x);
        assert_eq!(plan.planning["requested_station_choice"], station);
        assert_eq!(plan.planning["station_choice"], station);
        assert_eq!(plan.planning["candidate_limit"], 7);
    }
    input["lanes"][0]["completed_ids"] = json!(["old-middle-lead"]);
    let pinned = read(input);
    let plan = plan::choose(&pinned).unwrap();
    let rows:Vec<_>=plan.points[0].windows(2).enumerate().map(|(i,p)|json!({
        "index":i,"kind":"add_track","net":"N0","from_layer":1,"to_layer":1,"relation_count":0,
        "geometry":{"start":p[0],"end":p[1],"line_width":4}
    })).collect();
    let mut observed = json!({"state":"blocked","steps":rows});
    observed["steps"][0]["geometry"]["end"] = json!(middle.points[0][1]);
    observed["steps"][0]["bound_id"] = json!("old-middle-lead");
    observed["steps"][0]["status"] = json!("bound");
    assert!(
        pinned
            .lane_observation(0, &plan.points[0], &observed)
            .is_err()
    );
}
#[test]
fn stagger_moves_bends_without_reordering_pads_and_every_pair_is_checked() {
    let q = read(base());
    q.validate().unwrap();
    let d = plan::choose(&q).unwrap();
    assert!(d.met);
    assert!(d.planning["candidates_evaluated"].as_u64().unwrap() > 1);
    assert_ne!(d.planning["stagger_mil"], 0.);
    assert_eq!(d.pairs.len(), 3);
    for (i, g) in d.points.iter().enumerate() {
        assert_eq!(g.first(), Some(&q.lanes[i].start));
        assert_eq!(g.last(), Some(&q.lanes[i].end));
        assert!(g.len() <= 4);
        assert!(d.pairs[i]["nominal_gap_mil"].as_f64().unwrap() >= 5.);
    }
    let mut v = base();
    v["lanes"][1]["completed_ids"] = json!(["actual"]);
    assert_eq!(plan::choose(&read(v)).unwrap().points, d.points);
}
#[test]
fn swapped_terminals_and_duplicate_pads_do_not_get_a_plan() {
    let mut v = base();
    v["lanes"][1]["end"]["y"] = json!(25);
    assert!(plan::choose(&read(v)).is_err());
    let mut v = base();
    v["lanes"][1]["start_pad"]["pad_id"] = json!("Up0");
    assert!(read(v).validate().is_err());
}
#[test]
fn touching_copper_stays_blocked_and_reverse_axis_diagonals_preserve_centers() {
    let mut v = base();
    v["min_foreign_copper_gap_mil"] = json!(0);
    v["min_lane_gap_mil"] = json!(0);
    for i in 0..3 {
        v["lanes"][i]["start"]["y"] = json!(4 * i);
        v["lanes"][i]["end"]["y"] = json!(4 * i);
    }
    let d = plan::choose(&read(v)).unwrap();
    assert!(!d.met);
    assert_eq!(d.planning["candidates_evaluated"], 1);
    assert_eq!(d.pairs[0]["violations"], 1);
    let mut v = base();
    v["axis"] = json!("y");
    v["bend"] = json!("diagonal45");
    for i in 0..3 {
        v["lanes"][i]["start"] = json!({"x":20*i,"y":100});
        v["lanes"][i]["end"] = json!({"x":20*i+4,"y":0});
    }
    let d = plan::choose(&read(v)).unwrap();
    assert!(d.met);
    assert_eq!(d.planning["primary_sign"], -1);
    for p in d.points {
        assert!(p.windows(2).all(|s| s[1].y < s[0].y));
        assert!(
            p.windows(2)
                .any(|s| (s[1].x - s[0].x) == 4. && (s[1].y - s[0].y) == -4.)
        );
    }
}

#[test]
fn ready_is_insufficient_without_owner_local_identity_and_the_expected_prefix() {
    let mut v = base();
    for i in 0..3 {
        v["lanes"][i]["end"]["y"] = json!(i * 20);
    }
    let q = read(v);
    let d = plan::choose(&q).unwrap();
    let l = &q.lanes[0];
    let anchor = |r: &PadRef, p: Point| {
        json!({"pad_id":r.pad_id,"component_id":r.component_id,"state":"met","candidate_count":1,"requested_at":p,
        "observed_at":p,"observed_net":l.net,"requested_layer":1,"observed_layer":1,"pad_number":"0","source_local_id":"p0"})
    };
    let row = json!({"index":0,"kind":"add_track","from_layer":1,"to_layer":1,"net":l.net,
        "geometry":{"start":l.start,"end":l.end,"line_width":l.line_width},"bound_id":null,"status":"pending","relation_count":2,
        "route_constraints":{"met":true,"start_pad":anchor(&l.start_pad,l.start),"end_pad":anchor(&l.end_pad,l.end),
        "outline":{"state":"met","nominal_gap_mil":5},"foreign_copper":{"state":"met"}}});
    let mut r = json!({"state":"ready","revision":"r","next":{"id":"pcb.preview","index":0,"args":{"expected_revision":"r"}},"steps":[row]});
    assert!(q.lane_observation(0, &d.points[0], &r).unwrap().0);
    r["steps"][0]["route_constraints"]["end_pad"]["source_local_id"] = json!("different");
    assert!(!q.lane_observation(0, &d.points[0], &r).unwrap().0);
    r["steps"][0]["route_constraints"]["end_pad"]["source_local_id"] = json!("p0");
    r["state"] = json!("blocked");
    r["next"] = Value::Null;
    let s = &mut r["steps"][0];
    s["status"] = json!("blocked");
    s["reason"] = json!("requested_route_constraint_not_met");
    s["route_constraints"]["met"] = json!(false);
    s["route_constraints"]["outline"] = json!({"state":"unverified","reason":"single_outline_unverified","detail":"outline_read_failed"});
    let (clear, lane) = q.lane_observation(0, &d.points[0], &r).unwrap();
    assert!(!clear);
    assert_eq!(lane["issues"][0]["outline_detail"], "outline_read_failed");
    assert_eq!(
        lane["issues"][0]["outline_reason"],
        "single_outline_unverified"
    );
}
