//! Read and edit the selected project's active PCB without navigating the editor.
pub mod arrange;
pub mod assembly;
pub mod audit;
mod change;
pub mod export;
pub mod pad_route;
pub(crate) mod route_bundle;
pub mod route_pair;
pub mod workflow;
pub mod write;
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, Info, Target},
    paging::Paging,
    schematic::invalid,
};

const INSPECT: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/pcb_source.js"),
    "\n",
    include_str!("editor/pcb_inspect.js")
);
const PAD_LINKS: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/pcb_source.js"),
    "\n",
    include_str!("editor/pcb_observation.js"),
    "\n",
    include_str!("editor/pcb_pad_links.js")
);
const OBSERVED: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/pcb_source.js"),
    "\n",
    include_str!("editor/pcb_observation.js"),
    "\n",
    include_str!("editor/pcb_netlist.js"),
    "\n",
    include_str!("editor/pcb_observed_views.js")
);
const DRC: &str = concat!(
    include_str!("editor/pcb_guard.js"),
    "\n",
    include_str!("editor/source_guard.js"),
    "\n",
    include_str!("editor/pcb_drc.js")
);

#[derive(Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Native counts, net entries including any empty net, named_nets excluding it, and the canvas origin relative to the API data origin, in mil.
    #[default]
    Summary,
    /// Native layer IDs, names, types, lock and display status.
    Layers,
    /// Native lines, arcs and polyline paths on board outline layer 11. Returns the bounds of all these primitives separately. Closure and cutout topology are unchecked.
    Outline,
    /// Straight lines, signed arcs and polylines on top/bottom silk (3/4) and board outline (11). Coordinates/width in mil, sweep in degrees. Does not establish loop closure.
    Drawing,
    /// Placement coordinates (mil), rotation (degrees), layer and footprint. Side follows the layer. No mirror transform is inferred.
    Components,
    /// Native Designator attributes on top or bottom silkscreen. IDs are attribute and parent IDs. Hidden values and missing positions are retained. Preview separately verifies the owner and PCB source before a move.
    Designators,
    /// All native pads by default, including component pads. Restrict to one instance with component_id. shape is a native tuple with unverified units. Only matched direct pads have default_pad_mil. default_pad_evidence separates matching, missing and conflicting evidence.
    Pads,
    /// Component pad ownership, exact numbers and PCB source net assignments in one snapshot.
    /// Rows retain unnumbered pads, unknown networks, repeated numbers and unmatched source evidence.
    /// No electrical or routed-connectivity check. Continuation requires the preceding snapshot_id.
    PadLinks,
    /// Terminal declarations in the native PCB PADS netlist, including empty signals and unparsed terminal names. Logical membership only. Supports net and designator.
    Netlist,
    /// Native primitive inventory for one named net, compared with supported serialized board primitives. Net is required. Optional id and native layer select rows. Aggregate length uses the editor's reported units.
    NetObjects,
    /// Current PCB source rule templates, definitions and selectors, including raw-unit context samples. Supports rule_type, rule_name and explicit NET selector names.
    Rules,
    /// Native axis-aligned component bounding boxes in mil. No mechanical, 3D or courtyard clearance check. Supports primitive ID, designator and layer.
    ComponentBounds,
    /// Straight primitives on layer IDs 1, 2 and 15-44, with net, endpoints and width in mil. Does not check enabled signal status.
    Tracks,
    /// Arcs on layer IDs 1, 2 and 15-44, with net, endpoints, width in mil and native sweep in degrees. Does not check enabled signal status.
    Arcs,
    /// Native net names. Connectivity and routed length are not evaluated.
    Nets,
    /// Via centers, hole and outer diameters in mil, native via type and net.
    Vias,
    /// Defined copper pour region boundaries, priority and net. Does not recalculate pours or measure filled copper.
    Copper,
    /// Native text, position (mil), layer, rotation (degrees) and mirror state.
    Texts,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active PCB UUID from project.documents. A different tab is never activated.
    pcb_id: Option<String>,
    #[serde(default)]
    view: View,
    /// Read a stable native source revision for expected_revision in a later
    /// preview. The extra source reads can fail on large documents. Default false.
    #[serde(default)]
    include_revision: bool,
    /// Exact primitive ID. In pad_links this matches a native pad/via instance ID or a source-local ID. In rules it matches the source record ID.
    id: Option<String>,
    /// Exact native layer ID for layers, components, component_bounds, designators, net_objects, pads, tracks, arcs, copper or texts.
    layer: Option<u32>,
    /// Exact net for pads, pad_links, tracks, arcs, nets, vias, copper, netlist or a direct NET rule selector. Required for net_objects. In pad_links either
    /// explicit source or native name can match, even if they disagree. Empty matches an explicit empty net.
    net: Option<String>,
    /// Exact designator in components, designators, component_bounds, netlist or pad_links.
    designator: Option<String>,
    /// Exact placed component ID in pads, designators or pad_links.
    component_id: Option<String>,
    /// In rules, match an explicit rule or selector-assignment type.
    rule_type: Option<String>,
    /// In rules, match an explicit rule or selector-assignment name.
    rule_name: Option<String>,
    /// In pad_links, netlist, net_objects, rules and component_bounds, bind to the preceding snapshot_id. Required after offset zero.
    expected_snapshot: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Inspect {
    fn check(&self) -> Result<(), Problem> {
        use View::*;
        self.paging.check()?;
        if [&self.pcb_id, &self.id, &self.component_id, &self.designator]
            .into_iter()
            .flatten()
            .any(|x| x.trim().is_empty())
        {
            return Err(invalid(
                "Provide nonblank IDs and designator when specified.",
            ));
        }
        if (self.id.is_some() && matches!(self.view, Summary | Layers | Nets))
            || (self.view == Drawing && self.layer.is_some_and(|l| !matches!(l, 3 | 4 | 11)))
            || (self.layer.is_some()
                && matches!(
                    self.view,
                    Summary | Outline | Nets | Vias | PadLinks | Netlist | Rules
                ))
            || (self.net.is_some()
                && !matches!(
                    self.view,
                    Pads | PadLinks
                        | Tracks
                        | Arcs
                        | Nets
                        | Vias
                        | Copper
                        | Netlist
                        | Rules
                        | NetObjects
                ))
            || (self.view == NetObjects && self.net.as_deref().is_none_or(|s| s.trim().is_empty()))
            || (self.component_id.is_some() && !matches!(self.view, Pads | PadLinks | Designators))
            || (self.designator.is_some()
                && !matches!(
                    self.view,
                    Components | PadLinks | Designators | Netlist | ComponentBounds
                ))
            || (self.id.is_some() && self.view == Netlist)
            || ((self.rule_type.is_some() || self.rule_name.is_some()) && self.view != Rules)
            || [self.rule_type.as_deref(), self.rule_name.as_deref()]
                .into_iter()
                .flatten()
                .any(|s| s.trim().is_empty() || s.len() > 512)
            || self
                .expected_snapshot
                .as_deref()
                .is_some_and(|s| !self.view.bound() || !pcb_digest(s))
            || (self.view.bound() && self.paging.offset > 0 && self.expected_snapshot.is_none())
        {
            return Err(invalid(
                "Check eda_schema for the filters supported by this PCB view.",
            ));
        }
        Ok(())
    }
}

