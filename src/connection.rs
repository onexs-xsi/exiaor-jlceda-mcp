//! Exercise the exact stdio entry point offered to external clients.
use std::{process::Stdio, time::Duration};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    time::timeout,
};

use crate::{
    NAME, VERSION,
    catalog::{Outcome, Problem},
    json_input,
};

const PROTOCOL: &str = "2025-11-25";
const LIMIT: Duration = Duration::from_secs(10);
const FAILED: Problem = Problem {
    code: "connection_failed",
    message: "The local stdio self-check could not verify the server or its four tools.",
};
const TIMED_OUT: Problem = Problem {
    code: "connection_timeout",
    message: "The local stdio self-check exceeded ten seconds.",
};

struct Client {
    writer: ChildStdin,
    reader: BufReader<ChildStdout>,
}

impl Client {
    async fn send(&mut self, packet: Value) -> Result<(), Problem> {
        let mut bytes = packet.to_string().into_bytes();
        bytes.push(b'\n');
        self.writer.write_all(&bytes).await.map_err(|_| FAILED)
    }

    async fn request(&mut self, id: u32, method: &str, params: Value) -> Outcome {
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        let mut line = Vec::new();
        (&mut self.reader)
            .take(1024 * 1024)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| FAILED)?;
        let mut packet = json_input::parse(&line).ok_or(FAILED)?;
        if !line.ends_with(b"\n")
            || packet["jsonrpc"] != "2.0"
            || packet["id"] != id
            || packet.get("error").is_some()
            || !packet["result"].is_object()
        {
            return Err(FAILED);
        }
        Ok(packet["result"].take())
    }

    async fn verify(&mut self) -> Result<Vec<String>, Problem> {
        let hello = self
            .request(
                1,
                "initialize",
                json!({
                    "protocolVersion":PROTOCOL,"capabilities":{},
                    "clientInfo":{"name":"stdio-self-check","version":VERSION}
                }),
            )
            .await?;
        if hello["protocolVersion"] != PROTOCOL
            || hello["serverInfo"]["name"] != NAME
            || hello["serverInfo"]["version"] != VERSION
            || !hello["capabilities"]["tools"].is_object()
        {
            return Err(FAILED);
        }
        self.send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await?;
        if self.request(2, "ping", json!({})).await? != json!({}) {
            return Err(FAILED);
        }
        let tools = self.request(3, "tools/list", json!({})).await?;
        let names = entries(&tools)?;
        let info = self
            .request(
                4,
                "tools/call",
                json!({
                    "name":"eda_read","arguments":{"id":"server.info","args":{}}
                }),
            )
            .await?;
        if info["isError"] != false
            || info["structuredContent"]["name"] != NAME
            || info["structuredContent"]["version"] != VERSION
            || info["structuredContent"]["revision"] != crate::build_info::source_revision()
            || info["structuredContent"]["desktop"] != crate::build_info::DESKTOP
        {
            return Err(FAILED);
        }
        Ok(names)
    }
}

fn entries(list: &Value) -> Result<Vec<String>, Problem> {
    let mut names = Vec::new();
    for tool in list["tools"].as_array().ok_or(FAILED)? {
        let name = tool["name"].as_str().ok_or(FAILED)?;
        if tool["annotations"]["readOnlyHint"] != (name != "eda_write") {
            return Err(FAILED);
        }
        names.push(name.to_owned());
    }
    names.sort_unstable();
    if !list["nextCursor"].is_null() || names != ["eda_find", "eda_read", "eda_schema", "eda_write"]
    {
        return Err(FAILED);
    }
    Ok(names)
}

async fn probe(child: &mut Child) -> Outcome {
    let mut client = Client {
        writer: child.stdin.take().ok_or(FAILED)?,
        reader: BufReader::new(child.stdout.take().ok_or(FAILED)?),
    };
    let names = client.verify().await?;
    // EOF closes the session. Report successful shutdown only after the child
    // exits cleanly and its stdout is exhausted.
    drop(client.writer);
    if !child.wait().await.map_err(|_| FAILED)?.success()
        || !client
            .reader
            .fill_buf()
            .await
            .map_err(|_| FAILED)?
            .is_empty()
    {
        return Err(FAILED);
    }
    Ok(json!({
        "protocol":PROTOCOL,"version":VERSION,"revision":crate::build_info::source_revision(),
        "desktop":crate::build_info::DESKTOP,"entries":names,"ping":true,"shutdown":true
    }))
}

pub(crate) async fn check() -> Outcome {
    let mut command = Command::new(std::env::current_exe().map_err(|_| FAILED)?);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .arg("serve")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| FAILED)?;
    let result = timeout(LIMIT, probe(&mut child))
        .await
        .unwrap_or(Err(TIMED_OUT));
    if result.is_err() {
        let _ = child.start_kill();
        let _ = child.wait().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_four_entries_and_write_annotation_are_verified() {
        let list = json!({"tools":[
            {"name":"eda_schema","annotations":{"readOnlyHint":true}},
            {"name":"eda_write","annotations":{"readOnlyHint":false}},
            {"name":"eda_find","annotations":{"readOnlyHint":true}},
            {"name":"eda_read","annotations":{"readOnlyHint":true}}
        ]});
        assert_eq!(
            entries(&list).unwrap(),
            ["eda_find", "eda_read", "eda_schema", "eda_write"]
        );
        for (pointer, value) in [
            ("/tools/1/annotations/readOnlyHint", json!(true)),
            ("/tools/0/name", json!("eda_read")),
            ("/tools/0/name", json!("other")),
            ("/tools/2/annotations", Value::Null),
        ] {
            let mut invalid = list.clone();
            *invalid.pointer_mut(pointer).unwrap() = value;
            assert_eq!(entries(&invalid), Err(FAILED));
        }
    }
}
