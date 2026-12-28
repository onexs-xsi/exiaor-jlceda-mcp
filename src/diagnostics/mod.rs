//! Manual technical snapshot and bounded local-only Rust panic journal.
//! No transport, dump, payload formatting, argument or project inspection.
mod storage;
#[cfg(test)]
mod tests;

use std::{
    panic,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::build_info::{revision, source_revision};
use crate::catalog::{Access, CATALOG, Channel};

pub(crate) use storage::local as local_path;

// Use the same local-only path policy in the console's automatic greeting
// and the manual probe. Neither may follow an arbitrary configured share.
#[cfg(any(test, all(windows, feature = "desktop")))]
pub(crate) use storage::local_file as local_cli_candidate;

const VERSION: &str = concat!(
    env!("CARGO_PKG_VERSION_MAJOR"),
    ".",
    env!("CARGO_PKG_VERSION_MINOR"),
    ".",
    env!("CARGO_PKG_VERSION_PATCH")
);
const HOURS: u64 = 14 * 24;
const LIMIT: usize = 8;
const MAX_HOUR: u64 = 70_389_527;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Scene {
    Terminal,
    Serve,
    Console,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Panic,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Module {
    Main,
    Terminal,
    Mcp,
    Console,
    Catalog,
    Editor,
    Schematic,
    Pcb,
    Project,
    Parts,
    File,
    State,
    Diagnostics,
    Other,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Os {
    Windows,
    Linux,
    Macos,
    Other,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Arch {
    X86_64,
    Aarch64,
    X86,
    Other,
}

fn platform() -> (Os, Arch) {
    let os = match std::env::consts::OS {
        "windows" => Os::Windows,
        "linux" => Os::Linux,
        "macos" => Os::Macos,
        _ => Os::Other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => Arch::X86_64,
        "aarch64" => Arch::Aarch64,
        "x86" => Arch::X86,
        _ => Arch::Other,
    };
    (os, arch)
}

// Revalidate old entries as strictly as newly generated ones. Only the
// three canonical numeric release fields can cross the storage boundary.
fn version_ok(s: &str) -> bool {
    let mut parts = s.split('.');
    (0..3).all(|_| {
        parts
            .next()
            .is_some_and(|v| v.parse::<u16>().is_ok_and(|n| n.to_string() == v))
    }) && parts.next().is_none()
}

fn hour() -> Option<u64> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs() / 3600;
    (now <= MAX_HOUR).then_some(now)
}

// Only fixed source groups can produce a site. Never hash an arbitrary file
// name. A site is a coarse 16-line bucket within the group, zero if unknown.
fn classify(file: &str, line: u32) -> (Module, u16) {
    use Module::*;
    let file = file.replace('\\', "/");
    let module = match file.strip_prefix("src/").unwrap_or_default() {
        "main.rs" | "build_info.rs" | "update.rs" | "update/bundle.rs" | "update/online.rs"
        | "update/github.rs" => Main,
        "terminal.rs"
        | "terminals.rs"
        | "terminal/batch.rs"
        | "terminal/batch/progress.rs"
        | "terminal/batch/progress/status.rs"
        | "terminal/output.rs"
        | "terminal/plan.rs" => Terminal,
        "mcp.rs" | "connection.rs" | "json_input.rs" => Mcp,
        "console.rs" | "console/bridge.rs" | "console/queue.rs" | "console/picker.rs" => Console,
        "catalog.rs" | "catalog/hints.rs" | "schema.rs" | "schema/constraints.rs" | "paging.rs" => {
            Catalog
        }
        "desktop.rs"
        | "plugin.rs"
        | "plugin_review.rs"
        | "plugin_review/rollup.rs"
        | "plugin_review/query.rs"
        | "plugin_review/coverage.rs"
        | "plugin/intake.rs"
        | "plugin/mapping.rs"
        | "editor.rs"
        | "editor/windows.rs"
        | "editor/save.rs"
        | "editor/save/group.rs"
        | "editor/workspace.rs"
        | "editor/map.rs"
        | "editor/viewport.rs" => Editor,
        "schematic.rs"
        | "schematic_index.rs"
        | "audit.rs"
        | "edit.rs"
        | "edit/batch_replace.rs"
        | "edit/batch_replace/inspect.rs"
        | "edit/drawing.rs"
        | "edit/module.rs"
        | "edit/connections.rs"
        | "report.rs"
        | "report/analysis.rs"
        | "report/html.rs"
        | "review.rs"
        | "review/archive.rs"
        | "review/archive/difference.rs"
        | "review/drc.rs"
        | "interfaces.rs"
        | "substitution.rs" => Schematic,
        "pcb.rs"
        | "pcb/assembly.rs"
        | "pcb/assembly/table.rs"
        | "pcb/assembly/package.rs"
        | "pcb/assembly/workbook.rs"
        | "pcb/arrange.rs"
        | "pcb/workflow.rs"
        | "pcb/write.rs"
        | "pcb/change.rs"
        | "pcb/audit.rs"
        | "pcb/audit/geometry.rs"
        | "pcb/export.rs"
        | "pcb/export/csv.rs"
        | "pcb/export/pads.rs"
        | "pcb/export/step.rs"
        | "pcb/pad_route.rs"
        | "pcb/pad_route/avoid.rs"
        | "pcb/pad_route/chamfer.rs"
        | "pcb/pad_route/group.rs"
        | "pcb/pad_route/multilayer.rs"
        | "pcb/route_pair.rs"
        | "pcb/route_bundle.rs"
        | "pcb/route_bundle/plan.rs"
        | "pcb/route_pair/geometry.rs"
        | "pcb/route_pair/tuning.rs"
        | "board_compare.rs"
        | "board_compare/cache.rs"
        | "board_compare/changes.rs"
        | "board_compare/review.rs"
        | "board_compare/review/targets.rs"
        | "board_compare/review_cache.rs"
        | "board_compare/footprint_diagnostics.rs"
        | "board_compare/native.rs"
        | "board_compare/native/receipt.rs"
        | "board_compare/eco.rs"
        | "board_compare/eco/eligibility.rs"
        | "board_compare/eco/evidence.rs"
        | "board_compare/eco/evidence/pad.rs"
        | "board_compare/eco/pad_net.rs"
        | "board_compare/compare.rs" => Pcb,
        "project.rs"
        | "sheets.rs"
        | "structure.rs"
        | "structure/evidence.rs"
        | "structure/recheck.rs"
        | "export.rs"
        | "export/formats.rs"
        | "export/transfer.rs" => Project,
        "parts.rs"
        | "parts/binding.rs"
        | "parts/compare.rs"
        | "parts/filters.rs"
        | "parts/library_create.rs"
        | "parts/library_create/continuation.rs"
        | "parts/library_create/design.rs"
        | "parts/library_create/evidence.rs"
        | "parts/library_create/pattern.rs"
        | "parts/library_place.rs"
        | "parts/library_place/evidence.rs"
        | "parts/library_place/previous.rs"
        | "parts/library_recheck.rs"
        | "parts/library_recheck/evidence.rs"
        | "parts/placement_check.rs"
        | "parts/placement_check/pins.rs"
        | "parts/placement_check/report.rs"
        | "parts/library_link.rs"
        | "parts/library_link/receipt.rs"
        | "parts/instance.rs"
        | "parts/library.rs"
        | "parts/quantity.rs"
        | "parts/select.rs" => Parts,
        "eprj.rs"
        | "eprj/batch.rs"
        | "eprj/batch/order.rs"
        | "eprj/batch/titles.rs"
        | "eprj/source.rs"
        | "eprj/log.rs"
        | "eprj/diff.rs"
        | "eprj/diff/revisions.rs"
        | "eprj/review.rs"
        | "eprj/library.rs"
        | "eprj/manifest.rs"
        | "eprj/requirements.rs"
        | "eprj/requirements/evidence.rs"
        | "eprj/compare_library.rs"
        | "eprj/compare_library/fields.rs"
        | "eprj/compare_library/terminals.rs"
        | "eprj/create.rs"
        | "eprj/create/design.rs"
        | "eprj/create/design/instances.rs"
        | "eprj/edit.rs"
        | "eprj/edit/attribute.rs"
        | "eprj/edit/output.rs"
        | "eprj/export.rs"
        | "eprj/export/materials.rs"
        | "eprj/board.rs"
        | "eprj/board/geometry.rs"
        | "eprj/board/links.rs"
        | "eprj/board_edit.rs"
        | "eprj/board_edit/batch.rs"
        | "eprj/board_edit/target.rs"
        | "eprj/connections.rs"
        | "eprj/connections/components.rs"
        | "eprj/connections/geometry.rs"
        | "eprj/connections/wires.rs"
        | "eprj/wiring.rs"
        | "eprj/wiring/impact.rs"
        | "eprj/wiring/patch.rs" => File,
        "state.rs"
        | "state/storage.rs"
        | "state/records.rs"
        | "state/observations.rs"
        | "state/recheck.rs"
        | "state/pcb_evidence.rs"
        | "state/removal.rs"
        | "state/replacement.rs"
        | "outputs.rs"
        | "outputs/local.rs" => State,
        "diagnostics/mod.rs"
        | "diagnostics/storage.rs"
        | "diagnostics/windows.rs"
        | "support.rs"
        | "support/defect.rs"
        | "support/windows.rs" => Diagnostics,
        _ => return (Other, 0),
    };
    (module, line.div_ceil(16).min(u16::MAX as u32) as u16)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    kind: Kind,
    version: String,
    revision: String,
    os: Os,
    arch: Arch,
    scene: Scene,
    module: Module,
    site: u16,
    hour_utc: u64,
}

impl Event {
    fn new(scene: Scene, location: Option<(&str, u32)>, hour_utc: u64) -> Self {
        let (module, site) =
            location.map_or((Module::Other, 0), |(file, line)| classify(file, line));
        let (os, arch) = platform();
        Self {
            kind: Kind::Panic,
            version: VERSION.to_owned(),
            revision: source_revision().to_owned(),
            os,
            arch,
            scene,
            module,
            site,
            hour_utc,
        }
    }
}

/// Replace the default hook: even stderr can be captured by a stdio client.
/// Includes recoverable panics caught at the worker boundary. Native faults,
/// process kills and runtime aborts may bypass this hook entirely.
pub(crate) fn install(scene: Scene) {
    let base = storage::root();
    panic::set_hook(Box::new(move |info| {
        static ACTIVE: AtomicBool = AtomicBool::new(false);
        if ACTIVE.swap(true, Ordering::Relaxed) {
            return;
        }
        if let (Some(base), Some(now)) = (&base, hour()) {
            let location = info.location().map(|p| (p.file(), p.line()));
            storage::record(base, Event::new(scene, location, now));
        }
        ACTIVE.store(false, Ordering::Relaxed);
    }));
    storage::purge();
}

/// Manual, in-process inspection only. Neither a live session nor the
/// contents of a folder project are prerequisites for this snapshot.
pub(crate) fn probe() -> Value {
    let Ok(_guard) = crate::desktop::acquire(Channel::Cli) else {
        let mut result = snapshot(None, storage::root().as_deref());
        result["cli"] = json!("inactive");
        return result;
    };
    snapshot(
        crate::editor::candidate().as_deref(),
        storage::root().as_deref(),
    )
}

fn snapshot(candidate: Option<&Path>, root: Option<&Path>) -> Value {
    let count = |channel| {
        let (mut read, mut write) = (0, 0);
        for item in CATALOG.iter().filter(|item| item.channel == channel) {
            match item.access {
                Access::Read => read += 1,
                Access::Write => write += 1,
            }
        }
        json!({"read":read,"write":write})
    };
    let (os, arch) = platform();
    let (cli, cli_file_version) = storage::probe_candidate(candidate);
    let target_env = if cfg!(target_env = "msvc") {
        "msvc"
    } else if cfg!(target_env = "gnu") {
        "gnu"
    } else if cfg!(target_env = "musl") {
        "musl"
    } else {
        "other"
    };
    json!({
        "schema":2,"version":VERSION,"revision":source_revision(),"os":os,"arch":arch,
        "target_env":target_env,"pointer_bits":usize::BITS,
        "desktop":crate::build_info::DESKTOP,"debug":cfg!(debug_assertions),
        "panic":if cfg!(panic="abort") {"abort"} else {"unwind"},
        "storage":storage::status(root),"cli":if cli {"available"} else {"unavailable"},
        "cli_file_version":cli_file_version,
        "capabilities":{"local":count(Channel::Local),"cli":count(Channel::Cli),"file":count(Channel::File),"plugin":count(Channel::Plugin)}
    })
}

pub(crate) fn history() -> Value {
    let records = storage::history();
    json!({"schema":1,"status":records.status,"events":records.events,
        "limit":LIMIT,"retention_days":HOURS/24})
}

pub(crate) fn clear() -> Value {
    let records = storage::clear();
    json!({"schema":1,"status":records.status,"removed":records.removed})
}
