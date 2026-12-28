//! An explicit two-step save when sibling tabs are open. Only tab focus
//! changes during review. A save invokes the native method once and checks
//! every observed page again. The observations are sequential, not atomic.
use super::*;
use crate::state::project_lock;
use std::collections::HashSet;

const VISIT: &str = concat!(
    include_str!("../desktop.js"),
    "\n",
    include_str!("../tab_inventory.js"),
    "\n",
    include_str!("../source_guard.js"),
    "\n",
    include_str!("../save_scope.js"),
    "\n",
    include_str!("../group_save.js")
);
const REPLY_LIMIT: Problem = Problem {
    code: "page_reply_too_large",
    message: "All page sources, guards and escaped UTF-8 reply metadata must fit in 15 MiB. No save was requested. Inspect the open tabs and use the editor for this group.",
};
const INTERRUPTED: Problem = Problem {
    code: "page_review_interrupted",
    message: "Could not confirm all open sibling pages. Check editor.tabs and the active selection. No save was requested during review.",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ReviewPages {
    /// Exact project name from editor.save_scope.
    project: String,
    /// Exact project UUID from editor.save_scope.
    project_id: String,
    /// Exact visible window from the review_request. Required even for a unique name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: String,
    /// Exact active page ID. It must remain the active page before each call.
    document_id: String,
    /// Scope ID from editor.save_scope for the exact set of open tabs.
    #[schemars(length(min = 64, max = 64))]
    scope_id: String,
    /// Current page first, then every other open page in this schematic, in the order returned by review_request.
    #[schemars(length(min = 2, max = 12))]
    page_ids: Vec<String>,
}

// Keep the request flat so a caller can forward request + plan_id as usual.
// Bind the reviewed sources before the first focus-changing visit on apply.
#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct ReviewedPages {
    #[serde(flatten)]
    review: ReviewPages,
    /// Fingerprint of the ordered page IDs, tabs and source revisions from editor.review_pages.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    pages_sha256: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SavePages {
    /// Complete request returned by editor.review_pages.
    request: ReviewedPages,
    /// Single-use ten-minute plan binding each page and source.
    plan_id: String,
}

fn ids(scene: &SaveSnapshot) -> Option<Vec<String>> {
    let s = &scene.summary;
    if s["active"]["kind"] != "page" || s["all_tabs_identified"] != true {
        return None;
    }
    let rows = s["related_documents"].as_array()?;
    let mut result = vec![s["active"]["id"].as_str()?.to_owned()];
    for row in rows.iter().filter(|r| r["active"] == false) {
        let id = row["id"].as_str()?;
        if validate_id(id).is_err()
            || row["tab_id"]
                .as_str()
                .is_none_or(|t| validate_id(t).is_err())
        {
            return None;
        }
        result.push(id.to_owned());
    }
    ((2..=12).contains(&result.len()) && result.iter().collect::<HashSet<_>>().len() == rows.len())
        .then_some(result)
}

pub(super) fn offer(scene: &SaveSnapshot) -> Option<Value> {
    ids(scene).map(|pages|json!({"project":scene.info.project,"project_id":scene.info.project_id,
        "window_id":scene.info.window_id(),"document_id":pages[0],"page_ids":pages,"scope_id":scene.scope_id}))
}

struct PageSet {
    summary: Vec<Value>,
    guards: Vec<Value>,
    sources: Vec<String>,
}

impl PageSet {
    fn fingerprint(&self) -> String {
        sha256(json!(self.summary).to_string().as_bytes())
    }

    fn collect(scene: &SaveSnapshot, rows: &mut Value) -> Option<Self> {
        let pages = ids(scene)?;
        let active = &scene.summary["active"];
        let mut summary =
            vec![json!({"id":active["id"],"tab_id":active["tab_id"],"revision":scene.revision})];
        let mut guards = Vec::new();
        let mut sources = Vec::new();
        let rows = rows.as_array_mut()?;
        if rows.len() + 1 != pages.len() {
            return None;
        }
        let related = scene.summary["related_documents"].as_array()?;
        for (id, data) in pages.iter().skip(1).zip(rows) {
            let tab = related.iter().find(|p| p["id"] == *id)?;
            if data["id"] != *id || data["tab_id"] != tab["tab_id"] || !nonblank(&data["guard"]) {
                return None;
            }
            let Value::String(source) = data.get_mut("source")?.take() else {
                return None;
            };
            let revision = document_revision(&source, id, "SCH_PAGE").ok()?;
            summary.push(json!({"id":id,"tab_id":tab["tab_id"],"revision":revision}));
            guards.push(json!({"id":id,"tab_id":tab["tab_id"],"guard":data["guard"]}));
            sources.push(source);
        }
        Some(Self {
            summary,
            guards,
            sources,
        })
    }
}

