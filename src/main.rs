mod audit;
mod board_compare;
mod build_info;
mod catalog;
mod connection;
#[cfg(all(windows, feature = "desktop"))]
mod console;
#[cfg(all(test, not(all(windows, feature = "desktop"))))]
#[path = "console/queue.rs"]
mod console_queue;
mod desktop;
mod diagnostics;
mod edit;
mod editor;
mod eprj;
mod export;
mod interfaces;
mod json_input;
mod mcp;
mod outputs;
mod paging;
mod parts;
mod pcb;
mod plugin;
mod plugin_review;
mod project;
mod report;
mod review;
mod schema;
mod schematic;
mod schematic_index;
mod sheets;
mod state;
mod structure;
mod substitution;
mod support;
mod terminal;
mod terminals;
mod update;

use std::process::ExitCode;

const NAME: &str = env!("CARGO_PKG_NAME");
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let Some(args) = args.iter().map(|s| s.to_str()).collect::<Option<Vec<_>>>() else {
        return usage_error();
    };
    // Keep stdio free of panic text and separate an embedded console worker
    // from a server started by an MCP client.
    #[cfg(all(windows, feature = "desktop"))]
    if matches!(args.as_slice(), ["console"]) || (args.is_empty() && console::standalone()) {
        diagnostics::install(diagnostics::Scene::Console);
        return console::open();
    }
    diagnostics::install(if matches!(args.as_slice(), ["serve"]) {
        diagnostics::Scene::Serve
    } else {
        diagnostics::Scene::Terminal
    });
    match args.as_slice() {
        ["diagnostics", options @ ..] => return support::run(options),
        ["update", options @ ..] => return update::run(options),
        [] | ["--help" | "-h"] => help(),
        ["--version" | "-V"] => println!("{NAME} {VERSION}"),
        ["check"] => match connection::check().await {
            Ok(value) => println!("{value}"),
            Err(problem) => {
                eprintln!(
                    "{}",
                    serde_json::json!({"code":problem.code,"message":problem.message})
                );
                return ExitCode::FAILURE;
            }
        },
        ["check", ..] => {
            eprintln!(
                "{}",
                serde_json::json!({
                    "code":"invalid_arguments","message":"The check command takes no arguments."
                })
            );
            return ExitCode::from(2);
        }
        ["inspect", "--project", project] => return inspect(project, None, None).await,
        ["inspect", "--project", project, "--window-id", window] => {
            return inspect(project, None, Some(window)).await;
        }
        [
            "inspect",
            "--project",
            project,
            "--project-id",
            id,
            "--window-id",
            window,
        ]
        | [
            "inspect",
            "--project",
            project,
            "--window-id",
            window,
            "--project-id",
            id,
        ] => return inspect(project, Some(id), Some(window)).await,
        ["inspect", "--project", project, "--project-id", id] => {
            return inspect(project, Some(id), None).await;
        }
        ["find" | "schema" | "read" | "write" | "plan" | "batch", ..] => {
            return terminal::run(&args).await;
        }
        ["serve"] => {
            if let Err(error) = mcp::serve().await {
                eprintln!("MCP service failed: {error}");
                return ExitCode::FAILURE;
            }
        }
        _ => return usage_error(),
    }
    ExitCode::SUCCESS
}

async fn inspect(project: &str, id: Option<&str>, window: Option<&str>) -> ExitCode {
    let target = editor::Target {
        project: project.to_owned(),
        project_id: id.map(String::from),
        window_id: window.map(String::from),
    };
    match editor::inspect(&target).await {
        Ok(info) => {
            println!("{}", serde_json::json!(info));
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("{}: {}", err.code, err.message);
            ExitCode::FAILURE
        }
    }
}

fn usage_error() -> ExitCode {
    eprintln!("Invalid arguments. Run {NAME} --help.");
    ExitCode::from(2)
}

fn help() {
    println!(
        "{NAME} {VERSION}

Usage:
  {NAME} [--help | --version]
  {NAME} check
  {NAME} serve
  {NAME} inspect --project <name> [--project-id <id>] [--window-id <id>]

check     Verify stdio, four tools, version, revision, desktop build flag and shutdown.
          No EDA or external client required. Returns JSON on stdout or errors on stderr.
serve     Run the MCP server over stdio.
inspect   Read the editor version and project identity from a user-opened window.
          Match the exact project name. Use read editor.windows to disambiguate names.
          Optionally require the window_id and a known project ID.
          Set EXIAOR_JLCEDA_CLI to an absolute, trusted executable path if needed."
    );
    #[cfg(all(windows, feature = "desktop"))]
    println!("\n  {NAME} console\n\nconsole   Open the local Windows control panel.");
    terminal::help();
    support::help();
    update::help();
}
