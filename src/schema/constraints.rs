//! Constraints shared by the schematic request and its apply wrapper.
use rmcp::schemars::Schema;
use serde_json::{Value, json};

use super::{Problem, UNSUPPORTED, literal, required, resolve};

pub(crate) fn quarter_turn(schema: &mut Schema) {
    // An update accepts explicit null just like an omitted rotation.
    let nullable = schema
        .get("type")
        .and_then(Value::as_array)
        .is_some_and(|types| types.iter().any(|t| t == "null"));
    let angles = if nullable {
        json!([0, 90, 180, 270, null])
    } else {
        json!([0, 90, 180, 270])
    };
    schema.insert("enum".into(), angles);
}

fn order_only() -> Value {
    json!({"properties":{"kind":{"const":"reorder_pages"}}})
}

fn exclusive(required: &str, absent: &str) -> Value {
    json!({"required":[required],"not":{"required":[absent]}})
}

// The two branches operate on different native values. Avoid ever advertising
// a fabricated name for sorting or a partial list for a rename.
pub(crate) fn page_policy(schema: &mut Schema) {
    if let Some(fields) = schema.get_mut("properties") {
        for field in ["name", "page_ids"] {
            if let Some(spec) = fields.get_mut(field).and_then(Value::as_object_mut) {
                spec.remove("default");
            }
        }
        if let Some(spec) = fields.get_mut("page_ids").and_then(Value::as_object_mut) {
            spec.insert("uniqueItems".into(), json!(true));
            spec.insert(
                "items".into(),
                json!({"type":"string","pattern":"^[a-zA-Z0-9_-]{1,96}$"}),
            );
        }
    }
    schema.insert("if".into(), order_only());
    schema.insert("then".into(), exclusive("page_ids", "name"));
    schema.insert("else".into(), exclusive("name", "page_ids"));
}

fn focused_page(schema: &mut Value, location: &str) -> Result<(), Problem> {
    let request = schema.pointer(location).ok_or(UNSUPPORTED)?;
    if request["then"] != exclusive("page_ids", "name")
        || request["else"] != exclusive("name", "page_ids")
        || !required(request)
        || request["properties"].get("name").is_none()
        || request["properties"].get("page_ids").is_none()
    {
        return Err(UNSUPPORTED);
    }
    let (field, absent) = match focused_item(schema, request)? {
        "reorder_pages" => ("page_ids", "name"),
        "add_page" | "rename_page" => ("name", "page_ids"),
        _ => return Err(UNSUPPORTED),
    };
    let request = schema
        .pointer_mut(location)
        .and_then(Value::as_object_mut)
        .ok_or(UNSUPPORTED)?;
    for key in ["if", "then", "else"] {
        request.remove(key);
    }
    request
        .get_mut("properties")
        .and_then(Value::as_object_mut)
        .ok_or(UNSUPPORTED)?
        .remove(absent);
    request
        .get_mut("required")
        .and_then(Value::as_array_mut)
        .ok_or(UNSUPPORTED)?
        .push(json!(field));
    Ok(())
}

const RENAME_ITEMS: [&str; 3] = ["rename_board", "rename_schematic", "rename_pcb"];
fn rename_condition() -> Value {
    json!({"properties":{"kind":{"enum":RENAME_ITEMS}}})
}
fn require_target() -> Value {
    json!({"required":["target_id"],"properties":{"target_id":{"type":"string","minLength":1}}})
}
fn omit_target() -> Value {
    json!({"not":{"required":["target_id"]}})
}
pub(crate) fn structure_policy(schema: &mut Schema) {
    if let Some(target) = schema
        .get_mut("properties")
        .and_then(|v| v.get_mut("target_id"))
        .and_then(Value::as_object_mut)
    {
        target.remove("default");
    }
    schema.insert("if".into(), rename_condition());
    schema.insert("then".into(), require_target());
    schema.insert("else".into(), omit_target());
}

fn focused_item<'a>(schema: &'a Value, request: &'a Value) -> Result<&'a str, Problem> {
    let (tag, _) = resolve(schema, &request["properties"]["kind"], String::new())?;
    if let Some(one) = tag.get("oneOf").or_else(|| tag.get("anyOf")) {
        let [one] = one.as_array().ok_or(UNSUPPORTED)?.as_slice() else {
            return Err(UNSUPPORTED);
        };
        literal(one)
    } else {
        literal(tag)
    }
    .ok_or(UNSUPPORTED)
}

