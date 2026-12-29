use std::{
    hash::{BuildHasher, RandomState},
    sync::Mutex,
};

use rmcp::{
    ServerHandler, ServiceExt,
    handler::server::wrapper::Parameters,
    model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig},
    schemars, tool, tool_handler, tool_router,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

#[cfg(all(windows, feature = "desktop"))]
use crate::console::shutdown;

use crate::{
    NAME, VERSION,
    catalog::{Access, CATALOG, Capability, Channel, lookup},
};

pub async fn serve() -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(all(windows, feature = "desktop"))]
    let stop = shutdown::Stop::register().map(std::sync::Arc::new);
    let server = Server {
        mcp_stdio: true,
        #[cfg(all(windows, feature = "desktop"))]
        stop: stop.clone(),
        ..Server::default()
    };
    #[cfg(all(windows, feature = "desktop"))]
    if let Some(stop) = stop {
        let transport = (shutdown::input()?, tokio::io::stdout());
        // Include clients which started the process but have not initialized it.
        return tokio::select! {
            result = async {
                let service = server.serve(transport).await?;
                service.waiting().await?;
                Ok(())
            } => result,
            () = stop.wait() => Ok(()),
        };
    }
    let service = server.serve(rmcp::transport::stdio()).await?;
    service.waiting().await?;
    Ok(())
}

#[derive(Hash)]
struct Recent {
    id: &'static str,
    kind: Option<&'static str>,
    generation: Option<u64>,
}

#[derive(Default)]
pub(crate) struct Server {
    #[cfg(all(windows, feature = "desktop"))]
    stop: Option<std::sync::Arc<shutdown::Stop>>,
    // Only static catalog identifiers for this connection, never requests or results.
    recent: Mutex<Vec<Recent>>,
    // Scope revision tags to this connection, even for identical lists.
    recent_key: RandomState,
    // Only the MCP transport uses tool error flags for uncertain receipts
    // and a separate image block. Local clients handle the full JSON result.
    mcp_stdio: bool,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Search {
    /// Capability ID or keywords. Required unless recent is true.
    #[serde(default)]
    query: String,
    /// Successful IDs on this connection, newest first. Omit query for the last operation kind per ID.
    #[serde(default)]
    recent: bool,
    /// For recent=true, pass the previous page's recent_revision to detect list
    /// changes. On stale_recent, restart at offset zero without the revision.
    recent_revision: Option<String>,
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
    /// Exact operation or format from eda_find. When selector is format, execute with args.format, not args.kind.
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
        r#"Pass the exact ID in id, e.g. eda_read {"id":"server.info"}. Use eda_find to look up IDs."#,
    )
}

fn unknown_kind(cap: &Capability) -> CallToolResult {
    let kinds = cap.operation_kinds();
    if cap.selects_format() {
        return failure(
            "unknown_kind",
            &format!(
                "Omit kind or choose one format: {}. Execute with args.format.",
                kinds.join(", ")
            ),
        );
    }
    if kinds.is_empty() {
        return failure(
            "unknown_kind",
            "This capability has no operation selector. Omit kind.",
        );
    }
    failure(
        "unknown_kind",
        &format!("Omit kind or choose one of: {}.", kinds.join(", ")),
    )
}

fn describe_selection(info: &mut Value, cap: &Capability, kind: &str) {
    info["kind"] = json!(kind);
    if cap.selects_format() {
        info["selector"] = json!("format");
    }
}

