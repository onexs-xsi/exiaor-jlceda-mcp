use super::*;

#[tokio::test]
async fn update_exit_is_local_confirmed_and_never_takes_a_target() {
    let server = Server::default();
    let raw = |op, args, confirmed| {
        json!({"seq":1,"op":op,"args":args,"confirmed":confirmed}).to_string()
    };
    let denied = dispatch(&server, &raw("update_exit", json!({}), false)).await;
    assert_eq!(denied["error"]["code"], "confirmation_required");
    for op in ["update_exit", "update_processes"] {
        let target = raw(op, json!({"pid":1}), op == "update_exit");
        assert_eq!(dispatch(&server, &target).await["ok"], false);
        assert!(crate::catalog::lookup(op).is_none());
    }
}

#[tokio::test]
async fn plugin_session_is_exclusive_and_requires_approval() {
    use std::{
        io::{Read, Write},
        net::TcpStream,
        process::Command,
        time::Duration,
    };
    fn post(port: u16, path: &str, body: Value) -> String {
        send(port, path, body, false)
    }
    fn send(port: u16, path: &str, body: Value, chunked: bool) -> String {
        let mut socket = TcpStream::connect(("127.0.0.1", port)).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(4)))
            .unwrap();
        let data = body.to_string();
        let mut frame = format!("POST /{path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: text/plain;charset=UTF-8\r\n").into_bytes();
        if chunked {
            frame.extend_from_slice(b"Transfer-Encoding: chunked\r\n\r\n");
            // Deliberately split a Chinese character across two transfer chunks.
            let cut = data.find('图').map_or(2, |at| at + 1);
            let (a, b) = data.as_bytes().split_at(cut);
            for block in [a, b] {
                write!(frame, "{:x}\r\n", block.len()).unwrap();
                frame.extend_from_slice(block);
                frame.extend_from_slice(b"\r\n");
            }
            frame.extend_from_slice(b"0\r\n\r\n");
        } else {
            write!(frame, "Content-Length: {}\r\n\r\n{data}", data.len()).unwrap();
        }
        socket.write_all(&frame).unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).unwrap();
        response
    }
    async fn call(
        server: &Server,
        s: &mut Support,
        op: &str,
        args: Value,
        confirmed: bool,
    ) -> Value {
        let raw = json!({"seq":1,"op":op,"args":args,"confirmed":confirmed}).to_string();
        dispatch_prepared(server, s, Prepared::parse(&raw).unwrap()).await
    }
    let server = Server::default();
    let mut app = Support::default();
    const CHILD: &str = "JLCEDA_TEST_READER";
    let read = json!({"id":"plugin.project","args":{}});
    // A second MCP process uses its own connection to the owning console.
    if let Ok(id) = std::env::var(CHILD) {
        let result = call(&server, &mut app, "read", read, false).await;
        assert_eq!(result["data"]["session_id"], id, "{result}");
        assert_eq!(result["data"]["project"]["id"], "demo");
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join(crate::NAME).join("desktop");
    let session = async {
        let version = json!({"generation":1});
        let switch = json!({"mode":"plugin","generation":0});
        let back = json!({"mode":"cli","generation":1});
        let overview = json!({"id":"plugin.overview","args":{}});
        let find = json!({"query":"plugin","channel":"plugin"});
        assert_eq!(
            call(&server, &mut app, "desktop_switch", switch.clone(), false).await["error"]["code"],
            "confirmation_required"
        );
        assert_eq!(
            call(&server, &mut app, "desktop_switch", switch, true).await["data"]["mode"],
            "plugin"
        );
        assert_eq!(
            call(
                &server,
                &mut app,
                "write",
                json!({"id":"schematic.apply"}),
                true
            )
            .await["error"]["code"],
            "plugin_read_only"
        );
        assert_eq!(
            call(
                &server,
                &mut app,
                "schema",
                json!({"id":"editor.info"}),
                false
            )
            .await["error"]["code"],
            "plugin_read_only"
        );
        assert_eq!(
            call(
                &server,
                &mut app,
                "schema",
                json!({"id":"file.inspect"}),
                false
            )
            .await["ok"],
            true
        );
        assert_eq!(
            call(&server, &mut app, "hello", json!({}), false).await["data"]["cli_available"],
            false
        );
        assert_eq!(crate::diagnostics::probe()["cli"], "inactive");
        let report = crate::support::preview("probe").unwrap();
        assert!(!report.to_string().contains("plugin"));
        let started = call(&server, &mut app, "plugin_pair", version.clone(), true).await;
        let (port, code) = started["data"]["code"]
            .as_str()
            .unwrap()
            .split_once('-')
            .unwrap();
        let port = port.parse().unwrap();
        let mut another = Support::default();
        assert_eq!(
            call(&server, &mut another, "plugin_pair", version.clone(), true).await["error"]["code"],
            "desktop_busy"
        );
        assert_eq!(
            call(&server, &mut another, "desktop_switch", back.clone(), true).await["error"]["code"],
            "desktop_busy"
        );
        let mut options = TcpStream::connect(("127.0.0.1", port)).unwrap();
        options
            .set_read_timeout(Some(Duration::from_secs(4)))
            .unwrap();
        write!(options,"OPTIONS /pair HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccess-Control-Request-Method: POST\r\nAccess-Control-Request-Headers: content-type\r\n\r\n").unwrap();
        let mut headers = String::new();
        options.read_to_string(&mut headers).unwrap();
        assert!(headers.contains("204 No Content"));
        assert!(post(port, "pair", json!({"prefix":"wrong"})).contains("400 Bad Request"));
        let decode = |response: String| -> Value {
            assert!(response.contains("200 OK"), "{response}");
            serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap()
        };
        // An older, eager reader must not obtain a valid proof.
        let rejected = post(port, "pair", json!({"prefix":&code[..16]}));
        assert!(rejected.contains("400 Bad Request") && !rejected.contains(&code[16..]));
        let warning = call(&server, &mut app, "desktop_status", json!({}), false).await;
        assert_eq!(warning["data"]["phase"], "pairing");
        assert!(
            warning["data"]["problem"]
                .as_str()
                .unwrap()
                .contains(".eext")
        );
        assert!(warning["data"].get("project").is_none());
        assert!(
            post(
                port,
                "connect",
                json!({"code":code,"project":{"id":"demo","name":"demo"}})
            )
            .contains("400 Bad Request")
        );
        let proof = decode(post(
            port,
            "pair",
            json!({"prefix":&code[..16],"scope":"live"}),
        ));
        assert_eq!(proof["proof"], &code[16..]);
        let project = json!({"id":"demo","name":"测试图纸"});
        let connection = decode(send(
            port,
            "connect",
            json!({"code":code,"project":project}),
            true,
        ));
        let token = connection["token"].as_str().unwrap().to_owned();
        let status = call(&server, &mut app, "desktop_status", json!({}), false).await;
        let id = status["data"]["session_id"].as_str().unwrap();
        assert_eq!(status["data"]["phase"], "pending");
        assert!(status["data"]["problem"].is_null());
        assert!(status["data"].get("documents").is_none());
        assert!(!dir.join("bridge.json").exists());
        assert_eq!(
            call(&server, &mut app, "read", read.clone(), false).await["error"]["code"],
            "plugin_unavailable"
        );
        assert_eq!(
            call(
                &server,
                &mut app,
                "plugin_allow",
                json!({"session_id":"wrong"}),
                true
            )
            .await["ok"],
            false
        );
        let empty = || decode(post(port, "poll", json!({"token":token})))["job"].is_null();
        assert!(empty());
        let ready = call(
            &server,
            &mut app,
            "plugin_allow",
            json!({"session_id":id}),
            true,
        )
        .await;
        assert_eq!(ready["data"]["phase"], "ready");
        assert!(ready["data"].get("documents").is_none());
        assert!(
            !std::fs::read_to_string(dir.join("bridge.json"))
                .unwrap()
                .contains("demo")
        );
        assert_eq!(
            call(&server, &mut app, "find", find, false).await["ok"],
            true
        );
        assert_eq!(
            crate::plugin::request(json!({"op":"edit"}), None)
                .unwrap_err()
                .code,
            "invalid_args"
        );
        assert_eq!(
            crate::plugin::request(json!({"op":"project"}), Some("wrong"))
                .unwrap_err()
                .code,
            "stale_session"
        );
        assert!(empty());
        let active_token = token.clone();
        let editor = std::thread::spawn(move || {
            let mut ids = std::collections::HashSet::new();
            for active in ["A", "B", ""] {
                let job = loop {
                    let r = decode(post(port, "poll", json!({"token":token})));
                    if !r["job"].is_null() {
                        break r["job"].clone();
                    }
                };
                assert!(ids.insert(job["id"].clone()));
                let data = if active.is_empty() {
                    assert_eq!(job["request"], json!({"op":"project"}));
                    json!({"project":project})
                } else {
                    assert_eq!(job["request"], json!({"op":"documents"}));
                    json!({"project":project,"active_document_id":active,
                        "documents":[{"id":"A","kind":"schematic","name":"图一"},{"id":"B","kind":"pcb","name":"图二"}]})
                };
                decode(post(
                    port,
                    "continue",
                    json!({"token":token,"id":job["id"]}),
                ));
                assert!(
                    post(
                        port,
                        "reply",
                        json!({"token":token,"id":"wrong","data":data})
                    )
                    .contains("400 Bad Request")
                );
                decode(send(
                    port,
                    "reply",
                    json!({"token":token,"id":job["id"],"data":data}),
                    true,
                ));
            }
        });
        for active in ["A", "B"] {
            let result = call(
                &server,
                &mut app,
                "read",
                json!({"id":"plugin.documents","args":{"session_id":id}}),
                false,
            )
            .await;
            assert_eq!(result["data"]["active_document_id"], active, "{result}");
        }
        let child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "console::bridge::tests::plugin_session_is_exclusive_and_requires_approval",
            ])
            .env(CHILD, id)
            .env("LOCALAPPDATA", temp.path())
            .output()
            .unwrap();
        editor.join().unwrap();
        let result = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && result.contains("1 passed"),
            "{result}"
        );
        // A read already handed to the editor must not outlive revocation.
        let client_dir = dir.clone();
        let waiting = std::thread::spawn(move || {
            crate::desktop::TEST_DIR.sync_scope(client_dir, || {
                crate::plugin::request(json!({"op":"project"}), None)
            })
        });
        let poll = decode(post(port, "poll", json!({"token":active_token})));
        assert_eq!(poll["job"]["request"]["op"], "project", "{poll}");
        assert_eq!(
            crate::plugin::request(json!({"op":"project"}), None)
                .unwrap_err()
                .code,
            "desktop_busy"
        );
        assert_eq!(
            call(&server, &mut app, "plugin_disconnect", version, true).await["data"]["phase"],
            "idle"
        );
        assert_eq!(
            waiting.join().unwrap().unwrap_err().code,
            "plugin_unavailable"
        );
        assert_eq!(
            call(&server, &mut another, "read", overview, false).await["ok"],
            false
        );
        assert!(!dir.join("bridge.json").exists());
        assert_eq!(
            call(&server, &mut app, "desktop_switch", back, true).await["data"]["mode"],
            "cli"
        );
    };
    crate::desktop::TEST_DIR.scope(dir.clone(), session).await;
}

