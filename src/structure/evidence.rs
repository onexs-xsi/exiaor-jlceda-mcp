use super::*;
use std::collections::HashSet;

// Canonical host rows: type, ID, name, resolved parent UUID, reuse evidence.
#[derive(Clone, Serialize, Deserialize, PartialEq)]
pub(super) struct Row(
    pub String,
    pub String,
    pub String,
    pub Option<String>,
    pub bool,
);

#[derive(Serialize, Deserialize)]
pub(super) struct Tree(pub(super) Vec<Row>);

impl Tree {
    pub(super) fn parse(value: Value) -> Option<Self> {
        let tree: Self = serde_json::from_value(value).ok()?;
        if !tree.0.windows(2).all(|w| w[0].1 < w[1].1) {
            return None;
        }
        let mut children = HashSet::new();
        for Row(kind, id, name, parent, reuse) in &tree.0 {
            if !usable(id) || !usable(name) {
                return None;
            }
            match (kind.as_str(), parent) {
                ("board", None) if !reuse => {}
                ("page", Some(p)) if !reuse && tree.get(p)?.0 == "schematic" => {}
                ("schematic" | "pcb", None) => {}
                ("schematic" | "pcb", Some(p))
                    if tree.get(p)?.0 == "board" && children.insert((kind, p)) => {}
                _ => return None,
            }
        }
        Some(tree)
    }

    pub(super) fn get(&self, id: &str) -> Option<&Row> {
        self.0
            .binary_search_by(|r| r.1.as_str().cmp(id))
            .ok()
            .map(|i| &self.0[i])
    }

    pub(super) fn item(&self, id: &str) -> Value {
        self.get(id).map_or(
            Value::Null,
            |r| json!({"kind":r.0,"id":r.1,"name":r.2,"parent_id":r.3}),
        )
    }

    pub(super) fn family<'a>(&'a self, target: &'a Row) -> [Option<&'a String>; 3] {
        let board = if target.0 == "board" {
            Some(&target.1)
        } else {
            target.3.as_ref()
        };
        let child = |kind: &str| {
            self.0
                .iter()
                .find(|r| {
                    r.0 == kind && (r.1 == target.1 || board.is_some() && r.3.as_ref() == board)
                })
                .map(|r| &r.1)
        };
        [board, child("schematic"), child("pcb")]
    }

    pub(super) fn anchor_binding(&self, row: &Row) -> String {
        let board = row
            .3
            .as_deref()
            .and_then(|id| self.get(id))
            .and_then(|parent| parent.3.as_ref());
        sha256(json!([row.0, row.1, row.3, board]).to_string().as_bytes())
    }

    pub(super) fn digest(&self) -> String {
        sha256(json!(self).to_string().as_bytes())
    }

    // Recheck identity and the entire allowed tree delta independently of
    // the host acknowledgement. Only the normalized rows stay in memory.
    fn delta(&self, before: &Self, r: &Preview, id: &str) -> Option<Value> {
        let target = self.get(id)?;
        if target.0 != r.kind.item() || target.2 != r.name || target.4 {
            return None;
        }
        let adding = r.kind.adding();
        if adding != before.get(id).is_none() || !adding && r.target_id.as_deref() != Some(id) {
            return None;
        }
        for old in &before.0 {
            let now = self.get(&old.1)?;
            if old.1 == id {
                if old.0 != now.0 || old.3 != now.3 || old.4 || old.2 == now.2 {
                    return None;
                }
            } else if old != now {
                return None;
            }
        }
        let [board, schematic, pcb] = self.family(target);
        let mut pages = 0usize;
        if adding {
            if board.is_some_and(|b| before.get(b).is_some())
                || target.0 == "board" && (schematic.is_none() || pcb.is_none())
            {
                return None;
            }
            for row in self.0.iter().filter(|r| before.get(&r.1).is_none()) {
                if row.4 {
                    return None;
                }
                if row.0 == "page" && row.3.as_ref() == schematic {
                    pages += 1;
                } else if ![board, schematic, pcb].contains(&Some(&row.1)) {
                    return None;
                }
            }
        } else if self.0.len() != before.0.len() {
            return None;
        }
        Some(json!({"board_id":board,"target_schematic_id":schematic,
            "target_pcb_id":pcb,"added_pages":pages,"after_inventory_sha256":self.digest()}))
    }
}

fn digest(value: &Value) -> bool {
    value.as_str().is_some_and(|v| {
        v.len() == 64
            && v.bytes()
                .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    })
}

pub(super) fn operation(intent: &Value) -> Option<Kind> {
    serde_json::from_value(intent["operation"].clone()).ok()
}

pub(crate) fn is_operation(intent: &Value) -> bool {
    operation(intent).is_some()
}

pub(crate) fn valid_intent(intent: &Value) -> bool {
    let Some(kind) = operation(intent) else {
        return false;
    };
    let identity = if kind.adding() {
        intent["target_id"].is_null() && intent["previous_name"].is_null()
    } else {
        intent["target_id"].as_str().is_some_and(usable)
            && intent["previous_name"].as_str().is_some_and(usable)
            && intent["name"] != intent["previous_name"]
    };
    identity
        && intent["save"] == false
        && intent.get("schematic_id").is_none()
        && digest(&intent["inventory_sha256"])
        && intent.get("anchor_binding_sha256").is_none_or(digest)
        && intent
            .get("previous_links_sha256")
            .is_none_or(|v| !kind.adding() && digest(v))
        && digest(&intent["window_id"])
        && intent["tab_id"].as_str().is_some_and(usable)
        && intent["name"].as_str().is_some_and(valid_name)
}

