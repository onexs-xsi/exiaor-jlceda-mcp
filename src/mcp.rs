use std::sync::Mutex;

use rmcp::{
    ServerHandler, ServiceExt,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, Implementation, ServerCapabilities, ServerConfig},
    schemars, tool, tool_handler, tool_router,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{NAME, VERSION};

pub async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let server = Server {
        recent: Mutex::new(Vec::new()),
    };
    let service = server.serve(rmcp::transport::stdio()).await?;
    service.waiting().await?;
    Ok(())
}

struct Server {
    // Keep IDs for this stdio client only. Never retain arguments or results.
    recent: Mutex<Vec<&'static str>>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Search {
    /// Capability ID or keywords. Required unless recent is true.
    #[serde(default)]
    query: String,
    /// Only capabilities successfully read by this client, newest first.
    #[serde(default)]
    recent: bool,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Lookup {
    /// Exact capability ID.
    id: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Read {
    /// Exact capability ID. Discovery is optional.
    id: String,
    /// Object matching the capability's input schema.
    #[serde(default)]
    args: Map<String, Value>,
}

struct Capability {
    id: &'static str,
    summary: &'static str,
    keywords: &'static str,
}

const CATALOG: &[Capability] = &[Capability {
    id: "server.info",
    summary: "Read the local MCP server name and version. Does not contact EDA.",
    keywords: "server service mcp local version name 服务 本机 版本 服务版本",
}];

fn lookup(id: &str) -> Option<&'static Capability> {
    CATALOG.iter().find(|cap| cap.id == id)
}

fn failure(code: &str, message: &str) -> CallToolResult {
    CallToolResult::structured_error(json!({"code":code,"message":message}))
}

fn unknown_id() -> CallToolResult {
    failure(
        "unknown_capability",
        "Use eda_find with relevant keywords to find a supported ID.",
    )
}

#[tool_router]
impl Server {
    #[tool(
        description = "Find read capabilities by keywords or exact ID. Set recent=true to recall successful IDs from this connection. No EDA access.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn eda_find(&self, Parameters(search): Parameters<Search>) -> CallToolResult {
        let query = search.query.trim().to_lowercase();
        if !search.recent && query.is_empty() {
            return failure("missing_query", "Provide a query or set recent=true.");
        }
        let caps: Vec<_> = if search.recent {
            self.recent
                .lock()
                .unwrap()
                .iter()
                .filter_map(|id| lookup(id))
                .collect()
        } else {
            CATALOG.iter().collect()
        };
        let results: Vec<_> = caps
            .into_iter()
            .filter(|cap| {
                let text = format!("{} {}", cap.id, cap.keywords);
                query.split_whitespace().all(|term| text.contains(term))
            })
            .map(|cap| json!({"id":cap.id, "summary":cap.summary}))
            .collect();
        CallToolResult::structured(json!({"items":results}))
    }

    #[tool(
        description = "Describe one read capability, including its args schema and returned fields. Does not execute it.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    fn eda_schema(&self, Parameters(lookup_request): Parameters<Lookup>) -> CallToolResult {
        let Some(cap) = lookup(&lookup_request.id) else {
            return unknown_id();
        };
        CallToolResult::structured(json!({
            "id": cap.id, "description": cap.summary,
            "inputSchema": {"type":"object", "additionalProperties":false},
            "returns": ["name","version"]
        }))
    }

    #[tool(
        description = "Execute a known read capability by ID with its args object. Does not modify projects. Use eda_schema if the inputs are unknown.",
        annotations(read_only_hint = true, destructive_hint = false)
    )]
    async fn eda_read(&self, Parameters(read): Parameters<Read>) -> CallToolResult {
        let Some(cap) = lookup(&read.id) else {
            return unknown_id();
        };
        if !read.args.is_empty() {
            return failure("invalid_args", "server.info takes no arguments.");
        }
        let result = json!({"name":NAME, "version":VERSION});
        let mut recent = self.recent.lock().unwrap();
        recent.retain(|id| *id != cap.id);
        recent.insert(0, cap.id);
        CallToolResult::structured(result)
    }
}

#[tool_handler]
impl ServerHandler for Server {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(NAME, VERSION))
    }
}
