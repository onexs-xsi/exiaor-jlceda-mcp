//! Short-lived, one-shot loopback intake. No GET, proxying, RPC, project
//! downloads or long-running connection to the editor.
use super::{Problem, Snapshot};
use crate::desktop::IO;
use serde::Deserialize;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

pub(super) struct ReceiverTask {
    pub code: String,
    pub expires_at: u64,
    pub result: Receiver<(Snapshot, u64)>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl Drop for ReceiverTask {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

const MAX_BODY: usize = 4 * 1024 * 1024;
const LIFE: Duration = Duration::from_secs(300);
const POLL: Duration = Duration::from_millis(40);

fn response(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    prefix: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Upload {
    code: String,
    snapshot: Snapshot,
}

fn request(stream: &mut TcpStream, port: u16, stop: &AtomicBool) -> Option<(bool, Vec<u8>)> {
    let started = Instant::now();
    let mut data = BufReader::new(stream);
    let mut header = Vec::new();
    loop {
        if stop.load(Ordering::Acquire) || started.elapsed() > Duration::from_secs(3) {
            return None;
        }
        let n = (&mut data)
            .take((8192 - header.len()) as u64)
            .read_until(b'\n', &mut header)
            .ok()?;
        if n == 0 {
            return None;
        }
        if header.ends_with(b"\r\n\r\n") {
            break;
        }
    }
    let mut lines = std::str::from_utf8(&header).ok()?.split("\r\n");
    let pair = match lines.next()? {
        "POST /pair HTTP/1.1" => true,
        "POST /snapshot HTTP/1.1" => false,
        _ => return None,
    };
    let mut host = None;
    let mut length = None;
    let mut content = None;
    for line in lines.take_while(|s| !s.is_empty()) {
        let (key, v) = line.split_once(':')?;
        let value = v.trim();
        match key.to_ascii_lowercase().as_str() {
            "host" if host.replace(value).is_some() => return None,
            "content-length" => {
                if length.is_some() || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                length = Some(value.parse::<usize>().ok()?);
            }
            "content-type" if content.replace(value).is_some() => return None,
            "transfer-encoding" | "content-encoding" => return None,
            _ => {}
        }
    }
    if host? != format!("127.0.0.1:{port}")
        || !content?
            .split(';')
            .next()?
            .trim()
            .eq_ignore_ascii_case("text/plain")
    {
        return None;
    }
    let len = length?;
    if len == 0 || len > if pair { 128 } else { MAX_BODY } {
        return None;
    }
    let mut body = vec![0; len];
    let mut n = 0;
    while n < len {
        if stop.load(Ordering::Acquire) || started.elapsed() > Duration::from_secs(6) {
            return None;
        }
        let count = data.read(&mut body[n..]).ok()?;
        if count == 0 {
            return None;
        }
        n += count;
    }
    Some((pair, body))
}

impl ReceiverTask {
    pub fn start() -> Result<Self, Problem> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| IO)?;
        listener.set_nonblocking(true).map_err(|_| IO)?;
        let port = listener.local_addr().map_err(|_| IO)?.port();
        let secret = super::token()?;
        let code = format!("{port}-{secret}");
        let (tx, result) = mpsc::channel();
        let stop = Arc::new(AtomicBool::new(false));
        let cancel = stop.clone();
        let expires_at = crate::edit::epoch()? + LIFE.as_secs();
        let worker = thread::Builder::new()
            .name("snapshot-intake".into())
            .spawn(move || {
                let until = Instant::now() + LIFE;
                let alive = || !cancel.load(Ordering::Acquire) && Instant::now() < until;
                let mut paired = false;
                let mut failures = 0;
                while alive() && failures < 8 {
                    let mut socket = match listener.accept() {
                        Ok((s, peer)) if peer.ip().is_loopback() => s,
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(POLL);
                            continue;
                        }
                        _ => break,
                    };
                    let limit = Some(Duration::from_millis(500));
                    if socket.set_nonblocking(false).is_err()
                        || socket.set_read_timeout(limit).is_err()
                        || socket.set_write_timeout(limit).is_err()
                    {
                        break;
                    }
                    match request(&mut socket, port, &cancel) {
                        Some((true, b))
                            if !paired
                                && alive()
                                && serde_json::from_slice::<Pair>(&b)
                                    .is_ok_and(|p| p.prefix == secret[..16]) =>
                        {
                            paired = true;
                            response(
                                &mut socket,
                                "200 OK",
                                &format!(
                                    r#"{{"proof":"{}","expires_at":{expires_at}}}"#,
                                    &secret[16..]
                                ),
                            );
                            continue;
                        }
                        Some((false, b)) if paired && alive() => {
                            if let Ok(upload) = serde_json::from_slice::<Upload>(&b)
                                && upload.code == secret
                                && upload.snapshot.validate().is_ok()
                                && let Ok(now) = crate::edit::epoch()
                                && now < expires_at
                                && alive()
                                && tx.send((upload.snapshot, now)).is_ok()
                            {
                                response(&mut socket, "200 OK", r#"{"ok":true}"#);
                                break;
                            }
                        }
                        _ => {}
                    }
                    failures += 1;
                    response(&mut socket, "400 Bad Request", r#"{"ok":false}"#);
                }
            })
            .map_err(|_| IO)?;
        Ok(Self {
            code,
            expires_at,
            result,
            stop,
            worker: Some(worker),
        })
    }
}
