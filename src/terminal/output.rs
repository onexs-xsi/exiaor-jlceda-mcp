//! Store only a successful single-call payload. Preflight before the call and
//! publish exclusively after checking that the destination still resolves.
use std::{
    io::{self, Write},
    path::{Path, PathBuf},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

use super::USAGE;
use crate::{
    catalog::{Outcome, Problem},
    export, outputs,
    pcb::export::png_size,
};

pub(super) const MAX_JSON: usize = 32 * 1024 * 1024;
const MAX_PNG: usize = 8 * 1024 * 1024;
const INVALID_IMAGE: Problem = Problem {
    code: "invalid_viewport",
    message: "Cannot verify the viewport image against its capture metadata. No file published.",
};
const PROJECT_PATH: Problem = Problem {
    code: "invalid_output",
    message: "Choose a result file outside both input project directories and separate from the planned output directory.",
};

fn comparable(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        PathBuf::from(path.to_string_lossy().to_lowercase())
    }
    #[cfg(not(windows))]
    {
        path.to_owned()
    }
}

pub(super) struct Output<'a> {
    path: &'a Path,
    resolved: PathBuf,
    extension: &'static str,
    read_id: Option<&'a str>,
}

impl<'a> Output<'a> {
    pub(super) fn extract(args: &mut Vec<&'a str>) -> Result<Option<Self>, Problem> {
        let Some(i) = args.iter().position(|arg| *arg == "--output") else {
            return Ok(None);
        };
        if i < 2
            || !matches!(args[0], "find" | "schema" | "read")
            || args[i + 1..].contains(&"--output")
            || (!i.is_multiple_of(2) && !matches!(&args[..i], ["read", _, "--stdin"]))
        {
            return Err(USAGE);
        }
        let path = Path::new(*args.get(i + 1).ok_or(USAGE)?);
        let extension = if args[..2] == ["read", "editor.viewport"]
            && path
                .extension()
                .is_some_and(|v| v.eq_ignore_ascii_case("png"))
        {
            "png"
        } else {
            "json"
        };
        let resolved = outputs::check_file(path, extension)?;
        args.drain(i..i + 2);
        Ok(Some(Self {
            path,
            resolved,
            extension,
            read_id: (args[0] == "read").then_some(args[1]),
        }))
    }

    // Only run after a successful file-channel read. Those handlers have
    // already validated each supplied directory or index and its ancestors.
    pub(super) fn separate_projects(
        &self,
        args: &Value,
        reply: Option<&Value>,
    ) -> Result<(), Problem> {
        let file = comparable(&self.resolved);
        for key in ["path", "other_path"] {
            let Some(input) = args[key].as_str() else {
                continue;
            };
            let input = Path::new(input).canonicalize().map_err(|_| PROJECT_PATH)?;
            let root = if input.is_dir() {
                input.as_path()
            } else {
                input.parent().ok_or(PROJECT_PATH)?
            };
            if file.starts_with(comparable(root)) {
                return Err(PROJECT_PATH);
            }
        }
        // A new project directory can itself have a .json suffix. Never
        // consume that name by publishing the preview there. Use the
        // normalized write request as well. A nested struct can arrive as
        // a positional sequence, so string indexing the raw input can miss it.
        let request = reply.and_then(|v| v.get("request")).unwrap_or(&Value::Null);
        for planned in [
            &args["output_dir"],
            &args["project"]["output_dir"],
            &request["output_dir"],
            &request["project"]["output_dir"],
        ] {
            if let Some(name) = planned.as_str() {
                let target = outputs::local::destination(Path::new(name))?;
                if file.starts_with(comparable(&target)) {
                    return Err(PROJECT_PATH);
                }
            }
        }
        Ok(())
    }

