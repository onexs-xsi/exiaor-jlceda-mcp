use super::*;

fn req() -> Value {
    json!({"project":"work","project_id":"p","pcb_id":"b","component_ids":["A","B"],
    "layout":{"kind":"grid","origin":{"x":0,"y":0},"columns":4,"rows":2,"pitch_x_mil":10,"pitch_y_mil":20}})
}
fn draft(input: Value) -> Draft {
    serde_json::from_value(input).unwrap()
}
fn movement(id: &str, x: i32, y: i32) -> Value {
    json!({"id":id,"designator":id,"from":{"at":{"x":2,"y":3},"rotation":90,"layer":2},
    "to":{"at":{"x":x,"y":y},"rotation":90}})
}

#[test]
fn grid_handoff_must_preserve_order_orientation_and_declared_slots() {
    let d = draft(req());
    d.check().unwrap();
    assert!(d.match_targets(&[movement("A", 20, 0), movement("B", 10, 20)]));
    assert!(!d.match_targets(&[movement("A", 20, 0), movement("B", 10, 0)]));
    assert!(!d.match_targets(&[movement("B", 20, 0), movement("A", 10, 20)]));
    assert!(!d.match_targets(&[movement("A", 20, 0), movement("B", 9, 20)]));
    let mut bad = movement("B", 10, 20);
    bad["to"]["rotation"] = json!(0);
    assert!(!d.match_targets(&[movement("A", 20, 0), bad]));
}

#[test]
fn moving_and_fixed_sets_must_be_distinct_and_candidate_count_is_bounded() {
    let mut r = req();
    r["fixed_ids"] = json!(["A"]);
    assert!(draft(r.clone()).check().is_err());
    r["fixed_ids"] = json!(["F"]);
    r["layout"]["rows"] = json!(4097);
    assert!(draft(r.clone()).check().is_err());
    r["layout"] = json!({"kind":"distribute","axis":"x","start_mil":2,"end_mil":2});
    assert!(draft(r.clone()).check().is_err());
    r["layout"] = json!({"kind":"align","axis":"x","coordinate_mil":4});
    r["forbidden_rects"] = json!([{"min":{"x":4,"y":2},"max":{"x":4,"y":5}}]);
    assert!(draft(r).check().is_err());
}
