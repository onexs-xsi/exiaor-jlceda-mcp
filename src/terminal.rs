//! Direct terminal calls and sequential JSON Lines, without an MCP session.
mod batch;
mod output;

use std::{
    io::{self, Read},
    process::ExitCode,
};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::{NAME, catalog::Problem, json_input, mcp::Server};

const USAGE: Problem = Problem {
    code: "invalid_arguments",
    message: "Check the command and options with --help.",
};
const INVALID_INPUT: Problem = Problem {
    code: "invalid_json",
    message: "Provide one UTF-8 JSON object with unique keys via --stdin or --json (read: 1 MiB, write: 2 MiB).",
};

pub(crate) fn help() {
    println!(
        "
Capability diagnostics:
  {NAME} find <query> [--channel <channel>] [--access read|write] [--offset N] [--limit 1..25] [--output <file>]
  {NAME} schema <id> [--kind <operation>] [--output <file>]
  {NAME} read <id> (--stdin | --json <object>) [--output <file>]
  {NAME} write <id> (--stdin | --json <object>)
  {NAME} batch --stdin [--allow-write]

find      Search by keywords or ID. Use next_offset for the next page.
schema    Show one input schema and its effects. Use --kind for one operation.
          Neither find nor schema contacts EDA.
read      Call an eda_read capability. Use {{}} for an empty argument object.
write     Call an eda_write capability. May create files, edit or save a document.

For single calls pass one UTF-8 JSON object with unique keys (read: 1 MiB, write: 2 MiB).
read/write --stdin reads through EOF. Return request and plan_id as compact JSON.
The byte limits include any UTF-8 BOM and trailing newline.
Prefer --stdin for private arguments. --json may appear in history and process lists.
Single calls use stdout for results and stderr for errors (1 tool, 2 usage).
--output  Save one find/schema/read result to a new absolute .json file (32 MiB).
          For read editor.viewport, .png saves just the image (8 MiB).
          Only a file receipt goes to stdout. Protect files with project data.

batch     Send one UTF-8 JSON object per line. Example:
          {{\"op\":\"read\",\"args\":{{\"id\":\"server.info\"}}}}
          Use find, schema, read or write with the corresponding tool arguments.
          Each complete line is limited to 1 MiB (write: 2 MiB). Writes require
          both --allow-write and confirmed:true on that line. No rollback.
          Each line gets a numbered stdout response. Stops on the first error."
    );
}

fn parameters<T: DeserializeOwned>(value: Value) -> Result<Parameters<T>, Problem> {
    serde_json::from_value(value)
        .map(Parameters)
        .map_err(|_| USAGE)
}

fn search(query: &str, mut options: &[&str]) -> Result<Parameters<crate::mcp::Search>, Problem> {
    let mut request = json!({"query":query});
    while let [flag, value, rest @ ..] = options {
        let key = flag.strip_prefix("--").ok_or(USAGE)?;
        if request.get(key).is_some() {
            return Err(USAGE);
        }
        request[key] = match key {
            "channel" | "access" => json!(value),
            "offset" | "limit" => json!(value.parse::<u32>().map_err(|_| USAGE)?),
            _ => return Err(USAGE),
        };
        options = rest;
    }
    if !options.is_empty() {
        return Err(USAGE);
    }
    parameters(request)
}

fn arguments(source: &[&str], limit: usize) -> Result<Value, Problem> {
    let mut input = Vec::new();
    let bytes = match source {
        ["--stdin"] => {
            io::stdin()
                .lock()
                .take(limit as u64 + 1)
                .read_to_end(&mut input)
                .map_err(|_| INVALID_INPUT)?;
            input.as_slice()
        }
        ["--json", object] => object.as_bytes(),
        _ => return Err(USAGE),
    };
    if bytes.len() > limit {
        return Err(INVALID_INPUT);
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    json_input::parse(bytes).ok_or(INVALID_INPUT)
}

async fn dispatch(args: &[&str]) -> Result<CallToolResult, Problem> {
    let server = Server::default();
    Ok(match args {
        ["find", query, options @ ..] if !query.starts_with('-') => {
            server.eda_find(search(query, options)?)
        }
        ["schema", id] => server.eda_schema(parameters(json!({"id":id}))?),
        ["schema", id, "--kind", kind] => {
            server.eda_schema(parameters(json!({"id":id,"kind":kind}))?)
        }
        [command @ ("read" | "write"), id, source @ ..] => {
            let reading = *command == "read";
            let limit = if reading {
                json_input::READ_LIMIT
            } else {
                json_input::WRITE_LIMIT
            };
            let request = parameters(json!({"id":id, "args":arguments(source, limit)?}))?;
            if reading {
                server.eda_read(request).await
            } else {
                server.eda_write(request).await
            }
        }
        _ => return Err(USAGE),
    })
}

fn error(problem: Problem) -> Value {
    json!({"code":problem.code,"message":problem.message})
}

fn unpack(
    result: CallToolResult,
    preview: Option<json_input::LocalInput<'_>>,
) -> Result<Value, Value> {
    let value = result.structured_content.ok_or_else(
        || json!({"code":"missing_result","message":"Check the outcome before retrying."}),
    )?;
    if result.is_error == Some(true) {
        return Err(value);
    }
    if let Some(target) = preview {
        json_input::check_preview(&value, target).map_err(error)?;
    }
    Ok(value)
}

pub(crate) async fn run(args: &[&str]) -> ExitCode {
    if let ["batch", options @ ..] = args {
        return batch::run(options).await;
    }
    let mut args = args.to_vec();
    let output = match output::Output::extract(&mut args) {
        Ok(destination) => destination,
        Err(problem) => {
            eprintln!("{}", error(problem));
            return if problem == USAGE {
                ExitCode::from(2)
            } else {
                ExitCode::FAILURE
            };
        }
    };
    let result = match dispatch(&args).await {
        Ok(result) => result,
        Err(err) => {
            eprintln!("{}", error(err));
            return ExitCode::from(2);
        }
    };
    let preview = (args.first() == Some(&"read")).then_some(json_input::LocalInput::Terminal);
    let response = unpack(result, preview).and_then(|value| match output {
        Some(destination) => destination.save(value).map_err(error),
        None => Ok(value),
    });
    match response {
        Ok(value) => {
            println!("{value}");
            ExitCode::SUCCESS
        }
        Err(problem) => {
            eprintln!("{problem}");
            ExitCode::FAILURE
        }
    }
}
