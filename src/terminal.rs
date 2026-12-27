//! Direct terminal calls and sequential JSON Lines, without an MCP session.
mod batch;
mod output;
mod plan;

use std::{
    io::{self, Read, Write},
    process::ExitCode,
};

use rmcp::{handler::server::wrapper::Parameters, model::CallToolResult};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use crate::{
    NAME,
    catalog::Problem,
    json_input,
    mcp::{Server, WRITE_UNVERIFIED, unverified_write},
};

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
  {NAME} schema <id> [--kind <operation-or-format>] [--output <file>]
  {NAME} read <id> (--stdin | --json <object>) [--output <file>]
  {NAME} plan <write-id> --expect-plan <complete-plan-id> --stdin
  {NAME} write <id> (--stdin | --json <object>)
  {NAME} batch --stdin [--allow-write] [--progress] [--journal <new-file.ndjson>]
  {NAME} batch status --journal <file.ndjson> [--run <run-id>] [--task <line>]

find      Search by keyword, ID or format. Use next_offset for the next page.
schema    Use --kind to focus on one operation or format, e.g.
          {NAME} schema pcb.export --kind pick_place_xlsx
          For selector=format, pass format in the write JSON, without kind
          or selector. Other inputs and save confirmations still apply.
          Neither find nor schema contacts EDA.
read      Call an eda_read capability. Use {{}} for an empty argument object.
plan      Extract request and plan_id (2 MiB) from one tagged read --output
          preview via stdin through EOF (32 MiB). No project or EDA operations.
          Tags do not prove origin. Review the full request and confirm separately.
          Never pipe plan into write. The write rechecks the plan and target.
write     Call an eda_write capability. May create files, edit or save a document.

For single calls pass one UTF-8 JSON object with unique keys (read: 1 MiB, write: 2 MiB).
read/write --stdin reads through EOF. Return request and plan_id as compact JSON.
Read/write limits include any UTF-8 BOM and trailing newline.
Prefer --stdin for private arguments. --json may appear in history and process lists.
Single calls use stdout for results and stderr for errors (1 tool, 2 usage).
An unverified write keeps its receipt on stdout and exits 1. Do not replay it.
--output  Save one find/schema/read result to a new absolute .json file (32 MiB).
          For read editor.viewport, .png saves just the image (8 MiB).
          Use a path outside input and planned project directories.
          Only a file receipt goes to stdout. Protect files with project data.

