//! Build a read-only view of a generated operation schema. Never synthesize
//! parameters or use the reduced schema as an execution validator.
use std::{
    collections::{BTreeMap, BTreeSet, btree_map::Entry},
    sync::{Arc, LazyLock, Mutex},
};

use serde_json::Value;

use crate::catalog::{Capability, Problem};

mod constraints;
pub(crate) use constraints::{page_policy, quarter_turn, save_policy, structure_policy};

const UNKNOWN: Problem = Problem {
    code: "unknown_kind",
    message: "No such operation kind in this capability. Check the complete schema.",
};
const AMBIGUOUS: Problem = Problem {
    code: "ambiguous_kind",
    message: "This kind occurs in multiple alternatives or argument locations. Use the complete schema.",
};
const UNSUPPORTED: Problem = Problem {
    code: "unsupported_schema",
    message: "Cannot isolate this schema safely. Inspect the complete schema without a kind.",
};

#[derive(Clone)]
struct Pick {
    // Pointer in the original document, including any inline branch indices.
    array: String,
    index: usize,
}

struct Index<'a> {
    root: &'a Value,
    picks: BTreeMap<&'a str, Option<Vec<Pick>>>,
    parents: Vec<Pick>,
    active: BTreeSet<String>,
}

fn token(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// Schemars emits document-local named definitions. Do not guess at anchors,
/// external resources or relative references with a different resolution scope.
fn definition(link: &str) -> Result<String, Problem> {
    let key = link.strip_prefix("#/$defs/").ok_or(UNSUPPORTED)?;
    let name = key.replace("~1", "/").replace("~0", "~");
    if name.is_empty() || key.contains('%') || token(&name) != key {
        return Err(UNSUPPORTED);
    }
    Ok(name)
}

fn resolve<'a>(
    root: &'a Value,
    mut node: &'a Value,
    mut path: String,
) -> Result<(&'a Value, String), Problem> {
    let mut seen = BTreeSet::new();
    while let Some(link) = node.get("$ref") {
        let link = link.as_str().ok_or(UNSUPPORTED)?;
        if !seen.insert(link) {
            return Err(UNSUPPORTED);
        }
        let key = definition(link)?;
        node = root["$defs"].get(&key).ok_or(UNSUPPORTED)?;
        path = link[1..].to_owned();
    }
    Ok((node, path))
}

fn literal(schema: &Value) -> Option<&str> {
    if schema.get("type").is_some_and(|t| t != "string") {
        return None;
    }
    let name = match (
        schema.get("const"),
        schema.get("enum").and_then(Value::as_array),
    ) {
        (Some(v), None) => v.as_str(),
        (None, Some(values)) if values.len() == 1 => values[0].as_str(),
        _ => None,
    };
    name.filter(|s| !s.trim().is_empty())
}

impl<'a> Index<'a> {
    fn build(root: &'a Value) -> Result<Self, Problem> {
        let mut index = Self {
            root,
            picks: BTreeMap::new(),
            parents: vec![],
            active: BTreeSet::new(),
        };
        index.walk(root, String::new(), false)?;
        Ok(index)
    }

    fn register(&mut self, name: &'a str, array: &str, index: usize) {
        self.parents.push(Pick {
            array: array.to_owned(),
            index,
        });
        self.picks
            .entry(name)
            .and_modify(|p| *p = None)
            .or_insert_with(|| Some(self.parents.clone()));
    }

    fn walk(&mut self, node: &'a Value, path: String, scalar_kind: bool) -> Result<(), Problem> {
        let (node, path) = resolve(self.root, node, path)?;
        if !self.active.insert(path.clone()) {
            return Ok(());
        }
        if scalar_kind && let Some(values) = node.get("enum") {
            let entries = values.as_array().ok_or(UNSUPPORTED)?;
            for (i, v) in entries.iter().enumerate() {
                self.register(v.as_str().ok_or(UNSUPPORTED)?, &format!("{path}/enum"), i);
                self.parents.pop();
            }
        }
        for word in ["oneOf", "anyOf"] {
            if let Some(union) = node.get(word) {
                self.alternatives(
                    union,
                    &format!("{path}/{word}"),
                    scalar_kind,
                    node["type"] == "object",
                )?;
            }
        }
        if !scalar_kind {
            self.properties(node, &path, false)?;
            if let Some(all) = node.get("allOf") {
                for (i, part) in all.as_array().ok_or(UNSUPPORTED)?.iter().enumerate() {
                    self.walk(part, format!("{path}/allOf/{i}"), false)?;
                }
            }
        }
        self.active.remove(&path);
        Ok(())
    }

