//! Unauthenticated, bounded GETs. Never accept an API URL from release metadata.
//! Treat the CDN query as a secret: no URL in replies, errors or debug output.
use crate::catalog::Problem;

const MIB: u64 = 1024 * 1024;
const NETWORK: Problem = Problem {
    code: "update_network",
    message: "Cannot read the public release over HTTPS. Check Windows network access and try again later.",
};
const INVALID: Problem = Problem {
    code: "update_remote_invalid",
    message: "GitHub returned an unexpected update response, redirect or file size. No candidate was started.",
};
type Reply = Result<Vec<u8>, Problem>;

pub(super) fn latest() -> Reply {
    get("releases/latest", Kind::Latest)
}

pub(super) fn asset(id: u64, expected: u64) -> Reply {
    let size = asset_size(id, expected)?;
    get(&format!("releases/assets/{id}"), Kind::Asset(size))
}

fn asset_size(id: u64, expected: u64) -> Result<usize, Problem> {
    if id == 0 || !(1..=256 * MIB).contains(&expected) {
        return Err(INVALID);
    }
    Ok(expected as usize)
}

pub(super) fn tag(version: &str) -> Reply {
    let path = commit_path(version)?;
    commit(get(&path, Kind::Commit)?)
}

fn commit_path(version: &str) -> Result<String, Problem> {
    super::bundle::version(version).map_err(|_| INVALID)?;
    Ok(format!("commits/v{version}"))
}
fn commit(mut sha: Vec<u8>) -> Reply {
    if sha.ends_with(b"\r\n") {
        sha.truncate(sha.len() - 2);
    } else if sha.ends_with(b"\n") {
        sha.pop();
    }
    if sha.len() != 40
        || !sha
            .iter()
            .all(|&b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err(INVALID);
    }
    Ok(sha)
}

#[derive(Clone, Copy)]
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
enum Kind {
    Latest,
    Commit,
    Asset(usize),
}

#[cfg(not(windows))]
fn get(_: &str, _: Kind) -> Reply {
    Err(NETWORK)
}

#[cfg(windows)]
use win::get;

#[cfg(any(windows, test))]
mod transfer {
    use super::{INVALID, Kind, MIB, NETWORK, Problem, Reply};

    pub(super) const API: &str = "api.github.com";
    const REPO: &str = "/repos/onexs-xsi/exiaor-jlceda-mcp/";
    const OBJECT: &str = "/github-production-release-asset/1512096939/";

    pub(super) fn endpoint(suffix: &str) -> String {
        format!("{REPO}{suffix}")
    }

    // Only the API's asset GET may redirect, once. Rebuild a new request
    // from a fixed host and a validated origin-form path, never a full URL.
    pub(super) fn follow(kind: Kind, code: u32) -> bool {
        matches!(kind, Kind::Asset(_)) && matches!(code, 302 | 307)
    }

    pub(super) fn cdn(location: &str) -> Result<(&'static str, &str), Problem> {
        let url = location.strip_prefix("https://").ok_or(INVALID)?;
        let (name, _) = url.split_once('/').ok_or(INVALID)?;
        let host = match name {
            "release-assets.githubusercontent.com" => "release-assets.githubusercontent.com",
            "objects.githubusercontent.com" => "objects.githubusercontent.com",
            _ => return Err(INVALID),
        };
        let path = &url[name.len()..];
        let rest = path.strip_prefix(OBJECT).ok_or(INVALID)?;
        let (object, query) = rest.split_once('?').ok_or(INVALID)?;
        if !(1..=128).contains(&object.len())
            || !object.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
            || !object.bytes().any(|b| b.is_ascii_hexdigit())
            || query.is_empty()
            || location.len() > 8192
        {
            return Err(INVALID);
        }
        // GitHub signs the query. Preserve escaping and reject raw delimiters,
        // non-ASCII data, bad percent escapes and embedded header separators.
        let mut bytes = query.bytes();
        while let Some(b) = bytes.next() {
            match b {
                b'%' => {
                    let hi = bytes.next().ok_or(INVALID)?;
                    let lo = bytes.next().ok_or(INVALID)?;
                    if !hi.is_ascii_hexdigit()
                        || !lo.is_ascii_hexdigit()
                        || (hi == b'0' && matches!(lo, b'0' | b'a' | b'A' | b'd' | b'D'))
                    {
                        return Err(INVALID);
                    }
                }
                b if b.is_ascii_alphanumeric() || b"-._~!$&'()*+,;=:@/?".contains(&b) => {}
                _ => return Err(INVALID),
            }
        }
        Ok((host, path))
    }

