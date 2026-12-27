//! User-ordered multi-net trial routing. No native write or preview action.
#[cfg(test)]
mod tests;

use std::collections::BTreeSet;

use super::{
    Action, Draft, Endpoint, INVALID_REPLY, Outcome, Path, Problem, Route, Target, avoid, editor,
    invalid, observation, read_error, schemars,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const SCRIPT: &str = concat!(
    include_str!("../../editor/pcb_guard.js"),
    "\n",
    include_str!("../../editor/source_guard.js"),
    "\n",
    include_str!("../../editor/pcb_source.js"),
    "\n",
    include_str!("../../editor/pcb_change.js"),
    "\n",
    include_str!("../../editor/pcb_rebuild.js"),
    "\n",
    include_str!("../../editor/pcb_route_guard.js"),
    "\n",
    include_str!("../../editor/pcb_placement.js"),
    "\n",
    include_str!("../../editor/pcb_route_constraints.js"),
    "\n",
    include_str!("../../editor/pcb_pad_route_search.js"),
    "\n",
    include_str!("../../editor/pcb_route_multilayer.js"),
    "\n",
    include_str!("../../editor/pcb_pad_route_group.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Pair {
    start_pad: Endpoint,
    end_pad: Endpoint,
    /// Exact existing nonempty net on both pads.
    net: String,
    /// Starting signal layer, also used for the destination unless multilayer specifies end_layer.
    layer: u32,
    /// Width of each proposed track in mil.
    width_mil: f64,
    /// Optional allowed signal layers, destination layer and through-via choices for this pair.
    #[serde(skip_serializing_if = "Option::is_none")]
    multilayer: Option<super::multilayer::Options>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Group {
    /// Exact visible project name.
    project: String,
    /// Exact project UUID.
    project_id: String,
    /// Exact active PCB UUID.
    pcb_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Two to eight distinct named nets. No repeated component pad. Earlier
    /// candidates reserve tracks on their layer and through vias across the stack.
    #[schemars(length(min = 2, max = 8))]
    pairs: Vec<Pair>,
    /// Required edge gap to foreign copper in mil, including earlier same-layer candidates.
    #[schemars(range(min = 0.0))]
    min_foreign_copper_gap_mil: f64,
    /// Required edge gap in mil to a single verified outline centerline.
    #[schemars(range(min = 0.0))]
    min_outline_gap_mil: f64,
}

impl Group {
    fn plan(&self, pair: &Pair) -> Draft {
        Draft {
            project: self.project.clone(),
            project_id: self.project_id.clone(),
            pcb_id: self.pcb_id.clone(),
            window_id: self.window_id.clone(),
            start_pad: pair.start_pad.clone(),
            end_pad: pair.end_pad.clone(),
            net: pair.net.clone(),
            layer: pair.layer,
            width_mil: pair.width_mil,
            path: if pair.multilayer.is_some() {
                Path::AvoidLayers
            } else {
                Path::Avoid
            },
            multilayer: pair.multilayer.clone(),
            min_outline_gap_mil: Some(self.min_outline_gap_mil),
            min_foreign_copper_gap_mil: Some(self.min_foreign_copper_gap_mil),
        }
    }

    fn check(&self) -> Result<(), Problem> {
        if !(2..=8).contains(&self.pairs.len()) {
            return Err(invalid(
                "Use two to eight distinct named nets on this active PCB.",
            ));
        }
        let mut nets = BTreeSet::new();
        let mut pads = BTreeSet::new();
        for pair in &self.pairs {
            self.plan(pair).check()?;
            if !nets.insert(&pair.net)
                || [&pair.start_pad, &pair.end_pad]
                    .into_iter()
                    .any(|p| !pads.insert((&p.component_id, &p.pad_id)))
            {
                return Err(invalid(
                    "Use each named net and each component pad once in the group.",
                ));
            }
        }
        Ok(())
    }

    fn input(&self) -> Value {
        json!({"pcb_id":self.pcb_id,"pairs":self.pairs,
            "min_outline_gap_mil":self.min_outline_gap_mil,
            "min_foreign_copper_gap_mil":self.min_foreign_copper_gap_mil})
    }

    fn verify_evidence(&self, steps: &Value, prior_counts: &[usize]) -> Result<(), Problem> {
        let observed = steps.as_array().ok_or(INVALID_REPLY)?;
        if observed.len() != prior_counts.len() {
            return Err(INVALID_REPLY);
        }
        for (step, prior) in observed.iter().zip(prior_counts) {
            let edge = &step["outline"];
            let foreign = &step["foreign_copper"];
            let total = foreign["modeled_pairs"]
                .as_u64()
                .zip(foreign["envelope_exclusions"].as_u64())
                .and_then(|(a, b)| a.checked_add(b));
            if step["contact_clear"] != true
                || edge["state"] != "met"
                || edge["requested_gap_mil"].as_f64() != Some(self.min_outline_gap_mil)
                || !edge["nominal_gap_mil"].as_f64().is_some_and(f64::is_finite)
                || foreign["state"] != "met"
                || foreign["below_minimum"] != 0
                || foreign["unverified_candidates"] != 0
                || foreign["requested_gap_mil"].as_f64() != Some(self.min_foreign_copper_gap_mil)
                || total.is_none_or(|n| n < *prior as u64 || n > 30000)
            {
                return Err(INVALID_REPLY);
            }
        }
        Ok(())
    }

    fn listed(&self, raw: &Value, window_id: &str, revision: &str) -> Outcome {
        let rows = raw["items"].as_array().ok_or(INVALID_REPLY)?;
        if rows.len() != self.pairs.len() {
            return Err(INVALID_REPLY);
        }
        let mut items = Vec::new();
        let mut reservations = Vec::<(usize, u32)>::new();
        let mut ready = 0;
        let mut existing = 0usize;
        let mut observed_outline = None;
        let mut observed_segments = BTreeSet::new();
        for (index, (pair, row)) in self.pairs.iter().zip(rows).enumerate() {
            let multi = pair.multilayer.is_some();
            let relevant: Vec<_> = reservations
                .iter()
                .copied()
                .filter(|(_, l)| multi || *l == 12 || *l == pair.layer)
                .collect();
            let prior: BTreeSet<_> = relevant.iter().map(|(i, _)| *i).collect();
            let via_count = relevant.iter().filter(|(_, l)| *l == 12).count();
            let count = relevant.len() - via_count;
            if row["index"] != index
                || row["net"] != pair.net
                || row["layer"] != pair.layer
                || row["width_mil"].as_f64() != Some(pair.width_mil)
                || row["prior_indices"] != json!(prior)
                || row["prior_segments"] != count
                || row
                    .get("prior_vias")
                    .map_or(via_count != 0, |n| n.as_u64() != Some(via_count as u64))
            {
                return Err(INVALID_REPLY);
            }
            validate_status(row, multi)?;
            let mut item = json!({"index":index,"net":pair.net,"layer":pair.layer,"width_mil":pair.width_mil,
                "start_pad":pair.start_pad,"end_pad":pair.end_pad,
                "state":row["state"],"reason":row["reason"],"endpoint":row["endpoint"],"detail":row["detail"],
                "planning":row["planning"],"prior_indices":prior,"prior_segments":count,"prior_vias":via_count,
                "route":null,"draft":null});
            if let Some(m) = &pair.multilayer {
                item["multilayer"] = json!(m);
            }
            let observed = row["state"] == "existing_path_observed";
            if observed != row.get("existing_path").is_some() {
                return Err(INVALID_REPLY);
            }
            if row["state"] == "candidate" {
                let start = observation(row, "start_pad", &pair.start_pad)?;
                let end = observation(row, "end_pad", &pair.end_pad)?;
                let plan = self.plan(pair);
                let (points, mut args) = if let Some(m) = &pair.multilayer {
                    let (points, actions) = m.path(row, pair.layer, start.at, end.at)?;
                    (points, plan.route_steps(window_id, start.at, &actions))
                } else {
                    let points = avoid::points(row, start.at, end.at)?;
                    let args = plan.route_args(window_id, &points);
                    (points, args)
                };
                let mut layers = Vec::new();
                let mut at_layer = pair.layer;
                for (i, action) in args["steps"]
                    .as_array()
                    .ok_or(INVALID_REPLY)?
                    .iter()
                    .enumerate()
                {
                    let to = if action["kind"] == "via" {
                        action["to_layer"].as_u64().ok_or(INVALID_REPLY)? as u32
                    } else {
                        at_layer
                    };
                    let check = &row["steps"][i];
                    if multi
                        && (check["kind"] != action["kind"]
                            || check["from_layer"] != at_layer
                            || check["to_layer"] != to)
                    {
                        return Err(INVALID_REPLY);
                    }
                    layers.push(if at_layer == to { to } else { 12 });
                    at_layer = to;
                }
                let counts: Vec<_> = layers
                    .iter()
                    .map(|l| {
                        relevant
                            .iter()
                            .filter(|(_, r)| *l == 12 || *r == 12 || r == l)
                            .count()
                    })
                    .collect();
                self.verify_evidence(&row["steps"], &counts)?;
                args["expected_revision"] = json!(revision);
                serde_json::from_value::<Route>(args.clone()).map_err(|_| INVALID_REPLY)?;
                item["route"] = json!({"id":"pcb.route","args":args});
                item["draft"] = json!({"points":points,"steps":row["steps"],
                    "start_pad":row["start_pad"],"end_pad":row["end_pad"]});
                if multi {
                    item["draft"]["vertices"] = row["vertices"].clone();
                }
                reservations.extend(layers.into_iter().map(|l| (index, l)));
                ready += 1;
            } else if row.get("points") != Some(&Value::Null)
                || row.get("steps") != Some(&Value::Null)
                || !row["vertices"].is_null()
            {
                return Err(INVALID_REPLY);
            }
            if observed {
                let evidence = avoid::existing(&self.plan(pair), row)?;
                let outline = evidence["outline_id"].as_str().ok_or(INVALID_REPLY)?;
                if observed_outline
                    .as_deref()
                    .is_some_and(|old| old != outline)
                {
                    return Err(INVALID_REPLY);
                }
                observed_outline = Some(outline.to_owned());
                for id in evidence["segment_ids"].as_array().ok_or(INVALID_REPLY)? {
                    if !observed_segments.insert(id.as_str().ok_or(INVALID_REPLY)?.to_owned()) {
                        return Err(INVALID_REPLY);
                    }
                }
                item["existing_path"] = evidence;
                existing += 1;
            }
            items.push(item);
        }
        let wanted = self.pairs.len();
        Ok(
            json!({"state":if existing==wanted{"existing_paths_observed"}else if ready==wanted{"candidates"}else if ready+existing==0{"unavailable"}else{"partial"},
            "summary":{"requested":wanted,"candidates":ready,"existing_paths":existing,"unresolved":wanted-ready-existing},"items":items}),
        )
    }
}

fn validate_status(row: &Value, multi: bool) -> Result<(), Problem> {
    let planning = row.get("planning").ok_or(INVALID_REPLY)?;
    if !planning.is_null() {
        avoid::validate_method(planning, multi)?;
        if !row["detail"].is_null()
            || row["state"] != planning["state"]
            || row.get("reason") != planning.get("reason")
        {
            return Err(INVALID_REPLY);
        }
        return Ok(());
    }
    let reason = row["reason"].as_str().ok_or(INVALID_REPLY)?;
    if row["state"] != "planning_unverified"
        || !matches!(
            reason,
            "inventory_unverified"
                | "net_not_unique_or_missing"
                | "signal_layer_unverified"
                | "single_outline_unverified"
                | "combined_obstacle_budget"
                | "endpoint_not_corroborated"
                | "segment_check_unverified"
        )
        || reason == "single_outline_unverified" && !avoid::outline_detail(row)
        || !matches!(
            reason,
            "single_outline_unverified" | "endpoint_not_corroborated"
        ) && !row["detail"].is_null()
        || reason == "endpoint_not_corroborated"
            && (!matches!(row["endpoint"].as_str(), Some("start_pad" | "end_pad"))
                || !matches!(
                    row["detail"].as_str(),
                    Some(
                        "ambiguous_pad_id_for_owner"
                            | "pad_not_found_for_owner"
                            | "pad_source_or_center_unverified"
                            | "pad_center_or_membership_unverified"
                            | "net_mismatch"
                            | "endpoint_layer_unverified"
                            | "layer_mismatch"
                            | "coordinate_mismatch"
                    )
                ))
    {
        return Err(INVALID_REPLY);
    }
    Ok(())
}

impl Action for Group {
    async fn run(self) -> Outcome {
        self.check()?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, raw) = editor::query(&target, SCRIPT, self.input()).await?;
        if let Some(issue) = raw.get("issue") {
            return Err(read_error(issue.as_str().unwrap_or("")));
        }
        if raw["pcb"]["id"] != self.pcb_id || raw["tab"].as_str().is_none_or(str::is_empty) {
            return Err(editor::CHANGED);
        }
        let revision = crate::edit::document_revision(
            raw["source"].as_str().ok_or(INVALID_REPLY)?,
            &self.pcb_id,
            "PCB",
        )?;
        let mut result = self.listed(&raw, &info.window_id(), &revision)?;
        result["workflow"] = json!("route_group");
        result["editor"] = json!(info);
        result["pcb"] = raw["pcb"].clone();
        result["tab"] = raw["tab"].clone();
        result["revision"] = json!(revision);
        result["shared_observation"] = json!(true);
        result["position_unit"] = json!("mil");
        result["min_outline_gap_mil"] = json!(self.min_outline_gap_mil);
        result["min_foreign_copper_gap_mil"] = json!(self.min_foreign_copper_gap_mil);
        result["applied"] = json!(false);
        result["saved"] = json!(false);
        result["drc_run"] = json!(false);
        result["electrical_verified"] = json!(false);
        result["next"] = Value::Null;
        result["scope"] = json!(
            "Ordered same-board trial. Earlier tracks reserve their own signal layer; through vias reserve all layers. Multilayer candidates also check drill columns against earlier tracks on unselected layers. Recheck one route in pcb.route against this revision. Re-read and replan after any board change. No native DRC, global optimization or edits."
        );
        Ok(result)
    }
}