#[tokio::test]
async fn package_verification_is_read_only_and_revokes_any_pending_stage() {
    let server = Server::default();
    let args = json!({"manifest":"private","sha256":"b".repeat(64)});
    let mut extra = args.clone();
    extra["dest"] = json!("folder");
    for (args, confirmed, code) in [(args, true, INVALID.code), (extra, false, BAD_ARGS.code)] {
        let mut local = Support {
            update_plan: Some(("update_stage", "a".repeat(64))),
            ..Support::default()
        };
        let request = json!({"op":"update_verify","args":args,"confirmed":confirmed});
        let result = invoke(&server, &mut local, request).await;
        assert_eq!(result.unwrap_err().code, code);
        assert!(local.update_plan.is_none());
    }
}

#[tokio::test]
async fn online_update_is_explicit_and_never_accepts_custom_sources_or_missing_plans() {
    let server = Server::default();
    let digest = "e".repeat(64);
    let request = json!({"sha256":digest,"dest":"unused"});
    let approval = json!({"request":request,"plan_id":digest});
    for (op, confirmed, args, code) in [
        ("update_download", false, approval.clone(), UNCONFIRMED.code),
        ("update_download", true, approval, "update_changed"),
        ("update_check", true, json!({}), BAD_ARGS.code),
        (
            "update_check",
            false,
            json!({"url":"https://example.invalid"}),
            BAD_ARGS.code,
        ),
        ("update_prepare", true, request, INVALID.code),
        (
            "update_prepare",
            false,
            json!({"dest":"unused","sha256":digest,"url":"ignored"}),
            BAD_ARGS.code,
        ),
    ] {
        let msg = json!({"seq":1,"op":op,"args":args,"confirmed":confirmed});
        let reply = dispatch(&server, &msg.to_string()).await;
        assert_eq!(reply["error"]["code"], code);
    }
}