    pub(super) fn status(kind: Kind, status: u32, api: bool) -> Result<(), Problem> {
        match status {
            200 => Ok(()),
            404 if api && matches!(kind, Kind::Latest) => Err(Problem {
                code: "update_unpublished",
                message: "There is no public latest release for this project.",
            }),
            403 | 429 if api || status == 429 => Err(Problem {
                code: "update_rate_limited",
                message: "GitHub restricted this public request. Try again later.",
            }),
            408 | 500..=599 => Err(NETWORK),
            _ => Err(INVALID),
        }
    }

    pub(super) fn body(
        kind: Kind,
        declared: Option<&str>,
        mut read: impl FnMut(&mut [u8]) -> Result<usize, Problem>,
    ) -> Reply {
        let (limit, exact) = match kind {
            Kind::Latest => (MIB as usize, None),
            Kind::Commit => (42, None),
            Kind::Asset(n) => (n, Some(n)),
        };
        let length = match declared {
            Some(s) => {
                if !s.bytes().all(|b| b.is_ascii_digit()) {
                    return Err(INVALID);
                }
                let n = s.parse::<usize>().map_err(|_| INVALID)?;
                if n == 0 || n > limit || exact.is_some_and(|wanted| n != wanted) {
                    return Err(INVALID);
                }
                n
            }
            None => limit,
        };
        let mut result = Vec::new();
        result.try_reserve_exact(length).map_err(|_| NETWORK)?;
        let mut buffer = [0u8; 32 * 1024];
        loop {
            // Even a chunked response must end at the advertised byte boundary.
            let remaining = length - result.len();
            let ask = (remaining + 1).min(buffer.len());
            let n = read(&mut buffer[..ask])?;
            if n == 0 {
                if result.is_empty() || ((exact.is_some() || declared.is_some()) && remaining != 0)
                {
                    return Err(INVALID);
                }
                return Ok(result);
            }
            if n > remaining || n > ask {
                return Err(INVALID);
            }
            result.extend_from_slice(&buffer[..n]);
        }
    }
}

#[cfg(windows)]
mod win {
    use super::{INVALID, Kind, NETWORK, Problem, Reply, transfer};
    use std::{
        ffi::c_void,
        io,
        mem::{size_of, size_of_val},
        ptr::{null, null_mut},
        time::{Duration, Instant},
    };
    use windows_sys::{Win32::Networking::WinHttp::*, w};

    struct Handle(*mut c_void);
    impl Handle {
        fn new(ptr: *mut c_void) -> Result<Self, Problem> {
            if ptr.is_null() {
                Err(NETWORK)
            } else {
                Ok(Self(ptr))
            }
        }

        fn option(&self, key: u32, value: u32) -> Result<(), Problem> {
            // SAFETY: only DWORD-valued options are set on live synchronous handles.
            if unsafe {
                WinHttpSetOption(
                    self.0,
                    key,
                    (&raw const value).cast(),
                    size_of::<u32>() as u32,
                )
            } == 0
            {
                return Err(NETWORK);
            }
            Ok(())
        }
    }

    impl Drop for Handle {
        fn drop(&mut self) {
            // SAFETY: each handle owns one WinHTTP reference.
            unsafe {
                WinHttpCloseHandle(self.0);
            }
        }
    }

