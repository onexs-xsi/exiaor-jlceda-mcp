//! Small bilingual search terms. The full argument schemas stay lazy.
use super::{Access, Capability, Channel};

type Hint = (&'static str, &'static str);
const SCHEMATIC: &[Hint] = &[
    (
        "branch_wire",
        "导线分支 分支接线 多分支接线 批量分支 多路分接 分支导线 引出分支 引出导线分支 导线多分支 添加分支 t形接线 t形分支 支线接入 tap_wire branch_wires",
    ),
    (
        "extend_wire",
        "延伸导线 延长导线 续接导线 导线延长 加长导线 extend_path",
    ),
    (
        "move_net_marker",
        "移动端口 移动网络端口 移动网络标记 移动电源标志 调整端口方向 move_marker",
    ),
    (
        "reroute_wire",
        "重走导线 改变线形 修改导线路径 调整导线折点 调整折点 重画导线 reroute_path",
    ),
    (
        "set_no_connect",
        "设置禁连 添加禁连 标记禁连 取消禁连 引脚禁连 标记未连接 no_connect",
    ),
    (
        "renumber_parts",
        "批量修改位号 调整位号 器件重编号 重排位号 位号重排 修改多个位号 多器件改位号 renumber_devices",
    ),
    (
        "move_connected_part",
        "带线移动器件 带线移动 带线旋转 带线改图 旋转已连接器件 move_wired_part",
    ),
    (
        "rename_net",
        "整网改名 网络改名 批量改网名 整页网络改名 rename_network",
    ),
    (
        "adjust_annotations",
        "调整标注 调整位号标注 标注显隐 移动网名",
    ),
    (
        "connect_pins",
        "按脚号接线 两脚连线 按引脚连线 引脚接线 接线引脚 引脚连线 按引脚接线 连接引脚 连接管脚 连接两个引脚 pin_to_pin",
    ),
    (
        "add_graphics",
        "批量添加图形 批量新增图形 添加多项图形 绘制多个图形 添加圆弧 画弧线 新建弧线 新增样式文字 create_graphics",
    ),
    (
        "update_graphics",
        "批量修改图形 整批改图 修改图形 修改多项文字 修改字号 调整字号 加粗文字 修改弧线 移动圆弧 文字样式",
    ),
    (
        "add_text",
        "新增文字 添加文本 新增文本 添加文字 放置文字 插入文字",
    ),
    (
        "replace_text",
        "替换文字 修改文字 编辑文本 替换文本 修改文本",
    ),
    ("remove_text", "删除文字 删除文本 移除文本 移除文字"),
    (
        "add_part",
        "添加器件 添加元件 放置元件 放置器件 新增器件 新增元件 器件放置 添加元器件 放置元器件 新增元器件 工程库放置 工程库器件放置 放置工程库器件 添加工程库器件 place_project_device place_project_component add_component place_component place_part place_device",
    ),
    (
        "update_part",
        "调整器件 移动器件 旋转器件 镜像器件 修改位号 修改元件属性 编辑器件",
    ),
    (
        "replace_part",
        "替换器件 替换元件 换件 器件替换 更换元件 更换器件 replace_component",
    ),
    (
        "replace_parts",
        "批量换件 批量换料 批量替换器件 批量替换元件 成组替换 replace_multiple_parts batch_replace_parts",
    ),
    ("remove_part", "移除器件 删除器件 删除元件"),
    ("drawing", "图形操作"),
    ("save_document", "保存图纸 保存图页 保存原理图 保存文档"),
    (
        "add_wire",
        "接线 连线 画线 画导线 绘制导线 添加导线 新增导线 draw_wire",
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
    (
        "add_net_flag",
        "添加网络标志 添加电源标志 放置地符号 放置电源端子 添加地标志 放置电源标识 添加电源符号 添加vcc 添加gnd",
    ),
    (
        "remove_net_flag",
        "删除电源标志 移除网络标志 删除地符号 移除地标志 删除网络标志",
    ),
    ("add_rectangle", "绘制矩形 画矩形 添加矩形"),
    ("add_circle", "绘制圆 画圆 添加圆"),
    ("add_polygon", "绘制多边形 画多边形 添加多边形"),
    ("remove_rectangle", "删除矩形 移除矩形"),
    ("remove_circle", "删除圆 移除圆"),
    ("remove_arc", "删除圆弧 移除圆弧 删除三点弧线"),
    ("remove_polygon", "删除多边形 移除多边形"),
];
const FILE_WIRES: &[Hint] = &[
    (
        "add_wire",
        "接线 添加导线 新增导线 添加线段 连接引脚 引脚接线 引脚连线 按引脚接线 画导线 绘制导线 draw_wire connect_pins",
    ),
    ("rename_wire", "改网名 修改网络名 重命名导线 更改网络名"),
    ("remove_wire", "移除导线 删除导线 删除线段 删除连线"),
];
const PCB: &[Hint] = &[
    (
        "add_graphic_line",
        "板框线段 画板框线 添加丝印直线 添加板面直线 绘制丝印线 graphic_line",
    ),
    (
        "add_graphic_arc",
        "画圆弧 添加板面圆弧 添加板框圆弧 绘制丝印圆弧 添加丝印圆弧 graphic_arc",
    ),
    (
        "modify_text",
        "修改丝印文字 修改丝印 调整丝印 修改丝印文本 改丝印文字 编辑丝印 change_silkscreen",
    ),
    (
        "resize_outline_rect",
        "调整矩形板框 调整板框 调整板框尺寸 修改矩形板框 改板框尺寸 resize_outline",
    ),
    (
        "modify_track",
        "修改走线 调整走线 原位修改走线 修改走线宽度 设置线宽 调整线宽 修改线宽 change_track_width",
    ),
    (
        "modify_via",
        "修改过孔 调整过孔 修改过孔尺寸 修改孔径 调整过孔大小 change_via_size",
    ),
    (
        "add_pour_polygon",
        "添加多边形覆铜 多边形覆铜 增加多边形覆铜 多边形铺铜",
    ),
    (
        "move_designator",
        "移动位号 挪动位号 调整丝印位置 移动位号丝印",
    ),
    (
        "rebuild_pour",
        "重铺覆铜 重新铺铜 重铺 重铺铜 重铺铜皮 repour",
    ),
    (
        "add_outline_rect",
        "添加矩形板框 矩形板框 添加板框 新建板框 画板框 画矩形板框 绘制板框",
    ),
    (
        "add_outline_polygon",
        "多边形板框 异形板框 添加多边形板框 绘制异形板框 任意板框",
    ),
    (
        "modify_npth_pad",
        "调整非金属化孔 修改非金属化孔 修改安装孔 移动安装孔 调整安装孔孔径 变更非镀通孔 修改npth",
    ),
    (
        "add_text",
        "添加文字 添加丝印 添加丝印文字 新增丝印 放置丝印 新增文字",
    ),
    (
        "add_npth_pad",
        "非金属化安装孔 添加非金属化安装孔 安装孔 非金属化孔 添加安装孔 添加非金属化孔 npth",
    ),
    (
        "move_component",
        "移动封装 移动器件 旋转封装 旋转器件 器件布局",
    ),
    (
        "add_track",
        "添加走线 布线 新增走线 画走线 放置走线 添加铜线 add_trace draw_track",
    ),
    (
        "add_via",
        "添加过孔 放置过孔 新增过孔 打过孔 过孔建网 新建网络 创建网络 place_via create_named_net",
    ),
    (
        "add_pour_rect",
        "添加矩形覆铜 覆铜 铺铜 添加铺铜 添加覆铜 矩形覆铜 矩形铺铜",
    ),
    (
        "remove",
        "移除原语 删除走线 删除板框 删除丝印 删除安装孔 删除过孔 取消铺铜 删除覆铜 删除铺铜 remove_track remove_via remove_copper_pour",
    ),
];
const FILE_BOARD: &[Hint] = &[
    (
        "line_width",
        "修改线宽 调整线宽 修改走线宽度 修改铜线宽度 change_track_width change_line_width",
    ),
    (
        "via_size",
        "修改过孔尺寸 修改过孔 修改孔径 修改过孔孔径 设置过孔尺寸 调整过孔大小 change_via_size",
    ),
    (
        "silk_text",
        "修改丝印 更改丝印文字 修改丝印文字 替换丝印 修改丝印文本 replace_silkscreen_text",
    ),
];
const NAVIGATE: &[Hint] = &[
    (
        "activate_tab",
        "激活标签 激活图页 激活已有标签 切换标签 切换标签页 activate_document",
    ),
    (
        "open_document",
        "打开文档 打开图页 打开图纸 打开已有图页 切换图纸 切换图页 切换页面 打开pcb 打开原理图 打开原理图页 打开原理图页面 open_page open_pcb open_schematic open_schematic_page 打开电路板",
    ),
];
const VIEW: &[Hint] = &[
    (
        "set_selection",
        "选中图元 替换选择 选择图元 选中指定对象 定位对象 选中并缩放 select_primitives",
    ),
    (
        "clear_selection",
        "清空选择 取消选中 清除选择 取消选择 清除选中",
    ),
    (
        "fit_selection",
        "缩放到选中对象 定位选中对象 聚焦选中 缩放选择 zoom_to_selection",
    ),
    (
        "fit_all",
        "缩放到全部 适应全部 缩放全部 缩放到全部图元 zoom_all",
    ),
    (
        "fit_region",
        "缩放到区域 缩放区域 区域定位 缩放到矩形 zoom_region",
    ),
];
const STRUCTURE: &[Hint] = &[
    (
        "add_board",
        "新建板 新建逻辑板 创建板 添加逻辑板 新建逻辑板卡 添加板 新增逻辑板 创建逻辑板 创建逻辑板卡 新增板 new_board create_board create_a_board create_new_board",
    ),
    (
        "add_schematic",
        "新建原理图 添加原理图 创建原理图 新增原理图 增加原理图 new_schematic create_schematic create_a_schematic create_new_schematic",
    ),
    (
        "add_pcb",
        "新建pcb 新建电路板 创建pcb 创建电路板 添加pcb 新增pcb 增加pcb 添加电路板 新增电路板 new_pcb create_pcb create_a_pcb create_new_pcb",
    ),
    ("rename_board", "重命名板 修改板名 重命名逻辑板 逻辑板改名"),
    ("rename_schematic", "重命名原理图 原理图改名 修改原理图名称"),
    ("rename_pcb", "重命名pcb 电路板改名 pcb改名 修改pcb名称"),
];
const PAGE: &[Hint] = &[
    (
        "reorder_pages",
        "调整图页顺序 图页重排 图页排序 页面排序 排列图页 顺序调整 reorder_sheets",
    ),
    (
        "add_page",
        "添加图页 新增图页 新建图页 新建页面 添加页面 创建页面 创建图页 新增页面 添加原理图页 创建原理图页 创建原理图页面 原理图新建图页 新建原理图页 新增原理图页 新建原理图页面 new_page create_page new_schematic_page add_schematic_page create_schematic_page",
    ),
    ("rename_page", "重命名图页 重命名页面 修改图页名称 图页改名"),
];

// The file batch accepts a list of mixed changes. Even a specific page
// reorder must keep that outer schema, without a top-level kind selector.
const FILE_BATCH: &[&str] = &["file.batch_preview", "file.batch_apply"];

// A precise export request can narrow the format without discarding the
// destination, save confirmation or other arguments required by its channel.
fn formats(id: &str) -> &'static [Hint] {
    match id {
        "pcb.export" => &[
            (
                "viewport_png",
                "视口png 当前视口png 导出视口png 导出当前视口png",
            ),
            (
                "bom_csv",
                "物料csv 物料表csv 导出物料表csv 导出bomcsv 导出bom_csv",
            ),
            (
                "bom_xlsx",
                "物料xlsx 物料表xlsx 物料表excel 导出物料表xlsx 导出物料表excel 导出bomxlsx 导出bomexcel 导出bom_xlsx 导出bom_excel bom_excel 物料工作簿 采购bomxlsx",
            ),
            (
                "test_point_csv",
                "测试点csv 测试点清单csv 测试点报告csv 导出测试点csv 导出测试点清单csv 导出测试点报告csv testpoint_csv test_points_csv test_point_report_csv",
            ),
            (
                "test_point_xlsx",
                "测试点xlsx 测试点excel 测试点工作簿 测试点清单xlsx 测试点清单excel 测试点报告xlsx 测试点报告excel 导出测试点xlsx 导出测试点excel 导出测试点清单xlsx 导出测试点清单excel 导出测试点报告xlsx 导出测试点报告excel testpoint_xlsx test_points_xlsx test_point_report_xlsx test_point_excel",
            ),
            (
                "pick_place_csv",
                "贴片坐标csv 导出贴片坐标csv 贴装坐标csv 贴片csv cpl_csv pick_and_place_csv placement_csv",
            ),
            (
                "pick_place_xlsx",
                "贴片坐标xlsx 导出贴片坐标xlsx 贴片坐标excel 导出贴片坐标excel 贴装坐标xlsx 贴片xlsx 贴片excel cpl_xlsx pick_and_place_xlsx placement_xlsx",
            ),
            (
                "assembly_step",
                "step step装配 导出step 导出装配step 装配step 机械装配 导出装配体 导出三维装配 三维装配 step_assembly",
            ),
            (
                "gerber_zip",
                "gerber 导出gerber gerber压缩包 导出光绘文件 光绘zip",
            ),
            (
                "pads_netlist_asc",
                "pads_netlist pads网表 导出pads网表 原生pads网表 导出pads网络表",
            ),
        ],
        "schematic.export" => &[
            ("png", "图纸png 导出图纸png 导出原理图png"),
            ("svg", "图纸svg 导出图纸svg 导出原理图svg"),
            ("pdf", "图纸pdf 导出图纸pdf 导出原理图pdf 原理图pdf 导出pdf"),
            ("csv", "物料csv 物料表csv 导出物料表csv 导出bomcsv bom_csv"),
            (
                "xlsx",
                "物料表xlsx 物料表excel 导出物料表xlsx 导出物料表excel 导出bomxlsx bom_xlsx",
            ),
            ("json", "网表json 导出网表json 导出原理图网表 netlist_json"),
        ],
        "file.export" => &[
            ("materials_csv", "器件明细csv 导出器件明细csv 文件物料csv"),
            (
                "connections_json",
                "图页接线json 接线证据json 导出接线证据json",
            ),
        ],
        "schematic.report" => &[
            (
                "html",
                "用料报告html 设计报告html 导出物料报告html 物料报告html",
            ),
            (
                "json",
                "用料报告json 设计报告json 导出物料报告json 物料报告json",
            ),
        ],
        _ => &[],
    }
}

