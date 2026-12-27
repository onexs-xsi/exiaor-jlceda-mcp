//! Extract arguments locally. Never dispatch or follow a target from the input.
use std::io::Read;

use serde::Deserialize;
use serde_json::{Value, json};

use super::{USAGE, output::MAX_JSON, read_input};
use crate::{
    catalog::{Outcome, Problem},
    edit, editor, eprj, json_input, pcb, sheets, structure,
};

const INVALID: Problem = Problem {
    code: "invalid_plan",
    message: "Check the saved read preview, matching write ID, complete plan ID and expiry. Review the original target. Nothing dispatched.",
};
const BAD_JSON: Problem = Problem {
    code: "invalid_json",
    message: "Provide one UTF-8 preview object with unique keys from read --output via --stdin (32 MiB).",
};

// Check the actual write input type, without running its handler. Preserve
// the supplied JSON, including defaults and explicit nulls, for submission.
fn accepts(write: &str, args: &Value) -> bool {
    match write {
        "file.apply" => eprj::edit::Apply::deserialize(args).is_ok(),
        "file.batch_apply" => eprj::batch::Apply::deserialize(args).is_ok(),
        "file.board_batch_apply" => eprj::board_edit::batch::Apply::deserialize(args).is_ok(),
        "file.create" => eprj::create::Apply::deserialize(args).is_ok(),
        "file.design" => eprj::create::design::Apply::deserialize(args).is_ok(),
        "file.wiring" => eprj::wiring::Apply::deserialize(args).is_ok(),
        "file.board_apply" => eprj::board_edit::Apply::deserialize(args).is_ok(),
        "schematic.apply" => edit::Apply::deserialize(args).is_ok(),
        "pcb.apply" => pcb::write::Apply::deserialize(args).is_ok(),
        "project.page_apply" => sheets::Apply::deserialize(args).is_ok(),
        "parts.create_apply" => crate::parts::library_create::Apply::deserialize(args).is_ok(),
        "board.import_apply" => crate::board_compare::NativeApply::deserialize(args).is_ok(),
        "board.eco_apply" => crate::board_compare::EcoApply::deserialize(args).is_ok(),
        "parts.link_apply" => crate::parts::library_link::Apply::deserialize(args).is_ok(),
        "parts.place_apply" => crate::parts::library_place::Apply::deserialize(args).is_ok(),
        "project.structure_apply" => structure::Apply::deserialize(args).is_ok(),
        "editor.save" => editor::Save::deserialize(args).is_ok(),
        _ => false,
    }
}

fn pending(preview: &str, value: &Value) -> bool {
    value["applied"] == false
        && value["request"].is_object()
        && (preview != "editor.save_scope" || value["can_save"] == true)
        && ![
            "state", "result", "receipt", "verified", "saved", "ok", "error",
        ]
        .iter()
        .any(|key| value.get(*key).is_some())
}

/// Label only direct read results. Leave unsupported and incomplete results intact.
pub(super) fn destination(preview: &str, value: &Value) -> Option<&'static str> {
    let write = json_input::preview_target(preview)?;
    if !pending(preview, value)
        || value.get("preview_id").is_some()
        || value.get("write_id").is_some()
    {
        return None;
    }
    let id = value["plan_id"].as_str()?;
    let expires = edit::check_expiry(id).ok()?;
    if value["expires_unix"] != expires {
        return None;
    }
    accepts(write, &json!({"request":value["request"],"plan_id":id})).then_some(write)
}

