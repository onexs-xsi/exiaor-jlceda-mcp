use std::{process::Stdio, time::Duration};

use serde_json::{Value, json};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{Child, ChildStdout, Command},
    time::timeout,
};

const LIMIT: Duration = Duration::from_secs(10);

struct Client {
    child: Child,
    lines: Lines<BufReader<ChildStdout>>,
    id: u32,
}

impl Client {
    async fn connect() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_exiaor-jlceda-mcp"))
            .arg("serve")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let mut client = Self {
            child,
            lines,
            id: 0,
        };
        let hello = client
            .request(
                "initialize",
                json!({
                    "protocolVersion":"2025-11-25", "capabilities":{},
                    "clientInfo":{"name":"stdio-test","version":"1"}
                }),
            )
            .await;
        assert_eq!(hello["protocolVersion"], "2025-11-25");
        assert_eq!(hello["serverInfo"]["name"], env!("CARGO_PKG_NAME"));
        assert_eq!(hello["serverInfo"]["version"], env!("CARGO_PKG_VERSION"));
        assert!(hello["capabilities"]["tools"].is_object());
        client
            .send(json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .await;
        client
    }

    async fn send(&mut self, value: Value) {
        self.child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(format!("{value}\n").as_bytes())
            .await
            .unwrap();
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        self.send(json!({"jsonrpc":"2.0","id":self.id,"method":method,"params":params}))
            .await;
        let line = timeout(LIMIT, self.lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .expect("MCP response");
        let reply: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(reply["jsonrpc"], "2.0");
        assert_eq!(reply["id"], self.id);
        assert!(reply.get("error").is_none(), "{reply}");
        reply["result"].clone()
    }

    async fn call(&mut self, name: &str, args: Value) -> Value {
        self.request("tools/call", json!({"name":name,"arguments":args}))
            .await
    }

    async fn close(mut self) {
        drop(self.child.stdin.take());
        let exit = timeout(LIMIT, self.child.wait()).await.unwrap().unwrap();
        assert!(exit.success());
        assert!(self.lines.next_line().await.unwrap().is_none());
    }
}

#[tokio::test]
async fn stdio_discovery_and_read() {
    let mut c = Client::connect().await;
    assert_eq!(c.request("ping", json!({})).await, json!({}));
    let tools = c.request("tools/list", json!({})).await;
    let entries = tools["tools"].as_array().unwrap();
    let mut names: Vec<_> = entries
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    names.sort();
    assert_eq!(names, ["eda_find", "eda_read", "eda_schema"]);
    assert!(
        entries
            .iter()
            .all(|t| t["annotations"]["readOnlyHint"] == true)
    );
    assert!(!tools.to_string().contains("server.info"));
    let hit = c.call("eda_find", json!({"query":"服务版本"})).await;
    let id = &hit["structuredContent"]["items"][0]["id"];
    assert_eq!(id, "server.info");
    let schema = c.call("eda_schema", json!({"id":id})).await;
    assert_eq!(
        schema["structuredContent"]["inputSchema"]["additionalProperties"],
        false
    );
    let output = c.call("eda_read", json!({"id":id,"args":{}})).await;
    assert_eq!(
        output["structuredContent"]["version"],
        env!("CARGO_PKG_VERSION")
    );
    assert_eq!(c.request("tools/list", json!({})).await, tools);
    c.close().await;
}

#[tokio::test]
async fn direct_reads_remember_only_successful_ids_per_client() {
    let mut c = Client::connect().await;
    for args in [
        json!({"id":"missing"}),
        json!({"id":"server.info","args":{"unknown":1}}),
    ] {
        assert_eq!(c.call("eda_read", args).await["isError"], true);
    }
    assert_eq!(
        c.call("eda_find", json!({"recent":true})).await["structuredContent"]["items"],
        json!([])
    );
    for _ in 0..2 {
        let reply = c.call("eda_read", json!({"id":"server.info"})).await;
        assert_eq!(reply["isError"], false);
    }
    let recent = c.call("eda_find", json!({"recent":true})).await;
    let items = recent["structuredContent"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0]["id"], "server.info");
    c.close().await;
    let mut other = Client::connect().await;
    assert_eq!(
        other.call("eda_find", json!({"recent":true})).await["structuredContent"]["items"],
        json!([])
    );
    other.close().await;
}
