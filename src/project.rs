//! List only documents belonging to the selected project. No navigation.
use std::collections::HashSet;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::catalog::Problem;
use crate::editor::{self, CHANGED, INVALID_REPLY, Info, Target};

const TREE: &str = r#"
const active = () => eda.dmt_SelectControl.getCurrentDocumentInfo();
const current = await active();
const [boards, schematics, pages, pcbs] = await Promise.all([
    eda.dmt_Board.getAllBoardsInfo(), eda.dmt_Schematic.getAllSchematicsInfo(),
    eda.dmt_Schematic.getAllSchematicPagesInfo(), eda.dmt_Pcb.getAllPcbsInfo()
]);
const now = await active();
if (current?.uuid !== now?.uuid || current?.tabId !== now?.tabId ||
    current?.parentProjectUuid !== now?.parentProjectUuid ||
    [boards,schematics,pcbs].some(rows => rows.some(x => x.parentProjectUuid !== uuid)))
    return null;
const row = (kind,x,parent_id) => ({kind,id:x.uuid,name:x.name,parent_id});
const boardId = x => {
    const matches = boards.filter(b => b.name === x.parentBoardName);
    return matches.length === 1 ? matches[0].uuid : null;
};
return {
    active_id: now?.parentProjectUuid === uuid ? (now.uuid ?? null) : null,
    items: [
        ...boards.map(x=>row("board",x,null)),
        ...schematics.map(x=>row("schematic",x,boardId(x))),
        ...pages.map(x=>row("page",x,x.parentSchematicUuid)),
        ...pcbs.map(x=>row("pcb",x,boardId(x)))
    ]
};
"#;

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
    /// Exact parent ID. A page belongs to a schematic, a schematic or PCB to a board.
    parent_id: Option<String>,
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
}

#[derive(Deserialize)]
struct Tree {
    active_id: Option<String>,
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

    fn render(&self, info: Info, tree: Tree) -> Result<Value, Problem> {
        let mut seen = HashSet::new();
        for row in &tree.items {
            if row.id.trim().is_empty()
                || row.name.trim().is_empty()
                || !seen.insert((row.kind, row.id.as_str()))
            {
                return Err(INVALID_REPLY);
            }
        }
        if tree.items.iter().any(|row| {
            row.kind == Kind::Page
                && !row
                    .parent_id
                    .as_deref()
                    .is_some_and(|id| seen.contains(&(Kind::Schematic, id)))
        }) {
            return Err(INVALID_REPLY);
        }
        let count = |kind| tree.items.iter().filter(|i| i.kind == kind).count();
        let active = tree.items.iter().find(|i| {
            matches!(i.kind, Kind::Page | Kind::Pcb) && tree.active_id.as_ref() == Some(&i.id)
        });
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
            "editor":info,"active":active,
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
        serde_json::from_value(json!({"active_id":"a","items":[
           {"kind":"schematic","id":"s","name":"Demo"},
           {"kind":"page","id":"a","name":"P1","parent_id":"s"},
           {"kind":"page","id":"b","name":"P1","parent_id":"s"}
        ]}))
        .unwrap()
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
    fn missing_active_and_empty_projects_are_not_failures() {
        let q: Documents = serde_json::from_value(json!({"project":"Demo"})).unwrap();
        let page = q
            .render(
                info(),
                Tree {
                    active_id: None,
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
