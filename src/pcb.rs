//! Read and edit the selected project's active PCB without navigating the editor.
pub mod audit;
mod change;
pub mod export;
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
    include_str!("editor/pcb_source.js"),
    "\n",
    include_str!("editor/pcb_inspect.js")
);
const DRC: &str = concat!(
    include_str!("editor/pcb_guard.js"),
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
    /// Placement coordinates (mil), rotation (degrees), layer and footprint. Side follows the layer. No mirror transform is inferred.
    Components,
    /// All native pads by default, including component pads. Restrict to one instance with component_id. shape is a native tuple with unverified units. Only matched direct pads have default_pad_mil. default_pad_evidence separates matching, missing and conflicting evidence.
    Pads,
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
    /// Exact primitive ID for outline, components, pads, tracks, arcs, vias, copper or texts.
    id: Option<String>,
    /// Exact native layer ID for layers, components, pads, tracks, arcs, copper or texts.
    layer: Option<u32>,
    /// Exact net for pads, tracks, arcs, nets, vias or copper. An empty string matches a native empty net.
    net: Option<String>,
    /// Exact designator in the components view.
    designator: Option<String>,
    /// In the pads view, read pads from this footprint instance instead of all pads.
    component_id: Option<String>,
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
            || (self.layer.is_some() && matches!(self.view, Summary | Outline | Nets | Vias))
            || (self.net.is_some()
                && !matches!(self.view, Pads | Tracks | Arcs | Nets | Vias | Copper))
            || (self.component_id.is_some() && self.view != Pads)
            || (self.designator.is_some() && self.view != Components)
        {
            return Err(invalid(
                "Check eda_schema for the filters supported by this PCB view.",
            ));
        }
        Ok(())
    }
}

fn check_page(data: &Value, pcb_id: Option<&str>, paging: &Paging) -> Result<(), Problem> {
    if let Some(issue) = data.get("issue") {
        return Err(match issue.as_str() {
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

impl Action for Inspect {
    async fn run(self) -> Outcome {
        self.check()?;
        let (info, mut data) = editor::query(&self.target, INSPECT, json!(self)).await?;
        check_page(&data, self.pcb_id.as_deref(), &self.paging)?;
        if data["view"] != json!(self.view) {
            return Err(editor::INVALID_REPLY);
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
        if self.batch_id.as_deref().is_some_and(|id| !drc_digest(id)) {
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
        if (has_timestamp && !batch.as_str().is_some_and(drc_digest))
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

fn drc_digest(id: &str) -> bool {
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
