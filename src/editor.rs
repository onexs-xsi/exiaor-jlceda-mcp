//! Access to a user-opened JLCEDA Pro window through the official CLI.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use crate::catalog::Problem;
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::timeout,
};

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Target {
    /// Exact nonblank display name in an already open, visible JLCEDA Pro user window.
    #[schemars(length(min = 1))]
    pub project: String,
    /// Optional known, nonblank project UUID. Reject the result if it differs.
    #[schemars(length(min = 1))]
    pub project_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Info {
    #[serde(skip)]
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
    message: "Multiple user windows match this name. Keep one matching window open.",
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

#[derive(Debug, PartialEq)]
struct Window {
    id: String,
    mode: String,
    title: String,
}

fn select_window(sessions: &Value, project: &str) -> Result<Window, Problem> {
    let sessions = sessions.as_array().ok_or(INVALID_REPLY)?;
    let mut candidates = sessions.iter().filter(|s| {
        s["origin"] == "user"
            && s["status"] == "alive"
            && s["headless"] == false
            && s["title"].as_str().is_some_and(|title| {
                title
                    .rsplit_once(" | ")
                    .is_some_and(|(name, _)| name == project)
            })
    });
    let s = candidates.next().ok_or(NO_WINDOW)?;
    if candidates.next().is_some() {
        return Err(AMBIGUOUS);
    }
    Ok(Window {
        id: required(s, "sessionId")?,
        mode: required(s, "mode")?,
        title: required(s, "title")?,
    })
}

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

pub(crate) fn executable() -> Result<PathBuf, Problem> {
    let path = std::env::var_os("EXIAOR_JLCEDA_CLI")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("ProgramFiles")
                .map(|base| PathBuf::from(base).join("lceda-pro").join("lceda-pro.exe"))
        })
        .ok_or(UNAVAILABLE)?;
    if !path.is_absolute() || !path.is_file() {
        return Err(UNAVAILABLE);
    }
    Ok(path)
}

fn decode(bytes: &[u8]) -> Result<Value, Problem> {
    let mut reply: Value = serde_json::from_slice(bytes).map_err(|_| INVALID_REPLY)?;
    match reply["ok"].as_bool() {
        Some(true) => reply.get_mut("value").map(Value::take).ok_or(INVALID_REPLY),
        Some(false) => Err(CLI_FAILED),
        None => Err(INVALID_REPLY),
    }
}

async fn run(exe: &Path, args: &[&str], source: Option<&str>) -> Result<Value, Problem> {
    let mut command = Command::new(exe);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .args(args)
        .stdin(if source.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    // Neither CLI logs nor unrelated window metadata belong in tool errors.
    // Allows a 10 MiB native export plus base64 and the CLI envelope.
    const MAX_REPLY: u64 = 16 * 1024 * 1024;
    let mut data = Vec::new();
    let mut output = child.stdout.take().ok_or(CLI_FAILED)?.take(MAX_REPLY + 1);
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
        if count > MAX_REPLY as usize {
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
    if target.project.trim().is_empty()
        || target
            .project_id
            .as_ref()
            .is_some_and(|v| v.trim().is_empty())
    {
        return Err(INVALID_TARGET);
    }
    let exe = executable()?;
    timeout(Duration::from_secs(30), async {
        let before = select_window(&run(&exe, &["session", "list"],None).await?, &target.project)?;
        if binding.is_some_and(|b| b.session != before.id || b.mode != before.mode) {
            return Err(CHANGED);
        }
        let code=invocation(script,&json!({
            "project":target.project,"project_id":target.project_id,"input":input
        }));
        let mut value = run(
            &exe,
            &[
                "invoke",
                "--session",
                &before.id,
                "--timeout",
                "20000",
                "--code-file",
                "-",
            ],Some(&code),
        )
        .await?;
        let after = select_window(&run(&exe, &["session", "list"],None).await?, &target.project)?;
        let info = verify(&value, target, before, after)?;
        Ok((info, value.get_mut("data").ok_or(INVALID_REPLY)?.take()))
    })
    .await
    .map_err(|_| Problem {
        code: "cli_timeout",
        message: "Timed out waiting for JLCEDA Pro. An invoked operation can still finish. Check the target and receipt before retrying.",
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROJECT: &str = "示例 | Power";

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
            other[key] = value;
            assert_eq!(select_window(&json!([other]), PROJECT), Err(NO_WINDOW));
            assert_eq!(
                select_window(&json!([other, eligible]), PROJECT)
                    .unwrap()
                    .id,
                "session-a"
            );
        }
        let mut duplicate = session();
        duplicate["sessionId"] = json!("session-b");
        assert_eq!(
            select_window(&json!([eligible, duplicate]), PROJECT),
            Err(AMBIGUOUS)
        );
    }

    #[test]
    fn project_window_and_mode_must_remain_consistent() {
        let target = Target {
            project: PROJECT.into(),
            project_id: Some("project-a".into()),
        };
        let snapshot = json!({"project":PROJECT,"project_id":"project-a","editor_version":"1.2.3"});
        for mode in ["ONLINE", "OFFLINE"] {
            let window = || {
                let mut s = session();
                s["mode"] = json!(mode);
                select_window(&json!([s]), PROJECT).unwrap()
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

    #[test]
    fn rejects_incomplete_or_failed_envelopes() {
        assert_eq!(decode(br#"{"ok":true,"value":[1]}"#), Ok(json!([1])));
        assert_eq!(
            decode(br#"{"ok":false,"logs":["private"]}"#),
            Err(CLI_FAILED)
        );
        assert_eq!(decode(br#"{"ok":true}"#), Err(INVALID_REPLY));
        assert_eq!(decode(b"noise"), Err(INVALID_REPLY));
    }
}
