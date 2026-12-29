//! Two bounded desktop request lanes. The window owns scheduling and close state.
use std::collections::VecDeque;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    catalog::{self, Access, Channel},
    json_input,
};

// Sequence IDs and numeric replies must round-trip through JavaScript.
pub(super) const MAX_SEQ: u64 = (1 << 53) - 1;
// The previous single worker could have one running request and twelve waiting.
const CAPACITY: usize = 13;
const SIZE_MESSAGE: &str = "Use up to 1 MiB per message or 2 MiB for writes.";

fn unsent(seq: u64, code: &str, message: &str) -> Value {
    json!({"seq":seq,"ok":false,"error":{"code":code,"message":message,"not_sent":true}})
}

// Only the rejection path scans the raw text for a sequence number. A duplicate
// outer seq, even with an escaped key, must never resolve a different request.
pub(super) fn correlation(raw: &str) -> u64 {
    #[derive(Deserialize)]
    struct Receipt {
        seq: u64,
    }
    if !raw.trim_start().starts_with('{') {
        return 0;
    }
    serde_json::from_str::<Receipt>(raw)
        .ok()
        .map(|receipt| receipt.seq)
        .filter(|id| (1..=MAX_SEQ).contains(id))
        .unwrap_or(0)
}

#[derive(Debug)]
pub(super) struct Prepared {
    pub(super) seq: u64,
    pub(super) envelope: Value,
    // Keep the selected mode stable from admission through dispatch.
    _desktop: Option<crate::desktop::Guard>,
}

