//! One bounded request per loopback HTTP connection from the extension.
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};
pub(super) enum Request {
    Preflight,
    Post(String, Vec<u8>),
}
pub(super) fn response(stream: &mut TcpStream, status: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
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

pub(super) fn request(
    stream: impl Read,
    port: u16,
    stop: &AtomicBool,
    awaiting_reply: bool,
) -> Option<Request> {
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
    let (verb, path) = lines.next()?.strip_suffix(" HTTP/1.1")?.split_once(' ')?;
    let preflight = match verb {
        "OPTIONS" => true,
        "POST" => false,
        _ => return None,
    };
    let limit = match path {
        "/pair" => 128,
        "/connect" => 8192,
        "/poll" | "/disconnect" | "/continue" => 128,
        "/reply" if awaiting_reply || preflight => super::MAX,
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
    Some(Request::Post(path.into(), body))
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
            matches!(pair("Transfer-Encoding: Chunked", chunks), Some(Request::Post(_, b)) if b == b"{}")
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