    struct Response {
        // Fields drop in this order so the parents outlive the request.
        request: Handle,
        _connection: Handle,
        _session: Handle,
        status: u32,
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    impl Response {
        fn open(host: &str, path: &str, kind: Kind) -> Result<Self, Problem> {
            let host = wide(host);
            let path = wide(path);
            let accept = match kind {
                Kind::Latest => {
                    w!("Accept: application/vnd.github+json\r\nAccept-Encoding: identity\r\n")
                }
                Kind::Commit => {
                    w!("Accept: application/vnd.github.sha\r\nAccept-Encoding: identity\r\n")
                }
                Kind::Asset(_) => {
                    w!("Accept: application/octet-stream\r\nAccept-Encoding: identity\r\n")
                }
            };
            let agent = wide(concat!(env!("CARGO_PKG_NAME"), "/update"));
            let mut status = 0u32;
            let mut size = size_of::<u32>() as u32;
            // SAFETY: no asynchronous callbacks. Input strings are NUL-terminated
            // and live throughout the calls. HTTPS keeps the default system trust
            // and hostname validation. No user headers, referer, body or credentials.
            unsafe {
                let session = Handle::new(WinHttpOpen(
                    agent.as_ptr(),
                    WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
                    null(),
                    null(),
                    0,
                ))?;
                if WinHttpSetTimeouts(session.0, 5000, 8000, 10000, 20000) == 0 {
                    return Err(NETWORK);
                }
                let connection = Handle::new(WinHttpConnect(session.0, host.as_ptr(), 443, 0))?;
                let request = Handle::new(WinHttpOpenRequest(
                    connection.0,
                    w!("GET"),
                    path.as_ptr(),
                    null(),
                    null(),
                    null(),
                    WINHTTP_FLAG_SECURE | WINHTTP_FLAG_REFRESH | WINHTTP_FLAG_ESCAPE_DISABLE_QUERY,
                ))?;
                request.option(
                    WINHTTP_OPTION_DISABLE_FEATURE,
                    WINHTTP_DISABLE_AUTHENTICATION
                        | WINHTTP_DISABLE_COOKIES
                        | WINHTTP_DISABLE_REDIRECTS,
                )?;
                request.option(
                    WINHTTP_OPTION_AUTOLOGON_POLICY,
                    WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH,
                )?;
                request.option(WINHTTP_OPTION_RECEIVE_RESPONSE_TIMEOUT, 20000)?;

                if WinHttpSendRequest(request.0, accept, u32::MAX, null(), 0, 0, 0) == 0
                    || WinHttpReceiveResponse(request.0, null_mut()) == 0
                    || WinHttpQueryHeaders(
                        request.0,
                        WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                        null(),
                        (&raw mut status).cast(),
                        &mut size,
                        null_mut(),
                    ) == 0
                    || size != 4
                {
                    return Err(NETWORK);
                }
                Ok(Self {
                    request,
                    _connection: connection,
                    _session: session,
                    status,
                })
            }
        }

        // Reject duplicate Location/length/encoding and fail closed on errors other
        // than an explicitly absent header. WinHTTP sizes are byte counts.
        fn header(&self, kind: u32) -> Result<Option<String>, Problem> {
            let mut index = 0;
            let mut result = None;
            let mut words = [0u16; 8193];
            loop {
                let mut size = size_of_val(&words) as u32;
                // SAFETY: live request and a writable buffer with its byte size.
                if unsafe {
                    WinHttpQueryHeaders(
                        self.request.0,
                        kind,
                        null(),
                        words.as_mut_ptr().cast(),
                        &mut size,
                        &mut index,
                    )
                } == 0
                {
                    if io::Error::last_os_error().raw_os_error()
                        == Some(ERROR_WINHTTP_HEADER_NOT_FOUND as i32)
                    {
                        return Ok(result);
                    }
                    return Err(INVALID);
                }
                if result.is_some()
                    || !size.is_multiple_of(2)
                    || size as usize >= size_of_val(&words)
                {
                    return Err(INVALID);
                }
                result =
                    Some(String::from_utf16(&words[..size as usize / 2]).map_err(|_| INVALID)?);
            }
        }
    }

