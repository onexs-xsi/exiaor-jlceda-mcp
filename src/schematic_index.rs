//! Read a parent schematic by exact page addresses without loading or activating sibling tabs.
use rmcp::schemars;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    catalog::{Action, Outcome, Problem},
    editor::{self, Info, Target},
    outputs::sha256,
    paging::Paging,
    schematic::{invalid, page_error},
};

const QUERY: &str = concat!(
    include_str!("editor/page.js"),
    "\n",
    include_str!("editor/schematic_index.js")
);

#[derive(Clone, Copy, Default, Deserialize, Serialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum View {
    /// 可稳定读取的区域对象总计和逐页覆盖。未请求器件源详情。
    #[default]
    Summary,
    /// 按宿主目录次序列出图页、覆盖状态、原因与区域对象数。
    Pages,
    /// 按页列器件，补读源分部、唯一标识、引脚数和同位号关系。保留每一个实例。
    Parts,
    /// 按页和器件列源引脚。坐标单位 10 mil，不能据此确定所在网络。
    Pins,
    /// 每一页分别汇总导线、标签和网络符号中完全相同的名称。非电气网表。
    Nets,
    /// 导线组及宿主报告的组级网络名，可能和标签原值不同。
    Wires,
    /// 标签原值、同页父导线与网络符号。仅在能核对类型时标出端口。
    Markers,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Inspect {
    /// 已打开的桌面工程显示名，精确匹配。
    project: String,
    /// 工程 UUID。
    project_id: String,
    /// editor.windows 返回的窗口标识。有同名窗口时必须提供。
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[0-9a-f]{64}$"))]
    window_id: Option<String>,
    /// 当前活动原理图页 UUID。读取期间保持该标签活动。
    page_id: String,
    /// 该页所在原理图 UUID，对应 project.documents 中图页的 parent_id。
    schematic_id: String,
    #[serde(default)]
    view: View,
    /// 只查指定的同级图页 UUID。省略时逐页查整个父原理图。
    target_page_id: Option<String>,
    /// parts / pins 精确位号，不合并同位号的分部。
    designator: Option<String>,
    /// parts / pins 精确器件图元 ID。跨页可能重名。
    component_id: Option<String>,
    /// pins 精确引脚编号，保留前导零。
    pin_number: Option<String>,
    /// nets / wires / markers 精确原名，按所选对象自身的网络名筛选。
    net: Option<String>,
    /// 续查时传上次的 snapshot_id，保持相同窗口、活动页、父图、视图和筛选。仅约束索引结果。
    #[schemars(length(min = 64, max = 64), regex(pattern = "^[0-9a-f]{64}$"))]
    expected_snapshot: Option<String>,
    #[serde(flatten)]
    paging: Paging,
}

impl Inspect {
    fn input(&self) -> Result<Value, Problem> {
        self.paging.check()?;
        if [
            &self.project,
            &self.project_id,
            &self.page_id,
            &self.schematic_id,
        ]
        .into_iter()
        .chain(
            [
                &self.target_page_id,
                &self.designator,
                &self.component_id,
                &self.pin_number,
                &self.net,
            ]
            .into_iter()
            .flatten(),
        )
        .any(|v| v.trim().is_empty())
        {
            return Err(invalid("请填写完整的工程、图页、父原理图和非空筛选值。"));
        }
        if ((self.designator.is_some() || self.component_id.is_some())
            && !matches!(self.view, View::Parts | View::Pins))
            || (self.pin_number.is_some() && !matches!(self.view, View::Pins))
            || (self.net.is_some()
                && !matches!(self.view, View::Nets | View::Wires | View::Markers))
        {
            return Err(invalid(
                "位号和器件 ID 仅适用于 parts、pins，引脚编号仅适用于 pins，网络名仅适用于 nets、wires、markers。",
            ));
        }
        if (self.paging.offset > 0 && self.expected_snapshot.is_none())
            || self.expected_snapshot.as_ref().is_some_and(|s| {
                s.len() != 64
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
            })
        {
            return Err(invalid(
                "续查请将上一次返回的完整 snapshot_id 传入 expected_snapshot。",
            ));
        }
        Ok(json!({
            "page_id":self.page_id, "schematic_id":self.schematic_id, "view":self.view,
            "target_page_id":self.target_page_id, "designator":self.designator,
            "component_id":self.component_id, "pin_number":self.pin_number, "net":self.net
        }))
    }

