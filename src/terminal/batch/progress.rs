//! The only user-controlled identifiers in a status query are validated selectors.
//! Progress records never receive tool arguments, errors, plan IDs or results.
mod status;
pub(super) use status::status;

use super::error;
use crate::{catalog::Problem, outputs};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    time::Instant,
};

const USAGE: Problem = Problem {
    code: "invalid_arguments",
    message: "Use batch --stdin [--allow-write] [--progress] [--journal <new-file.ndjson>] or batch status --journal <file.ndjson> [--run <run-id>] [--task <line>].",
};
const CREATE: Problem = Problem {
    code: "batch_journal_unavailable",
    message: "Choose a new absolute .ndjson file in a trusted directory outside projects. No batch request was started.",
};
const INTERRUPTED: Problem = Problem {
    code: "batch_progress_interrupted",
    message: "Progress delivery stopped. A request may already have run. Inspect the original result and destination before continuing. Do not replay the batch.",
};
const MAX_SIZE: u64 = 32 * 1024 * 1024;
const MAX_ENTRY: u64 = 512;

pub(super) enum Mode<'a> {
    Stream {
        allow_write: bool,
        progress: bool,
        journal: Option<&'a Path>,
    },
    Status {
        journal: &'a Path,
        run: Option<&'a str>,
        task: Option<u64>,
    },
}

fn run_id(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|b| matches!(b,b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn parse<'a>(mut args: &[&'a str]) -> Result<Mode<'a>, Problem> {
    let inspect = args.first() == Some(&"status");
    if inspect {
        args = &args[1..];
    }
    let (mut stdin, mut allow_write, mut progress) = (false, false, false);
    let (mut journal, mut run, mut task) = (None, None, None);
    while let [flag, rest @ ..] = args {
        args = rest;
        match *flag {
            "--stdin" if !inspect && !stdin => stdin = true,
            "--allow-write" if !inspect && !allow_write => allow_write = true,
            "--progress" if !inspect && !progress => progress = true,
            "--journal" if journal.is_none() => {
                let [name, rest @ ..] = args else {
                    return Err(USAGE);
                };
                let path = Path::new(*name);
                if !path.is_absolute()
                    || !path
                        .extension()
                        .is_some_and(|s| s.eq_ignore_ascii_case("ndjson"))
                {
                    return Err(USAGE);
                }
                journal = Some(path);
                args = rest;
            }
            "--run" if inspect && run.is_none() => {
                let [id, rest @ ..] = args else {
                    return Err(USAGE);
                };
                if !run_id(id) {
                    return Err(USAGE);
                }
                run = Some(*id);
                args = rest;
            }
            "--task" if inspect && task.is_none() => {
                let [id, rest @ ..] = args else {
                    return Err(USAGE);
                };
                task = Some(id.parse::<u64>().ok().filter(|n| *n > 0).ok_or(USAGE)?);
                args = rest;
            }
            _ => return Err(USAGE),
        }
    }
    if inspect {
        Ok(Mode::Status {
            journal: journal.ok_or(USAGE)?,
            run,
            task,
        })
    } else if stdin {
        Ok(Mode::Stream {
            allow_write,
            progress,
            journal,
        })
    } else {
        Err(USAGE)
    }
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Op {
    Batch,
    Input,
    Find,
    Schema,
    Read,
    Write,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Event {
    RunStarted,
    Started,
    Completed,
    Rejected,
    Failed,
    Unknown,
    RunStopped,
    RunCompleted,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    run_id: String,
    task_id: u64,
    op: Op,
    event: Event,
    elapsed_ms: u64,
}

struct Journal {
    file: File,
    path: PathBuf,
    bytes: u64,
}

impl Journal {
    fn create(path: &Path) -> Result<Self, Problem> {
        let path = outputs::check_file(path, "ndjson")?;
        // Avoid contaminating a .eprj3 source before even seeing the first input
        // line. Inspect entry names only, not any project or configuration data.
        let parent = path.parent().ok_or(CREATE)?;
        // Only the root and the recognized sch, sch/<name>, pcb and panel
        // locations ingest new entries. Do not list unrelated ancestors.
        let depth = if parent
            .parent()
            .and_then(Path::file_name)
            .is_some_and(|name| name.eq_ignore_ascii_case("sch"))
        {
            3
        } else if parent.file_name().is_some_and(|name| {
            ["sch", "pcb", "panel"]
                .iter()
                .any(|s| name.eq_ignore_ascii_case(s))
        }) {
            2
        } else {
            1
        };
        for dir in parent
            .ancestors()
            .take(depth)
            .filter(|d| d.file_name().is_some())
        {
            for entry in fs::read_dir(dir).map_err(|_| CREATE)? {
                if entry
                    .map_err(|_| CREATE)?
                    .path()
                    .extension()
                    .is_some_and(|s| s.eq_ignore_ascii_case("eprj3"))
                {
                    return Err(CREATE);
                }
            }
        }
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            // Permit concurrent status readers, not another writer or rename.
            options.share_mode(1);
        }
        if outputs::local::destination(&path)? != path {
            return Err(CREATE);
        }
        let file = options.open(&path).map_err(|_| CREATE)?;
        Ok(Self {
            file,
            path,
            bytes: 0,
        })
    }

    fn append(&mut self, line: &[u8], event: Event) -> Result<(), Problem> {
        // Refuse the next dispatch unless there is room for its terminal
        // record and the run end as well.
        let reserve = if event == Event::Started { 3 } else { 1 };
        if self.bytes + MAX_ENTRY * reserve > MAX_SIZE
            || !outputs::local::regular_file(&self.path, self.bytes)
        {
            return Err(INTERRUPTED);
        }
        self.file
            .write_all(line)
            .and_then(|_| self.file.sync_data())
            .map_err(|_| INTERRUPTED)?;
        self.bytes += line.len() as u64;
        Ok(())
    }
}

pub(super) struct Tracker {
    journal: Option<Journal>,
    progress: bool,
    run: String,
    start: Instant,
}

impl Tracker {
    pub(super) fn new(progress: bool, journal: Option<&Path>) -> Result<Self, Problem> {
        let mut run = String::new();
        if progress || journal.is_some() {
            let mut nonce = [0u8; 16];
            getrandom::fill(&mut nonce).map_err(|_| Problem {
                code: "batch_id_unavailable",
                message: "Cannot assign a new run ID. No batch request was started.",
            })?;
            run = format!("{:032x}", u128::from_be_bytes(nonce));
        }
        Ok(Self {
            journal: journal.map(Journal::create).transpose()?,
            progress,
            run,
            start: Instant::now(),
        })
    }

    pub(super) fn record(&mut self, task_id: u64, op: Op, event: Event) -> Result<(), Value> {
        if self.run.is_empty() {
            return Ok(());
        }
        let record = Record {
            version: 1,
            run_id: self.run.clone(),
            task_id,
            op,
            event,
            elapsed_ms: self.start.elapsed().as_millis() as u64,
        };
        let mut line = serde_json::to_vec(&record).map_err(|_| error(INTERRUPTED))?;
        line.push(b'\n');
        if line.len() as u64 > MAX_ENTRY {
            return Err(error(INTERRUPTED));
        }
        if let Some(journal) = &mut self.journal {
            journal.append(&line, event).map_err(error)?;
        }
        if self.progress {
            let mut err = io::stderr().lock();
            err.write_all(&line)
                .and_then(|_| err.flush())
                .map_err(|_| error(INTERRUPTED))?;
        }
        Ok(())
    }
}
