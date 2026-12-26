//! Local console messages use the same typed tools and recent list as one MCP session.
#[cfg(test)]
use super::queue::correlation;
use super::queue::{MAX_SEQ, Prepared};
use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

use crate::{NAME, VERSION, catalog::Problem, connection, editor, json_input, mcp::Server};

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
    let cli = editor::executable().ok();
    json!({
        "name":NAME, "version":VERSION, "platform":std::env::consts::OS,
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

async fn invoke(server: &Server, envelope: Value) -> Result<CallToolResult, Problem> {
    let Message {
        op,
        args,
        confirmed,
    } = serde_json::from_value(envelope).map_err(|_| INVALID)?;
    let args = Value::Object(args);
    Ok(match op.as_str() {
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

pub(super) async fn dispatch_prepared(server: &Server, request: Prepared) -> Value {
    reply(request.seq, invoke(server, request.envelope).await)
}

#[cfg(test)]
async fn dispatch(server: &Server, raw: &str) -> Value {
    match Prepared::parse(raw) {
        Ok(request) => dispatch_prepared(server, request).await,
        Err(rejection) => rejection,
    }
}

#[cfg(test)]
mod tests;
