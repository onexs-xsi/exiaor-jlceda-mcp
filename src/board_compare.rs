//! Compare two separately acquired native observations of one logical board.
mod changes;
mod compare;
pub(crate) mod eco;
mod footprint_diagnostics;
pub use eco::{EcoApply, EcoPreview};
pub(crate) mod native;
pub(crate) mod review;
pub use native::{NativeApply, NativePreview};
pub use review::EcoReview;
#[cfg(test)]
mod tests;

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    outputs::sha256,
    paging::Paging,
    schematic::invalid,
    state::board_observations as cache,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const SCHEMATIC: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/board_compare_common.js"),
    "\n",
    include_str!("board_compare/footprints.js"),
    "\n",
    include_str!("editor/board_footprint_definition.js"),
    "\n",
    include_str!("editor/board_parent_inventory.js"),
    "\nconst readBoardCapture=async()=>{\n",
    include_str!("editor/board_capture_schematic.js"),
    "\n};\nreturn {...await readBoardCapture(),tab_id:current.tabId};"
);
const PCB: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/pcb_source.js"),
    "\n",
    include_str!("editor/pcb_netlist.js"),
    "\n",
    include_str!("editor/board_compare_common.js"),
    "\n",
    include_str!("board_compare/footprints.js"),
    "\n",
    include_str!("editor/board_footprint_definition.js"),
    "\n",
    include_str!("editor/board_compare_pcb.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
struct Board {
    /// Exact visible project name.
    project: String,
    /// Exact project UUID.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact logical board UUID from project.documents (kind board).
    board_id: String,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Capture {
    #[serde(flatten)]
    board: Board,
    /// Exact parent schematic and active page under the chosen board.
    schematic_id: String,
    page_id: String,
    /// Optionally compare current project library definitions by footprint UUID on a verified single-page schematic and in the linked PCB changes or ECO review. No external library reads or instance geometry comparison.
    #[serde(default)]
    check_project_footprints: bool,
}
#[derive(Default, Debug, Clone, Copy, PartialEq, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    #[default]
    Findings,
    All,
    Components,
    Terminals,
    /// Review differences as schematic-to-PCB change candidates, ambiguities and unknowns. Never applies changes.
    Changes,
}
#[derive(Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum ChangeCategory {
    Candidate,
    Ambiguous,
    Unknown,
}
#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Compare {
    #[serde(flatten)]
    board: Board,
    /// Exact active PCB UUID under the same logical board.
    pcb_id: String,
    /// Local short-lived token returned by board.capture_schematic.
    capture_id: String,
    #[serde(default)]
    view: View,
    /// Exact reference on either side.
    designator: Option<String>,
    /// Exact explicit network on either side. Empty selects explicit unassigned net strings.
    net: Option<String>,
    /// Optional category filter for view=changes only.
    change_category: Option<ChangeCategory>,
    /// Exact row status from unfiltered_status_counts, only for view=changes. Intersects other filters.
    change_status: Option<changes::ChangeStatus>,
    /// Required for offset > 0. Binds the capture, PCB observation, view and filters.
    expected_snapshot: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

