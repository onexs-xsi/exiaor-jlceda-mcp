//! Compare an existing component instance to one system-library candidate without placing it.
use std::collections::{BTreeMap, BTreeSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    paging::Paging,
    parts,
    schematic::{invalid, page_error},
};

const QUERY: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/substitution.js")
);

#[derive(Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Counts of observed risks and unavailable comparisons.
    #[default]
    Summary,
    /// Instance fields versus system catalog fields, defaults and placement assumptions.
    Fields,
    /// Number-keyed terminal differences, existing/projected contact counts and disconnection risks.
    Pins,
    /// Page individual observed or projected terminals, including repeated or empty pin numbers.
    Terminals,
    /// Geometrical contacts at current and projected pin locations on this page.
    Contacts,
    /// Available unit names of the candidate symbol.
    Units,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// Exact project name in the selected desktop window.
    project: String,
    /// Exact project UUID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active schematic page UUID.
    page_id: String,
    /// Existing ordinary component primitive ID on that page.
    id: String,
    /// Exact system-library device UUID from parts.search.
    device_id: String,
    /// Required exact LCSC supplier part code of the candidate.
    expected_part: String,
    /// Exact candidate unit. A multi-unit candidate without a selection has unknown pin geometry.
    sub_part: Option<String>,
    #[serde(default)]
    view: View,
    /// Exact pin number filter for pins, terminals and contacts. The empty string selects unnumbered pins.
    pin_number: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}
#[derive(Deserialize, Serialize)]
struct Pin {
    id: Option<String>,
    number: String,
    name: Option<String>,
    direction: Value,
    rotation: Option<f64>,
    no_connect: Option<bool>,
    at: Option<[f64; 2]>,
    relative: Option<[f64; 2]>,
    local: Option<[f64; 2]>,
}
#[derive(Deserialize)]
struct Snapshot {
    placed: Value,
    candidate: Value,
    live: Vec<Pin>,
    proposed: Option<Vec<Pin>>,
    pad_numbers: Option<Vec<String>>,
    reasons: Vec<String>,
    contacts: Vec<Value>,
    contact_scope: Option<Value>,
    observed_at: String,
}
type Coordinate = [u64; 2];
fn key(p: [f64; 2]) -> Coordinate {
    p.map(|n| if n == 0.0 { 0 } else { n.to_bits() })
}
fn contact_key(row: &Value) -> Option<Coordinate> {
    let coordinates = row["at"].as_array()?;
    if coordinates.len() != 2 {
        return None;
    }
    Some(key([coordinates[0].as_f64()?, coordinates[1].as_f64()?]))
}
fn position_match(a: Option<[f64; 2]>, b: Option<[f64; 2]>) -> Option<bool> {
    let (a, b) = (a?, b?);
    let scale = [a[0], a[1], b[0], b[1]]
        .into_iter()
        .map(f64::abs)
        .fold(1.0, f64::max);
    Some((a[0] - b[0]).hypot(a[1] - b[1]) <= 64. * f64::EPSILON * scale)
}
fn comparison(a: &Value, b: &Value) -> &'static str {
    if a.is_null() || b.is_null() {
        "unknown"
    } else if a == b {
        "same_reported_value"
    } else {
        "different"
    }
}

impl Snapshot {
    fn fields(&self) -> Vec<Value> {
        let (a, b) = (&self.placed, &self.candidate);
        let mut rows = Vec::new();
        for field in [
            "part",
            "manufacturer",
            "model",
            "name",
            "unit",
            "bom",
            "pcb",
            "designator",
        ] {
            let interpretation = match field {
                "designator" => "placed_designator_vs_library_template",
                "name" => "placed_display_name_vs_library_device_name",
                "bom" | "pcb" => "instance_setting_vs_candidate_default",
                "unit" => "placed_unit_vs_selected_unit",
                _ => "reported_value",
            };
            rows.push(json!({"field":field,"current":a[field],"candidate":b[field],"comparison":comparison(&a[field],&b[field]),"interpretation":interpretation}));
        }
        for field in ["symbol", "footprint"] {
            rows.push(
                json!({"field":field,"current":a[field],"candidate":b[field],
                "comparison":comparison(&a[field]["name"],&b[field]["name"]),
                "interpretation":"labels_compared; placed IDs may be document-local"}),
            );
        }
        rows.push(json!({"field":"placement","current":{"at":a["at"],"rotation":a["rotation"],"mirror":a["mirror"]},
            "interpretation":"Model keeps this same anchor, rotation and mirror. Candidate pin locations are predictions."}));
        rows
    }

