//! List only documents belonging to the selected project. No navigation.
use std::collections::{HashMap, HashSet};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::catalog::Problem;
use crate::editor::{self, CHANGED, INVALID_REPLY, Info, Target};
use crate::outputs::sha256;

const TREE: &str = include_str!("editor/project.js");

#[derive(Clone, Copy, Deserialize, Serialize, schemars::JsonSchema, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Board,
    Schematic,
    Page,
    Pcb,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Documents {
    #[serde(flatten)]
    target: Target,
    /// Restrict items to one kind. The active document and overall counts are unfiltered.
    kind: Option<Kind>,
    /// Case-insensitive substring of the display name. Names can repeat.
    name: Option<String>,
    /// Exact document or board ID.
    id: Option<String>,
    /// Exact parent ID. Pages belong to schematics. A schematic or PCB without a confirmed board has null parent_id.
    parent_id: Option<String>,
    /// On continuation pass snapshot_id from the previous result. Binds the window, project, active document, full ordered directory and exact filters. Offset and limit may change. This does not check drawing content.
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[0-9a-f]{64}$"))]
    expected_snapshot: Option<String>,
    /// Number of matching rows to skip.
    #[serde(default)]
    offset: u32,
    /// Number of rows to return (1 to 100).
    #[serde(default = "default_limit")]
    #[schemars(range(min = 1, max = 100))]
    limit: u32,
}

fn default_limit() -> u32 {
    20
}

#[derive(Deserialize, Serialize)]
struct Item {
    kind: Kind,
    id: String,
    name: String,
    parent_id: Option<String>,
    // Compute both values from all native siblings before filtering or paging.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    page_number: Option<usize>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    schematic_page_count: Option<usize>,
}

#[derive(Deserialize)]
struct Tree {
    active_id: Option<String>,
    active_kind: Option<Kind>,
    active_tab_id: Option<String>,
    items: Vec<Item>,
}

impl Documents {
    fn validate(&self) -> Result<(), Problem> {
        if !(1..=100).contains(&self.limit)
            || [&self.name, &self.id, &self.parent_id]
                .into_iter()
                .flatten()
                .any(|v| v.trim().is_empty())
        {
            return Err(Problem {
                code: "invalid_args",
                message: "Use nonblank filters and a limit from 1 to 100.",
            });
        }
        if self.expected_snapshot.as_deref().is_some_and(|id| {
            id.len() != 64
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        }) {
            return Err(Problem {
                code: "invalid_args",
                message: "Use the complete lowercase snapshot_id returned by project.documents.",
            });
        }
        Ok(())
    }

    pub async fn read(&self) -> Result<Value, Problem> {
        self.validate()?;
        let (info, data) = editor::query(&self.target, TREE, Value::Null).await?;
        if data.is_null() {
            return Err(CHANGED);
        }
        self.render(
            info,
            serde_json::from_value(data).map_err(|_| INVALID_REPLY)?,
        )
    }

