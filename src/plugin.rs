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

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Page {
    pub data: Snapshot,
    pub captured_at: u64,
}

#[cfg(windows)]
const MAX_PAGES: usize = 8;

#[cfg(windows)]
fn check_append(pages: &[Page], data: &Snapshot) -> Result<(), Problem> {
    if pages.len() >= MAX_PAGES {
        return Err(Problem {
            code: "snapshot_limit",
            message: "已授权 8 张图纸。如需更换范围，请先断开再重新采集。",
        });
    }
    if let Some(first) = pages.first()
        && (first.data.project.id != data.project.id
            || first.data.project.name != data.project.name)
    {
        return Err(Problem {
            code: "project_mismatch",
            message: "工程标识或名称不一致，已拒绝追加。原有授权保持不变。",
        });
    }
    if pages.iter().any(|p| p.data.document.id == data.document.id) {
        return Err(Problem {
            code: "duplicate_document",
            message: "此图纸已授权，未覆盖现有快照。如需更新，请先断开再重新采集。",
        });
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
    use super::{Page, Problem, check_append, intake::ReceiverTask, mapping, token};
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
        page: Page,
        id: String,
        length: usize,
    }
    struct Grant {
        id: String,
        _handle: OwnedHandle,
        pages: Vec<Page>,
        length: usize,
    }
    struct Session {
        intake: Option<ReceiverTask>,
        pending: Option<Received>,
        grant: Option<Grant>,
        dir: PathBuf,
        _owner: File,
        mode: desktop::Guard,
    }
    impl Drop for Session {
        fn drop(&mut self) {
            self.intake.take();
            mapping::clear(&self.dir);
            self.grant.take();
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
    struct Pair {
        generation: u64,
        append_to: Option<String>,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Allow {
        snapshot_id: String,
    }
    fn parse<T: DeserializeOwned>(v: Value) -> Result<T, Problem> {
        serde_json::from_value(v).map_err(|_| INVALID)
    }

    fn summary(page: &Page) -> Value {
        let data = &page.data;
        json!({"id":data.document.id,"name":data.document.name,"kind":data.document.kind,
            "captured_at":page.captured_at, "component_count":data.components.len(),
            "object_count":data.objects.as_ref().map(Vec::len),
            "component_check":data.component_check, "unavailable":data.unavailable})
    }

    impl Session {
        fn receive(&mut self, page: Page) -> Result<(), Problem> {
            let mut length = serde_json::to_vec(&page).map_err(|_| desktop::IO)?.len();
            if let Some(g) = &self.grant {
                check_append(&g.pages, &page.data)?;
                length += g.length + 1; // comma
            } else {
                length += 2; // brackets
            }
            if length > mapping::MAX {
                return Err(Problem {
                    code: "snapshot_limit",
                    message: "追加后快照超过 16 MiB，已拒绝本次采集。请缩小授权范围。",
                });
            }
            self.pending = Some(Received {
                page,
                id: token()?,
                length,
            });
            Ok(())
        }

        fn approve(&mut self, expected: &str) -> Result<(), Problem> {
            let r = self
                .pending
                .as_ref()
                .filter(|r| r.id == expected)
                .ok_or(CHANGED)?;
            let pages: Vec<_> = self
                .grant
                .iter()
                .flat_map(|g| &g.pages)
                .chain([&r.page])
                .collect();
            // Keep the previous mapping readable until the replacement descriptor
            // is committed. A failed publication leaves both consent states intact.
            let handle = mapping::publish(
                &self.dir,
                self.mode.selected.generation,
                r.page.captured_at,
                &r.id,
                &pages,
            )?;
            let r = self.pending.take().ok_or(CHANGED)?;
            let mut pages = self.grant.take().map(|g| g.pages).unwrap_or_default();
            pages.push(r.page);
            self.grant = Some(Grant {
                id: r.id,
                _handle: handle,
                pages,
                length: r.length,
            });
            Ok(())
        }
    }

    impl Console {
        fn refresh(&mut self) {
            let Some(s) = self.session.as_mut() else {
                return;
            };
            let Some(task) = s.intake.as_ref() else {
                return;
            };
            let result = match task.result.try_recv() {
                Ok((data, captured_at)) => s.receive(Page { data, captured_at }),
                Err(TryRecvError::Disconnected) => Err(Problem {
                    code: "pairing_stopped",
                    message: "本次配对已结束，未收到有效快照。请重新生成配对码。",
                }),
                Err(TryRecvError::Empty) => return,
            };
            s.intake.take();
            if let Err(e) = result {
                self.problem = Some(e.message);
                if s.grant.is_none() {
                    self.session = None;
                }
            }
        }

        fn status(&mut self) -> Outcome {
            self.refresh();
            let sel = desktop::selection()?;
            let dir = desktop::root()?;
            let (unresolved, review_id) = desktop::pending(&dir, sel)?;
            let mut out = json!({"mode":sel.mode,"generation":sel.generation,"owner":self.session.is_some(),
                "unresolved":unresolved,"review_id":review_id, "problem":self.problem,"documents":[],"approved_id":null});
            let phase = if sel.mode == Mode::Cli {
                "cli"
            } else if let Some(s) = &self.session {
                if let Some(g) = &s.grant {
                    out["documents"] = json!(g.pages.iter().map(summary).collect::<Vec<_>>());
                    out["approved_id"] = json!(g.id);
                    out["project"] = json!(g.pages[0].data.project);
                }
                if let Some(task) = &s.intake {
                    out["expires_at"] = json!(task.expires_at);
                    "pairing"
                } else {
                    let (page, id, phase) = if let Some(r) = &s.pending {
                        (&r.page, &r.id, "pending")
                    } else {
                        let g = s.grant.as_ref().ok_or(CHANGED)?;
                        (g.pages.last().ok_or(CHANGED)?, &g.id, "ready")
                    };
                    out["project"] = json!(page.data.project);
                    out["document"] = json!(page.data.document);
                    out["snapshot_id"] = json!(id);
                    let fields = summary(page);
                    for key in [
                        "component_count",
                        "captured_at",
                        "object_count",
                        "component_check",
                        "unavailable",
                    ] {
                        out[key] = fields[key].clone();
                    }
                    phase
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
                    let v: Pair = parse(args)?;
                    let code;
                    if let Some(id) = v.append_to {
                        let s = self.session.as_mut().ok_or(CHANGED)?;
                        let g = s.grant.as_ref().ok_or(CHANGED)?;
                        if v.generation != s.mode.selected.generation
                            || g.id != id
                            || s.intake.is_some()
                            || s.pending.is_some()
                        {
                            return Err(CHANGED);
                        }
                        if g.pages.len() >= super::MAX_PAGES {
                            return Err(Problem {
                                code: "snapshot_limit",
                                message: "已授权 8 张图纸。如需更换范围，请先断开再重新采集。",
                            });
                        }
                        let task = ReceiverTask::start()?;
                        code = task.code.clone();
                        s.intake = Some(task);
                    } else {
                        let mode = desktop::acquire(Channel::Plugin)?;
                        if mode.selected.generation != v.generation {
                            return Err(CHANGED);
                        }
                        let owner = desktop::lock(&dir, "owner.lock", false)?;
                        mapping::clear(&dir);
                        let task = ReceiverTask::start()?;
                        code = task.code.clone();
                        self.session = Some(Session {
                            intake: Some(task),
                            pending: None,
                            grant: None,
                            dir,
                            _owner: owner,
                            mode,
                        });
                    }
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
                    if op == "plugin_cancel" {
                        if s.intake.is_none() && s.pending.is_none() {
                            return Err(CHANGED);
                        }
                        s.intake.take();
                        s.pending.take();
                    }
                    if op == "plugin_disconnect" || s.grant.is_none() {
                        self.session = None;
                    }
                    self.problem = None;
                }
                _ => return Err(INVALID),
            }
            self.status()
        }
    }
}
