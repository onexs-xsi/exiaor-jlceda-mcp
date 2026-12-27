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
    assert_eq!(std::str::from_utf8(&result).unwrap().lines().count(), 1);
    serde_json::from_slice(&result).unwrap()
}

#[tokio::test]
async fn redirected_default_command_prints_help_without_waiting_for_stdin() {
    for args in [&[][..], &["--help"][..]] {
        let mut command = tokio::process::Command::new(EXE);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        // Keep the pipe open so an accidental stdio session cannot exit on EOF.
        let _input = child.stdin.take().unwrap();
        let output =
            tokio::time::timeout(std::time::Duration::from_secs(10), child.wait_with_output())
                .await
                .expect("help should exit without input")
                .unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        let help = String::from_utf8(output.stdout).unwrap();
        assert!(help.contains("read: 1 MiB, write: 2 MiB"));
        for command in ["serve", "find", "schema", "read", "plan", "write"] {
            assert!(help.contains(&format!("{} {command}", env!("CARGO_PKG_NAME"))));
        }
    }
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
    let check = invoke(&["check"], b"", 0);
    let expected = json!({"name":env!("CARGO_PKG_NAME"),"version":env!("CARGO_PKG_VERSION"),
        "revision":check["revision"],"desktop":cfg!(all(windows,feature="desktop"))});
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

    let private = r#"{"project":"保密样例工程","path":"样例集/私有目录/样本.eprj3"}"#;
    let error = invoke(&["read", "server.info", "--stdin"], private.as_bytes(), 1);
    assert_eq!(error["code"], "invalid_args");
    for value in ["保密样例工程", "私有目录", "样本.eprj3"] {
        assert!(!error.to_string().contains(value));
    }
}

