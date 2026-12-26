mod mcp;

use std::process::ExitCode;

const NAME: &str = env!("CARGO_PKG_NAME");
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match args.as_slice() {
        [] => help(),
        [flag] if flag == "--help" || flag == "-h" => help(),
        [flag] if flag == "--version" || flag == "-V" => println!("{NAME} {VERSION}"),
        [command] if command == "serve" => {
            if let Err(error) = mcp::serve().await {
                eprintln!("MCP service failed: {error}");
                return ExitCode::FAILURE;
            }
        }
        _ => {
            eprintln!("Invalid arguments. Run {NAME} --help.");
            return ExitCode::from(2);
        }
    }
    ExitCode::SUCCESS
}

fn help() {
    println!(
        "{NAME} {VERSION}\n\nUsage: {NAME} [--help | --version | serve]\n\n  serve    Run the MCP server over stdio"
    );
}
