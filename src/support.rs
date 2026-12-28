//! A local preview is the only input to an explicit one-shot submission.
//! Manual forms are validated locally. No caller-supplied report envelope,
//! destination, headers or file can be forwarded.
mod defect;
#[cfg(windows)]
mod windows;

use std::{io::Read, process::ExitCode};

use crate::outputs::sha256 as digest;
pub(crate) use defect::Defect;
use serde_json::{Value, json};

use crate::{NAME, catalog::Problem, diagnostics};

const DESTINATION: &str = "https://exiaor.onexs.xyz/api/v1/jlceda/reports";
const RECEIPT_LIMIT: usize = 512;
const BODY_LIMIT: usize = 2048;
const INVALID: Problem = Problem {
    code: "invalid_diagnostic_request",
    message: "Use probe, a listed panic-1 through panic-8, or defect --stdin. Sending requires the report ID and full SHA-256 of that preview.",
};
const CHANGED: Problem = Problem {
    code: "diagnostic_changed",
    message: "The preview no longer matches. Review a fresh preview before sending.",
};
const BAD_RECEIPT: Problem = Problem {
    code: "invalid_diagnostic_request",
    message: "Supply only the original target, report_id and sha256 as one JSON object up to 512 bytes. Nothing was sent.",
};
#[cfg(any(test, windows))]
const TRANSPORT: Problem = Problem {
    code: "report_unconfirmed",
    message: "No acknowledgement was received. Reuse the same receipt if retrying this exact report.",
};

fn hex<const N: usize>(text: &str) -> bool {
    text.len() == N
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn panic_index(target: &str) -> Result<usize, Problem> {
    let Some([index @ b'1'..=b'8']) = target.as_bytes().strip_prefix(b"panic-") else {
        return Err(INVALID);
    };
    Ok(usize::from(*index - b'1'))
}

fn payload(kind: &str, id: &str, data: &Value) -> Value {
    json!({"schema":1, "report_id":id, "kind":kind, "consent":"once", "data":data})
}

// Keep the diagnostic wire format stable. The mode, pairing state and
// snapshot capability counts belong to the local console only.
fn report_probe() -> Value {
    let mut value = diagnostics::probe();
    if value["cli"] == "inactive" {
        value["cli"] = json!("unavailable");
    }
    if let Some(channels) = value["capabilities"].as_object_mut() {
        channels.remove("plugin");
    }
    value
}

fn fresh_id() -> Result<String, Problem> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| Problem {
        code: "receipt_unavailable",
        message: "Could not create a fresh report ID. Nothing was sent.",
    })?;
    Ok(format!("{:032x}", u128::from_be_bytes(nonce)))
}

pub(crate) fn preview(target: &str) -> Result<Value, Problem> {
    let id = fresh_id()?;
    let body = if target == "probe" {
        payload("probe", &id, &report_probe())
    } else {
        let index = panic_index(target)?;
        let history = diagnostics::history();
        payload("panic", &id, history["events"].get(index).ok_or(CHANGED)?)
    };
    Ok(review(target, &id, body))
}

fn review(target: &str, id: &str, body: Value) -> Value {
    let sha = digest(body.to_string().as_bytes());
    json!({"destination":DESTINATION, "target":target, "report_id":id, "sha256":sha,
        "send_supported":cfg!(windows), "retention_days":90, "payload":body})
}

// A pasted receipt is a local lookup key. Never accept a report body, a
// transport setting, a URL or consent from it. Only send() can contact the site.
pub(crate) fn resume(bytes: &[u8]) -> Result<Value, Problem> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Receipt {
        target: String,
        report_id: String,
        sha256: String,
    }
    if bytes.len() > RECEIPT_LIMIT {
        return Err(BAD_RECEIPT);
    }
    let input = crate::json_input::parse(bytes).ok_or(BAD_RECEIPT)?;
    let receipt: Receipt = serde_json::from_value(input).map_err(|_| BAD_RECEIPT)?;
    let encoded = checked(&receipt.target, &receipt.report_id, &receipt.sha256)
        .map_err(|e| if e == INVALID { BAD_RECEIPT } else { e })?;
    let body = serde_json::from_slice(&encoded).map_err(|_| CHANGED)?;
    let result = review(&receipt.target, &receipt.report_id, body);
    if result["sha256"] != receipt.sha256 {
        return Err(CHANGED);
    }
    Ok(result)
}

