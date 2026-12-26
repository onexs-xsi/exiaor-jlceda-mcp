use std::sync::Mutex;

use rmcp::{
    ServerHandler, ServiceExt,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, Implementation, ServerCapabilities, ServerConfig},
    schemars, tool, tool_handler, tool_router,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{
    NAME, VERSION,
    catalog::{Access, CATALOG, Channel, lookup},
};

pub async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    let server = Server::default();
    let service = server.serve(rmcp::transport::stdio()).await?;
    service.waiting().await?;
    Ok(())
}

#[derive(Default)]
pub(crate) struct Server {
    // Keep IDs for this stdio client only. Never retain arguments or results.
    recent: Mutex<Vec<&'static str>>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Search {
    /// Capability ID or keywords. Required unless recent is true.
    #[serde(default)]
    query: String,
    /// Only capabilities successfully used by this client, newest first.
    #[serde(default)]
    recent: bool,
    /// Filter by where a capability runs.
    channel: Option<Channel>,
    /// Restrict results to read or write operations.
    access: Option<Access>,
    /// Number of matching IDs to skip.
    #[serde(default)]
    offset: u32,
    /// Maximum number of summaries to return (1 to 25).
    #[serde(default = "default_limit")]
    #[schemars(range(min = 1, max = 25))]
    limit: u32,
}

fn default_limit() -> u32 {
    5
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Lookup {
    /// Exact capability ID.
    id: String,
    /// Optional exact operation from an eda_find result. Keeps outer request fields.
    kind: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Execute {
    /// Exact capability ID. Discovery is optional.
    id: String,
    /// Object matching the capability's input schema.
    #[serde(default)]
    args: Map<String, Value>,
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
        description = "Find IDs, summaries and execution tools by keywords, operation or exact ID. Pass a returned kind to eda_schema for focused inputs. Filter by channel or recent=true (this connection). Pass next_offset as offset for more. No EDA access.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    pub(crate) fn eda_find(&self, Parameters(search): Parameters<Search>) -> CallToolResult {
        let query = search.query.trim().to_lowercase();
        if !search.recent && query.is_empty() {
            return failure("missing_query", "Provide a query or set recent=true.");
        }
        if !(1..=25).contains(&search.limit) {
            return failure("invalid_limit", "limit must be between 1 and 25.");
        }
        let recent = self.recent.lock().unwrap().clone();
        let candidates: Vec<_> = if search.recent {
            recent.iter().filter_map(|id| lookup(id)).collect()
        } else {
            CATALOG.iter().collect()
        };
        let exact = lookup(&query);
        let matched: Vec<_> = candidates
            .into_iter()
            .filter(|cap| {
                search.channel.is_none_or(|c| c == cap.channel)
                    && search.access.is_none_or(|a| a == cap.access)
                    && exact.map_or_else(|| cap.matches(&query), |one| one.id == cap.id)
            })
            .collect();
        let items: Vec<_> = matched
            .iter()
            .skip(search.offset as usize)
            .take(search.limit as usize)
            .map(|cap| {
                let mut info = json!({
                  "id":cap.id,"summary":cap.summary,"channel":cap.channel,"tool":cap.access.tool()
                });
                if let Some(kind) = cap.matching_kind(&query) {
                    info["kind"] = json!(kind);
                }
                info
            })
            .collect();
        let end = search.offset as usize + items.len();
        CallToolResult::structured(
            json!({"items":items,"total":matched.len(),"next_offset":(end<matched.len()).then_some(end)}),
        )
    }

    #[tool(
        description = "Describe one capability, its execution tool, args schema and returned fields. Set kind for just one operation and its required wrappers. Does not execute it.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    pub(crate) fn eda_schema(
        &self,
        Parameters(lookup_request): Parameters<Lookup>,
    ) -> CallToolResult {
        let Some(cap) = lookup(&lookup_request.id) else {
            return unknown_id();
        };
        let mut info = json!({
            "id": cap.id, "description": cap.summary, "returns": cap.returns,
            "tool":cap.access.tool(), "channel":cap.channel
        });
        info["inputSchema"] = if let Some(kind) = lookup_request.kind {
            let focused = match crate::schema::focus(&cap.schema, &kind) {
                Ok(view) => view,
                Err(e) => return failure(e.code, e.message),
            };
            info["kind"] = json!(kind);
            focused
        } else {
            cap.schema.clone()
        };
        CallToolResult::structured(info)
    }

    #[tool(
        description = "Execute a known read capability by ID with its args object. Does not modify projects. Use eda_schema if the inputs are unknown.",
        annotations(read_only_hint = true, destructive_hint = false)
    )]
    pub(crate) async fn eda_read(
        &self,
        Parameters(request): Parameters<Execute>,
    ) -> CallToolResult {
        self.execute(request, Access::Read).await
    }

    #[tool(
        description = "Execute a known write capability with explicit arguments. May create files or folders, add or rename a page, open its tab, edit a drawing or save pending edits. Check eda_schema for the exact effect and required target.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            idempotent_hint = false
        )
    )]
    pub(crate) async fn eda_write(
        &self,
        Parameters(request): Parameters<Execute>,
    ) -> CallToolResult {
        self.execute(request, Access::Write).await
    }
}

impl Server {
    async fn execute(&self, read: Execute, access: Access) -> CallToolResult {
        let Some(cap) = lookup(&read.id) else {
            return unknown_id();
        };
        if access != cap.access {
            return failure(
                "wrong_tool",
                "Use the execution tool returned by eda_schema for this ID.",
            );
        }
        let result = match (cap.execute)(Value::Object(read.args)).await {
            Ok(value) => value,
            Err(err) => return failure(err.code, err.message),
        };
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