#[tool_router]
impl Server {
    #[tool(
        description = "Find IDs, summaries and execution tools by keyword, operation or exact ID. Pass kind to eda_schema for focused inputs. Filter by channel or recent=true (this connection). Continue with offset=next_offset and recent_revision if returned. No EDA access.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    pub(crate) fn eda_find(&self, Parameters(search): Parameters<Search>) -> CallToolResult {
        if !search.recent && search.recent_revision.is_some() {
            return failure(
                "invalid_recent_revision",
                "Use recent_revision only with recent=true.",
            );
        }
        let query = search.query.trim().to_lowercase();
        if !search.recent && query.is_empty() {
            return failure("missing_query", "Provide a query or set recent=true.");
        }
        if !(1..=25).contains(&search.limit) {
            return failure("invalid_limit", "limit must be between 1 and 25.");
        }
        // Discovery never opens EDA or starts the plugin. A missing or
        // corrupted preference must not conceal independent file operations.
        let selected = crate::desktop::selection().ok();
        let generation = selected.map(|s| s.generation);
        let plugin = selected.is_some_and(|s| {
            s.mode == crate::desktop::Mode::Plugin && crate::plugin::available(s.generation)
        });
        let (candidates, revision): (Vec<_>, _) = if search.recent {
            let recent = self.recent.lock().unwrap();
            // Compute the tag and copy the IDs under the same lock. Filters,
            // paging and user input are never part of the connection state.
            let tag = format!(
                "{:016x}",
                self.recent_key
                    .hash_one((recent.as_slice(), generation, plugin))
            );
            if search
                .recent_revision
                .as_deref()
                .is_some_and(|old| old != tag)
            {
                return failure(
                    "stale_recent",
                    "Recent operations changed or this is a new connection. Restart at offset zero without recent_revision.",
                );
            }
            let entries = recent
                .iter()
                .filter(|entry| entry.generation.is_none() || entry.generation == generation)
                .filter_map(|entry| lookup(entry.id).map(|cap| (cap, entry.kind)))
                .collect();
            (entries, Some(tag))
        } else {
            (CATALOG.iter().map(|cap| (cap, None)).collect(), None)
        };
        let exact = lookup(&query);
        let matched: Vec<_> = candidates
            .into_iter()
            .filter(|(cap, _)| {
                (match cap.channel {
                    Channel::Cli => selected.is_some_and(|s| s.allows(Channel::Cli)),
                    Channel::Plugin => plugin,
                    _ => true,
                }) && search.channel.is_none_or(|c| c == cap.channel)
                    && search.access.is_none_or(|a| a == cap.access)
                    && exact.map_or_else(|| cap.matches(&query), |one| one.id == cap.id)
            })
            .collect();
        let items: Vec<_> = matched
            .iter()
            .skip(search.offset as usize)
            .take(search.limit as usize)
            .map(|(cap, previous)| {
                let mut info = json!({
                  "id":cap.id,"summary":cap.summary,"channel":cap.channel,"tool":cap.access.tool()
                });
                let kind = if query.is_empty() {
                    *previous
                } else {
                    cap.matching_kind(&query)
                };
                if let Some(kind) = kind {
                    describe_selection(&mut info, cap, kind);
                }
                info
            })
            .collect();
        let end = search.offset as usize + items.len();
        let mut page = json!({
            "items":items,"total":matched.len(),"next_offset":(end<matched.len()).then_some(end)
        });
        if let Some(tag) = revision {
            page["recent_revision"] = json!(tag);
        }
        CallToolResult::structured(page)
    }

    #[tool(
        description = "Describe one capability, its tool, arguments and returned fields. Pass kind to focus on one operation or format while keeping required wrappers. Does not execute it.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    pub(crate) fn eda_schema(
        &self,
        Parameters(lookup_request): Parameters<Lookup>,
    ) -> CallToolResult {
        let Some(cap) = lookup(&lookup_request.id) else {
            return unknown_id();
        };
        if matches!(cap.channel, Channel::Cli | Channel::Plugin) {
            let active = match crate::desktop::acquire(cap.channel) {
                Ok(guard) => guard,
                Err(e) => return failure(e.code, e.message),
            };
            if cap.channel == Channel::Plugin
                && !crate::plugin::available(active.selected.generation)
            {
                return failure(
                    "plugin_unavailable",
                    "Connect the read-only extension and grant access in the desktop console first.",
                );
            }
        }
        let mut info = json!({
            "id": cap.id, "description": cap.summary, "returns": cap.returns,
            "tool":cap.access.tool(), "channel":cap.channel
        });
        info["inputSchema"] = if let Some(kind) = lookup_request.kind {
            let focused = match crate::schema::focused_input(cap, &kind) {
                Ok(view) => view,
                Err(e) if e.code == "unknown_kind" => return unknown_kind(cap),
                Err(e) => return failure(e.code, e.message),
            };
            describe_selection(&mut info, cap, &kind);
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
        description = "Execute a known write capability with explicit arguments. May create files, change tabs, selection or zoom, edit designs or save pending changes. Check eda_schema for the exact effect and required target.",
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

// Accept only exact static action names at known discriminator locations.
// The catalog tests check the allowlist against every focusable schema branch.
fn operation(cap: &Capability, args: &Value) -> Option<&'static str> {
    if cap.selects_format() {
        let requested = args.get("format")?.as_str()?;
        return cap
            .operation_kinds()
            .into_iter()
            .find(|&name| name == requested);
    }
    let input = match cap.access {
        Access::Read => args,
        Access::Write if matches!(cap.id, "editor.navigate" | "editor.view") => args,
        Access::Write => args.get("request")?,
    };
    let tag = match cap.id {
        "pcb.arrange" => &input["layout"],
        "project.page_preview"
        | "project.page_apply"
        | "project.structure_preview"
        | "project.structure_apply" => input,
        "schematic.preview" | "schematic.apply" if input["change"]["kind"] == "drawing" => {
            &input["change"]["edit"]
        }
        "editor.navigate"
        | "editor.view"
        | "schematic.preview"
        | "schematic.apply"
        | "pcb.preview"
        | "pcb.apply"
        | "file.board_preview"
        | "file.board_apply"
        | "file.wiring_preview"
        | "file.wiring" => &input["change"],
        _ => return None,
    };
    let kind = tag.get("kind")?.as_str()?;
    cap.matching_kind(kind).filter(|name| *name == kind)
}

pub(crate) const WRITE_UNVERIFIED: &str = "The write may have taken effect. Check the receipt and current target. Do not automatically retry or replay the batch.";

/// Only interpret the overall outcome on a write. Fields such as
/// project_verified on a local cancellation have independent meanings.
pub(crate) fn unverified_write(value: &Value) -> bool {
    value["verified"] == false
        || matches!(
            value["state"].as_str(),
            Some("unknown" | "partial" | "save_failed" | "rejected")
        )
}

impl Server {
    async fn execute(&self, read: Execute, access: Access) -> CallToolResult {
        let Some(cap) = lookup(&read.id) else {
            return unknown_id();
        };
        let guard = if matches!(cap.channel, Channel::Cli | Channel::Plugin) {
            if cap.channel == Channel::Plugin && access == Access::Write {
                return failure(
                    "plugin_read_only",
                    "The live plugin bridge only supports eda_read.",
                );
            }
            match crate::desktop::acquire(cap.channel) {
                Ok(guard) => Some(guard),
                Err(e) => return failure(e.code, e.message),
            }
        } else {
            None
        };
        if access != cap.access {
            let message = match cap.access {
                Access::Read => "Not dispatched. This ID requires eda_read (terminal: read).",
                Access::Write => {
                    "Not dispatched. Confirm the target and effects before using eda_write (terminal: write)."
                }
            };
            return failure("wrong_tool", message);
        }
        let args = Value::Object(read.args);
        let kind = operation(cap, &args);
        let task = (cap.execute)(args);
        let result = match if let Some(g) = guard.as_ref() {
            crate::desktop::GENERATION
                .scope(g.selected.generation, task)
                .await
        } else {
            task.await
        } {
            Ok(value) => value,
            Err(err) => return failure(err.code, err.message),
        };
        self.respond(cap, kind, result)
    }

    fn respond(
        &self,
        cap: &Capability,
        kind: Option<&'static str>,
        mut result: Value,
    ) -> CallToolResult {
        // An inconclusive receipt still carries evidence the caller needs.
        // Return it in the usual structured channel, without recording success.
        if cap.access == Access::Write && unverified_write(&result) {
            result["warning"] = json!(WRITE_UNVERIFIED);
            if self.mcp_stdio {
                result["code"] = json!("write_unverified");
                result["message"] = json!("Write outcome unverified. Do not replay.");
                return CallToolResult::structured_error(result);
            }
            return CallToolResult::structured(result);
        }
        let response = if self.mcp_stdio && cap.id == "editor.viewport" {
            viewport_response(result)
        } else {
            CallToolResult::structured(result)
        };
        if response.is_error == Some(true) {
            return response;
        }
        let mut recent = self.recent.lock().unwrap();
        recent.retain(|entry| entry.id != cap.id);
        let generation = if matches!(cap.channel, Channel::Cli | Channel::Plugin) {
            crate::desktop::selection().ok().map(|s| s.generation)
        } else {
            None
        };
        recent.insert(
            0,
            Recent {
                id: cap.id,
                kind,
                generation,
            },
        );
        response
    }
}

fn viewport_response(mut value: Value) -> CallToolResult {
    let Some(Value::String(encoded)) = value.as_object_mut().and_then(|v| v.remove("png_base64"))
    else {
        return failure("invalid_reply", "Missing image data.");
    };
    let mut response = CallToolResult::structured(value);
    response
        .content
        .push(ContentBlock::image(encoded, "image/png"));
    response
}

#[tool_handler]
impl ServerHandler for Server {
    // rmcp converts outer Parameters decode failures into text-only tool
    // errors. Those serde diagnostics can quote caller-owned keys and values.
    // All four application handlers already return structured failures.
    async fn call_tool(
        &self,
        request: rmcp::model::CallToolRequestParams,
        context: rmcp::service::RequestContext<rmcp::RoleServer>,
    ) -> Result<rmcp::model::CallToolResponse, rmcp::ErrorData> {
        #[cfg(all(windows, feature = "desktop"))]
        let _active = self.stop.as_ref().map(|stop| stop.enter());
        let call = rmcp::handler::server::tool::ToolCallContext::new(self, request, context);
        let guidance = match call.name() {
            "eda_find" => {
                "Provide a query string or recent:true. Check tools/list for channel, access and paging types."
            }
            "eda_schema" => {
                "Provide an exact capability ID in id and optionally one operation in kind. See tools/list."
            }
            _ => {
                "Use an exact capability ID in id. Put capability fields in the args object. See tools/list."
            }
        };
        let reply = Self::tool_router().call(call).await?;
        if let rmcp::model::CallToolResponse::Complete(result) = &reply
            && result.is_error == Some(true)
            && result.structured_content.is_none()
        {
            return Ok(failure("invalid_tool_args", guidance).into());
        }
        Ok(reply)
    }

    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(Implementation::new(NAME, VERSION))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembered_formats_are_known_top_level_values_and_only_follow_success() {
        let server = Server::default();
        for (id, fmt) in [
            ("pcb.export", "pick_place_xlsx"),
            ("pcb.export", "bom_xlsx"),
            ("pcb.export", "test_point_csv"),
            ("pcb.export", "test_point_xlsx"),
            ("schematic.export", "pdf"),
            ("file.export", "materials_csv"),
            ("schematic.report", "html"),
        ] {
            let cap = lookup(id).unwrap();
            let kind = operation(cap, &json!({"format":fmt}));
            assert_eq!(kind, Some(fmt));
            for wrong in [
                json!({"format":"PRIVATE_INPUT"}),
                json!({"kind":fmt}),
                json!({"request":{"format":fmt}}),
            ] {
                assert!(operation(cap, &wrong).is_none());
            }
            let _ = server.respond(cap, kind, json!({"readback_verified":true}));
            let recent = server.eda_find(Parameters(
                serde_json::from_value(json!({"recent":true})).unwrap(),
            ));
            let items = &recent.structured_content.unwrap()["items"][0];
            assert_eq!(items["id"], id);
            assert_eq!(items["kind"], fmt);
            assert_eq!(items["selector"], "format");
            let focused = server.eda_schema(Parameters(Lookup {
                id: id.to_owned(),
                kind: Some(fmt.to_owned()),
            }));
            let result = focused.structured_content.unwrap();
            assert_eq!(result["selector"], "format");
            assert_eq!(result["kind"], fmt);
            assert!(result["inputSchema"]["properties"].get("format").is_some());
            assert!(result["inputSchema"]["properties"].get("kind").is_none());
        }
    }

    #[test]
    fn uncertain_writes_keep_evidence_without_becoming_successful_recent_calls() {
        let server = Server::default();
        let stdio = Server {
            mcp_stdio: true,
            ..Server::default()
        };
        for (id, kind, phase) in [
            ("editor.navigate", "open_document", "wait_ready"),
            ("editor.view", "set_selection", "select"),
        ] {
            let receipt = json!({"kind":kind,"phase":phase,"state":"unknown",
                "verified":false,"dispatched":true,"saved":false});
            let cap = lookup(id).unwrap();
            let local = server.respond(cap, Some(kind), receipt.clone());
            assert_ne!(local.is_error, Some(true));
            assert_eq!(
                local.structured_content.unwrap()["warning"],
                WRITE_UNVERIFIED
            );
            let result = stdio.respond(cap, Some(kind), receipt);
            assert_eq!(result.is_error, Some(true));
            let v = result.structured_content.unwrap();
            assert_eq!(v["code"], "write_unverified");
            assert_eq!(v["message"], "Write outcome unverified. Do not replay.");
            assert_eq!(v["phase"], phase);
            assert_eq!(v["dispatched"], true);
            assert_eq!(v["warning"], WRITE_UNVERIFIED);
            let blocks = json!(result.content);
            assert_eq!(blocks.as_array().unwrap().len(), 1);
            assert_eq!(blocks[0]["text"], v.to_string());
        }
        assert!(server.recent.lock().unwrap().is_empty());
        assert!(stdio.recent.lock().unwrap().is_empty());
        assert!(unverified_write(&json!({"state":"unknown"})));
        assert!(unverified_write(&json!({"verified":false})));
        assert!(!unverified_write(
            &json!({"state":"cancelled","project_verified":false})
        ));
        assert!(!unverified_write(
            &json!({"applied":false,"saved":false,"active_restored":true})
        ));
        let status = stdio.respond(
            lookup("operation.status").unwrap(),
            None,
            json!({"state":"unknown"}),
        );
        assert_ne!(status.is_error, Some(true));
        assert_eq!(status.structured_content, Some(json!({"state":"unknown"})));
        assert_eq!(stdio.recent.lock().unwrap()[0].id, "operation.status");
    }

    #[test]
    fn viewport_is_one_image_and_never_repeated_in_text_or_structured_metadata() {
        let result = viewport_response(json!({"bytes":3,"png_base64":"QUJD"}));
        assert_eq!(result.structured_content, Some(json!({"bytes":3})));
        let content = json!(result.content);
        assert_eq!(content.as_array().unwrap().len(), 2);
        assert_eq!(content[0]["text"], r#"{"bytes":3}"#);
        assert_eq!(content[1]["type"], "image");
        assert_eq!(content[1]["data"], "QUJD");
    }

    #[test]
    fn recent_action_uses_exact_focusable_tags_only_at_their_expected_locations() {
        for (id, kind) in [
            ("editor.navigate", "activate_tab"),
            ("editor.view", "set_selection"),
        ] {
            assert_eq!(
                operation(lookup(id).unwrap(), &json!({"change":{"kind":kind}})),
                Some(kind)
            );
        }
        for (preview, apply, args, kind) in [
            (
                "project.page_preview",
                "project.page_apply",
                json!({"kind":"rename_page"}),
                "rename_page",
            ),
            (
                "schematic.preview",
                "schematic.apply",
                json!({"change":{"kind":"add_text"}}),
                "add_text",
            ),
            (
                "schematic.preview",
                "schematic.apply",
                json!({"change":{"kind":"drawing","edit":{"kind":"add_wire"}}}),
                "add_wire",
            ),
            (
                "pcb.preview",
                "pcb.apply",
                json!({"change":{"kind":"add_via"}}),
                "add_via",
            ),
            (
                "file.board_preview",
                "file.board_apply",
                json!({"change":{"kind":"via_size"}}),
                "via_size",
            ),
            (
                "file.wiring_preview",
                "file.wiring",
                json!({"change":{"kind":"rename_wire"}}),
                "rename_wire",
            ),
        ] {
            for (id, input) in [(preview, args.clone()), (apply, json!({"request":args}))] {
                let cap = lookup(id).unwrap();
                let remembered = operation(cap, &input).unwrap();
                assert_eq!(remembered, kind, "{id}");
                assert!(
                    crate::schema::focus(&cap.schema, remembered).is_ok(),
                    "{id}"
                );
            }
        }
        for (id, input) in [
            ("project.documents", json!({"kind":"page"})),
            ("project.documents", json!({"kind":"add_page"})),
            ("pcb.preview", json!({"kind":"add_via"})),
            ("pcb.preview", json!({"change":{"kind":"place_via"}})),
            ("pcb.preview", json!({"change":{"kind":"private-string"}})),
            ("schematic.apply", json!({"change":{"kind":"add_text"}})),
            (
                "schematic.preview",
                json!({"change":{"kind":"drawing","edit":{"kind":"other"}}}),
            ),
        ] {
            assert_eq!(operation(lookup(id).unwrap(), &input), None, "{id}");
        }
    }
}
