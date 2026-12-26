use std::{
    io::Write,
    process::{Command, Stdio},
};

use serde_json::{Value, json};

const EXE: &str = env!("CARGO_BIN_EXE_exiaor-jlceda-mcp");

fn invoke(args: &[&str], input: &[u8], exit: i32) -> Value {
    let mut child = Command::new(EXE)
        .args(args)
        .env("EXIAOR_JLCEDA_CLI", "relative-test-path")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(exit));
    let (result, unused) = if exit == 0 {
        (output.stdout, output.stderr)
    } else {
        (output.stderr, output.stdout)
    };
    assert!(unused.is_empty());
    serde_json::from_slice(&result).unwrap()
}

#[test]
fn search_and_schema_use_the_tool_catalog() {
    let found = invoke(
        &[
            "find",
            "服务版本",
            "--access",
            "read",
            "--channel",
            "local",
            "--limit",
            "1",
        ],
        b"",
        0,
    );
    assert_eq!(found["items"][0]["id"], "server.info");
    assert_eq!(found["items"][0]["tool"], "eda_read");
    let page = invoke(&["find", "server.info", "--offset", "1"], b"", 0);
    assert_eq!(page, json!({"items":[],"total":1,"next_offset":null}));
    let writes = invoke(&["find", "server.info", "--access", "write"], b"", 0);
    assert_eq!(writes["total"], 0);
    let spec = invoke(&["schema", "schematic.apply"], b"", 0);
    assert_eq!(spec["tool"], "eda_write");
    assert!(spec["inputSchema"].is_object());
    assert_eq!(
        invoke(&["schema", "missing"], b"", 1)["code"],
        "unknown_capability"
    );
}

#[test]
fn both_input_sources_accept_an_argument_object() {
    let expected = json!({"name":env!("CARGO_PKG_NAME"),"version":env!("CARGO_PKG_VERSION")});
    assert_eq!(
        invoke(&["read", "server.info", "--json", "{}"], b"", 0),
        expected
    );
    assert_eq!(
        invoke(
            &["read", "server.info", "--stdin"],
            b"\xef\xbb\xbf{\r\n}\r\n",
            0
        ),
        expected
    );
}

#[test]
fn tool_errors_and_access_checks_survive_dispatch() {
    for (command, id, code) in [
        ("read", "schematic.apply", "wrong_tool"),
        ("write", "server.info", "wrong_tool"),
        ("write", "schematic.apply", "invalid_args"),
        ("read", "editor.info", "invalid_args"),
        ("read", "missing", "unknown_capability"),
    ] {
        assert_eq!(invoke(&[command, id, "--stdin"], b"{}", 1)["code"], code);
    }
    let denied = invoke(
        &["read", "editor.info", "--stdin"],
        r#"{"project":"示例工程"}"#.as_bytes(),
        1,
    );
    assert_eq!(denied["code"], "cli_unavailable");
    assert!(!denied.to_string().contains("示例工程"));
}

#[test]
fn reject_bad_options_and_ambiguous_sources_before_execution() {
    for args in [
        &["find", "server", "--limit", "-1"][..],
        &["find", "server", "--channel", "private-value"],
        &["find", "server", "--offset", "1", "--offset", "2"],
        &["find", "server", "--recent", "true"],
        &["schema", "server.info", "extra"],
        &["read", "server.info"],
        &["write", "schematic.apply"],
        &["write", "schematic.apply", "--stdin", "--json", "{}"],
        &["read", "server.info", "--json", "{}", "--stdin"],
        &["read", "server.info", "--json", "@private-value"],
    ] {
        let result = invoke(args, b"{}", 2);
        assert!(!result.to_string().contains("private-value"));
    }
    assert_eq!(
        invoke(&["find", "server", "--limit", "26"], b"", 1)["code"],
        "invalid_limit"
    );
}

#[test]
fn malformed_or_oversized_input_never_echoes_arguments() {
    let run = |bytes: &[u8]| {
        let error = invoke(&["write", "schematic.apply", "--stdin"], bytes, 2);
        assert_eq!(error["code"], "invalid_json");
        assert!(!error.to_string().contains("private-value"));
    };
    for bytes in [
        b"".as_slice(),
        b"[]",
        b"{} {}",
        b"\xff",
        br#"{"private-value":"#,
    ] {
        run(bytes);
    }
    let mut large = b"{}".to_vec();
    large.resize(1024 * 1024 + 1, b' ');
    run(&large);
}

#[test]
fn operation_filter_keeps_the_action_and_required_fields() {
    let hit = invoke(&["find", "保存图页", "--access", "read"], b"", 0);
    let row = &hit["items"][0];
    assert_eq!(row["id"], "schematic.preview");
    assert_eq!(row["kind"], "save_document");
    let v = invoke(
        &["schema", "schematic.preview", "--kind", "save_document"],
        b"",
        0,
    );
    assert_eq!(
        v["inputSchema"]["$defs"]["Change"]["oneOf"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(!v["inputSchema"].to_string().contains("add_wire"));
    assert_eq!(
        invoke(
            &["schema", "project.page_preview", "--kind", "missing"],
            b"",
            1
        )["code"],
        "unknown_kind"
    );
    assert_eq!(
        invoke(&["schema", "server.info", "--kind"], b"", 2)["code"],
        "invalid_arguments"
    );
}

#[test]
fn duplicate_keys_are_rejected_even_inside_nested_changes_or_arrays() {
    for raw in [
        r#"{"project":"private-value","project":"other"}"#,
        r#"{"change":{"kind":"save_document","kind":"remove_text"}}"#,
        r#"{"request":{"save":false,"\u0073ave":true}}"#,
        r#"{"pins":[{"id":"a","id":"b"}]}"#,
    ] {
        for err in [
            invoke(&["write", "schematic.apply", "--stdin"], raw.as_bytes(), 2),
            invoke(&["write", "schematic.apply", "--json", raw], b"", 2),
        ] {
            assert_eq!(err["code"], "invalid_json");
            assert!(!err.to_string().contains("private-value"));
        }
    }
}