batch     Send one UTF-8 JSON object per line. Example:
          {{\"op\":\"read\",\"args\":{{\"id\":\"server.info\"}}}}
          Use find, schema, read or write with the corresponding tool arguments.
          Each complete line is limited to 1 MiB (write: 2 MiB). Writes require
          both --allow-write and confirmed:true on that line. No rollback.
          Each line gets a numbered stdout response. Stops on the first error.
          --progress emits separate JSON Lines on stderr. --journal uses a
          new absolute .ndjson file outside project directories. Read it with
          batch status, optionally selecting an input line by number.
          No request bodies or receipts are logged. Missing completion does
          not prove a write was skipped. Never automatically replay a batch."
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

const INPUT_FAULT: Problem = Problem {
    code: "input_interrupted",
    message: "Input stream interrupted. No call dispatched. Inspect the input source before retrying.",
};

fn read_input(reader: impl Read, limit: usize) -> Result<Vec<u8>, Problem> {
    let mut buffer = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_to_end(&mut buffer)
        .map_err(|_| INPUT_FAULT)?;
    Ok(buffer)
}

fn arguments(source: &[&str], limit: usize) -> Result<Value, Problem> {
    let input;
    let bytes = match source {
        ["--stdin"] => {
            input = read_input(io::stdin().lock(), limit)?;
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

async fn dispatch(
    args: &[&str],
    output: Option<&output::Output<'_>>,
) -> Result<CallToolResult, Problem> {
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
            let input = arguments(source, limit)?;
            let request = parameters(json!({"id":id, "args":input}))?;
            if reading {
                let reply = server.eda_read(request).await;
                if let Some(output) = output
                    && reply.is_error != Some(true)
                    && id.starts_with("file.")
                {
                    output.separate_projects(&input, reply.structured_content.as_ref())?;
                }
                reply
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

fn reject(problem: Problem) -> ExitCode {
    let _ = writeln!(io::stderr().lock(), "{}", error(problem));
    if matches!(problem, USAGE | INVALID_INPUT) {
        ExitCode::from(2)
    } else {
        ExitCode::FAILURE
    }
}

pub(crate) async fn run(args: &[&str]) -> ExitCode {
    if let ["batch", options @ ..] = args {
        return batch::run(options).await;
    }
    if let ["plan", options @ ..] = args {
        return match plan::extract(options, io::stdin().lock()) {
            Ok(args) => finish(Ok(args), false, io::stdout().lock(), io::stderr().lock()),
            Err(problem) => reject(problem),
        };
    }
    let mut args = args.to_vec();
    let output = match output::Output::extract(&mut args) {
        Ok(destination) => destination,
        Err(problem) => return reject(problem),
    };
    let result = match dispatch(&args, output.as_ref()).await {
        Ok(result) => result,
        Err(err) => return reject(err),
    };
    let preview = (args.first() == Some(&"read")).then_some(json_input::LocalInput::Terminal);
    let response = unpack(result, preview).and_then(|value| match output {
        Some(destination) => destination.save(value).map_err(error),
        None => Ok(value),
    });
    finish(
        response,
        args.first() == Some(&"write"),
        io::stdout().lock(),
        io::stderr().lock(),
    )
}

fn finish(
    response: Result<Value, Value>,
    writing: bool,
    mut output: impl Write,
    mut errors: impl Write,
) -> ExitCode {
    let delivered = response.and_then(|value| {
        // Even when a write is uncertain, evidence goes only to stdout.
        writeln!(output, "{value}").and_then(|_| output.flush()).map_err(|_| {
            error(Problem {
                code: "output_interrupted",
                message: "Could not deliver the result. Check current state before continuing. Do not replay a write.",
            })
        })?;
        if writing && unverified_write(&value) {
            return Err(error(Problem {
                code: "write_unverified",
                message: WRITE_UNVERIFIED,
            }));
        }
        Ok(())
    });
    if let Err(failure) = delivered {
        let _ = writeln!(errors, "{failure}");
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    }
}

#[test]
fn input_interruption_is_not_bad_json_or_a_source_of_private_output() {
    struct Broken;
    impl Read for Broken {
        fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
            Err(io::Error::other("private path"))
        }
    }
    let err = read_input(Broken, json_input::WRITE_LIMIT).unwrap_err();
    assert_ne!(err, INVALID_INPUT);
    assert_eq!(err.code, "input_interrupted");
    assert!(!error(err).to_string().contains("private"));
    assert_eq!(read_input(b"abcdef".as_slice(), 3).unwrap(), b"abcd");
}

#[test]
fn uncertain_write_is_nonzero_with_the_full_receipt_only_on_stdout() {
    let receipt = json!({"editor":{"project":"private-value"},"state":"unknown",
        "verified":false,"dispatched":true,"phase":"wait_ready"});
    let (mut output, mut errors) = (Vec::new(), Vec::new());
    assert_eq!(
        finish(Ok(receipt.clone()), true, &mut output, &mut errors),
        ExitCode::FAILURE
    );
    assert_eq!(serde_json::from_slice::<Value>(&output).unwrap(), receipt);
    let message: Value = serde_json::from_slice(&errors).unwrap();
    assert_eq!(message["code"], "write_unverified");
    assert!(!message.to_string().contains("private-value"));
    assert_eq!(
        finish(Ok(receipt), false, io::sink(), io::sink()),
        ExitCode::SUCCESS
    );
}