    fn properties(&mut self, node: &'a Value, path: &str, tagged: bool) -> Result<(), Problem> {
        if let Some(fields) = node.get("properties") {
            for (key, field) in fields.as_object().ok_or(UNSUPPORTED)? {
                if key == "kind" && (tagged || !required(node)) {
                    continue;
                }
                self.walk(
                    field,
                    format!("{path}/properties/{}", token(key)),
                    key == "kind",
                )?;
            }
        }
        Ok(())
    }

    fn alternatives(
        &mut self,
        union: &'a Value,
        path: &str,
        scalar: bool,
        object: bool,
    ) -> Result<(), Problem> {
        let branches = union.as_array().ok_or(UNSUPPORTED)?;
        let mut choices = Vec::new();
        let mut distinct = BTreeSet::new();
        for (i, item) in branches.iter().enumerate() {
            let (branch, location) = resolve(self.root, item, format!("{path}/{i}"))?;
            let discriminator = if scalar {
                branch
            } else {
                let Some(tag) = branch["properties"].get("kind") else {
                    continue;
                };
                if !required(branch) || (!object && branch["type"] != "object") {
                    return Err(UNSUPPORTED);
                }
                resolve(self.root, tag, String::new())?.0
            };
            let name = literal(discriminator).ok_or(UNSUPPORTED)?;
            // A oneOf with overlapping labels could start accepting values
            // previously rejected because they satisfied two branches.
            if !distinct.insert(name) {
                return Err(AMBIGUOUS);
            }
            choices.push((name, i, branch, location));
        }
        if choices.is_empty() {
            return Ok(());
        }
        if choices.len() != branches.len() {
            return Err(UNSUPPORTED);
        }
        for (name, i, branch, location) in choices {
            self.register(name, path, i);
            if !scalar {
                self.properties(branch, &location, true)?;
            }
            self.parents.pop();
        }
        Ok(())
    }
}

fn required(node: &Value) -> bool {
    node["required"]
        .as_array()
        .is_some_and(|list| list.iter().any(|v| v == "kind"))
}

fn collect_refs(root: &Value, node: &Value, used: &mut BTreeSet<String>) -> Result<(), Problem> {
    match node {
        Value::Array(list) => {
            for child in list {
                collect_refs(root, child, used)?;
            }
        }
        Value::Object(map) => {
            for (key, child) in map {
                match key.as_str() {
                    "$defs" | "const" | "enum" | "default" | "examples" => (),
                    // A narrowed definition used negatively (e.g. under not)
                    // could broaden another input. These scopes and conditions
                    // are outside the generated operation schema subset.
                    "$id" | "$dynamicRef" | "$recursiveRef" | "not" | "if" | "then" | "else"
                    | "maxContains" => return Err(UNSUPPORTED),
                    "$ref" => {
                        let name = definition(child.as_str().ok_or(UNSUPPORTED)?)?;
                        if used.insert(name.clone()) {
                            collect_refs(root, root["$defs"].get(&name).ok_or(UNSUPPORTED)?, used)?;
                        }
                    }
                    "properties" | "patternProperties" | "dependentSchemas" => {
                        for field in child.as_object().ok_or(UNSUPPORTED)?.values() {
                            collect_refs(root, field, used)?;
                        }
                    }
                    _ => collect_refs(root, child, used)?,
                }
            }
        }
        _ => (),
    }
    Ok(())
}

// Only catalog-approved exporters use a required root format as their
// selector. Never walk into a nested format or treat a scope as an action.
fn formats(schema: &Value) -> Result<(&'static str, BTreeMap<&str, usize>), Problem> {
    if schema["type"] != "object"
        || !schema["required"]
            .as_array()
            .is_some_and(|keys| keys.iter().any(|key| key == "format"))
    {
        return Err(UNKNOWN);
    }
    let field = &schema["properties"]["format"];
    let (source, _) = resolve(schema, field, String::new())?;
    let key = match (source.get("enum"), source.get("oneOf")) {
        (Some(_), None) => "enum",
        (None, Some(_)) => "oneOf",
        _ => return Err(UNSUPPORTED),
    };
    if [field, source].iter().any(|node| {
        node.get("type").is_some_and(|ty| ty != "string")
            || ["anyOf", "allOf", "const"]
                .iter()
                .any(|key| node.get(*key).is_some())
    }) {
        return Err(UNSUPPORTED);
    }
    let entries = source[key].as_array().ok_or(UNSUPPORTED)?;
    if entries.is_empty() {
        return Err(UNSUPPORTED);
    }
    let mut options = BTreeMap::new();
    for (index, entry) in entries.iter().enumerate() {
        let name = match key {
            "enum" => entry.as_str().filter(|s| !s.trim().is_empty()),
            _ if entry.get("const").is_some() => literal(entry),
            _ => None,
        }
        .ok_or(UNSUPPORTED)?;
        if options.insert(name, index).is_some() {
            return Err(AMBIGUOUS);
        }
    }
    Ok((key, options))
}