impl View {
    fn bound(&self) -> bool {
        matches!(
            self,
            Self::PadLinks | Self::Netlist | Self::Rules | Self::ComponentBounds | Self::NetObjects
        )
    }
}

fn check_page(data: &Value, pcb_id: Option<&str>, paging: &Paging) -> Result<(), Problem> {
    if let Some(issue) = data.get("issue") {
        return Err(match issue.as_str() {
            Some("pcb_observation_unavailable") => Problem {
                code: "pcb_observation_unavailable",
                message: "The active board source, required native fields or observation fingerprint could not be read.",
            },
            Some("pcb_observation_changed") => Problem {
                code: "pcb_observation_changed",
                message: "The PCB source or observation changed. Restart this view from offset zero.",
            },
            Some("pcb_observation_size") => Problem {
                code: "pcb_observation_size",
                message: "The selected PCB observation exceeds its bounded data or response capacity.",
            },
            Some("pcb_netlist_format") => Problem {
                code: "pcb_netlist_format",
                message: "The native PADS netlist did not contain the recognized complete signal section. Membership was not reported.",
            },
            Some("pcb_net_not_observed") => Problem {
                code: "pcb_net_not_observed",
                message: "The exact requested net was absent from the current board's native net name inventory.",
            },
            Some("no_active_pcb") => Problem {
                code: "no_active_pcb",
                message: "The requested project needs an active PCB editing tab.",
            },
            Some("pcb_changed") => Problem {
                code: "pcb_changed",
                message: "The active PCB or tab did not match throughout the request. Check project.documents.",
            },
            Some("component_missing") => Problem {
                code: "component_missing",
                message: "The active PCB has no matching component.",
            },
            Some("pad_links_changed") => Problem {
                code: "pad_links_changed",
                message: "The PCB source or pad observation changed. Read pad_links again from offset zero.",
            },
            Some("pad_links_size") => Problem {
                code: "pad_links_size",
                message: "The native PCB source or pad inventory exceeds the bounded ownership inspection.",
            },
            Some("pad_links_unavailable") => Problem {
                code: "pad_links_unavailable",
                message: "The desktop could not provide a stable PCB source and native pad inventory.",
            },
            Some("incomplete_drc") => Problem {
                code: "incomplete_drc",
                message: "The editor could not evaluate all PCB rules. A passing result is unavailable.",
            },
            Some("drc_result_changed") => Problem {
                code: "drc_result_changed",
                message: "The refreshed check and its immediate native readback differed. Start a new check.",
            },
            Some("drc_source_changed") => Problem {
                code: "drc_source_changed",
                message: "The active PCB content changed during the check or readback.",
            },
            Some("drc_source_unavailable") => Problem {
                code: "drc_source_unavailable",
                message: "The native PCB source could not be matched to the active board.",
            },
            Some("drc_digest_unavailable") => Problem {
                code: "drc_digest_unavailable",
                message: "The desktop could not fingerprint the PCB and its DRC observation.",
            },
            Some("drc_batch_changed") => DRC_BATCH_CHANGED,
            Some("drc_too_large") => Problem {
                code: "drc_too_large",
                message: "The native PCB source, DRC detail or requested page exceeds the bounded inspection capacity.",
            },
            Some("invalid_drc") => Problem {
                code: "invalid_drc",
                message: "The native DRC status, counts, timestamp or violation records are invalid.",
            },
            Some("drc_unavailable") => Problem {
                code: "drc_unavailable",
                message: "The desktop could not read the PCB source or DRC result.",
            },
            Some("invalid_drc_page") => invalid(
                "Use run only on the first page. Continue using last and the preceding batch_id.",
            ),
            _ => editor::INVALID_REPLY,
        });
    }
    let id = data["pcb"]["id"]
        .as_str()
        .filter(|id| !id.trim().is_empty())
        .ok_or(editor::INVALID_REPLY)?;
    if pcb_id.is_some_and(|expected| expected != id) {
        return Err(Problem {
            code: "pcb_changed",
            message: "The result belongs to a different PCB.",
        });
    }
    let total = data["total"].as_u64().ok_or(editor::INVALID_REPLY)?;
    let offset = u64::from(paging.offset);
    let count = total.saturating_sub(offset).min(u64::from(paging.limit));
    let end = offset + count;
    if data["offset"].as_u64() != Some(offset)
        || data["items"].as_array().map(Vec::len) != Some(count as usize)
        || data.get("next_offset") != Some(&json!((end < total).then_some(end)))
    {
        return Err(editor::INVALID_REPLY);
    }
    Ok(())
}

