//! The editor can only deliver a bounded snapshot. No outbound editor RPC.
use crate::{catalog::Problem, plugin_review::Snapshot};

#[cfg(all(windows, feature = "desktop"))]
mod intake;
#[cfg(windows)]
mod mapping;

const UNAVAILABLE: Problem = Problem {
    code: "snapshot_unavailable",
    message: "No authorized snapshot in this Windows session. Check Desktop Connection in the owning console.",
};

pub(crate) fn snapshot() -> Result<(Snapshot, u64, String), Problem> {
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
    use super::{Problem, Snapshot, intake::ReceiverTask, mapping, token};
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

    struct Received {
        data: Snapshot,
        at: u64,
        id: String,
        published: Option<OwnedHandle>,
    }
    struct Session {
        intake: Option<ReceiverTask>,
        received: Option<Received>,
        dir: PathBuf,
        _owner: File,
        mode: desktop::Guard,
    }
    impl Drop for Session {
        fn drop(&mut self) {
            self.intake.take();
            mapping::clear(&self.dir);
            self.received.take();
        }
    }

    #[derive(Default)]
    pub(crate) struct Console {
        session: Option<Session>,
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

    impl Console {
        fn refresh(&mut self) -> Result<(), Problem> {
            if let Some(s) = self.session.as_mut()
                && let Some(task) = s.intake.as_ref()
            {
                match task.result.try_recv() {
                    Ok((data, at)) => {
                        s.received = Some(Received {
                            data,
                            at,
                            id: token()?,
                            published: None,
                        });
                        s.intake.take();
                    }
                    Err(TryRecvError::Disconnected) => self.session = None,
                    Err(TryRecvError::Empty) => {}
                }
            }
            Ok(())
        }

        fn status(&mut self) -> Outcome {
            self.refresh()?;
            let sel = desktop::selection()?;
            let dir = desktop::root()?;
            let (unresolved, review_id) = desktop::pending(&dir, sel)?;
            let mut out = json!({"mode":sel.mode,"generation":sel.generation,"owner":self.session.is_some(),
                "unresolved":unresolved,"review_id":review_id});
            let phase = if sel.mode == Mode::Cli {
                "cli"
            } else if let Some(s) = &self.session {
                if let Some(r) = &s.received {
                    out["project"] = json!(r.data.project);
                    out["document"] = json!(r.data.document);
                    out["component_count"] = json!(r.data.components.len());
                    out["captured_at"] = json!(r.at);
                    out["snapshot_id"] = json!(r.id);
                    if r.published.is_some() {
                        "ready"
                    } else {
                        "pending"
                    }
                } else {
                    out["expires_at"] = json!(s.intake.as_ref().ok_or(CHANGED)?.expires_at);
                    "pairing"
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
            self.refresh()?;
            let dir = desktop::root()?;
            match op {
                "desktop_switch" => {
                    let s: Switch = parse(args)?;
                    desktop::switch(&dir, s.mode, s.generation, s.reviewed)?;
                }
                "plugin_pair" => {
                    let v: Version = parse(args)?;
                    let mode = desktop::acquire(Channel::Plugin)?;
                    if mode.selected.generation != v.generation {
                        return Err(CHANGED);
                    }
                    let owner = desktop::lock(&dir, "owner.lock", false)?;
                    mapping::clear(&dir);
                    let task = ReceiverTask::start()?;
                    let code = task.code.clone();
                    self.session = Some(Session {
                        intake: Some(task),
                        received: None,
                        dir,
                        _owner: owner,
                        mode,
                    });
                    let mut out = self.status()?;
                    out["code"] = json!(code);
                    return Ok(out);
                }
                "plugin_allow" => {
                    let allow: Allow = parse(args)?;
                    let s = self.session.as_mut().ok_or(CHANGED)?;
                    let r = s.received.as_mut().ok_or(CHANGED)?;
                    if r.published.is_some() || r.id != allow.snapshot_id {
                        return Err(CHANGED);
                    }
                    r.published = Some(mapping::publish(
                        &dir,
                        s.mode.selected.generation,
                        r.at,
                        &r.id,
                        &r.data,
                    )?);
                }
                "plugin_disconnect" => {
                    let v: Version = parse(args)?;
                    if self
                        .session
                        .as_ref()
                        .is_none_or(|s| s.mode.selected.generation != v.generation)
                    {
                        return Err(CHANGED);
                    }
                    self.session = None;
                }
                _ => return Err(INVALID),
            }
            self.status()
        }
    }
}