#[tokio::test]
async fn an_offline_preview_cannot_authorize_an_online_download() {
    let server = Server::default();
    let plan = "a".repeat(64);
    let mut local = Support {
        update_plan: Some(("update_stage", plan.clone())),
        ..Support::default()
    };
    let msg = json!({"op":"update_download","confirmed":true,
        "args":{"request":{"dest":"unused","sha256":plan},"plan_id":plan}});
    assert_eq!(
        invoke(&server, &mut local, msg).await.unwrap_err().code,
        "update_changed"
    );
    assert!(local.update_plan.is_none());
}

#[tokio::test]
async fn staging_requires_a_local_preview_and_explicit_confirmation() {
    let server = Server::default();
    let args = json!({"request":{"manifest":"private","dest":"folder","sha256":"b".repeat(64)},"plan_id":"a".repeat(64)});
    for (confirmed, code) in [(false, "confirmation_required"), (true, "update_changed")] {
        let raw =
            json!({"seq":1,"op":"update_stage","args":args,"confirmed":confirmed}).to_string();
        let reply = dispatch(&server, &raw).await;
        assert_eq!(reply["error"]["code"], code);
        assert!(!reply.to_string().contains("private"));
    }
}

#[tokio::test]
async fn support_is_not_a_tool_and_accepts_no_transport_or_report_payload() {
    let server = Server::default();
    for op in ["support_clear", "support_send"] {
        let args = if op == "support_send" {
            json!({"report_id":"0".repeat(32),"sha256":"0".repeat(64)})
        } else {
            json!({})
        };
        let raw = json!({"seq":1,"op":op,"args":args}).to_string();
        assert_eq!(
            dispatch(&server, &raw).await["error"]["code"],
            "confirmation_required"
        );
        for tool in ["read", "write"] {
            let raw = json!({"seq":1,"op":tool,"args":{"id":op,"args":args},"confirmed":true})
                .to_string();
            assert_eq!(
                dispatch(&server, &raw).await["error"]["code"],
                "unknown_capability"
            );
        }
        for key in ["target", "destination", "payload"] {
            let mut extra = args.clone();
            extra[key] = json!("private-input");
            let raw = json!({"seq":1,"op":op,"args":extra,"confirmed":true}).to_string();
            let result = dispatch(&server, &raw).await;
            assert_eq!(result["error"]["code"], "invalid_args");
            assert!(!result.to_string().contains("private-input"));
        }
    }
    let stale = json!({"report_id":"a".repeat(32),"sha256":"b".repeat(64)});
    let mut local = Support::default();
    local
        .request("support_preview", json!({"target":"probe"}), false)
        .unwrap();
    assert_eq!(
        local.request("support_send", stale, true).unwrap_err().code,
        "diagnostic_changed"
    );
    assert!(local.preview.is_none());
    for op in [
        "support_preview",
        "support_resume",
        "support_discard",
        "support_history",
        "support_probe",
    ] {
        assert_eq!(local.request(op, json!({}), true), Err(INVALID));
        assert_eq!(
            local.request(op, json!({"destination":"elsewhere"}), false),
            Err(BAD_ARGS)
        );
    }
}