fn check_pad_links(data: &Value) -> Result<(), Problem> {
    let count = |field: &str| {
        data["coverage"][field]
            .as_u64()
            .filter(|n| *n <= 30_000)
            .ok_or(editor::INVALID_REPLY)
    };
    let paired = count("exact_id_pairs")?;
    let pads = count("matched_component_pads")?;
    let vias = count("matched_component_vias")?;
    if paired + count("unmatched_source_mappings")? != count("source_mappings")?
        || pads + vias > paired
        || pads > count("native_component_pads")?
        || vias > count("native_vias")?
        || vias > count("via_spatial_summaries")?
    {
        return Err(editor::INVALID_REPLY);
    }
    let items = data["items"].as_array().ok_or(editor::INVALID_REPLY)?;
    let mut visible_pads = 0;
    let mut visible_vias = 0;
    for row in items {
        let status = row["status"].as_str().ok_or(editor::INVALID_REPLY)?;
        let via = match status {
            "owner_id_number_net_agree" => false,
            "component_via_id_net_agree" => true,
            _ => continue,
        };
        let field = |k: &str| {
            row[k]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or(editor::INVALID_REPLY)
        };
        let owner = field("component_id")?;
        let local = field("source_local_id")?;
        let number = field("source_number")?;
        if field("id")?.strip_prefix(owner) != Some(local)
            || field("native_parent_id")? != owner
            || !row["native_net"].is_string()
            || row["native_net"] != row["source_net"]
        {
            return Err(editor::INVALID_REPLY);
        }
        if via {
            if row["kind"] != "component_via"
                || number != local
                || row.get("native_number") != Some(&Value::Null)
                || row["summary_layer"] != 12
                || row["summary_net"] != row["native_net"]
            {
                return Err(editor::INVALID_REPLY);
            }
            visible_vias += 1;
        } else {
            if row["kind"] != "component_pad"
                || field("native_number")? != number
                || row["native_same_number"] != 1
                || row["source_same_number"] != 1
            {
                return Err(editor::INVALID_REPLY);
            }
            visible_pads += 1;
        }
    }
    if visible_pads > pads || visible_vias > vias {
        return Err(editor::INVALID_REPLY);
    }
    Ok(())
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.check()?;
        let script = match &self.view {
            View::PadLinks => PAD_LINKS,
            View::Netlist | View::Rules | View::ComponentBounds | View::NetObjects => OBSERVED,
            _ => INSPECT,
        };
        let (info, mut data) = editor::query(&self.target, script, json!(self)).await?;
        editor::read_revision(&mut data, self.include_revision, "pcb", "PCB")?;
        check_page(&data, self.pcb_id.as_deref(), &self.paging)?;
        if data["view"] != json!(self.view) {
            return Err(editor::INVALID_REPLY);
        }
        if matches!(self.view, View::PadLinks) {
            check_pad_links(&data)?;
        }
        if self.view.bound() {
            let snapshot = data["snapshot_id"]
                .as_str()
                .filter(|&s| pcb_digest(s))
                .ok_or(editor::INVALID_REPLY)?;
            if self
                .expected_snapshot
                .as_deref()
                .is_some_and(|s| snapshot != s)
                || !data["coverage"].is_object()
                || data["electrical_verified"] != false
            {
                return Err(editor::INVALID_REPLY);
            }
        }
        data["editor"] = json!(info);
        Ok(data)
    }
}

