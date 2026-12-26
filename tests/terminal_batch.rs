use std::{
    io::Write,
    process::{Command, Stdio},
    time::Duration,
};

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const EXE: &str = env!("CARGO_BIN_EXE_exiaor-jlceda-mcp");

fn batch(input: &[u8], writes: bool, status: i32) -> Vec<Value> {
    let mut command = Command::new(EXE);
    command.args(["batch", "--stdin"]);
    if writes {
        command.arg("--allow-write");
    }
    let mut child = command
        .env("EXIAOR_JLCEDA_CLI", "relative-test-path")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(input).unwrap();
    let output = child.wait_with_output().unwrap();
    assert_eq!(output.status.code(), Some(status));
    assert!(output.stderr.is_empty());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(!text.contains("private-value"));
    text.lines()
        .enumerate()
        .map(|(index, line)| {
            let reply: Value = serde_json::from_str(line).unwrap();
            assert_eq!(reply["line"], index + 1);
            reply
        })
        .collect()
}

#[test]
fn one_connection_keeps_recent_ids_and_stops_at_first_error() {
    let input = concat!(
        "\u{feff}",
        r#"{"op":"find","args":{"query":"服务版本"}}"#,
        "\r\n",
        r#"{"op":"schema","args":{"id":"server.info"}}"#,
        "\n",
        r#"{"op":"read","args":{"id":"server.info"}}"#,
        "\n",
        r#"{"op":"find","args":{"recent":true}}"#,
        "\n",
        r#"{"op":"read","args":{"id":"private-value"}}"#,
        "\n",
        r#"{"op":"read","args":{"id":"server.info"}}"#,
        "\n"
    );
    let rows = batch(input.as_bytes(), false, 1);
    assert_eq!(rows.len(), 5);
    assert_eq!(rows[0]["result"]["items"][0]["id"], "server.info");
    assert_eq!(rows[1]["result"]["tool"], "eda_read");
    assert_eq!(rows[2]["result"]["name"], env!("CARGO_PKG_NAME"));
    let recent = &rows[3]["result"];
    assert_eq!(recent["total"], 1);
    assert_eq!(recent["items"][0]["id"], "server.info");
    assert!(recent["recent_revision"].is_string());
    assert_eq!(rows[4]["ok"], false);
    assert_eq!(rows[4]["error"]["code"], "unknown_capability");
}

#[test]
fn writes_need_both_permissions_and_unique_object_fields() {
    for (line, allow, code) in [
        (
            r#"{"op":"write","args":{"id":"file.create"},"confirmed":true}"#,
            false,
            "batch_write_disabled",
        ),
        (
            r#"{"op":"write","args":{"id":"file.create"}}"#,
            true,
            "confirmation_required",
        ),
        (
            r#"{"op":"write","args":{"id":"file.create"},"confirmed":false,"confirmed":true}"#,
            true,
            "invalid_json",
        ),
        (
            r#"{"op":"read","args":{"id":"server.info","args":{"private-value":1,"private-value":2}}}"#,
            false,
            "invalid_json",
        ),
        (
            r#"{"op":"read","args":["private-value"]}"#,
            false,
            "invalid_batch_request",
        ),
        (
            r#"{"op":"read","args":{"id":"server.info"},"confirmed":true}"#,
            true,
            "invalid_batch_request",
        ),
        ("", false, "invalid_json"),
    ] {
        let input = format!("{line}\n{{\"op\":\"find\",\"args\":{{\"recent\":true}}}}\n");
        let rows = batch(input.as_bytes(), allow, 2);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["error"]["code"], code);
    }
    assert_eq!(batch(b"\xff", false, 2)[0]["error"]["code"], "invalid_json");
}

#[test]
fn byte_limits_include_all_wrapping_and_line_breaks() {
    let mut input = br#"{"op":"read","args":{"id":"server.info"}}"#.to_vec();
    input.resize(1024 * 1024, b' ');
    assert_eq!(batch(&input, false, 0)[0]["ok"], true);
    input.push(b'\n');
    assert_eq!(
        batch(&input, true, 2)[0]["error"]["code"],
        "batch_line_too_large"
    );
    let mut write = br#"{"op":"write","confirmed":true,"args":{"id":"server.info"}}"#.to_vec();
    write.resize(2 * 1024 * 1024, b' ');
    assert_eq!(batch(&write, true, 1)[0]["error"]["code"], "wrong_tool");
    write.push(b' ');
    assert_eq!(
        batch(&write, true, 2)[0]["error"]["code"],
        "batch_line_too_large"
    );
}

#[tokio::test]
async fn can_wait_for_a_preview_and_confirm_its_exact_plan_before_eof() {
    let dir = tempfile::tempdir().unwrap();
    let destination = dir.path().join("批量测试");
    let mut child = tokio::process::Command::new(EXE)
        .args(["batch", "--stdin", "--allow-write"])
        .env("EXIAOR_JLCEDA_CLI", "relative-test-path")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    tokio::time::timeout(Duration::from_secs(15), async {
        let preview = json!({"op":"read","args":{"id":"file.create_preview","args":{
            "output_dir":destination,"schematic":"示例","pages":[{"title":"第一页"}]
        }}});
        input
            .write_all(format!("{preview}\n").as_bytes())
            .await
            .unwrap();
        let row: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(row["ok"], true);
        assert!(!destination.exists());
        let plan = &row["result"];
        assert_eq!(plan["request"]["pages"][0]["wires"], json!([]));
        let write = json!({"op":"write","confirmed":true,"args":{"id":"file.create",
            "args":{"request":plan["request"],"plan_id":plan["plan_id"]}}});
        input
            .write_all(format!("{write}\n").as_bytes())
            .await
            .unwrap();
        let reply: Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(reply["line"], 2);
        assert_eq!(reply["ok"], true);
        assert_eq!(reply["result"]["verified"], true);
        assert_eq!(reply["result"]["pages"], plan["pages"]);
        drop(input);
        let output = child.wait_with_output().await.unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
    })
    .await
    .expect("each response must be flushed before the next request");
}