#[tokio::test]
async fn defect_preview_is_console_only_and_never_accepts_send_overrides() {
    let server = Server::default();
    let args = json!({
        "title":"启动", "actual":"没有窗口", "expected":"", "steps":"",
        "channel":"general","module":"main","client_version":"","related":""
    });
    for op in ["read", "write"] {
        let raw =
            json!({"seq":1,"op":op,"args":{"id":"support_defect","args":args},"confirmed":true});
        assert_eq!(
            dispatch(&server, &raw.to_string()).await["error"]["code"],
            "unknown_capability"
        );
    }
    let mut local = Support::default();
    assert_eq!(
        local.request("support_defect", args.clone(), true),
        Err(INVALID)
    );
    let p = local
        .request("support_defect", args.clone(), false)
        .unwrap();
    let approval = json!({"report_id":p["report_id"],"sha256":p["sha256"]});
    assert_eq!(
        local.request("support_send", approval.clone(), false),
        Err(UNCONFIRMED)
    );
    let mut replaced = approval.clone();
    replaced["actual"] = json!("replacement");
    assert_eq!(local.request("support_send", replaced, true), Err(BAD_ARGS));
    assert!(local.preview.is_none());
    local
        .request("support_defect", args.clone(), false)
        .unwrap();
    assert_eq!(
        local
            .request("support_send", approval, true)
            .unwrap_err()
            .code,
        "diagnostic_changed"
    );
    local
        .request("support_defect", args.clone(), false)
        .unwrap();
    local.request("support_discard", json!({}), false).unwrap();
    assert!(local.preview.is_none());
    local
        .request("support_defect", args.clone(), false)
        .unwrap();
    assert_eq!(
        local
            .request("support_defect", json!({}), false)
            .unwrap_err()
            .code,
        "invalid_defect"
    );
    assert!(local.preview.is_none());
}

