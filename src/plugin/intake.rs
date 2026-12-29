//! Short-lived, one-shot loopback intake. No GET, proxying, RPC, project
//! downloads or long-running connection to the editor.
use super::{Page, Problem, Snapshot, mapping, token, validate_project};
use crate::{desktop::IO, plugin_review::Project};
use serde::Deserialize;
use serde_json::{Value, json};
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

pub(super) struct Summary {
    pub id: String,
    pub captured_at: u64,
    pub project: Project,
    pub documents: Vec<Value>,
    pub component_count: usize,
    pub object_count: Option<usize>,
}

pub(super) struct ReceiverTask {
    pub code: String,
    pub expires_at: u64,
    pub result: Receiver<(Summary, Vec<u8>)>,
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
    snapshots: Vec<Snapshot>,
}

// Prepare one batch on the listener thread. No mapping is created until
// the console user approves the document list with this exact snapshot ID.
fn prepare(upload: Upload, captured_at: u64) -> Result<(Summary, Vec<u8>), Problem> {
    let pages: Vec<_> = upload
        .snapshots
        .into_iter()
        .map(|data| Page { data, captured_at })
        .collect();
    validate_project(&pages, captured_at)?;
    let bytes = serde_json::to_vec(&pages).map_err(|_| IO)?;
    if bytes.len() > mapping::MAX {
        return Err(Problem {
            code: "snapshot_limit",
            message: "本次工程信息超过 64 MiB，读取已停止，未保留部分图纸。",
        });
    }
    let mut summary = Summary {
        id: token()?,
        captured_at,
        project: pages[0].data.project.clone(),
        documents: Vec::with_capacity(pages.len()),
        component_count: 0,
        object_count: Some(0),
    };
    for page in &pages {
        let data = &page.data;
        let objects = data.objects.as_ref().map(Vec::len);
        summary.component_count += data.components.len();
        summary.object_count = summary.object_count.zip(objects).map(|(sum, n)| sum + n);
        summary.documents.push(json!({
            "id":data.document.id, "name":data.document.name, "kind":data.document.kind,
            "captured_at":captured_at, "component_count":data.components.len(),
            "object_count":objects, "component_check":data.component_check, "unavailable":data.unavailable
        }));
    }
    Ok((summary, bytes))
}

enum Request {
    Preflight,
    Pair(Vec<u8>),
    Snapshot(Vec<u8>),
}

// Check the same deadline at each socket read, including partial lines,
// chunk delimiters and the last empty trailer line.
struct Timed<'a, R> {
    inner: R,
    stop: &'a AtomicBool,
    deadline: Instant,
}

impl<R: Read> Read for Timed<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.stop.load(Ordering::Acquire) || Instant::now() >= self.deadline {
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        self.inner.read(buf)
    }
}

// V3 streams the UTF-8 request as HTTP/1.1 chunks. Decode bytes first:
// a character can straddle a chunk boundary. No extensions or trailers.
fn chunked_body(data: &mut impl BufRead, limit: usize) -> Option<Vec<u8>> {
    let mut line = Vec::with_capacity(18);
    let mut body = Vec::new();
    loop {
        line.clear();
        (&mut *data).take(18).read_until(b'\n', &mut line).ok()?;
        let digits = line.strip_suffix(b"\r\n")?;
        if digits.is_empty() || !digits.iter().all(u8::is_ascii_hexdigit) {
            return None;
        }
        let size = usize::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()?;
        let start = body.len();
        if size > limit - start {
            return None;
        }
        body.resize(start + size, 0);
        data.read_exact(&mut body[start..]).ok()?;
        let mut crlf = [0; 2];
        data.read_exact(&mut crlf).ok()?;
        if crlf != *b"\r\n" {
            return None;
        }
        if size == 0 {
            return (!body.is_empty()).then_some(body);
        }
    }
}

