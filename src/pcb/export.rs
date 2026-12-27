//! Export one native PCB artifact to a new local file and verify the bytes read back.
pub(super) mod csv;
mod pads;
mod step;
use crate::export::transfer::{self, crc32};
use std::{
    collections::{BTreeMap, HashSet},
    path::PathBuf,
};

#[cfg(test)]
use base64::{Engine, engine::general_purpose::STANDARD};
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Access, Action, Outcome, Problem},
    editor::{self, INVALID_REPLY, Target},
    outputs,
    schematic::invalid,
};

const SCRIPT: &str = concat!(
    include_str!("../editor/pcb_guard.js"),
    "\n",
    include_str!("../editor/source_guard.js"),
    "\n",
    include_str!("../editor/pcb_netlist.js"),
    "\n",
    include_str!("../export/workbook.js"),
    "\n",
    include_str!("../export/transfer.js"),
    "\n",
    include_str!("../editor/pcb_export.js")
);
const MAX_BYTES: usize = 10 * 1024 * 1024;
const MAX_STEP_BYTES: usize = 32 * 1024 * 1024;
const UNEXPECTED_FORMAT: Problem = Problem {
    code: "unexpected_format",
    message: "The native bytes did not match the requested file format. No output was published.",
};

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Format {
    /// PNG of the active tab's current visible rendering area, at its existing zoom.
    ViewportPng,
    /// The active PCB's native BOM CSV, preserving original encoding and host columns.
    BomCsv,
    /// Native PCB BOM workbook. Check its XLSX package, sheet links and checksums. BOM cells and component coverage are unverified.
    BomXlsx,
    /// Native test-point report CSV. Preserve the original native bytes. No coordinate unit is requested and board test-point coverage is unverified.
    TestPointCsv,
    /// Native test-point workbook. Check its XLSX package, sheet links and checksums. Test-point cells, inventory, units and origin are unverified.
    TestPointXlsx,
    /// Native placement CSV requested in mm. Summarize designators, sides, SMD flags, rotation and coordinate labels where available. Board coverage and origin are not compared.
    PickPlaceCsv,
    /// Native pick-and-place workbook requested in mm. Preserve its bytes and check ZIP members and sheet links. Coordinate cells, origin and placement coverage are unverified.
    PickPlaceXlsx,
    /// Native Gerber ZIP. Request mm, X/Y 4:5 and plated/non-plated drills. Publish only when recognized artwork declares the requested units and precision and recognized drills declare mm. Drill coordinate format and layer-stack completeness are unverified.
    GerberZip,
    /// Native STEP assembly with Component Model requested and height-based model generation disabled. The host may load linked models. STEP structure is checked; component coverage and mechanical placement are unverified.
    AssemblyStep,
    /// Active PCB native PADS declarations as a new .asc file. Preserve the first returned string in UTF-8, including any native BOM, line endings and header encoding declaration. Compare a second native read between stable PCB source observations. Does not save the board.
    PadsNetlistAsc,
}