#[test]
fn only_temporary_failures_preserve_the_exact_manual_draft_for_confirmation() {
    let mut local = Support::default();
    let p = local
        .request(
            "support_defect",
            json!({
                "title":"Title","actual":"No output","expected":"","steps":"",
                "channel":"file","module":"file","client_version":"","related":""
            }),
            false,
        )
        .unwrap();
    for code in [
        "report_unconfirmed",
        "report_throttled",
        "receiver_unavailable",
        "report_rejected",
    ] {
        let selected = local.preview.take().unwrap();
        assert_eq!(selected.target, "defect");
        assert_eq!(selected.id, p["report_id"]);
        assert_eq!(selected.sha, p["sha256"]);
        assert!(selected.draft.is_some());
        let error = Problem {
            code,
            message: "test",
        };
        assert_eq!(local.finish_report(selected, Err(error)), Err(error));
    }
    assert!(local.preview.is_none());
}

#[test]
fn reviewing_a_pasted_key_selects_the_original_preview_without_sending() {
    let mut local = Support::default();
    let p = local
        .request("support_preview", json!({"target":"probe"}), false)
        .unwrap();
    let key = json!({"target":p["target"],"report_id":p["report_id"],"sha256":p["sha256"]});
    let selected = local.preview.take().unwrap();
    let args = json!({"receipt":key.to_string()});
    assert_eq!(
        local.request("support_resume", args.clone(), true),
        Err(INVALID)
    );
    assert!(local.preview.is_none());
    assert_eq!(local.request("support_resume", args, false).unwrap(), p);
    let resumed = local.preview.as_ref().unwrap();
    assert_eq!(resumed.target, selected.target);
    assert_eq!(resumed.id, selected.id);
    assert_eq!(resumed.sha, selected.sha);
    assert!(resumed.draft.is_none());
    assert_eq!(
        local.request("support_send", json!({}), false),
        Err(UNCONFIRMED)
    );
    let err = local
        .request("support_resume", json!({"receipt":"private-input"}), false)
        .unwrap_err();
    assert_eq!(err.code, "invalid_diagnostic_request");
    assert!(local.preview.is_none());
    assert!(!err.message.contains("private-input"));
}