fn hints(id: &str) -> &'static [Hint] {
    match id {
        "pcb.arrange" => &[
            ("align", "对齐摆件 对齐器件 align_components"),
            ("distribute", "等距摆件 等距分布 distribute_components"),
            ("grid", "矩阵摆件 阵列摆件 grid_components"),
        ],
        "editor.navigate" => NAVIGATE,
        "editor.view" => VIEW,
        "schematic.preview" | "schematic.apply" => SCHEMATIC,
        "pcb.preview" | "pcb.apply" => PCB,
        "board.eco_preview" | "board.eco_apply" => &[
            ("rename_designator", "同步位号 单件同步位号 修改pcb位号"),
            (
                "reassign_pad_net",
                "单焊盘改网 焊盘网络变更 引脚改网 同步焊盘网络",
            ),
        ],
        "file.board_preview" | "file.board_apply" => FILE_BOARD,
        "file.wiring_preview" | "file.wiring" => FILE_WIRES,
        "project.structure_preview" | "project.structure_apply" => STRUCTURE,
        "project.page_preview" | "project.page_apply" => PAGE,
        _ => formats(id),
    }
}

// English action tags use underscores. Chinese phrases, including mixed
// forms such as "新建 PCB", are matched without inserting punctuation.
fn append_word(out: &mut String, word: &str) {
    if out.as_bytes().last().is_some_and(u8::is_ascii) && word.is_ascii() {
        out.push('_');
    }
    out.push_str(word);
}

