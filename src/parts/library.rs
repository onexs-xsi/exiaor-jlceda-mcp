//! Explicit library identity is required even for the default system catalog.
#[cfg(test)]
mod tests;

use super::{
    Action, INVALID_REPLY, Outcome, Paging, Problem, Target, editor, first, invalid, size,
};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const SCRIPT: &str = concat!(
    include_str!("../editor/parts_fields.js"),
    "\n",
    include_str!("../editor/parts_library.js")
);

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Libraries {
    /// Exact name of the open project.
    project: String,
    /// Exact UUID of this project from project.documents.
    project_id: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
enum AssetType {
    Device,
    Symbol,
    Footprint,
    /// 3D model metadata only. No model files, rendering or placement.
    Model,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Properties {
    /// Device name.
    #[schemars(length(min = 1, max = 128))]
    name: Option<String>,
    /// Native partNumber criterion. Does not establish a manufacturer or supplier code.
    #[schemars(length(min = 1, max = 128))]
    part_number: Option<String>,
    /// Native supplierId, e.g. C25804.
    #[schemars(length(min = 1, max = 128))]
    supplier_id: Option<String>,
    /// Native value field, not an engineering range.
    #[schemars(length(min = 1, max = 128))]
    value: Option<String>,
    /// Associated symbol name.
    #[schemars(length(min = 1, max = 128))]
    symbol_name: Option<String>,
    /// Associated footprint name.
    #[schemars(length(min = 1, max = 128))]
    footprint_name: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
#[schemars(transform=search_modes)]
pub struct Assets {
    #[serde(flatten)]
    target: Libraries,
    /// Exact system or project library_id returned by parts.libraries in this project.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    library_id: String,
    asset_type: AssetType,
    /// Nonblank keyword for native search. Omit when using properties. The desktop client may contact the library provider.
    #[schemars(length(min = 1, max = 128))]
    query: Option<String>,
    /// Native property search for system devices only. Supply at least one nonblank criterion instead of query.
    properties: Option<Properties>,
    /// Native result page, starting at 1. This is not an inventory of the whole library.
    #[serde(default = "first")]
    #[schemars(range(min = 1))]
    page: u32,
    /// Results requested on this page.
    #[serde(default = "size")]
    #[schemars(range(min = 1, max = 50))]
    page_size: u32,
}

fn search_modes(schema: &mut schemars::Schema) {
    schema.insert("oneOf".into(),json!([
        {"required":["query"],"properties":{"query":{"type":"string","pattern":r"\S"},"properties":{"type":"null"}}},
        {"required":["properties"],"properties":{"asset_type":{"const":"device"},"query":{"type":"null"},
            "properties":{"type":"object","minProperties":1}}}
    ]));
}

#[derive(Default, Deserialize, Serialize, schemars::JsonSchema, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Detail {
    /// Selected metadata and declared references. Project devices may be identified only by a unique project inventory hit when get returns no item. See identity_evidence.
    #[default]
    Summary,
    /// Symbol only. Local pin coordinates and lengths in 10 mil, rotation in degrees.
    Pins,
    /// Footprint only. Local pad positions and sizes in mil, rotation in degrees.
    Pads,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Asset {
    #[serde(flatten)]
    target: Libraries,
    /// Exact system or project library_id returned by parts.libraries in this project.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    library_id: String,
    asset_type: AssetType,
    /// Exact object UUID in this library. A placed primitive ID or a supplier code will not resolve it.
    #[schemars(regex(pattern = "^[a-zA-Z0-9_-]{1,128}$"))]
    id: String,
    #[serde(default)]
    view: Detail,
    /// Only for pins. Required for a multi-unit symbol. See sub_parts in summary.
    #[schemars(length(min = 1, max = 160))]
    sub_part: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

pub(super) fn identifier(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub(super) fn text(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && s.chars().count() <= max && !s.contains(char::is_control)
}

pub(super) fn check(data: &Value, input: &Value) -> Result<(), Problem> {
    if let Some(issue) = data["issue"].as_str() {
        return Err(match issue {
            "library_unavailable" => Problem {
                code: "library_unavailable",
                message: "Select an available project or system library_id from parts.libraries in this window.",
            },
            "library_changed" => Problem {
                code: "library_changed",
                message: "The library selection changed. Read parts.libraries again.",
            },
            "library_query_failed" => Problem {
                code: "library_query_failed",
                message: "The desktop client could not query this library for the selected object type. No other library was tried.",
            },
            "system_properties_required" => invalid(
                "Use properties only for system-library devices. Use query for the project library or other object types.",
            ),
            "asset_unavailable" => Problem {
                code: "asset_unavailable",
                message: "The requested object could not be obtained in this library. Check its asset_type and id.",
            },
            "asset_identity_mismatch" => Problem {
                code: "asset_identity_mismatch",
                message: "The host did not confirm an unambiguous object and library identity. No items returned.",
            },
            "geometry_unavailable" => Problem {
                code: "geometry_unavailable",
                message: "No confirmed local geometry is available for this object and unit.",
            },
            "unit_unresolved" => Problem {
                code: "unit_unresolved",
                message: "Use view=summary, then select an exact and unique sub_part for a multi-unit symbol.",
            },
            _ => INVALID_REPLY,
        });
    }
    if !data["observed_at"].is_string() || !data["items"].is_array() {
        return Err(INVALID_REPLY);
    }
    if input["op"] != "libraries"
        && (!matches!(data["role"].as_str(), Some("project" | "system"))
            || data["library_id"] != input["library_id"]
            || data["asset_type"] != input["asset_type"])
    {
        return Err(INVALID_REPLY);
    }
    if input["op"] == "get" {
        let worker = data["role"] == "project" && data["library_id"] == "project";
        let supported = match data["identity_evidence"].as_str() {
            Some("get") => true,
            Some("project_search") => {
                worker && input["asset_type"] == "device" && input["view"] == "summary"
            }
            Some("project_search_and_get") => {
                worker
                    && input["asset_type"] != "model"
                    && data["asset"]["name"].as_str().is_some_and(|s| text(s, 160))
            }
            _ => false,
        };
        if !supported {
            return Err(INVALID_REPLY);
        }
    }
    Ok(())
}

impl Libraries {
    pub(super) fn target(&self) -> Result<Target, Problem> {
        if self.project.trim().is_empty() || self.project_id.trim().is_empty() {
            return Err(invalid("Supply the exact project name and project_id."));
        }
        Ok(Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        })
    }
    async fn read(&self, input: Value) -> Outcome {
        let target = self.target()?;
        let (info, mut data) = editor::query(&target, SCRIPT, input.clone()).await?;
        check(&data, &input)?;
        data["editor"] = json!(info);
        Ok(data)
    }
}

impl Action for Libraries {
    async fn run(self) -> Outcome {
        let mut data = self.read(json!({"op":"libraries"})).await?;
        let rows = data["items"].as_array().ok_or(INVALID_REPLY)?;
        if rows.len() != 2
            || rows[0]["role"] != "project"
            || rows[1]["role"] != "system"
            || rows.iter().any(|r| match r["status"].as_str() {
                Some("available") => !r["library_id"].as_str().is_some_and(identifier),
                Some("unavailable" | "ambiguous") => !r["library_id"].is_null(),
                _ => true,
            })
            || (rows[0]["library_id"].is_string() && rows[0]["library_id"] == rows[1]["library_id"])
        {
            return Err(INVALID_REPLY);
        }
        data["scope"] = json!(
            "Current project and system library identifiers only. An available ID does not guarantee access to every object type."
        );
        Ok(data)
    }
}

impl Assets {
    fn validate(&self) -> Result<(), Problem> {
        if !identifier(&self.library_id) || self.page == 0 || !(1..=50).contains(&self.page_size) {
            return Err(invalid(
                "Use an explicit library_id, page >= 1 and page_size from 1 to 50.",
            ));
        }
        match (&self.query, &self.properties) {
            (Some(q), None) if text(q, 128) => Ok(()),
            (None, Some(p)) if self.asset_type == AssetType::Device => {
                let fields = [
                    &p.name,
                    &p.part_number,
                    &p.supplier_id,
                    &p.value,
                    &p.symbol_name,
                    &p.footprint_name,
                ];
                if fields.iter().all(|f| f.is_none())
                    || fields
                        .into_iter()
                        .flatten()
                        .any(|s| !text(s, 128) || s.trim() != s)
                {
                    return Err(invalid(
                        "Supply one or more native property fields, each 1 to 128 characters without surrounding whitespace.",
                    ));
                }
                Ok(())
            }
            _ => Err(invalid(
                "Use one nonblank query up to 128 characters or properties for system devices, never both.",
            )),
        }
    }
}

impl Action for Assets {
    async fn run(self) -> Outcome {
        self.validate()?;
        let input = json!({
            "op":"search", "library_id":self.library_id, "asset_type":self.asset_type,
            "query":self.query, "properties":self.properties, "page":self.page, "page_size":self.page_size
        });
        let mut data = self.target.read(input).await?;
        let items = data["items"].as_array().ok_or(INVALID_REPLY)?;
        if self.properties.is_some() && data["role"] != "system"
            || items.len() > self.page_size as usize
            || items
                .iter()
                .any(|item| !item["id"].as_str().is_some_and(identifier))
        {
            return Err(INVALID_REPLY);
        }
        data["may_have_more"] = json!(items.len() == self.page_size as usize);
        data["page"] = json!(self.page);
        data["page_size"] = json!(self.page_size);
        data["search_mode"] = json!(if self.properties.is_some() {
            "properties"
        } else {
            "keyword"
        });
        data["scope"] = json!(
            "One native search page in the selected library. Search hits are candidates. Confirm an object with parts.asset. The host may use the network."
        );
        Ok(data)
    }
}

impl Asset {
    fn validate(&self) -> Result<(), Problem> {
        self.paging.check()?;
        if !identifier(&self.library_id) || !identifier(&self.id) {
            return Err(invalid(
                "Use the exact library_id and object id from library results.",
            ));
        }
        if (self.view == Detail::Pins && self.asset_type != AssetType::Symbol)
            || (self.view == Detail::Pads && self.asset_type != AssetType::Footprint)
            || self
                .sub_part
                .as_deref()
                .is_some_and(|s| self.view != Detail::Pins || !text(s, 160))
        {
            return Err(invalid(
                "Use pins and optional sub_part only for symbols, pads only for footprints, or summary for any asset.",
            ));
        }
        Ok(())
    }

    fn report(&self, mut data: Value) -> Outcome {
        let total = data["total"].as_u64().ok_or(INVALID_REPLY)?;
        let count = data["items"].as_array().ok_or(INVALID_REPLY)?.len() as u64;
        let offset = u64::from(self.paging.offset);
        if data["asset"]["id"] != self.id
            || total > u64::from(u32::MAX)
            || count
                != total
                    .saturating_sub(offset)
                    .min(u64::from(self.paging.limit))
            || (self.view == Detail::Summary
                && (total != 1
                    || count == 1
                        && (data["items"][0]["id"] != self.id
                            || data["items"][0]["name"] != data["asset"]["name"])))
            || self
                .sub_part
                .as_ref()
                .is_some_and(|s| data["asset"]["selected_sub_part"].as_str() != Some(s.as_str()))
        {
            return Err(INVALID_REPLY);
        }
        data["offset"] = json!(offset);
        data["next_offset"] = json!((offset + count < total).then_some(offset + count));
        data["view"] = json!(self.view);
        data["units"] = match self.view {
            Detail::Summary => Value::Null,
            Detail::Pins => json!({"symbol":"10 mil","rotation":"deg"}),
            Detail::Pads => json!({"footprint":"mil","rotation":"deg"}),
        };
        data["scope"] = json!(
            "Selected library object only. identity_evidence: get = direct detail, project_search = unique device inventory row only, project_search_and_get = project inventory and detail agree on ID, name and owner. Links remain declarations. Geometry uses local anchors. No board placement, model data or assembly verification. The host may use the network."
        );
        Ok(data)
    }
}

impl Action for Asset {
    async fn run(self) -> Outcome {
        self.validate()?;
        let input = json!({
            "op":"get", "library_id":self.library_id, "asset_type":self.asset_type,
            "id":self.id, "sub_part":self.sub_part, "view":self.view,
            "offset":self.paging.offset, "limit":self.paging.limit
        });
        let data = self.target.read(input).await?;
        self.report(data)
    }
}
