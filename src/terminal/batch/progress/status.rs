//! Parse a stable-length prefix. A journal never proves what happened after its last record.
use super::{Event, File, MAX_ENTRY, MAX_SIZE, Op, Path, Problem, Record, Value, outputs, run_id};
use serde_json::json;
use std::io::{BufRead, BufReader, Read};

const INVALID: Problem = Problem {
    code: "invalid_batch_journal",
    message: "Expected a readable batch journal with one run and ordered events. Check the original results before continuing. Do not replay writes.",
};
const WRONG_RUN: Problem = Problem {
    code: "batch_run_mismatch",
    message: "The selected journal does not match the requested run ID.",
};

pub(in crate::terminal::batch) fn status(
    path: &Path,
    run: Option<&str>,
    task: Option<u64>,
) -> Result<Value, Problem> {
    let path = outputs::local::checked_leaf(path).map_err(|_| INVALID)?;
    let size = path.symlink_metadata().map_err(|_| INVALID)?.len();
    if size > MAX_SIZE || !outputs::local::regular_file(&path, size) {
        return Err(INVALID);
    }
    let file = File::open(path).map_err(|_| INVALID)?;
    inspect(BufReader::new(file.take(size)), run, task)
}

fn inspect(
    mut reader: impl BufRead,
    expected: Option<&str>,
    select: Option<u64>,
) -> Result<Value, Problem> {
    use Event::*;
    let mut buf = vec![];
    let mut run = None;
    let mut elapsed = 0;
    let mut completed = 0u64;
    let mut last: Option<Record> = None;
    let mut end = None;
    let mut task = None;
    let mut incomplete = false;
    loop {
        buf.clear();
        let bytes = reader
            .by_ref()
            .take(MAX_ENTRY + 1)
            .read_until(b'\n', &mut buf)
            .map_err(|_| INVALID)?;
        if bytes == 0 {
            break;
        }
        if bytes as u64 > MAX_ENTRY || end.is_some() {
            return Err(INVALID);
        }
        if !buf.ends_with(b"\n") {
            incomplete = true;
            break;
        }
        if !buf.starts_with(b"{") {
            return Err(INVALID);
        }
        let row: Record = serde_json::from_slice(&buf).map_err(|_| INVALID)?;
        if row.version != 1 || row.elapsed_ms < elapsed {
            return Err(INVALID);
        }
        elapsed = row.elapsed_ms;
        if run.is_none() {
            if row.event != RunStarted
                || row.task_id != 0
                || row.op != Op::Batch
                || !run_id(&row.run_id)
            {
                return Err(INVALID);
            }
            if expected.is_some_and(|id| id != row.run_id) {
                return Err(WRONG_RUN);
            }
            run = Some(row.run_id);
            continue;
        }
        if run.as_ref() != Some(&row.run_id) {
            return Err(INVALID);
        }
        let previous = last.as_ref().map(|r| r.event);
        let ready = matches!(previous, None | Some(Completed));
        match row.event {
            RunCompleted | RunStopped if row.task_id == 0 && row.op == Op::Batch => {
                match (row.event, previous) {
                    (RunCompleted, None | Some(Completed)) => end = Some("completed"),
                    (RunStopped, Some(Failed | Unknown | Rejected)) => end = Some("stopped"),
                    _ => return Err(INVALID),
                }
                continue;
            }
            Started
                if ready
                    && row.task_id == completed + 1
                    && !matches!(row.op, Op::Input | Op::Batch) => {}
            Rejected if ready && row.task_id == completed + 1 && row.op == Op::Input => {}
            Completed | Failed | Unknown
                if last.as_ref().is_some_and(|r| {
                    r.event == Started && r.task_id == row.task_id && r.op == row.op
                }) =>
            {
                match row.event {
                    Completed => completed += 1,
                    Failed if row.op != Op::Write => {}
                    Unknown if row.op == Op::Write => {}
                    _ => return Err(INVALID),
                }
            }
            _ => return Err(INVALID),
        }
        if select == Some(row.task_id) {
            task = Some(describe(&row));
        }
        last = Some(row);
    }
    let run = run.ok_or(INVALID)?;
    let selected = match select {
        Some(id) => task.unwrap_or_else(
            || json!({"task_id":id,"status":"not_reported","started":null,"reported":false}),
        ),
        None => last.as_ref().map(describe).unwrap_or(Value::Null),
    };
    Ok(json!({
        "version":1,"run_id":run,"status":end.unwrap_or("unreported"),"elapsed_ms":elapsed,
        "completed_tasks":completed,"last_task_id":last.as_ref().map(|r|r.task_id),
        "tail_incomplete":incomplete,"task":selected,
        "scope":"仅汇总读取到的进度记录。缺失事件不证明操作未执行；请核对原回执和目标，勿自动重放。"
    }))
}

fn describe(row: &Record) -> Value {
    let state = match row.event {
        Event::Started if row.op == Op::Write => "unknown",
        Event::Started => "unreported",
        Event::Rejected => "rejected",
        Event::Completed => "completed",
        Event::Failed => "failed",
        Event::Unknown => "unknown",
        _ => unreachable!(),
    };
    json!({"task_id":row.task_id,"op":row.op,"status":state,"elapsed_ms":row.elapsed_ms,
        "started":row.event!=Event::Rejected,"reported":row.event!=Event::Started})
}