pub(super) fn extract(options: &[&str], reader: impl Read) -> Outcome {
    let [target, "--expect-plan", expected, "--stdin"] = options else {
        return Err(USAGE);
    };
    let expires = edit::check_expiry(expected)?;
    // PowerShell may add CRLF when piping a saved file that fills the limit.
    let input = read_input(reader, MAX_JSON + 2)?;
    let bytes = input
        .strip_suffix(b"\r\n")
        .or_else(|| input.strip_suffix(b"\n"))
        .unwrap_or(&input);
    if bytes.len() > MAX_JSON {
        return Err(BAD_JSON);
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    let mut value = json_input::parse(bytes).ok_or(BAD_JSON)?;
    let preview = value["preview_id"].as_str().ok_or(INVALID)?;
    if json_input::preview_target(preview) != Some(*target)
        || value["write_id"].as_str() != Some(*target)
        || value["plan_id"].as_str() != Some(*expected)
        || value["expires_unix"] != expires
        || !pending(preview, &value)
    {
        return Err(INVALID);
    }
    json_input::check_preview(&value, json_input::LocalInput::Terminal)?;
    let args = json!({"request": value["request"].take(), "plan_id":expected});
    if !accepts(target, &args) {
        return Err(INVALID);
    }
    // Reading from a pipe or inspecting a large request can take time.
    edit::check_expiry(expected)?;
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn preview() -> Value {
        let expires = edit::epoch().unwrap() + 300;
        json!({"applied":false,"expires_unix":expires,
            "plan_id":format!("{expires}-{}", "a".repeat(64)),
            "request":{"output_dir":"not-opened","schematic":"S","pages":[{"title":"A"}]}})
    }

    fn extract_one(input: &[u8], id: &str) -> Outcome {
        extract(&["file.create", "--expect-plan", id, "--stdin"], input)
    }

    #[test]
    fn metadata_is_not_authorization_and_disagreeing_targets_are_rejected() {
        let mut v = preview();
        let id = v["plan_id"].as_str().unwrap().to_owned();
        assert_eq!(destination("file.create_preview", &v), Some("file.create"));
        for unsupported in [
            "file.preview",
            "schematic.module",
            "editor.review_pages",
            "other",
        ] {
            assert_eq!(destination(unsupported, &v), None);
        }
        v["preview_id"] = json!("file.create_preview");
        v["write_id"] = json!("file.create");
        let bytes = serde_json::to_vec(&v).unwrap();
        assert_eq!(
            extract_one(&bytes, &id).unwrap(),
            json!({"request":v["request"],"plan_id":id})
        );
        let other = id.replace('a', "b");
        assert_eq!(extract_one(&bytes, &other), Err(INVALID));
        assert_eq!(
            extract(
                &["file.design", "--expect-plan", &id, "--stdin"],
                bytes.as_slice()
            ),
            Err(INVALID)
        );
        for (key, replacement) in [
            ("expires_unix", json!(0)),
            ("plan_id", json!(other)),
            ("preview_id", json!("file.design_preview")),
            ("write_id", json!("file.design")),
            ("applied", json!(true)),
            ("state", json!("unknown")),
            ("verified", json!(false)),
            ("result", json!({})),
            ("request", json!([])),
            ("request", json!({"unexpected":"private"})),
        ] {
            let mut changed = v.clone();
            changed[key] = replacement;
            assert_eq!(
                extract_one(&serde_json::to_vec(&changed).unwrap(), &id),
                Err(INVALID)
            );
        }
        // Re-labelling both fields does not turn a create request into an edit.
        v["preview_id"] = json!("file.preview");
        v["write_id"] = json!("file.apply");
        assert_eq!(
            extract(
                &["file.apply", "--expect-plan", &id, "--stdin"],
                v.to_string().as_bytes()
            ),
            Err(INVALID)
        );
    }

    #[test]
    fn plan_checks_all_keys_and_limits_the_request_independently_of_evidence() {
        let mut v = preview();
        let id = v["plan_id"].as_str().unwrap().to_owned();
        v["preview_id"] = json!("file.create_preview");
        v["write_id"] = json!("file.create");
        let evidence = "x".repeat(json_input::WRITE_LIMIT);
        v["details"] = json!(evidence);
        assert!(extract_one(v.to_string().as_bytes(), &id).is_ok());
        v["details"] = json!([]);
        v["request"]["schematic"] = json!(evidence);
        let problem = extract_one(v.to_string().as_bytes(), &id).unwrap_err();
        assert_eq!(problem.code, "preview_too_large");
        for input in [r#"{"evidence":[{"k":1,"\u006b":2}]}"#, "{}{}", "[]"] {
            assert_eq!(extract_one(input.as_bytes(), &id), Err(BAD_JSON));
        }
        assert_eq!(
            extract(
                &["file.create", "--expect-plan", &id, "--stdin"],
                std::io::repeat(b' ').take(MAX_JSON as u64 + 1)
            ),
            Err(BAD_JSON)
        );
    }
}
