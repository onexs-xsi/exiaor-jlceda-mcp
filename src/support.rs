//! A local preview is the only input to an explicit one-shot submission.
//! No client-supplied JSON, destination, headers or file can be forwarded.
#[cfg(windows)]
mod windows;

use std::process::ExitCode;

use crate::outputs::sha256 as digest;
use serde_json::{Value, json};

use crate::{NAME, catalog::Problem, diagnostics};

const DESTINATION: &str = "https://exiaor.onexs.xyz/api/v1/jlceda/reports";
const INVALID: Problem = Problem {
    code: "invalid_diagnostic_request",
    message: "Use probe or a listed panic-1 through panic-8. Sending requires the report ID and full SHA-256 of that preview.",
};
const CHANGED: Problem = Problem {
    code: "diagnostic_changed",
    message: "The preview no longer matches. Review a fresh preview before sending.",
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

fn payload(target: &str, id: &str) -> Result<Value, Problem> {
    if !hex::<32>(id) {
        return Err(INVALID);
    }
    let (kind, data) = if target == "probe" {
        ("probe", diagnostics::probe())
    } else {
        let Some([index @ b'1'..=b'8']) = target.as_bytes().strip_prefix(b"panic-") else {
            return Err(INVALID);
        };
        let mut history = diagnostics::history();
        let event = history["events"]
            .get_mut(usize::from(*index - b'1'))
            .ok_or(CHANGED)?
            .take();
        ("panic", event)
    };
    Ok(json!({"schema":1, "report_id":id, "kind":kind, "consent":"once", "data":data}))
}

pub(crate) fn preview(target: &str) -> Result<Value, Problem> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| Problem {
        code: "receipt_unavailable",
        message: "Could not create a fresh report ID. Nothing was sent.",
    })?;
    let id = format!("{:032x}", u128::from_be_bytes(nonce));
    let body = payload(target, &id)?;
    let sha = digest(body.to_string().as_bytes());
    Ok(
        json!({"destination":DESTINATION, "target":target, "report_id":id, "sha256":sha,
        "send_supported":cfg!(windows), "retention_days":90, "payload":body}),
    )
}

fn checked(target: &str, id: &str, expected: &str) -> Result<Vec<u8>, Problem> {
    if !hex::<64>(expected) {
        return Err(INVALID);
    }
    let bytes = payload(target, id)?.to_string().into_bytes();
    if bytes.len() > 2048 || digest(&bytes) != expected {
        return Err(CHANGED);
    }
    Ok(bytes)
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
    let bytes = checked(target, id, expected)?;
    #[cfg(windows)]
    {
        acknowledgement(windows::post(&bytes).ok_or(TRANSPORT)?, id)
    }
    #[cfg(not(windows))]
    {
        let _ = bytes;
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
  {NAME} diagnostics send <probe|panic-N> --report-id <id> --confirm-sha256 <sha256>

diagnostics  Local technical snapshot or up to 8 Rust panics from the last 14 days.
             N is 1-based in history. Only send contacts {DESTINATION}.
             Review its JSON first. One report, Windows only, 90-day retention."
    );
}

#[cfg(test)]
mod tests {
    use super::*;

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
