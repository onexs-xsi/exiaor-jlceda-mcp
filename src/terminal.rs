//! One explicit tool invocation per process, without a stdio protocol session.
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
  {NAME} find <query> [--channel <channel>] [--access read|write] [--offset N] [--limit 1..25]
  {NAME} schema <id> [--kind <operation>]
  {NAME} read <id> (--stdin | --json <object>)
  {NAME} write <id> (--stdin | --json <object>)

find      Search by keywords or ID. Use next_offset for the next page.
schema    Show one input schema and its effects. Use --kind for one operation.
          Neither find nor schema contacts EDA.
read      Call an eda_read capability. Use {{}} for an empty argument object.
write     Call an eda_write capability. May create files, edit or save a document.

Pass one UTF-8 JSON object with unique keys (read: 1 MiB, write: 2 MiB).
--stdin reads through EOF. Return request and plan_id as compact JSON.
The byte limits include any UTF-8 BOM and trailing newline.
Prefer --stdin for private arguments. --json may appear in history and process lists.
Results go to stdout as JSON. Errors go to stderr as JSON (1 tool, 2 usage)."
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

pub(crate) async fn run(args: &[&str]) -> ExitCode {
    let result = match dispatch(args).await {
        Ok(result) => result,
        Err(err) => {
            eprintln!("{}", json!({"code":err.code,"message":err.message}));
            return ExitCode::from(2);
        }
    };
    let Some(value) = result.structured_content else {
        eprintln!(
            "{}",
            json!({"code":"missing_result","message":"Check the outcome before retrying."})
        );
        return ExitCode::FAILURE;
    };
    if result.is_error == Some(true) {
        eprintln!("{value}");
        return ExitCode::FAILURE;
    }
    if args.first() == Some(&"read")
        && let Err(err) = json_input::check_preview(&value, json_input::LocalInput::Terminal)
    {
        eprintln!("{}", json!({"code":err.code,"message":err.message}));
        return ExitCode::FAILURE;
    }
    println!("{value}");
    ExitCode::SUCCESS
}
