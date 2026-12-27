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
            // Automated tests must never reach a real desktop window.
            .env("EXIAOR_JLCEDA_CLI", "not-an-absolute-path")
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

    async fn exchange(&mut self, method: &str, params: Value) -> Value {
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
        reply
    }

    async fn request(&mut self, method: &str, params: Value) -> Value {
        let reply = self.exchange(method, params).await;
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

fn correction<'a>(reply: &'a Value, code: &str) -> &'a str {
    assert_eq!(reply["isError"], true);
    let problem = &reply["structuredContent"];
    assert_eq!(problem.as_object().unwrap().len(), 2);
    assert_eq!(problem["code"], code);
    // Clients may use either structuredContent or the text content.
    assert!(!reply.to_string().contains("PRIVATE_INPUT"));
    problem["message"].as_str().unwrap()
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
    assert_eq!(names, ["eda_find", "eda_read", "eda_schema", "eda_write"]);
    assert!(
        entries
            .iter()
            .all(|t| t["annotations"]["readOnlyHint"] == (t["name"] != "eda_write"))
    );
    assert!(!tools.to_string().contains("server.info"));
    assert!(!tools.to_string().contains("editor.info"));
    assert!(!tools.to_string().contains("project.documents"));
    let hit = c.call("eda_find", json!({"query":"服务版本"})).await;
    let id = &hit["structuredContent"]["items"][0]["id"];
    assert_eq!(id, "server.info");
    assert!(hit["structuredContent"].get("recent_revision").is_none());
    let misuse = c
        .call(
            "eda_find",
            json!({"query":"server.info","recent_revision":"PRIVATE_INPUT"}),
        )
        .await;
    correction(&misuse, "invalid_recent_revision");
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
async fn discovery_requires_a_query_or_explicit_recent_filter() {
    let mut c = Client::connect().await;
    for args in [json!({}), json!({"query":"  "})] {
        let reply = c.call("eda_find", args).await;
        assert_eq!(reply["isError"], true);
        assert_eq!(reply["structuredContent"]["code"], "missing_query");
    }
    let missed = c
        .call("eda_find", json!({"query":"no-such-capability"}))
        .await;
    assert_eq!(missed["structuredContent"]["items"], json!([]));
    for tool in ["eda_schema", "eda_read", "eda_write"] {
        let unknown = c.call(tool, json!({"id":"PRIVATE_INPUT"})).await;
        let hint = correction(&unknown, "unknown_capability");
        assert!(hint.contains(r#"eda_read {"id":"server.info"}"#));
        assert!(hint.contains("eda_find"));
    }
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
    let revision = &recent["structuredContent"]["recent_revision"];
    assert_eq!(revision.as_str().unwrap().len(), 16);
    let checked = json!({"recent":true,"recent_revision":revision});
    // Repeating the current top ID and failing validation leave the same list.
    c.call("eda_read", json!({"id":"server.info"})).await;
    let bad = c
        .call("eda_read", json!({"id":"server.info","args":{"extra":1}}))
        .await;
    assert_eq!(bad["isError"], true);
    assert_eq!(c.call("eda_find", checked.clone()).await, recent);
    c.close().await;
    let mut other = Client::connect().await;
    assert_eq!(
        other.call("eda_find", json!({"recent":true})).await["structuredContent"]["items"],
        json!([])
    );
    // Same binary and same successful IDs, but an unrelated connection.
    other.call("eda_read", json!({"id":"server.info"})).await;
    let stale = other.call("eda_find", checked).await;
    correction(&stale, "stale_recent");
    assert!(!stale.to_string().contains(revision.as_str().unwrap()));
    other.close().await;
}

#[tokio::test]
async fn recent_actions_follow_successful_direct_calls_and_yield_to_explicit_queries() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("synthetic-source");
    let mut c = Client::connect().await;
    let request = json!({"output_dir":source,"schematic":"Sample","pages":[
        {"title":"A","wires":[{"start":[0,0],"end":[50,0],"net":"PRIVATE_NET"}]}
    ]});
    let plan = c
        .call(
            "eda_read",
            json!({"id":"file.create_preview","args":request}),
        )
        .await;
    let plan = &plan["structuredContent"];
    let created = c
        .call(
            "eda_write",
            json!({"id":"file.create","args":{
                "request":plan["request"],"plan_id":plan["plan_id"]
            }}),
        )
        .await;
    assert_eq!(created["structuredContent"]["verified"], true, "{created}");
    let page = &plan["pages"][0];
    let preview = "file.wiring_preview";
    let mut args = json!({
        "path":source,"output_dir":dir.path().join("copy"),"document_id":page["document_id"],
        "change":{"kind":"rename_wire","wire_id":page["wires"][0]["wire_id"],
                  "old_net":"PRIVATE_NET","new_net":"PRIVATE_RENAME"}
    });
    let edit = c.call("eda_read", json!({"id":preview,"args":args})).await;
    assert_eq!(edit["isError"], false, "{edit}");
    let edit = &edit["structuredContent"];
    let write = c
        .call(
            "eda_write",
            json!({"id":"file.wiring","args":{
                "request":edit["request"],"plan_id":edit["plan_id"]
            }}),
        )
        .await;
    assert_eq!(write["structuredContent"]["verified"], true, "{write}");

    args["change"].as_object_mut().unwrap().remove("new_net");
    args["change"]["kind"] = json!("remove_wire");
    args["output_dir"] = json!(dir.path().join("removal-preview"));
    let remove = c.call("eda_read", json!({"id":preview,"args":args})).await;
    assert_eq!(remove["isError"], false, "{remove}");
    let observed = c.call("eda_find", json!({"recent":true})).await;
    // A known but invalid operation must not replace the last successful one.
    let bad = c
        .call(
            "eda_read",
            json!({"id":preview,"args":{"change":{"kind":"add_wire"}}}),
        )
        .await;
    assert_eq!(bad["isError"], true);
    let recent = c
        .call("eda_find", json!({"recent":true,"channel":"file"}))
        .await;
    assert_eq!(
        recent["structuredContent"]["recent_revision"],
        observed["structuredContent"]["recent_revision"]
    );
    let items = recent["structuredContent"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 4);
    assert_eq!(items[0]["id"], preview);
    assert_eq!(items[0]["kind"], "remove_wire");
    assert_eq!(items[1]["id"], "file.wiring");
    assert_eq!(items[1]["kind"], "rename_wire");
    assert!(items[2..].iter().all(|item| item.get("kind").is_none()));
    for marker in [
        "synthetic-source",
        "PRIVATE_NET",
        "PRIVATE_RENAME",
        edit["plan_id"].as_str().unwrap(),
    ] {
        assert!(!recent.to_string().contains(marker));
    }

    let explicit = c
        .call(
            "eda_find",
            json!({"recent":true,"query":"add_wire","access":"read"}),
        )
        .await;
    let rows = &explicit["structuredContent"]["items"];
    assert_eq!(rows[0]["id"], preview);
    assert_eq!(rows[0]["kind"], "add_wire");
    let exact = c
        .call("eda_find", json!({"recent":true,"query":preview}))
        .await;
    assert!(exact["structuredContent"]["items"][0].get("kind").is_none());
    let again = c.call("eda_find", json!({"recent":true,"limit":1})).await;
    assert_eq!(again["structuredContent"]["items"][0], items[0]);
    assert_eq!(again["structuredContent"]["next_offset"], 1);
    let cursor = json!({"recent":true, "offset":1, "limit":1,
        "recent_revision":again["structuredContent"]["recent_revision"]});
    let next = c.call("eda_find", cursor.clone()).await;
    assert_eq!(next["structuredContent"]["items"][0], items[1]);

    // The front ID stays put but the successful operation changes.
    let mut renamed = edit["request"].clone();
    renamed["output_dir"] = json!(dir.path().join("another-preview"));
    let updated = c
        .call("eda_read", json!({"id":preview,"args":renamed}))
        .await;
    assert_eq!(updated["isError"], false);
    let stale = c.call("eda_find", cursor).await;
    correction(&stale, "stale_recent");
    let refreshed = c.call("eda_find", json!({"recent":true,"limit":1})).await;
    assert_eq!(
        refreshed["structuredContent"]["items"][0]["kind"],
        "rename_wire"
    );

    // An existing ID moving to the front invalidates paging even at the same total.
    let mut another = plan["request"].clone();
    another["output_dir"] = json!(dir.path().join("extra"));
    let moved = c
        .call(
            "eda_read",
            json!({"id":"file.create_preview","args":another}),
        )
        .await;
    assert_eq!(moved["isError"], false);
    let stale = c
        .call(
            "eda_find",
            json!({"recent":true,"offset":1,
        "recent_revision":refreshed["structuredContent"]["recent_revision"]}),
        )
        .await;
    assert!(correction(&stale, "stale_recent").contains("offset zero"));
    // Older clients still see the current list without a revision.
    let live = c
        .call("eda_find", json!({"recent":true,"offset":1,"limit":1}))
        .await;
    assert_eq!(live["structuredContent"]["total"], 4);
    assert_eq!(
        live["structuredContent"]["items"][0],
        refreshed["structuredContent"]["items"][0]
    );
    c.close().await;
}

#[tokio::test]
async fn editor_discovery_checks_arguments_before_contacting_the_desktop() {
    let mut c = Client::connect().await;
    for query in [
        "EDA 版本",
        "读取当前EDA版本",
        "当前工程信息",
        "editor.info",
        "project id",
    ] {
        let found = c.call("eda_find", json!({"query":query})).await;
        let items = found["structuredContent"]["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], "editor.info");
    }
    let spec = c.call("eda_schema", json!({"id":"editor.info"})).await;
    assert_eq!(
        c.call("eda_schema", json!({"id":"editor.info"})).await,
        spec
    );
    let schema = &spec["structuredContent"]["inputSchema"];
    assert_eq!(schema["required"], json!(["project"]));
    assert_eq!(schema["additionalProperties"], false);
    assert_eq!(schema["properties"]["project"]["type"], "string");
    assert_eq!(schema["properties"]["project"]["minLength"], 1);
    for (args, code) in [
        (json!({}), "invalid_args"),
        (
            json!({"project":"Demo","code":"not accepted"}),
            "invalid_args",
        ),
        (json!({"project":"  "}), "invalid_target"),
        (json!({"project":"Demo","project_id":" "}), "invalid_target"),
        (
            json!({"project":"Demo","project_id":"id-a"}),
            "cli_unavailable",
        ),
    ] {
        let result = c
            .call("eda_read", json!({"id":"editor.info","args":args}))
            .await;
        assert_eq!(result["isError"], true);
        assert_eq!(result["structuredContent"]["code"], code);
    }
    let recent = c.call("eda_find", json!({"recent":true})).await;
    assert_eq!(recent["structuredContent"]["items"], json!([]));
    c.close().await;
}

#[tokio::test]
async fn document_filters_have_a_schema_and_reject_invalid_requests() {
    let mut c = Client::connect().await;
    let hit = c.call("eda_find", json!({"query":"图页列表"})).await;
    assert_eq!(
        hit["structuredContent"]["items"][0]["id"],
        "project.documents"
    );
    let spec = c
        .call("eda_schema", json!({"id":"project.documents"}))
        .await;
    let schema = &spec["structuredContent"]["inputSchema"];
    assert_eq!(schema["required"], json!(["project"]));
    assert_eq!(schema["properties"]["limit"]["default"], 20);
    for (args, expected) in [
        (json!({"project":"Demo","kind":"invalid"}), "invalid_args"),
        (json!({"project":"Demo","limit":0}), "invalid_args"),
        (json!({"project":"Demo","parent_id":" "}), "invalid_args"),
        (
            json!({"project":"Demo","kind":"pcb","offset":1}),
            "cli_unavailable",
        ),
    ] {
        let read = c
            .call("eda_read", json!({"id":"project.documents","args":args}))
            .await;
        assert_eq!(read["structuredContent"]["code"], expected);
    }
    c.close().await;
}

#[tokio::test]
async fn discovery_pages_are_stable_and_channel_filters_do_not_execute() {
    let mut c = Client::connect().await;
    let first = c
        .call(
            "eda_find",
            json!({"query":"工程","channel":"cli","limit":1}),
        )
        .await;
    let data = &first["structuredContent"];
    assert_eq!(data["items"].as_array().unwrap().len(), 1);
    assert_eq!(data["next_offset"], 1);
    let next = c
        .call(
            "eda_find",
            json!({"query":"工程","channel":"cli","limit":1,"offset":1}),
        )
        .await;
    assert_ne!(
        next["structuredContent"]["items"][0]["id"],
        data["items"][0]["id"]
    );
    let filtered = c
        .call(
            "eda_find",
            json!({"query":"project.documents","channel":"local"}),
        )
        .await;
    assert_eq!(filtered["structuredContent"]["total"], 0);
    let exact = c.call("eda_find", json!({"query":"EDITOR.INFO"})).await;
    let items = &exact["structuredContent"]["items"];
    assert_eq!(items.as_array().unwrap().len(), 1);
    assert_eq!(items[0]["channel"], "cli");
    assert_eq!(items[0]["tool"], "eda_read");
    assert_eq!(
        c.call("eda_find", json!({"recent":true})).await["structuredContent"]["total"],
        0
    );
    assert_eq!(
        c.call("eda_find", json!({"query":"工程","limit":0})).await["structuredContent"]["code"],
        "invalid_limit"
    );
    c.close().await;
}

#[tokio::test]
async fn whole_task_search_routes_only_the_matching_channel_and_operation() {
    let mut c = Client::connect().await;
    c.call("eda_read", json!({"id":"server.info"})).await;
    let recent = c.call("eda_find", json!({"recent":true})).await;
    for (query, channel, access, id, kind) in [
        (
            "create project preview",
            "file",
            "read",
            "file.create_preview",
            None,
        ),
        ("新建文件工程", "file", "write", "file.create", None),
        (
            "new schematic",
            "cli",
            "read",
            "project.structure_preview",
            Some("add_schematic"),
        ),
        (
            "cli new PCB",
            "cli",
            "write",
            "project.structure_apply",
            Some("add_pcb"),
        ),
        (
            "新建图页",
            "cli",
            "read",
            "project.page_preview",
            Some("add_page"),
        ),
        ("read schematic page", "cli", "read", "schematic.page", None),
        ("save active", "cli", "read", "editor.save_scope", None),
        (
            "open schematic page",
            "cli",
            "write",
            "editor.navigate",
            Some("open_document"),
        ),
    ] {
        let page = c
            .call(
                "eda_find",
                json!({"query":query,"channel":channel,"access":access}),
            )
            .await;
        let data = &page["structuredContent"];
        assert_eq!(data["total"], 1, "{query}");
        let row = &data["items"][0];
        assert_eq!(row["id"], id, "{query}");
        assert_eq!(row["kind"].as_str(), kind, "{query}");
        assert_eq!(row["channel"], channel);
        assert_eq!(row["tool"], format!("eda_{access}"));
        let mut lookup = json!({"id":row["id"]});
        if kind.is_some() {
            lookup["kind"] = row["kind"].clone();
        }
        let schema = c.call("eda_schema", lookup).await;
        assert_eq!(schema["isError"], false, "{query}");
        assert_eq!(schema["structuredContent"]["tool"], row["tool"]);
        assert_eq!(schema["structuredContent"]["kind"], row["kind"]);
    }
    for args in [
        json!({"query":"create project","channel":"cli"}),
        json!({"query":"new schematic","channel":"file"}),
        json!({"query":"read schematic","access":"write"}),
        json!({"query":"open schematic","access":"read"}),
        json!({"query":"save project","access":"write"}),
        json!({"query":"new PCB preview","access":"write"}),
    ] {
        let found = c.call("eda_find", args).await;
        assert_eq!(found["structuredContent"]["items"], json!([]));
    }
    // Looking up the new routes neither dispatches them nor records success.
    assert_eq!(c.call("eda_find", json!({"recent":true})).await, recent);
    c.close().await;
}

#[tokio::test]
async fn malformed_tool_envelopes_are_private_and_do_not_enter_recent() {
    let mut c = Client::connect().await;
    let before = c.call("eda_find", json!({"recent":true})).await;
    for (name, args) in [
        (
            "eda_find",
            json!({"query":"server.info","channel":"PRIVATE_INPUT"}),
        ),
        (
            "eda_find",
            json!({"query":"server.info","access":"PRIVATE_INPUT"}),
        ),
        (
            "eda_find",
            json!({"query":"server.info","limit":"PRIVATE_INPUT"}),
        ),
        ("eda_schema", json!({"id":"server.info","PRIVATE_INPUT":1})),
        (
            "eda_read",
            json!({"id":"server.info","args":"PRIVATE_INPUT"}),
        ),
        (
            "eda_write",
            json!({"id":"server.info","args":{},"PRIVATE_INPUT":true}),
        ),
        ("eda_read", json!({"args":{"project":"PRIVATE_INPUT"}})),
    ] {
        let reply = c.call(name, args).await;
        let hint = correction(&reply, "invalid_tool_args");
        assert!(hint.contains("tools/list"));
        assert!(hint.contains(match name {
            "eda_find" => "query",
            "eda_schema" => "kind",
            _ => "args",
        }));
        let message: Value =
            serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(message, reply["structuredContent"]);
    }

    // Capability validation, typed tool errors and protocol errors are distinct.
    let invalid = c
        .call(
            "eda_read",
            json!({"id":"server.info","args":{"PRIVATE_INPUT":true}}),
        )
        .await;
    assert!(correction(&invalid, "invalid_args").contains("eda_schema"));
    let limit = c
        .call("eda_find", json!({"query":"PRIVATE_INPUT","limit":0}))
        .await;
    correction(&limit, "invalid_limit");
    let missing = c
        .exchange(
            "tools/call",
            json!({"name":"unregistered","arguments":{"id":"PRIVATE_INPUT"}}),
        )
        .await;
    assert_eq!(missing["error"]["code"], -32602);
    assert!(missing.get("result").is_none());
    assert!(!missing.to_string().contains("PRIVATE_INPUT"));
    assert_eq!(c.call("eda_find", json!({"recent":true})).await, before);
    let ok = c.call("eda_read", json!({"id":"server.info"})).await;
    assert_eq!(ok["isError"], false);
    c.close().await;
}

#[tokio::test]
async fn execution_tools_do_not_accept_the_other_access_mode() {
    let mut c = Client::connect().await;
    for (tool, id, expected) in [
        ("eda_read", "schematic.export", "eda_write"),
        ("eda_write", "server.info", "eda_read"),
    ] {
        let denied = c
            .call(tool, json!({"id":id,"args":{"project":"PRIVATE_INPUT"}}))
            .await;
        let hint = correction(&denied, "wrong_tool");
        assert!(hint.contains(expected));
        assert!(!hint.contains(tool));
    }
    let writes = c
        .call("eda_find", json!({"query":"导出","access":"write"}))
        .await;
    assert_eq!(writes["structuredContent"]["items"][0]["tool"], "eda_write");
    let none = c
        .call(
            "eda_find",
            json!({"query":"schematic.export","access":"read"}),
        )
        .await;
    assert_eq!(none["structuredContent"]["total"], 0);
    let recent = c.call("eda_find", json!({"recent":true})).await;
    assert_eq!(recent["structuredContent"]["total"], 0);
    c.close().await;
}

#[tokio::test]
async fn unknown_kind_lists_only_this_ids_operations_and_preserves_recent() {
    let mut c = Client::connect().await;
    let read = c.call("eda_read", json!({"id":"server.info"})).await;
    assert_eq!(read["isError"], false);
    let before = c.call("eda_find", json!({"recent":true})).await;
    for id in ["project.page_preview", "project.page_apply"] {
        let reply = c
            .call("eda_schema", json!({"id":id,"kind":"PRIVATE_INPUT"}))
            .await;
        let hint = correction(&reply, "unknown_kind");
        assert!(hint.contains("add_page") && hint.contains("rename_page"));
        assert!(!hint.contains("add_wire") && !hint.contains("server.info"));
    }
    // A document filter inside args is not an operation selector.
    let reply = c
        .call(
            "eda_schema",
            json!({"id":"project.documents","kind":"page"}),
        )
        .await;
    let hint = correction(&reply, "unknown_kind");
    assert!(hint.contains("Omit kind"));
    assert!(!hint.contains("add_page"));
    assert_eq!(c.call("eda_find", json!({"recent":true})).await, before);
    c.close().await;
}

#[tokio::test]
async fn focus_one_drawing_without_relaxing_apply_or_polluting_history() {
    let mut c = Client::connect().await;
    for query in ["画导线", "add wire", "add_wire"] {
        let found = c
            .call(
                "eda_find",
                json!({"query":query,"channel":"cli","access":"read"}),
            )
            .await;
        let row = &found["structuredContent"]["items"][0];
        assert_eq!(row["id"], "schematic.preview");
        assert_eq!(row["kind"], "add_wire");
        assert!(row.get("inputSchema").is_none());
    }
    let full = json!({"id":"schematic.apply"});
    let original = c.call("eda_schema", full.clone()).await;
    let brief = c
        .call(
            "eda_schema",
            json!({"id":"schematic.apply","kind":"add_wire"}),
        )
        .await;
    let schema = &brief["structuredContent"]["inputSchema"];
    assert_eq!(
        schema["required"],
        original["structuredContent"]["inputSchema"]["required"]
    );
    let defs = &schema["$defs"];
    assert_eq!(
        defs["Change"]["oneOf"][0]["properties"]["kind"]["const"],
        "drawing"
    );
    assert_eq!(defs["Drawing"]["oneOf"].as_array().unwrap().len(), 1);
    assert_eq!(
        defs["Drawing"]["oneOf"][0]["properties"]["kind"]["const"],
        "add_wire"
    );
    assert!(defs.get("Anchor").is_some() && defs.get("Direction").is_none());
    assert_eq!(c.call("eda_schema", full).await, original);
    let missing = c
        .call("eda_schema", json!({"id":"schematic.apply","kind":"other"}))
        .await;
    assert!(correction(&missing, "unknown_kind").contains("add_wire"));
    assert_eq!(
        c.call("eda_find", json!({"recent":true})).await["structuredContent"]["total"],
        0
    );
    c.close().await;
}