    fn render(&self, info: Info, input: &Value, mut data: Value) -> Outcome {
        if let Some(issue) = data["issue"].as_str() {
            return Err(match issue {
                "tree_changed" => Problem {
                    code: "schematic_changed",
                    message: "父原理图或图页身份不唯一、不匹配或目录已变化。请重新查看 project.documents。",
                },
                "page_missing" => Problem {
                    code: "page_missing",
                    message: "target_page_id 不属于当前父原理图。",
                },
                "index_size" => Problem {
                    code: "index_size",
                    message: "图页或索引对象过多，请用 target_page_id、器件 ID 或位号缩小读取范围。",
                },
                other => page_error(other),
            });
        }
        if data["page"]["id"] != self.page_id
            || data["page"]["schematic_id"] != self.schematic_id
            || data["schematic"]["id"] != self.schematic_id
            || data["view"] != input["view"]
            || !data["coverage"]["pages"].is_array()
            || !data["counts"].is_object()
            || !data["scope"].is_object()
        {
            return Err(editor::INVALID_REPLY);
        }
        // Bind every matching row before slicing. This is not a drawing revision or write token.
        let snapshot = sha256(
            &serde_json::to_vec(&("schematic-index-v1", &info, input, &data))
                .map_err(|_| editor::INVALID_REPLY)?,
        );
        if self
            .expected_snapshot
            .as_deref()
            .is_some_and(|s| s != snapshot)
        {
            return Err(Problem {
                code: "index_changed",
                message: "读取目标、筛选或索引结果已变化。请移除 expected_snapshot 并从 offset 0 重新读取。",
            });
        }
        let rows = data["items"].take();
        let page = self
            .paging
            .rows(rows.as_array().ok_or(editor::INVALID_REPLY)?);
        for key in ["total", "offset", "next_offset", "items"] {
            data[key] = page[key].clone();
        }
        data["editor"] = json!(info);
        data["snapshot_id"] = json!(snapshot);
        Ok(data)
    }
}

impl Action for Inspect {
    async fn run(self) -> Outcome {
        let input = self.input()?;
        let target = Target {
            project: self.project.clone(),
            project_id: Some(self.project_id.clone()),
            window_id: self.window_id.clone(),
        };
        let (info, data) = editor::query(&target, QUERY, input.clone()).await?;
        self.render(info, &input, data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> Info {
        Info {
            project: "Demo".into(),
            project_id: "project".into(),
            session: "example".into(),
            editor_version: "1".into(),
            mode: "ONLINE".into(),
        }
    }

    #[test]
    fn continuation_covers_all_rows_and_filters_but_allows_resizing() {
        let mut q: Inspect = serde_json::from_value(json!({
            "project":"Demo","project_id":"project","page_id":"p1","schematic_id":"s",
            "view":"parts","limit":1
        }))
        .unwrap();
        let mut data = json!({
            "page":{"id":"p1","schematic_id":"s"},"schematic":{"id":"s"},
            "view":"parts","scope":{},"coverage":{"pages":[{"page_id":"p1"},{"page_id":"p2"}]},
            "counts":{"parts":2},"items":[{"page_id":"p1","unit":"A"},{"page_id":"p2","unit":"B"}]
        });
        let start = q.render(info(), &q.input().unwrap(), data.clone()).unwrap();
        assert_eq!(start["next_offset"], 1);
        q.paging.offset = 1;
        assert_eq!(q.input().unwrap_err().code, "invalid_args");
        q.expected_snapshot = start["snapshot_id"].as_str().map(String::from);
        q.paging.limit = 20;
        let second = q.render(info(), &q.input().unwrap(), data.clone()).unwrap();
        assert_eq!(second["items"][0]["unit"], "B");
        assert_eq!(start["snapshot_id"], second["snapshot_id"]);
        q.component_id = Some("part".into());
        assert_eq!(
            q.render(info(), &q.input().unwrap(), data.clone())
                .unwrap_err()
                .code,
            "index_changed"
        );
        q.component_id = None;
        data["items"][0]["unit"] = json!("changed");
        assert_eq!(
            q.render(info(), &q.input().unwrap(), data)
                .unwrap_err()
                .code,
            "index_changed"
        );
        q.pin_number = Some("1".into());
        assert_eq!(q.input().unwrap_err().code, "invalid_args");
    }
}