    fn analyze(&self, q: &Inspect) -> Result<Value, Problem> {
        let mut grouped = BTreeMap::<&str, (Vec<&Pin>, Vec<&Pin>)>::new();
        let mut at = BTreeMap::<Coordinate, (BTreeSet<&str>, BTreeSet<&str>)>::new();
        for p in &self.live {
            grouped.entry(&p.number).or_default().0.push(p);
            if let Some(pos) = p.at {
                at.entry(key(pos)).or_default().0.insert(&p.number);
            }
        }
        for p in self.proposed.iter().flatten() {
            grouped.entry(&p.number).or_default().1.push(p);
            if let Some(pos) = p.at {
                at.entry(key(pos)).or_default().1.insert(&p.number);
            }
        }
        let mut pad_counts = BTreeMap::<&str, usize>::new();
        for num in self.pad_numbers.iter().flatten() {
            *pad_counts.entry(num).or_default() += 1;
        }
        let mut counts = BTreeMap::<Coordinate, usize>::new();
        for contact in &self.contacts {
            *counts
                .entry(contact_key(contact).ok_or(INVALID_REPLY)?)
                .or_default() += 1;
        }
        let contacts = |p: Option<&Pin>| {
            p.and_then(|p| p.at)
                .map(|pos| *counts.get(&key(pos)).unwrap_or(&0))
        };
        let mut risks = BTreeMap::new();
        let mut rows = Vec::new();
        for (number, (live, proposed)) in grouped {
            let old = (live.len() == 1).then(|| live[0]);
            let new = (proposed.len() == 1).then(|| proposed[0]);
            let (old_hits, new_hits) = (contacts(old), contacts(new));
            let same = position_match(old.and_then(|p| p.at), new.and_then(|p| p.at));
            let risk = if self.proposed.is_none() {
                "candidate_geometry_unknown"
            } else if number.trim().is_empty() {
                "unnumbered_pin"
            } else if live.len() > 1 || proposed.len() > 1 {
                "ambiguous_number"
            } else {
                match (old, new, same) {
                    (Some(_), None, _) if old_hits.is_some_and(|n| n > 0) => {
                        "contacted_pin_number_removed"
                    }
                    (Some(_), None, _) => "pin_number_removed",
                    (None, Some(_), _) if new_hits.is_some_and(|n| n > 0) => {
                        "added_pin_at_existing_contact"
                    }
                    (None, Some(_), _) => "pin_number_added",
                    (Some(o), Some(n), Some(true))
                        if o.name
                            .as_ref()
                            .zip(n.name.as_ref())
                            .is_some_and(|(a, b)| a != b)
                            || comparison(&o.direction, &n.direction) == "different" =>
                    {
                        "same_position_changed_pin_label_or_type"
                    }
                    (Some(_), Some(_), Some(true)) => "number_and_position_retained",
                    (Some(_), Some(_), Some(false)) if old_hits.is_some_and(|n| n > 0) => {
                        "moved_from_existing_contact"
                    }
                    (Some(_), Some(_), Some(false)) if new_hits.is_some_and(|n| n > 0) => {
                        "moved_to_existing_contact"
                    }
                    (Some(_), Some(_), Some(false)) => "pin_position_moved",
                    _ => "pin_position_unknown",
                }
            };
            *risks.entry(risk).or_insert(0usize) += 1;
            if q.view == View::Pins && q.pin_number.as_deref().is_none_or(|s| s == number) {
                rows.push(json!({"number":number,"current_instances":live.len(),
                    "candidate_instances":self.proposed.as_ref().map(|_|proposed.len()),"current":old,"candidate":new,
                    "current_contact_hits":old_hits,"projected_contact_hits":new_hits,"risk":risk,
                    "candidate_pads_with_number":self.pad_numbers.as_ref().map(|_|pad_counts.get(number).copied().unwrap_or(0)),
                    "name_comparison":old.zip(new).map(|(o,n)|comparison(&json!(o.name),&json!(n.name))),
                    "direction_comparison":old.zip(new).map(|(o,n)|comparison(&o.direction,&n.direction))}));
            }
            if q.view == View::Terminals && q.pin_number.as_deref().is_none_or(|s| s == number) {
                for (side, pins) in [("placed", live), ("projected", proposed)] {
                    for p in pins {
                        rows.push(json!({"side":side,"pin":p}));
                    }
                }
            }
        }
        match q.view{
            View::Contacts=>{
                let mut ordered=self.contacts.iter().collect::<Vec<_>>();
                ordered.sort_by_cached_key(|r|r.to_string());
                let mut total=0usize;
                for contact in ordered{
                    let labels=at.get(&contact_key(contact).ok_or(INVALID_REPLY)?).ok_or(INVALID_REPLY)?;
                    if q.pin_number.as_deref().is_some_and(|n|!labels.0.contains(n) && !labels.1.contains(n)){continue;}
                    if total>=q.paging.offset as usize && rows.len()<q.paging.limit as usize {
                        let mut row=contact.clone();
                        row["current_pin_numbers"]=json!(labels.0);
                        row["projected_pin_numbers"]=json!(labels.1);
                        rows.push(row);
                    }
                    total+=1;
                }
                let end=u64::from(q.paging.offset)+rows.len() as u64;
                return Ok(json!({"items":rows,"total":total,"offset":q.paging.offset,
                    "next_offset":(end<total as u64).then_some(end)}));
            }
            View::Summary=>rows.push(json!({"current_pins":self.live.len(),"candidate_pins":self.proposed.as_ref().map(Vec::len),
                "candidate_pads":self.pad_numbers.as_ref().map(Vec::len),"risks_by_pin_number":risks,
                "current_no_connect_marks":self.live.iter().filter(|p|p.no_connect==Some(true)).count(),
                "missing_current_no_connect_state":self.live.iter().filter(|p|p.no_connect.is_none()).count()})),
            View::Fields=>rows=self.fields(),
            View::Units=>rows=self.candidate["units"].as_array().ok_or(INVALID_REPLY)?.clone(),
            View::Pins|View::Terminals=>{}
        }
        Ok(q.paging.rows(&rows))
    }
}