impl Capability {
    pub(crate) fn selects_format(&self) -> bool {
        !formats(self.id).is_empty()
    }

    pub(crate) fn operation_kinds(&self) -> Vec<&'static str> {
        hints(self.id).iter().map(|&(kind, _)| kind).collect()
    }

    // Common whole requests where independent keyword hits give the wrong
    // workflow (e.g. "create project" used to omit its own file preview).
    // Keep the channel and access requirements, even when they conflict.
    fn task_match(&self, query: &str) -> Option<(bool, Option<&'static str>)> {
        if query.len() > 128 {
            return None;
        }
        let mut allowed = true;
        let mut reading = false;
        let mut writing = false;
        let mut file_scope = false;
        let mut task = String::new();
        for word in query.split_whitespace() {
            if word == self.id {
                writing |= self.access == Access::Write;
                continue;
            }
            match word {
                "file" | "eprj3" | ".eprj3" | "文件" => {
                    file_scope = true;
                    allowed &= self.channel == Channel::File;
                }
                "cli" | "桌面" => allowed &= self.channel == Channel::Cli,
                "read" | "preview" | "预览" => {
                    reading |= word == "read";
                    allowed &= self.access == Access::Read;
                }
                "apply" | "write" | "执行" | "写入" | "应用" => {
                    writing = true;
                    allowed &= self.access == Access::Write
                }
                _ => append_word(&mut task, word),
            }
        }
        let mut phrase = task.as_str();
        if !phrase.is_ascii() {
            for (word, channel) in [
                ("文件工程", Channel::File),
                ("目录工程", Channel::File),
                ("文件", Channel::File),
                (".eprj3", Channel::File),
                ("eprj3", Channel::File),
                ("桌面", Channel::Cli),
            ] {
                if let Some(body) = phrase.strip_prefix(word) {
                    file_scope |= channel == Channel::File;
                    allowed &= self.channel == channel;
                    phrase = body;
                    break;
                }
            }
            for (word, access) in [
                ("预览", Access::Read),
                ("写入", Access::Write),
                ("执行", Access::Write),
            ] {
                if let Some(body) = phrase
                    .strip_prefix(word)
                    .or_else(|| phrase.strip_suffix(word))
                {
                    writing |= access == Access::Write;
                    allowed &= self.access == access;
                    phrase = body;
                    break;
                }
            }
        }

        // Match a whole operation, never isolated fragments from multiple
        // actions. Share typed aliases with the schema and recent selectors.
        let focused = |kind: &'static str| {
            (
                allowed && hints(self.id).iter().any(|&(k, _)| k == kind),
                Some(kind),
            )
        };
        let schematic_task = phrase.strip_prefix("原理图").unwrap_or(phrase);
        if matches!(
            schematic_task,
            "工程库放置"
                | "工程库器件放置"
                | "放置工程库器件"
                | "添加工程库器件"
                | "place_project_device"
                | "place_project_component"
        ) {
            let id = if writing {
                "schematic.apply"
            } else {
                "schematic.preview"
            };
            return Some((allowed && self.id == id, Some("add_part")));
        }
        if let Some(&(kind, _)) = SCHEMATIC.iter().find(|(kind, aliases)| {
            matches!(*kind, "branch_wire" | "replace_parts")
                && (*kind == schematic_task
                    || aliases.split_whitespace().any(|a| a == schematic_task))
        }) {
            return Some(focused(kind));
        }
        if let Some(&(kind, _)) =
            STRUCTURE
                .iter()
                .chain(PAGE)
                .chain(NAVIGATE)
                .find(|(kind, aliases)| {
                    *kind == phrase || aliases.split_whitespace().any(|a| a == phrase)
                })
        {
            if matches!(kind, "reorder_pages" | "rename_page") && FILE_BATCH.contains(&self.id) {
                return Some((allowed, None));
            }
            return Some(focused(kind));
        }
        let ids: &[&str] = match phrase {
            // Recognize complete tasks and console labels. Shorter ambiguous
            // nouns need an explicit file scope. Access filters still apply.
            "batch" | "批量" | "批量修改" | "批量编辑" if file_scope => FILE_BATCH,
            "batch_edits" | "batch_edit" | "跨页批量修订" | "多页批量修订" | "批量修订"
            | "多页修订" | "批量修订副本" => FILE_BATCH,
            "写出批量修订副本" => &["file.batch_apply"],
            "board_batch" | "batch_board" | "pcb_batch" | "批量修改线宽" | "批量修改过孔"
            | "批量丝印" | "板级批量修订" | "pcb批量修订" | "多板修订" | "多板批量修订"
            | "批量板级修订" => &["file.board_batch_preview", "file.board_batch_apply"],
            "写出多板修订副本" => &["file.board_batch_apply"],
            "drc_capture" | "保存drc观察" | "原生检查留档" | "drc留档" | "保存检查结果"
            | "采集drc" => &["review.drc_capture"],
            "drc_compare"
            | "查询与比较drc留档"
            | "drc对比"
            | "比较drc"
            | "drc差异"
            | "对比检查结果" => &["review.drc_compare"],
            "eco" | "工程变更" | "原理图到pcb" => &[
                "board.compare_netlist",
                "board.eco_preview",
                "board.eco_apply",
                "board.eco_review",
                "board.import_preview",
                "board.import_apply",
            ],
            "整板复核"
            | "导入后复查"
            | "目标值核对"
            | "候选复核"
            | "target_observations"
            | "整板变更复核"
            | "eco复查"
            | "eco复核"
            | "整板基线"
            | "建立整板复核基线"
            | "eco_review"
            | "baseline_id" => &["board.eco_review"],
            "原生整板导入" | "导入变更" | "整板同步" | "整板导入" | "importchanges"
            | "图板同步" | "原理图转pcb" => &["board.import_preview", "board.import_apply"],
            "预检原生整板导入" | "import_preview" | "schematic_recheck_capture_id" => {
                &["board.import_preview"]
            }
            "请求原生整板导入" | "import_apply" | "native_eco_import" => {
                &["board.import_apply"]
            }
            "单焊盘改网" | "焊盘网络变更" | "引脚改网" | "同步焊盘网络" | "eco_pad_net"
            | "reassign_pad_net" => {
                return Some(focused("reassign_pad_net"));
            }
            "pcb单件改号" | "单件改号" | "位号变更" | "同步位号" | "单件同步位号"
            | "eco_designator" | "修改pcb位号" | "rename_designator" => {
                return Some(focused("rename_designator"));
            }
            "变更清单"
            | "查看变更清单"
            | "图板变更"
            | "板级变更清单"
            | "网表变更清单"
            | "change_status"
            | "跨库封装"
            | "重查位号候选"
            | "重查歧义项"
            | "footprint_namespace_differs"
            | "reference_change_candidate" => &["board.compare_netlist"],
            "generate_manifest" | "create_manifest" | "write_manifest" | "生成交付清单"
            | "生成文件清单" | "写出文件清单" | "生成校验清单" => {
                &["file.manifest"]
            }
            "生成清单" | "写出清单" if file_scope => &["file.manifest"],
            "verify" | "核对清单" | "验证清单" | "清单验证" if file_scope => {
                &["file.verify"]
            }
            "verify_manifest"
            | "check_manifest"
            | "manifest_sha256"
            | "核对交付清单"
            | "核对工程与交付清单"
            | "验证文件清单"
            | "核对文件清单"
            | "验证工程副本" => &["file.verify"],
            "manifest" if file_scope => &["file.manifest", "file.verify"],
            "交付清单" | "校验清单" => &["file.manifest", "file.verify"],
            "requirements" | "物料核对" | "检查要求" if file_scope => {
                &["file.requirements"]
            }
            "check_requirements"
            | "pin_requirements"
            | "核对物料和引脚要求"
            | "核对物料要求"
            | "核对引脚网络要求"
            | "检查接线要求"
            | "核对工程要求" => &["file.requirements"],
            "select_parts"
            | "select_candidates"
            | "rank_candidates"
            | "parts_select"
            | "器件选型"
            | "筛选候选器件"
            | "按条件筛选候选器件"
            | "系统库选型" => &["parts.select"],
            "生成端子表"
            | "毫米焊盘"
            | "焊盘阵列"
            | "四边贴片"
            | "四边封装"
            | "双排贴片"
            | "双排封装"
            | "qfn"
            | "qfp"
            | "器件布局参数"
            | "生成贴片封装参数"
            | "generate_pad_layout" => &["parts.layout"],
            "自建器件"
            | "自建工程库器件"
            | "新建工程库器件"
            | "工程库自建器件"
            | "新建自定义器件"
            | "创建工程库器件"
            | "创建自建器件"
            | "工程库建件"
            | "工程库新建器件"
            | "create_project_device"
            | "create_project_library_device"
            | "custom_project_device" => &["parts.create_preview", "parts.create_apply"],
            "工程库复查"
            | "只读核查工程库器件"
            | "自建器件复核"
            | "复查自建器件"
            | "器件关联复查"
            | "project_device_status" => &["parts.creation_status"],
            "放置复查"
            | "复查放置实例"
            | "工程库上图核对"
            | "复查放置"
            | "查放置结果"
            | "已放置器件"
            | "placement_status" => &["parts.placement_status"],
            "footprint_diagnostics" | "封装引用诊断" | "封装未命中" => {
                &["board.capture_schematic"]
            }
            "previous_placement_plan_id" | "再次放置" | "再放一个实例" | "再次放置自建器件" => {
                &["parts.place_preview"]
            }
            "放置自建器件" | "自建器件放置" | "自建器件上图" | "place_custom_device" => {
                &["parts.place_preview", "parts.place_apply"]
            }
            "关联现有符号和封装" => &["parts.link_preview"],
            "关联工程库器件"
            | "关联器件"
            | "关联已有符号和封装"
            | "复用符号和封装"
            | "工程库配对"
            | "link_project_device" => &["parts.link_preview", "parts.link_apply"],
            "parts_binding"
            | "check_symbol_footprint"
            | "project_library_binding"
            | "核对符号与封装编号"
            | "工程库符号封装核对"
            | "工程库引脚焊盘核对" => &["parts.binding"],
            "schematic_substitution_batch"
            | "batch_substitution"
            | "批量换件预检"
            | "原理图批量换件预检"
            | "批量换料预检"
            | "批量替换检查" => &["schematic.substitution_batch"],
            "schematic_index"
            | "index_schematic"
            | "原理图索引"
            | "跨页查找器件"
            | "跨页查找器件、引脚和网络"
            | "跨页查找引脚"
            | "跨页查找网络" => &["schematic.index"],
            "pcb_assembly_compare"
            | "核对已有excel"
            | "装配表格核对"
            | "bom贴片excel核对"
            | "核对bom和贴片excel"
            | "核对bom和贴片xlsx"
            | "compare_bom_cpl_xlsx"
            | "compare_bom_cpl"
            | "核对pcb、bom和贴片表"
            | "pcb装配核对"
            | "贴片表与bom核对"
            | "核对贴片表" => &["pcb.assembly_compare"],
            "pcb_arrange" | "pcb摆件" | "对齐、等距或矩阵摆件" => &["pcb.arrange"],
            "pcb_route_bundle" | "route_bundle" | "总线扇出" | "多网扇出" | "平行总线"
            | "总线布线" | "多线扇出" | "多线并行布线" | "阶梯布线" | "扇出布线" | "bus_fanout"
            | "总线路径试排" | "station_choice" => &["pcb.route_bundle"],
            "pcb_route_pair" | "differential_pair" | "matched_length" | "差分走线" | "差分对"
            | "差分布线" | "差分对布线" | "等长布线" | "双线间距" | "等长调节" | "蛇形补长"
            | "双线路径" | "成对走线" => &["pcb.route_pair"],
            "pcb_route_group"
            | "multi_net_routing"
            | "多网络布线"
            | "多网布线"
            | "多网避障"
            | "批量避障"
            | "多网络跨层布线"
            | "多网跨层"
            | "多层试排"
            | "多网络路径试排" => &["pcb.route_group"],
            "跨层布线"
            | "换层走线"
            | "多层避障"
            | "跨层避障"
            | "多层布线"
            | "双面布线"
            | "过孔避障"
            | "avoid_45"
            | "45度避障"
            | "45°避障"
            | "同层避障"
            | "削角避障"
            | "45°削角"
            | "avoid_layers"
            | "multilayer_routing"
            | "跨面走线"
            | "多层避障草稿"
            | "route_around_obstacles"
            | "pcb避障布线"
            | "焊盘避障"
            | "焊盘间避障布线" => &["pcb.route_pads"],
            // The file qualifier consumes the format in "create an eprj3 project".
            "create_an_project" if file_scope => &["file.create_preview", "file.create"],
            "create_project"
            | "new_project"
            | "create_new_project"
            | "create_a_project"
            | "create_a_new_project"
            | "create_local_project"
            | "new_local_project"
            | "new_project_folder"
            | "create_project_folder"
            | "new_schematic_project"
            | "create_schematic_project"
            | "new_eprj3_project"
            | "create_eprj3_project"
            | "create_an_eprj3_project"
            | "new_.eprj3_project"
            | "create_.eprj3_project"
            | "create_an_.eprj3_project"
            | "新建项目"
            | "新建工程"
            | "建立项目"
            | "创建新项目"
            | "创建新工程"
            | "创建项目"
            | "创建工程"
            | "建立工程"
            | "新建目录工程"
            | "新建文件工程"
            | "创建文件工程"
            | "新建文件项目"
            | "创建文件项目"
            | "新建原理图工程"
            | "创建原理图工程"
            | "新建本地工程"
            | "创建本地工程"
            | "新建eprj3工程"
            | "创建eprj3工程"
            | "新建.eprj3工程"
            | "创建.eprj3工程" => &["file.create_preview", "file.create"],
            "project" if reading => &["editor.info", "file.inspect"],
            "active_project"
            | "current_project"
            | "current_project_info"
            | "get_project_info"
            | "当前工程"
            | "当前项目"
            | "查看当前项目信息"
            | "获取当前工程信息" => &["editor.info"],
            "schematic"
            | "schematic_page"
            | "active_page"
            | "active_schematic"
            | "active_schematic_page"
            | "current_schematic"
            | "current_page"
                if reading =>
            {
                &["schematic.page"]
            }
            "查看当前原理图"
            | "读取当前原理图"
            | "读取当前图页"
            | "查看当前图页"
            | "读取原理图页"
            | "查看当前原理图页"
            | "查看当前活动图页" => &["schematic.page"],
            "active_pcb" | "current_pcb" | "pcb" if reading => &["pcb.inspect"],
            // A whole-project save is not available. Offer only the scope
            // inspection, whose summary explains the active-document boundary.
            "save_project"
            | "save_active_project"
            | "save_current_project"
            | "保存工程"
            | "保存项目"
            | "项目保存"
            | "工程保存" => &["editor.save_scope"],
            "save_related_pages" | "save_multiple_pages" | "save_linked_pages" => &[
                "editor.save_scope",
                "editor.review_pages",
                "editor.save_pages",
            ],
            "save_active"
            | "save_current"
            | "save_active_document"
            | "save_current_document"
            | "save_active_page"
            | "save_current_page"
            | "save_active_pcb"
            | "save_current_pcb"
            | "保存当前文档"
            | "保存当前图页"
            | "保存活动文档"
            | "保存当前pcb"
            | "保存活动图页" => &["editor.save_scope", "editor.save"],
            "save_schematic" | "save_page" | "save_schematic_page" => {
                return Some(focused("save_document"));
            }
            _ => return None,
        };
        Some((allowed && ids.contains(&self.id), None))
    }

    // A field copied from another result should lead to a useful next step.
    // Keep ID pairs atomic; adding "id" to the keyword lists would also match
    // unrelated fields. The caller folds case before matching.
    pub(super) fn specific_match(&self, query: &str) -> Option<bool> {
        // Phrase boundaries in Chinese can vary. Only combine whole, known
        // phrases. Never drop trailing instructions or infer a write action.
        if !query.is_ascii() && query.len() <= 96 {
            let phrase = query.split_whitespace().collect::<String>();
            let hits: &[&str] = match phrase.as_str() {
                "查看当前工程" | "查询当前工程" | "当前工程信息" | "当前项目信息"
                | "查看当前项目" => &["editor.info"],
                "读取文件" | "文件读取" | "读取文件工程" | "查看文件工程" | "读取eprj3"
                | "读取.eprj3" => &["file.inspect", "file.records"],
                "文件检查" | "检查文件工程" | "文件审查" => &["file.review"],
                "保存关联页" | "关联页保存" | "关联图页保存" | "多页保存" | "保存多页"
                | "保存多个图页" => &[
                    "editor.save_scope",
                    "editor.review_pages",
                    "editor.save_pages",
                ],
                "复核关联页" | "关联页复核" | "重连核查" => &["operation.recheck"],
                "网络检查" | "检查网络" | "网络审查" | "核对网络" => &[
                    "schematic.audit",
                    "pcb.audit",
                    "board.compare_netlist",
                    "file.connections",
                ],
                "检查原理图网络" | "原理图网络检查" | "原理图审查" => {
                    &["schematic.audit", "schematic.netlist"]
                }
                "pcb网络检查" | "检查pcb网络" => &["pcb.audit", "pcb.inspect"],
                "查看pcb" | "读取pcb" | "pcb读取" => &["pcb.inspect"],
                "引脚接线" | "引脚连线" | "按引脚接线" | "原理图引脚接线" => {
                    return Some(
                        self.id == "schematic.connections" || self.matching_kind(query).is_some(),
                    );
                }
                _ => &[],
            };
            if !hits.is_empty() {
                return Some(hits.contains(&self.id));
            }
        }
        if let Some((hit, _)) = self.task_match(query) {
            return Some(hit);
        }
        let words = query.split_whitespace();
        let contains = |want| words.clone().any(|w| w == want);
        // "place" also occurs inside "replacement" and "placement" in risk
        // reports. For an explicit placement verb, require the whole action.
        if contains("place")
            && words
                .clone()
                .any(|w| matches!(w, "component" | "device" | "part"))
        {
            return Some(self.matching_kind(query) == Some("add_part"));
        }
        if contains("new") && contains("project") {
            return Some(false);
        }

        let mut terms = words;
        let pair = (terms.next()?, terms.next());
        if terms.next().is_some() {
            return None;
        }
        Some(match pair {
            (
                "plan_id" | "planid" | "计划id" | "计划编号" | "计划标识" | "查询计划" | "查询回执",
                None,
            )
            | ("plan", Some("id" | "status"))
            | ("计划", Some("id" | "状态")) => self.id == "operation.status",
            ("project_id" | "project_uuid", None) => self.id == "editor.info",
            ("capture_id" | "原理图采集标识", None) => {
                matches!(
                    self.id,
                    "board.capture_schematic"
                        | "board.compare_netlist"
                        | "board.eco_preview"
                        | "board.eco_review"
                        | "board.import_preview"
                )
            }
            ("scope_id" | "confirmed_scope" | "保存范围标识", None) => {
                self.id == "editor.save_scope"
            }
            ("library_id" | "库标识", None) => self.id == "parts.libraries",
            ("选中对象" | "获取选中对象" | "当前选中", None) => {
                self.id == "editor.selection"
            }
            ("board_id" | "pcb_id" | "page_id" | "document_id" | "schematic_id", None) => {
                self.id == "project.documents"
            }
            ("window_id" | "windowid" | "窗口标识" | "窗口id", None) | ("window", Some("id")) => {
                self.id == "editor.windows"
            }
            ("tab_id" | "tabid" | "标签id", None) | ("tab", Some("id")) => {
                self.id == "editor.tabs"
            }
            (
                "device_id" | "deviceid" | "device_uuid" | "deviceuuid" | "器件id" | "器件标识",
                None,
            )
            | ("device" | "器件", Some("id" | "uuid")) => {
                matches!(self.id, "parts.search" | "parts.inspect")
            }
            _ => return None,
        })
    }

    // Only discard explicit qualifiers. A keyword can also name a different
    // operation, e.g. "remove" or "add_wire". Keep such words in the phrase.
    fn qualifier(&self, word: &str) -> bool {
        if word == self.id || self.id.split('.').any(|name| name == word) {
            return true;
        }
        match word {
            "cli" | "桌面" => self.channel == Channel::Cli,
            "文件" | "文件工程" | "目录工程" => self.channel == Channel::File,
            "read" | "preview" | "预览" => self.access == Access::Read,
            "write" | "apply" | "执行" | "写入" | "应用" => self.access == Access::Write,
            "原理图" => {
                self.id.starts_with("schematic.") || self.id.starts_with("project.page_")
            }
            "电路板" | "pcb" => {
                self.id.starts_with("pcb.") || self.id.starts_with("file.board_")
            }
            _ => false,
        }
    }

    /// Only return a hint when the query identifies an operation. Never
    /// expand the full list for an ID, a recent lookup or a generic noun.
    pub fn matching_kind(&self, query: &str) -> Option<&'static str> {
        let choices = hints(self.id);
        if choices.is_empty() || query.is_empty() {
            return None;
        }
        // "pcb.preview add via" and "原理图 画 导线" each contain one action.
        // Match the whole phrase, so extra operations or unrelated words cannot
        // silently narrow a caller's schema.
        let mut action = String::new();
        let lower = query.to_ascii_lowercase();
        if let Some((hit, kind)) = self.task_match(&lower) {
            return kind.filter(|_| hit);
        }
        for word in lower.split_whitespace() {
            if self.qualifier(word) {
                continue;
            }
            append_word(&mut action, word);
        }
        let prefix = match self.id.split_once('.')?.0 {
            "schematic" => "原理图",
            "file" => "文件",
            "pcb" => "pcb",
            _ => "",
        };
        let mut unqualified = action.strip_prefix(prefix).filter(|s| !s.is_ascii());
        // PCB names the document domain in both the desktop and folder channels.
        if self.id.starts_with("file.board_") {
            unqualified = unqualified
                .unwrap_or(&action)
                .strip_prefix("pcb")
                .filter(|s| !s.is_ascii())
                .or(unqualified);
        }
        let mut hits = choices.iter().filter(|(kind, aliases)| {
            *kind == action
                || aliases
                    .split_whitespace()
                    .any(|a| a == action || Some(a) == unqualified)
        });
        let (kind, _) = hits.next()?;
        hits.next().is_none().then_some(*kind)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{catalog::CATALOG, schema};

    fn focused(query: &str) -> Vec<(&'static str, &'static str)> {
        let mut matches: Vec<_> = CATALOG
            .iter()
            .filter_map(|cap| cap.matching_kind(query).map(|kind| (cap.id, kind)))
            .collect();
        matches.sort_unstable();
        matches
    }

    fn hits(query: &str) -> Vec<&'static str> {
        let query = query.to_lowercase();
        CATALOG
            .iter()
            // These fixtures run with the default desktop mode (CLI).
            .filter(|cap| cap.channel != Channel::Plugin && cap.matches(&query))
            .map(|cap| cap.id)
            .collect()
    }

    #[test]
    fn eco_tasks_focus_the_correct_preview_and_write_schema() {
        for (query, kind) in [
            ("单焊盘改网", "reassign_pad_net"),
            ("eco_pad_net", "reassign_pad_net"),
            ("同步位号", "rename_designator"),
        ] {
            assert_eq!(
                focused(query),
                [("board.eco_apply", kind), ("board.eco_preview", kind)]
            );
        }
        assert_eq!(
            focused("单焊盘改网预览"),
            [("board.eco_preview", "reassign_pad_net")]
        );
    }

    #[test]
    fn a_file_reorder_keeps_batch_inputs_and_a_desktop_reorder_keeps_its_kind() {
        for q in [
            "file reorder_pages",
            "文件图页排序",
            ".eprj3 reorder sheets",
            "file rename_page",
            "文件图页改名",
        ] {
            assert_eq!(hits(q), FILE_BATCH, "{q}");
            assert!(focused(q).is_empty(), "{q}");
        }
        assert_eq!(hits("文件工程图页重排预览"), ["file.batch_preview"]);
        assert_eq!(hits("文件板级批量修订预览"), ["file.board_batch_preview"]);
        assert_eq!(hits("写出多板修订副本"), ["file.board_batch_apply"]);
        assert_eq!(hits("文件 图页排序 写入"), ["file.batch_apply"]);
        assert_eq!(hits("文件重命名图页预览"), ["file.batch_preview"]);
        assert_eq!(
            focused("桌面图页改名预览"),
            [("project.page_preview", "rename_page")]
        );
        // A caller can also apply a channel filter separately from the text.
        assert!(
            FILE_BATCH
                .iter()
                .all(|id| hits("reorder pages").contains(id))
        );
        assert_eq!(hits("cli reorder pages preview"), ["project.page_preview"]);
        assert_eq!(
            focused("桌面图页排序写入"),
            [("project.page_apply", "reorder_pages")]
        );
        assert_eq!(hits("file rename page"), FILE_BATCH);
        assert!(hits("file add page").is_empty());
        for (q, kind) in [
            ("原理图批量换料预览", "replace_parts"),
            ("桌面多分支接线预览", "branch_wire"),
        ] {
            assert_eq!(hits(q), ["schematic.preview"]);
            assert_eq!(focused(q), [("schematic.preview", kind)]);
        }
        assert!(hits("文件批量换料").is_empty());
    }

    #[test]
    fn whole_workflow_queries_respect_channel_access_and_selector_boundaries() {
        for (q, id) in [
            ("预览跨页批量修订", "file.batch_preview"),
            ("写出批量修订副本", "file.batch_apply"),
            ("生成交付清单", "file.manifest"),
            ("write file manifest", "file.manifest"),
            ("manifest_sha256", "file.verify"),
            ("核对工程与交付清单", "file.verify"),
            ("文件 核对物料和引脚要求", "file.requirements"),
            ("check file requirements", "file.requirements"),
            ("按条件筛选候选器件", "parts.select"),
            ("核对符号与封装编号", "parts.binding"),
            ("生成端子表", "parts.layout"),
            ("四边封装", "parts.layout"),
            ("预览自建器件", "parts.create_preview"),
            ("复查自建器件", "parts.creation_status"),
            ("复查放置实例", "parts.placement_status"),
            ("预览放置自建器件", "parts.place_preview"),
            ("写入自建器件放置", "parts.place_apply"),
            ("关联现有符号和封装", "parts.link_preview"),
            ("写入关联器件", "parts.link_apply"),
            ("写入工程库自建器件", "parts.create_apply"),
            ("跨页查找器件、引脚和网络", "schematic.index"),
            ("核对 PCB、BOM 和贴片表", "pcb.assembly_compare"),
            ("核对 BOM 和贴片 Excel", "pcb.assembly_compare"),
            ("compare bom cpl xlsx", "pcb.assembly_compare"),
            ("对齐、等距或矩阵摆件", "pcb.arrange"),
            ("焊盘间避障布线", "pcb.route_pads"),
            ("多层避障", "pcb.route_pads"),
            ("多网络跨层布线", "pcb.route_group"),
            ("多网络布线", "pcb.route_group"),
            ("差分对布线", "pcb.route_pair"),
            ("总线扇出", "pcb.route_bundle"),
            ("总线路径试排", "pcb.route_bundle"),
            ("蛇形补长", "pcb.route_pair"),
            ("批量换料预检", "schematic.substitution_batch"),
        ] {
            assert_eq!(hits(q), [id], "{q}");
            assert!(focused(q).is_empty(), "{q}");
        }
        for q in [
            "cli verify manifest",
            "read generate manifest",
            "file check requirements write",
            "file select candidates",
            "文件 核对符号与封装编号",
            "桌面生成交付清单",
            "file pcb arrange",
            "file reorder pages read write",
            "生成交付清单并写入工程",
        ] {
            assert!(hits(q).is_empty(), "{q}");
        }
    }

    #[test]
    fn chinese_task_phrases_preserve_scope_and_action() {
        for (a, b, id) in [
            ("引脚接线", "引脚 接线", "schematic.connections"),
            ("关联页保存", "保存 关联页", "editor.save_pages"),
            ("查看 当前工程", "查看当前工程", "editor.info"),
            ("读取文件", "文件 读取", "file.inspect"),
            ("检查网络", "网络检查", "schematic.audit"),
        ] {
            assert_eq!(hits(a), hits(b));
            assert!(hits(a).contains(&id));
        }
        assert!(
            hits("检查网络")
                .iter()
                .all(|id| super::super::lookup(id).unwrap().access == Access::Read)
        );
        assert!(focused("引脚接线").contains(&("schematic.preview", "connect_pins")));
        assert!(hits("查看当前工程并保存").is_empty());
        assert!(
            hits("原理图引脚接线")
                .iter()
                .all(|id| id.starts_with("schematic."))
        );
    }

    #[test]
    fn placement_excludes_the_replacement_risk_report() {
        for q in [
            "place component",
            "place part",
            "place device",
            "PLACE   COMPONENT",
        ] {
            assert_eq!(hits(q), ["schematic.preview", "schematic.apply"], "{q}");
        }
        for q in [
            "place component preview",
            "cli read place device",
            "schematic.preview place component",
        ] {
            assert_eq!(hits(q), ["schematic.preview"], "{q}");
            assert_eq!(focused(q), [("schematic.preview", "add_part")], "{q}");
        }
        assert_eq!(hits("place component write"), ["schematic.apply"]);
        assert_eq!(hits("place project device"), ["schematic.preview"]);
        assert_eq!(hits("放置工程库器件 写入"), ["schematic.apply"]);
        assert!(hits("file place component").is_empty());
        assert!(hits("replacement risk").contains(&"schematic.substitution"));
    }

    #[test]
    fn common_phrases_keep_creation_channels_and_preview_order_distinct() {
        for q in [
            "create project",
            "create a new project",
            "create an eprj3 project",
            "创建 项目",
            "新建文件工程",
            "新建目录工程",
            "创建原理图工程",
        ] {
            assert_eq!(hits(q), ["file.create_preview", "file.create"], "{q}");
        }
        for q in [
            "create project preview",
            "file create project read",
            "文件创建工程预览",
            "file.create_preview new project",
            "create a project file preview",
            "预览新建项目",
            "新建 文件 工程 预览",
        ] {
            assert_eq!(hits(q), ["file.create_preview"], "{q}");
        }
        assert_eq!(hits("apply create project"), ["file.create"]);
        assert_eq!(hits("file.create create project"), ["file.create"]);
        for q in [
            "cli create project",
            "桌面创建工程",
            "create project preview write",
            "file create schematic",
            "文件 新建 PCB",
            "new board read write",
            "open project",
            "创建项目并保存",
        ] {
            assert!(hits(q).is_empty(), "{q}");
        }
        for (q, id) in [
            ("read active page", "schematic.page"),
            ("read schematic", "schematic.page"),
            ("read schematic page", "schematic.page"),
            ("查看当前原理图页", "schematic.page"),
            ("read PCB", "pcb.inspect"),
            ("read active pcb", "pcb.inspect"),
            ("cli read project", "editor.info"),
            ("file read project", "file.inspect"),
            ("save project", "editor.save_scope"),
            ("save project preview", "editor.save_scope"),
            ("save active document preview", "editor.save_scope"),
            ("预览保存当前图页", "editor.save_scope"),
        ] {
            assert_eq!(hits(q), [id], "{q}");
        }
        assert!(hits("save project write").is_empty());
        assert_eq!(hits("save active"), ["editor.save_scope", "editor.save"]);
    }

    #[test]
    fn a_new_item_in_an_open_project_is_one_typed_operation() {
        for (q, kind) in [
            ("new schematic", "add_schematic"),
            ("create schematic", "add_schematic"),
            ("创建 原理图", "add_schematic"),
            ("添加原理图", "add_schematic"),
            ("add board", "add_board"),
            ("new board", "add_board"),
            ("创建逻辑板", "add_board"),
            ("new PCB", "add_pcb"),
            ("增加PCB", "add_pcb"),
            ("新建 PCB", "add_pcb"),
        ] {
            assert_eq!(
                hits(q),
                ["project.structure_preview", "project.structure_apply"],
                "{q}"
            );
            assert_eq!(
                focused(q),
                [
                    ("project.structure_apply", kind),
                    ("project.structure_preview", kind)
                ],
                "{q}"
            );
        }
        for (q, id, kind) in [
            (
                "cli new pcb preview",
                "project.structure_preview",
                "add_pcb",
            ),
            (
                "新建原理图预览",
                "project.structure_preview",
                "add_schematic",
            ),
            ("桌面新建PCB写入", "project.structure_apply", "add_pcb"),
            ("new page preview", "project.page_preview", "add_page"),
            ("创建图页 预览", "project.page_preview", "add_page"),
            ("原理图 新建 图页 预览", "project.page_preview", "add_page"),
            ("新建原理图页 预览", "project.page_preview", "add_page"),
            ("open schematic", "editor.navigate", "open_document"),
            ("打开原理图", "editor.navigate", "open_document"),
            ("open PCB", "editor.navigate", "open_document"),
            (
                "save schematic preview",
                "schematic.preview",
                "save_document",
            ),
            ("原理图 添加元器件 预览", "schematic.preview", "add_part"),
            ("放置工程库器件", "schematic.preview", "add_part"),
        ] {
            assert_eq!(hits(q), [id], "{q}");
            assert_eq!(focused(q), [(id, kind)], "{q}");
        }
        for q in [
            "read open schematic",
            "new board rename board",
            "new schematic add page",
            "add pcb cli file",
            "cli create project",
            "file open pcb",
            "preview new PCB write",
        ] {
            assert!(focused(q).is_empty(), "{q}");
        }
    }

    #[test]
    fn a_new_project_is_discoverable_before_the_write() {
        assert_eq!(hits("new project"), ["file.create_preview", "file.create"]);
        for q in [
            "new project preview",
            "preview new project",
            "read new project",
            "file new project 预览",
        ] {
            assert_eq!(hits(q), ["file.create_preview"], "{q}");
        }
        assert_eq!(hits("new project write"), ["file.create"]);
        assert!(hits("cli new project").is_empty());
        assert!(hits("new project preview write").is_empty());
    }

    #[test]
    fn exact_fields_do_not_match_an_unrelated_id_or_suggest_a_write() {
        for q in [
            "plan_id",
            "plan ID",
            "plan status",
            "计划编号",
            "计划 ID",
            "查询回执",
        ] {
            assert_eq!(hits(q), ["operation.status"], "{q}");
        }
        for q in ["device_id", "device ID", "device UUID", "器件标识"] {
            assert_eq!(hits(q), ["parts.search", "parts.inspect"], "{q}");
        }
        for q in ["project_id", "project_uuid", "project ID"] {
            assert_eq!(hits(q), ["editor.info"], "{q}");
        }
        assert_eq!(hits("page ID"), ["project.documents"]);
        assert!(hits("unknown_id").is_empty());
        assert!(hits("footprint ID").is_empty());
        assert!(hits("cancel plan").contains(&"operation.cancel"));
    }

    #[test]
    fn spaced_phrases_keep_domain_and_access() {
        for query in ["添加 导线", "画 导线", "draw wire", "add wire"] {
            assert_eq!(
                focused(query),
                vec![
                    ("file.wiring", "add_wire"),
                    ("file.wiring_preview", "add_wire"),
                    ("schematic.apply", "add_wire"),
                    ("schematic.preview", "add_wire"),
                ],
                "{query}"
            );
        }
        for query in [
            "PCB add via",
            "PCB 添加 过孔",
            "PCB添加过孔",
            "电路板 放置过孔",
        ] {
            assert_eq!(
                focused(query),
                vec![("pcb.apply", "add_via"), ("pcb.preview", "add_via")],
                "{query}"
            );
        }
        for (query, id, kind) in [
            ("pcb.preview add via", "pcb.preview", "add_via"),
            ("pcb 删除 过孔 预览", "pcb.preview", "remove"),
            ("file.wiring add wire", "file.wiring", "add_wire"),
            ("文件画导线 预览", "file.wiring_preview", "add_wire"),
            ("文件 接线 写入", "file.wiring", "add_wire"),
            ("cli 写入 添加 导线", "schematic.apply", "add_wire"),
            ("原理图画导线 预览", "schematic.preview", "add_wire"),
            (
                "project.page_apply rename page",
                "project.page_apply",
                "rename_page",
            ),
            ("原理图 替换 元件 预览", "schematic.preview", "replace_part"),
        ] {
            assert_eq!(focused(query), vec![(id, kind)], "{query}");
        }
    }

    #[test]
    fn board_edits_and_hole_types_keep_their_channel_and_intent() {
        for query in ["打孔", "PCB 打孔", "pcb.preview 打孔", "PCB 孔"] {
            assert!(focused(query).is_empty(), "{query}");
        }
        for (query, id, kind) in [
            ("文件 PCB 修改线宽 预览", "file.board_preview", "line_width"),
            (
                "文件 电路板 修改过孔尺寸 写入",
                "file.board_apply",
                "via_size",
            ),
            (
                "file PCB change via size preview",
                "file.board_preview",
                "via_size",
            ),
            ("文件PCB修改过孔尺寸 预览", "file.board_preview", "via_size"),
            ("文件PCB修改线宽 预览", "file.board_preview", "line_width"),
            ("桌面 PCB 修改线宽 预览", "pcb.preview", "modify_track"),
            ("cli PCB 修改过孔尺寸 写入", "pcb.apply", "modify_via"),
            (
                "原理图 按脚号接线 预览",
                "schematic.preview",
                "connect_pins",
            ),
            ("PCB 添加非金属化孔 预览", "pcb.preview", "add_npth_pad"),
            ("非金属化安装孔 预览", "pcb.preview", "add_npth_pad"),
            ("PCB 打过孔 预览", "pcb.preview", "add_via"),
            ("PCB 添加文字 预览", "pcb.preview", "add_text"),
            ("PCB 添加矩形板框 预览", "pcb.preview", "add_outline_rect"),
            ("PCB 添加矩形覆铜 预览", "pcb.preview", "add_pour_rect"),
            ("原理图 调整器件 预览", "schematic.preview", "update_part"),
        ] {
            assert_eq!(focused(query), vec![(id, kind)], "{query}");
        }
        for (query, kind) in [
            ("文件 PCB 修改线宽", "line_width"),
            ("文件工程 PCB 修改过孔尺寸", "via_size"),
            ("文件 PCB 修改丝印", "silk_text"),
        ] {
            assert_eq!(
                focused(query),
                vec![("file.board_apply", kind), ("file.board_preview", kind)],
                "{query}"
            );
        }
        for (query, file_kind, desktop_kind) in [
            ("PCB 修改线宽", "line_width", "modify_track"),
            ("PCB 修改丝印", "silk_text", "modify_text"),
            ("PCB 修改过孔尺寸", "via_size", "modify_via"),
        ] {
            assert_eq!(
                focused(query),
                vec![
                    ("file.board_apply", file_kind),
                    ("file.board_preview", file_kind),
                    ("pcb.apply", desktop_kind),
                    ("pcb.preview", desktop_kind)
                ]
            );
        }
        for query in [
            "文件 PCB 添加过孔",
            "文件 PCB 非金属化孔",
            "PCB 修改过孔尺寸 打过孔",
            "PCB 非金属化孔 过孔",
            "PCB 金属化孔",
        ] {
            assert!(focused(query).is_empty(), "{query}");
        }
    }

    #[test]
    fn ambiguous_unrelated_or_conflicting_qualifiers_leave_the_schema_open() {
        for query in [
            "",
            "pcb.preview",
            "过孔",
            "导线",
            "走线",
            "添加",
            "添加导线 删除导线",
            "add_part replace_part",
            "remove add via",
            "pcb add wire",
            "file add via",
            "schematic.page add wire",
            "file.wiring_preview cli add_wire",
            "pcb.preview apply add via",
            "other PCB add via",
            "画 导线 摘要",
        ] {
            assert!(focused(query).is_empty(), "{query}");
        }
    }

    #[test]
    fn format_search_preserves_ambiguous_and_conflicting_requests() {
        for (q, id, fmt) in [
            ("导出 PCB 贴片坐标 Excel", "pcb.export", "pick_place_xlsx"),
            ("导出 PCB BOM Excel", "pcb.export", "bom_xlsx"),
            ("PCB 物料表 Excel", "pcb.export", "bom_xlsx"),
            ("原理图 物料表 Excel", "schematic.export", "xlsx"),
            ("PCB 测试点报告 CSV", "pcb.export", "test_point_csv"),
            ("导出测试点清单 Excel", "pcb.export", "test_point_xlsx"),
            (
                "pcb.export test point xlsx",
                "pcb.export",
                "test_point_xlsx",
            ),
            ("导出 PCB 装配 STEP", "pcb.export", "assembly_step"),
            ("pick and place csv", "pcb.export", "pick_place_csv"),
            ("原理图 PDF", "schematic.export", "pdf"),
            ("文件 导出接线证据 JSON", "file.export", "connections_json"),
            ("物料报告 HTML", "schematic.report", "html"),
        ] {
            assert_eq!(focused(q), [(id, fmt)], "{q}");
            assert!(hits(q).contains(&id), "{q}");
        }
        for q in [
            "导出贴片坐标",
            "pcb.export csv",
            "pcb.export xlsx",
            "PCB 测试点报告",
            "pcb.export read test point csv",
            "贴片坐标csv xlsx",
            "file.export cli materials csv",
            "pcb.export read gerber",
        ] {
            assert!(focused(q).is_empty(), "{q}");
        }
    }

    #[test]
    fn every_action_is_searchable_and_focusable() {
        for cap in CATALOG.iter() {
            for &(kind, aliases) in hints(cap.id) {
                for phrase in aliases.split_whitespace() {
                    let scoped = format!("{} {}", cap.id, phrase.replace('_', " "));
                    assert_eq!(focused(&scoped), vec![(cap.id, kind)], "{scoped}");
                }
            }
            let mut expected = cap.operation_kinds();
            expected.sort_unstable();
            assert_eq!(schema::capability_variants(cap), expected, "{}", cap.id);
            for kind in expected {
                assert_eq!(cap.matching_kind(kind), Some(kind), "{}", cap.id);
                let scoped = format!("{} {}", cap.id, kind.replace('_', " "));
                assert_eq!(focused(&scoped), vec![(cap.id, kind)], "{scoped}");
                let view = schema::focused_input(cap, kind).unwrap();
                assert!(schema::view_variants(cap, &view).contains(&kind.to_owned()));
            }
        }
    }
}
