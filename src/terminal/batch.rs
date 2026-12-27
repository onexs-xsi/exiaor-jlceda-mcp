//! One request at a time. Never start the next call before flushing this reply.
mod progress;

use progress::{Event, Op, Tracker};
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
    mcp::{Execute, Lookup, Search, Server, WRITE_UNVERIFIED, unverified_write},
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

impl Request {
    fn operation(&self) -> Op {
        match self {
            Self::Find { .. } => Op::Find,
            Self::Schema { .. } => Op::Schema,
            Self::Read { .. } => Op::Read,
            Self::Write { .. } => Op::Write,
        }
    }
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
) -> Result<(Value, bool), Value> {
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
    let uncertain = writing && unverified_write(&value);
    Ok((value, uncertain))
}

// Keep the receipt on the same result channel as a verified write. Error
// collectors must not pick up project or document fields from it.
fn unverified_row(line: u64, value: &Value) -> Value {
    json!({"line":line,"ok":false,"result":value,
        "error":{"code":"batch_write_unverified","message":WRITE_UNVERIFIED}})
}

// A partially delivered result may already correspond to a dispatched
// write. Keep the affected line number, never the raw error or packet.
fn interrupted(line: u64, stream: &'static str) -> Value {
    let message = if stream == "stdin" {
        "Input interrupted before dispatch of this line. Earlier operations may have run. Do not replay the batch."
    } else {
        "Could not deliver this reply. Check this operation and any destination files before continuing. Do not replay the batch."
    };
    json!({"code":"batch_io_error","stream":stream,"line":line,"message":message})
}

fn emit(
    mut output: impl Write,
    line: u64,
    result: Result<(Value, bool), (ExitCode, Value)>,
) -> io::Result<Option<ExitCode>> {
    let stop = match result {
        Ok((value, true)) => {
            writeln!(output, "{}", unverified_row(line, &value))?;
            Some(ExitCode::FAILURE)
        }
        Ok((value, false)) => {
            writeln!(output, r#"{{"line":{line},"ok":true,"result":{value}}}"#)?;
            None
        }
        Err((status, problem)) => {
            writeln!(output, r#"{{"line":{line},"ok":false,"error":{problem}}}"#)?;
            Some(status)
        }
    };
    output.flush()?;
    Ok(stop)
}

async fn stream(allow_write: bool, mut tracker: Tracker) -> Result<ExitCode, Value> {
    let server = Server::default();
    let input = io::stdin();
    let mut output = BufWriter::new(io::stdout());
    let limit = if allow_write { WRITE_LIMIT } else { READ_LIMIT };
    let mut bytes = Vec::new();
    tracker.record(0, Op::Batch, Event::RunStarted)?;
    for line in 1_u64.. {
        bytes.clear();
        let n = input
            .lock()
            .take(limit as u64 + 1)
            .read_until(b'\n', &mut bytes)
            .map_err(|_| interrupted(line, "stdin"))?;
        if n == 0 {
            break;
        }
        let (op, event, result) = match parse(line, &bytes, allow_write) {
            Ok((request, preview)) => {
                let op = request.operation();
                // Record the intent before giving the server a chance to dispatch.
                tracker.record(line, op, Event::Started)?;
                let result = execute(&server, request, preview)
                    .await
                    .map_err(|problem| (ExitCode::FAILURE, problem));
                let event = match &result {
                    Ok((_, false)) => Event::Completed,
                    _ if op == Op::Write => Event::Unknown,
                    _ => Event::Failed,
                };
                (op, event, result)
            }
            Err(problem) => (
                Op::Input,
                Event::Rejected,
                Err((ExitCode::from(2), error(problem))),
            ),
        };
        let stop = emit(&mut output, line, result).map_err(|_| interrupted(line, "stdout"))?;
        tracker.record(line, op, event)?;
        if let Some(stop) = stop {
            tracker.record(0, Op::Batch, Event::RunStopped)?;
            return Ok(stop);
        }
    }
    tracker.record(0, Op::Batch, Event::RunCompleted)?;
    Ok(ExitCode::SUCCESS)
}

#[test]
fn batch_flush_failure_identifies_the_affected_line_but_never_repeats_the_receipt() {
    struct Broken;
    impl Write for Broken {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(io::Error::other("private name"))
        }
    }
    let value = json!({"editor":{"project":"private project"}});
    for outcome in [
        Ok((value.clone(), false)),
        Ok((value.clone(), true)),
        Err((ExitCode::FAILURE, value)),
    ] {
        assert!(emit(Broken, 4, outcome).is_err());
    }
    for stream in ["stdin", "stdout"] {
        let diagnostic = interrupted(4, stream);
        assert_eq!(diagnostic["stream"], stream);
        assert_eq!(diagnostic["line"], 4);
        assert_eq!(diagnostic["code"], "batch_io_error");
        assert!(!diagnostic.to_string().contains("private"));
    }
}

#[test]
fn unverified_receipt_never_becomes_an_error_log_payload() {
    let value = json!({"editor":{"project":"private-value"},"phase":"select",
        "state":"unknown","verified":false,"dispatched":true,"selection_matches":false});
    let row = unverified_row(7, &value);
    assert_eq!(row["line"], 7);
    assert_eq!(row["ok"], false);
    assert_eq!(row["result"], value);
    assert_eq!(row["error"]["code"], "batch_write_unverified");
    assert!(!row["error"].to_string().contains("private-value"));
}

pub(super) async fn run(options: &[&str]) -> ExitCode {
    let mode = match progress::parse(options) {
        Ok(mode) => mode,
        Err(problem) => {
            let _ = writeln!(io::stderr(), "{}", error(problem));
            return ExitCode::from(2);
        }
    };
    let result = match mode {
        progress::Mode::Status { journal, run, task } => {
            return super::finish(
                progress::status(journal, run, task).map_err(error),
                false,
                io::stdout().lock(),
                io::stderr().lock(),
            );
        }
        progress::Mode::Stream {
            allow_write,
            progress,
            journal,
        } => match Tracker::new(progress, journal) {
            Ok(tracker) => stream(allow_write, tracker).await,
            Err(problem) => Err(error(problem)),
        },
    };
    result.unwrap_or_else(|issue| {
        let _ = writeln!(io::stderr(), "{issue}");
        ExitCode::FAILURE
    })
}
