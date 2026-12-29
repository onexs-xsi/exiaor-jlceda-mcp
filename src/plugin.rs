//! Live read-only extension connection. Authorization does not issue EDA requests.
use crate::catalog::{Outcome, Problem};
use serde_json::Value;

#[cfg(all(windows, feature = "desktop"))]
mod bridge;
#[cfg(all(windows, feature = "desktop"))]
mod http;
#[cfg(windows)]
mod mapping;
#[cfg(windows)]
mod rpc;

#[cfg(windows)]
const MAX: usize = 64 * 1024 * 1024;
const UNAVAILABLE: Problem = Problem {
    code: "plugin_unavailable",
    message: "Connect the read-only extension and grant access in the desktop console first.",
};

pub(crate) fn request(_payload: Value, _expected_session: Option<&str>) -> Outcome {
    #[cfg(windows)]
    {
        let guard = crate::desktop::acquire(crate::catalog::Channel::Plugin)?;
        let dir = crate::desktop::root()?;
        let generation = guard.selected.generation;
        let (port, key) = mapping::read(&dir, generation)?;
        let result = rpc::call(port, &key, _payload, _expected_session)?;
        if mapping::read(&dir, generation)? != (port, key) {
            return Err(UNAVAILABLE);
        }
        Ok(result)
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
        bridge::{Bridge, Status},
        mapping,
    };
    use crate::{
        catalog::{Channel, Outcome},
        desktop::{self, BUSY, CHANGED, Mode},
    };
    use serde::{Deserialize, de::DeserializeOwned};
    use serde_json::{Value, json};
    use std::{fs::File, path::PathBuf};
    const INVALID: Problem = Problem {
        code: "invalid_args",
        message: "Refresh the desktop connection and confirm the selected action.",
    };

    struct Session {
        bridge: Bridge,
        dir: PathBuf,
        _owner: File,
        mode: desktop::Guard,
    }
    impl Drop for Session {
        fn drop(&mut self) {
            self.bridge.close();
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
        session_id: String,
    }
    fn parse<T: DeserializeOwned>(v: Value) -> Result<T, Problem> {
        serde_json::from_value(v).map_err(|_| INVALID)
    }

    impl Console {
        fn refresh(&mut self) {
            if let Some(session) = &self.session
                && let Status::Closed(reason) = session.bridge.status()
            {
                self.problem = reason;
                self.session = None;
            }
        }

        fn status(&mut self) -> Outcome {
            self.refresh();
            let sel = desktop::selection()?;
            let dir = desktop::root()?;
            let (unresolved, review_id) = desktop::pending(&dir, sel)?;
            let mut out = json!({"mode":sel.mode,"generation":sel.generation,"owner":self.session.is_some(),
                "unresolved":unresolved,"review_id":review_id, "problem":self.problem});
            let phase = if sel.mode == Mode::Cli {
                "cli"
            } else if let Some(s) = &self.session {
                match s.bridge.status() {
                    Status::Pairing { update_reader } => {
                        if update_reader {
                            out["problem"] = json!(
                                "扩展与中控台不匹配。请在 EDA 扩展管理器中重新导入本次更新附带的 .eext 文件，再配对。"
                            );
                        }
                        out["expires_at"] = json!(s.bridge.expires_at);
                        "pairing"
                    }
                    Status::Connected {
                        project,
                        id,
                        approved,
                    } => {
                        out["project"] = json!(project);
                        out["session_id"] = json!(id);
                        if approved { "ready" } else { "pending" }
                    }
                    Status::Closed(_) => return Err(CHANGED),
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
                    let bridge = Bridge::start()?;
                    let code = bridge.code.clone();
                    self.session = Some(Session {
                        bridge,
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
                    s.bridge
                        .approve(&dir, s.mode.selected.generation, &allow.session_id)?;
                }
                "plugin_cancel" | "plugin_disconnect" => {
                    let v: Version = parse(args)?;
                    let s = self.session.as_mut().ok_or(CHANGED)?;
                    if s.mode.selected.generation != v.generation {
                        return Err(CHANGED);
                    }
                    if op == "plugin_cancel"
                        && matches!(s.bridge.status(), Status::Connected { approved: true, .. })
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
