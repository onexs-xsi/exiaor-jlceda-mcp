//! Request an image only when a caller needs pixels or geometry. Keep PNG
//! bytes out of discovery, session history and the MCP textual result.
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{INVALID_REPLY, Info, query, workspace::Bound};
use crate::{
    catalog::{Action, Outcome, Problem},
    outputs::sha256,
    pcb::export::png_size,
    schematic::invalid,
};

const VIEWPORT: &str = concat!(
    include_str!("desktop.js"),
    "\n",
    include_str!("current_document.js"),
    "\n",
    include_str!("source_guard.js"),
    "\n",
    include_str!("canvas_source.js"),
    "\n",
    include_str!("viewport.js")
);
const GEOMETRY: &str = concat!(
    include_str!("desktop.js"),
    "\n",
    include_str!("current_document.js"),
    "\n",
    include_str!("source_guard.js"),
    "\n",
    include_str!("canvas_source.js"),
    "\n",
    include_str!("map.js"),
    "\n",
    include_str!("geometry.js"),
    "\n",
    include_str!("viewport.js")
);
const MAX_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Default, PartialEq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Mode {
    /// Visible native pixels, at the existing zoom. Rendering may lag the source.
    #[default]
    Native,
    /// Offscreen visualization of observed placements, centers and paths.
    Geometry,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Viewport {
    #[serde(flatten)]
    bound: Bound,
    /// Exact ID of the active page or PCB in this project.
    document_id: String,
    /// Optional current tab ID from editor.tabs.
    tab_id: Option<String>,
    /// Defaults to native. Use geometry for an overview independent of the current zoom.
    #[serde(default)]
    mode: Mode,
    /// Geometry only. Crop to [min_x, min_y, max_x, max_y] in native units (10 mil on pages, mil on PCB).
    bounds: Option<[f64; 4]>,
    /// Geometry on PCB only. Show objects with exactly this observed layer ID.
    layer: Option<u32>,
    /// Geometry only. Highlight an exact, nonempty native net name while keeping context visible.
    #[schemars(length(min = 1, max = 256))]
    highlight_net: Option<String>,
    /// Geometry only. Try to place non-overlapping device and marker labels. Default true.
    labels: Option<bool>,
}

const CHANGED: Problem = Problem {
    code: "viewport_changed",
    message: "The active document, tab or its source changed. Check editor.tabs and retry the read on the intended target.",
};
const UNAVAILABLE: Problem = Problem {
    code: "viewport_unavailable",
    message: "Could not produce the requested PNG. Check the active drawing, its canvas and editor.map coverage.",
};
const TOO_LARGE: Problem = Problem {
    code: "viewport_too_large",
    message: "The native viewport exceeds 8 MiB, 32 megapixels or the observable source limit. Use editor.map for geometry.",
};

impl Viewport {
    fn finish(&self, info: &Info, mut raw: Value) -> Outcome {
        if let Some(issue) = raw["issue"].as_str() {
            return Err(match issue {
                "active_changed" | "map_changed" => CHANGED,
                "viewport_too_large" | "map_too_large" => TOO_LARGE,
                "viewport_unavailable" | "map_unavailable" => UNAVAILABLE,
                "geometry_filter" => {
                    return Err(invalid("Layer filtering is only available on a PCB."));
                }
                "geometry_no_net" => Problem {
                    code: "net_not_visible",
                    message: "No observed geometry with this exact net in the requested area and layer. Check editor.map or widen the view.",
                },
                "geometry_empty" => Problem {
                    code: "geometry_empty",
                    message: "No mapped objects intersect this area and layer. Inspect editor.map for available coverage.",
                },
                _ => INVALID_REPLY,
            });
        }
        let Value::String(encoded) = raw["encoded"].take() else {
            return Err(INVALID_REPLY);
        };
        let doc = &raw["document"];
        if raw["mode"] != json!(self.mode)
            || doc["id"] != self.document_id
            || !matches!(doc["kind"].as_str(), Some("page" | "pcb"))
            || doc["tab_id"].as_str().is_none_or(|x| x.trim().is_empty())
            || self.tab_id.as_deref().is_some_and(|s| doc["tab_id"] != s)
            || raw["source_stable"] != true
            || !raw["captured_at"].is_string()
        {
            return Err(INVALID_REPLY);
        }
        let bytes = STANDARD.decode(&encoded).map_err(|_| INVALID_REPLY)?;
        if bytes.len() > MAX_BYTES || raw["bytes"] != bytes.len() {
            return Err(INVALID_REPLY);
        }
        let png = png_size(&bytes).ok_or(UNAVAILABLE)?;
        let w = png["width_px"].as_u64().ok_or(INVALID_REPLY)?;
        let h = png["height_px"].as_u64().ok_or(INVALID_REPLY)?;
        if w > 16384 || h > 16384 || w * h > 32_000_000 {
            return Err(TOO_LARGE);
        }
        let mut result = json!({"editor":info,"document":doc,"source_stable":true,
            "captured_at":raw["captured_at"],"mime_type":"image/png","width_px":w,"height_px":h,
            "bytes":bytes.len(),"sha256":sha256(&bytes),"rendered_geometry_verified":false,
            "scope":"Visible native canvas at the current zoom. The display may lag behind the source. No pixel-to-geometry comparison."});
        result["mode"] = json!(self.mode);
        if self.mode == Mode::Geometry {
            let g = &raw["geometry"];
            let units = if doc["kind"] == "page" {
                "10 mil"
            } else {
                "mil"
            };
            let count = g["objects"].as_u64().ok_or(INVALID_REPLY)?;
            let hits = g["highlighted"].as_u64().ok_or(INVALID_REPLY)?;
            let area: [f64; 4] =
                serde_json::from_value(g["extent"].clone()).map_err(|_| INVALID_REPLY)?;
            let center: [f64; 2] =
                serde_json::from_value(g["center"].clone()).map_err(|_| INVALID_REPLY)?;
            if w != 1600
                || h != 1060
                || g["units"] != units
                || g["y_axis"] != "up"
                || g["origin_px"] != json!([815, 539])
                || g["pixels_per_unit"]
                    .as_f64()
                    .is_none_or(|n| !n.is_finite() || n <= 0.)
                || g["layer"] != json!(self.layer)
                || g["highlight_net"] != json!(self.highlight_net)
                || !(1..=32000).contains(&count)
                || hits > count
                || self.highlight_net.is_some() != (hits > 0)
                || g["labels"]
                    .as_u64()
                    .is_none_or(|n| n > 260 || n > count || self.labels == Some(false) && n != 0)
                || g["incomplete"].as_array().is_none_or(|rows| {
                    rows.len() > 32 || rows.iter().any(|s| s.as_str().is_none_or(|t| t.len() > 60))
                })
                || !area
                    .iter()
                    .chain(&center)
                    .all(|n| n.is_finite() && n.abs() <= 1e10)
                || area[2] < area[0]
                || area[3] < area[1]
                || self
                    .bounds
                    .is_some_and(|b| b.iter().zip(area).any(|(x, y)| (x - y).abs() > 1e-9))
            {
                return Err(INVALID_REPLY);
            }
            result["geometry"] = raw["geometry"].take();
            result["scope"] = json!(
                "Offscreen projection of observed native coordinates. Device bounds or anchors, pad centers, arc endpoints and selected paths only. Label placement is approximate. No symbol art, fill, route connectivity or clearance proof."
            );
        }
        result["png_base64"] = Value::String(encoded);
        Ok(result)
    }
}

impl Action for Viewport {
    async fn run(self) -> Outcome {
        if self.document_id.trim().is_empty()
            || self.tab_id.as_deref().is_some_and(|s| s.trim().is_empty())
        {
            return Err(invalid(
                "Specify the exact active document ID and omit tab_id unless it is known.",
            ));
        }
        if self.mode == Mode::Native
            && (self.bounds.is_some()
                || self.layer.is_some()
                || self.highlight_net.is_some()
                || self.labels.is_some())
        {
            return Err(invalid(
                "Set mode to geometry before supplying bounds, layer, highlight_net or labels.",
            ));
        }
        if self.bounds.is_some_and(|b| {
            b.iter().any(|v| !v.is_finite() || v.abs() > 1e10)
                || b[2] - b[0] < 1e-6
                || b[3] - b[1] < 1e-6
        }) || self.highlight_net.as_ref().is_some_and(|v| {
            v.trim().is_empty() || v.chars().count() > 256 || v.chars().any(char::is_control)
        }) {
            return Err(invalid(
                "Provide a positive geometry window and a nonblank native network name without control characters.",
            ));
        }
        let (info, raw) = query(
            &self.bound.target()?,
            if self.mode==Mode::Native {VIEWPORT} else {GEOMETRY},
            json!({"document_id":self.document_id,
            "tab_id":self.tab_id,"max_bytes":MAX_BYTES,"mode":self.mode,
            "bounds":self.bounds,"layer":self.layer,"highlight_net":self.highlight_net,"labels":self.labels}),
        )
        .await?;
        self.finish(&info, raw)
    }
}
