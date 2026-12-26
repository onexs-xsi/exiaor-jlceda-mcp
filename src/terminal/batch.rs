//! One request at a time. Never start the next call before flushing this reply.
use std::{
    io::{self, BufRead, BufWriter, Read, Write},
    process::ExitCode,
};

use rmcp::handler::server::wrapper::Parameters;
use serde::Deserialize;
use serde_json::{Value, json};

use super::{error, unpack};
use crate::{
    catalog::Problem,
    json_input::{self, LocalInput, READ_LIMIT, WRITE_LIMIT},
    mcp::{Execute, Lookup, Search, Server},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Find {
        args: Search,
    },
    Schema {
        args: Lookup,
    },
    Read {
        args: Execute,
    },
    Write {
        args: Execute,
        #[serde(default)]
        confirmed: bool,
    },
}

const TOO_LARGE: Problem = Problem {
    code: "batch_line_too_large",
    message: "Limit each complete line to 1 MiB (2 MiB for writes with --allow-write).",
};
const BAD_REQUEST: Problem = Problem {
    code: "invalid_batch_request",
    message: r#"Use op (find, schema, read or write) and a tool args object, e.g. {"op":"read","args":{"id":"server.info"}}."#,
};

fn parse(line: u64, bytes: &[u8], allow_write: bool) -> Result<(Request, Option<String>), Problem> {
    if bytes.len() > WRITE_LIMIT || (!allow_write && bytes.len() > READ_LIMIT) {
        return Err(TOO_LARGE);
    }
    let input = if line == 1 {
        bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes)
    } else {
        bytes
    };
    let value = json_input::parse(input).ok_or(Problem {
        code: "invalid_json",
        message: "Provide one UTF-8 JSON object with unique keys per line. Do not include blank lines.",
    })?;
    if bytes.len() > READ_LIMIT && value["op"] != "write" {
        return Err(TOO_LARGE);
    }
    // Reject positional struct encodings. This is an object-based protocol.
    if !value["args"].is_object() {
        return Err(BAD_REQUEST);
    }
    let preview = if value["op"] == "read" {
        value["args"]["id"].as_str().map(str::to_owned)
    } else {
        None
    };
    let request = serde_json::from_value(value).map_err(|_| BAD_REQUEST)?;
    if let Request::Write { confirmed, .. } = &request {
        if !allow_write {
            return Err(Problem {
                code: "batch_write_disabled",
                message: "Not dispatched. Writes require batch --stdin --allow-write and confirmed:true on each write.",
            });
        }
        if !confirmed {
            return Err(Problem {
                code: "confirmation_required",
                message: "Not dispatched. Review this write's target and effects before setting confirmed:true on its line.",
            });
        }
    }
    Ok((request, preview))
}

async fn execute(
    server: &Server,
    request: Request,
    preview: Option<String>,
) -> Result<Value, Value> {
    let writing = matches!(request, Request::Write { .. });
    let result = match request {
        Request::Find { args } => server.eda_find(Parameters(args)),
        Request::Schema { args } => server.eda_schema(Parameters(args)),
        Request::Read { args } => server.eda_read(Parameters(args)).await,
        Request::Write { args, .. } => server.eda_write(Parameters(args)).await,
    };
    // Console reserves the same write envelope plus a sequence number, which
    // also leaves enough room for a compact batch submission with CRLF.
    let value = unpack(result, preview.as_deref().map(LocalInput::Console))?;
    // Navigation and selection can return an inconclusive UI receipt even
    // though the tool itself completed. A following write must not rely on it.
    if writing && (value["state"] == "unknown" || value["verified"] == false) {
        return Err(json!({"code":"batch_write_unverified",
            "message":"The write may have taken effect. Check the target and current state before any further action. Do not replay the batch."}));
    }
    Ok(value)
}

async fn stream(allow_write: bool) -> io::Result<ExitCode> {
    let server = Server::default();
    let input = io::stdin();
    let mut output = BufWriter::new(io::stdout());
    let limit = if allow_write { WRITE_LIMIT } else { READ_LIMIT };
    let mut bytes = Vec::new();
    for line in 1_u64.. {
        bytes.clear();
        let n = input
            .lock()
            .take(limit as u64 + 1)
            .read_until(b'\n', &mut bytes)?;
        if n == 0 {
            break;
        }
        let result = match parse(line, &bytes, allow_write) {
            Ok((request, preview)) => execute(&server, request, preview)
                .await
                .map_err(|problem| (ExitCode::FAILURE, problem)),
            Err(problem) => Err((ExitCode::from(2), error(problem))),
        };
        match result {
            Ok(value) => writeln!(output, r#"{{"line":{line},"ok":true,"result":{value}}}"#)?,
            Err((status, problem)) => {
                writeln!(output, r#"{{"line":{line},"ok":false,"error":{problem}}}"#)?;
                output.flush()?;
                return Ok(status);
            }
        }
        output.flush()?;
    }
    Ok(ExitCode::SUCCESS)
}

pub(super) async fn run(options: &[&str]) -> ExitCode {
    let allow_write = match options {
        ["--stdin"] => false,
        ["--stdin", "--allow-write"] | ["--allow-write", "--stdin"] => true,
        _ => {
            eprintln!(
                "{}",
                json!({"code":"invalid_arguments","message":"Use batch --stdin [--allow-write]."})
            );
            return ExitCode::from(2);
        }
    };
    stream(allow_write).await.unwrap_or_else(|_| {
        let _ = writeln!(io::stderr(), "{}", json!({"code":"batch_io_error",
            "message":"Input or output interrupted. Check outstanding operations before continuing. Do not replay the batch."}));
        ExitCode::FAILURE
    })
}
