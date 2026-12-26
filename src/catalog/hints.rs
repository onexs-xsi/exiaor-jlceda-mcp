//! Small bilingual search terms. The full argument schemas stay lazy.
use super::Capability;

type Hint = (&'static str, &'static str);
const SCHEMATIC: &[Hint] = &[
    (
        "add_text",
        "新增文字 添加文本 新增文本 添加文字 放置文字 插入文字",
    ),
    (
        "replace_text",
        "替换文字 修改文字 编辑文本 替换文本 修改文本",
    ),
    ("remove_text", "删除文字 删除文本 移除文本 移除文字"),
    ("add_part", "添加器件 放置元件 放置器件 新增器件 器件放置"),
    (
        "update_part",
        "移动器件 旋转器件 镜像器件 修改位号 修改元件属性 编辑器件",
    ),
    ("replace_part", "替换器件 换件 器件替换 更换元件"),
    ("remove_part", "移除器件 删除器件 删除元件"),
    ("drawing", "图形操作"),
    ("save_document", "保存图纸 保存图页 保存原理图 保存文档"),
    (
        "add_wire",
        "接线 连线 画线 画导线 添加导线 连接引脚 新增导线 连接两个引脚",
    ),
    (
        "rename_wire",
        "改网名 修改网络名 更改网络名 导线改名 重命名导线 改网络名",
    ),
    ("remove_wire", "移除导线 删除导线 删除连线"),
    (
        "add_net_port",
        "新增端口 放置网络端口 添加网络端口 放置端口",
    ),
    ("remove_net_port", "删除端口 删除网络端口 移除网络端口"),
    ("add_rectangle", "绘制矩形 画矩形 添加矩形"),
    ("add_circle", "绘制圆 画圆 添加圆"),
    ("add_polygon", "绘制多边形 画多边形 添加多边形"),
    ("remove_rectangle", "删除矩形 移除矩形"),
    ("remove_circle", "删除圆 移除圆"),
    ("remove_polygon", "删除多边形 移除多边形"),
];
const FILE_WIRES: &[Hint] = &[
    (
        "add_wire",
        "文件接线 添加导线 新增导线 添加线段 连接引脚 画导线",
    ),
    ("rename_wire", "改网名 修改网络名 重命名导线 更改网络名"),
    ("remove_wire", "移除导线 删除导线 删除线段 删除连线"),
];
const PCB: &[Hint] = &[
    (
        "add_outline_rect",
        "矩形板框 添加板框 新建板框 画板框 画矩形板框 绘制板框",
    ),
    (
        "add_text",
        "添加丝印 添加丝印文字 新增丝印 放置丝印 新增文字",
    ),
    (
        "add_npth_pad",
        "安装孔 非金属化孔 添加安装孔 添加非金属化孔 npth",
    ),
    (
        "move_component",
        "移动封装 移动器件 旋转封装 旋转器件 器件布局",
    ),
    (
        "add_track",
        "走线 添加走线 布线 新增走线 画走线 放置走线 铜线",
    ),
    ("add_via", "过孔 添加过孔 放置过孔 新增过孔 打孔"),
    (
        "add_pour_rect",
        "覆铜 铺铜 添加铺铜 添加覆铜 矩形覆铜 矩形铺铜",
    ),
    (
        "remove",
        "删除走线 删除板框 删除丝印 删除安装孔 删除过孔 取消铺铜 删除覆铜 删除铺铜",
    ),
];
const PAGE: &[Hint] = &[
    ("add_page", "添加图页 新增图页 新建图页 新建页面 添加页面"),
    ("rename_page", "重命名图页 重命名页面 修改图页名称 图页改名"),
];

fn hints(id: &str) -> &'static [Hint] {
    match id {
        "schematic.preview" | "schematic.apply" => SCHEMATIC,
        "pcb.preview" | "pcb.apply" => PCB,
        "file.wiring_preview" | "file.wiring" => FILE_WIRES,
        "project.page_preview" | "project.page_apply" => PAGE,
        _ => &[],
    }
}

impl Capability {
    /// Only return a hint when the query identifies an operation. Never
    /// expand the full list for an ID, a recent lookup or a generic noun.
    pub fn matching_kind(&self, query: &str) -> Option<&'static str> {
        let choices = hints(self.id);
        if choices.is_empty() || query.is_empty() {
            return None;
        }
        let normalized = query.split_whitespace().collect::<Vec<_>>().join("_");
        let mut hits = choices.iter().filter(|(kind, aliases)| {
            if *kind == normalized {
                return true;
            }
            let mut matched = false;
            for word in query.split_whitespace() {
                if word == *kind || aliases.split_whitespace().any(|a| word == a) {
                    matched = true;
                } else if !(self.id.contains(word) || self.keywords.contains(word)) {
                    return false;
                }
            }
            matched
        });
        let (kind, _) = hits.next()?;
        hits.next().is_none().then_some(*kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{catalog::CATALOG, schema};
    #[test]
    fn every_action_is_searchable_and_focusable() {
        for cap in CATALOG.iter() {
            let mut expected: Vec<_> = hints(cap.id).iter().map(|(kind, _)| *kind).collect();
            expected.sort_unstable();
            assert_eq!(schema::variants(&cap.schema), expected, "{}", cap.id);
            for kind in expected {
                assert_eq!(cap.matching_kind(kind), Some(kind), "{}", cap.id);
                let view = schema::focus(&cap.schema, kind).unwrap();
                assert!(schema::variants(&view).contains(&kind.to_owned()));
            }
        }
    }
}