pub(crate) fn consistent(intent: &Value, result: &Value) -> bool {
    let Some(kind) = operation(intent) else {
        return false;
    };
    let anchor = if intent["document_type"] == "pcb" {
        &intent["pcb_id"]
    } else {
        &intent["page_id"]
    };
    let id = &result["target_id"];
    if result["operation"] != intent["operation"]
        || result["inventory_sha256"] != intent["inventory_sha256"]
        || !id.as_str().is_some_and(usable)
        || result["saved"] == true
        || (if kind.adding() {
            id == anchor
        } else {
            id != &intent["target_id"]
        })
    {
        return false;
    }
    if result["state"] == "partial" {
        return kind.adding() && result["verified"] == false && result["name"].is_null();
    }
    let changed = &result["active_document_id"] != anchor;
    let b = &result["board_id"];
    let p = &result["target_pcb_id"];
    let s = &result["target_schematic_id"];
    let mut ids = HashSet::new();
    let matches = match kind.item() {
        "board" => id == b && (!kind.adding() || p.is_string() && s.is_string()),
        "pcb" => id == p,
        _ => id == s,
    };
    matches
        && [b, p, s]
            .into_iter()
            .all(|v| v.is_null() || v.as_str().is_some_and(|x| usable(x) && ids.insert(x)))
        && (!b.is_null() || p.is_null() || s.is_null())
        && result["state"] == "verified"
        && result["verified"] == true
        && result["name"] == intent["name"]
        && digest(&result["after_inventory_sha256"])
        && result["after_inventory_sha256"] != intent["inventory_sha256"]
        && result["active_document_id"].as_str().is_some_and(usable)
        && result["active_tab_changed"] == changed
        && (!changed || kind.adding())
        && result["added_pages"]
            .as_u64()
            .is_some_and(|n| n == 0 || kind.adding() && !s.is_null())
}

impl Apply {
    pub(super) fn intent(&self, s: &Snapshot, time: u64) -> Value {
        let r = &self.request;
        let mut intent = json!({"time_unix":time,"operation":r.kind,"project_id":r.project_id,
            "window_id":s.info.window_id(),"tab_id":s.tab,"revision":s.revision,
            "inventory_sha256":s.inventory_sha256,"save":false,"target_id":r.target_id,"name":r.name,
            "previous_name":r.target_id.as_deref().and_then(|id|s.list.get(id)).map(|r|&r.2)});
        // Hash just the links needed to distinguish a move from unrelated
        // inventory drift. Do not store neighboring IDs or names.
        if let Some(anchor) = s.list.get(&r.document_id) {
            intent["anchor_binding_sha256"] = json!(s.list.anchor_binding(anchor));
        }
        if let Some(target) = r.target_id.as_deref().and_then(|id| s.list.get(id)) {
            intent["previous_links_sha256"] =
                json!(sha256(json!(s.list.family(target)).to_string().as_bytes()));
        }
        if s.list.get(&r.document_id).is_some_and(|a| a.0 == "pcb") {
            intent["document_type"] = json!("pcb");
            intent["pcb_id"] = json!(r.document_id);
        } else {
            intent["page_id"] = json!(r.document_id);
        }
        intent
    }

    pub(super) fn receipt(&self, s: &Snapshot, intent: &Value, mut reply: Value) -> Value {
        let r = &self.request;
        let mut base = json!({"plan_id":self.plan_id,"operation":r.kind,"page_id":intent["page_id"],
            "pcb_id":intent["pcb_id"],"before_revision":s.revision,"inventory_sha256":s.inventory_sha256,
            "target_id":r.target_id,"name":null,"verified":false,"state":"unknown"});
        if reply["state"] == "rejected" {
            base["state"] = json!("rejected");
            return base;
        }
        let after = reply["list"].take();
        let Some(id) = reply["id"].as_str().filter(|id| usable(id)) else {
            return base;
        };
        if r.kind.adding() && s.list.get(id).is_none() {
            base["target_id"] = json!(id);
            if reply["state"] == "partial" {
                base["state"] = json!("partial");
                return base;
            }
        }
        if reply["state"] != "verified" || reply["verified"] != true {
            return base;
        }
        let Some(list) = Tree::parse(after) else {
            return base;
        };
        let Some(active) = reply["active_id"].as_str().and_then(|x| list.get(x)) else {
            return base;
        };
        if !matches!(active.0.as_str(), "page" | "pcb")
            || active.1 != r.document_id && s.list.get(&active.1).is_some()
            || !reply["tab"].as_str().is_some_and(usable)
        {
            return base;
        }
        let Some(Value::Object(delta)) = list.delta(&s.list, r, id) else {
            return base;
        };
        let mut verified = base.clone();
        for (key, value) in delta {
            verified[key] = value;
        }
        verified["state"] = json!("verified");
        verified["verified"] = json!(true);
        verified["name"] = json!(r.name);
        verified["active_document_id"] = json!(active.1);
        verified["active_tab_changed"] = json!(reply["tab"] != s.tab);
        if consistent(intent, &verified) {
            verified
        } else {
            base
        }
    }
}