fn focus_format(schema: &Value, name: &str) -> Result<Value, Problem> {
    let (key, choices) = formats(schema)?;
    let index = *choices.get(name).ok_or(UNKNOWN)?;
    let mut view = schema.clone();
    let field = &mut view["properties"]["format"];
    let selected = if let Some(link) = field.as_object_mut().ok_or(UNSUPPORTED)?.remove("$ref") {
        let mut def = definition(link.as_str().ok_or(UNSUPPORTED)?)?;
        // Temporarily detach only this reference to detect other users of
        // the definition. A shared definition must retain all its formats.
        let mut used = BTreeSet::new();
        collect_refs(&view, &view, &mut used)?;
        if used.contains(&def) {
            let mut local = "SelectedFormat".to_owned();
            while view["$defs"].get(&local).is_some() {
                local.push('_');
            }
            view["$defs"][&local] = schema["$defs"][&def].clone();
            def = local;
        }
        view["properties"]["format"]["$ref"] = Value::String(format!("#/$defs/{}", token(&def)));
        &mut view["$defs"][&def]
    } else {
        field
    };
    let entries = selected[key].as_array_mut().ok_or(UNSUPPORTED)?;
    let keep = entries.get_mut(index).ok_or(UNSUPPORTED)?.take();
    *entries = vec![keep];
    Ok(view)
}

#[cfg(test)]
pub(crate) fn capability_variants(cap: &Capability) -> Vec<String> {
    view_variants(cap, &cap.schema)
}

#[cfg(test)]
pub(crate) fn view_variants(cap: &Capability, schema: &Value) -> Vec<String> {
    if cap.selects_format() {
        return formats(schema)
            .map(|(_, options)| options.into_keys().map(str::to_owned).collect())
            .unwrap_or_default();
    }
    variants(schema)
}

#[cfg(test)]
pub(crate) fn variants(schema: &Value) -> Vec<String> {
    let Ok(index) = Index::build(schema) else {
        return Vec::new();
    };
    index
        .picks
        .into_iter()
        .filter_map(|(key, picks)| picks.map(|_| key.to_owned()))
        .collect()
}

type Operation = (&'static str, &'static str);

#[derive(Default)]
struct Views(Mutex<BTreeMap<Operation, Arc<Value>>>);

impl Views {
    fn get(&self, cap: &'static Capability, kind: &str) -> Result<Arc<Value>, Problem> {
        // Keep only canonical catalog keys. The catalog tests check these
        // lists against every focusable branch, including nested operations.
        let name = cap
            .operation_kinds()
            .into_iter()
            .find(|&key| key == kind)
            .ok_or(UNKNOWN)?;
        let mut views = self.0.lock().unwrap();
        let view = match views.entry((cap.id, name)) {
            Entry::Occupied(hit) => hit.into_mut(),
            Entry::Vacant(slot) => {
                let view = if cap.selects_format() {
                    focus_format(&cap.schema, name)?
                } else {
                    focus(&cap.schema, name)?
                };
                slot.insert(Arc::new(view))
            }
        };
        Ok(Arc::clone(view))
    }
}

pub(crate) fn focused_input(cap: &'static Capability, kind: &str) -> Result<Value, Problem> {
    static VIEWS: LazyLock<Views> = LazyLock::new(Views::default);
    // Each reply owns its copy. Release the cache lock before cloning JSON.
    Ok((*VIEWS.get(cap, kind)?).clone())
}

pub(crate) fn focus(schema: &Value, kind: &str) -> Result<Value, Problem> {
    let index = Index::build(schema)?;
    let path = index
        .picks
        .get(kind)
        .ok_or(UNKNOWN)?
        .as_ref()
        .ok_or(AMBIGUOUS)?;
    let mut result = schema.clone();
    // Child locations may contain their original parent's branch index.
    for pick in path.iter().rev() {
        let entries = result
            .pointer_mut(&pick.array)
            .and_then(Value::as_array_mut)
            .ok_or(UNSUPPORTED)?;
        let keep = entries.get_mut(pick.index).ok_or(UNSUPPORTED)?.take();
        *entries = vec![keep];
    }
    constraints::specialize(&mut result)?;
    let mut used = BTreeSet::new();
    collect_refs(&result, &result, &mut used)?;
    if let Some(defs) = result.get_mut("$defs") {
        defs.as_object_mut()
            .ok_or(UNSUPPORTED)?
            .retain(|name, _| used.contains(name));
        if used.is_empty() {
            result.as_object_mut().ok_or(UNSUPPORTED)?.remove("$defs");
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests;
