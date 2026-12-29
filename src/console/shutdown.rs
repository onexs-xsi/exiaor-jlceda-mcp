//! Cooperative exit for a manual update. No process termination rights,
//! caller-supplied PIDs, client configuration changes or persistent stop flag.
use std::{
    ffi::OsString,
    io::{self, Read},
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    process, ptr,
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};

use serde_json::{Value, json};
use tokio::io::{AsyncWriteExt, DuplexStream};
use windows_sys::Win32::{
    Foundation::*,
    Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_STATISTICS, TokenStatistics},
    System::{Diagnostics::ToolHelp::*, Threading::*},
};

use crate::catalog::Problem;

const CHECK: Problem = Problem {
    code: "update_process_error",
    message: "无法检查当前程序的运行状态，请稍后重试。",
};
const BLOCKED: Problem = Problem {
    code: "update_blocked",
    message: "仍有进程使用当前程序，请刷新占用并检查客户端是否自动重连。",
};

// The logon identifier isolates other users even in the same desktop session.
fn logon() -> Result<LUID, Problem> {
    let mut token = ptr::null_mut();
    let mut stats = TOKEN_STATISTICS::default();
    let mut bytes = 0;
    // SAFETY: query our own token with the size of the fixed output structure.
    unsafe {
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(CHECK);
        }
        let token = OwnedHandle::from_raw_handle(token);
        if GetTokenInformation(
            token.as_raw_handle(),
            TokenStatistics,
            (&raw mut stats).cast(),
            size_of::<TOKEN_STATISTICS>() as u32,
            &mut bytes,
        ) == 0
        {
            return Err(CHECK);
        }
    }
    Ok(stats.AuthenticationId)
}

fn event_name(id: LUID, pid: u32) -> Vec<u16> {
    format!(
        "Local\\{}-exit-{}-{}-{pid}\0",
        crate::NAME,
        id.HighPart,
        id.LowPart
    )
    .encode_utf16()
    .collect()
}

pub(crate) struct Stop {
    event: OwnedHandle,
    active: AtomicUsize,
}

pub(crate) struct Activity<'a>(&'a Stop);

impl Drop for Activity<'_> {
    fn drop(&mut self) {
        // A request made during a call must not linger and close the service
        // later. In particular a write must be able to return its receipt.
        // SAFETY: the event lives at least as long as this borrow.
        unsafe { ResetEvent(self.0.event.as_raw_handle()) };
        self.0.active.fetch_sub(1, Ordering::Relaxed);
    }
}

impl Stop {
    pub(crate) fn register() -> Option<Self> {
        let name = event_name(logon().ok()?, process::id());
        // SAFETY: NUL-terminated name, default ACL, non-inheritable manual event.
        unsafe {
            let raw = CreateEventW(ptr::null(), 1, 0, name.as_ptr());
            if raw.is_null() {
                return None;
            }
            let collision = GetLastError() == ERROR_ALREADY_EXISTS;
            let event = OwnedHandle::from_raw_handle(raw);
            (!collision).then(|| Self {
                event,
                active: AtomicUsize::new(0),
            })
        }
    }

    pub(crate) fn enter(&self) -> Activity<'_> {
        self.active.fetch_add(1, Ordering::Relaxed);
        Activity(self)
    }

    fn ready(&self) -> bool {
        // SAFETY: zero-time probe of our owned event.
        self.active.load(Ordering::Relaxed) == 0
            && unsafe { WaitForSingleObject(self.event.as_raw_handle(), 0) } == WAIT_OBJECT_0
    }

    pub(crate) async fn wait(&self) {
        // On the current-thread runtime, allow a pending response to flush and
        // recheck for calls admitted since the first observation.
        loop {
            tokio::time::sleep(Duration::from_millis(150)).await;
            if self.ready() {
                tokio::time::sleep(Duration::from_millis(150)).await;
                if self.ready() {
                    return;
                }
            }
        }
    }
}