#[test]
fn unsafe_integer_identifiers_are_preserved_as_text_only() {
    let safe = json!({"rows":[{"count":MAX_SEQ,"offset":-(MAX_SEQ as i64),"x":1.125}]});
    let normal = reply(2, Ok(CallToolResult::structured(safe.clone())));
    assert_eq!(normal["data"], safe);
    assert!(normal.get("exact_json").is_none());
    for n in [
        json!(MAX_SEQ + 1),
        json!(MAX_SEQ + 2),
        json!(u64::MAX),
        json!(i64::MIN),
    ] {
        let body = json!({"rows":[{"id":n}]});
        let packet = reply(3, Ok(CallToolResult::structured(body.clone())));
        assert_eq!(packet["ok"], true);
        assert!(packet.get("data").is_none());
        let raw = packet["exact_json"].as_str().unwrap();
        assert_eq!(serde_json::from_str::<Value>(raw).unwrap(), body);
    }
}

#[tokio::test]
async fn hello_reports_local_metadata_without_using_the_recent_list() {
    let server = Server::default();
    let packet = dispatch(&server, r#"{"seq":1,"op":"hello","args":{}}"#).await;
    assert_eq!(packet["seq"], 1);
    assert_eq!(packet["ok"], true);
    let info = &packet["data"];
    assert_eq!(info["name"], NAME);
    assert_eq!(info["version"], VERSION);
    assert_eq!(info["revision"], crate::build_info::source_revision());
    assert!(info["executable"].is_string());
    assert_eq!(info["cli_path"].is_string(), info["cli_available"]);
    assert_eq!(info["transport"], "stdio");
    assert!(info["platform"].is_string());
    let recent = dispatch(&server, r#"{"seq":2,"op":"find","args":{"recent":true}}"#).await;
    assert_eq!(recent["data"]["total"], 0);
}

#[tokio::test]
async fn one_server_shares_focus_and_remembers_only_successful_calls() {
    let server = Server::default();
    let found = dispatch(
        &server,
        r#"{"seq":1,"op":"find","args":{"query":"画导线","access":"read","channel":"cli"}}"#,
    )
    .await;
    let row = &found["data"]["items"][0];
    assert_eq!(row["id"], "schematic.preview");
    assert_eq!(row["kind"], "add_wire");
    let schema = dispatch(
        &server,
        r#"{"seq":2,"op":"schema","args":{"id":"schematic.preview","kind":"add_wire"}}"#,
    )
    .await;
    assert_eq!(schema["data"]["kind"], "add_wire");
    assert!(schema["data"]["inputSchema"]["properties"]["change"].is_object());
    for seq in [3, 4] {
        let raw = json!({"seq":seq,"op":"read","args":{"id":"server.info"}}).to_string();
        assert_eq!(
            dispatch(&server, &raw).await,
            json!({"seq":seq,"ok":true,"data":{"name":NAME,"version":VERSION,
                "revision":crate::build_info::source_revision(),"desktop":true}})
        );
    }
    let query = r#"{"seq":5,"op":"find","args":{"recent":true}}"#;
    let recent = dispatch(&server, query).await;
    assert_eq!(recent["data"]["total"], 1);
    assert_eq!(recent["data"]["items"][0]["id"], "server.info");
    assert_eq!(
        dispatch(&Server::default(), query).await["data"]["total"],
        0
    );
}

#[tokio::test]
async fn confirmation_is_an_explicit_top_level_boolean_and_never_bypasses_access_checks() {
    let server = Server::default();
    for raw in [
        r#"{"seq":1,"op":"write","args":{"id":"server.info"}}"#,
        r#"{"seq":1,"op":"write","args":{"id":"server.info"},"confirmed":false}"#,
        r#"{"seq":1,"op":"write","args":{"id":"server.info","args":{"confirmed":true}}}"#,
    ] {
        assert_eq!(
            dispatch(&server, raw).await["error"]["code"],
            "confirmation_required"
        );
    }
    for (raw, code) in [
        (
            r#"{"seq":2,"op":"write","args":{"id":"server.info"},"confirmed":"true"}"#,
            "invalid_request",
        ),
        (
            r#"{"seq":2,"op":"write","args":{"id":"server.info"},"confirmed":true}"#,
            "wrong_tool",
        ),
        (
            r#"{"seq":2,"op":"read","args":{"id":"schematic.apply"},"confirmed":true}"#,
            "wrong_tool",
        ),
        (
            r#"{"seq":2,"op":"write","args":{"id":"schematic.apply"},"confirmed":true}"#,
            "invalid_args",
        ),
        (
            r#"{"seq":2,"op":"schema","args":{"id":"server.info","kind":"unknown"}}"#,
            "unknown_kind",
        ),
        (r#"{"seq":2,"op":"find","args":{}}"#, "missing_query"),
    ] {
        let result = dispatch(&server, raw).await;
        assert_eq!(result["seq"], 2);
        assert_eq!(result["ok"], false);
        assert_eq!(result["error"]["code"], code);
        assert!(result.get("data").is_none());
    }
}

#[tokio::test]
async fn malformed_and_duplicate_messages_never_echo_the_arguments() {
    let server = Server::default();
    for raw in [
        r#"{"seq":1,"op":"write","confirmed":false,"confirmed":true,"args":{"id":"private-input"}}"#,
        r#"{"seq":1,"op":"find","args":{"query":"private-input","qu\u0065ry":"q"}}"#,
        r#"{"seq":1,"op":"read","args":{"id":"server.info","args":{"a":[{"x":"private-input","x":true}]}}}"#,
    ] {
        let result = dispatch(&server, raw).await;
        assert_eq!(result["seq"], 1);
        assert_eq!(result["ok"], false);
        assert_eq!(result["error"]["code"], "invalid_json");
        assert_eq!(result["error"]["not_sent"], true);
        assert!(!result.to_string().contains("private-input"));
    }
    for raw in [
        r#"{"seq":1,"op":"private-input","args":{}}"#,
        r#"{"seq":1,"op":"hello","args":[]}"#,
        r#"{"seq":1,"op":"hello","extra":"private-input","args":{}}"#,
        r#"{"seq":1,"op":"connection","args":{"executable":"private-input"}}"#,
        r#"{"seq":1,"op":"find","args":{"private-input":true}}"#,
        r#"{"seq":1,"op":"read","args":{"id":"server.info","args":{"private-input":true}}}"#,
    ] {
        let result = dispatch(&server, raw).await;
        assert_eq!(result["seq"], 1);
        assert_eq!(result["ok"], false);
        assert!(!result.to_string().contains("private-input"));
    }
}

#[tokio::test]
async fn invalid_arguments_keep_one_unambiguous_outer_sequence_without_dispatch() {
    let server = Server::default();
    let deep = format!("{}0{}", "[".repeat(100_000), "]".repeat(100_000));
    for value in [r#""\ud800""#, r#""\udfff""#, &deep] {
        let raw = format!(
            r#"{{"op":"read","args":{{"id":"server.info","args":{{"seq":7,"extra":{value}}}}},"s\u0065q":42}}"#
        );
        let result = dispatch(&server, &raw).await;
        assert_eq!(result["seq"], 42);
        assert_eq!(result["ok"], false);
        assert_eq!(result["error"]["code"], "invalid_json");
        assert_eq!(result["error"]["not_sent"], true);
    }
    for raw in [
        r#"{"seq":1,"op":"hello","args":{}}{"private-input":1}"#,
        r#"{"seq":1,"args":{"nested":{"seq":2}},"s\u0065q":1}"#,
        r#"{"seq":1,"args":{"raw":"\ud800"},"seq":2}"#,
        r#"{"args":{"seq":1,"raw":"\ud800"}}"#,
        r#"{"seq":1,"args":{"raw":"\ud800"}"#,
        r#"{"seq":1,"args":{"raw":"\ud800"},"seq":"bad"}"#,
        r#"{"seq":9007199254740992,"args":{"raw":"\ud800"}}"#,
        r#"[1]"#,
    ] {
        assert_eq!(correlation(raw), 0);
        let result = dispatch(&server, raw).await;
        assert_eq!(result["seq"], 0);
        assert_eq!(result["error"]["code"], "invalid_json");
        assert_eq!(result["error"]["not_sent"], true);
    }
    let recent = dispatch(&server, r#"{"seq":43,"op":"find","args":{"recent":true}}"#).await;
    assert_eq!(recent["data"]["total"], 0);
}

#[tokio::test]
async fn limits_apply_to_utf8_bytes_and_js_safe_integer_sequences() {
    let server = Server::default();
    for seq in ["null", "0", "-1", "1.25", "9007199254740992", r#""1""#] {
        let raw = format!(r#"{{"seq":{seq},"op":"read","args":{{"id":"server.info"}}}}"#);
        assert_eq!(dispatch(&server, &raw).await["seq"], 0);
    }
    let mut raw = json!({"seq":MAX_SEQ,"op":"find","args":{"query":"中文"}}).to_string();
    raw.push_str(&" ".repeat(json_input::READ_LIMIT - raw.len()));
    assert_eq!(dispatch(&server, &raw).await["seq"], MAX_SEQ);
    raw.push(' ');
    let rejected = dispatch(&server, &raw).await;
    assert_eq!(rejected["error"]["code"], "message_too_large");
    assert_eq!(rejected["error"]["not_sent"], true);
    assert_eq!(rejected["seq"], MAX_SEQ);
    let duplicate = format!(
        r#"{{"seq":1,"args":"{}","s\u0065q":2}}"#,
        "x".repeat(json_input::WRITE_LIMIT)
    );
    assert_eq!(dispatch(&server, &duplicate).await["seq"], 0);
}

#[tokio::test]
async fn larger_write_messages_still_require_confirmation_and_unique_keys() {
    let server = Server::default();
    let mut raw =
        json!({"seq":8,"op":"write","args":{"id":"server.info"},"confirmed":false}).to_string();
    raw.push_str(&" ".repeat(json_input::WRITE_LIMIT - raw.len()));
    assert_eq!(
        dispatch(&server, &raw).await["error"]["code"],
        "confirmation_required"
    );
    let mut duplicate = r#"{"seq":9,"op":"write","args":{"id":"server.info"},"confirmed":false,"conf\u0069rmed":true}"#.to_owned();
    duplicate.push_str(&" ".repeat(json_input::READ_LIMIT));
    let rejected = dispatch(&server, &duplicate).await;
    assert_eq!(rejected["seq"], 9);
    assert_eq!(rejected["error"]["code"], "invalid_json");
    assert_eq!(rejected["error"]["not_sent"], true);

    let mut confirmed =
        json!({"seq":10,"op":"write","args":{"id":"server.info"},"confirmed":true}).to_string();
    confirmed.push_str(&" ".repeat(json_input::WRITE_LIMIT - confirmed.len()));
    assert_eq!(
        dispatch(&server, &confirmed).await["error"]["code"],
        "wrong_tool"
    );
    confirmed.push(' ');
    let rejected = dispatch(&server, &confirmed).await;
    assert_eq!(rejected["seq"], 10);
    assert_eq!(rejected["error"]["code"], "message_too_large");
    assert_eq!(rejected["error"]["not_sent"], true);
}