#[test]
fn reject_bad_options_and_ambiguous_sources_before_execution() {
    assert_eq!(invoke(&["find", " \t "], b"", 1)["code"], "missing_query");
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
fn stdin_rejects_malformed_input_and_enforces_separate_byte_limits() {
    let run = |bytes: &[u8]| {
        let error = invoke(&["write", "schematic.apply", "--stdin"], bytes, 2);
        assert_eq!(error["code"], "invalid_json");
        assert!(!error.to_string().contains("private-value"));
    };
    for bytes in [
        b"".as_slice(),
        b" \r\n\t ",
        b"[]",
        b"{} {}",
        b"\xff",
        br#"{"private-value":"#,
    ] {
        run(bytes);
    }
    let mut large = b"{}".to_vec();
    large.resize(1024 * 1024, b' ');
    let args = ["read", "server.info", "--stdin"];
    assert_eq!(invoke(&args, &large, 0)["name"], env!("CARGO_PKG_NAME"));
    large.push(b' ');
    assert_eq!(invoke(&args, &large, 2)["code"], "invalid_json");
    large.resize(2 * 1024 * 1024, b' ');
    assert_eq!(
        invoke(&["write", "server.info", "--stdin"], &large, 1)["code"],
        "wrong_tool"
    );
    large.push(b' ');
    run(&large);
}

#[test]
fn a_full_size_preview_can_be_written_with_the_returned_defaults_and_plan_id() {
    let dir = tempfile::tempdir().unwrap();
    let mut request = json!({
        "output_dir":dir.path().join("generated"),"schematic":"Sample",
        "pages":[{"title":"A","texts":[{"x":0,"y":0,"value":"中文"}]}, {"title":"B"}]
    });
    let padding = 1024 * 1024 - serde_json::to_vec(&request).unwrap().len();
    request["pages"][0]["texts"][0]["value"] = json!(format!("中文{}", "x".repeat(padding)));
    let input = serde_json::to_vec(&request).unwrap();
    assert_eq!(input.len(), 1024 * 1024);
    let plan = invoke(&["read", "file.create_preview", "--stdin"], &input, 0);
    assert_eq!(plan["request"]["pages"][1]["wires"], json!([]));
    let write =
        serde_json::to_vec(&json!({"request":plan["request"], "plan_id":plan["plan_id"]})).unwrap();
    assert!(write.len() > input.len());
    let result = invoke(&["write", "file.create", "--stdin"], &write, 0);
    assert_eq!(result["verified"], true);
    assert_eq!(result["pages"], plan["pages"]);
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

#[test]
fn output_file_is_the_original_result_and_stdout_is_only_a_receipt() {
    let dir = tempfile::tempdir().unwrap();
    for (i, args) in [
        &["find", "服务版本", "--limit", "1"][..],
        &["schema", "schematic.preview", "--kind", "add_wire"],
        &["read", "server.info", "--json", "{}"],
    ]
    .into_iter()
    .enumerate()
    {
        let original = invoke(args, b"", 0);
        let path = dir.path().join(format!("结果-{i}.json"));
        let mut command = args.to_vec();
        command.splice(2..2, ["--output", path.to_str().unwrap()]);
        let receipt = invoke(&command, b"", 0);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), original);
        assert_eq!(receipt["format"], "json");
        assert_eq!(receipt["bytes"], bytes.len());
        assert_eq!(receipt["verified"], true);
        assert_eq!(receipt["sha256"].as_str().unwrap().len(), 64);
        assert_eq!(receipt.as_object().unwrap().len(), 5);
        assert_eq!(invoke(&command, b"", 1)["code"], "output_exists");
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }

    let path = dir.path().join("preview.json");
    let request = json!({"output_dir":dir.path().join("generated"),
        "schematic":"private-value","pages":[{"title":"A"}]});
    let receipt = invoke(
        &[
            "read",
            "file.create_preview",
            "--stdin",
            "--output",
            path.to_str().unwrap(),
        ],
        &serde_json::to_vec(&request).unwrap(),
        0,
    );
    let bytes = std::fs::read(&path).unwrap();
    let preview: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(preview["request"]["schematic"], "private-value");
    assert_eq!(preview["request"]["pages"][0]["wires"], json!([]));
    assert!(receipt["plan_id"].is_string());
    assert_eq!(receipt["plan_id"], preview["plan_id"]);
    assert_eq!(receipt["expires_unix"], preview["expires_unix"]);
    assert_eq!(preview["preview_id"], "file.create_preview");
    assert_eq!(preview["write_id"], "file.create");
    assert_eq!(receipt["preview_id"], preview["preview_id"]);
    assert_eq!(receipt["write_id"], preview["write_id"]);
    assert!(!receipt.to_string().contains("private-value"));
    let plain = invoke(
        &["read", "file.create_preview", "--stdin"],
        &serde_json::to_vec(&request).unwrap(),
        0,
    );
    assert!(plain.get("preview_id").is_none() && plain.get("write_id").is_none());
    let expected = receipt["plan_id"].as_str().unwrap();
    let command = ["plan", "file.create", "--expect-plan", expected, "--stdin"];
    let mut piped = b"\xef\xbb\xbf".to_vec();
    piped.extend_from_slice(&bytes);
    piped.extend_from_slice(b"\r\n");
    let args = invoke(&command, &piped, 0);
    assert_eq!(
        args,
        json!({"request":preview["request"],"plan_id":expected})
    );
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    for rejected in [&plain, &receipt, &args] {
        let err = invoke(&command, &serde_json::to_vec(rejected).unwrap(), 1);
        assert_eq!(err["code"], "invalid_plan");
        assert!(!err.to_string().contains("private-value"));
    }
    assert!(!dir.path().join("generated").exists());
}

