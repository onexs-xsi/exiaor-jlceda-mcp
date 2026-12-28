//! A selector identifies one live session, its mode and the requested project
//! name. Never report a raw transport identifier or titles from other projects.
use std::collections::HashSet;
use std::time::Duration;

use rmcp::schemars;
use serde::{Deserialize, Serialize, Serializer};
use serde_json::{Value, json};
use tokio::time::timeout;

use super::{
    AMBIGUOUS, CHANGED, INVALID_REPLY, INVALID_TARGET, Info, NO_WINDOW, Target, executable,
    required, run,
};
use crate::catalog::{Action, Outcome, Problem};
use crate::outputs::sha256;

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Windows {
    /// Exact nonblank display name. Only matching visible user windows are returned.
    #[schemars(length(min = 1))]
    project: String,
}

#[derive(Debug, PartialEq)]
pub(super) struct Window {
    pub(super) id: String,
    pub(super) mode: String,
    title: String,
}

fn selector(project: &str, mode: &str, id: &str) -> String {
    sha256(
        json!(["jlceda-window", project, mode, id])
            .to_string()
            .as_bytes(),
    )
}

impl Info {
    pub(crate) fn window_id(&self) -> String {
        selector(&self.project, &self.mode, &self.session)
    }
}

impl Serialize for Info {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        json!({
            "project": self.project,
            "project_id": self.project_id,
            "editor_version": self.editor_version,
            "mode": self.mode,
            "window_id": self.window_id()
        })
        .serialize(serializer)
    }
}

pub(super) fn valid(target: &Target) -> Result<(), Problem> {
    if target.project.trim().is_empty()
        || target
            .project_id
            .as_ref()
            .is_some_and(|id| id.trim().is_empty())
    {
        return Err(INVALID_TARGET);
    }
    if let Some(id) = target.window_id.as_deref()
        && (id.len() != 64
            || !id
                .bytes()
                .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c)))
    {
        return Err(Problem {
            code: "invalid_window",
            message: "Provide the complete lowercase 64-character window_id returned by editor.windows.",
        });
    }
    Ok(())
}

fn matches(sessions: &Value, project: &str) -> Result<Vec<Window>, Problem> {
    if project.trim().is_empty() {
        return Err(INVALID_TARGET);
    }
    let rows = sessions.as_array().ok_or(INVALID_REPLY)?;
    let mut ids = HashSet::new();
    let mut repeats = HashSet::new();
    for id in rows.iter().filter_map(|s| s["sessionId"].as_str()) {
        if !ids.insert(id) {
            repeats.insert(id);
        }
    }
    rows.iter()
        .filter(|s| {
            s["origin"] == "user"
                && s["status"] == "alive"
                && s["headless"] == false
                && s["title"].as_str().is_some_and(|title| {
                    title
                        .rsplit_once(" | ")
                        .is_some_and(|(name, _)| name == project)
                })
        })
        .map(|s| {
            let id = required(s, "sessionId")?;
            if repeats.contains(id.as_str())
                || id.starts_with('-')
                || id.chars().any(char::is_control)
            {
                return Err(INVALID_REPLY);
            }
            Ok(Window {
                id,
                mode: required(s, "mode")?,
                title: required(s, "title")?,
            })
        })
        .collect()
}

pub(super) fn select_window(
    sessions: &Value,
    project: &str,
    requested: Option<&str>,
) -> Result<Window, Problem> {
    let windows = matches(sessions, project)?;
    if let Some(expected) = requested {
        return windows
            .into_iter()
            .find(|w| selector(project, &w.mode, &w.id) == expected)
            .ok_or(CHANGED);
    }
    let mut it = windows.into_iter();
    let first = it.next().ok_or(NO_WINDOW)?;
    if it.next().is_some() {
        return Err(AMBIGUOUS);
    }
    Ok(first)
}

fn render(sessions: &Value, project: &str) -> Outcome {
    let items: Vec<_> = matches(sessions, project)?
        .into_iter()
        .map(|w| json!({"mode":w.mode, "window_id":selector(project,&w.mode,&w.id)}))
        .collect();
    Ok(json!({"project":project,"total":items.len(),"items":items,"project_verified":false}))
}

impl Action for Windows {
    async fn run(self) -> Outcome {
        if self.project.trim().is_empty() {
            return Err(INVALID_TARGET);
        }
        let _desktop = crate::desktop::acquire(crate::catalog::Channel::Cli)?;
        let exe = executable()?;
        let sessions = timeout(
            Duration::from_secs(15),
            run(&exe, &["session", "list"], None),
        )
        .await
        .map_err(|_| Problem {
            code: "cli_timeout",
            message: "Timed out listing visible windows.",
        })??;
        render(&sessions, &self.project)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, name: &str, mode: &str) -> Value {
        json!({"origin":"user","headless":false,"status":"alive","sessionId":id,
            "mode":mode,"title":format!("{name} | Editor")})
    }

    #[test]
    fn restrict_to_exact_titles_and_never_serialize_a_transport_id() {
        let mut hidden = row("internal", "a", "ONLINE");
        hidden["headless"] = json!(true);
        let list = json!([
            row("private-session", "a", "ONLINE"),
            row("other", "b", "OFFLINE"),
            hidden
        ]);
        let result = render(&list, "a").unwrap();
        assert_eq!(result["total"], 1);
        assert_eq!(result["project_verified"], false);
        for value in [
            "private-session",
            "other",
            "OFFLINE",
            "internal",
            "sessionId",
        ] {
            assert!(!result.to_string().contains(value));
        }
        assert_eq!(render(&list, "missing").unwrap()["items"], json!([]));
        assert_eq!(render(&list, " "), Err(INVALID_TARGET));
        let info = Info {
            session: "private-session".into(),
            mode: "ONLINE".into(),
            project: "a".into(),
            project_id: "p".into(),
            editor_version: "current".into(),
        };
        assert_eq!(json!(info)["window_id"], result["items"][0]["window_id"]);
        assert!(!json!(info).to_string().contains("private-session"));
        assert_eq!(info.window_id().len(), 64);
    }

    #[test]
    fn selected_window_survives_reordering_but_no_change_of_identity() {
        let a = row("one", "demo", "ONLINE");
        let b = row("two", "demo", "ONLINE");
        let list = json!([a, b]);
        let keys = render(&list, "demo").unwrap();
        assert_ne!(keys["items"][0], keys["items"][1]);
        let key = keys["items"][1]["window_id"].as_str();
        assert_eq!(select_window(&list, "demo", None), Err(AMBIGUOUS));
        assert_eq!(
            select_window(&json!([b, a]), "demo", key).unwrap().id,
            "two"
        );
        for rows in [
            json!([a]),
            json!([row("two", "demo", "OFFLINE")]),
            json!([]),
        ] {
            assert_eq!(select_window(&rows, "demo", key), Err(CHANGED));
        }
        assert_eq!(
            select_window(&json!([row("two", "other", "ONLINE")]), "other", key),
            Err(CHANGED)
        );
        assert_eq!(
            select_window(&json!([a, a]), "demo", None),
            Err(INVALID_REPLY)
        );
        let mut invisible = b.clone();
        invisible["headless"] = json!(true);
        assert_eq!(
            select_window(&json!([b, invisible]), "demo", key),
            Err(INVALID_REPLY)
        );
    }
}
