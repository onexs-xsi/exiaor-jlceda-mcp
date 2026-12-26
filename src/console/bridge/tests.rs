use super::*;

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
            json!({"seq":seq,"ok":true,"data":{"name":NAME,"version":VERSION}})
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
