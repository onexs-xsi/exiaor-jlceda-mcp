//! Derive one portable review from the guarded native netlist, without
//! persisting the netlist or forwarding unrelated component properties.
mod analysis;
mod html;
#[cfg(test)]
mod tests;

use std::{collections::BTreeSet, io};

use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    export::{self, Destination},
    json_input::Unique,
    outputs,
    schematic::invalid,
};

const INVALID: Problem = Problem {
    code: "invalid_netlist",
    message: "The host returned an unrecognized netlist. No report published. Check the editor for a possible native save before retrying.",
};
const TOO_LARGE: Problem = Problem {
    code: "report_too_large",
    message: "The report exceeds the 32 MiB limit. No report published. Check the editor for a possible native save before reducing the report.",
};
const LIMIT: usize = 32 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Format {
    /// Self-contained Chinese report for offline reading and printing.
    Html,
    /// Structured review data, not the original netlist.
    Json,
}

impl Format {
    fn extension(self) -> &'static str {
        match self {
            Self::Html => "html",
            Self::Json => "json",
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct Expected {
    /// Exact, case-sensitive Supplier Part. List each code once.
    #[schemars(length(min = 1, max = 256))]
    supplier_part: String,
    /// Expected quantity for this code among explicit BOM inclusions. Zero is allowed.
    quantity: u32,
    /// Optional exact Manufacturer Part to compare on included records.
    #[schemars(length(min = 1, max = 256))]
    manufacturer_part: Option<String>,
    /// Optional exact FootprintName to compare on included records.
    #[schemars(length(min = 1, max = 256))]
    footprint: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Report {
    #[serde(flatten)]
    destination: Destination,
    format: Format,
    /// Review editor.save_scope and supply its scope_id. Getting the native netlist may save pending changes.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    confirmed_scope: String,
    /// Up to 500 exact supplier codes. Omitted codes are informational, not unexpected parts.
    #[serde(default)]
    #[schemars(length(max = 500))]
    expected: Vec<Expected>,
}

impl Report {
    fn validate(&self) -> Result<(), Problem> {
        self.destination.validate()?;
        if self.confirmed_scope.len() != 64
            || !self
                .confirmed_scope
                .bytes()
                .all(|b| matches!(b,b'0'..=b'9'|b'a'..=b'f'))
        {
            return Err(invalid(
                "Use the exact scope_id returned by editor.save_scope.",
            ));
        }
        let mut codes = BTreeSet::new();
        if self.expected.len() > 500
            || self.expected.iter().any(|r| {
                !codes.insert(&r.supplier_part)
                    || [
                        Some(&r.supplier_part),
                        r.manufacturer_part.as_ref(),
                        r.footprint.as_ref(),
                    ]
                    .into_iter()
                    .flatten()
                    .any(|s| {
                        s.is_empty()
                            || s.trim() != s
                            || s.chars().count() > 256
                            || s.contains(char::is_control)
                    })
            })
        {
            return Err(invalid(
                "Supply up to 500 distinct exact supplier_part values. Use nonblank fields up to 256 characters without surrounding whitespace or control characters.",
            ));
        }
        Ok(())
    }
}

// Both encoders must finish before any output is published.
struct Buffer(Vec<u8>);
impl io::Write for Buffer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > LIMIT - self.0.len() {
            return Err(io::Error::other("report too large"));
        }
        self.0.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn generate(
    bytes: &[u8],
    receipt: &mut Value,
    expected: &[Expected],
    format: Format,
) -> Result<Vec<u8>, Problem> {
    let Unique(doc) = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| INVALID)?;
    let editor = &receipt["editor"];
    let stable = &receipt["source_stability"];
    if !doc["projectId"].is_string()
        || doc["projectId"] != editor["project_id"]
        || doc["version"].as_str().is_none_or(|s| s.trim().is_empty())
        || !stable["started_at"].is_string()
        || !stable["finished_at"].is_string()
        || receipt["scope_basis"] != "schematic_context"
        || receipt["coverage_verified"] != false
    {
        return Err(INVALID);
    }
    let mut report = analysis::analyze(&doc, expected)?;
    let digest = outputs::sha256(bytes);
    // Use only the identities needed to trace the observation. No window IDs,
    // grant tokens, unrelated tab inventory, output paths or raw source.
    report["source"] = json!({
        "project":editor["project"],"project_id":editor["project_id"],"editor_version":editor["editor_version"],
        "schematic_id":receipt["schematic_id"],"active_page_id":receipt["page"]["id"],
        "active_page_name":receipt["page"]["name"],"context_pages":receipt["page_ids"].as_array().ok_or(INVALID)?.len(),
        "started_at":stable["started_at"],"finished_at":stable["finished_at"],
        "method":"getNetlistFile","netlist_sha256":digest,"netlist_version":doc["version"],
        "scope":"schematic_context","coverage_verified":false,"other_page_sources_verified":false,
        "host_saved":null,"explicit_save_requested":false,"drc_performed":false
    });
    let mut notes = vec![
        "以活动图页所在原理图为上下文。网表可能跨页，也可能省略不转入 PCB 的器件。仅核对了活动页源和图页清单，未证实整图覆盖。",
        "用量仅统计网表中明确加入 BOM 的器件记录，未核对原生 BOM 文件、采购库存或实际装配。相同料号按供应商、厂商、型号和封装分别列组。",
        "导出网表可能触发客户端保存。本次未显式请求保存，无法确定实际保存结果。下列观察不代表设计规则检查或电气验证结论。",
    ];
    if !expected.is_empty() {
        notes.push(
            "按供应商料号精确对照指定项。未列项不判异常。用量是可见记录数，料号缺失、分组不唯一或加入标志不明时，不能推定完整数量。"
        );
    }
    report["notes"] = json!(notes);
    let mut result = Buffer(Vec::new());
    match format {
        Format::Json => {
            serde_json::to_writer_pretty(&mut result, &report).map_err(|_| TOO_LARGE)?
        }
        Format::Html => html::render(&mut result, &report).map_err(|_| TOO_LARGE)?,
    }
    receipt
        .as_object_mut()
        .ok_or(INVALID)?
        .remove("format_check");
    if let Some(info) = receipt.as_object_mut().and_then(|r| r.remove("transfer")) {
        receipt["netlist_transfer"] = info;
    }
    receipt["netlist_bytes"] = json!(bytes.len());
    receipt["netlist_sha256"] = json!(digest);
    receipt["netlist_version"] = doc["version"].clone();
    receipt["summary"] = report["summary"].take();
    Ok(result.0)
}

impl Action for Report {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        self.validate()?;
        let extension = self.format.extension();
        let output = self.destination.output.clone();
        let path = outputs::check_file(&output, extension)?;
        let _lock = crate::state::project_lock(&self.destination.project_id)?;
        let (native, mut receipt) = self.destination.netlist(self.confirmed_scope).await?;
        let report = generate(&native, &mut receipt, &self.expected, self.format)?;
        export::publish(&output, &path, extension, &report, receipt)
            .map_err(export::publication_failure)
    }
}