    fn render(&self, info: Info, mut tree: Tree) -> Result<Value, Problem> {
        let mut seen = HashMap::new();
        for row in &tree.items {
            if row.id.trim().is_empty()
                || row.name.trim().is_empty()
                || seen.insert(row.id.as_str(), row.kind).is_some()
            {
                return Err(INVALID_REPLY);
            }
        }
        let mut children = HashSet::new();
        for row in &tree.items {
            match (row.kind, row.parent_id.as_deref()) {
                (Kind::Page, Some(id)) if seen.get(id) == Some(&Kind::Schematic) => {}
                (Kind::Schematic | Kind::Pcb, Some(id))
                    if seen.get(id) == Some(&Kind::Board) && children.insert((id, row.kind)) => {}
                (Kind::Board | Kind::Schematic | Kind::Pcb, None) => {}
                _ => return Err(INVALID_REPLY),
            }
        }
        // getAllSchematicPagesInfo also supplies the order used by a page
        // reorder. Neither a repeated name nor a title-block number is a key.
        let mut totals = HashMap::<String, usize>::new();
        for row in tree.items.iter_mut().filter(|row| row.kind == Kind::Page) {
            let parent = row.parent_id.as_deref().ok_or(INVALID_REPLY)?;
            let n = totals.entry(parent.to_owned()).or_default();
            *n += 1;
            row.page_number = Some(*n);
        }
        for row in tree.items.iter_mut().filter(|row| row.kind == Kind::Page) {
            let parent = row.parent_id.as_deref().ok_or(INVALID_REPLY)?;
            row.schematic_page_count = totals.get(parent).copied();
        }
        let count = |kind| tree.items.iter().filter(|i| i.kind == kind).count();
        let active = tree.items.iter().find(|i| {
            matches!(i.kind, Kind::Page | Kind::Pcb)
                && tree.active_kind == Some(i.kind)
                && tree.active_id.as_ref() == Some(&i.id)
        });
        let active_tab_id = active.and(tree.active_tab_id.as_deref());
        if active_tab_id.is_some_and(|id| {
            id.trim().is_empty() || id.len() > 512 || id.chars().any(char::is_control)
        }) {
            return Err(INVALID_REPLY);
        }
        let active_board_id = active.and_then(|row| {
            let parent = row.parent_id.as_deref()?;
            if row.kind == Kind::Pcb {
                Some(parent)
            } else {
                tree.items
                    .iter()
                    .find(|p| p.kind == Kind::Schematic && p.id == parent)?
                    .parent_id
                    .as_deref()
            }
        });
        // Bind the returned directory, including off-page rows. This is not
        // a document revision, a claim about drawings or a write token.
        let snapshot = sha256(
            &serde_json::to_vec(&(
                "project-directory-v2",
                &info,
                active,
                active_tab_id,
                &tree.items,
                self.kind,
                &self.name,
                &self.id,
                &self.parent_id,
            ))
            .map_err(|_| INVALID_REPLY)?,
        );
        if self
            .expected_snapshot
            .as_deref()
            .is_some_and(|s| s != snapshot)
        {
            return Err(Problem {
                code: "directory_changed",
                message: "The window, active document, project directory or filters changed. Start project.documents again at offset 0 without expected_snapshot.",
            });
        }
        let name = self.name.as_deref().map(str::to_lowercase);
        let matches = tree.items.iter().filter(|i| {
            self.kind.is_none_or(|k| k == i.kind)
                && self.id.as_ref().is_none_or(|id| id == &i.id)
                && self
                    .parent_id
                    .as_ref()
                    .is_none_or(|id| Some(id) == i.parent_id.as_ref())
                && name
                    .as_ref()
                    .is_none_or(|n| i.name.to_lowercase().contains(n))
        });
        let total = matches.clone().count();
        let rows: Vec<_> = matches
            .skip(self.offset as usize)
            .take(self.limit as usize)
            .collect();
        let end = self.offset as usize + rows.len();
        Ok(json!({
            "editor":info,"active":active,"snapshot_id":snapshot,
            "active_tab_id":active_tab_id,"active_board_id":active_board_id,
            "counts":{"boards":count(Kind::Board),"schematics":count(Kind::Schematic),
                "pages":count(Kind::Page),"pcbs":count(Kind::Pcb)},
            "total":total,"offset":self.offset,"next_offset":(end<total).then_some(end),"items":rows
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn info() -> Info {
        Info {
            project: "Demo".into(),
            project_id: "test".into(),
            session: "user-session".into(),
            editor_version: "1.2.3".into(),
            mode: "ONLINE".into(),
        }
    }
    fn tree() -> Tree {
        serde_json::from_value(json!({"active_id":"a","active_kind":"page","items":[
           {"kind":"schematic","id":"s","name":"Demo"},
           {"kind":"page","id":"a","name":"P1","parent_id":"s"},
           {"kind":"page","id":"b","name":"P1","parent_id":"s"}
        ]}))
        .unwrap()
    }
    #[test]
    fn active_binding_survives_filters_and_detects_reopened_tabs() {
        let make = |tab: &str| {
            serde_json::from_value(json!({
                "active_id":"a","active_kind":"page","active_tab_id":tab,"items":[
                    {"kind":"board","id":"board","name":"Board"},
                    {"kind":"schematic","id":"s","name":"Main","parent_id":"board"},
                    {"kind":"page","id":"a","name":"P1","parent_id":"s"}
                ]
            }))
            .unwrap()
        };
        let mut q: Documents =
            serde_json::from_value(json!({"project":"Demo","kind":"pcb"})).unwrap();
        let v = q.render(info(), make("one")).unwrap();
        assert_eq!(v["total"], 0);
        assert_eq!(v["active_board_id"], "board");
        assert_eq!(v["active_tab_id"], "one");
        q.expected_snapshot = v["snapshot_id"].as_str().map(str::to_owned);
        assert_eq!(
            q.render(info(), make("two")).unwrap_err().code,
            "directory_changed"
        );
        assert_eq!(
            q.render(info(), make(" ")).unwrap_err().code,
            INVALID_REPLY.code
        );
    }
    #[test]
    fn same_names_remain_distinct_and_active_is_not_filtered() {
        let mut q: Documents =
            serde_json::from_value(json!({"project":"Demo","kind":"page","name":"p1","limit":1}))
                .unwrap();
        let page = q.render(info(), tree()).unwrap();
        assert_eq!(page["total"], 2);
        assert_eq!(page["next_offset"], 1);
        q.offset = 1;
        let page = q.render(info(), tree()).unwrap();
        assert!(page["next_offset"].is_null());
        assert_eq!(page["items"][0]["id"], "b");
        assert_eq!(page["active"]["id"], "a");
        q.parent_id = Some("different".into());
        assert_eq!(q.render(info(), tree()).unwrap()["total"], 0);
    }
    #[test]
    fn sibling_order_ignores_other_parents_and_survives_single_id_filter() {
        let mut t = tree();
        let extra: Vec<Item> = serde_json::from_value(json!([
            {"kind":"schematic","id":"s2","name":"Other"},
            {"kind":"page","id":"other","parent_id":"s2","name":"P1","page_number":44}
        ]))
        .unwrap();
        t.items.splice(2..2, extra);
        let mut q: Documents = serde_json::from_value(json!({"project":"Demo","id":"b"})).unwrap();
        let only = q.render(info(), t).unwrap();
        assert_eq!(only["items"][0]["page_number"], 2);
        assert_eq!(only["items"][0]["schematic_page_count"], 2);
        assert_eq!(only["active"]["page_number"], 1);
        assert_eq!(only["counts"]["pages"], 3);
        q.id = Some("s".into());
        let doc = q.render(info(), tree()).unwrap();
        assert!(doc["items"][0].get("page_number").is_none());
    }
    #[test]
    fn directory_snapshot_binds_context_order_and_filters_but_not_paging() {
        let mut q: Documents =
            serde_json::from_value(json!({"project":"Demo","kind":"page","limit":1})).unwrap();
        let first = q.render(info(), tree()).unwrap();
        q.expected_snapshot = first["snapshot_id"].as_str().map(String::from);
        q.offset = 1;
        q.limit = 10;
        q.validate().unwrap();
        let next = q.render(info(), tree()).unwrap();
        assert_eq!(next["items"][0]["id"], "b");
        assert_eq!(next["snapshot_id"], first["snapshot_id"]);

        let changed = |info, tree| {
            assert_eq!(q.render(info, tree).unwrap_err().code, "directory_changed");
        };
        let mut window = info();
        window.session = "another".into();
        changed(window, tree());
        let mut active = tree();
        active.active_id = Some("b".into());
        changed(info(), active);
        let mut ordered = tree();
        ordered.items.swap(1, 2);
        changed(info(), ordered);
        let mut hidden = tree();
        hidden.items[0].name = "Renamed".into();
        changed(info(), hidden);
        q.name = Some("p1".into());
        assert_eq!(
            q.render(info(), tree()).unwrap_err().code,
            "directory_changed"
        );
        q.expected_snapshot = Some("A".repeat(64));
        assert_eq!(q.validate().unwrap_err().code, "invalid_args");
    }
    #[test]
    fn active_requires_exact_kind_and_ids_are_unique_across_kinds() {
        let q: Documents = serde_json::from_value(json!({"project":"Demo"})).unwrap();
        let mut wrong = tree();
        wrong.active_kind = Some(Kind::Pcb);
        assert!(q.render(info(), wrong).unwrap()["active"].is_null());
        let mut conflicting = tree();
        conflicting.items.push(
            serde_json::from_value(json!({
                "kind":"pcb","id":"a","name":"PCB"
            }))
            .unwrap(),
        );
        assert_eq!(q.render(info(), conflicting), Err(INVALID_REPLY));
        let mut bad = tree();
        bad.items[0].parent_id = Some("a".into());
        assert_eq!(q.render(info(), bad), Err(INVALID_REPLY));
    }
    #[test]
    fn missing_active_and_empty_projects_are_not_failures() {
        let q: Documents = serde_json::from_value(json!({"project":"Demo"})).unwrap();
        let page = q
            .render(
                info(),
                Tree {
                    active_id: None,
                    active_kind: None,
                    active_tab_id: None,
                    items: Vec::new(),
                },
            )
            .unwrap();
        assert_eq!(page["items"], json!([]));
        assert!(page["active"].is_null());
    }
    #[test]
    fn inconsistent_trees_and_unknown_inputs_are_rejected() {
        let q: Documents = serde_json::from_value(json!({"project":"Demo"})).unwrap();
        let mut rows = tree();
        rows.items.remove(0);
        assert_eq!(q.render(info(), rows), Err(INVALID_REPLY));
        let mut rows = tree();
        rows.items[2].id = "a".into();
        assert_eq!(q.render(info(), rows), Err(INVALID_REPLY));
        assert!(
            serde_json::from_value::<Documents>(json!({"project":"Demo","unknown":true})).is_err()
        );
    }
}