fn string(s: &str) -> bool {
    s.len() <= 512
        && !s.chars().any(char::is_control)
        && !s.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("data:"))
}
fn exact(s: &str) -> bool {
    string(s) && !s.trim().is_empty()
}
fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}
fn maybe(s: &Option<String>) -> bool {
    s.as_deref().is_none_or(string)
}
impl Board {
    fn target(&self) -> Result<Target, Problem> {
        if ![&self.project, &self.project_id, &self.board_id]
            .iter()
            .all(|v| exact(v))
            || self.window_id.as_ref().is_some_and(|v| !digest(v))
        {
            return Err(invalid(
                "Specify an exact project name, project UUID, logical board UUID and optional window ID.",
            ));
        }
        Ok(Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        })
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Scope {
    ProjectOrParentNetlist,
    SinglePageParentInventoryVerified,
    LoadedParentUidSubset,
    ActivePcbPadsAndPlacements,
}
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    SchematicPin,
    PhysicalPad,
    UnnumberedComponentHole,
    PadsTerminal,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    number: Option<String>,
    net: Option<String>,
    kind: Kind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_assignment: Option<Assignment>,
}
#[derive(Deserialize, Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum AssignmentStatus {
    Agrees,
    OwnerConflict,
    NumberConflict,
    NetConflict,
    Ambiguous,
    Unverified,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Assignment {
    status: AssignmentStatus,
    number: Option<String>,
    net: Option<String>,
}
impl Assignment {
    fn valid(&self, p: &Pin) -> bool {
        use AssignmentStatus::*;
        p.kind == Kind::PhysicalPad
            && maybe(&self.number)
            && maybe(&self.net)
            && match self.status {
                Agrees => {
                    self.number.as_deref().is_some_and(exact)
                        && self.number == p.number
                        && self
                            .net
                            .as_deref()
                            .is_some_and(|v| v.is_empty() || exact(v))
                        && self.net == p.net
                }
                NumberConflict => {
                    self.number.is_some() && p.number.is_some() && self.number != p.number
                }
                NetConflict => {
                    self.number == p.number
                        && self.net.is_some()
                        && p.net.is_some()
                        && self.net != p.net
                }
                OwnerConflict | Ambiguous | Unverified => true,
            }
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Part {
    designator: Option<String>,
    unique_id: Option<String>,
    identity_conflict: bool,
    pins_known: bool,
    pins: Vec<Pin>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    footprint: Option<Footprint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    uid_in_netlist: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    source_reference_agrees: Option<bool>,
}
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Footprint {
    library_id: String,
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_reference_verified: Option<bool>,
    #[serde(
        default,
        rename = "project_metadata_owner",
        deserialize_with = "changes::owner_digest",
        skip_serializing_if = "Option::is_none"
    )]
    project_metadata_owner_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_definition_sha256: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Detached {
    designator: Option<String>,
    number: Option<String>,
    net: Option<String>,
    reason: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Observation {
    scope: Scope,
    omitted: usize,
    parts: Vec<Part>,
    detached: Vec<Detached>,
    native_digest: String,
    pads_part_table: Option<bool>,
    opaque_part_entries: usize,
    #[serde(default)]
    project_definitions_requested: bool,
}
impl Observation {
    // Only the active parent's component census is corroborated. The
    // netlist API does not certify electrical isolation from other parents.
    fn complete_parent_inventory(&self) -> bool {
        use std::collections::HashSet;
        let mut refs = HashSet::new();
        let mut ids = HashSet::new();
        self.omitted == 0
            && !self.parts.is_empty()
            && self.parts.iter().all(|p| {
                let mut numbers = HashSet::new();
                p.uid_in_netlist == Some(true)
                    && !p.identity_conflict
                    && p.unique_id
                        .as_deref()
                        .is_some_and(|u| exact(u) && u.trim() == u && ids.insert(u))
                    && p.designator
                        .as_deref()
                        .is_some_and(|r| exact(r) && r.trim() == r && refs.insert(r.to_uppercase()))
                    && p.footprint.is_some()
                    && p.pins_known
                    && !p.pins.is_empty()
                    && p.pins.iter().all(|pin| {
                        pin.number
                            .as_deref()
                            .is_some_and(|n| exact(n) && n.trim() == n && numbers.insert(n))
                    })
            })
    }
    fn valid(&self, pcb: bool) -> bool {
        digest(&self.native_digest)
            && (self.scope == Scope::ActivePcbPadsAndPlacements) == pcb
            && self.omitted <= 6000
            && self.parts.len() + self.omitted <= 6000
            && self.detached.len() <= 90000
            && self.pads_part_table.is_some() == pcb
            && self.opaque_part_entries <= 60000
            && (self.pads_part_table == Some(true) || self.opaque_part_entries == 0)
            && (pcb || self.detached.is_empty())
            && self.parts.iter().map(|p| p.pins.len()).sum::<usize>() <= 90000
            && (self.scope != Scope::SinglePageParentInventoryVerified
                || self.complete_parent_inventory())
            && self.parts.iter().all(|p| {
                maybe(&p.designator)
                    && maybe(&p.unique_id)
                    && p.footprint.as_ref().is_none_or(|f| {
                        exact(&f.library_id)
                            && exact(&f.id)
                            && f.project_definition_sha256.as_deref().is_none_or(|v| {
                                self.project_definitions_requested
                                    && digest(v)
                                    && p.uid_in_netlist.or(p.source_reference_agrees) == Some(true)
                                    && p.unique_id.as_deref().is_some_and(exact)
                                    && p.designator.as_deref().is_some_and(exact)
                                    && !p.identity_conflict
                            })
                            && f.project_metadata_owner_sha256
                                .as_deref()
                                .is_none_or(|owner| {
                                    f.library_id == "project"
                                        && digest(owner)
                                        && (f.project_reference_verified == Some(true))
                                            == (owner == sha256(b"project"))
                                })
                    })
                    && (!pcb || p.uid_in_netlist.is_none())
                    && (pcb || p.source_reference_agrees.is_none())
                    && (p.uid_in_netlist != Some(true) || p.unique_id.as_deref().is_some_and(exact))
                    && (p.source_reference_agrees != Some(true)
                        || p.designator.as_deref().is_some_and(exact))
                    && p.pins.iter().all(|pin| {
                        maybe(&pin.number)
                            && maybe(&pin.net)
                            && (pin.kind != Kind::SchematicPin) == pcb
                            && pin.source_assignment.as_ref().is_none_or(|a| a.valid(pin))
                    })
            })
            && self.detached.iter().all(|d| {
                maybe(&d.designator)
                    && maybe(&d.number)
                    && maybe(&d.net)
                    && matches!(
                        d.reason.as_str(),
                        "unnumbered_board_hole"
                            | "board_pad_without_component"
                            | "pad_owner_unverified"
                            | "empty_signal"
                            | "opaque_terminal"
                            | "ambiguous_terminal_owner"
                            | "unplaced_terminal_owner"
                            | "pads_part_ref_repeated"
                            | "pads_part_without_placement"
                            | "placement_not_listed_in_part_table"
                    )
            })
    }
    fn counts(&self) -> Value {
        json!({"parts":self.parts.len(),"terminal_observations":self.parts.iter().map(|p|p.pins.len()).sum::<usize>(),
            "parts_without_pin_inventory":self.parts.iter().filter(|p|!p.pins_known).count(),
            "detached":self.detached.len(),"omitted_unscoped_parts":self.omitted,"scope":self.scope,
            "pads_part_table_present":self.pads_part_table,"opaque_part_table_entries":self.opaque_part_entries,
            "project_definitions_requested":self.project_definitions_requested,
            "project_definitions":self.parts.iter().filter(|p|p.footprint.as_ref().is_some_and(|f|f.project_definition_sha256.is_some())).count(),
            "parts_with_footprint_reference":self.parts.iter().filter(|p|p.footprint.is_some()).count()})
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Captured {
    // Earlier read-only snapshots do not establish a tab for a native import.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tab_id: Option<String>,
    project: String,
    project_id: String,
    window_id: String,
    board_id: String,
    schematic_id: String,
    page_id: String,
    revision: String,
    observation: Observation,
}
impl Captured {
    pub(crate) fn valid(&self) -> bool {
        [
            &self.project,
            &self.project_id,
            &self.board_id,
            &self.schematic_id,
            &self.page_id,
        ]
        .iter()
        .all(|s| exact(s))
            && self.tab_id.as_deref().is_none_or(exact)
            && digest(&self.window_id)
            && digest(&self.revision)
            && self.observation.valid(false)
    }
}

fn unpack(
    row: &mut Value,
    board: &str,
    parent: &str,
    page: &str,
    pcb: Option<&str>,
) -> Result<(String, Observation), Problem> {
    if let Some(code) = row["issue"].as_str() {
        return Err(match code {
            "page_changed" | "pcb_changed" | "no_active_page" | "no_active_pcb"
            | "board_changed" => editor::CHANGED,
            "board_membership" => Problem {
                code: "board_membership",
                message: "The selected document could not be uniquely linked to this schematic and logical board in the current project.",
            },
            "pcb_netlist_format" => Problem {
                code: "board_netlist_format",
                message: "The native PCB netlist is outside the supported PADS signal and terminal syntax.",
            },
            "board_observation_size" | "pcb_observation_size" => Problem {
                code: "board_observation_size",
                message: "Native observations exceed the bounded component, terminal or projected-byte capacity.",
            },
            _ => Problem {
                code: "board_observation_unavailable",
                message: "A bounded, repeatable native netlist and matching active document observation could not be obtained.",
            },
        });
    }
    if row["board_id"].as_str() != Some(board)
        || row["schematic_id"].as_str() != Some(parent)
        || row["page_id"].as_str() != Some(page)
        || row["pcb_id"].as_str() != pcb
        || match pcb {
            Some(id) => row["pcb"]["id"].as_str() != Some(id),
            None => {
                row["page"]["id"].as_str() != Some(page)
                    || row["page"]["schematic_id"].as_str() != Some(parent)
            }
        }
    {
        return Err(INVALID_REPLY);
    }
    let revision = row["revision"]
        .as_str()
        .filter(|s| digest(s))
        .ok_or(INVALID_REPLY)?
        .to_owned();
    let obs: Observation =
        serde_json::from_value(row["observation"].take()).map_err(|_| INVALID_REPLY)?;
    if !obs.valid(pcb.is_some()) {
        return Err(INVALID_REPLY);
    }
    Ok((revision, obs))
}

impl Action for Capture {
    async fn run(self) -> Outcome {
        let target = self.board.target()?;
        if !exact(&self.schematic_id) || !exact(&self.page_id) {
            return Err(invalid(
                "Specify the exact parent schematic and active page UUIDs.",
            ));
        }
        let (info, mut row) = editor::query(
            &target,
            SCHEMATIC,
            json!({"board_id":self.board.board_id,"project_id":self.board.project_id,
            "check_project_footprints":self.check_project_footprints,
            "schematic_id":self.schematic_id,"page_id":self.page_id}),
        )
        .await?;
        let (revision, observation) = unpack(
            &mut row,
            &self.board.board_id,
            &self.schematic_id,
            &self.page_id,
            None,
        )?;
        if observation.project_definitions_requested != self.check_project_footprints {
            return Err(INVALID_REPLY);
        }
        let tab_id = row["tab_id"]
            .as_str()
            .filter(|id| exact(id))
            .ok_or(INVALID_REPLY)?;
        let counts = observation.counts();
        let diagnostics = row["footprint_codes"]
            .as_str()
            .and_then(|codes| footprint_diagnostics::summarize(&observation, codes));
        let (id, issued, expires) = cache::store(Captured {
            tab_id: Some(tab_id.to_owned()),
            project: self.board.project,
            project_id: self.board.project_id,
            window_id: info.window_id(),
            board_id: self.board.board_id.clone(),
            schematic_id: self.schematic_id.clone(),
            page_id: self.page_id.clone(),
            revision: revision.clone(),
            observation,
        })?;
        let mut result = json!({"editor":info,"board_id":self.board.board_id,"schematic_id":self.schematic_id,"page_id":self.page_id,
            "tab_id":tab_id,"capture_id":id,"captured_at":issued,"expires_at":expires,"revision":revision,"coverage":counts,
            "retention":"Only the projected schematic observations and binding are saved locally. Expiry disables access; a later access removes expired captures.",
            "next":"Manually activate the intended PCB under this logical board and call board.compare_netlist."});
        if let Some(diagnostics) = diagnostics {
            result["footprint_diagnostics"] = diagnostics;
        }
        Ok(result)
    }
}

impl Compare {
    fn snapshot(&self, revision: &str, pcb: &Observation) -> Result<String, Problem> {
        let mut signature = sha256(
            &serde_json::to_vec(&(
                "board-compare-v1",
                &self.capture_id,
                &self.pcb_id,
                revision,
                pcb,
                self.view,
                &self.designator,
                &self.net,
            ))
            .map_err(|_| INVALID_REPLY)?,
        );
        if self.view == View::Changes {
            let filters = match self.change_status {
                // Preserve existing page signatures for queries without a status.
                None => serde_json::to_vec(&("changes-v1", signature, &self.change_category)),
                Some(status) => serde_json::to_vec(&(
                    "changes-status-v1",
                    signature,
                    &self.change_category,
                    status,
                )),
            };
            signature = sha256(&filters.map_err(|_| INVALID_REPLY)?);
        }
        Ok(signature)
    }
}

impl Action for Compare {
    async fn run(self) -> Outcome {
        let mut target = self.board.target()?;
        self.paging.check()?;
        if self.view != View::Changes
            && (self.change_category.is_some() || self.change_status.is_some())
        {
            return Err(invalid(
                "change_category and change_status require view=changes.",
            ));
        }
        if !exact(&self.pcb_id)
            || !cache::token(&self.capture_id)
            || !maybe(&self.net)
            || self.designator.as_deref().is_some_and(|s| !exact(s))
            || self
                .expected_snapshot
                .as_deref()
                .is_some_and(|s| !digest(s))
            || self.paging.offset > 0 && self.expected_snapshot.is_none()
        {
            return Err(invalid(
                "Use an exact PCB and capture, bounded filters and the preceding snapshot_id for continuation.",
            ));
        }
        let (saved, issued, expires) = cache::load(&self.capture_id)?;
        if saved.project != self.board.project
            || saved.project_id != self.board.project_id
            || saved.board_id != self.board.board_id
            || target
                .window_id
                .as_ref()
                .is_some_and(|s| s != &saved.window_id)
        {
            return Err(invalid(
                "The capture belongs to another window, project or logical board.",
            ));
        }
        target.window_id = Some(saved.window_id.clone());
        let definitions =
            self.view == View::Changes && saved.observation.project_definitions_requested;
        let (info, mut row) = editor::query(
            &target,
            PCB,
            json!({"board_id":saved.board_id,"page_id":saved.page_id,
            "schematic_id":saved.schematic_id,"pcb_id":self.pcb_id,"include_footprints":self.view==View::Changes,
            "check_project_footprints":definitions,
            "include_pad_assignments":self.view==View::Changes}),
        )
        .await?;
        if info.window_id() != saved.window_id {
            return Err(editor::CHANGED);
        }
        let (revision, pcb) = unpack(
            &mut row,
            &saved.board_id,
            &saved.schematic_id,
            &saved.page_id,
            Some(&self.pcb_id),
        )?;
        if pcb.project_definitions_requested != definitions {
            return Err(INVALID_REPLY);
        }
        let signature = self.snapshot(&revision, &pcb)?;
        if self
            .expected_snapshot
            .as_ref()
            .is_some_and(|s| s != &signature)
        {
            return Err(Problem {
                code: "board_comparison_changed",
                message: "The PCB observation, schematic capture, view or exact filters changed. Restart at offset zero.",
            });
        }
        let result = if self.view == View::Changes {
            let mut page = changes::render(&saved.observation, &pcb, &self);
            eco::handoff(&mut page, &saved.observation, &pcb);
            page
        } else {
            compare::render(
                &saved.observation,
                &pcb,
                self.view,
                self.designator.as_deref(),
                self.net.as_deref(),
                &self.paging,
            )
        };
        let now = crate::edit::epoch()?;
        if now < issued || now >= expires {
            return Err(Problem {
                code: "board_capture_expired",
                message: "The schematic capture expired during the board comparison. Capture the intended schematic again.",
            });
        }
        let mut response = json!({"editor":info,"board_id":saved.board_id,"schematic_id":saved.schematic_id,"page_id":saved.page_id,
            "pcb_id":self.pcb_id,"capture_id":self.capture_id,"captured_at":issued,"expires_at":expires,
            "schematic_revision":saved.revision,"pcb_revision":revision,"snapshot_id":signature,"view":self.view,
            "schematic_coverage":saved.observation.counts(),"pcb_coverage":pcb.counts(),
            "simultaneous":false,"electrical_verified":false,
            "scope":"Earlier schematic netlist versus current PCB PADS declarations and placed pad properties. The PADS stream has no embedded PCB ID. An absent observation may reflect hierarchy, exclusions or unavailable data. Routed copper, manufacturing and current schematic state are unverified."});
        let Value::Object(page) = result else {
            return Err(INVALID_REPLY);
        };
        response.as_object_mut().ok_or(INVALID_REPLY)?.extend(page);
        if let Some(status) = self.change_status {
            response["change_status"] = json!(status);
        }
        Ok(response)
    }
}
