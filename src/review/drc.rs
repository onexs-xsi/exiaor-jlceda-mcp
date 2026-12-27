use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Info, Target},
    outputs::sha256,
    paging::Paging,
    schematic::{invalid, page_error},
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const CHECK: &str = concat!(
    include_str!("../editor/page.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/drc.js")
);

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Drc {
    #[serde(flatten, skip_serializing)]
    target: Target,
    /// Optional exact active page ID. The native rules apply to its current schematic.
    page_id: Option<String>,
    /// Exact batch_id from the previous result. Required above offset zero. Each call
    /// reruns the checks and returns rows only for a matching content snapshot.
    batch_id: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn problem(issue: &str) -> Problem {
    match issue {
        "drc_source_changed" => Problem {
            code: "drc_source_changed",
            message: "The active schematic page source changed between native checks. Start over at offset zero.",
        },
        "drc_source_unavailable" => Problem {
            code: "drc_source_unavailable",
            message: "The native source could not be matched to the active schematic page.",
        },
        "drc_result_changed" => Problem {
            code: "drc_result_changed",
            message: "The two native detail reports surrounding the strict gate differed. No combined result is available.",
        },
        "drc_unavailable" => Problem {
            code: "drc_unavailable",
            message: "The editor could not return the complete native schematic DRC observations.",
        },
        "invalid_drc" => Problem {
            code: "invalid_drc",
            message: "The native schematic DRC returned an invalid boolean gate or detail report.",
        },
        "drc_too_large" => Problem {
            code: "drc_too_large",
            message: "The schematic source, DRC detail report or selected page exceeds the bounded inspection capacity.",
        },
        "drc_digest_unavailable" => Problem {
            code: "drc_digest_unavailable",
            message: "The desktop could not fingerprint the active page and its DRC observations.",
        },
        _ => page_error(issue),
    }
}

impl Drc {
    fn validate(&self) -> Result<(), Problem> {
        self.paging.check()?;
        if self.page_id.as_deref().is_some_and(|p| p.trim().is_empty()) {
            return Err(invalid("page_id must be nonblank."));
        }
        if self.batch_id.as_deref().is_some_and(|id| !digest(id))
            || (self.paging.offset > 0 && self.batch_id.is_none())
        {
            return Err(invalid(
                "For a continuation, provide the exact 64-character lowercase hexadecimal batch_id returned with the first page.",
            ));
        }
        Ok(())
    }

    fn result(&self, info: Info, data: Value) -> Outcome {
        if let Some(issue) = data["issue"].as_str() {
            return Err(problem(issue));
        }
        let page = &data["page"];
        let required = |v: &Value| v.as_str().is_some_and(|s| !s.trim().is_empty());
        if !required(&page["id"])
            || !required(&page["schematic_id"])
            || !required(&data["tab"])
            || self
                .page_id
                .as_deref()
                .is_some_and(|id| page["id"].as_str() != Some(id))
            || data["details_rechecked"] != true
        {
            return Err(INVALID_REPLY);
        }
        let gate = data["gate_passed"].as_bool().ok_or(INVALID_REPLY)?;
        let total = data["total"].as_u64().ok_or(INVALID_REPLY)?;
        let offset = u64::from(self.paging.offset);
        let count = total
            .saturating_sub(offset)
            .min(u64::from(self.paging.limit));
        let items = data["items"].as_array().ok_or(INVALID_REPLY)?;
        let end = offset + count;
        if total > 32768
            || data["offset"].as_u64() != Some(offset)
            || items.len() != count as usize
            || !items
                .iter()
                .all(|g| g.as_object().is_some_and(|obj| !obj.is_empty()))
            || data.get("next_offset") != Some(&json!((end < total).then_some(end)))
        {
            return Err(INVALID_REPLY);
        }
        let source = data["active_page_revision"]
            .as_str()
            .filter(|id| digest(id))
            .ok_or(INVALID_REPLY)?;
        let details = data["detail_digest"]
            .as_str()
            .filter(|id| digest(id))
            .ok_or(INVALID_REPLY)?;
        if (total == 0) != (details == sha256(b"[]")) {
            return Err(INVALID_REPLY);
        }
        let batch = sha256(
            json!([
                "schematic-drc-v1",
                // The window session is private and intentionally skipped by Info::serialize.
                info.session,
                info,
                page["schematic_id"],
                page["id"],
                data["tab"],
                source,
                gate,
                details
            ])
            .to_string()
            .as_bytes(),
        );
        if self.batch_id.as_deref().is_some_and(|id| id != batch) {
            return Err(Problem {
                code: "drc_batch_changed",
                message: "The rerun did not match the previous window, source, gate and complete ordered report. Restart at offset zero.",
            });
        }
        let (passed, basis) = match (gate, total) {
            (false, _) => (Some(false), "native_gate_failed"),
            (true, 0) => (Some(true), "native_gate_passed_and_details_empty"),
            (true, _) => (None, "native_gate_passed_with_detail_groups"),
        };
        Ok(
            json!({"editor":info,"page":page,"passed":passed,"passed_basis":basis,"gate_passed":gate,
            "native_scope":"current_schematic","source_guard_scope":"active_page_only",
            "same_native_run":false,"details_rechecked":true,"pagination":"rerun_and_match_batch",
            "batch_id":batch,"offset":offset,"total":total,"items":items,"next_offset":data["next_offset"]}),
        )
    }
}

impl Action for Drc {
    async fn run(self) -> Outcome {
        self.validate()?;
        let (info, data) = editor::query(&self.target, CHECK, json!(self)).await?;
        self.result(info, data)
    }
}

/// Private full-batch request. The public action continues to validate its normal page limit.
pub(super) async fn capture(target: Target, page_id: &str) -> Outcome {
    const SCRIPT: &str = concat!(
        include_str!("../editor/page.js"),
        "\n",
        include_str!("../editor/source_guard.js"),
        "\n",
        include_str!("archive/projection.js"),
        "\n",
        include_str!("../editor/drc.js")
    );
    let request = Drc {
        target,
        page_id: Some(page_id.to_owned()),
        batch_id: None,
        paging: Paging {
            offset: 0,
            limit: 32768,
        },
    };
    let (info, data) = editor::query(
        &request.target,
        SCRIPT,
        json!({"page_id":page_id,"archive":true,"offset":0,"limit":32768}),
    )
    .await?;
    let source = data["active_page_revision"].clone();
    let details = data["detail_digest"].clone();
    let mut checked = request.result(info, data)?;
    checked["archive_source_revision"] = source;
    checked["archive_result_digest"] = details;
    Ok(checked)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(offset: usize, batch: Option<&str>) -> Drc {
        serde_json::from_value(
            json!({"project":"Demo","page_id":"p","limit":1,"offset":offset,"batch_id":batch}),
        )
        .unwrap()
    }
    fn info() -> Info {
        Info {
            project: "Demo".into(),
            project_id: "project".into(),
            session: "s".into(),
            editor_version: "4".into(),
            mode: "ONLINE".into(),
        }
    }
    fn sample() -> Value {
        json!({"page":{"id":"p","schematic_id":"s"},"tab":"t","details_rechecked":true,"gate_passed":true,
            "active_page_revision":"1".repeat(64),"detail_digest":sha256(b"[]"),"total":0,"offset":0,"items":[],"next_offset":null})
    }
    #[test]
    fn reports_the_gate_separately_and_requires_empty_details_to_claim_passage() {
        let q = args(0, None);
        assert_eq!(q.result(info(), sample()).unwrap()["passed"], true);
        let mut d = sample();
        d["total"] = json!(1);
        d["items"] = json!([{"group":"g"}]);
        d["detail_digest"] = json!("b".repeat(64));
        let result = q.result(info(), d.clone()).unwrap();
        assert_eq!(result["gate_passed"], true);
        assert!(result["passed"].is_null());
        d["gate_passed"] = json!(false);
        assert_eq!(q.result(info(), d.clone()).unwrap()["passed"], false);
        d["details_rechecked"] = json!(false);
        assert!(q.result(info(), d).is_err());
    }
    #[test]
    fn continuations_require_the_identical_full_observation_and_window() {
        let mut d = sample();
        d["total"] = json!(2);
        d["items"] = json!([{"group":"a"}]);
        d["detail_digest"] = json!("b".repeat(64));
        d["next_offset"] = json!(1);
        let first = args(0, None).result(info(), d.clone()).unwrap();
        assert!(first["editor"].get("session").is_none());
        let q = args(1, first["batch_id"].as_str());
        assert!(args(1, None).validate().is_err());
        assert!(args(0, Some("no")).validate().is_err());
        q.validate().unwrap();
        d["items"] = json!([{"group":"b"}]);
        d["offset"] = json!(1);
        d["next_offset"] = Value::Null;
        assert!(q.result(info(), d.clone()).is_ok());
        for (key, value) in [
            ("active_page_revision", json!("e".repeat(64))),
            ("detail_digest", json!("c".repeat(64))),
            ("gate_passed", json!(false)),
            ("tab", json!("other")),
        ] {
            let mut changed = d.clone();
            changed[key] = value;
            assert_eq!(
                q.result(info(), changed).unwrap_err().code,
                "drc_batch_changed"
            );
        }
        let mut other = info();
        other.session = "another".into();
        assert_eq!(q.result(other, d).unwrap_err().code, "drc_batch_changed");
    }
}
