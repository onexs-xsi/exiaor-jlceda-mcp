//! A bounded, read-only projection of one native tab. It is deliberately
//! independent of viewport zoom, exported artwork and manufacturing data.
use std::collections::BTreeMap;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::{INVALID_REPLY, Info, query, workspace::Bound};
use crate::{
    catalog::{Action, Outcome, Problem},
    outputs::sha256,
    paging::Paging,
    schematic::invalid,
};

const MAP: &str = concat!(
    include_str!("desktop.js"),
    "\n",
    include_str!("current_document.js"),
    "\n",
    include_str!("source_guard.js"),
    "\n",
    include_str!("canvas_source.js"),
    "\n",
    include_str!("map.js")
);

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// Aggregate counts, extent and coverage only.
    #[default]
    Summary,
    /// Page through mapped objects. Continuations need the original snapshot_id.
    Objects,
    /// Explicitly return the full filtered geometry for a local viewer. May be large.
    Canvas,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Family {
    Component,
    Marker,
    Pin,
    Wire,
    Text,
    Graphic,
    Pad,
    Via,
    Track,
    Outline,
    Arc,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct MapQuery {
    #[serde(flatten)]
    bound: Bound,
    /// Exact active project page or PCB UUID. This action never switches tabs.
    document_id: String,
    /// Optional tab_id from editor.tabs to disambiguate the current editor.
    tab_id: Option<String>,
    #[serde(default)]
    view: View,
    /// Match a mapped family. Arc geometry consists of endpoints only.
    family: Option<Family>,
    /// Exact native layer ID on a PCB.
    layer: Option<u32>,
    /// Exact net label, only on rows reporting a net.
    net: Option<String>,
    /// Case-insensitive text fragment in object ID, parent ID, label or net. Labels may be truncated to 128 characters.
    query: Option<String>,
    /// Intersect the displayed bounds [min_x,min_y,max_x,max_y]. Page coordinates in 10 mil, PCB in mil. Stroke widths are excluded.
    bounds: Option<[f64; 4]>,
    /// Bind the active tab, filters and complete set of mapped rows to a previous observation.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[0-9a-f]{64}$"))]
    expected_snapshot: Option<String>,
    /// Objects view only. First page is zero.
    #[serde(default)]
    offset: u32,
    /// Objects view only. Defaults to 20.
    #[schemars(range(min = 1, max = 100))]
    limit: Option<u32>,
}

const CHANGED: Problem = Problem {
    code: "map_changed",
    message: "The active document or its geometry changed. Check the current tab and read the map again from the beginning.",
};
const UNAVAILABLE: Problem = Problem {
    code: "map_unavailable",
    message: "The current tab or native geometry was unavailable. Check the active document in editor.tabs.",
};
const TOO_LARGE: Problem = Problem {
    code: "map_too_large",
    message: "The active document exceeds the geometry viewer limit. Use the document-specific paged inspection views.",
};

fn valid_bounds([x, y, u, v]: [f64; 4]) -> bool {
    x <= u
        && y <= v
        && [x, y, u, v]
            .iter()
            .all(|n| n.is_finite() && n.abs() <= 1e10)
}

fn extent(row: &Value) -> Option<[f64; 4]> {
    let data = row.get("data")?.as_array()?;
    let n = data.len();
    if n == 0 || n > 8192 || !n.is_multiple_of(2) {
        return None;
    }
    match row["shape"].as_str()? {
        "point" | "circle" if n == 2 => {}
        "box" | "endpoints" if n == 4 => {}
        "segments" if n.is_multiple_of(4) => {}
        "path" if n >= 4 => {}
        _ => return None,
    }
    let mut x = data[0].as_f64()?;
    let mut y = data[1].as_f64()?;
    let (mut u, mut v) = (x, y);
    for pair in data.as_chunks::<2>().0 {
        let (a, b) = (pair[0].as_f64()?, pair[1].as_f64()?);
        x = x.min(a);
        u = u.max(a);
        y = y.min(b);
        v = v.max(b);
    }
    if row["shape"] == "circle" {
        let r = row["radius"].as_f64().filter(|r| *r > 0.)?;
        x -= r;
        y -= r;
        u += r;
        v += r;
    }
    let b = [x, y, u, v];
    if !valid_bounds(b) {
        return None;
    }
    let observed: [f64; 4] = serde_json::from_value(row["bounds"].clone()).ok()?;
    (valid_bounds(observed)
        && b.iter()
            .zip(observed)
            .all(|(n, r)| (*n - r).abs() <= 1e-8_f64.max(n.abs() * 1e-12)))
    .then_some(b)
}

impl MapQuery {
    fn check(&self) -> Result<(), Problem> {
        if self.document_id.trim().is_empty()
            || self.tab_id.as_deref().is_some_and(|s| s.trim().is_empty())
            || self
                .query
                .as_deref()
                .is_some_and(|s| s.trim().is_empty() || s.chars().count() > 128)
            || self.net.as_deref().is_some_and(|s| s.chars().count() > 256)
            || self.bounds.is_some_and(|v| !valid_bounds(v))
            || self.expected_snapshot.as_deref().is_some_and(|s| {
                s.len() != 64
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
            || (self.view != View::Objects && (self.limit.is_some() || self.offset != 0))
            || self.offset > 0 && self.expected_snapshot.is_none()
        {
            return Err(invalid(
                "Specify the active document, ordered bounds, and optional filters. Use offset/limit only for objects. Supply expected_snapshot for continuation.",
            ));
        }
        Paging {
            offset: self.offset,
            limit: self.limit.unwrap_or(20),
        }
        .check()
    }

    fn finish(&self, info: &Info, raw: Value) -> Outcome {
        if let Some(issue) = raw["issue"].as_str() {
            return Err(match issue {
                "active_changed" | "map_changed" => CHANGED,
                "map_unavailable" => UNAVAILABLE,
                "map_too_large" => TOO_LARGE,
                _ => INVALID_REPLY,
            });
        }
        let doc = &raw["document"];
        if raw["source_stable"] != true
            || doc["id"] != self.document_id
            || doc["tab_id"].as_str().is_none_or(|s| s.trim().is_empty())
            || self.tab_id.as_deref().is_some_and(|x| doc["tab_id"] != x)
            || !matches!(
                (doc["kind"].as_str(), raw["units"].as_str()),
                (Some("page"), Some("10 mil")) | (Some("pcb"), Some("mil"))
            )
        {
            return Err(INVALID_REPLY);
        }
        if doc["kind"] == "page" && self.layer.is_some() {
            return Err(invalid("A layer filter only applies to an active PCB."));
        }
        let filters = json!({"family":self.family,"bounds":self.bounds,"query":self.query,"layer":self.layer,"net":self.net});
        let rows = raw["items"].as_array().ok_or(INVALID_REPLY)?;
        let coverage = raw["coverage"].as_array().ok_or(INVALID_REPLY)?;
        if rows.len() > 32000
            || coverage.is_empty()
            || coverage.len() > 16
            || coverage
                .iter()
                .map(|r| r["mapped"].as_u64().filter(|n| *n <= 32000))
                .sum::<Option<u64>>()
                != Some(rows.len() as u64)
        {
            return Err(INVALID_REPLY);
        }
        let digest = sha256(
            &serde_json::to_vec(&("native-map-v1", info, &filters, &raw))
                .map_err(|_| INVALID_REPLY)?,
        );
        if self
            .expected_snapshot
            .as_deref()
            .is_some_and(|s| s != digest)
        {
            return Err(CHANGED);
        }
        let query = self.query.as_ref().map(|s| s.to_lowercase());
        let mut counts = BTreeMap::<&str, usize>::new();
        let mut area: Option<[f64; 4]> = None;
        let mut matches = Vec::new();
        for r in rows {
            let kind = r["kind"].as_str().ok_or(INVALID_REPLY)?;
            let b = extent(r).ok_or(INVALID_REPLY)?;
            if !matches!(
                kind,
                "component"
                    | "marker"
                    | "pin"
                    | "wire"
                    | "text"
                    | "graphic"
                    | "pad"
                    | "via"
                    | "track"
                    | "outline"
                    | "arc"
            ) || r["id"].as_str().is_none_or(|s| s.trim().is_empty())
                || !r["unique_id"].is_boolean()
            {
                return Err(INVALID_REPLY);
            }
            if self.family.is_some() && filters["family"] != kind
                || self.layer.is_some_and(|n| r["layer"] != n)
                || self.net.as_deref().is_some_and(|s| r["net"] != s)
                || self
                    .bounds
                    .is_some_and(|[x, y, u, v]| x > b[2] || y > b[3] || u < b[0] || v < b[1])
                || query.as_ref().is_some_and(|needle| {
                    !["id", "owner_id", "label", "net"]
                        .iter()
                        .filter_map(|k| r.get(*k).and_then(Value::as_str))
                        .any(|s| s.to_lowercase().contains(needle))
                })
            {
                continue;
            }
            *counts.entry(kind).or_default() += 1;
            area = Some(area.map_or(b, |[x, y, u, v]| {
                [x.min(b[0]), y.min(b[1]), u.max(b[2]), v.max(b[3])]
            }));
            matches.push(r);
        }
        let mut out = match self.view {
            View::Summary => json!({"total":matches.len(),"items":[]}),
            View::Canvas => json!({"total":matches.len(),"items":matches}),
            View::Objects => Paging {
                offset: self.offset,
                limit: self.limit.unwrap_or(20),
            }
            .rows(&matches),
        };
        let result = json!({"editor":info,"document":doc,"view":self.view,"units":raw["units"],"source_stable":true,
            "snapshot_id":digest,"filters":filters,"counts":counts,"extent":area,"coverage":coverage,
            "mapped_before_filter":rows.len(),"scope":"Observed native coordinates only. Component bounds may fall back to anchors. Text anchors, pad centers, arc endpoints and mapped paths omit visual and electrical detail. No fills, symbol artwork, connectivity or clearance proof."});
        out.as_object_mut()
            .ok_or(INVALID_REPLY)?
            .extend(result.as_object().ok_or(INVALID_REPLY)?.clone());
        Ok(out)
    }
}

impl Action for MapQuery {
    async fn run(self) -> Outcome {
        self.check()?;
        let (info, raw) = query(
            &self.bound.target()?,
            MAP,
            json!({"document_id":self.document_id,"tab_id":self.tab_id}),
        )
        .await?;
        self.finish(&info, raw)
    }
}