impl ReviewPages {
    fn target(&self) -> Result<Target, Problem> {
        validate_id(&self.document_id)?;
        if !(2..=12).contains(&self.page_ids.len())
            || self.page_ids.first() != Some(&self.document_id)
            || self.scope_id.len() != 64
            || !self
                .scope_id
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        {
            return Err(invalid(
                "Use the complete review_request from editor.save_scope, including window_id and all open sibling IDs.",
            ));
        }
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: Some(self.window_id.clone()),
        };
        crate::editor::windows::valid(&target)?;
        Ok(target)
    }
    async fn read(
        &self,
        target: &Target,
        expires: u64,
    ) -> Result<(SaveSnapshot, PageSet), Problem> {
        let scene = save_snapshot(target, &self.document_id).await?;
        if scene.scope_id != self.scope_id || ids(&scene).as_ref() != Some(&self.page_ids) {
            return Err(SCOPE_CHANGED);
        }
        let q = json!({"mode":"review","binding":scene.binding,"page_ids":self.page_ids,"expires":expires});
        let (_, mut raw) = invoke_bound(target, VISIT, q, Some(&scene.info))
            .await
            .map_err(|_| INTERRUPTED)?;
        if raw["phase"] == "reply_limit" && raw["dispatched"] == false && raw["saved"] == false {
            return Err(REPLY_LIMIT);
        }
        if raw["state"] != "reviewed"
            || raw["phase"] != "complete"
            || raw["dispatched"] != false
            || raw["active_restored"] != true
            || raw["saved"] != false
        {
            return Err(INTERRUPTED);
        }
        let pages = PageSet::collect(&scene, raw.get_mut("pages").ok_or(INTERRUPTED)?)
            .ok_or(INTERRUPTED)?;
        Ok((scene, pages))
    }
}

impl ReviewedPages {
    fn plan(&self, expires: u64) -> String {
        let hash = sha256(
            json!(["editor.save_pages", crate::VERSION, self, expires])
                .to_string()
                .as_bytes(),
        );
        crate::desktop::plan(expires, hash)
    }

    fn check(&self, plan_id: &str, expires: u64) -> Result<&ReviewPages, Problem> {
        if self.pages_sha256.len() != 64
            || !self
                .pages_sha256
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            || self.plan(expires) != plan_id
        {
            return Err(STALE);
        }
        Ok(&self.review)
    }
}

impl Action for ReviewPages {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let target = self.target()?;
        let _lock = project_lock(&self.project_id)?;
        let (scene, pages) = self.read(&target, epoch()? + VALID_SECONDS).await?;
        let expires = epoch()? + VALID_SECONDS;
        let request = ReviewedPages {
            review: self,
            pages_sha256: pages.fingerprint(),
        };
        Ok(
            json!({"editor":scene.info,"request":request,"plan_id":request.plan(expires),"expires_unix":expires,
            "pages":pages.summary,"scope_id":scene.scope_id,"active_restored":true,"applied":false,
            "saved":false,"sequential":true,"effect":"On apply, visit each tab again, back up all listed page sources, request one native save of the active schematic and compare all listed sources. Includes pending edits. No tab is closed. No independent storage or synchronization check."}),
        )
    }
}

