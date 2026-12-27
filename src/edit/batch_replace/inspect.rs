//! One observation of an ordered list, without allocating any authorization.
#[cfg(test)]
mod tests;

use super::{Problem, Target as Replacement, identifier, invalid};
use crate::{
    catalog::{Action, Outcome},
    editor::{self, INVALID_REPLY, Target},
    schematic::page_error,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeSet;

const SURVEY: &str = concat!(
    include_str!("../../editor/desktop.js"),
    "\n",
    include_str!("../../editor/tab_inventory.js"),
    "\n",
    include_str!("../../editor/save_scope.js"),
    "\n",
    include_str!("../../editor/page.js"),
    "\n",
    include_str!("../../editor/source_guard.js"),
    "\n",
    include_str!("../../editor/drawing.js"),
    "\n",
    include_str!("../../editor/connected.js"),
    "\n",
    include_str!("../../editor/components.js"),
    "\n",
    include_str!("../../editor/replace_part.js"),
    "\n",
    include_str!("../../editor/substitution_batch.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Selection {
    /// Exact ordinary component primitive ID on the active schematic page.
    id: String,
    /// Exact assigned designator on this same component, such as R16.
    designator: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InspectBatch {
    /// Exact name of the project in the user-opened desktop window.
    project: String,
    /// Project ID from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Active schematic page ID from project.documents.
    page_id: String,
    /// Optional revision from schematic.page, editor.save_scope or a prior preview.
    /// Reject the observation if the active page has changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    expected_revision: Option<String>,
    /// Two to 24 distinct component IDs and distinct assigned designators, in review order.
    #[schemars(length(min = 2, max = 24))]
    targets: Vec<Selection>,
    /// One exact system device ID returned by parts.search for all rows.
    device_id: String,
    /// Exact uppercase supplier code from the same search row.
    #[schemars(regex(pattern = "^C[0-9]+$"))]
    expected_part: String,
    /// Optional exact candidate symbol unit. The native replace operation cannot
    /// select a unit. Explicit selection cannot qualify a multi-unit candidate.
    #[schemars(length(min = 1, max = 160))]
    sub_part: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    index: usize,
    id: String,
    designator: String,
    reason: String,
    current_part: Option<String>,
    pin_count: Option<u64>,
    contact_count: Option<u64>,
    route_count: Option<u64>,
}

fn status(reason: &str) -> Result<&'static str, Problem> {
    Ok(match reason {
        "preconditions_observed" => "for_preview",
        "target_missing_or_ambiguous"
        | "designator_changed"
        | "shared_designator_or_uid"
        | "same_supplier_code"
        | "same_device_id"
        | "candidate_multiple_units"
        | "device_changed"
        | "no_connect_pin"
        | "footprint_mismatch"
        | "pin_number_mismatch"
        | "pin_position_mismatch" => "incompatible",
        "system_library_unavailable"
        | "device_missing"
        | "unknown_sub_part"
        | "missing_symbol"
        | "candidate_read_failed"
        | "candidate_name_unreported"
        | "candidate_footprint_unreported"
        | "candidate_name_unverified"
        | "candidate_symbol_unverified"
        | "candidate_pins_unverified"
        | "address_unresolved"
        | "scene_unverified"
        | "native_replace_unavailable"
        | "instance_source_unverified"
        | "current_part_unverified"
        | "current_footprint_unverified"
        | "orientation_unverified"
        | "sibling_check_limit"
        | "replacement_original_units"
        | "contact_or_lock_unverified"
        | "replacement_sibling_scope"
        | "inspection_budget"
        | "observation_failed"
        | "save_scope_unverified" => "unknown",
        _ => return Err(INVALID_REPLY),
    })
}

impl InspectBatch {
    fn check(&self) -> Result<(), Problem> {
        let mut ids = BTreeSet::new();
        let mut names = BTreeSet::new();
        if self.project.trim().is_empty()
            || self.project_id.trim().is_empty()
            || self.page_id.trim().is_empty()
            || !identifier(&self.device_id)
            || !crate::parts::part(&self.expected_part)
            || self
                .sub_part
                .as_ref()
                .is_some_and(|s| s.chars().count() > 160 || !identifier(s))
            || self.expected_revision.as_ref().is_some_and(|s| {
                s.len() != 64
                    || !s
                        .bytes()
                        .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
            })
            || !(2..=24).contains(&self.targets.len())
            || self.targets.iter().any(|t| {
                !identifier(&t.id)
                    || !ids.insert(&t.id)
                    || !identifier(&t.designator)
                    || t.designator.contains('?')
                    || !names.insert(t.designator.to_lowercase())
            })
        {
            return Err(invalid(
                "Supply an exact project and page, 2 to 24 distinct primitive IDs and assigned designators, one system device with an uppercase expected_part, and an optional exact unit or revision.",
            ));
        }
        Ok(())
    }

    fn input(&self) -> Value {
        json!({"page_id":self.page_id,"targets":self.targets,
            "device_id":self.device_id,"expected_part":self.expected_part,"sub_part":self.sub_part})
    }

    fn groups(
        &self,
        bound: Vec<Replacement>,
        window: &str,
        revision: &str,
    ) -> Result<Vec<Value>, Problem> {
        let mut groups = Vec::new();
        let mut start = 0;
        let mut it = bound.into_iter();
        while !it.as_slice().is_empty() {
            // Keep input order. Leave two for the last group instead of one.
            let size = if it.len() == 7 { 5 } else { it.len().min(6) };
            let targets: Vec<_> = it.by_ref().take(size).collect();
            let request = super::super::Request {
                project: self.project.clone(),
                project_id: self.project_id.clone(),
                window_id: Some(window.to_owned()),
                page_id: self.page_id.clone(),
                expected_revision: Some(revision.to_owned()),
                change: super::super::Change::ReplaceParts {
                    device_id: self.device_id.clone(),
                    expected_part: self.expected_part.clone(),
                    targets,
                },
                save: true,
            };
            request.validate().map_err(|_| INVALID_REPLY)?;
            groups.push(json!({"indices":(start..start+size).collect::<Vec<_>>(),
                "preview":{"id":"schematic.preview","args":request}}));
            start += size;
        }
        Ok(groups)
    }
    fn report(&self, data: &Value, window: &str, revision: &str, isolated: bool) -> Outcome {
        let candidate = &data["candidate"];
        let issue = candidate.get("issue").ok_or(INVALID_REPLY)?;
        if !issue.is_null() {
            if status(issue.as_str().ok_or(INVALID_REPLY)?)? == "for_preview" {
                return Err(INVALID_REPLY);
            }
        } else if candidate["device_id"] != self.device_id
            || candidate["part"] != self.expected_part
            || self
                .sub_part
                .as_ref()
                .is_some_and(|s| candidate["unit"] != *s)
            || candidate["pin_count"]
                .as_u64()
                .is_none_or(|n| !(1..=512).contains(&n))
        {
            return Err(INVALID_REPLY);
        }
        let rows: Vec<Evidence> =
            serde_json::from_value(data["items"].clone()).map_err(|_| INVALID_REPLY)?;
        if rows.len() != self.targets.len() {
            return Err(INVALID_REPLY);
        }
        let mut items = Vec::with_capacity(rows.len());
        let mut counts = [0usize; 3];
        let mut bound = Vec::new();
        for (index, (target, row)) in self.targets.iter().zip(rows).enumerate() {
            if index != row.index
                || row.id != target.id
                || row.designator != target.designator
                || row
                    .current_part
                    .as_ref()
                    .is_some_and(|s| !crate::parts::part(s))
                || row.pin_count.is_some_and(|n| !(1..=512).contains(&n))
                || row.contact_count.is_some_and(|n| n > 512)
                || row.route_count.is_some_and(|n| n > 512)
            {
                return Err(INVALID_REPLY);
            }
            let reason = if row.reason == "preconditions_observed" && !isolated {
                "save_scope_unverified"
            } else {
                row.reason.as_str()
            };
            let stage = status(reason)?;
            match stage {
                "for_preview" => {
                    let part = row.current_part.as_deref().ok_or(INVALID_REPLY)?;
                    if !issue.is_null()
                        || part == self.expected_part
                        || row.pin_count != candidate["pin_count"].as_u64()
                        || row
                            .contact_count
                            .zip(row.route_count)
                            .is_none_or(|(c, w)| w > c)
                    {
                        return Err(INVALID_REPLY);
                    }
                    counts[0] += 1;
                    bound.push(Replacement {
                        id: row.id.clone(),
                        designator: row.designator.clone(),
                        current_part: part.to_owned(),
                    });
                }
                "incompatible" => counts[1] += 1,
                _ => counts[2] += 1,
            }
            items.push(json!({"index":index,"id":row.id,"designator":row.designator,
                "current_part":row.current_part,"status":stage,"reason":reason,"pin_count":row.pin_count,
                "contact_count":row.contact_count,"route_count":row.route_count}));
        }
        // Never silently drop a blocked row, choose a replacement unit, or reorder the list.
        let groups = if bound.len() == self.targets.len() {
            self.groups(bound, window, revision)?
        } else {
            vec![]
        };
        Ok(json!({"workflow":"substitution_batch","revision":revision,
            "candidate":{"device_id":self.device_id,"expected_part":self.expected_part,"sub_part":self.sub_part,
                "name":candidate["name"],"model":candidate["model"],"symbol":candidate["symbol"],
                "unit":candidate["unit"],"footprint":candidate["footprint"],"pin_count":candidate["pin_count"],"issue":issue},
            "items":items,
            "summary":{"requested":self.targets.len(),"for_preview":counts[0],"incompatible":counts[1],"unknown":counts[2]},
            "groups":groups,"save_scope_isolated":isolated,"applied":false,"saved":false,"plan_created":false,
            "scope":"Read-only evidence for one active page revision. No proof of electrical or package equivalence. Inspect one group at a time in schematic.preview. Read again after a change. No automatic dispatch or replay. Native replacement may reset instance fields; a later save includes all pending edits on the page."}))
    }
}

impl Action for InspectBatch {
    async fn run(self) -> Outcome {
        self.check()?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, mut data) = editor::query(&target, SURVEY, self.input()).await?;
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "no_source" => Problem {
                    code: "no_source",
                    message: "The active schematic page source is unavailable.",
                },
                "system_library_unavailable" => {
                    crate::parts::check(&data).err().unwrap_or(INVALID_REPLY)
                }
                _ => page_error(issue),
            });
        }
        if data["page"]["id"] != self.page_id || data["tab"].as_str().is_none_or(str::is_empty) {
            return Err(editor::CHANGED);
        }
        let revision =
            super::super::revision(data["source"].as_str().ok_or(INVALID_REPLY)?, &self.page_id)?;
        if self
            .expected_revision
            .as_ref()
            .is_some_and(|s| s != &revision)
        {
            return Err(Problem {
                code: "revision_changed",
                message: "The active page changed. Re-read it before checking another batch.",
            });
        }
        let isolated = data["isolated"].as_bool().ok_or(INVALID_REPLY)?;
        if isolated {
            let scope = editor::edit_scope(&info, &self.page_id, &mut data, &revision)?;
            if scope["binding"]["guard"] != data["guard"]
                || scope["binding"]["tab_id"] != data["tab"]
            {
                return Err(editor::SCOPE_CHANGED);
            }
        }
        let mut report = self.report(&data, &info.window_id(), &revision, isolated)?;
        report["editor"] = json!(info);
        report["page"] = data["page"].take();
        Ok(report)
    }
}