#[test]
fn plan_only_reads_stdin_with_an_explicit_target_and_expected_id() {
    let mut id = "1-".to_owned();
    id.push_str(&"a".repeat(64));
    let err = invoke(
        &["plan", "file.create", "--expect-plan", &id, "--stdin"],
        b"{}",
        1,
    );
    assert_eq!(err["code"], "expired_plan");
    for args in [
        &["plan", "file.create", "--stdin"][..],
        &["plan", "file.create", "--expect-plan", &id, "--json", "{}"],
        &[
            "plan",
            "file.create",
            "--expect-plan",
            &id,
            "--stdin",
            "--allow-write",
        ],
        &[
            "plan",
            "file.create",
            "--expect-plan",
            &id,
            "--stdin",
            "--output",
            "file.json",
        ],
    ] {
        assert_eq!(invoke(args, b"", 2)["code"], "invalid_arguments");
    }
}

#[test]
fn output_rejects_invalid_targets_and_never_publishes_a_failed_call() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("private-value.json");
    let out = path.to_str().unwrap();
    let png = dir.path().join("image.png");
    for args in [
        &["write", "file.create", "--json", "{}", "--output", out][..],
        &["batch", "--stdin", "--output", out],
        &["find", "server.info", "--output", out, "--output", out],
        &["schema", "server.info", "--output"],
    ] {
        assert_eq!(invoke(args, b"", 2)["code"], "invalid_arguments");
    }
    for args in [
        &["find", "server.info", "--output", "relative.json"][..],
        &[
            "read",
            "server.info",
            "--json",
            "{}",
            "--output",
            png.to_str().unwrap(),
        ],
    ] {
        assert_eq!(invoke(args, b"", 1)["code"], "invalid_output");
    }
    let error = invoke(
        &["read", "private-value", "--json", "{}", "--output", out],
        b"",
        1,
    );
    assert_eq!(error["code"], "unknown_capability");
    assert!(!error.to_string().contains("private-value"));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn output_cannot_contaminate_either_source_or_take_a_planned_directory_name() {
    let dir = tempfile::tempdir().unwrap();
    let a = dir.path().join("输入");
    let b = dir.path().join("比较");
    for path in [&a, &b] {
        std::fs::create_dir_all(path.join("sch")).unwrap();
        std::fs::write(path.join("root.eprj3"), r#"{"format":"folder"}"#).unwrap();
    }
    let read = |id: &str, args: Value, target: &std::path::Path, exit| {
        invoke(
            &["read", id, "--output", target.to_str().unwrap(), "--stdin"],
            &serde_json::to_vec(&args).unwrap(),
            exit,
        )
    };
    let plan = dir.path().join("新工程.json");
    for (id, args, path) in [
        ("file.inspect", json!({"path":a}), a.join("result.json")),
        (
            "file.inspect",
            json!({"path":a.join("root.eprj3")}),
            a.join("sch/result.json"),
        ),
        (
            "file.diff",
            json!({"path":a,"other_path":b.join("root.eprj3")}),
            b.join("result.json"),
        ),
        (
            "file.create_preview",
            json!({"output_dir":plan,"schematic":"S","pages":[{"title":"A"}]}),
            plan.clone(),
        ),
        (
            "file.design_preview",
            json!({
                "project":[plan,"S",[{"title":"A"}]],
                "page":"A","name":"test","designator":"U1","value":"device",
                "x":100,"y":100,"body_width":80,"body_height":40,"pin_length":20,
                "terminals":[{"number":"1","name":"IN","side":"left","pin_y":0,
                    "pad_x":-50,"pad_y":10,"pad_width":30,"pad_height":40}]
            }),
            plan.clone(),
        ),
    ] {
        assert_eq!(read(id, args, &path, 1)["code"], "invalid_output");
        assert!(!path.exists());
    }
    let outside = dir.path().join("输入结果.json");
    assert_eq!(
        read("file.inspect", json!({"path":a}), &outside, 0)["verified"],
        true
    );
    let result: Value = serde_json::from_slice(&std::fs::read(outside).unwrap()).unwrap();
    assert_eq!(result["project"]["ignored_entries"], 0);
}
