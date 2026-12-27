//! Decode raw JSON with unique keys, before a map can hide repeated fields.
use crate::catalog::Problem;
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{self, MapAccess, SeqAccess, Visitor},
};
use serde_json::{Map, Value};
use std::fmt;

// Byte limits for a one-shot terminal input or the complete console message.
// Pages and placements gain defaults when serialized. Check the actual plan
// below too. The independent stdio MCP transport keeps its own framing.
pub(crate) const READ_LIMIT: usize = 1024 * 1024;
pub(crate) const WRITE_LIMIT: usize = 2 * READ_LIMIT;

pub(crate) enum LocalInput<'a> {
    Terminal,
    /// Preview capability ID, used to size the corresponding write envelope.
    #[cfg_attr(not(all(windows, feature = "desktop")), allow(dead_code))]
    Console(&'a str),
}

const PREVIEW_TOO_LARGE: Problem = Problem {
    code: "preview_too_large",
    message: "The normalized plan exceeds the 2 MiB local write limit. Reduce the request and preview again.",
};

/// Direct read previews with exactly one matching write. Other workflows
/// need their own confirmation and step handling even if a plan is present.
pub(crate) fn preview_target(preview: &str) -> Option<&'static str> {
    Some(match preview {
        "file.preview" => "file.apply",
        "file.batch_preview" => "file.batch_apply",
        "file.board_batch_preview" => "file.board_batch_apply",
        "file.create_preview" => "file.create",
        "file.design_preview" => "file.design",
        "file.wiring_preview" => "file.wiring",
        "file.board_preview" => "file.board_apply",
        "schematic.preview" => "schematic.apply",
        "pcb.preview" => "pcb.apply",
        "project.page_preview" => "project.page_apply",
        "parts.create_preview" => "parts.create_apply",
        "board.import_preview" => "board.import_apply",
        "board.eco_preview" => "board.eco_apply",
        "parts.link_preview" => "parts.link_apply",
        "parts.place_preview" => "parts.place_apply",
        "editor.save_scope" => "editor.save",
        "project.structure_preview" => "project.structure_apply",
        _ => return None,
    })
}

fn console_overhead(preview: &str) -> usize {
    let id = preview_target(preview).unwrap_or(match preview {
        "schematic.module" => "schematic.apply",
        "editor.review_pages" => "editor.save_pages",
        // Leave room for the longest current write ID on other plan results.
        _ => "project.structure_apply",
    });
    // A later submission can have a longer sequence number. Reserve all 16
    // digits and replace the empty object with the compact arguments below.
    let envelope = serde_json::json!({
        "seq":9_007_199_254_740_991_u64,"op":"write",
        "args":{"id":id,"args":{}},"confirmed":true
    });
    envelope.to_string().len() - 2
}

/// Check only what a local caller must send back. Large evidence tables,
/// completed modules without a next step and write receipts are not plans.
pub(crate) fn check_preview(value: &Value, target: LocalInput<'_>) -> Result<(), Problem> {
    #[derive(Serialize)]
    struct Plan<'a> {
        request: &'a Value,
        plan_id: &'a str,
    }
    let request = &value["request"];
    let Some(plan_id) = value["plan_id"].as_str() else {
        return Ok(());
    };
    if value["applied"] != false || !request.is_object() {
        return Ok(());
    }
    let overhead = match target {
        LocalInput::Terminal => 0,
        LocalInput::Console(preview) => console_overhead(preview),
    };
    let bytes = serde_json::to_vec(&Plan { request, plan_id }).map_err(|_| PREVIEW_TOO_LARGE)?;
    if bytes.len() > WRITE_LIMIT - overhead {
        return Err(PREVIEW_TOO_LARGE);
    }
    Ok(())
}

pub(crate) struct Unique(pub(crate) Value);

impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(de: D) -> Result<Self, D::Error> {
        de.deserialize_any(Decode).map(Unique)
    }
}