fn resume_stdin() -> Result<Value, Problem> {
    let mut bytes = Vec::new();
    std::io::stdin()
        .lock()
        .take((RECEIPT_LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| BAD_RECEIPT)?;
    resume(&bytes)
}

fn checked(target: &str, id: &str, expected: &str) -> Result<Vec<u8>, Problem> {
    if !hex::<32>(id) || !hex::<64>(expected) {
        return Err(INVALID);
    }
    if target == "probe" {
        return matching_bytes("probe", id, expected, &[report_probe()]);
    }
    // panic-N selects a row at preview time. New events can move that row
    // before a manual retry. Only a still-readable, unexpired record that
    // recreates the exact approved payload with the original ID can match.
    panic_index(target)?;
    let history = diagnostics::history();
    matching_bytes(
        "panic",
        id,
        expected,
        history["events"].as_array().ok_or(CHANGED)?,
    )
}

fn matching_bytes(
    kind: &str,
    id: &str,
    expected: &str,
    observations: &[Value],
) -> Result<Vec<u8>, Problem> {
    for data in observations {
        let bytes = payload(kind, id, data).to_string().into_bytes();
        if bytes.len() <= BODY_LIMIT && digest(&bytes) == expected {
            return Ok(bytes);
        }
    }
    Err(CHANGED)
}

// Only a database-acknowledged response is success. Never echo response
// bodies or follow a redirect, even when the server returns another 2xx.
#[cfg(any(test, windows))]
fn acknowledgement(status: u32, id: &str) -> Result<Value, Problem> {
    match status {
        204 => Ok(json!({"status":"accepted", "report_id":id, "destination":DESTINATION})),
        409 => Err(Problem {
            code: "receipt_conflict",
            message: "This receipt already identifies another report. Review a new preview.",
        }),
        400 | 413 | 415 | 422 => Err(Problem {
            code: "report_rejected",
            message: "The receiver rejected this report. Check the clock and report format.",
        }),
        429 => Err(Problem {
            code: "report_throttled",
            message: "Too many reports. Wait before manually retrying the same preview.",
        }),
        503 => Err(Problem {
            code: "receiver_unavailable",
            message: "Report storage is unavailable. Keep this preview for a manual retry.",
        }),
        _ => Err(TRANSPORT),
    }
}

pub(crate) fn send(target: &str, id: &str, expected: &str) -> Result<Value, Problem> {
    submit(id, checked(target, id, expected)?)
}

fn submit(id: &str, bytes: Vec<u8>) -> Result<Value, Problem> {
    #[cfg(windows)]
    {
        acknowledgement(windows::post(&bytes).ok_or(TRANSPORT)?, id)
    }
    #[cfg(not(windows))]
    {
        let _ = (id, bytes);
        Err(Problem {
            code: "report_unsupported",
            message: "Sending requires Windows. Local diagnostics are still available.",
        })
    }
}

pub(crate) fn run(args: &[&str]) -> ExitCode {
    let result = match args {
        ["probe"] => Ok(diagnostics::probe()),
        ["history"] => Ok(diagnostics::history()),
        ["clear", "--confirm"] => Ok(diagnostics::clear()),
        ["preview", target] => preview(target),
        ["preview", "defect", "--stdin"] => Defect::stdin().and_then(|draft| draft.preview()),
        ["resume", "--stdin"] => resume_stdin(),
        [
            "send",
            "defect",
            "--stdin",
            "--report-id",
            id,
            "--confirm-sha256",
            expected,
        ] => Defect::stdin().and_then(|draft| draft.send(id, expected)),
        [
            "send",
            target,
            "--report-id",
            id,
            "--confirm-sha256",
            expected,
        ] => send(target, id, expected),
        ["--help" | "-h"] => {
            help();
            return ExitCode::SUCCESS;
        }
        _ => return crate::usage_error(),
    };
    match result {
        Ok(value) => {
            println!("{value}");
            if matches!(value["status"].as_str(), Some("partial" | "unavailable")) {
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        Err(problem) => {
            eprintln!(
                "{}",
                json!({"code":problem.code, "message":problem.message})
            );
            ExitCode::FAILURE
        }
    }
}

pub(crate) fn help() {
    println!(
        "
  {NAME} diagnostics probe | history | clear --confirm
  {NAME} diagnostics preview <probe|panic-N>
  {NAME} diagnostics preview defect --stdin
  {NAME} diagnostics resume --stdin
  {NAME} diagnostics send <probe|panic-N> --report-id <id> --confirm-sha256 <sha256>
  {NAME} diagnostics send defect --stdin --report-id <id> --confirm-sha256 <sha256>

diagnostics  Local technical snapshot or up to 8 Rust panics from the last 14 days.
             Resume probe or panic locally with JSON containing only target, report_id and sha256.
             N is 1-based in history. Only send contacts {DESTINATION}.
             Review its JSON first. One report, Windows only, 90-day retention.
defect       Provide the same JSON form on stdin for preview and send. No draft is saved.
             Supply all eight fields as strings.
             channel (cli/plugin/file/general), module, title (1-80), steps (0-480),
             expected (0-240), actual (1-480), client_version (3-4 numeric parts
             or empty), related (report ID or empty).
             Choose module from main, terminal, mcp, console, catalog, editor, schematic, pcb,
             project, parts, file, state, diagnostics, other. Omit private information.
             The report data including build metadata must fit in 1500 UTF-8 bytes."
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_retry_can_follow_a_panic_row_but_never_change_the_report() {
        let id = "2".repeat(32);
        let selected = json!({"kind":"panic","hour_utc":500000,"site":4});
        let another = json!({"kind":"panic","hour_utc":500000,"site":5});
        let original = payload("panic", &id, &selected).to_string().into_bytes();
        let sha = digest(&original);
        let events = [another, selected];
        assert_eq!(
            matching_bytes("panic", &id, &sha, &events).unwrap(),
            original
        );
        assert_eq!(
            matching_bytes("panic", &id, &sha, &events[..1]),
            Err(CHANGED)
        );
        assert_eq!(matching_bytes("panic", &id, &sha, &[]), Err(CHANGED));
        assert_eq!(
            matching_bytes("panic", &"3".repeat(32), &sha, &events),
            Err(CHANGED)
        );
        assert_eq!(matching_bytes("probe", &id, &sha, &events), Err(CHANGED));
        let probe = payload("probe", &id, &json!({"storage":"absent"}));
        assert_eq!(
            matching_bytes(
                "probe",
                &id,
                &digest(probe.to_string().as_bytes()),
                &[json!({"storage":"available"})]
            ),
            Err(CHANGED)
        );
    }

    #[test]
    fn resume_recreates_only_the_approved_local_preview() {
        let p = preview("probe").unwrap();
        let mut key = json!({"target":"probe","report_id":p["report_id"],"sha256":p["sha256"]});
        let text = key.to_string();
        assert_eq!(resume(text.as_bytes()), Ok(p.clone()));
        assert_eq!(resume(p.to_string().as_bytes()), Err(BAD_RECEIPT));
        assert_eq!(resume(&[b' '; RECEIPT_LIMIT + 1]), Err(BAD_RECEIPT));
        assert_eq!(resume(b"[]"), Err(BAD_RECEIPT));
        let duplicate = text.replacen('{', r#"{"targ\u0065t":"probe","#, 1);
        assert_eq!(resume(duplicate.as_bytes()), Err(BAD_RECEIPT));
        key["sha256"] = json!("0".repeat(64));
        assert_eq!(resume(key.to_string().as_bytes()), Err(CHANGED));
        key["confirmed"] = json!(true);
        assert_eq!(resume(key.to_string().as_bytes()), Err(BAD_RECEIPT));
    }

    #[test]
    fn submission_is_bound_to_local_content_and_receipt() {
        let p = preview("probe").unwrap();
        let id = p["report_id"].as_str().unwrap();
        let sha = p["sha256"].as_str().unwrap();
        let approved = checked("probe", id, sha).unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&approved).unwrap(),
            p["payload"]
        );
        assert!(checked("probe", &"f".repeat(32), sha).is_err());
        assert!(checked("probe", id, &"a".repeat(64)).is_err());
        assert!(preview("panic-0").is_err());
        assert!(preview("panic-09").is_err());
        assert!(preview("all").is_err());
        assert_eq!(acknowledgement(204, id).unwrap()["report_id"], id);
        for status in [200, 202, 302, 409, 422, 429, 503] {
            assert!(acknowledgement(status, id).is_err());
        }
    }
}
