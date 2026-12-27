use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::Path,
    process::{Command, Output, Stdio},
};

fn cli(dir: &Path) -> Command {
    let mut c = Command::new(env!("CARGO_BIN_EXE_exiaor-jlceda-mcp"));
    c.arg("batch")
        .env("EXIAOR_JLCEDA_STATE", dir.join("state"))
        .env("EXIAOR_JLCEDA_CLI", "relative-test-path");
    c
}

fn invoke(file: &Path, input: &str, extra: &[&str]) -> Output {
    let mut process = cli(file.parent().unwrap())
        .args(["--stdin", "--journal"])
        .arg(file)
        .args(extra)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    process
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    process.wait_with_output().unwrap()
}

fn status(file: &Path, args: &[&str]) -> Value {
    let out = cli(file.parent().unwrap())
        .args(["status", "--journal"])
        .arg(file)
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success());
    assert!(out.stderr.is_empty());
    serde_json::from_slice(&out.stdout).unwrap()
}

#[tokio::test]
async fn live_status_does_not_need_eof_and_never_claims_the_process_is_still_running() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("live.ndjson");
    let mut child = tokio::process::Command::from(cli(dir.path()))
        .args(["--stdin", "--progress", "--journal"])
        .arg(&file)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(10), async {
        let mut input = child.stdin.take().unwrap();
        let mut events = BufReader::new(child.stderr.take().unwrap()).lines();
        input
            .write_all(b"{\"op\":\"read\",\"args\":{\"id\":\"server.info\"}}\n")
            .await
            .unwrap();
        for expected in ["run_started", "started", "completed"] {
            let line = events.next_line().await.unwrap().unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&line).unwrap()["event"],
                expected
            );
        }
        let current = status(&file, &[]);
        assert_eq!(current["status"], "unreported");
        assert_eq!(current["task"]["status"], "completed");
        drop(input);
        assert!(child.wait().await.unwrap().success());
    })
    .await
    .unwrap();
    assert_eq!(status(&file, &[])["status"], "completed");
}

#[test]
fn original_envelope_is_unchanged_and_progress_omits_arguments_receipts_and_user_ids() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("进度 01.ndjson");
    let out = invoke(
        &file,
        concat!(
            "{\"op\":\"read\",\"args\":{\"id\":\"server.info\"}}\n",
            "{\"op\":\"read\",\"args\":{\"id\":\"private-id\",\"args\":{\"project\":\"私密示例\"}}}\n",
            "{\"op\":\"find\",\"args\":{\"query\":\"not reached\"}}\n"
        ),
        &["--progress"],
    );
    assert_eq!(out.status.code(), Some(1));
    let replies: Vec<Value> = String::from_utf8(out.stdout)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(replies.len(), 2);
    assert_eq!(replies[0]["line"], 1);
    assert!(replies[0].get("run_id").is_none());
    assert_eq!(replies[1]["error"]["code"], "unknown_capability");
    let journal = fs::read_to_string(&file).unwrap();
    assert_eq!(journal.as_bytes(), out.stderr.as_slice());
    for text in [
        "server.info",
        "private-id",
        "私密示例",
        "not reached",
        "args",
        "result",
        "进度",
        "unknown_capability",
    ] {
        assert!(!journal.contains(text));
    }
    let latest = status(&file, &[]);
    assert_eq!(latest["status"], "stopped");
    assert_eq!(latest["task"]["status"], "failed");
    assert_eq!(latest["completed_tasks"], 1);
    let selected = status(
        &file,
        &["--run", latest["run_id"].as_str().unwrap(), "--task", "1"],
    );
    assert_eq!(selected["task"]["status"], "completed");
    assert_eq!(
        status(&file, &["--task", "3"])["task"]["status"],
        "not_reported"
    );
    let mismatch = cli(dir.path())
        .args(["status", "--journal"])
        .arg(&file)
        .args(["--run", "00000000000000000000000000000000"])
        .output()
        .unwrap();
    assert!(!mismatch.status.success());
    assert_eq!(
        serde_json::from_slice::<Value>(&mismatch.stderr).unwrap()["code"],
        "batch_run_mismatch"
    );
    assert!(!invoke(&file, "", &[]).status.success());
    assert_eq!(fs::read_to_string(file).unwrap(), journal);
}

#[test]
fn incomplete_write_is_unknown_and_a_rejected_line_is_separate() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("write.ndjson");
    let input = r#"{"op":"write","confirmed":true,"args":{"id":"server.info","args":{"secret":"never-log"}}}"#;
    let result = invoke(&file, input, &["--allow-write"]);
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stderr.is_empty());
    let journal = fs::read_to_string(&file).unwrap();
    assert!(!journal.contains("never-log"));
    let complete = status(&file, &[]);
    assert_eq!(complete["task"]["status"], "unknown");
    assert_eq!(complete["task"]["reported"], true);
    let partial = dir.path().join("partial.ndjson");
    let mut prefix = journal.lines().take(2).collect::<Vec<_>>().join("\n");
    prefix.push_str("\n{\"version\":");
    fs::write(&partial, prefix).unwrap();
    let snapshot = status(&partial, &[]);
    assert_eq!(snapshot["status"], "unreported");
    assert_eq!(snapshot["tail_incomplete"], true);
    assert_eq!(snapshot["task"]["status"], "unknown");
    assert_eq!(snapshot["task"]["reported"], false);
    let denied = dir.path().join("denied.ndjson");
    assert_eq!(invoke(&denied, input, &[]).status.code(), Some(2));
    let rejected = status(&denied, &[]);
    assert_eq!(rejected["task"]["status"], "rejected");
    assert_eq!(rejected["task"]["started"], false);
}

#[test]
fn status_rejects_forged_completion_and_journals_do_not_pollute_file_projects() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("run.ndjson");
    assert!(invoke(&file, "", &[]).status.success());
    assert_eq!(status(&file, &[])["status"], "completed");
    let mut event: Value =
        serde_json::from_str(fs::read_to_string(&file).unwrap().lines().next().unwrap()).unwrap();
    let start = event.to_string();
    event["op"] = json!("read");
    event["event"] = json!("completed");
    event["task_id"] = json!(1);
    let forged = dir.path().join("forged.ndjson");
    fs::write(&forged, format!("{start}\n{event}\n")).unwrap();
    let invalid = cli(dir.path())
        .args(["status", "--journal"])
        .arg(forged)
        .output()
        .unwrap();
    assert!(!invalid.status.success());
    assert!(invalid.stdout.is_empty());
    fs::write(dir.path().join("sample.eprj3"), r#"{"format":"folder"}"#).unwrap();
    let sub = dir.path().join("sch/演示");
    fs::create_dir_all(&sub).unwrap();
    let inside = sub.join("progress.ndjson");
    assert!(!invoke(&inside, "", &[]).status.success());
    assert!(!inside.exists());
}