struct Decode;
impl<'de> Visitor<'de> for Decode {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("a JSON value with unique keys")
    }
    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Value, M::Error> {
        let mut fields = Map::new();
        while let Some(key) = map.next_key::<String>()? {
            if fields.contains_key(&key) {
                return Err(de::Error::custom("duplicate object key"));
            }
            fields.insert(key, map.next_value::<Unique>()?.0);
        }
        Ok(Value::Object(fields))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Value, A::Error> {
        let mut items = Vec::new();
        while let Some(Unique(value)) = seq.next_element()? {
            items.push(value)
        }
        Ok(Value::Array(items))
    }
    fn visit_bool<E>(self, x: bool) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_i64<E>(self, x: i64) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_u64<E>(self, x: u64) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_f64<E: de::Error>(self, x: f64) -> Result<Value, E> {
        serde_json::Number::from_f64(x)
            .map(Value::Number)
            .ok_or_else(|| de::Error::custom("non-finite number"))
    }
    fn visit_str<E>(self, x: &str) -> Result<Value, E> {
        Ok(x.into())
    }
    fn visit_unit<E>(self) -> Result<Value, E> {
        Ok(Value::Null)
    }
}

pub(crate) fn parse(bytes: &[u8]) -> Option<Value> {
    let value = serde_json::from_slice::<Unique>(bytes).ok()?.0;
    value.is_object().then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn placement_defaults_fit_both_local_write_inputs_without_generating_files() {
        let mut input = json!({
            "project":{"output_dir":"generated","schematic":"S","pages":[{"title":"P"}]},
            "page":"P","name":"D","designator":"U0","value":"x","x":0,"y":0,
            "body_width":2,"body_height":2,"pin_length":1,
            "terminals":[{"number":"1","name":"A","side":"left","pin_y":0,
                "pad_x":0,"pad_y":0,"pad_width":1,"pad_height":1}]
        });
        input["additional_instances"] = (1..=15_000)
            .map(|i| json!({"page":"P","designator":format!("U{i}"),"value":"x","x":i,"y":0}))
            .collect::<Value>();
        assert!(input.to_string().len() < READ_LIMIT);
        let normalized: crate::eprj::create::design::Request =
            serde_json::from_value(input).unwrap();
        let result = json!({"applied":false,"request":normalized,"plan_id":"p".repeat(75)});
        assert!(result["request"].to_string().len() > 1280 * 1024);
        check_preview(&result, LocalInput::Terminal).unwrap();
        check_preview(&result, LocalInput::Console("file.design_preview")).unwrap();
    }

    #[test]
    fn compact_plan_counts_utf8_escapes_and_the_complete_console_envelope() {
        let mut args =
            json!({"request":{"label":"私密\"\\\n","padding":""},"plan_id":"private-id"});
        let frame = json!({"seq":9_007_199_254_740_991_u64,"op":"write",
            "args":{"id":"file.design","args":args},"confirmed":true});
        let padding = WRITE_LIMIT - frame.to_string().len();
        let overhead = frame.to_string().len() - args.to_string().len();
        args["applied"] = json!(false);
        args["request"]["padding"] = json!("x".repeat(padding));
        check_preview(&args, LocalInput::Console("file.design_preview")).unwrap();
        args["request"]["padding"] = json!("x".repeat(padding + 1));
        let error = check_preview(&args, LocalInput::Console("file.design_preview")).unwrap_err();
        assert_eq!(error.code, "preview_too_large");
        assert!(!error.message.contains("私密") && !error.message.contains("private-id"));
        args["request"]["padding"] = json!("x".repeat(padding + overhead));
        check_preview(&args, LocalInput::Terminal).unwrap();
        args["request"]["padding"] = json!("x".repeat(padding + overhead + 1));
        assert_eq!(
            check_preview(&args, LocalInput::Terminal),
            Err(PREVIEW_TOO_LARGE)
        );
        args["applied"] = json!(true);
        check_preview(&args, LocalInput::Terminal).unwrap();
    }

    #[test]
    fn evidence_and_finished_module_are_not_part_of_a_write() {
        let mut result = json!({"applied":false,"request":null,"plan_id":null,
            "before":"x".repeat(WRITE_LIMIT + 1)});
        check_preview(&result, LocalInput::Console("schematic.module")).unwrap();
        result["request"] = json!({"page_id":"A"});
        result["plan_id"] = json!("p");
        for id in [
            "schematic.module",
            "schematic.preview",
            "pcb.preview",
            "project.page_preview",
            "project.structure_preview",
            "editor.save_scope",
            "editor.review_pages",
        ] {
            check_preview(&result, LocalInput::Console(id)).unwrap();
        }
    }

    #[test]
    fn unrelated_maps_can_reuse_keys_and_values_keep_their_types() {
        let text=r#"{"items":[{"x":-1,"y":1.25,"z":null},{"x":0,"y":1e3,"z":true}],"v":"信号","n":18446744073709551615}"#.as_bytes();
        assert_eq!(parse(text), Some(serde_json::from_slice(text).unwrap()));
    }
}