impl Action for SavePages {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        let expires = check_expiry(&self.plan_id)?;
        let req = self.request.check(&self.plan_id, expires)?;
        let target = req.target()?;
        let lease = Lease::acquire(&req.project_id, &self.plan_id)?;
        let (scene, pages) = req.read(&target, expires).await?;
        if pages.fingerprint() != self.request.pages_sha256 {
            return Err(STALE);
        }
        let intent = json!({"project_id":req.project_id,"page_id":req.document_id,
            "window_id":scene.info.window_id(),"tab_id":scene.summary["active"]["tab_id"],
            "operation":"save_pages","save":true,"time_unix":epoch()?,"revision":scene.revision,
            "scope_id":scene.scope_id,"save_schematic_id":scene.summary["active"]["schematic_id"],
            "related_pages":&pages.summary[1..]});
        let payload = json!({"mode":"save","binding":scene.binding,"expires":expires,
            "page_ids":req.page_ids,"checks":pages.guards});
        check_expiry(&self.plan_id)?;
        lease.begin_with_pages(&scene.source, intent, &pages.sources)?;
        let (mut raw, transport_error, transport_stage) =
            match crate::editor::invoke_evidenced(&target, VISIT, payload, Some(&scene.info)).await
            {
                Ok((_, data)) => (data, None, None),
                Err(failure) => (Value::Null, Some(failure.problem.code), Some(failure.stage)),
            };
        let after = raw["source"]
            .as_str()
            .and_then(|s| document_revision(s, &req.document_id, "SCH_PAGE").ok());
        let verified = raw["state"] == "verified"
            && raw["saved"] == true
            && raw["phase"] == "complete"
            && raw["active_restored"] == true
            && raw["dispatched"] == true
            && after.as_ref() == Some(&scene.revision)
            && raw
                .get_mut("pages")
                .and_then(|rows| PageSet::collect(&scene, rows))
                .is_some_and(|r| r.summary == pages.summary);
        let state = if verified {
            "verified"
        } else if raw["state"] == "save_failed"
            && raw["dispatched"] == true
            && raw["saved"] == false
        {
            "save_failed"
        } else if raw["state"] == "rejected" && raw["dispatched"] == false && raw["saved"] == false
        {
            "rejected"
        } else {
            "unknown"
        };
        let receipt = json!({"state":state,"verified":verified,"saved":raw["saved"],"operation":"save_pages",
            "page_id":req.document_id,"plan_id":self.plan_id,"phase":raw["phase"],
            "host_accepted":if raw["dispatched"]==true { raw["saved"].as_bool() } else { None },
            "active_restored":raw["active_restored"],"before_revision":scene.revision,"after_revision":after,
            "scope_id":scene.scope_id,"verified_pages":verified.then_some(pages.summary.len()),
            "transport_error":transport_error,"transport_stage":transport_stage,"dispatched":raw["dispatched"],
            "independent_persistence_verified":false});
        lease.finish(&receipt)?;
        match state {
            "verified" => Ok(receipt),
            "rejected" if raw["phase"] == "reply_limit" => Err(REPLY_LIMIT),
            "rejected" => Err(STALE),
            "save_failed" => Err(Problem {
                code: "save_failed",
                message: "The editor did not confirm a successful save. Check the page tabs and operation.status.",
            }),
            _ => Err(UNKNOWN),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_plan_binds_the_forwarded_scope_before_visiting_any_page() {
        let input = json!({"project":"Example","project_id":"project","window_id":"a".repeat(64),
            "document_id":"A","page_ids":["A","B"],"scope_id":"b".repeat(64)});
        let mut pages = PageSet {
            summary: vec![
                json!({"id":"A","tab_id":"t1","revision":"1".repeat(64)}),
                json!({"id":"B","tab_id":"t2","revision":"2".repeat(64)}),
            ],
            guards: Vec::new(),
            sources: Vec::new(),
        };
        let request = ReviewedPages {
            review: serde_json::from_value(input.clone()).unwrap(),
            pages_sha256: pages.fingerprint(),
        };
        let plan = request.plan(100);
        let forwarded = json!({"request":request,"plan_id":plan});
        let save: SavePages = serde_json::from_value(forwarded.clone()).unwrap();
        let review = save.request.check(&save.plan_id, 100).unwrap();
        assert_eq!(json!(review), input);
        assert_eq!(forwarded["request"]["page_ids"], input["page_ids"]);
        assert!(save.request.check(&save.plan_id, 101).is_err());
        pages.summary[1]["revision"] = json!("3".repeat(64));
        assert_ne!(pages.fingerprint(), request.pages_sha256);
        for (key, value) in [
            ("project", json!("Other")),
            ("project_id", json!("other")),
            ("window_id", json!("c".repeat(64))),
            ("scope_id", json!("d".repeat(64))),
            ("document_id", json!("B")),
            ("page_ids", json!(["A", "C"])),
            ("pages_sha256", json!(pages.fingerprint())),
        ] {
            let mut altered = forwarded.clone();
            altered["request"][key] = value;
            let changed: SavePages = serde_json::from_value(altered).unwrap();
            assert!(matches!(changed.request.check(&changed.plan_id,100),Err(e) if e==STALE));
        }
        assert!(
            serde_json::from_value::<SavePages>(json!({"request":input,"plan_id":plan})).is_err()
        );
        let mut extra = forwarded;
        extra["request"]["extra"] = json!(true);
        assert!(serde_json::from_value::<SavePages>(extra).is_err());
    }
}