fn request(stream: impl Read, port: u16, stop: &AtomicBool, paired: bool) -> Option<Request> {
    let started = Instant::now();
    let mut data = BufReader::new(Timed {
        inner: stream,
        stop,
        deadline: started + Duration::from_secs(3),
    });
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
    let path = lines.next()?;
    let preflight = match path {
        "POST /pair HTTP/1.1" if !paired => false,
        "POST /snapshot HTTP/1.1" if paired => false,
        "OPTIONS /pair HTTP/1.1" | "OPTIONS /snapshot HTTP/1.1" => true,
        _ => return None,
    };
    let mut host = None;
    let mut length = None;
    let mut chunked = false;
    let mut content = None;
    let mut method = None;
    for line in lines.take_while(|s| !s.is_empty()) {
        let (key, v) = line.split_once(':')?;
        if key.is_empty()
            || !key.bytes().all(|b| b.is_ascii_graphic())
            || v.bytes().any(|b| b.is_ascii_control() && b != b'\t')
        {
            return None;
        }
        let value = v.trim_matches([' ', '\t']);
        match key.to_ascii_lowercase().as_str() {
            "host" if host.replace(value).is_some() => return None,
            "content-length" => {
                if length.is_some() || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return None;
                }
                length = Some(value.parse::<usize>().ok()?);
            }
            "content-type" if content.replace(value).is_some() => return None,
            "access-control-request-method" if method.replace(value).is_some() => return None,
            "access-control-request-headers" if !value.eq_ignore_ascii_case("content-type") => {
                return None;
            }
            "transfer-encoding" if !chunked && value.eq_ignore_ascii_case("chunked") => {
                chunked = true
            }
            "transfer-encoding" | "content-encoding" | "trailer" => return None,
            _ => {}
        }
    }
    if host? != format!("127.0.0.1:{port}") || (chunked && (length.is_some() || preflight)) {
        return None;
    }
    if preflight {
        return (method == Some("POST") && length.unwrap_or(0) == 0).then_some(Request::Preflight);
    }
    let mime = content?.split(';').next()?.trim();
    if !mime.eq_ignore_ascii_case("text/plain") && !mime.eq_ignore_ascii_case("application/json") {
        return None;
    }
    let limit = if paired { mapping::MAX } else { 128 };
    data.get_mut().deadline = started + Duration::from_secs(20);
    let body = if chunked {
        chunked_body(&mut data, limit)?
    } else {
        let len = length?;
        if len == 0 || len > limit {
            return None;
        }
        let mut body = vec![0; len];
        data.read_exact(&mut body).ok()?;
        body
    };
    // This connection accepts exactly one frame. Don't wait for EOF on
    // keep-alive clients, but reject any surplus already in the buffer.
    if !data.buffer().is_empty()
        || stop.load(Ordering::Acquire)
        || Instant::now() >= data.get_ref().deadline
    {
        return None;
    }
    Some(if paired {
        Request::Snapshot(body)
    } else {
        Request::Pair(body)
    })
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
                    match request(&mut socket, port, &cancel, paired) {
                        Some(Request::Preflight) => {
                            // A browser preflight never consumes a code or accepts data.
                            let _ = socket.write_all(
                                b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: Content-Type\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                            );
                            continue;
                        }
                        Some(Request::Pair(b))
                            if alive()
                                && serde_json::from_slice::<Pair>(&b)
                                    .is_ok_and(|p| p.prefix == secret[..16]) =>
                        {
                            paired = true;
                            response(
                                &mut socket,
                                "200 OK",
                                &format!(
                                    r#"{{"proof":"{}","expires_at":{expires_at},"scope":"project"}}"#,
                                    &secret[16..]
                                ),
                            );
                            continue;
                        }
                        Some(Request::Snapshot(b)) if alive() => {
                            if let Ok(upload) = serde_json::from_slice::<Upload>(&b)
                                && upload.code == secret
                                && let Ok(now) = crate::edit::epoch()
                                && now < expires_at
                                && let Ok(batch) = prepare(upload, now)
                                && alive()
                                && tx.send(batch).is_ok()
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

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(headers: &str, payload: &str) -> Option<Request> {
        let input = format!(
            "POST /pair HTTP/1.1\r\nHost: 127.0.0.1:4567\r\nContent-Type: text/plain;charset=UTF-8\r\n{headers}\r\n\r\n{payload}"
        );
        request(input.as_bytes(), 4567, &AtomicBool::new(false), false)
    }

    #[test]
    fn exactly_one_unambiguous_request_frame() {
        let chunks = "2\r\n{}\r\n0\r\n\r\n";
        for headers in [
            "Transfer-Encoding: chunked\r\nContent-Length: 2",
            "Content-Length: 2\r\nTransfer-Encoding: chunked",
            "Transfer-Encoding: chunked\r\ntransfer-encoding: Chunked",
            "Transfer-Encoding: gzip, chunked",
            "Transfer-Encoding: chunked, chunked",
            "Transfer-Encoding: chunked\r\nTrailer: X-Foo",
            "Transfer-Encoding : chunked",
            "Content-Length: 2\r\ncontent-length: 2",
        ] {
            assert!(pair(headers, chunks).is_none(), "{headers}");
        }
        assert!(pair("Content-Length: 2\r\ncontent-length: 2", "{}").is_none());
        assert!(pair("Content-Length: 3", "{}").is_none());
        assert!(pair("Content-Length: 2", "{}!").is_none());
        assert!(
            matches!(pair("Transfer-Encoding: Chunked", chunks), Some(Request::Pair(b)) if b == b"{}")
        );
    }

    #[test]
    fn only_complete_bounded_chunks_without_trailers_are_accepted() {
        let header = "Transfer-Encoding: chunked";
        for chunks in [
            "0\r\n\r\n",
            "2\n{}\r\n0\r\n\r\n",
            "+2\r\n{}\r\n0\r\n\r\n",
            "2;key=value\r\n{}\r\n0\r\n\r\n",
            "2\r\n{",
            "2\r\n{}\n0\r\n\r\n",
            "2\r\n{}\r\n",
            "2\r\n{}\r\n0\r\n",
            "2\r\n{}\r\n0\r\nX-Foo: yes\r\n\r\n",
            "2\r\n{}\r\n0\r\n\r\nextra",
            "FFFFFFFFFFFFFFFF\r\n",
        ] {
            assert!(pair(header, chunks).is_none(), "{chunks:?}");
        }
        let full = format!("80\r\n{}\r\n", "x".repeat(128));
        assert!(pair(header, &format!("{full}0\r\n\r\n")).is_some());
        assert!(pair(header, &format!("{full}1\r\nx\r\n0\r\n\r\n")).is_none());
    }
}