impl Action for Inspect {
    async fn run(mut self) -> Outcome {
        self.paging.check()?;
        self.expected_part.make_ascii_uppercase();
        if [
            &self.project,
            &self.project_id,
            &self.page_id,
            &self.id,
            &self.device_id,
        ]
        .into_iter()
        .any(|s| s.trim().is_empty())
            || !parts::part(&self.expected_part)
            || self
                .sub_part
                .as_deref()
                .is_some_and(|s| s.trim().is_empty())
            || (self.pin_number.is_some()
                && !matches!(self.view, View::Pins | View::Contacts | View::Terminals))
        {
            return Err(invalid(
                "Supply exact project/page/instance/device IDs, a supplier part code and valid view filters.",
            ));
        }
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, data) = editor::query(
            &target,
            QUERY,
            json!({"page_id":self.page_id,"id":self.id,"device_id":self.device_id,
            "expected_part":self.expected_part,"sub_part":self.sub_part,"view":self.view}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "part_missing" => Problem {
                    code: "part_missing",
                    message: "No ordinary component with that ID exists on the active schematic page.",
                },
                "no_source" => Problem {
                    code: "missing_source",
                    message: "The active page source was unavailable.",
                },
                "substitution_size" => Problem {
                    code: "substitution_size",
                    message: "This comparison exceeds its bounded pin, wire or contact workload.",
                },
                "substitution_changed" => Problem {
                    code: "page_changed",
                    message: "The page source changed during the comparison. Request a fresh report.",
                },
                "no_active_page" | "page_changed" | "no_pin_data" => page_error(issue),
                _ => parts::check(&data).err().unwrap_or(INVALID_REPLY),
            });
        }
        let page = data["page"].clone();
        if page["id"] != self.page_id
            || data["placed"]["id"] != self.id
            || data["candidate"]["id"] != self.device_id
            || data["candidate"]["part"] != self.expected_part
        {
            return Err(editor::CHANGED);
        }
        let mut scene: Snapshot = serde_json::from_value(data).map_err(|_| INVALID_REPLY)?;
        let mut result = scene.analyze(&self)?;
        let units = scene.candidate["units"]
            .as_array()
            .ok_or(INVALID_REPLY)?
            .len();
        scene
            .candidate
            .as_object_mut()
            .ok_or(INVALID_REPLY)?
            .remove("units");
        result["editor"] = json!(info);
        result["page"] = page;
        result["view"] = json!(self.view);
        result["placed"] = scene.placed;
        result["candidate"] = scene.candidate;
        result["candidate_unit_count"] = json!(units);
        result["unavailable"] = json!(scene.reasons);
        result["contact_scope"] = json!(scene.contact_scope);
        result["observed_at"] = json!(scene.observed_at);
        result["units"] = json!({"positions":"10 mil","angle":"degree","at":"page coordinates","relative":"page offset from anchor",
            "local":"symbol coordinates relative to anchor","pin_rotation":"placed: native instance pin; projected: native symbol pin"});
        result["basis"] = json!(
            "Candidate coordinates are projected at the existing placement. Contacts are page-local geometry with wires and other ordinary parts; electrical connectivity and replacement behavior are unverified."
        );
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(view: &str) -> Inspect {
        serde_json::from_value(
            json!({"project":"Demo","project_id":"pr","page_id":"s","id":"part","device_id":"dev",
            "expected_part":"C1","view":view}),
        )
        .unwrap()
    }
    fn scene() -> Snapshot {
        let pin = |number: &str, name: &str, x: i32| json!({"id":name,"number":number,"name":name,"direction":"I","at":[x,0]});
        serde_json::from_value(json!({"placed":{"bom":true,"designator":"U1"},"candidate":{"bom":false,"designator":"X?","units":[]},
            "live":[pin("1","A",0),pin("2","B",1),pin("2","C",1),pin("9","Z",9)],
            "proposed":[pin("1","A",3),pin("2","B",1),pin("3","D",5)],"pad_numbers":["1","3"],
            "contacts":[{"at":[0,0],"kind":"wire_endpoint","id":"w"},{"at":[5,0],"kind":"other_part_pin","id":"p"}],
            "reasons":[],"observed_at":"now"})).unwrap()
    }
    #[test]
    fn a_contacted_number_that_moves_is_distinct_from_an_ambiguous_or_removed_number() {
        let detail = scene().analyze(&request("pins")).unwrap();
        let rows = detail["items"].as_array().unwrap();
        assert_eq!(rows[0]["risk"], "moved_from_existing_contact");
        assert_eq!(rows[0]["current_contact_hits"], 1);
        assert_eq!(rows[1]["risk"], "ambiguous_number");
        assert!(rows[1]["current"].is_null());
        assert_eq!(rows[1]["candidate_pads_with_number"], 0);
        assert_eq!(rows[2]["risk"], "added_pin_at_existing_contact");
        assert_eq!(rows[3]["risk"], "pin_number_removed");
    }
    #[test]
    fn unavailable_geometry_does_not_mark_all_candidate_pin_numbers_removed() {
        let mut scene = scene();
        scene.proposed = None;
        let mut q = request("pins");
        q.pin_number = Some("1".into());
        let d = scene.analyze(&q).unwrap();
        assert_eq!(d["items"][0]["risk"], "candidate_geometry_unknown");
        assert!(d["items"][0]["candidate_instances"].is_null());
    }
    #[test]
    fn contacts_page_by_filtered_number_and_distinguish_observed_from_projected() {
        let mut q = request("contacts");
        q.pin_number = Some("3".into());
        let r = scene().analyze(&q).unwrap();
        assert_eq!(r["total"], 1);
        assert_eq!(r["items"][0]["current_pin_numbers"], json!([]));
        assert_eq!(r["items"][0]["projected_pin_numbers"], json!(["3"]));
        q.paging.offset = 1;
        let next = scene().analyze(&q).unwrap();
        assert_eq!(next["items"], json!([]));
        assert!(next["next_offset"].is_null());
    }
}
