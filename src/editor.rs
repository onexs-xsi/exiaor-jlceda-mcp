//! Access to a user-opened JLCEDA Pro window through the official CLI.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use crate::catalog::Problem;
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::Deserialize;
mod save;
mod windows;
pub use save::{ReviewPages, Save, SavePages, SaveScope};
pub(crate) use save::{SCOPE_CHANGED, edit_scope, save_snapshot};
mod map;
mod workspace;
pub use map::MapQuery;
mod viewport;
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};
pub use viewport::Viewport;
pub use windows::Windows;
use windows::{Window, select_window};
pub use workspace::{Navigate, Selection, Tabs, View};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Target {
    /// Exact nonblank display name in an already open, visible JLCEDA Pro user window.
    #[schemars(length(min = 1))]
    pub project: String,
    /// Optional known, nonblank project UUID. Reject the result if it differs.
    #[schemars(length(min = 1))]
    pub project_id: Option<String>,
    /// Optional window_id from editor.windows for this exact project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    pub window_id: Option<String>,
}

#[derive(Debug)]
pub struct Info {
    pub session: String,
    pub editor_version: String,
    pub project: String,
    pub project_id: String,
    pub mode: String,
}

const INVALID_TARGET: Problem = Problem {
    code: "invalid_target",
    message: "Provide an exact project name and a nonempty project_id if specified.",
};
const UNAVAILABLE: Problem = Problem {
    code: "cli_unavailable",
    message: "Cannot launch JLCEDA Pro. Set EXIAOR_JLCEDA_CLI to the absolute path of the trusted desktop executable.",
};
const CLI_FAILED: Problem = Problem {
    code: "cli_failed",
    message: "The official CLI could not complete the operation. Check the running desktop client.",
};
pub const INVALID_REPLY: Problem = Problem {
    code: "invalid_reply",
    message: "The desktop CLI did not return a complete, valid response.",
};
const NO_WINDOW: Problem = Problem {
    code: "no_matching_window",
    message: "No visible, live user window matches the exact project name.",
};
const AMBIGUOUS: Problem = Problem {
    code: "ambiguous_window",
    message: "Multiple user windows match this name. Use editor.windows with the exact project name, then provide a window_id.",
};
pub const CHANGED: Problem = Problem {
    code: "target_mismatch",
    message: "The window, project identity or mode did not match throughout the operation.",
};

// Only the static body is executable. The payload uses the standard base64
// alphabet (no quote or escape characters), then is decoded strictly as JSON.
// Keeping it on stdin also keeps user data out of the desktop command line.
fn invocation(script: &'static str, request: &Value) -> String {
    let encoded = STANDARD.encode(request.to_string());
    [
        r#"const req=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Uint8Array.from(atob(""#,
        &encoded,
        r#""), c=>c.charCodeAt(0))));"#,
        START,script,END,
    ].concat()
}

const START: &str = r#"
const project = await eda.dmt_Project.getCurrentProjectInfo();
if (project?.itemType !== "Project" || project.friendlyName !== req.project ||
    !project.uuid || (req.project_id != null && project.uuid !== req.project_id))
    return null;
const { uuid, friendlyName } = project;
const version = eda.sys_Environment.getEditorCurrentVersion(true);
const data = await (async () => {
"#;
const END: &str = r#"
})();
const again = await eda.dmt_Project.getCurrentProjectInfo();
if (again?.uuid !== uuid || again.friendlyName !== friendlyName)
    return null;
return {editor_version: version, project: friendlyName, project_id: uuid, data};
"#;

fn required(value: &Value, field: &str) -> Result<String, Problem> {
    value[field]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(str::to_owned)
        .ok_or(INVALID_REPLY)
}

