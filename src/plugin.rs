//! The editor can only deliver a bounded snapshot. No outbound editor RPC.
use crate::{catalog::Problem, plugin_review::Snapshot};

#[cfg(all(windows, feature = "desktop"))]
mod intake;
#[cfg(windows)]
mod mapping;

const UNAVAILABLE: Problem = Problem {
    code: "snapshot_unavailable",
    message: "No project is available for local read-only access. Check Desktop Connection in the console used for pairing.",
};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Page {
    pub data: Snapshot,
    pub captured_at: u64,
}

#[cfg(windows)]
fn validate_project(pages: &[Page], captured_at: u64) -> Result<(), Problem> {
    let project = &pages.first().ok_or(UNAVAILABLE)?.data.project;
    let mut documents = std::collections::HashSet::with_capacity(pages.len());
    for page in pages {
        let data = &page.data;
        if page.captured_at != captured_at
            || data.project.id != project.id
            || data.project.name != project.name
            || !documents.insert(&data.document.id)
        {
            return Err(UNAVAILABLE);
        }
        data.validate()?;
    }
    Ok(())
}

pub(crate) fn snapshot() -> Result<(Vec<Page>, u64, String), Problem> {
    #[cfg(windows)]
    {
        let guard = crate::desktop::acquire(crate::catalog::Channel::Plugin)?;
        mapping::read(&crate::desktop::root()?, guard.selected.generation)
    }
    #[cfg(not(windows))]
    Err(UNAVAILABLE)
}

pub(crate) fn available(_generation: u64) -> bool {
    #[cfg(windows)]
    if let Ok(dir) = crate::desktop::root() {
        return mapping::available(&dir, _generation);
    }
    false
}

#[cfg(all(windows, feature = "desktop"))]
fn token() -> Result<String, Problem> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| crate::desktop::IO)?;
    Ok(format!("{:032x}", u128::from_le_bytes(bytes)))
}

#[cfg(all(windows, feature = "desktop"))]
pub(crate) use console::Console;

#[cfg(all(windows, feature = "desktop"))]
mod console {
    use super::{
        Problem,
        intake::{ReceiverTask, Summary},
        mapping,
    };
    use crate::{
        catalog::{Channel, Outcome},
        desktop::{self, BUSY, CHANGED, Mode},
    };
    use serde::{Deserialize, de::DeserializeOwned};
    use serde_json::{Value, json};
    use std::{fs::File, os::windows::io::OwnedHandle, path::PathBuf, sync::mpsc::TryRecvError};
    const INVALID: Problem = Problem {
        code: "invalid_args",
        message: "Refresh the desktop connection and confirm the selected action.",
    };

    enum Publication {
        Pending(Vec<u8>),
        Approved { _handle: OwnedHandle },
    }
    enum Phase {
        Pairing(ReceiverTask),
        Received(Summary, Publication),
    }
    struct Session {
        phase: Phase,
        dir: PathBuf,
        _owner: File,
        mode: desktop::Guard,
    }
    impl Drop for Session {
        fn drop(&mut self) {
            mapping::clear(&self.dir);
        }
    }

