//! Private RPC between local MCP processes and the owning console. The
//! extension uses a different port, protocol and credential.
use super::{MAX, Problem, UNAVAILABLE};
use crate::catalog::Outcome;
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, TcpStream},
    time::Duration,
};

pub(super) const TIMEOUT: Duration = Duration::from_secs(120);

pub(super) fn problem(code: &str) -> Problem {
    let (code, message) = match code {
        "desktop_busy" => return crate::desktop::BUSY,
        "project_changed" => (
            "project_changed",
            "The current project changed. Reconnect in the intended project.",
        ),
        "unknown_document" => (
            "unknown_document",
            "Select an open schematic or PCB, or use an ID from plugin.documents.",
        ),
        "plugin_unsupported" => (
            "plugin_unsupported",
            "This editor does not expose the requested read operation.",
        ),
        "comparison_scope" => (
            "comparison_scope",
            "Compare schematic pages with one PCB. Specify pcb_id if there are multiple boards.",
        ),
        "plugin_timeout" => (
            "plugin_timeout",
            "The extension did not finish this read in time.",
        ),
        "plugin_too_large" => (
            "plugin_too_large",
            "The response exceeds 64 MiB. Narrow the query or select a drawing.",
        ),
        "plugin_read_failed" => (
            "plugin_read_failed",
            "The editor could not complete this read. Check the current document and extension.",
        ),
        "stale_session" => (
            "stale_session",
            "This connection changed. Start a new query using the current connection.",
        ),
        "invalid_args" => (
            "invalid_args",
            "Use a supported read operation and its specified arguments.",
        ),
        _ => return UNAVAILABLE,
    };
    Problem { code, message }
}

fn write(stream: &mut TcpStream, frame: &Value) -> Result<(), Problem> {
    let bytes = serde_json::to_vec(frame).map_err(|_| UNAVAILABLE)?;
    let size = u32::try_from(bytes.len()).map_err(|_| UNAVAILABLE)?;
    stream
        .write_all(&size.to_be_bytes())
        .and_then(|_| stream.write_all(&bytes))
        .map_err(|_| UNAVAILABLE)
}

fn read(stream: &mut TcpStream, limit: usize) -> Result<Value, Problem> {
    let mut buf = [0; 4];
    stream.read_exact(&mut buf).map_err(|_| UNAVAILABLE)?;
    let size = u32::from_be_bytes(buf) as usize;
    if size == 0 || size > limit {
        return Err(UNAVAILABLE);
    }
    let mut bytes = vec![0; size];
    stream.read_exact(&mut bytes).map_err(|_| UNAVAILABLE)?;
    serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)
}

// Authenticate both ends before sending any query. No file or HTTP header
// contains either half of the ephemeral credential.
fn authenticate(
    stream: &mut TcpStream,
    send: &[u8],
    expect: &[u8],
    first: bool,
) -> Result<(), Problem> {
    let duration = Some(Duration::from_secs(2));
    stream.set_read_timeout(duration).map_err(|_| UNAVAILABLE)?;
    stream
        .set_write_timeout(duration)
        .map_err(|_| UNAVAILABLE)?;
    if first {
        stream.write_all(send).map_err(|_| UNAVAILABLE)?;
    }
    let mut proof = [0; 16];
    stream.read_exact(&mut proof).map_err(|_| UNAVAILABLE)?;
    if proof != expect {
        return Err(UNAVAILABLE);
    }
    if !first {
        stream.write_all(send).map_err(|_| UNAVAILABLE)?;
    }
    Ok(())
}

pub(super) fn call(port: u16, key: &[u8], request: Value, session: Option<&str>) -> Outcome {
    let mut stream =
        TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(2))
            .map_err(|_| UNAVAILABLE)?;
    authenticate(&mut stream, &key[..16], &key[16..], true)?;
    write(&mut stream, &json!({"request":request,"session":session}))?;
    stream
        .set_read_timeout(Some(TIMEOUT + Duration::from_secs(10)))
        .map_err(|_| UNAVAILABLE)?;
    let mut reply = read(&mut stream, MAX + 1024)?;
    if let Some(code) = reply["error"].as_str() {
        return Err(problem(code));
    }
    reply
        .as_object_mut()
        .and_then(|o| o.remove("data"))
        .ok_or(UNAVAILABLE)
}

#[cfg(feature = "desktop")]
pub(super) fn serve(
    mut stream: TcpStream,
    key: &[u8],
    run: impl FnOnce(Value, Option<&str>) -> Outcome,
) -> Result<(), Problem> {
    authenticate(&mut stream, &key[16..], &key[..16], false)?;
    let mut frame = read(&mut stream, 12288)?;
    let payload = frame
        .as_object_mut()
        .and_then(|o| o.remove("request"))
        .ok_or(UNAVAILABLE)?;
    let reply = match run(payload, frame["session"].as_str()) {
        Ok(data) => {
            let mut v = json!({});
            v["data"] = data;
            v
        }
        Err(e) => json!({"error":e.code}),
    };
    write(&mut stream, &reply)
}