// Tokio's ordinary stdin keeps its blocking pool alive until the CLIENT
// closes its pipe. Isolate only that read, so the runtime can still join all
// blocking file work when an idle service exits with the pipe open.
pub(crate) fn input() -> io::Result<DuplexStream> {
    let (reader, mut writer) = tokio::io::duplex(64 * 1024);
    let runtime = tokio::runtime::Handle::current();
    std::thread::Builder::new()
        .name("mcp-input".into())
        .spawn(move || {
            let mut buffer = [0; 16 * 1024];
            let mut stdin = io::stdin().lock();
            loop {
                match stdin.read(&mut buffer) {
                    Ok(0) => break,
                    Ok(n) => {
                        if runtime.block_on(writer.write_all(&buffer[..n])).is_err() {
                            break;
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })?;
    Ok(reader)
}

#[derive(Default)]
struct Instances {
    servers: Vec<(OwnedHandle, OwnedHandle)>,
    blockers: Vec<u32>,
}

fn image(process: &OwnedHandle) -> Option<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    // SAFETY: the API receives a live query handle and writable UTF-16 buffer.
    if unsafe {
        QueryFullProcessImageNameW(process.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut len)
    } == 0
    {
        return None;
    }
    std::fs::canonicalize(OsString::from_wide(&buffer[..len as usize])).ok()
}

fn inspect(exe: &Path) -> Result<Instances, Problem> {
    let mut instances = Instances::default();
    let target = exe.canonicalize().map_err(|_| CHECK)?;
    let filename = exe.file_name().ok_or(CHECK)?;
    let user = logon()?;
    let mut row = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: snapshot and process handles are owned until the end of each
    // query. Retain each matching process handle to pin its identity until
    // after signalling. Only same-name candidates need an image path query.
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if raw == INVALID_HANDLE_VALUE {
            return Err(CHECK);
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut found = Process32FirstW(snapshot.as_raw_handle(), &mut row);
        while found != 0 {
            let pid = row.th32ProcessID;
            let len = row
                .szExeFile
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(row.szExeFile.len());
            if pid != process::id()
                && OsString::from_wide(&row.szExeFile[..len]).eq_ignore_ascii_case(filename)
            {
                let raw = OpenProcess(
                    PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                    0,
                    pid,
                );
                if !raw.is_null() {
                    let process = OwnedHandle::from_raw_handle(raw);
                    if image(&process).as_ref() == Some(&target) {
                        let event =
                            OpenEventW(EVENT_MODIFY_STATE, 0, event_name(user, pid).as_ptr());
                        if event.is_null() {
                            instances.blockers.push(pid);
                        } else {
                            instances
                                .servers
                                .push((process, OwnedHandle::from_raw_handle(event)));
                        }
                    }
                }
            }
            found = Process32NextW(snapshot.as_raw_handle(), &mut row);
        }
        if GetLastError() != ERROR_NO_MORE_FILES {
            return Err(CHECK);
        }
    }
    Ok(instances)
}

pub(super) fn status() -> Result<Value, Problem> {
    let path = std::env::current_exe().map_err(|_| CHECK)?;
    let instances = inspect(&path)?;
    Ok(json!({
        "path":path.to_string_lossy(),
        "servers":instances.servers.len(),
        "blockers":instances.blockers,
    }))
}

pub(super) fn release() -> Result<(), Problem> {
    let path = std::env::current_exe().map_err(|_| CHECK)?;
    let instances = inspect(&path)?;
    if !instances.blockers.is_empty() {
        return Err(BLOCKED);
    }
    let deadline = Instant::now() + Duration::from_secs(3);
    // Withdraw pending requests on timeout or error. A temporarily suspended
    // service must not exit later, after the user has returned to work.
    struct Requests<'a>(&'a Instances);
    impl Drop for Requests<'_> {
        fn drop(&mut self) {
            for (_, event) in &self.0.servers {
                // SAFETY: the opened event handles have EVENT_MODIFY_STATE.
                unsafe { ResetEvent(event.as_raw_handle()) };
            }
        }
    }
    let _requests = Requests(&instances);
    for (_, event) in &instances.servers {
        // SAFETY: only the server's event is signalled. No process is killed.
        if unsafe { SetEvent(event.as_raw_handle()) } == 0 {
            return Err(CHECK);
        }
    }
    for (process, _) in &instances.servers {
        let ms = deadline
            .saturating_duration_since(Instant::now())
            .as_millis() as u32;
        // SAFETY: each retained process handle has SYNCHRONIZE access.
        if unsafe { WaitForSingleObject(process.as_raw_handle(), ms) } != WAIT_OBJECT_0 {
            return Err(BLOCKED);
        }
    }
    if !instances.servers.is_empty() {
        std::thread::sleep(Duration::from_millis(400));
    }
    let remaining = inspect(&path)?;
    if !remaining.blockers.is_empty() || !remaining.servers.is_empty() {
        return Err(BLOCKED);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_exit_during_a_call_is_not_deferred() {
        let stop = Stop::register().unwrap();
        let active = stop.enter();
        // SAFETY: this test owns the current process's private event.
        assert_ne!(unsafe { SetEvent(stop.event.as_raw_handle()) }, 0);
        assert!(!stop.ready());
        drop(active);
        assert!(!stop.ready());
        // SAFETY: the same event remains live until the test returns.
        assert_ne!(unsafe { SetEvent(stop.event.as_raw_handle()) }, 0);
        assert!(stop.ready());
    }
}