    pub(super) fn save(self, mut value: Value) -> Outcome {
        let (bytes, receipt) = if self.extension == "png" {
            viewport(&value)?
        } else {
            let mut meta = json!({});
            if value["applied"] == false
                && value["request"].is_object()
                && value["plan_id"].is_string()
            {
                meta["plan_id"] = value["plan_id"].clone();
                meta["expires_unix"] = value["expires_unix"].clone();
            }
            let mut bytes = None;
            if let Some(preview) = self.read_id
                && let Some(write) = super::plan::destination(preview, &value)
            {
                value["preview_id"] = json!(preview);
                value["write_id"] = json!(write);
                if let Ok(tagged) = encode(&value) {
                    meta["preview_id"] = json!(preview);
                    meta["write_id"] = json!(write);
                    bytes = Some(tagged);
                } else if let Some(object) = value.as_object_mut() {
                    // Never lose a previously publishable preview to extra metadata.
                    object.remove("preview_id");
                    object.remove("write_id");
                }
            }
            let bytes = match bytes {
                Some(bytes) => bytes,
                None => encode(&value)?,
            };
            (bytes, meta)
        };
        export::publish(self.path, &self.resolved, self.extension, &bytes, receipt)
    }
}

fn encode(value: &Value) -> Result<Vec<u8>, Problem> {
    let mut buffer = JsonBuffer(Vec::new());
    serde_json::to_writer(&mut buffer, value).map_err(|_| Problem {
        code: "output_too_large",
        message: "JSON exceeds the 32 MiB file limit. Reduce the requested detail or page size.",
    })?;
    Ok(buffer.0)
}

// Stop encoding at the limit even for a large result with many escaped strings.
struct JsonBuffer(Vec<u8>);

impl Write for JsonBuffer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_JSON - self.0.len() {
            return Err(io::Error::other("result too large"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn viewport(value: &Value) -> Result<(Vec<u8>, Value), Problem> {
    let encoded = value["png_base64"].as_str().ok_or(INVALID_IMAGE)?;
    if value["mime_type"] != "image/png"
        || value["source_stable"] != true
        || !value["captured_at"].is_string()
        || encoded.len() > MAX_PNG.div_ceil(3) * 4
    {
        return Err(INVALID_IMAGE);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| INVALID_IMAGE)?;
    if bytes.len() > MAX_PNG
        || value["bytes"] != bytes.len()
        || value["sha256"] != outputs::sha256(&bytes)
    {
        return Err(INVALID_IMAGE);
    }
    let mut metadata = png_size(&bytes).ok_or(INVALID_IMAGE)?;
    let width = metadata["width_px"].as_u64().ok_or(INVALID_IMAGE)?;
    let height = metadata["height_px"].as_u64().ok_or(INVALID_IMAGE)?;
    if width > 16384
        || height > 16384
        || width * height > 32_000_000
        || value["width_px"] != width
        || value["height_px"] != height
    {
        return Err(INVALID_IMAGE);
    }
    metadata["captured_at"] = value["captured_at"].clone();
    metadata["rendered_geometry_verified"] = json!(false);
    Ok((bytes, metadata))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_matching_viewport_can_publish_raw_image_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("图面.PNG");
        let save = |payload| {
            let mut args = vec![
                "read",
                "editor.viewport",
                "--stdin",
                "--output",
                path.to_str().unwrap(),
            ];
            Output::extract(&mut args)?.unwrap().save(payload)
        };
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII=";
        let bytes = STANDARD.decode(png).unwrap();
        let result = json!({"mime_type":"image/png","png_base64":png,"bytes":bytes.len(),
            "source_stable":true,"width_px":1,"height_px":1,"sha256":outputs::sha256(&bytes),
            "captured_at":"2026-01-01T00:00:00Z","editor":{"project":"private-value"}});
        for (key, bad) in [
            ("width_px", json!(2)),
            ("sha256", json!("wrong")),
            ("png_base64", json!("AA==")),
        ] {
            let mut altered = result.clone();
            altered[key] = bad;
            assert_eq!(save(altered), Err(INVALID_IMAGE));
            assert!(!path.exists());
        }
        let receipt = save(result).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        assert_eq!(receipt["format"], "png");
        assert_eq!(receipt["rendered_geometry_verified"], false);
        assert!(receipt.get("png_base64").is_none() && receipt.get("editor").is_none());
    }
}