fn focused_structure(schema: &mut Value, location: &str) -> Result<(), Problem> {
    let request = schema.pointer(location).ok_or(UNSUPPORTED)?;
    if request["then"] != require_target()
        || request["else"] != omit_target()
        || !required(request)
        || request["properties"].get("target_id").is_none()
    {
        return Err(UNSUPPORTED);
    }
    let rename = match focused_item(schema, request)? {
        k if RENAME_ITEMS.contains(&k) => true,
        "add_board" | "add_schematic" | "add_pcb" => false,
        _ => return Err(UNSUPPORTED),
    };
    let request = schema
        .pointer_mut(location)
        .and_then(Value::as_object_mut)
        .ok_or(UNSUPPORTED)?;
    for key in ["if", "then", "else"] {
        request.remove(key);
    }
    let fields = request
        .get_mut("properties")
        .and_then(Value::as_object_mut)
        .ok_or(UNSUPPORTED)?;
    if rename {
        let target = fields
            .get_mut("target_id")
            .and_then(Value::as_object_mut)
            .ok_or(UNSUPPORTED)?;
        target.insert("type".into(), json!("string"));
        target.insert("minLength".into(), json!(1));
        request
            .get_mut("required")
            .and_then(Value::as_array_mut)
            .ok_or(UNSUPPORTED)?
            .push(json!("target_id"));
    } else {
        fields.remove("target_id");
    }
    Ok(())
}

const SAVE_REQUIRED: [&str; 3] = ["save_document", "replace_part", "replace_parts"];

fn condition() -> Value {
    json!({"properties":{"change":{"properties":{"kind":{"enum":SAVE_REQUIRED}}}}})
}
fn confirmation() -> Value {
    json!({"required":["save"],"properties":{"save":{"const":true}}})
}

// Attach to Request itself so the full schema and Apply.request share the rule.
pub(crate) fn save_policy(schema: &mut Schema) {
    schema.insert("if".into(), condition());
    schema.insert("then".into(), confirmation());
}

// A focused form needs the explicit field, without the ordinary false default.
// Simplify only this exact, reference-free implication and only when the
// mandatory change.kind is known. All other conditions still fail closed.
pub(super) fn specialize(schema: &mut Value) -> Result<(), Problem> {
    let (request, location) = match schema.pointer("/properties/request") {
        Some(inner) => resolve(schema, inner, "/properties/request".into())?,
        None => (&*schema, String::new()),
    };
    if request.get("if").is_none() {
        return Ok(());
    }
    if request["if"] == rename_condition() {
        return focused_structure(schema, &location);
    }
    if request["if"] == order_only() {
        return focused_page(schema, &location);
    }
    if request["if"] != condition()
        || request["then"] != confirmation()
        || request.get("else").is_some()
        || request["type"] != "object"
        || !request["required"]
            .as_array()
            .is_some_and(|fields| fields.iter().any(|key| key == "change"))
        || request["properties"]["save"]["type"] != "boolean"
        || request["properties"]["save"].get("const").is_some()
    {
        return Err(UNSUPPORTED);
    }
    let (change, _) = resolve(schema, &request["properties"]["change"], String::new())?;
    let [selected] = change["oneOf"].as_array().ok_or(UNSUPPORTED)?.as_slice() else {
        return Err(UNSUPPORTED);
    };
    if !required(selected) {
        return Err(UNSUPPORTED);
    }
    let kind = literal(&selected["properties"]["kind"]).ok_or(UNSUPPORTED)?;
    let save = SAVE_REQUIRED.contains(&kind);
    let request = schema
        .pointer_mut(&location)
        .and_then(Value::as_object_mut)
        .ok_or(UNSUPPORTED)?;
    request.remove("if");
    request.remove("then");
    if save {
        let required = request
            .get_mut("required")
            .and_then(Value::as_array_mut)
            .ok_or(UNSUPPORTED)?;
        if !required.iter().any(|key| key == "save") {
            required.push(json!("save"));
        }
        let field = request
            .get_mut("properties")
            .and_then(|properties| properties.get_mut("save"))
            .and_then(Value::as_object_mut)
            .ok_or(UNSUPPORTED)?;
        field.remove("default");
        field.insert("const".into(), json!(true));
    }
    Ok(())
}