impl Format {
    fn valid_origin(&self, stability: &Value) -> bool {
        let observed = stability.get("canvas_origin");
        if !matches!(
            self,
            Self::PickPlaceCsv | Self::PickPlaceXlsx | Self::GerberZip
        ) {
            return observed.is_none();
        }
        match observed {
            Some(Value::Null) => true,
            Some(Value::Object(origin)) => {
                origin.len() == 3
                    && origin.get("manufacturing_origin_verified") == Some(&Value::Bool(false))
                    && ["offset_x_mil", "offset_y_mil"].iter().all(|key| {
                        origin
                            .get(*key)
                            .and_then(Value::as_f64)
                            .is_some_and(f64::is_finite)
                    })
            }
            _ => false,
        }
    }
    fn extension(&self) -> &'static str {
        match self {
            Self::ViewportPng => "png",
            Self::BomCsv | Self::PickPlaceCsv | Self::TestPointCsv => "csv",
            Self::BomXlsx | Self::PickPlaceXlsx | Self::TestPointXlsx => "xlsx",
            Self::GerberZip => "zip",
            Self::AssemblyStep => "step",
            Self::PadsNetlistAsc => "asc",
        }
    }
    fn validate(&self, bytes: &[u8], content: &Value) -> Result<Value, Problem> {
        match self {
            Self::ViewportPng => {
                let mut r = png_size(bytes).ok_or(UNEXPECTED_FORMAT)?;
                if content["kind"] != "png_scanlines"
                    || content["filter_codes_verified"] != true
                    || content["inflated_bytes"].as_u64().unwrap_or_default() == 0
                {
                    return Err(UNEXPECTED_FORMAT);
                }
                r["scanline_filters_verified"] = json!(true);
                r["inflated_bytes"] = content["inflated_bytes"].clone();
                r["rendered_geometry_compared"] = json!(false);
                Ok(r)
            }
            Self::BomCsv => bom_csv(bytes).ok_or(UNEXPECTED_FORMAT),
            Self::TestPointCsv => csv::test_points(bytes).ok_or(UNEXPECTED_FORMAT),
            Self::PickPlaceCsv => csv::validate(bytes, true).ok_or(UNEXPECTED_FORMAT),
            Self::BomXlsx | Self::TestPointXlsx | Self::PickPlaceXlsx => {
                let mut check = crate::export::workbook(bytes, content).ok_or(UNEXPECTED_FORMAT)?;
                check["workbook_sheet_links_checked"] = json!(true);
                match self {
                    Self::PickPlaceXlsx => {
                        check["coordinate_unit_requested"] = json!("mm");
                        check["coordinate_units_evidence"] = json!("api_request_only");
                        check["coordinate_cells_checked"] = json!(false);
                        check["coordinate_origin_checked"] = json!(false);
                    }
                    _ => {
                        let points = matches!(self, Self::TestPointXlsx);
                        check["report_kind"] = json!(if points { "test_points" } else { "bom" });
                        check["report_cells_checked"] = json!(false);
                        if points {
                            check["test_point_inventory_compared"] = json!(false);
                            check["coordinate_origin_checked"] = json!(false);
                        }
                    }
                }
                Ok(check)
            }
            Self::GerberZip => gerber_zip(bytes, content).ok_or(UNEXPECTED_FORMAT),
            Self::AssemblyStep => step::validate(bytes),
            Self::PadsNetlistAsc => pads::validate(bytes, content).ok_or(UNEXPECTED_FORMAT),
        }
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Export {
    /// Exact name of the project in a visible desktop window.
    project: String,
    /// Optional window_id from editor.windows for this project name.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[a-f0-9]{64}$"))]
    window_id: Option<String>,
    /// Exact project UUID from project.documents.
    project_id: String,
    /// Exact active PCB UUID from project.documents. A different tab is never activated.
    pcb_id: String,
    format: Format,
    /// New absolute file path with the matching extension. Its parent directory must exist.
    output: PathBuf,
}

use crate::outputs::check_file as destination;

impl Action for Export {
    const ACCESS: Access = Access::Write;
    async fn run(self) -> Outcome {
        if [&self.project, &self.project_id, &self.pcb_id]
            .into_iter()
            .any(|v| v.trim().is_empty())
        {
            return Err(invalid(
                "Provide the project name, project UUID and active PCB UUID.",
            ));
        }
        let resolved = destination(&self.output, self.format.extension())?;
        let target = Target {
            window_id: self.window_id,
            project: self.project,
            project_id: Some(self.project_id),
        };
        let is_step = matches!(self.format, Format::AssemblyStep);
        let max_bytes = if is_step { MAX_STEP_BYTES } else { MAX_BYTES };
        let input = json!({"pcb_id":self.pcb_id,"format":self.format,"max_bytes":max_bytes});
        let (info, mut data) = if is_step {
            editor::query_assembly_step(&target, SCRIPT, input).await?
        } else {
            editor::query(&target, SCRIPT, input).await?
        };
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "transfer_too_large" => Problem {
                    code: "transfer_too_large",
                    message: "The compressed export still exceeds the desktop CLI reply budget. No file was published.",
                },
                "transfer_unavailable" => Problem {
                    code: "transfer_unavailable",
                    message: "The desktop could not compress this large export. No file was published.",
                },
                "no_active_pcb" => Problem {
                    code: "no_active_pcb",
                    message: "The selected project needs an active PCB editing tab.",
                },
                "pcb_changed" => Problem {
                    code: "pcb_changed",
                    message: "The active PCB or tab changed during the export.",
                },
                "pcb_origin_changed" => Problem {
                    code: "pcb_origin_changed",
                    message: "The active PCB canvas offset changed or was readable only once during export. No file was published. Recheck the selected board and its canvas origin.",
                },
                "no_file" => Problem {
                    code: "no_file",
                    message: "The desktop did not produce a nonempty file.",
                },
                "too_large" if is_step => Problem {
                    code: "too_large",
                    message: "The native STEP export exceeds 32 MiB. No file was published.",
                },
                "too_large" => Problem {
                    code: "too_large",
                    message: "The native PCB export exceeds 10 MiB.",
                },
                "export_revision_changed" => Problem {
                    code: "export_revision_changed",
                    message: "The active PCB source changed while the native export was running. No file was published.",
                },
                "invalid_file" => Problem {
                    code: "unexpected_format",
                    message: "Native file content could not be validated with the supported bounded decoder. No file was published.",
                },
                "pcb_netlist_format" => Problem {
                    code: "pcb_netlist_format",
                    message: "The active editor returned unsupported or incomplete PADS text. No .asc file was published.",
                },
                "pads_export_size" => Problem {
                    code: "pads_export_size",
                    message: "Native PADS text, its parsed declaration count, or its UTF-8 output exceeded the bounded export capacity.",
                },
                "pads_export_changed" => Problem {
                    code: "pads_export_changed",
                    message: "Two native PADS observations differed after normalizing declaration text and the native export clock. No file was published.",
                },
                "pads_export_unavailable" => Problem {
                    code: "pads_export_unavailable",
                    message: "The active editor could not read or fingerprint its native PADS text.",
                },
                "gerber_settings_mismatch" => Problem {
                    code: "gerber_settings_mismatch",
                    message: "Requested mm and Gerber X45Y45. Recognized members declare inches and artwork declares a different X/Y format. No file was published.",
                },
                "gerber_unit_mismatch" => Problem {
                    code: "gerber_unit_mismatch",
                    message: "Requested mm. At least one recognized artwork or drill member declares inches. No file was published.",
                },
                "gerber_precision_mismatch" => Problem {
                    code: "gerber_precision_mismatch",
                    message: "Requested Gerber X45Y45 (4 integer and 5 decimal digits per axis). At least one artwork member declares another format. No file was published.",
                },
                "gerber_declarations_conflict" => Problem {
                    code: "gerber_declarations_conflict",
                    message: "A manufacturing member contains conflicting unit or coordinate-format declarations. No file was published.",
                },
                "gerber_declaration_invalid" => Problem {
                    code: "gerber_declaration_invalid",
                    message: "An artwork unit or coordinate-format declaration has invalid or unsupported syntax. No file was published.",
                },
                "gerber_declarations_unknown" => Problem {
                    code: "gerber_declarations_unknown",
                    message: "A recognized manufacturing member lacks supported unit evidence or artwork X/Y coordinate-format evidence. No file was published.",
                },
                _ => INVALID_REPLY,
            });
        }
        if data["pcb"]["id"] != self.pcb_id
            || data["source_stability"]["body_equal"] != true
            || data["source_stability"]["canonical_header_equal"] != true
            || !data["source_stability"]["body_utf16_units"].is_u64()
        {
            return Err(editor::CHANGED);
        }
        if !self.format.valid_origin(&data["source_stability"]) {
            return Err(INVALID_REPLY);
        }
        let (bytes, transfer) = transfer::decode(&mut data, max_bytes)?;
        let format_check = self.format.validate(&bytes, &data["content"])?;
        let is_pads = matches!(self.format, Format::PadsNetlistAsc);
        if is_pads
            && data["source_stability"]["active_tab_id"]
                .as_str()
                .is_none_or(|v| v.trim().is_empty())
        {
            return Err(editor::CHANGED);
        }
        if resolved != destination(&self.output, self.format.extension())? {
            return Err(outputs::INVALID_PATH);
        }
        let hash = outputs::publish(&resolved, &bytes)?;
        let mut receipt = json!({"editor":info,"pcb":data["pcb"],"format":self.format,"output":self.output,
            "bytes":bytes.len(),"sha256":hash,"readback_verified":true,"source_stability":data["source_stability"],
            "transfer":transfer,"format_check":format_check});
        if is_pads {
            receipt["saved"] = json!(false);
            receipt["captured_at_unix_ms"] = receipt["format_check"]["captured_at_unix_ms"].clone();
        }
        if is_step {
            receipt["saved"] = json!(false);
        }
        Ok(receipt)
    }
}