fn verify(value: &Value, target: &Target, before: Window, after: Window) -> Result<Info, Problem> {
    if before != after || value.is_null() {
        return Err(CHANGED);
    }
    let project = required(value, "project")?;
    let project_id = required(value, "project_id")?;
    if project != target.project
        || target
            .project_id
            .as_ref()
            .is_some_and(|id| id != &project_id)
    {
        return Err(CHANGED);
    }
    Ok(Info {
        session: after.id,
        editor_version: required(value, "editor_version")?,
        project,
        project_id,
        mode: after.mode,
    })
}

/// Resolve the configured candidate without probing or starting it.
pub(crate) fn candidate() -> Option<PathBuf> {
    std::env::var_os("EXIAOR_JLCEDA_CLI")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("ProgramFiles")
                .map(|base| PathBuf::from(base).join("lceda-pro").join("lceda-pro.exe"))
        })
}

pub(crate) fn executable() -> Result<PathBuf, Problem> {
    let path = candidate().ok_or(UNAVAILABLE)?;
    if !path.is_absolute() || !path.is_file() {
        return Err(UNAVAILABLE);
    }
    Ok(path)
}

fn decode(bytes: &[u8]) -> Result<Value, Problem> {
    let mut reply = crate::json_input::parse(bytes).ok_or(INVALID_REPLY)?;
    match reply["ok"].as_bool() {
        Some(true) => reply.get_mut("value").map(Value::take).ok_or(INVALID_REPLY),
        Some(false) => Err(CLI_FAILED),
        None => Err(INVALID_REPLY),
    }
}

/// A transport observation only. Starting the CLI does not prove native
/// dispatch. A parsed but unbound reply cannot establish a host outcome.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum TransportStage {
    NotAttempted,
    NoConfirmedReply,
    ReplyUnbound,
}

#[derive(Debug)]
pub(crate) struct InvocationFailure {
    pub(crate) problem: Problem,
    pub(crate) stage: TransportStage,
}

// Session commands and ordinary operations always use the original transport limits.
const DEFAULT_REPLY_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Clone, Copy)]
struct InvokeBudget {
    cli_timeout_ms: &'static str,
    total_seconds: u64,
}

const DEFAULT_BUDGET: InvokeBudget = InvokeBudget {
    cli_timeout_ms: "20000",
    total_seconds: 30,
};
const ASSEMBLY_STEP_BUDGET: InvokeBudget = InvokeBudget {
    cli_timeout_ms: "60000",
    total_seconds: 80,
};