    pub(super) fn get(suffix: &str, kind: Kind) -> Reply {
        let seconds = if matches!(kind, Kind::Asset(_)) {
            300
        } else {
            45
        };
        let deadline = Instant::now() + Duration::from_secs(seconds);
        let api = Response::open(transfer::API, &transfer::endpoint(suffix), kind)?;
        let (response, direct) = if transfer::follow(kind, api.status) {
            let location = api.header(WINHTTP_QUERY_LOCATION)?.ok_or(INVALID)?;
            let (host, path) = transfer::cdn(&location)?;
            drop(api);
            if Instant::now() >= deadline {
                return Err(NETWORK);
            }
            (Response::open(host, path, kind)?, false)
        } else {
            (api, true)
        };
        transfer::status(kind, response.status, direct)?;
        if response
            .header(WINHTTP_QUERY_CONTENT_ENCODING)?
            .is_some_and(|s| !s.eq_ignore_ascii_case("identity"))
        {
            return Err(INVALID);
        }
        let length = response.header(WINHTTP_QUERY_CONTENT_LENGTH)?;
        transfer::body(kind, length.as_deref(), |buf| {
            if Instant::now() >= deadline {
                return Err(NETWORK);
            }
            let mut n = 0;
            // SAFETY: WinHTTP receives the exact writable slice length, at most
            // 32 KiB. The synchronous call cannot retain buf or n.
            if unsafe {
                WinHttpReadData(
                    response.request.0,
                    buf.as_mut_ptr().cast(),
                    buf.len() as u32,
                    &mut n,
                )
            } == 0
                || Instant::now() >= deadline
            {
                return Err(NETWORK);
            }
            Ok(n as usize)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::{INVALID, Kind, MIB, asset_size, commit, commit_path, transfer::*};
    use std::io::Read;

    #[test]
    fn invalid_arguments_stop_before_winhttp() {
        for version in [
            "",
            "v1.2.3",
            "1.2",
            "1.02.3",
            "1.2.3.4",
            "+1.2.3",
            "1.2.3/path",
            "1.2.3?x",
            "1.2.3\0",
        ] {
            assert_eq!(commit_path(version), Err(INVALID));
        }
        for (id, length) in [(0, 1), (1, 0), (1, 256 * MIB + 1), (1, u64::MAX)] {
            assert_eq!(asset_size(id, length), Err(INVALID));
        }
        assert_eq!(commit_path("0.10.21").unwrap(), "commits/v0.10.21");
        assert_eq!(asset_size(4, 256 * MIB).unwrap(), 256 * MIB as usize);
        assert_eq!(API, "api.github.com");
        assert_eq!(
            endpoint("releases/latest"),
            "/repos/onexs-xsi/exiaor-jlceda-mcp/releases/latest"
        );
    }

    #[test]
    fn redirect_is_one_asset_hop_with_exact_authority_and_project() {
        let key = "/github-production-release-asset/1512096939/ce9f-1d00";
        for host in [
            "release-assets.githubusercontent.com",
            "objects.githubusercontent.com",
        ] {
            let path = format!("{key}?sig=test%2Fdemo%3D&name=a%20b");
            let url = format!("https://{host}{path}");
            assert_eq!(cdn(&url), Ok((host, path.as_str())));
            for wrong in [
                url.replace("https:", "http:"),
                url.replace(host, &format!("{host}.invalid")),
                url.replace(host, &format!("{host}@example.invalid")),
                url.replace(host, &format!("{host}:80")),
                url.replace("1512096939", "15120969390"),
                url.replace("ce9f-1d00", ".."),
                url.replace("ce9f-1d00", "%2e%2e"),
                url.replace("ce9f-1d00", "ce9f/1d00"),
                url.replace("ce9f-1d00", "ce9f\\1d00"),
                format!("{url}\r\nX-Test: x"),
                format!("{url}#frag"),
                format!("{url}%0A"),
                format!("{url}%4"),
                format!("{url}{}", "a".repeat(8192)),
            ] {
                assert_eq!(cdn(&wrong), Err(INVALID));
            }
        }
        assert!(follow(Kind::Asset(1), 302));
        assert!(!follow(Kind::Commit, 302));
        assert!(!follow(Kind::Latest, 302));
        assert_eq!(status(Kind::Asset(1), 302, false), Err(INVALID));
        assert_eq!(
            status(Kind::Latest, 404, true).unwrap_err().code,
            "update_unpublished"
        );
        assert_eq!(status(Kind::Asset(1), 404, true), Err(INVALID));
        assert_eq!(
            status(Kind::Latest, 429, true).unwrap_err().code,
            "update_rate_limited"
        );
        assert_eq!(status(Kind::Asset(1), 206, false), Err(INVALID));
    }

    #[test]
    fn bounded_stream_checks_eof_and_declared_sizes() {
        let read = |kind, header: Option<&str>, mut input: &[u8]| {
            body(kind, header, |buf| input.read(buf).map_err(|_| INVALID))
        };
        let asset = Kind::Asset(3);
        assert_eq!(read(asset, None, b"abc").unwrap(), b"abc");
        assert_eq!(read(asset, Some("3"), b"abc").unwrap(), b"abc");
        assert_eq!(read(asset, Some("2"), b"abc"), Err(INVALID));
        assert_eq!(read(asset, None, b"ab"), Err(INVALID));
        assert_eq!(read(asset, None, b"abcd"), Err(INVALID));
        assert_eq!(read(Kind::Latest, Some("3"), b"{}"), Err(INVALID));
        assert_eq!(
            read(Kind::Latest, None, &vec![0; MIB as usize + 1]),
            Err(INVALID)
        );
        let sha = b"0123456789abcdef0123456789abcdef01234567";
        for ending in ["", "\n", "\r\n"] {
            let raw = [sha.as_slice(), ending.as_bytes()].concat();
            assert_eq!(
                commit(read(Kind::Commit, None, &raw).unwrap()).unwrap(),
                sha.as_slice()
            );
        }
        assert_eq!(commit(sha.to_ascii_uppercase()), Err(INVALID));
        assert_eq!(commit([sha.as_slice(), b" x"].concat()), Err(INVALID));
    }
}
