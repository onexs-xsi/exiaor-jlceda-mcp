//! Local console messages use the same typed tools and recent list as one MCP session.
mod connection;

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

use crate::{
    NAME, VERSION,
    catalog::{Outcome, Problem},
    editor, json_input,
    mcp::Server,
};

// Correlation IDs must make the round trip through a JavaScript number.
const MAX_SEQ: u64 = (1 << 53) - 1;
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

// For rejected messages only. Serde checks the entire outer object, including
// escaped duplicate seq keys. serde_json skips ignored values iteratively, so
// deeply nested args or lone surrogate escapes need no Value tree here.
pub(super) fn correlation(raw: &str) -> u64 {
    #[derive(Deserialize)]
    struct Receipt {
        seq: u64,
    }
    // A derived struct can also deserialize from a positional array.
    if !raw.trim_start().starts_with('{') {
        return 0;
    }
    serde_json::from_str::<Receipt>(raw)
        .ok()
        .map(|r| r.seq)
        .filter(|s| (1..=MAX_SEQ).contains(s))
        .unwrap_or(0)
}

pub(super) async fn dispatch(server: &Server, raw: &str) -> Value {
    let reject = |code: &str, message: &str| {
        let mut result = failure(correlation(raw), code, message);
        result["error"]["not_sent"] = json!(true);
        result
    };
    const TOO_LARGE: &str = "Use up to 1 MiB per message or 2 MiB for writes.";
    if raw.len() > json_input::WRITE_LIMIT {
        return reject("message_too_large", TOO_LARGE);
    }
    let Some(mut envelope) = json_input::parse(raw.as_bytes()) else {
        return reject(
            "invalid_json",
            "Use a JSON object with unique keys, valid Unicode strings and less nesting.",
        );
    };
    if raw.len() > json_input::READ_LIMIT && envelope["op"] != "write" {
        return reject("message_too_large", TOO_LARGE);
    }
    // Reserve zero for an uncorrelatable message. Keep the caller's sequence
    // on all argument, capability and transport errors.
    let Some(seq) = envelope
        .as_object_mut()
        .and_then(|o| o.remove("seq"))
        .and_then(|v| v.as_u64())
        .filter(|s| (1..=MAX_SEQ).contains(s))
    else {
        return failure(0, INVALID.code, INVALID.message);
    };
    reply(seq, invoke(server, envelope).await)
}

#[cfg(test)]
mod tests;