pub(crate) fn bom_csv(bytes: &[u8]) -> Option<Value> {
    csv::validate(bytes, false)
}

pub(crate) fn png_size(bytes: &[u8]) -> Option<Value> {
    let mut chunks = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n")?;
    let mut size = None;
    let mut image_data = false;
    let mut palette = false;
    let mut ended_data = false;
    let (mut color, mut depth) = (0, 0);
    while chunks.len() >= 12 {
        let n = u32::from_be_bytes(chunks[..4].try_into().ok()?) as usize;
        let (chunk, rest) = chunks.split_at_checked(n.checked_add(12)?)?;
        if crc32(&chunk[4..8 + n]) != u32::from_be_bytes(chunk[8 + n..].try_into().ok()?) {
            return None;
        }
        if image_data && &chunk[4..8] != b"IDAT" {
            ended_data = true;
        }
        match &chunk[4..8] {
            b"IHDR" if size.is_none() && n == 13 => {
                let width = u32::from_be_bytes(chunk[8..12].try_into().ok()?);
                let height = u32::from_be_bytes(chunk[12..16].try_into().ok()?);
                if width == 0 || height == 0 {
                    return None;
                }
                depth = chunk[16];
                color = chunk[17];
                let legal = match color {
                    0 => [1, 2, 4, 8, 16].contains(&depth),
                    2 | 4 | 6 => [8, 16].contains(&depth),
                    3 => [1, 2, 4, 8].contains(&depth),
                    _ => false,
                };
                if !legal || chunk[18] != 0 || chunk[19] != 0 || chunk[20] > 1 {
                    return None;
                }
                size = Some(
                    json!({"view":"visible_canvas","width_px":width,"height_px":height,"chunk_crcs_verified":true}),
                );
            }
            _ if size.is_none() => return None,
            b"IHDR" => return None,
            b"PLTE" => {
                if palette
                    || image_data
                    || matches!(color, 0 | 4)
                    || n == 0
                    || n > 768
                    || !n.is_multiple_of(3)
                    || (color == 3 && n / 3 > 1usize << depth)
                {
                    return None;
                }
                palette = true;
            }
            b"IDAT" => {
                if ended_data || (color == 3 && !palette) {
                    return None;
                }
                image_data |= n > 0;
            }
            b"IEND"
                if n == 0
                    && rest.is_empty()
                    && image_data
                    && chunk[8..] == [0xae, 0x42, 0x60, 0x82] =>
            {
                return size;
            }
            b"IEND" => return None,
            _ if !chunk[4].is_ascii_lowercase() => return None,
            _ => {}
        }
        chunks = rest;
    }
    None
}

