//! Resolve an exact recorded ID in the same scoped inventory used at preview.
//! Keep rows private. An observed topology never changes the original receipt.
use super::{
    Kind, Tree, consistent,
    evidence::{Row, operation},
    sha256,
};
use serde_json::{Value, json};

fn identity<'a>(
    adding: bool,
    intent: &'a Value,
    result: &'a Value,
) -> Result<(&'static str, &'a str), &'static str> {
    let recorded = result["target_id"].as_str().filter(|id| super::usable(id));
    if adding {
        // Neither an old digest nor even one unique matching title binds an ID.
        let id = recorded.ok_or("missing")?;
        if !matches!(
            result["state"].as_str(),
            Some("partial" | "unknown" | "verified")
        ) || result["inventory_sha256"] != intent["inventory_sha256"]
            || intent["page_id"] == id
            || intent["pcb_id"] == id
        {
            return Err("conflict");
        }
        Ok(("result", id))
    } else {
        let id = intent["target_id"].as_str().ok_or("missing")?;
        if (!result["target_id"].is_null() && recorded != Some(id))
            || (!result["inventory_sha256"].is_null()
                && result["inventory_sha256"] != intent["inventory_sha256"])
        {
            return Err("conflict");
        }
        Ok(("intent", id))
    }
}

// Compare a counterfactual set of rows to the immutable before digest. No
// native command, navigation, backup patch or name-based lookup occurs here.
fn isolated(tree: &Tree, target: &Row, kind: Kind, intent: &Value) -> bool {
    if target.4 || target.2 != intent["name"] {
        return false;
    }
    let mut previous = Tree(tree.0.clone());
    if kind.adding() {
        let family = tree.family(target);
        if target.0 == "board" && (family[1].is_none() || family[2].is_none()) {
            return false;
        }
        previous.0.retain(|r| {
            !family.contains(&Some(&r.1))
                && !(r.0 == "page" && family[1].is_some() && r.3.as_ref() == family[1])
        });
    } else {
        let Some(row) = previous.0.iter_mut().find(|r| r.1 == target.1) else {
            return false;
        };
        let Some(name) = intent["previous_name"].as_str() else {
            return false;
        };
        row.2 = name.to_owned();
    }
    intent["inventory_sha256"] == previous.digest()
}

fn bindings(
    tree: &Tree,
    target: &Row,
    intent: &Value,
    result: &Value,
    exact_old: bool,
) -> Option<bool> {
    let family = tree.family(target);
    let previous = intent
        .get("previous_links_sha256")
        .map(|old| old == &sha256(json!(family).to_string().as_bytes()));
    let recorded = if result["state"] == "verified" {
        let mut same = true;
        for (key, id) in ["board_id", "target_schematic_id", "target_pcb_id"]
            .into_iter()
            .zip(family)
        {
            same &= result.get(key)? == &json!(id);
        }
        Some(same)
    } else {
        None
    };
    match (previous, recorded) {
        (Some(a), Some(b)) => Some(a && b),
        (None, None) => exact_old.then_some(true),
        (a, b) => a.or(b),
    }
}

pub(crate) fn compare(intent: &Value, result: &Value, list: Value) -> Option<Value> {
    let kind = operation(intent)?;
    let tree = Tree::parse(list)?;
    let (anchor_key, anchor_type) = if intent["document_type"] == "pcb" {
        ("pcb_id", "pcb")
    } else {
        ("page_id", "page")
    };
    let anchor_id = intent[anchor_key].as_str()?;
    let anchor = tree.get(anchor_id).filter(|row| row.0 == anchor_type)?;
    let digest = tree.digest();
    let before = intent["inventory_sha256"] == digest;
    let verified = result["state"] == "verified" && consistent(intent, result);
    let after = verified && result["after_inventory_sha256"] == digest;
    let inventory = match (before, after, verified) {
        (true, _, _) => "matches_before",
        (_, true, _) => "matches_recorded_after",
        (_, _, true) => "differs_from_both",
        _ => "differs_from_before",
    };
    let owner = intent
        .get("anchor_binding_sha256")
        .map(|v| v == &tree.anchor_binding(anchor))
        .or_else(|| (before || after).then_some(true));
    let mut fields = json!({"target_id_source":"missing","relation":"unverified","reason":null,
        "target_present":null,"type_matches":null,"reuse_detected":null,
        "matches_requested_name":null,"matches_previous_name":null,
        "links_match_recorded":null,"added_pages_match":null,
        "anchor_parent_matches":owner,"isolated_delta":null,"inventory_relation":inventory});
    let (origin, id) = match identity(kind.adding(), intent, result) {
        Ok(pair) => pair,
        Err(code) => {
            fields["target_id_source"] = json!(code);
            fields["reason"] = json!(code);
            return Some(fields);
        }
    };
    fields["target_id_source"] = json!(origin);
    let Some(target) = tree.get(id) else {
        fields["target_present"] = json!(false);
        fields["relation"] = json!("target_missing");
        return Some(fields);
    };
    fields["target_present"] = json!(true);
    fields["type_matches"] = json!(target.0 == kind.item());
    if target.0 != kind.item() {
        fields["reason"] = json!("type_changed");
        return Some(fields);
    }
    let family = tree.family(target);
    let reuse = tree.0.iter().any(|r| r.4 && family.contains(&Some(&r.1)));
    let requested = target.2 == intent["name"];
    let previous = intent["previous_name"].as_str().map(|v| target.2 == v);
    let delta = isolated(&tree, target, kind, intent);
    let links = bindings(
        &tree,
        target,
        intent,
        result,
        !kind.adding() && (before || delta),
    );
    let pages = if verified && kind.adding() {
        let count = tree
            .0
            .iter()
            .filter(|row| row.0 == "page" && family[1].is_some() && row.3.as_ref() == family[1])
            .count();
        Some(result["added_pages"] == count)
    } else {
        None
    };
    fields["matches_requested_name"] = json!(requested);
    fields["matches_previous_name"] = json!(previous);
    fields["reuse_detected"] = json!(reuse);
    fields["links_match_recorded"] = json!(links);
    fields["added_pages_match"] = json!(pages);
    fields["isolated_delta"] = json!(delta);
    let focused = result["active_document_id"].as_str().is_some_and(|doc| {
        doc == anchor_id
            || kind.adding()
                && tree.get(doc).is_some_and(|r| {
                    r.0 == "pcb" && family[2] == Some(&r.1)
                        || r.0 == "page" && family[1].is_some() && r.3.as_ref() == family[1]
                })
    });
    let reason = if reuse {
        Some("reuse")
    } else if owner == Some(false) {
        Some("anchor_moved")
    } else if after && (!focused || !delta || links != Some(true) || pages == Some(false)) {
        Some("receipt_conflict")
    } else if verified && !after && delta {
        Some("after_conflict")
    } else if kind.adding() && before {
        Some("id_existed_before")
    } else {
        None
    };
    if let Some(reason) = reason {
        fields["reason"] = json!(reason);
        return Some(fields);
    }
    fields["relation"] = json!(if links == Some(false) {
        "links_changed"
    } else if before && previous == Some(true) {
        "matches_before"
    } else if !requested {
        "name_differs"
    } else if !delta {
        "inventory_changed"
    } else if after {
        "matches_recorded_after"
    } else {
        "matches_requested_delta"
    });
    Some(fields)
}
