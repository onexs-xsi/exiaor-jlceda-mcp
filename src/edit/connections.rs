//! Read-only planning for independent, explicitly drawn two-terminal connections.
use std::collections::HashSet;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{
    Action, Change, INVALID_REPLY, Outcome, Problem, Request,
    drawing::{Axis, Drawing},
    editor, invalid, page_error, revision,
};

const SCRIPT: &str = concat!(
    include_str!("../editor/page.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/page_evidence.js"),
    "\n",
    include_str!("../editor/drawing.js"),
    "\n",
    include_str!("../editor/connected.js"),
    "\n",
    include_str!("../editor/connection_plan.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Endpoint {
    /// Exact placed component primitive ID.
    component_id: String,
    /// Exact placement-local pin ID from schematic.page pins.
    pin_id: String,
    /// Exact printed pin number including leading zeros.
    number: String,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Connection {
    from: Endpoint,
    to: Endpoint,
    /// New net name, unique within the group ignoring ASCII case.
    net: String,
    /// For a diagonal pair, explicitly request horizontal first (x) or vertical first (y).
    #[serde(skip_serializing_if = "Option::is_none")]
    first_axis: Option<Axis>,
    /// Integer absolute bends [x,y] in 10 mil units. Only measured endpoints and
    /// first_axis bends may fall on half units. Omit for straight segments or first_axis.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[schemars(length(max = 14))]
    via: Vec<[i32; 2]>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan {
    /// Exact project name in a visible desktop window.
    project: String,
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact active page in a single-page parent schematic.
    page_id: String,
    /// Independent named connections, in the user's order.
    #[schemars(length(min = 1, max = 16))]
    connections: Vec<Connection>,
    /// Actual wire primitive IDs for a completed prefix, in the same order. No implicit adoption.
    #[serde(default)]
    #[schemars(length(max = 16))]
    completed_ids: Vec<String>,
}

fn exact(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}

impl Connection {
    fn edit(&self) -> Result<Drawing, Problem> {
        let mut raw = json!(self);
        raw["kind"] = json!("connect_pins");
        let edit: Drawing = serde_json::from_value(raw).map_err(|_| INVALID_REPLY)?;
        edit.validate()?;
        Ok(edit)
    }
}

impl Plan {
    fn validate(&self) -> Result<Vec<Drawing>, Problem> {
        if ![&self.project, &self.project_id, &self.page_id]
            .into_iter()
            .all(|s| exact(s))
            || !(1..=16).contains(&self.connections.len())
            || self.completed_ids.len() > self.connections.len()
            || self.completed_ids.iter().any(|id| !exact(id))
            || self.completed_ids.iter().collect::<HashSet<_>>().len() != self.completed_ids.len()
        {
            return Err(invalid(
                "Provide the exact visible project and active page, 1–16 connections, and an optional ordered prefix of distinct real wire IDs.",
            ));
        }
        let mut pins = HashSet::new();
        let mut nets = HashSet::new();
        let mut edits = Vec::new();
        for c in &self.connections {
            if !nets.insert(c.net.to_ascii_uppercase())
                || [&c.from, &c.to].into_iter().any(|p| {
                    !pins.insert((&p.component_id, &p.pin_id))
                        || self.completed_ids.contains(&p.component_id)
                })
            {
                return Err(invalid(
                    "Use a different net and independent placed terminals for each connection. A bound wire ID cannot be a component ID.",
                ));
            }
            edits.push(c.edit()?);
        }
        Ok(edits)
    }

    fn state(&self, steps: &Value, edits: &[Drawing]) -> Result<&'static str, Problem> {
        let rows = steps
            .as_array()
            .filter(|x| x.len() == edits.len())
            .ok_or(INVALID_REPLY)?;
        let mut blocked = false;
        for (i, (r, edit)) in rows.iter().zip(edits).enumerate() {
            let bound = self.completed_ids.get(i);
            if r["index"].as_u64() != Some(i as u64)
                || r["net"] != self.connections[i].net
                || r.get("bound_id") != Some(&json!(bound))
            {
                return Err(INVALID_REPLY);
            }
            if r.get("before").is_some() && !edit.check_anchors(&r["before"]) {
                return Err(INVALID_REPLY);
            }
            let conflicts = r.get("conflicts_with");
            match r["status"].as_str() {
                Some("blocked")
                    if matches!(
                        r["reason"].as_str(),
                        Some(
                            "net_marker_present"
                                | "net_already_observed"
                                | "pin_or_path_unverified"
                                | "bound_wire_mismatch"
                                | "existing_wire_contact"
                                | "source_path_unverified"
                                | "requested_paths_touch"
                        )
                    ) =>
                {
                    if let Some(peers) = conflicts {
                        let peers = peers
                            .as_array()
                            .filter(|a| !a.is_empty() && a.len() < rows.len())
                            .ok_or(INVALID_REPLY)?;
                        for peer in peers {
                            let j = peer
                                .as_u64()
                                .and_then(|u| usize::try_from(u).ok())
                                .filter(|&j| j != i && j < rows.len())
                                .ok_or(INVALID_REPLY)?;
                            if rows[j]["status"] != "blocked"
                                || !rows[j]["conflicts_with"]
                                    .as_array()
                                    .is_some_and(|p| p.contains(&json!(i)))
                            {
                                return Err(INVALID_REPLY);
                            }
                        }
                    } else if r["reason"] == "requested_paths_touch" {
                        return Err(INVALID_REPLY);
                    }
                    blocked = true;
                }
                Some(s) if s == if bound.is_some() { "bound" } else { "pending" } => {
                    if r.get("before").is_none()
                        || conflicts.is_some()
                        || r.get("reason") != Some(&Value::Null)
                    {
                        return Err(INVALID_REPLY);
                    }
                }
                _ => return Err(INVALID_REPLY),
            }
        }
        Ok(if blocked {
            "blocked"
        } else if self.completed_ids.len() == edits.len() {
            "complete"
        } else {
            "ready"
        })
    }
}

impl Action for Plan {
    async fn run(self) -> Outcome {
        let edits = self.validate()?;
        let target = editor::Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, data) = editor::query(
            &target,
            SCRIPT,
            json!({"page_id":self.page_id,"connections":edits,"completed_ids":self.completed_ids}),
        )
        .await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "connections_size" => invalid(
                    "The page exceeds the bounded group-preflight budget. Inspect a smaller set of connections.",
                ),
                "connections_changed" => Problem {
                    code: "connections_changed",
                    message: "The active schematic, source or terminal/route observations changed during preflight. Inspect the current page again.",
                },
                "connections_unavailable" => Problem {
                    code: "connections_unavailable",
                    message: "Cannot corroborate a complete, supported electrical inventory on this single-page schematic. Inspect parts, pin IDs, labels, markers and wires.",
                },
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id || data["tab_id"].as_str().is_none_or(|s| !exact(s)) {
            return Err(editor::CHANGED);
        }
        let digest = revision(data["source"].as_str().ok_or(INVALID_REPLY)?, &self.page_id)?;
        let state = self.state(&data["steps"], &edits)?;
        let next = self.next(state, &digest, info.window_id())?;
        let resolved = data["steps"]
            .as_array()
            .ok_or(INVALID_REPLY)?
            .iter()
            .filter(|row| row.get("before").is_some())
            .count();
        Ok(
            json!({"workflow":"connections","editor":info,"page":data["page"],"tab_id":data["tab_id"],"revision":digest,
            "steps":data["steps"],"state":state,"next":next,"applied":false,"saved":false,"position_unit":"10 mil",
            "coverage":{"requested_connections":edits.len(),"resolved_paths":resolved,"unresolved_connections":edits.len()-resolved,
                "evaluated_path_pairs":resolved*resolved.saturating_sub(1)/2,"parent_schematic_pages":1},
            "scope":"Current observed terminals, named wire records and path contacts on one page. A bound ID identifies a present wire; earlier execution, persistence and electrical correctness are unverified."}),
        )
    }
}

impl Plan {
    fn next(&self, state: &str, digest: &str, window_id: String) -> Outcome {
        if state == "ready" {
            let index = self.completed_ids.len();
            let request = Request {
                project: self.project.clone(),
                project_id: self.project_id.clone(),
                window_id: Some(window_id),
                page_id: self.page_id.clone(),
                expected_revision: Some(digest.to_owned()),
                save: false,
                change: Change::Drawing {
                    edit: self.connections.get(index).ok_or(INVALID_REPLY)?.edit()?,
                },
            };
            request.validate()?;
            Ok(json!({"id":"schematic.preview","index":index,"args":request}))
        } else {
            Ok(Value::Null)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan_input() -> Value {
        let step = |a, b, n| {
            json!({"net":n,"from":{"component_id":a,"pin_id":"pin","number":"01"},
            "to":{"component_id":b,"pin_id":"pin","number":"02"}})
        };
        json!({"project":"Example","project_id":"p","page_id":"page","connections":[step("a","b","SIG"),step("c","d","CLK")]})
    }
    #[test]
    fn isolated_steps_bind_the_returned_window_and_page_revision() {
        let mut input = plan_input();
        input["completed_ids"] = json!(["wire"]);
        let plan: Plan = serde_json::from_value(input).unwrap();
        assert!(plan.validate().is_ok());
        let digest = "a".repeat(64);
        let next = plan.next("ready", &digest, "b".repeat(64)).unwrap();
        assert_eq!(next["id"], "schematic.preview");
        assert_eq!(next["index"], 1);
        assert_eq!(next["args"]["expected_revision"], digest);
        assert_eq!(next["args"]["window_id"], "b".repeat(64));
        assert_eq!(next["args"]["page_id"], "page");
        assert_eq!(next["args"]["change"]["edit"]["net"], "CLK");
        assert_eq!(next["args"]["change"]["edit"]["from"]["number"], "01");
        assert_eq!(next["args"]["save"], false);
        for state in ["complete", "blocked"] {
            assert_eq!(
                plan.next(state, &digest, "b".repeat(64)).unwrap(),
                Value::Null
            );
        }
    }
    #[test]
    fn repeated_terminal_and_folded_net_are_rejected_before_native_observation() {
        for (field, value) in [
            ("net", json!("sig")),
            (
                "from",
                json!({"component_id":"a","pin_id":"pin","number":"01"}),
            ),
        ] {
            let mut input = plan_input();
            input["connections"][1][field] = value;
            assert!(
                serde_json::from_value::<Plan>(input)
                    .unwrap()
                    .validate()
                    .is_err()
            );
        }
    }
}
