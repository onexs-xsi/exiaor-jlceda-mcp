//! Local console messages use the same typed tools and recent list as one MCP session.
#[cfg(test)]
use super::queue::correlation;
use super::queue::{MAX_SEQ, Prepared};
use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

use crate::{
    NAME, VERSION, catalog::Problem, connection, diagnostics, editor, json_input, mcp::Server,
    support,
};

const INVALID: Problem = Problem {
    code: "invalid_request",
    message: "Use a positive safe integer seq, a supported op and an args object.",
};
const BAD_ARGS: Problem = Problem {
    code: "invalid_args",
    message: "Check the arguments for the selected operation.",
};
const UNCONFIRMED: Problem = Problem {
    code: "confirmation_required",
    message: "Review the exact write and confirm it explicitly before execution.",
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Message {
    op: String,
    args: Map<String, Value>,
    #[serde(default)]
    confirmed: bool,
}

fn hello() -> Value {
    let executable = std::env::current_exe().ok();
    let guard = crate::desktop::acquire(crate::catalog::Channel::Cli).ok();
    let cli = guard
        .as_ref()
        .and_then(|_| editor::candidate())
        .filter(|p| diagnostics::local_cli_candidate(p));
    json!({
        "name":NAME, "version":VERSION, "revision":crate::build_info::source_revision(),
        "platform":std::env::consts::OS,
        "executable":executable.as_ref().map(|p|p.to_string_lossy()),
        "cli_path":cli.as_ref().map(|p|p.to_string_lossy()),
        "cli_available":cli.is_some(), "transport":"stdio"
    })
}

fn parameters<T: DeserializeOwned>(args: Value) -> Result<Parameters<T>, Problem> {
    serde_json::from_value(args)
        .map(Parameters)
        .map_err(|_| BAD_ARGS)
}

// Console-only operations stay on the serial worker. Do not put a report, URL
// or a persistent consent flag in the tool server or in the recent list.
#[derive(Default)]
pub(super) struct Support {
    desktop: crate::plugin::Console,
    preview: Option<Selection>,
    // Bind the intended operation before doing any network or disk work.
    update_plan: Option<(&'static str, String)>,
}

// A manual draft exists only while its exact approval is still selectable.
// Neither the transport nor the approval IPC accepts replacement report data.
struct Selection {
    target: String,
    id: String,
    sha: String,
    draft: Option<support::Defect>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Stage {
    request: Value,
    plan_id: String,
}

impl Support {
    fn finish_report(
        &mut self,
        selected: Selection,
        result: Result<Value, Problem>,
    ) -> Result<Value, Problem> {
        if result.as_ref().is_err_and(|e| {
            matches!(
                e.code,
                "report_unconfirmed" | "report_throttled" | "receiver_unavailable"
            )
        }) {
            self.preview = Some(selected);
        }
        result
    }

    fn request(&mut self, op: &str, args: Value, confirmed: bool) -> Result<Value, Problem> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Target {
            target: String,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Resume {
            receipt: String,
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Approval {
            report_id: String,
            sha256: String,
        }

        let writing = matches!(op, "support_clear" | "support_send");
        if confirmed != writing {
            return Err(if writing { UNCONFIRMED } else { INVALID });
        }
        // A refresh, a clear or a new selection always supersedes the last
        // preview, even if preparing the next one fails.
        let previous = self.preview.take();
        match op {
            "support_probe" if args == json!({}) => Ok(diagnostics::probe()),
            "support_history" if args == json!({}) => Ok(diagnostics::history()),
            "support_clear" if args == json!({}) => Ok(diagnostics::clear()),
            "support_discard" if args == json!({}) => Ok(json!({"status":"discarded"})),
            "support_preview" | "support_resume" | "support_defect" => {
                let mut draft = None;
                let result = if op == "support_defect" {
                    let form = support::Defect::new(args)?;
                    let report = form.preview()?;
                    draft = Some(form);
                    report
                } else if op == "support_resume" {
                    let Resume { receipt } = serde_json::from_value(args).map_err(|_| BAD_ARGS)?;
                    support::resume(receipt.as_bytes())?
                } else {
                    let Target { target } = serde_json::from_value(args).map_err(|_| BAD_ARGS)?;
                    support::preview(&target)?
                };
                let target = result["target"].as_str().ok_or(INVALID)?;
                let id = result["report_id"].as_str().ok_or(INVALID)?;
                let sha = result["sha256"].as_str().ok_or(INVALID)?;
                self.preview = Some(Selection {
                    target: target.to_owned(),
                    id: id.to_owned(),
                    sha: sha.to_owned(),
                    draft,
                });
                Ok(result)
            }
            "support_send" => {
                let approval: Approval = serde_json::from_value(args).map_err(|_| BAD_ARGS)?;
                let selected = previous
                    .filter(|s| s.id == approval.report_id && s.sha == approval.sha256)
                    .ok_or(Problem {
                        code: "diagnostic_changed",
                        message: "Review the current report again. Nothing was sent.",
                    })?;
                // The native sender reconstructs the report and checks the
                // digest again. A retry still requires a fresh confirmation.
                let result = match &selected.draft {
                    Some(draft) => draft.send(&selected.id, &selected.sha),
                    None => support::send(&selected.target, &selected.id, &selected.sha),
                };
                self.finish_report(selected, result)
            }
            _ => Err(BAD_ARGS),
        }
    }
}

async fn invoke(
    server: &Server,
    local: &mut Support,
    envelope: Value,
) -> Result<CallToolResult, Problem> {
    let Message {
        op,
        args,
        confirmed,
    } = serde_json::from_value(envelope).map_err(|_| INVALID)?;
    let args = Value::Object(args);
    Ok(match op.as_str() {
        "desktop_status" | "desktop_switch" | "plugin_pair" | "plugin_allow" | "plugin_cancel"
        | "plugin_disconnect" => {
            if op != "desktop_status" && !confirmed {
                return Err(UNCONFIRMED);
            }
            CallToolResult::structured(local.desktop.request(&op, args, confirmed)?)
        }
        "update_processes" if !confirmed && args == json!({}) => {
            CallToolResult::structured(super::shutdown::status()?)
        }
        "update_exit" if !confirmed => return Err(UNCONFIRMED),
        "update_exit" if args == json!({}) => {
            super::shutdown::release()?;
            CallToolResult::structured(json!({"exiting":true}))
        }
        "update_status" if !confirmed && args == json!({}) => {
            CallToolResult::structured(crate::update::status()?)
        }
        "update_verify" => {
            local.update_plan = None;
            if confirmed {
                return Err(INVALID);
            }
            let request: crate::update::Verify =
                serde_json::from_value(args).map_err(|_| BAD_ARGS)?;
            CallToolResult::structured(request.check()?)
        }
        "update_check" => {
            local.update_plan = None;
            if confirmed || args != json!({}) {
                return Err(BAD_ARGS);
            }
            CallToolResult::structured(crate::update::online_check()?)
        }
        "update_inspect" | "update_prepare" => {
            local.update_plan = None;
            if confirmed {
                return Err(INVALID);
            }
            let result = if op == "update_prepare" {
                serde_json::from_value::<crate::update::Download>(args)
                    .map_err(|_| BAD_ARGS)?
                    .check(None)?
            } else {
                serde_json::from_value::<crate::update::Request>(args)
                    .map_err(|_| BAD_ARGS)?
                    .check(None)?
            };
            let next = if op == "update_prepare" {
                "update_download"
            } else {
                "update_stage"
            };
            local.update_plan = result["plan_id"].as_str().map(|id| (next, id.into()));
            CallToolResult::structured(result)
        }
        "update_stage" | "update_download" if !confirmed => return Err(UNCONFIRMED),
        "update_stage" | "update_download" => {
            let previous = local.update_plan.take();
            let Stage { request, plan_id } = serde_json::from_value(args).map_err(|_| BAD_ARGS)?;
            if previous.as_ref().map(|(action, id)| (*action, id)) != Some((op.as_str(), &plan_id))
            {
                return Err(Problem {
                    code: "update_changed",
                    message: "Review this package in the current console before staging.",
                });
            }
            // Both sources bind the request, operation and reviewed bytes
            // into the plan. No download or publication accepts a stale plan.
            let result = if op == "update_download" {
                serde_json::from_value::<crate::update::Download>(request)
                    .map_err(|_| BAD_ARGS)?
                    .check(Some(&plan_id))?
            } else {
                serde_json::from_value::<crate::update::Request>(request)
                    .map_err(|_| BAD_ARGS)?
                    .check(Some(&plan_id))?
            };
            CallToolResult::structured(result)
        }
        "support_probe" | "support_history" | "support_preview" | "support_resume"
        | "support_defect" | "support_discard" | "support_clear" | "support_send" => {
            CallToolResult::structured(local.request(&op, args, confirmed)?)
        }
        "hello" | "connection" if args != json!({}) => return Err(BAD_ARGS),
        "hello" => CallToolResult::structured(hello()),
        "connection" => CallToolResult::structured(connection::check().await?),
        "find" => server.eda_find(parameters(args)?),
        "schema" => server.eda_schema(parameters(args)?),
        "read" => {
            let id = args["id"].as_str().unwrap_or_default().to_owned();
            let result = server.eda_read(parameters(args)?).await;
            if result.is_error != Some(true)
                && let Some(value) = &result.structured_content
            {
                json_input::check_preview(value, json_input::LocalInput::Console(&id))?;
            }
            result
        }
        "write" if confirmed => server.eda_write(parameters(args)?).await,
        "write" => return Err(UNCONFIRMED),
        _ => return Err(INVALID),
    })
}

fn failure(seq: u64, code: &str, message: &str) -> Value {
    json!({"seq":seq,"ok":false,"error":{"code":code,"message":message}})
}

// JSON numbers become doubles in a WebView. Do not let an integer identifier
// round to another record before it is displayed, copied or reused.
fn needs_exact_text(value: &Value) -> bool {
    match value {
        Value::Number(n) => {
            n.as_u64().is_some_and(|v| v > MAX_SEQ)
                || n.as_i64().is_some_and(|v| v.unsigned_abs() > MAX_SEQ)
        }
        Value::Array(values) => values.iter().any(needs_exact_text),
        Value::Object(fields) => fields.values().any(needs_exact_text),
        _ => false,
    }
}

fn reply(seq: u64, result: Result<CallToolResult, Problem>) -> Value {
    let result = match result {
        Ok(result) => result,
        Err(problem) => return failure(seq, problem.code, problem.message),
    };
    if let Some(value) = result.structured_content {
        if result.is_error != Some(true) {
            if needs_exact_text(&value) {
                return json!({"seq":seq,"ok":true,"exact_json":value.to_string()});
            }
            return json!({"seq":seq,"ok":true,"data":value});
        }
        if let (Some(code), Some(message)) = (value["code"].as_str(), value["message"].as_str()) {
            return failure(seq, code, message);
        }
    }
    failure(seq, "missing_result", "Check the outcome before retrying.")
}

pub(super) async fn dispatch_prepared(
    server: &Server,
    local: &mut Support,
    request: Prepared,
) -> Value {
    reply(request.seq, invoke(server, local, request.envelope).await)
}

#[cfg(test)]
async fn dispatch(server: &Server, raw: &str) -> Value {
    match Prepared::parse(raw) {
        Ok(request) => dispatch_prepared(server, &mut Support::default(), request).await,
        Err(rejection) => rejection,
    }
}

#[cfg(test)]
mod tests;