async fn run(
    exe: &Path,
    args: &[&str],
    invocation: Option<(&str, &mut TransportStage)>,
) -> Result<Value, Problem> {
    let mut command = Command::new(exe);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .args(args)
        .stdin(if invocation.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let source = invocation.map(|(code, stage)| {
        *stage = TransportStage::NoConfirmedReply;
        code
    });
    // Neither CLI logs nor unrelated window metadata belong in tool errors.
    let mut data = Vec::new();
    let mut output = child
        .stdout
        .take()
        .ok_or(CLI_FAILED)?
        .take(DEFAULT_REPLY_BYTES + 1);
    // Send the request through the private pipe and drain output concurrently.
    // Closing stdin signals EOF even when the client keeps the process alive.
    let send = async {
        if let Some(source) = source {
            let mut pipe = child.stdin.take().ok_or(CLI_FAILED)?;
            pipe.write_all(source.as_bytes())
                .await
                .map_err(|_| CLI_FAILED)?;
            pipe.shutdown().await.map_err(|_| CLI_FAILED)?;
        }
        Ok(())
    };
    let receive = async {
        let count = output
            .read_to_end(&mut data)
            .await
            .map_err(|_| CLI_FAILED)?;
        if count > DEFAULT_REPLY_BYTES as usize {
            return Err(INVALID_REPLY);
        }
        Ok(())
    };
    tokio::try_join!(send, receive)?;
    if !child.wait().await.map_err(|_| CLI_FAILED)?.success() {
        return Err(CLI_FAILED);
    }
    decode(&data)
}

pub async fn inspect(target: &Target) -> Result<Info, Problem> {
    Ok(query(target, "return null;", Value::Null).await?.0)
}

// An optional source is private transport between a bounded native query
// and the same document digest used by edit previews. Never forward it.
pub(crate) fn read_revision(
    data: &mut Value,
    requested: bool,
    key: &str,
    doc_type: &str,
) -> Result<(), Problem> {
    let map = data.as_object_mut().ok_or(INVALID_REPLY)?;
    let source = map.remove("revision_source");
    map.remove("revision");
    match map.get("issue").and_then(Value::as_str) {
        Some("revision_unavailable") => {
            return Err(Problem {
                code: "revision_unavailable",
                message: "The editor could not provide the document source. Omit include_revision to inspect without a revision.",
            });
        }
        Some("revision_changed") => {
            return Err(Problem {
                code: "revision_changed",
                message: "The document changed during inspection. Refresh the active document and read again.",
            });
        }
        Some(_) => return Ok(()),
        None if !requested => return Ok(()),
        None => {}
    }
    let id = data[key]["id"].as_str().ok_or(INVALID_REPLY)?;
    let source = source
        .as_ref()
        .and_then(Value::as_str)
        .ok_or(INVALID_REPLY)?;
    let revision = crate::edit::document_revision(source, id, doc_type)?;
    data["revision"] = json!(revision);
    Ok(())
}

pub async fn query(
    target: &Target,
    script: &'static str,
    input: Value,
) -> Result<(Info, Value), Problem> {
    invoke_bound(target, script, input, None).await
}

pub async fn invoke_bound(
    target: &Target,
    script: &'static str,
    input: Value,
    binding: Option<&Info>,
) -> Result<(Info, Value), Problem> {
    invoke_evidenced(target, script, input, binding)
        .await
        .map_err(|failure| failure.problem)
}

/// Model loading and native STEP generation can take longer than ordinary queries.
pub(crate) async fn query_assembly_step(
    target: &Target,
    script: &'static str,
    input: Value,
) -> Result<(Info, Value), Problem> {
    if input["format"] != "assembly_step" {
        return Err(INVALID_REPLY);
    }
    invoke_with_budget(target, script, input, None, ASSEMBLY_STEP_BUDGET)
        .await
        .map_err(|failure| failure.problem)
}

// The stage lives outside the timed future so a timeout during the final
// session check retains evidence of a reply but never the untrusted data.
pub(crate) async fn invoke_evidenced(
    target: &Target,
    script: &'static str,
    input: Value,
    binding: Option<&Info>,
) -> Result<(Info, Value), InvocationFailure> {
    invoke_with_budget(target, script, input, binding, DEFAULT_BUDGET).await
}

async fn invoke_with_budget(
    target: &Target,
    script: &'static str,
    input: Value,
    binding: Option<&Info>,
    budget: InvokeBudget,
) -> Result<(Info, Value), InvocationFailure> {
    let mut stage = TransportStage::NotAttempted;
    let outcome = timeout(Duration::from_secs(budget.total_seconds), async {
        let _desktop = crate::desktop::acquire(crate::catalog::Channel::Cli)?;
        windows::valid(target)?;
        let exe = executable()?;
        let sessions = run(&exe, &["session","list"], None).await?;
        let before = select_window(&sessions, &target.project, target.window_id.as_deref())?;
        if binding.is_some_and(|b| b.session != before.id || b.mode != before.mode) {
            return Err(CHANGED);
        }
        let code = invocation(script, &json!({
            "project":target.project,"project_id":target.project_id,"input":input
        }));
        let mut value = run(
            &exe,
            &[
                "invoke",
                "--session",
                &before.id,
                "--timeout",
                budget.cli_timeout_ms,
                "--code-file",
                "-",
            ],
            Some((&code, &mut stage)),
        )
        .await?;
        if value.get("data").is_some() {
            stage = TransportStage::ReplyUnbound;
        }
        let observed = run(&exe, &["session", "list"], None)
            .await
            .map_err(|_| CHANGED)?;
        let after = select_window(&observed, &target.project, target.window_id.as_deref())
            .map_err(|_| CHANGED)?;
        let info = verify(&value, target, before, after)?;
        Ok((info, value.get_mut("data").ok_or(INVALID_REPLY)?.take()))
    })
    .await
    .unwrap_or(Err(Problem {
        code: "cli_timeout",
        message: "Timed out waiting for JLCEDA Pro. An invoked operation can still finish. Check the target and receipt before retrying.",
    }));
    outcome.map_err(|problem| InvocationFailure { problem, stage })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROJECT: &str = "示例 | Power";

    #[test]
    fn step_extends_only_the_native_and_total_wait() {
        assert_eq!(DEFAULT_REPLY_BYTES, 16 * 1024 * 1024);
        assert_eq!(DEFAULT_BUDGET.cli_timeout_ms, "20000");
        assert_eq!(DEFAULT_BUDGET.total_seconds, 30);
        assert_eq!(ASSEMBLY_STEP_BUDGET.cli_timeout_ms, "60000");
        assert_eq!(ASSEMBLY_STEP_BUDGET.total_seconds, 80);
    }

    #[test]
    fn revision_handoff_only_returns_the_owning_documents_digest() {
        let raw = "{\"type\":\"DOCHEAD\"}||{\"uuid\":\"a\",\"docType\":\"PCB\"}|\nprivate";
        let mut ok = json!({"pcb":{"id":"a"},"revision_source":raw,"revision":"unverified"});
        let mut wrong = ok.clone();
        let mut off = ok.clone();
        read_revision(&mut ok, true, "pcb", "PCB").unwrap();
        assert_eq!(
            ok["revision"],
            crate::edit::document_revision(raw, "a", "PCB").unwrap()
        );
        assert!(!ok.to_string().contains("private"));
        wrong["pcb"]["id"] = json!("b");
        assert_eq!(
            read_revision(&mut wrong, true, "pcb", "PCB"),
            Err(INVALID_REPLY)
        );
        read_revision(&mut off, false, "pcb", "PCB").unwrap();
        assert_eq!(off, json!({"pcb":{"id":"a"}}));
    }

    #[test]
    fn invocation_treats_large_quoted_and_unicode_data_as_one_json_object() {
        let examples = [
            json!({"input":"\n\"'); return 'text' // \u{2028}\u{2029}","__proto__":{"a":true}}),
            json!({"input":"长文本|<>☀".repeat(9000),"project_id":"example"}),
        ];
        for request in examples {
            let script = invocation("return req.input;", &request);
            let (prefix, rest) = script.split_once("atob(\"").unwrap();
            let (encoded, suffix) = rest.split_once("\")").unwrap();
            assert!(!prefix.contains("example") && !suffix.contains("example"));
            assert!(
                encoded
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
            );
            let roundtrip: Value =
                serde_json::from_slice(&STANDARD.decode(encoded).unwrap()).unwrap();
            assert_eq!(roundtrip, request);
            assert!(suffix.ends_with(END));
        }
    }

    fn session() -> Value {
        json!({
            "sessionId":"session-a", "origin":"user", "headless":false,
            "status":"alive", "mode":"ONLINE", "title":"示例 | Power | JLCEDA Pro"
        })
    }

    #[test]
    fn requires_one_live_user_window_with_an_exact_title() {
        let eligible = session();
        for (key, value) in [
            ("headless", json!(true)),
            ("headless", Value::Null),
            ("status", json!("closed")),
            ("origin", json!("cli")),
            ("title", json!("示例 | Power II | JLCEDA Pro")),
        ] {
            let mut other = session();
            other["sessionId"] = json!("other-session");
            other[key] = value;
            assert_eq!(
                select_window(&json!([other]), PROJECT, None),
                Err(NO_WINDOW)
            );
            assert_eq!(
                select_window(&json!([other, eligible]), PROJECT, None)
                    .unwrap()
                    .id,
                "session-a"
            );
        }
        assert_eq!(
            select_window(&json!([eligible, eligible]), PROJECT, None),
            Err(INVALID_REPLY)
        );
        let mut duplicate = session();
        duplicate["sessionId"] = json!("session-b");
        assert_eq!(
            select_window(&json!([eligible, duplicate]), PROJECT, None),
            Err(AMBIGUOUS)
        );
    }

    #[test]
    fn project_window_and_mode_must_remain_consistent() {
        let target = Target {
            project: PROJECT.into(),
            project_id: Some("project-a".into()),
            window_id: None,
        };
        let snapshot = json!({"project":PROJECT,"project_id":"project-a","editor_version":"1.2.3"});
        for mode in ["ONLINE", "OFFLINE"] {
            let window = || {
                let mut s = session();
                s["mode"] = json!(mode);
                select_window(&json!([s]), PROJECT, None).unwrap()
            };
            let info = verify(&snapshot, &target, window(), window()).unwrap();
            assert_eq!(info.mode, mode);
            assert_eq!(info.project_id, "project-a");
            let mut changed = window();
            changed.mode = "HALF_OFFLINE".into();
            assert_eq!(
                verify(&snapshot, &target, window(), changed).unwrap_err(),
                CHANGED
            );
            let mut changed = window();
            changed.id = "session-b".into();
            assert_eq!(
                verify(&snapshot, &target, window(), changed).unwrap_err(),
                CHANGED
            );
            for field in ["project", "project_id"] {
                let mut mismatch = snapshot.clone();
                mismatch[field] = json!("another");
                assert_eq!(
                    verify(&mismatch, &target, window(), window()).unwrap_err(),
                    CHANGED
                );
            }
            assert_eq!(
                verify(&json!({}), &target, window(), window()).unwrap_err(),
                INVALID_REPLY
            );
            assert_eq!(
                verify(&Value::Null, &target, window(), window()).unwrap_err(),
                CHANGED
            );
        }
    }

    #[tokio::test]
    async fn invalid_window_never_enters_invocation() {
        let target = Target {
            project: PROJECT.into(),
            project_id: Some("project-a".into()),
            window_id: Some("short".into()),
        };
        let err = invoke_evidenced(&target, "return null;", Value::Null, None)
            .await
            .unwrap_err();
        assert_eq!(err.stage, TransportStage::NotAttempted);
        assert_eq!(err.problem.code, "invalid_window");
    }

    #[test]
    fn transport_evidence_is_a_fixed_label_not_a_host_acknowledgement() {
        assert_eq!(json!(TransportStage::NotAttempted), "not_attempted");
        assert_eq!(
            json!(TransportStage::NoConfirmedReply),
            "no_confirmed_reply"
        );
        assert_eq!(json!(TransportStage::ReplyUnbound), "reply_unbound");
    }

    #[test]
    fn rejects_incomplete_or_failed_envelopes() {
        assert_eq!(decode(br#"{"ok":true,"value":[1]}"#), Ok(json!([1])));
        assert_eq!(
            decode(br#"{"ok":false,"logs":["private"]}"#),
            Err(CLI_FAILED)
        );
        assert_eq!(decode(br#"{"ok":true}"#), Err(INVALID_REPLY));
        assert_eq!(decode(b"noise"), Err(INVALID_REPLY));
        assert_eq!(
            decode(br#"{"ok":false,"ok":true,"value":{}}"#),
            Err(INVALID_REPLY)
        );
        assert_eq!(
            decode(br#"{"ok":true,"value":{"project_id":"a","project_id":"b"}}"#),
            Err(INVALID_REPLY)
        );
    }
}