fn u16le(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(data.get(at..at + 2)?.try_into().ok()?))
}
fn u32le(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

// Match single-disk ZIP central-directory entries to their bounded local data.
// Cross-check the platform decoder's uncompressed member evidence against the native ZIP.
fn gerber_zip(bytes: &[u8], content: &Value) -> Option<Value> {
    if !bytes.starts_with(b"PK\x03\x04") {
        return None;
    }
    let tail = &bytes[bytes.len().saturating_sub(65535 + 22)..];
    let offset = tail.windows(4).rposition(|s| s == b"PK\x05\x06")? + bytes.len() - tail.len();
    let end = bytes.get(offset..)?;
    let count = u16le(end, 10)?;
    if end.len() != 22 + usize::from(u16le(end, 20)?)
        || u16le(end, 4)? != 0
        || u16le(end, 6)? != 0
        || count == 0
        || u16le(end, 8)? != count
    {
        return None;
    }
    let directory = u32le(end, 16)? as usize;
    let (locals, after) = bytes.split_at_checked(directory)?;
    let (mut entries, _) = after.split_at_checked(u32le(end, 12)? as usize)?;
    if directory.checked_add(entries.len())? != offset {
        return None;
    }
    let (mut gerbers, mut drills) = (0usize, 0usize);
    let mut ranges = Vec::new();
    let mut names = HashSet::new();
    if content["kind"] != "manufacturing_signatures" {
        return None;
    }
    let mut inspected = BTreeMap::new();
    for member in content["entries"].as_array()? {
        if inspected
            .insert(member["local_offset"].as_u64()?, member)
            .is_some()
        {
            return None;
        }
    }
    let mut units = BTreeMap::<&str, usize>::new();
    let mut artwork_formats = BTreeMap::<&str, usize>::new();
    let mut drill_units = BTreeMap::<&str, usize>::new();
    for _ in 0..count {
        if !entries.starts_with(b"PK\x01\x02") || u16le(entries, 34)? != 0 {
            return None;
        }
        let flags = u16le(entries, 8)?;
        let compression = u16le(entries, 10)?;
        if flags & 1 != 0 || !matches!(compression, 0 | 8) {
            return None;
        }
        let name_len = usize::from(u16le(entries, 28)?);
        let name = entries.get(46..46 + name_len)?;
        if name.is_empty()
            || !names.insert(name)
            || name[0] == b'/'
            || name.contains(&b'\\')
            || name.contains(&b':')
            || name.contains(&0)
            || name.split(|&c| c == b'/').any(|part| part == b"..")
        {
            return None;
        }
        let local_at = u32le(entries, 42)? as usize;
        let local = locals.get(local_at..)?;
        if !local.starts_with(b"PK\x03\x04")
            || u16le(local, 6)? != flags
            || u16le(local, 8)? != compression
            || usize::from(u16le(local, 26)?) != name_len
            || local.get(30..30 + name_len)? != name
        {
            return None;
        }
        let compressed = u32le(entries, 20)? as usize;
        let length = u32le(entries, 24)?;
        if (length > 0 && compressed == 0) || (compression == 0 && compressed != length as usize) {
            return None;
        }
        if flags & 8 == 0 && local.get(14..26)? != entries.get(16..28)? {
            return None;
        }
        let start = 30 + name_len + usize::from(u16le(local, 28)?);
        let mut local_end = start.checked_add(compressed)?;
        let rest = local.get(local_end..)?;
        if flags & 8 != 0 {
            let descriptor = rest.strip_prefix(b"PK\x07\x08").unwrap_or(rest);
            if descriptor.get(..12)? != entries.get(16..28)? {
                return None;
            }
            local_end += rest.len() - descriptor.len() + 12;
        }
        ranges.push((local_at, local_at.checked_add(local_end)?));
        let filename = name.rsplit(|&b| b == b'/').next()?;
        let checked = inspected.remove(&(local_at as u64))?;
        if checked["crc32"] != u32le(entries, 16)?
            || checked["uncompressed_bytes"] != length
            || (compression == 0
                && crc32(local.get(start..start + compressed)?) != u32le(entries, 16)?)
        {
            return None;
        }
        let expected_kind = if filename.contains(&b'.') {
            let ext = filename.rsplit(|&b| b == b'.').next()?.to_ascii_lowercase();
            match ext.as_slice() {
                b"gbr" | b"gko" | b"gtl" | b"gbl" | b"gbs" | b"gts" | b"gto" | b"gbo" | b"gtp"
                | b"gbp" | b"gml" | b"gdl" => Some("gerber"),
                b"drl" | b"xln" => Some("drill"),
                e if e
                    .strip_prefix(b"gm")
                    .or_else(|| e.strip_prefix(b"g"))
                    .is_some_and(|n| !n.is_empty() && n.iter().all(u8::is_ascii_digit)) =>
                {
                    Some("gerber")
                }
                _ => None,
            }
        } else {
            None
        };
        let kind = checked["kind"].as_str()?;
        if expected_kind.is_some_and(|expected| expected != kind)
            || (expected_kind.is_none()
                && kind != "auxiliary"
                && checked["identified_by"] != "content")
        {
            return None;
        }
        if matches!(kind, "gerber" | "drill") {
            let unit = checked["unit"].as_str()?;
            if length == 0 || unit != "mm" {
                return None;
            }
            *units.entry(unit).or_default() += 1;
            if kind == "gerber" {
                let format = checked["coordinate_format"].as_str()?;
                if format != "X45Y45" {
                    return None;
                }
                *artwork_formats.entry(format).or_default() += 1;
                gerbers += 1;
            } else {
                *drill_units.entry(unit).or_default() += 1;
                drills += 1;
            }
        } else if kind != "auxiliary" {
            return None;
        }
        let next =
            46 + name_len + usize::from(u16le(entries, 30)?) + usize::from(u16le(entries, 32)?);
        entries = entries.get(next..)?;
    }
    ranges.sort_unstable();
    (entries.is_empty() && inspected.is_empty() && gerbers>0 && ranges.windows(2).all(|r|r[0].1<=r[1].0)).then(||json!({"zip_entries":count,
        "recognized_gerber_files":gerbers,"recognized_drill_files":drills,"all_member_crcs_verified":true,"auxiliary_files_or_directories":usize::from(count)-gerbers-drills,
        "requested":{"unit":"mm","artwork_coordinate_format":"X45Y45","metallic_drilling_information":true,"non_metallic_drilling_information":true},
        "recognized_member_unit_counts":units,"artwork_coordinate_format_counts":artwork_formats,"drill_unit_counts":drill_units,
        "recognized_artwork_settings_match_request":true,"drill_coordinate_format_checked":false,"requested_drill_coverage_checked":false,
        "check":"ZIP structure, all member lengths and CRCs, recognized artwork units and X/Y format, recognized drill units and manufacturing terminators",
        "artwork_geometry_or_drill_positions_compared":false,"layer_stack_completeness_checked":false}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canvas_offset_evidence_is_explicit_for_coordinate_and_gerber_exports() {
        let known = json!({"canvas_origin":{"offset_x_mil":-1.5,"offset_y_mil":0,"manufacturing_origin_verified":false}});
        for format in [
            Format::PickPlaceCsv,
            Format::PickPlaceXlsx,
            Format::GerberZip,
        ] {
            assert!(format.valid_origin(&known));
            assert!(format.valid_origin(&json!({"canvas_origin": null})));
            assert!(!format.valid_origin(&json!({})));
            let mut bad = known.clone();
            bad["canvas_origin"]["manufacturing_origin_verified"] = json!(true);
            assert!(!format.valid_origin(&bad));
            bad = known.clone();
            bad["canvas_origin"]["offset_y_mil"] = json!("0");
            assert!(!format.valid_origin(&bad));
        }
        assert!(Format::BomCsv.valid_origin(&json!({})));
        assert!(!Format::ViewportPng.valid_origin(&known));
        for (format, ext) in [
            (Format::BomXlsx, "xlsx"),
            (Format::TestPointXlsx, "xlsx"),
            (Format::TestPointCsv, "csv"),
        ] {
            assert_eq!(format.extension(), ext);
            assert!(format.valid_origin(&json!({})));
            assert!(!format.valid_origin(&known));
            assert!(format.validate(b"not a report", &Value::Null).is_err());
        }
    }

    #[test]
    fn destination_refuses_traversal_or_remote_output_before_export() {
        use std::{fs, path::Path};
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("board.zip");
        let actual = destination(&path, "zip").unwrap();
        assert_eq!(
            actual.parent(),
            Some(fs::canonicalize(temp.path()).unwrap().as_path())
        );
        assert!(destination(&temp.path().join("sub").join("..").join("board.zip"), "zip").is_err());
        assert!(destination(Path::new("//example.invalid/share/board.zip"), "zip").is_err());
    }

    fn archive(names: &[&str]) -> (Vec<u8>, Value) {
        let mut data = Vec::new();
        let mut directory = Vec::new();
        let mut members = Vec::new();
        for name in names {
            let at = data.len() as u32;
            let drill = name.ends_with("DRL");
            let payload: &[u8] = if drill {
                b"M48\nMETRIC\n%\nM30"
            } else {
                b"%FSLAX45Y45*%\n%MOMM*%\nM02*"
            };
            members.push(
                json!({"local_offset":at,"uncompressed_bytes":payload.len(),"crc32":crc32(payload),
                "kind":if drill{"drill"}else{"gerber"},"unit":"mm","coordinate_format":if drill{None}else{Some("X45Y45")}}),
            );
            let mut local = [0u8; 30];
            local[..4].copy_from_slice(b"PK\x03\x04");
            local[4] = 20;
            local[14..18].copy_from_slice(&crc32(payload).to_le_bytes());
            local[18..22].copy_from_slice(&(payload.len() as u32).to_le_bytes());
            local[22..26].copy_from_slice(&(payload.len() as u32).to_le_bytes());
            local[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
            data.extend(local);
            data.extend(name.as_bytes());
            data.extend(payload);
            let mut central = [0u8; 46];
            central[..4].copy_from_slice(b"PK\x01\x02");
            central[4] = 20;
            central[6..28].copy_from_slice(&local[4..26]);
            central[28..30].copy_from_slice(&local[26..28]);
            central[42..46].copy_from_slice(&at.to_le_bytes());
            directory.extend(central);
            directory.extend(name.as_bytes());
        }
        let mut end = [0u8; 22];
        end[..4].copy_from_slice(b"PK\x05\x06");
        end[8..10].copy_from_slice(&(names.len() as u16).to_le_bytes());
        end[10..12].copy_from_slice(&(names.len() as u16).to_le_bytes());
        end[12..16].copy_from_slice(&(directory.len() as u32).to_le_bytes());
        end[16..20].copy_from_slice(&(data.len() as u32).to_le_bytes());
        data.extend(directory);
        data.extend(end);
        (
            data,
            json!({"kind":"manufacturing_signatures","entries":members}),
        )
    }

    #[test]
    fn gerber_requires_consistent_central_and_local_entries() {
        let (data, manifest) = archive(&["Gerber/Top.GTL", "Gerber/Plated.DRL"]);
        let report = gerber_zip(&data, &manifest).unwrap();
        assert_eq!(report["zip_entries"], 2);
        assert_eq!(report["recognized_drill_files"], 1);
        assert_eq!(report["requested"]["artwork_coordinate_format"], "X45Y45");
        assert_eq!(report["artwork_coordinate_format_counts"]["X45Y45"], 1);
        assert_eq!(report["drill_unit_counts"]["mm"], 1);
        assert_eq!(report["requested_drill_coverage_checked"], false);
        for name in ["table.csv", "../fake.gbr"] {
            let (bad, m) = archive(&[name]);
            assert!(gerber_zip(&bad, &m).is_none());
        }
        assert!(gerber_zip(&data[..data.len() - 1], &manifest).is_none());
        let mut corrupt = data.clone();
        corrupt[30 + "Gerber/Top.GTL".len()] ^= 1;
        assert!(gerber_zip(&corrupt, &manifest).is_none());
        let mut broken = data;
        broken[30] = b'X';
        assert!(gerber_zip(&broken, &manifest).is_none());
    }

    #[test]
    fn declarations_must_cover_each_recognized_artwork_and_drill_member() {
        let (data, manifest) = archive(&["top.gbr", "inner.G23", "plane.GM99", "holes.DRL"]);
        let report = gerber_zip(&data, &manifest).unwrap();
        assert_eq!(report["artwork_coordinate_format_counts"]["X45Y45"], 3);
        for (index, field, bad) in [
            (0, "unit", json!("inch")),
            (1, "coordinate_format", json!("X24Y24")),
            (2, "coordinate_format", Value::Null),
            (3, "unit", Value::Null),
        ] {
            let mut invalid = manifest.clone();
            invalid["entries"][index][field] = bad;
            assert!(gerber_zip(&data, &invalid).is_none());
        }
        let (data, mut manifest) = archive(&["layer.art"]);
        assert!(gerber_zip(&data, &manifest).is_none());
        manifest["entries"][0]["identified_by"] = json!("content");
        let report = gerber_zip(&data, &manifest).unwrap();
        assert_eq!(report["recognized_drill_files"], 0);
        assert_eq!(report["drill_coordinate_format_checked"], false);
    }

    #[test]
    fn drill_drawing_and_auxiliary_content_are_separately_accounted_for() {
        let (data, mut evidence) = archive(&["drawing.GDL", "info.txt"]);
        evidence["entries"][1]["kind"] = json!("auxiliary");
        let report = gerber_zip(&data, &evidence).unwrap();
        assert_eq!(report["recognized_gerber_files"], 1);
        assert_eq!(report["auxiliary_files_or_directories"], 1);
        assert_eq!(report["all_member_crcs_verified"], true);
        let mut corrupted = data.clone();
        let index = evidence["entries"][1]["local_offset"].as_u64().unwrap() as usize;
        corrupted[index + 30 + "info.txt".len()] ^= 1;
        assert!(gerber_zip(&corrupted, &evidence).is_none());
        evidence["entries"].as_array_mut().unwrap().pop();
        assert!(gerber_zip(&data, &evidence).is_none());
    }

    #[test]
    fn png_confirms_dimensions_and_requires_complete_image_chunks() {
        let png=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII=").unwrap();
        assert_eq!(png_size(&png).unwrap()["width_px"], 1);
        assert!(png_size(&png[..png.len() - 1]).is_none());
        assert!(png_size(b"\x89PNG\r\n\x1a\n").is_none());
    }
}
