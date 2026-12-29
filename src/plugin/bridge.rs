//! A single live session, with at most one outstanding read. Polling never
//! calls the editor by itself. Results go directly to the waiting caller.
use super::{Problem, UNAVAILABLE, http, mapping, rpc, token};
use crate::{
    catalog::Outcome,
    desktop::{CHANGED, IO},
    plugin_review::Project,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::Write,
    net::{Ipv4Addr, TcpListener, TcpStream},
    os::windows::io::OwnedHandle,
    path::Path,
    sync::{
        Arc, Condvar, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

const LIFE: Duration = Duration::from_secs(300);
const HEARTBEAT: Duration = Duration::from_secs(20);
const WAIT: Duration = Duration::from_millis(950);

pub(super) enum Status {
    Pairing {
        update_reader: bool,
    },
    Connected {
        project: Project,
        id: String,
        approved: bool,
    },
    Closed(Option<&'static str>),
}

struct Client {
    project: Project,
    id: String,
    token: String,
    access: Option<OwnedHandle>,
}

struct Job {
    id: String,
    request: Option<Value>,
    reply: mpsc::Sender<Outcome>,
    deadline: Instant,
}

enum Handshake {
    Waiting,
    Incompatible,
    Verified,
}

struct State {
    code: String,
    handshake: Handshake,
    until: Instant,
    client: Option<Client>,
    job: Option<Job>,
    reason: Option<&'static str>,
}

struct Shared {
    state: Mutex<State>,
    changed: Condvar,
    stop: AtomicBool,
}

pub(super) struct Bridge {
    pub code: String,
    pub expires_at: u64,
    shared: Arc<Shared>,
}

fn listener() -> Result<(TcpListener, u16), Problem> {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| IO)?;
    listener.set_nonblocking(true).map_err(|_| IO)?;
    let port = listener.local_addr().map_err(|_| IO)?.port();
    Ok((listener, port))
}

fn accept(listener: &TcpListener, shared: &Shared, mut serve: impl FnMut(TcpStream)) {
    while !shared.stop.load(Ordering::Acquire) {
        match listener.accept() {
            Ok((stream, peer)) if peer.ip().is_loopback() => {
                let timeout = Some(Duration::from_secs(2));
                if stream.set_nonblocking(false).is_ok()
                    && stream.set_read_timeout(timeout).is_ok()
                    && stream.set_write_timeout(timeout).is_ok()
                {
                    serve(stream);
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(25))
            }
            _ => {
                shared.close(&mut shared.lock(), Some("本机连接已中断。请重新配对。"));
                break;
            }
        }
        shared.expire(&mut shared.lock());
    }
}

impl Bridge {
    pub fn start() -> Result<Self, Problem> {
        let (http, port) = listener()?;
        let code = token()?;
        let expires_at = crate::edit::epoch()? + LIFE.as_secs();
        let shared = Arc::new(Shared {
            state: Mutex::new(State {
                code: code.clone(),
                handshake: Handshake::Waiting,
                until: Instant::now() + LIFE,
                client: None,
                job: None,
                reason: None,
            }),
            stop: AtomicBool::new(false),
            changed: Condvar::new(),
        });
        let worker = shared.clone();
        thread::Builder::new()
            .name("extension-bridge".into())
            .spawn(move || {
                accept(&http, &worker, |stream| worker.receive(stream, port));
            })
            .map_err(|_| IO)?;
        Ok(Self {
            code: format!("{port}-{code}"),
            expires_at,
            shared,
        })
    }

    pub fn approve(&self, dir: &Path, generation: u64, expected: &str) -> Result<(), Problem> {
        let mut state = self.shared.lock();
        if self.shared.expire(&mut state) {
            return Err(CHANGED);
        }
        let client = state.client.as_mut().ok_or(CHANGED)?;
        if client.id != expected || client.access.is_some() {
            return Err(CHANGED);
        }
        let (local, port) = listener()?;
        let key = token()?;
        let access = mapping::publish(dir, generation, port, &key)?;
        let worker = self.shared.clone();
        thread::Builder::new()
            .name("plugin-rpc".into())
            .spawn(move || {
                let mut current: Option<thread::JoinHandle<()>> = None;
                accept(&local, &worker, |stream| {
                    if current.as_ref().is_some_and(|h| !h.is_finished()) {
                        let _ =
                            rpc::serve(stream, key.as_bytes(), |_, _| Err(crate::desktop::BUSY));
                        return;
                    }
                    let shared = worker.clone();
                    let key = key.clone();
                    current = thread::Builder::new()
                        .name("plugin-read".into())
                        .spawn(move || {
                            let _ = rpc::serve(stream, key.as_bytes(), |request, expected| {
                                shared.query(request, expected)
                            });
                        })
                        .ok();
                });
            })
            .map_err(|_| IO)?;
        client.access = Some(access);
        Ok(())
    }

    pub fn status(&self) -> Status {
        let mut state = self.shared.lock();
        if self.shared.expire(&mut state) {
            return Status::Closed(state.reason);
        }
        match &state.client {
            Some(c) => Status::Connected {
                project: c.project.clone(),
                id: c.id.clone(),
                approved: c.access.is_some(),
            },
            None => Status::Pairing {
                update_reader: matches!(state.handshake, Handshake::Incompatible),
            },
        }
    }

    pub fn close(&self) {
        self.shared.close(&mut self.shared.lock(), None);
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    prefix: String,
    scope: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Connect {
    code: String,
    project: Project,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Poll {
    token: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Progress {
    token: String,
    id: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    token: String,
    id: String,
    data: Option<Value>,
    error: Option<String>,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn close(&self, state: &mut State, reason: Option<&'static str>) {
        if !self.stop.swap(true, Ordering::AcqRel) {
            state.client = None;
            state.job = None;
            state.reason = reason;
            self.changed.notify_all();
        }
    }

    fn expire(&self, state: &mut State) -> bool {
        if Instant::now() >= state.until {
            let msg = if state.client.is_some() {
                "扩展连接已超时，请重新配对。"
            } else {
                "配对码已过期，请重新生成。"
            };
            self.close(state, Some(msg));
        }
        self.stop.load(Ordering::Acquire)
    }

    fn query(&self, request: Value, expected: Option<&str>) -> Outcome {
        let mut state = self.lock();
        if self.expire(&mut state) {
            return Err(UNAVAILABLE);
        }
        let client = state
            .client
            .as_ref()
            .filter(|c| c.access.is_some())
            .ok_or(UNAVAILABLE)?;
        if expected.is_some_and(|s| s != client.id) {
            return Err(rpc::problem("stale_session"));
        }
        if !valid_request(&request) {
            return Err(rpc::problem("invalid_args"));
        }
        let (tx, rx) = mpsc::channel();
        let id = token()?;
        let deadline = Instant::now() + rpc::TIMEOUT;
        state.job = Some(Job {
            id,
            request: Some(request),
            reply: tx,
            deadline,
        });
        self.changed.notify_all();
        drop(state);
        match rx.recv_timeout(rpc::TIMEOUT) {
            Ok(result) => result,
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(UNAVAILABLE),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                self.close(&mut self.lock(), Some("查询超时，请重新连接扩展。"));
                Err(rpc::problem("plugin_timeout"))
            }
        }
    }

    fn receive(&self, mut stream: TcpStream, port: u16) {
        let awaiting = self
            .lock()
            .job
            .as_ref()
            .is_some_and(|j| j.request.is_none());
        let result = match http::request(&mut stream, port, &self.stop, awaiting) {
            Some(http::Request::Preflight) => {
                let _=stream.write_all(b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: content-type\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
                return;
            }
            Some(http::Request::Post(path, body)) => self.handle(&path, &body),
            None => None,
        };
        match result {
            Some(reply) => http::response(&mut stream, "200 OK", &reply.to_string()),
            None => http::response(&mut stream, "400 Bad Request", r#"{"ok":false}"#),
        }
    }

    fn handle(&self, path: &str, body: &[u8]) -> Option<Value> {
        // Decode potentially large replies without holding the lifecycle lock.
        if path == "/reply" {
            let reply: Reply = serde_json::from_slice(body).ok()?;
            return self.reply(reply);
        }
        let mut state = self.lock();
        if self.expire(&mut state) {
            return None;
        }
        match path {
            "/pair" if state.client.is_none() => {
                let pair: Pair = serde_json::from_slice(body).ok()?;
                if pair.prefix != state.code[..16] {
                    return None;
                }
                if pair.scope.as_deref() != Some("live") {
                    // An outdated extension cannot receive the proof or read a project.
                    state.handshake = Handshake::Incompatible;
                    return None;
                }
                state.handshake = Handshake::Verified;
                Some(json!({"proof":&state.code[16..],"scope":"live"}))
            }
            "/connect"
                if matches!(state.handshake, Handshake::Verified) && state.client.is_none() =>
            {
                let connect: Connect = serde_json::from_slice(body).ok()?;
                if connect.code != state.code || !connect.project.valid() {
                    return None;
                }
                let secret = token().ok()?;
                state.client = Some(Client {
                    project: connect.project,
                    id: token().ok()?,
                    token: secret.clone(),
                    access: None,
                });
                state.code.clear();
                state.until = Instant::now() + HEARTBEAT;
                Some(json!({"ok":true,"token":secret}))
            }
            "/continue" => {
                let progress: Progress = serde_json::from_slice(body).ok()?;
                let job = state.job.as_ref()?;
                (state.client.as_ref()?.token == progress.token
                    && job.request.is_none()
                    && job.id == progress.id
                    && Instant::now() < job.deadline)
                    .then(|| json!({"ok":true}))
            }
            "/poll" | "/disconnect" => {
                let poll: Poll = serde_json::from_slice(body).ok()?;
                if state.client.as_ref()?.token != poll.token {
                    return None;
                }
                if path == "/disconnect" {
                    self.close(&mut state, None);
                    return Some(json!({"ok":true}));
                }
                if state.job.is_none() {
                    state = self.changed.wait_timeout(state, WAIT).ok()?.0;
                }
                if self.expire(&mut state) {
                    return None;
                }
                if let Some(job) = &mut state.job {
                    let request = job.request.take()?;
                    let ms = job
                        .deadline
                        .saturating_duration_since(Instant::now())
                        .as_millis();
                    let result =
                        json!({"ok":true,"job":{"id":job.id,"request":request,"timeout_ms":ms}});
                    state.until = job.deadline + Duration::from_secs(1);
                    Some(result)
                } else {
                    state.until = Instant::now() + HEARTBEAT;
                    Some(json!({"ok":true,"job":null}))
                }
            }
            _ => None,
        }
    }

    fn reply(&self, reply: Reply) -> Option<Value> {
        let mut state = self.lock();
        if self.expire(&mut state) {
            return None;
        }
        let client = state.client.as_ref()?;
        let job = state.job.as_ref()?;
        if client.token != reply.token
            || client.access.is_none()
            || job.id != reply.id
            || job.request.is_some()
            || Instant::now() >= job.deadline
        {
            return None;
        }
        let result = match (reply.data, reply.error) {
            (Some(mut data), None) => {
                if data["project"]["id"] != client.project.id
                    || data["project"]["name"] != client.project.name
                {
                    Err(rpc::problem("project_changed"))
                } else {
                    data["session_id"] = json!(client.id);
                    Ok(data)
                }
            }
            (None, Some(code)) => Err(rpc::problem(&code)),
            _ => return None,
        };
        let changed = matches!(&result, Err(e) if e.code=="project_changed");
        let job = state.job.take()?;
        state.until = Instant::now() + HEARTBEAT;
        let _ = job.reply.send(result);
        if changed {
            self.close(&mut state, Some("当前工程已变化，请在目标工程中重新连接。"));
        }
        Some(json!({"ok":true}))
    }
}

// Never forward arbitrary API names, code or extra parameters to the editor.
fn valid_request(request: &Value) -> bool {
    let Some(args) = request.as_object() else {
        return false;
    };
    let op = request["op"].as_str().unwrap_or_default();
    match op {
        "project" | "documents" => return args.len() == 1,
        "search" => {
            if request["query"]
                .as_str()
                .is_none_or(|v| v.trim().is_empty())
                || !request["exact"].is_boolean()
                || serde_json::from_value::<crate::plugin_review::Field>(request["field"].clone())
                    .is_err()
            {
                return false;
            }
        }
        "overview" | "assess" | "bom" | "nets" | "compare" => (),
        _ => return false,
    }
    let scope = request["scope"].as_str().unwrap_or_default();
    if !matches!(scope, "active" | "document" | "project")
        || (op == "compare" && scope != "project")
        || (scope == "document") != args.contains_key("document_id")
    {
        return false;
    }
    args.iter().all(|(key, v)| match key.as_str() {
        "op" | "scope" => true,
        "document_id" => v.is_string(),
        "pcb_id" => op == "compare" && v.is_string(),
        "query" | "field" => op == "search" && v.is_string(),
        "exact" => op == "search" && v.is_boolean(),
        _ => false,
    })
}