    #[derive(Default)]
    pub(crate) struct Console {
        session: Option<Session>,
        problem: Option<&'static str>,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Switch {
        mode: Mode,
        generation: u64,
        reviewed: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Version {
        generation: u64,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Allow {
        snapshot_id: String,
    }
    fn parse<T: DeserializeOwned>(v: Value) -> Result<T, Problem> {
        serde_json::from_value(v).map_err(|_| INVALID)
    }

    impl Session {
        fn approve(&mut self, expected: &str) -> Result<(), Problem> {
            let Phase::Received(summary, publication) = &mut self.phase else {
                return Err(CHANGED);
            };
            let Publication::Pending(bytes) = publication else {
                return Err(CHANGED);
            };
            if summary.id != expected {
                return Err(CHANGED);
            }
            // Publish the exact validated batch once, then keep only its summary
            // and the mapping handle in the console.
            let handle = mapping::publish(
                &self.dir,
                self.mode.selected.generation,
                summary.captured_at,
                &summary.id,
                bytes,
            )?;
            *publication = Publication::Approved { _handle: handle };
            Ok(())
        }
    }

    impl Console {
        fn refresh(&mut self) {
            let Some(s) = self.session.as_mut() else {
                return;
            };
            let Phase::Pairing(task) = &s.phase else {
                return;
            };
            match task.result.try_recv() {
                Ok((summary, bytes)) => {
                    s.phase = Phase::Received(summary, Publication::Pending(bytes));
                }
                Err(TryRecvError::Disconnected) => {
                    self.problem = Some("本次配对已结束，未能读取工程信息。请重新生成配对码。");
                    self.session = None;
                }
                Err(TryRecvError::Empty) => (),
            }
        }

        fn status(&mut self) -> Outcome {
            self.refresh();
            let sel = desktop::selection()?;
            let dir = desktop::root()?;
            let (unresolved, review_id) = desktop::pending(&dir, sel)?;
            let mut out = json!({"mode":sel.mode,"generation":sel.generation,"owner":self.session.is_some(),
                "unresolved":unresolved,"review_id":review_id, "problem":self.problem,"documents":[]});
            let phase = if sel.mode == Mode::Cli {
                "cli"
            } else if let Some(s) = &self.session {
                match &s.phase {
                    Phase::Pairing(task) => {
                        out["expires_at"] = json!(task.expires_at);
                        "pairing"
                    }
                    Phase::Received(batch, publication) => {
                        out["project"] = json!(batch.project);
                        out["documents"] = json!(batch.documents);
                        out["snapshot_id"] = json!(batch.id);
                        out["captured_at"] = json!(batch.captured_at);
                        out["component_count"] = json!(batch.component_count);
                        out["object_count"] = json!(batch.object_count);
                        match publication {
                            Publication::Pending(_) => "pending",
                            Publication::Approved { .. } => "ready",
                        }
                    }
                }
            } else {
                match desktop::lock(&dir, "owner.lock", false) {
                    Ok(_) => "idle",
                    Err(BUSY) => "other",
                    Err(e) => return Err(e),
                }
            };
            out["phase"] = json!(phase);
            Ok(out)
        }

        pub(crate) fn request(&mut self, op: &str, args: Value, confirmed: bool) -> Outcome {
            if op == "desktop_status" {
                return if !confirmed && args == json!({}) {
                    self.status()
                } else {
                    Err(INVALID)
                };
            }
            if !confirmed {
                return Err(INVALID);
            }
            self.refresh();
            let dir = desktop::root()?;
            match op {
                "desktop_switch" => {
                    let s: Switch = parse(args)?;
                    desktop::switch(&dir, s.mode, s.generation, s.reviewed)?;
                    self.problem = None;
                }
                "plugin_pair" => {
                    let v: Version = parse(args)?;
                    if self.session.is_some() {
                        return Err(BUSY);
                    }
                    let mode = desktop::acquire(Channel::Plugin)?;
                    if mode.selected.generation != v.generation {
                        return Err(CHANGED);
                    }
                    let owner = desktop::lock(&dir, "owner.lock", false)?;
                    mapping::clear(&dir);
                    let task = ReceiverTask::start()?;
                    let code = task.code.clone();
                    self.session = Some(Session {
                        phase: Phase::Pairing(task),
                        dir,
                        _owner: owner,
                        mode,
                    });
                    self.problem = None;
                    let mut out = self.status()?;
                    out["code"] = json!(code);
                    return Ok(out);
                }
                "plugin_allow" => {
                    let allow: Allow = parse(args)?;
                    let s = self.session.as_mut().ok_or(CHANGED)?;
                    s.approve(&allow.snapshot_id)?;
                }
                "plugin_cancel" | "plugin_disconnect" => {
                    let v: Version = parse(args)?;
                    let s = self.session.as_mut().ok_or(CHANGED)?;
                    if s.mode.selected.generation != v.generation {
                        return Err(CHANGED);
                    }
                    if op == "plugin_cancel"
                        && matches!(s.phase, Phase::Received(_, Publication::Approved { .. }))
                    {
                        return Err(CHANGED);
                    }
                    self.session = None;
                    self.problem = None;
                }
                _ => return Err(INVALID),
            }
            self.status()
        }
    }
}