impl Prepared {
    pub(super) fn parse(raw: &str) -> Result<Self, Value> {
        if raw.len() > json_input::WRITE_LIMIT {
            return Err(unsent(correlation(raw), "message_too_large", SIZE_MESSAGE));
        }
        let mut envelope = json_input::parse(raw.as_bytes()).ok_or_else(|| {
            unsent(
                correlation(raw),
                "invalid_json",
                "Use a JSON object with unique keys, valid Unicode strings and less nesting.",
            )
        })?;
        let seq = envelope
            .as_object_mut()
            .and_then(|map| map.remove("seq"))
            .and_then(|s| s.as_u64())
            .filter(|id| (1..=MAX_SEQ).contains(id));
        if raw.len() > json_input::READ_LIMIT && envelope["op"] != "write" {
            return Err(unsent(seq.unwrap_or(0), "message_too_large", SIZE_MESSAGE));
        }
        let seq = seq.ok_or_else(|| {
            unsent(
                0,
                "invalid_request",
                "Use a positive safe integer seq, a supported op and an args object.",
            )
        })?;
        Ok(Self {
            seq,
            envelope,
            _desktop: None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Lane {
    Serial,
    Independent,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Class {
    Serial,
    Independent,
    Write,
}

impl Class {
    fn of(request: &Prepared) -> Self {
        let packet = &request.envelope;
        match packet["op"].as_str() {
            Some(
                "write" | "support_clear" | "support_send" | "update_stage" | "update_download"
                | "update_exit" | "desktop_switch" | "plugin_pair" | "plugin_allow"
                | "plugin_cancel" | "plugin_disconnect",
            ) => Self::Write,
            Some("find" | "schema") => Self::Independent,
            Some("read") => {
                let Some(id) = packet["args"]["id"].as_str() else {
                    return Self::Serial;
                };
                // Previews can bind plans and destinations. A future read
                // capability never becomes concurrent by namespace alone.
                let expected = match id {
                    "server.info" | "parts.layout" => Channel::Local,
                    "file.inspect"
                    | "file.records"
                    | "file.verify"
                    | "file.requirements"
                    | "file.review"
                    | "file.connections"
                    | "file.library"
                    | "file.board"
                    | "file.diff"
                    | "file.compare_library" => Channel::File,
                    _ => return Self::Serial,
                };
                if catalog::lookup(id)
                    .is_some_and(|c| c.access == Access::Read && c.channel == expected)
                {
                    Self::Independent
                } else {
                    Self::Serial
                }
            }
            _ => Self::Serial,
        }
    }

    fn lane(self) -> Lane {
        if self == Self::Independent {
            Lane::Independent
        } else {
            Lane::Serial
        }
    }
}

struct Waiting {
    class: Class,
    request: Prepared,
}

#[derive(Default)]
pub(super) struct Queue {
    exit: Option<u64>,
    waiting: VecDeque<Waiting>,
    serial: Option<(u64, Class)>,
    independent: Option<u64>,
}

impl Queue {
    pub(super) fn exiting(&self, seq: u64) -> bool {
        self.exit == Some(seq)
    }

    pub(super) fn is_empty(&self) -> bool {
        self.waiting.is_empty() && self.serial.is_none() && self.independent.is_none()
    }

    pub(super) fn has_write(&self) -> bool {
        self.serial.is_some_and(|(_, class)| class == Class::Write)
            || self.waiting.iter().any(|job| job.class == Class::Write)
    }

    fn contains(&self, seq: u64) -> bool {
        self.serial.is_some_and(|(id, _)| id == seq)
            || self.independent == Some(seq)
            || self.waiting.iter().any(|job| job.request.seq == seq)
    }

    pub(super) fn submit(&mut self, raw: &str) -> Result<u64, Value> {
        let mut request = Prepared::parse(raw).map_err(|mut failure| {
            if failure["seq"].as_u64().is_some_and(|id| self.contains(id)) {
                failure["seq"] = json!(0);
            }
            failure
        })?;
        if self.contains(request.seq) {
            return Err(unsent(
                0,
                "duplicate_seq",
                "This sequence already has an outstanding request.",
            ));
        }
        // An exit must never wait behind a write or admit another job while
        // the serial worker is checking for other instances.
        let exiting = request.envelope["op"] == "update_exit";
        if self.exit.is_some() || (exiting && !self.is_empty()) {
            return Err(unsent(
                request.seq,
                "update_busy",
                "请等当前任务完成后重试。",
            ));
        }
        if matches!(request.envelope["op"].as_str(), Some("read" | "write"))
            && let Some(cap) = request.envelope["args"]["id"]
                .as_str()
                .and_then(catalog::lookup)
            && matches!(cap.channel, Channel::Cli | Channel::Plugin)
        {
            request._desktop = Some(
                crate::desktop::acquire(cap.channel)
                    .map_err(|e| unsent(request.seq, e.code, e.message))?,
            );
        }
        let class = Class::of(&request);
        let occupied = self.waiting.len()
            + usize::from(self.serial.is_some())
            + usize::from(self.independent.is_some());
        let other_active = match class.lane() {
            Lane::Serial => self.independent.is_some(),
            Lane::Independent => self.serial.is_some(),
        };
        // Leave one slot for an independent read when the CLI queue fills,
        // and conversely for a desktop operation behind a burst of file reads.
        if occupied >= CAPACITY
            || occupied == CAPACITY - 1
                && !other_active
                && self
                    .waiting
                    .iter()
                    .all(|job| job.class.lane() == class.lane())
        {
            return Err(unsent(
                request.seq,
                "busy",
                "The local queue is full. No call was started.",
            ));
        }
        let seq = request.seq;
        if exiting {
            self.exit = Some(seq);
        }
        self.waiting.push_back(Waiting { class, request });
        Ok(seq)
    }

    fn ready(&mut self) -> Option<(Lane, Prepared)> {
        if self.serial.is_some_and(|(_, class)| class == Class::Write) {
            return None;
        }
        let mut selected = None;
        for (index, job) in self.waiting.iter().enumerate() {
            if job.class == Class::Write {
                // A write waits for *both* lanes and all earlier queued reads.
                // No later read may observe a write before it finishes.
                if index == 0 && self.serial.is_none() && self.independent.is_none() {
                    selected = Some(index);
                }
                break;
            }
            let available = match job.class.lane() {
                Lane::Serial => self.serial.is_none(),
                Lane::Independent => self.independent.is_none(),
            };
            if available {
                selected = Some(index);
                break;
            }
        }
        let job = self.waiting.remove(selected?)?;
        let lane = job.class.lane();
        match lane {
            Lane::Serial => self.serial = Some((job.request.seq, job.class)),
            Lane::Independent => self.independent = Some(job.request.seq),
        }
        Some((lane, job.request))
    }

    // Called after admission and completion. Dispatch failures are immediate
    // not-sent replies for the window, not asynchronous worker completions.
    pub(super) fn pump(&mut self, mut send: impl FnMut(Lane, Prepared) -> bool) -> Vec<Value> {
        let mut failures = Vec::new();
        while let Some((lane, request)) = self.ready() {
            let seq = request.seq;
            if !send(lane, request) {
                self.finish(seq);
                failures.push(unsent(
                    seq,
                    "busy",
                    "The local worker is not available. No call was started.",
                ));
            }
        }
        failures
    }

    pub(super) fn finish(&mut self, seq: u64) -> bool {
        if self.independent == Some(seq) {
            self.independent = None;
            true
        } else if self.serial.is_some_and(|(id, _)| id == seq) {
            self.serial = None;
            self.exit = None;
            true
        } else {
            false
        }
    }
}

// The scheduler and its tests have no window, client or OS dependencies.
#[cfg(all(windows, feature = "desktop"))]
pub(super) use workers::Workers;

#[cfg(all(windows, feature = "desktop"))]
mod workers {
    use super::super::bridge;
    use super::{Lane, Prepared};
    use crate::mcp::Server;
    use serde_json::{Value, json};
    use std::{
        io,
        panic::{AssertUnwindSafe, catch_unwind},
        sync::{Arc, mpsc},
        thread,
    };

    struct Worker {
        input: mpsc::SyncSender<Prepared>,
        thread: thread::JoinHandle<()>,
    }

    impl Worker {
        fn start(
            name: &str,
            server: Arc<Server>,
            notify: impl Fn(Value) -> bool + Send + 'static,
        ) -> io::Result<Self> {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?;
            let (input, requests) = mpsc::sync_channel::<Prepared>(1);
            let thread = thread::Builder::new().name(name.into()).spawn(move || {
                let mut local = bridge::Support::default();
                while let Ok(request) = requests.recv() {
                    let seq = request.seq;
                    let writing = super::Class::of(&request) == super::Class::Write;
                    let reply = catch_unwind(AssertUnwindSafe(||
                        runtime.block_on(bridge::dispatch_prepared(&server, &mut local, request))
                    )).unwrap_or_else(|_| {
                        let (code, message) = if writing {
                            ("outcome_unknown", "The worker stopped during execution. Check the target and receipt before any retry.")
                        } else {
                            ("worker_failed", "The worker did not complete this request.")
                        };
                        json!({"seq":seq,"ok":false,"error":{"code":code,"message":message}})
                    });
                    if !notify(reply) { break; }
                }
            })?;
            Ok(Self { input, thread })
        }

        fn stop(self) -> io::Result<()> {
            drop(self.input);
            self.thread
                .join()
                .map_err(|_| io::Error::other("Console worker terminated"))
        }
    }

    pub(in super::super) struct Workers {
        serial: Worker,
        independent: Worker,
    }

    impl Workers {
        pub(in super::super) fn start(
            notify: impl Fn(Value) -> bool + Clone + Send + 'static,
        ) -> io::Result<Self> {
            let server = Arc::new(Server::default());
            let serial = Worker::start("console-tools", server.clone(), notify.clone())?;
            match Worker::start("console-local-read", server, notify) {
                Ok(independent) => Ok(Self {
                    serial,
                    independent,
                }),
                Err(err) => {
                    serial.stop()?;
                    Err(err)
                }
            }
        }

        pub(in super::super) fn send(&self, lane: Lane, request: Prepared) -> bool {
            let worker = match lane {
                Lane::Serial => &self.serial,
                Lane::Independent => &self.independent,
            };
            worker.input.try_send(request).is_ok()
        }

        pub(in super::super) fn stop(self) -> io::Result<()> {
            let first = self.serial.stop();
            let second = self.independent.stop();
            first.and(second)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packet(seq: u64, op: &str, id: &str) -> String {
        json!({"seq":seq,"op":op,"args":{"id":id}}).to_string()
    }

    fn take_ready(queue: &mut Queue) -> Vec<(Lane, u64)> {
        let mut ids = Vec::new();
        let errors = queue.pump(|lane, request| {
            ids.push((lane, request.seq));
            true
        });
        assert!(errors.is_empty());
        ids
    }

    #[test]
    fn update_exit_requires_idle_lanes_and_blocks_other_requests_until_retired() {
        let mut q = Queue::default();
        let exit = json!({"seq":3,"op":"update_exit","args":{},"confirmed":true}).to_string();
        for (seq, op, id) in [(1, "read", "server.info"), (2, "write", "file.export")] {
            q.submit(&packet(seq, op, id)).unwrap();
            assert_eq!(q.submit(&exit).unwrap_err()["error"]["code"], "update_busy");
            take_ready(&mut q);
            assert_eq!(q.submit(&exit).unwrap_err()["error"]["code"], "update_busy");
            assert!(q.finish(seq));
        }
        q.submit(&exit).unwrap();
        assert_eq!(take_ready(&mut q), [(Lane::Serial, 3)]);
        assert!(q.exiting(3) && !q.exiting(4) && q.has_write());
        let read = packet(4, "read", "server.info");
        assert_eq!(q.submit(&read).unwrap_err()["error"]["code"], "update_busy");
        assert!(q.finish(3) && !q.exiting(3));
        q.submit(&read).unwrap();
    }

    #[test]
    fn only_explicit_independent_reads_pass_and_writes_always_form_a_barrier() {
        for cap in catalog::CATALOG.iter() {
            let request = Prepared::parse(&packet(1, "read", cap.id)).unwrap();
            let independent = matches!(
                cap.id,
                "server.info"
                    | "parts.layout"
                    | "file.inspect"
                    | "file.records"
                    | "file.verify"
                    | "file.requirements"
                    | "file.library"
                    | "file.review"
                    | "file.board"
                    | "file.connections"
                    | "file.diff"
                    | "file.compare_library"
            );
            assert_eq!(
                Class::of(&request) == Class::Independent,
                independent,
                "{}",
                cap.id
            );
            assert_eq!(
                Class::of(&Prepared::parse(&packet(1, "write", cap.id)).unwrap()),
                Class::Write
            );
        }
        for (op, id, class) in [
            ("schema", "schematic.apply", Class::Independent),
            ("find", "", Class::Independent),
            ("connection", "", Class::Serial),
            ("support_history", "", Class::Serial),
            ("support_probe", "", Class::Serial),
            ("support_preview", "", Class::Serial),
            ("support_defect", "", Class::Serial),
            ("support_discard", "", Class::Serial),
            ("support_resume", "", Class::Serial),
            ("support_clear", "", Class::Write),
            ("support_send", "", Class::Write),
            ("update_stage", "", Class::Write),
            ("update_exit", "", Class::Write),
            ("update_processes", "", Class::Serial),
            ("update_download", "", Class::Write),
            ("update_check", "", Class::Serial),
            ("update_prepare", "", Class::Serial),
            ("update_status", "", Class::Serial),
            ("update_inspect", "", Class::Serial),
            ("read", "file.future", Class::Serial),
            ("read", "file.inspect ", Class::Serial),
            ("READ", "file.inspect", Class::Serial),
        ] {
            assert_eq!(
                Class::of(&Prepared::parse(&packet(1, op, id)).unwrap()),
                class
            );
        }
    }

    #[test]
    fn slow_cli_and_backlogged_receipts_do_not_block_a_file_read_or_schema() {
        use Lane::*;
        let mut q = Queue::default();
        for (seq, op, id) in [
            (8, "read", "pcb.drc"),
            (4, "read", "operation.status"),
            (9, "read", "file.inspect"),
            (2, "schema", "pcb.apply"),
        ] {
            q.submit(&packet(seq, op, id)).unwrap();
        }
        assert_eq!(take_ready(&mut q), [(Serial, 8), (Independent, 9)]);
        assert!(!q.finish(4)); // queued, no reply can retire it yet
        assert!(q.finish(9));
        assert_eq!(take_ready(&mut q), [(Independent, 2)]);
        assert!(!q.finish(9));
        assert!(q.finish(8));
        assert_eq!(take_ready(&mut q), [(Serial, 4)]);
        assert!(q.finish(4));
        assert!(!q.is_empty());
        assert!(q.finish(2));
        assert!(q.is_empty());
    }

    #[test]
    fn write_waits_for_earlier_reads_on_both_lanes_and_blocks_later_reads_and_writes() {
        use Lane::*;
        let mut q = Queue::default();
        for (seq, op, id) in [
            (1, "read", "schematic.page"),
            (2, "read", "file.inspect"),
            (3, "read", "file.connections"),
            (4, "write", "pcb.apply"),
            (5, "find", ""),
            (6, "write", "file.export"),
            (7, "read", "operation.history"),
        ] {
            q.submit(&packet(seq, op, id)).unwrap();
        }
        assert!(q.has_write());
        assert_eq!(take_ready(&mut q), [(Serial, 1), (Independent, 2)]);
        assert!(q.finish(1));
        assert!(take_ready(&mut q).is_empty());
        assert!(q.finish(2));
        assert_eq!(take_ready(&mut q), [(Independent, 3)]);
        assert!(q.finish(3));
        assert_eq!(take_ready(&mut q), [(Serial, 4)]);
        assert!(take_ready(&mut q).is_empty());
        assert!(q.finish(4));
        assert!(q.has_write());
        assert_eq!(take_ready(&mut q), [(Independent, 5)]);
        assert!(q.finish(5));
        assert_eq!(take_ready(&mut q), [(Serial, 6)]);
        assert!(q.has_write());
        assert!(q.finish(6));
        assert!(!q.has_write());
        assert_eq!(take_ready(&mut q), [(Serial, 7)]);
        assert!(q.finish(7));
        assert!(q.is_empty());
    }

    #[test]
    fn capacity_is_shared_with_one_slot_reserved_and_failed_dispatch_releases_it() {
        for (flood, other) in [
            ("pcb.inspect", "file.inspect"),
            ("file.inspect", "pcb.inspect"),
        ] {
            let mut q = Queue::default();
            for seq in 1..CAPACITY as u64 {
                q.submit(&packet(seq, "read", flood)).unwrap();
            }
            let err = q.submit(&packet(40, "read", flood)).unwrap_err();
            assert_eq!(err["seq"], 40);
            assert_eq!(err["error"]["not_sent"], true);
            q.submit(&packet(41, "read", other)).unwrap();
            assert_eq!(
                q.submit(&packet(42, "read", other)).unwrap_err()["error"]["code"],
                "busy"
            );
            let first = take_ready(&mut q);
            assert_eq!(first.iter().map(|(_, id)| *id).collect::<Vec<_>>(), [1, 41]);
            assert!(q.finish(1));
            let errors = q.pump(|_, _| false);
            assert_eq!(errors.len(), CAPACITY - 2);
            assert!(errors.iter().all(|r| r["error"]["not_sent"] == true));
            assert!(q.finish(41));
            assert!(q.is_empty());
        }
    }

    #[test]
    fn failed_write_dispatch_is_final_and_remaining_reads_can_drain_on_close() {
        let mut q = Queue::default();
        q.submit(&packet(8, "read", "server.info")).unwrap();
        q.submit(&packet(3, "write", "file.export")).unwrap();
        q.submit(&packet(4, "read", "server.info")).unwrap();
        assert_eq!(take_ready(&mut q), [(Lane::Independent, 8)]);
        assert!(q.has_write());
        // A queued write cannot be released by a late or misdirected reply.
        assert!(!q.finish(3));
        assert!(q.has_write());
        assert!(q.finish(8));
        let mut sent = Vec::new();
        let errors = q.pump(|_, req| {
            sent.push(req.seq);
            req.seq != 3
        });
        assert_eq!(sent, [3, 4]);
        assert_eq!(errors.len(), 1);
        assert_eq!(errors[0]["seq"], 3);
        assert_eq!(errors[0]["error"]["not_sent"], true);
        assert!(!q.has_write());
        assert!(!q.is_empty());
        assert!(!q.finish(3));
        assert!(q.finish(4));
        assert!(take_ready(&mut q).is_empty());
        assert!(q.is_empty());
    }

    #[cfg(all(windows, feature = "desktop"))]
    #[test]
    fn workers_share_one_recent_list_and_shutdown_joins_pending_delivery() {
        use std::sync::mpsc;

        let (tx, rx) = mpsc::channel();
        let workers = Workers::start(move |reply| tx.send(reply).is_ok()).unwrap();
        // Exercise both workers with local data only.
        let read = Prepared::parse(&packet(8, "read", "server.info")).unwrap();
        assert!(workers.send(Lane::Serial, read));
        let first = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap();
        assert_eq!(first["seq"], 8);
        assert_eq!(first["ok"], true);
        let recent = Prepared::parse(r#"{"seq":9,"op":"find","args":{"recent":true}}"#).unwrap();
        assert!(workers.send(Lane::Independent, recent));
        workers.stop().unwrap();
        let last = rx.try_recv().unwrap();
        assert_eq!(last["seq"], 9);
        assert_eq!(last["data"]["items"][0]["id"], "server.info");
        assert!(matches!(
            rx.try_recv(),
            Err(mpsc::TryRecvError::Disconnected)
        ));
    }

    #[test]
    fn invalid_or_duplicate_sequences_cannot_consume_an_outstanding_write_reply() {
        let mut q = Queue::default();
        q.submit(&packet(11, "write", "schematic.apply")).unwrap();
        for raw in [
            packet(11, "read", "file.inspect"),
            r#"{"seq":11,"op":"read","args":{"id":"x","id":"file.inspect"}}"#.into(),
            r#"{"seq":11,"s\u0065q":12,"op":"read","args":{}}"#.into(),
        ] {
            let reply = q.submit(&raw).unwrap_err();
            assert_eq!(reply["seq"], 0);
            assert_eq!(reply["error"]["not_sent"], true);
        }
        assert_eq!(take_ready(&mut q), [(Lane::Serial, 11)]);
        assert!(!q.finish(0));
        assert!(q.has_write());
        assert!(q.finish(11));
        assert!(q.is_empty());
    }

    #[test]
    fn strict_once_parsed_envelope_uses_original_utf8_byte_limits() {
        let mut raw =
            json!({"seq":7,"op":"read","args":{"id":"file.inspect","args":{"path":"中文"}}})
                .to_string();
        raw.push_str(&" ".repeat(json_input::READ_LIMIT - raw.len()));
        let request = Prepared::parse(&raw).unwrap();
        assert_eq!(request.seq, 7);
        assert!(request.envelope.get("seq").is_none());
        assert_eq!(request.envelope["args"]["args"]["path"], "中文");
        raw.push(' ');
        let error = Prepared::parse(&raw).unwrap_err();
        assert_eq!(error["seq"], 7);
        assert_eq!(error["error"]["code"], "message_too_large");
        let mut write = packet(MAX_SEQ, "write", "file.apply");
        write.push_str(&" ".repeat(json_input::WRITE_LIMIT - write.len()));
        assert_eq!(Prepared::parse(&write).unwrap().seq, MAX_SEQ);
        write.push(' ');
        assert_eq!(Prepared::parse(&write).unwrap_err()["seq"], MAX_SEQ);
        for raw in [
            r#"{"seq":1,"args":{"id":"a","id":"b"}}"#,
            r#"{"seq":1,"args":"\ud800"}"#,
        ] {
            let err = Prepared::parse(raw).unwrap_err();
            assert_eq!(err["seq"], 1);
            assert_eq!(err["error"]["code"], "invalid_json");
        }
    }
}
