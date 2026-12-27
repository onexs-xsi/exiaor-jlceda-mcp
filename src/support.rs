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

fn panic_index(target: &str) -> Result<usize, Problem> {
    let Some([index @ b'1'..=b'8']) = target.as_bytes().strip_prefix(b"panic-") else {
        return Err(INVALID);
    };
    Ok(usize::from(*index - b'1'))
}

fn payload(kind: &str, id: &str, data: &Value) -> Value {
    json!({"schema":1, "report_id":id, "kind":kind, "consent":"once", "data":data})
}

pub(crate) fn preview(target: &str) -> Result<Value, Problem> {
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| Problem {
        code: "receipt_unavailable",
        message: "Could not create a fresh report ID. Nothing was sent.",
    })?;
    let id = format!("{:032x}", u128::from_be_bytes(nonce));
    let body = if target == "probe" {
        payload("probe", &id, &diagnostics::probe())
    } else {
        let index = panic_index(target)?;
        let history = diagnostics::history();
        payload("panic", &id, history["events"].get(index).ok_or(CHANGED)?)
    };
    let sha = digest(body.to_string().as_bytes());
    Ok(
        json!({"destination":DESTINATION, "target":target, "report_id":id, "sha256":sha,
        "send_supported":cfg!(windows), "retention_days":90, "payload":body}),
    )
}

fn checked(target: &str, id: &str, expected: &str) -> Result<Vec<u8>, Problem> {
    if !hex::<32>(id) || !hex::<64>(expected) {
        return Err(INVALID);
    }
    if target == "probe" {
        return matching_bytes("probe", id, expected, &[diagnostics::probe()]);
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
        if bytes.len() <= 2048 && digest(&bytes) == expected {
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
