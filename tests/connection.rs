//! The same executable must be able to verify its own protocol with no window.
use std::{
    process::{Output, Stdio},
    time::Duration,
};

use serde_json::{Value, json};
use tokio::{process::Command, time::timeout};

async fn invoke(args: &[&str]) -> Output {
    let cwd = tempfile::tempdir().unwrap();
    let mut command = Command::new(env!("CARGO_BIN_EXE_exiaor-jlceda-mcp"));
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .args(args)
        .current_dir(cwd.path())
        .env("EXIAOR_JLCEDA_CLI", "private-relative-input")
        .env("EXIAOR_JLCEDA_STATE", cwd.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    // check must own separate pipes for serve, even if our stdin stays open.
    let _input = child.stdin.take().unwrap();
    let output = timeout(Duration::from_secs(15), child.wait_with_output())
        .await
        .expect("self-check did not finish")
        .unwrap();
    assert!(cwd.path().read_dir().unwrap().next().is_none());
    output
}

fn one_line(bytes: &[u8]) -> Value {
    assert_eq!(std::str::from_utf8(bytes).unwrap().lines().count(), 1);
    serde_json::from_slice(bytes).unwrap()
}

#[tokio::test]
async fn check_reports_the_verified_stdio_session_and_clean_shutdown() {
    let output = invoke(&["check"]).await;
    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty());
    let reply = one_line(&output.stdout);
    let revision = reply["revision"].as_str().unwrap();
    if revision != "unknown" {
        assert_eq!(revision.len(), 12);
        assert!(
            revision
                .bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        );
        assert!(option_env!("EXIAOR_SOURCE_REVISION").is_some_and(|id| id.starts_with(revision)));
    } else {
        assert!(option_env!("EXIAOR_SOURCE_REVISION").is_none_or(|s| {
            !matches!(s.len(), 12 | 40)
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        }));
    }
    assert_eq!(
        reply,
        json!({
            "protocol":"2025-11-25","version":env!("CARGO_PKG_VERSION"),"revision":revision,
            "desktop":cfg!(all(windows,feature="desktop")),
            "entries":["eda_find","eda_read","eda_schema","eda_write"],
            "ping":true,"shutdown":true
        })
    );
}

#[tokio::test]
async fn check_is_documented_and_cannot_be_redirected_to_a_different_program() {
    let help = invoke(&["--help"]).await;
    assert!(help.status.success());
    assert!(
        std::str::from_utf8(&help.stdout)
            .unwrap()
            .contains(concat!(env!("CARGO_PKG_NAME"), " check"))
    );
    let output = invoke(&["check", "private-relative-input"]).await;
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    let problem = one_line(&output.stderr);
    assert_eq!(problem["code"], "invalid_arguments");
    assert!(!problem.to_string().contains("private-relative-input"));
}
