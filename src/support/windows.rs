//! Synchronous, per-request WinHTTP session. The caller supplies bytes only.
//! Use normal system certificate validation. Do not allow credentials, cookies,
//! redirects or caller-provided destinations on this reporting channel.
use std::{
    ffi::c_void,
    mem::size_of,
    ptr::{null, null_mut},
};

use windows_sys::{Win32::Networking::WinHttp::*, w};

struct Handle(*mut c_void);

impl Handle {
    fn open(raw: *mut c_void) -> Option<Self> {
        if raw.is_null() { None } else { Some(Self(raw)) }
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        // SAFETY: each non-null handle is owned by exactly one Handle.
        unsafe {
            WinHttpCloseHandle(self.0);
        }
    }
}

pub(super) fn post(body: &[u8]) -> Option<u32> {
    let length = u32::try_from(body.len()).ok()?;
    let disabled =
        WINHTTP_DISABLE_AUTHENTICATION | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_REDIRECTS;
    let mut status = 0u32;
    let mut size = size_of::<u32>() as u32;
    // SAFETY: this session has no asynchronous callbacks. Strings are static
    // NUL-terminated UTF-16. The exact payload, options and output buffer stay
    // live through response handling. Handles drop in reverse dependency order.
    unsafe {
        let session = Handle::open(WinHttpOpen(
            w!("exiaor-jlceda-mcp/support"),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            null(),
            null(),
            0,
        ))?;
        if WinHttpSetTimeouts(session.0, 4000, 5000, 6000, 8000) == 0 {
            return None;
        }
        let connection = Handle::open(WinHttpConnect(session.0, w!("exiaor.onexs.xyz"), 443, 0))?;
        let request = Handle::open(WinHttpOpenRequest(
            connection.0,
            w!("POST"),
            w!("/api/v1/jlceda/reports"),
            null(),
            null(),
            null(),
            WINHTTP_FLAG_SECURE,
        ))?;
        if WinHttpSetOption(
            request.0,
            WINHTTP_OPTION_DISABLE_FEATURE,
            (&raw const disabled).cast(),
            size,
        ) == 0
            || WinHttpSendRequest(
                request.0,
                w!("Content-Type: application/json\r\n"),
                u32::MAX,
                body.as_ptr().cast(),
                length,
                length,
                0,
            ) == 0
            || WinHttpReceiveResponse(request.0, null_mut()) == 0
            || WinHttpQueryHeaders(
                request.0,
                WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                null(),
                (&raw mut status).cast(),
                &mut size,
                null_mut(),
            ) == 0
        {
            return None;
        }
    }
    (size == 4).then_some(status)
}