#[derive(Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum DrcMode {
    /// Refresh the editor's last DRC result and read it back. First page only.
    #[default]
    Run,
    /// Read the native cache. Its original target and freshness are unproven. passed is null.
    Last,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Drc {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active PCB UUID from project.documents.
    pcb_id: Option<String>,
    #[serde(default)]
    mode: DrcMode,
    /// Previous observation's batch_id. Required for offsets above zero. Continue using last, even after run.
    batch_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Drc {
    fn check(&self) -> Result<(), Problem> {
        self.paging.check()?;
        if self.pcb_id.as_ref().is_some_and(|id| id.trim().is_empty()) {
            return Err(invalid("Provide a nonblank pcb_id."));
        }
        if self.batch_id.as_deref().is_some_and(|id| !pcb_digest(id)) {
            return Err(invalid(
                "Provide the exact 64-character lowercase hexadecimal DRC batch_id.",
            ));
        }
        if self.mode == DrcMode::Run && (self.paging.offset != 0 || self.batch_id.is_some()) {
            return Err(invalid(
                "Run refreshes a check on its first page only. Use last with batch_id to continue.",
            ));
        }
        if self.paging.offset > 0 && self.batch_id.is_none() {
            return Err(invalid(
                "A continuation requires the preceding DRC batch_id.",
            ));
        }
        Ok(())
    }

    fn result(&self, info: Info, mut data: Value) -> Outcome {
        check_page(&data, self.pcb_id.as_deref(), &self.paging)?;
        let failed = data["failed_rules"].as_u64().ok_or(editor::INVALID_REPLY)?;
        let reported = data["reported_violations"]
            .as_u64()
            .ok_or(editor::INVALID_REPLY)?;
        let timestamp = data.get("checked_at").ok_or(editor::INVALID_REPLY)?;
        if data["mode"] != json!(self.mode)
            || data["source_stable"] != true
            || !(timestamp.is_null() || timestamp.is_u64())
        {
            return Err(editor::INVALID_REPLY);
        }
        let batch = data.get("batch_id").ok_or(editor::INVALID_REPLY)?;
        let has_timestamp = timestamp.as_u64().is_some_and(|t| t > 0);
        if (has_timestamp && !batch.as_str().is_some_and(pcb_digest))
            || (!has_timestamp && !batch.is_null())
        {
            return Err(editor::INVALID_REPLY);
        }
        if self
            .batch_id
            .as_deref()
            .is_some_and(|expected| batch.as_str() != Some(expected))
        {
            return Err(DRC_BATCH_CHANGED);
        }
        let total = data["total"].as_u64().ok_or(editor::INVALID_REPLY)?;
        let state = data["state"].as_str().ok_or(editor::INVALID_REPLY)?;
        let fresh = self.mode == DrcMode::Run;
        let passed = match state {
            "passed" if fresh && failed == 0 && reported == 0 && total == 0 => Some(true),
            "failed" if fresh && failed == 0 && reported > 0 && reported == total => Some(false),
            "passed" | "failed" | "notChecked" | "checking" | "incomplete" => None,
            _ => return Err(editor::INVALID_REPLY),
        };
        if !has_timestamp {
            data["next_offset"] = Value::Null;
        }
        data["detail_count_matches"] = json!(reported == total);
        data["result_scope"] = json!(if fresh {
            "fresh_run"
        } else {
            "cached_unattributed"
        });
        data["passed"] = json!(passed);
        data["editor"] = json!(info);
        Ok(data)
    }
}

const DRC_BATCH_CHANGED: Problem = Problem {
    code: "drc_batch_changed",
    message: "This observation does not match the supplied DRC batch_id. Read again from offset zero.",
};

/// The archive captures one refresh and cache readback; normal pcb.drc remains paginated.
pub(crate) async fn capture_drc(target: Target, pcb_id: &str) -> Outcome {
    const SCRIPT: &str = concat!(
        include_str!("editor/pcb_guard.js"),
        "\n",
        include_str!("editor/source_guard.js"),
        "\n",
        include_str!("review/archive/projection.js"),
        "\n",
        include_str!("editor/pcb_drc.js")
    );
    let request = Drc {
        target,
        pcb_id: Some(pcb_id.to_owned()),
        mode: DrcMode::Run,
        batch_id: None,
        paging: Paging {
            offset: 0,
            limit: 32768,
        },
    };
    let (info, data) = editor::query(
        &request.target,
        SCRIPT,
        json!({"pcb_id":pcb_id,"archive":true,"mode":"run","offset":0,"limit":32768}),
    )
    .await?;
    request.result(info, data)
}

fn pcb_digest(id: &str) -> bool {
    id.len() == 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

impl Action for Drc {
    async fn run(self) -> Outcome {
        self.check()?;
        let (info, data) = editor::query(&self.target, DRC, json!(self)).await?;
        self.result(info, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn inspect(mut args: Value) -> Inspect {
        args["project"] = json!("Demo");
        serde_json::from_value(args).unwrap()
    }
    fn info() -> Info {
        Info {
            session: "s".into(),
            editor_version: "1".into(),
            project: "Demo".into(),
            project_id: "project-1".into(),
            mode: "ONLINE".into(),
        }
    }
    #[test]
    fn pad_links_continuation_requires_the_observed_snapshot() {
        inspect(json!({"view":"pad_links","id":"p","net":"","component_id":"c","designator":"U1"}))
            .check()
            .unwrap();
        inspect(json!({"view":"pad_links","offset":1,"expected_snapshot":"f".repeat(64)}))
            .check()
            .unwrap();
        for q in [
            json!({"view":"pad_links","offset":1}),
            json!({"view":"pad_links","layer":1}),
            json!({"view":"pad_links","expected_snapshot":"AB"}),
            json!({"view":"pads","expected_snapshot":"f".repeat(64)}),
        ] {
            assert_eq!(inspect(q).check().unwrap_err().code, "invalid_args");
        }
    }

    #[test]
    fn matched_component_via_requires_the_observed_full_id_and_spatial_owner() {
        let value = json!({
            "coverage": {"source_mappings":1,"exact_id_pairs":1,"unmatched_source_mappings":0,
                "matched_component_pads":0,"matched_component_vias":1,"native_component_pads":0,
                "native_vias":2,"via_spatial_summaries":2},
            "items":[{"kind":"component_via","status":"component_via_id_net_agree","component_id":"part",
                "native_parent_id":"part","id":"partv","source_local_id":"v","source_number":"v",
                "native_number":null,"native_net":"N","source_net":"N","summary_net":"N","summary_layer":12}]
        });
        check_pad_links(&value).unwrap();
        for (key, replacement) in [
            ("id", json!("v")),
            ("source_number", json!("01")),
            ("native_parent_id", json!("other")),
            ("native_number", json!("v")),
            ("summary_layer", json!(1)),
            ("summary_net", json!("other")),
        ] {
            let mut changed = value.clone();
            changed["items"][0][key] = replacement;
            assert!(check_pad_links(&changed).is_err());
        }
    }
    #[test]
    fn observation_filters_and_continuation_are_view_specific() {
        for view in ["pad_links", "component_bounds", "netlist", "rules"] {
            assert!(inspect(json!({"view":view,"offset":2})).check().is_err());
            assert!(
                inspect(json!({"view":view,"offset":2,"expected_snapshot":"b".repeat(64)}))
                    .check()
                    .is_ok()
            );
        }
        assert!(
            inspect(json!({"view":"net_objects","net":"G","offset":1}))
                .check()
                .is_err()
        );
        for good in [
            json!({"view":"rules","rule_type":"spacing","rule_name":"A","net":"ground"}),
            json!({"view":"net_objects","net":"G","layer":1,"offset":1,"expected_snapshot":"f".repeat(64)}),
            json!({"view":"netlist","net":"G","designator":"U1"}),
            json!({"view":"component_bounds","id":"placed","layer":2,"designator":"U1"}),
        ] {
            assert!(inspect(good).check().is_ok());
        }
        for bad in [
            json!({"view":"netlist","id":"pin"}),
            json!({"view":"net_objects"}),
            json!({"view":"net_objects","net":""}),
            json!({"view":"components","rule_name":"A"}),
            json!({"view":"rules","layer":1}),
            json!({"view":"rules","rule_name":" "}),
        ] {
            assert!(inspect(bad).check().is_err());
        }
    }
    #[test]
    fn filters_reject_invalid_views_and_preserve_an_empty_native_net() {
        for args in [
            json!({"view":"summary","id":"p"}),
            json!({"view":"outline","net":"A"}),
            json!({"view":"vias","layer":1}),
            json!({"view":"tracks","component_id":"c"}),
            json!({"view":"pads","designator":"U1"}),
            json!({"pcb_id":" "}),
            json!({"limit":101}),
        ] {
            assert_eq!(inspect(args).check().unwrap_err().code, "invalid_args");
        }
        let q = inspect(
            json!({"project_id":"pr","view":"pads","component_id":"c","net":"","layer":2,"limit":1}),
        );
        q.check().unwrap();
        let args = json!(q);
        assert_eq!(args["net"], "");
        assert!(args.get("project_id").is_none());
    }
    #[test]
    fn tab_and_pagination_mismatches_discard_the_rows() {
        let paging = Paging {
            offset: 2,
            limit: 1,
        };
        let mut data =
            json!({"pcb":{"id":"b"},"items":[{"id":"x"}],"offset":2,"total":4,"next_offset":3});
        check_page(&data, Some("b"), &paging).unwrap();
        assert_eq!(
            check_page(&data, Some("other"), &paging).unwrap_err().code,
            "pcb_changed"
        );
        data["next_offset"] = Value::Null;
        assert!(check_page(&data, None, &paging).is_err());
        data["issue"] = json!("no_active_pcb");
        assert_eq!(
            check_page(&data, None, &paging).unwrap_err().code,
            "no_active_pcb"
        );
    }
    #[test]
    fn a_cached_or_partial_check_cannot_imply_a_clean_design() {
        let q: Drc = serde_json::from_value(json!({"project":"Demo","mode":"last"})).unwrap();
        let mut data = json!({"mode":"last","state":"notChecked","pcb":{"id":"b"},"offset":0,"total":0,"items":[],"next_offset":null,"failed_rules":0,"reported_violations":0,
            "checked_at":1,"batch_id":"a".repeat(64),"source_stable":true});
        for state in ["passed", "failed", "incomplete", "notChecked", "checking"] {
            data["state"] = json!(state);
            let result = q.result(info(), data.clone()).unwrap();
            assert!(result["passed"].is_null());
            assert_eq!(result["result_scope"], "cached_unattributed");
            assert_eq!(result["state"], state);
        }
        let q: Drc = serde_json::from_value(json!({"project":"Demo"})).unwrap();
        data["mode"] = json!("run");
        data["state"] = json!("passed");
        assert_eq!(q.result(info(), data.clone()).unwrap()["passed"], true);
        data["failed_rules"] = json!(1);
        assert!(q.result(info(), data.clone()).unwrap()["passed"].is_null());
        data["failed_rules"] = json!(0);
        data["reported_violations"] = json!(1);
        data["state"] = json!("failed");
        let partial = q.result(info(), data.clone()).unwrap();
        assert!(partial["passed"].is_null());
        assert_eq!(partial["detail_count_matches"], false);
        data["items"] = json!([{"globalIndex":"v"}]);
        data["total"] = json!(1);
        assert_eq!(q.result(info(), data.clone()).unwrap()["passed"], false);
        data["state"] = json!("checking");
        assert!(q.result(info(), data).unwrap()["passed"].is_null());
    }

    #[test]
    fn drc_pagination_requires_the_prior_observation_and_a_check_timestamp() {
        let digest = "f".repeat(64);
        for args in [
            json!({"project":"Demo","offset":1}),
            json!({"project":"Demo","batch_id":digest}),
            json!({"project":"Demo","mode":"last","offset":1}),
            json!({"project":"Demo","mode":"last","batch_id":"bad"}),
        ] {
            let q: Drc = serde_json::from_value(args).unwrap();
            assert_eq!(q.check().unwrap_err().code, "invalid_args");
        }
        let q: Drc = serde_json::from_value(
            json!({"project":"Demo","mode":"last","batch_id":digest,"offset":1,"limit":1}),
        )
        .unwrap();
        q.check().unwrap();
        let mut data = json!({"mode":"last","state":"failed","pcb":{"id":"b"},"offset":1,"total":2,"items":[{"globalIndex":"two"}],"next_offset":null,"failed_rules":0,"reported_violations":2,"checked_at":1,"batch_id":"e".repeat(64),"source_stable":true});
        assert_eq!(
            q.result(info(), data.clone()).unwrap_err().code,
            "drc_batch_changed"
        );
        data["batch_id"] = json!(digest);
        assert!(q.result(info(), data.clone()).is_ok());
        let first: Drc =
            serde_json::from_value(json!({"project":"Demo","mode":"last","limit":1})).unwrap();
        data["offset"] = json!(0);
        data["next_offset"] = json!(1);
        data["checked_at"] = Value::Null;
        data["batch_id"] = Value::Null;
        let first_page = first.result(info(), data).unwrap();
        assert_eq!(first_page["total"], 2);
        assert!(first_page["batch_id"].is_null());
        assert!(first_page["next_offset"].is_null());
    }
}
