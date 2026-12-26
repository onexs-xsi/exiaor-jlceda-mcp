//! One entry binds the discovery text, argument schema and typed handler.
mod hints;

use std::{pin::Pin, sync::LazyLock};

use rmcp::schemars::{self, JsonSchema};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};

use crate::{NAME, VERSION, editor, project};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Problem {
    pub code: &'static str,
    pub message: &'static str,
}

pub type Outcome = Result<Value, Problem>;
type Task = Pin<Box<dyn Future<Output = Outcome> + Send>>;

pub trait Action: DeserializeOwned + JsonSchema + Send + 'static {
    const ACCESS: Access = Access::Read;
    fn run(self) -> impl Future<Output = Outcome> + Send;
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    /// Local server only.
    Local,
    /// User-opened JLCEDA Pro window via the official CLI.
    Cli,
    /// A selected local .eprj3 folder project. Independent of the editor.
    File,
}

#[derive(Clone, Copy, Deserialize, Serialize, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Access {
    Read,
    Write,
}
impl Access {
    pub fn tool(self) -> &'static str {
        match self {
            Self::Read => "eda_read",
            Self::Write => "eda_write",
        }
    }
}

pub struct Capability {
    pub access: Access,
    pub id: &'static str,
    pub summary: &'static str,
    keywords: &'static str,
    pub channel: Channel,
    pub returns: &'static [&'static str],
    pub schema: LazyLock<Value>,
    pub execute: fn(Value) -> Task,
}

fn input_schema<T: Action>() -> Value {
    json!(schemars::schema_for!(T))
}

fn execute<T: Action>(input: Value) -> Task {
    Box::pin(async move {
        let action: T = serde_json::from_value(input).map_err(|_| Problem {
            code: "invalid_args",
            message: "Arguments do not match this capability. Check eda_schema.",
        })?;
        action.run().await
    })
}

const fn entry<T: Action>(
    id: &'static str,
    channel: Channel,
    summary: &'static str,
    keywords: &'static str,
    returns: &'static [&'static str],
) -> Capability {
    Capability {
        access: T::ACCESS,
        id,
        summary,
        channel,
        keywords,
        returns,
        schema: LazyLock::new(input_schema::<T>),
        execute: execute::<T>,
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct ServerInfo {}

impl Action for ServerInfo {
    async fn run(self) -> Outcome {
        Ok(json!({"name":NAME,"version":VERSION}))
    }
}

impl Action for editor::Target {
    async fn run(self) -> Outcome {
        Ok(json!(editor::inspect(&self).await?))
    }
}

impl Action for project::Documents {
    async fn run(self) -> Outcome {
        self.read().await
    }
}

pub static CATALOG: LazyLock<Vec<Capability>> = LazyLock::new(|| {
    vec![
        entry::<ServerInfo>(
            "server.info",
            Channel::Local,
            "Read the local MCP server name and version. Does not contact EDA.",
            "server service mcp local version name 服务 本机 版本 服务版本",
            &["name", "version"],
        ),
        entry::<editor::Windows>(
            "editor.windows",
            Channel::Cli,
            "List only visible live user windows for one exact project name. Returns mode and opaque window_id selectors, not project identity. Confirm with editor.info before use. No invocation or window changes.",
            "windows session list choose select exact name window_id 同名窗口 枚举窗口 选择窗口 窗口列表 选窗 桌面会话 会话列表 选择会话 连接窗口 窗口标识",
            &["project", "total", "items", "project_verified"],
        ),
        entry::<editor::Target>(
            "editor.info",
            Channel::Cli,
            "Read JLCEDA Pro version, project name, ID and window mode via CLI. Use the exact project name. If ambiguous, specify window_id from editor.windows. No opening, editing or saving.",
            "project name id uuid projectid projectuuid mode version current desktop window jlceda cli info 读取当前工程信息 读取当前项目信息 读取工程信息 读取当前EDA版本 编辑器版本 桌面 客户端 窗口 模式 工程名称 工程ID 项目ID 工程UUID 嘉立创 立创EDA",
            &[
                "editor_version",
                "project",
                "project_id",
                "mode",
                "window_id",
            ],
        ),
        entry::<editor::Tabs>(
            "editor.tabs",
            Channel::Cli,
            "List current project page and PCB tabs identified by exact IDs. Includes the active editing tab or null, unresolved counts and a revision for paging. Never trusts titles or switches tabs.",
            "tabs open documents view list current tab revision tab_id 已开标签 查看标签 已开图页 打开的图纸 当前标签 标签页列表 标签ID 活动标签",
            &[
                "editor",
                "active",
                "unresolved_page_tabs",
                "unresolved_pcb_tabs",
                "revision",
                "items",
                "total",
                "offset",
                "next_offset",
            ],
        ),
        entry::<editor::Navigate>(
            "editor.navigate",
            Channel::Cli,
            "Activate a specific project tab or open an existing page or PCB by document ID inside the current project. Changes focus and may open a tab. Rechecks tab, document and readiness. No closing, editing or saving. Verify unknown results with editor.tabs.",
            "activate switch focus tabs open document page pcb 切换文档 切换图纸 激活标签 打开图页 打开文档 打开图纸 切换标签 打开PCB",
            &[
                "editor",
                "kind",
                "requested",
                "previous",
                "active",
                "tab_id",
                "state",
                "verified",
                "phase",
                "ready",
                "dispatched",
                "edited",
                "saved",
            ],
        ),
        entry::<editor::MapQuery>(
            "editor.map",
            Channel::Cli,
            "Observe the active page or PCB without switching, zooming or saving. Default summary. Use objects for bounded coordinates with snapshot_id paging, or explicitly request canvas for a potentially large drawing index. Units are 10 mil on pages and mil on boards. Anchors and extents omit artwork and electrical detail.",
            "map canvas geometry extent diagram viewport picture 图面查看 位置索引 图面索引 查看图面 图形预览 几何预览 坐标范围 元件定位 图面快照 画布 快照 几何视图",
            &[
                "editor",
                "document",
                "view",
                "units",
                "source_stable",
                "snapshot_id",
                "filters",
                "counts",
                "extent",
                "coverage",
                "mapped_before_filter",
                "scope",
                "total",
                "offset",
                "next_offset",
                "items",
            ],
        ),
        entry::<editor::Viewport>(
            "editor.viewport",
            Channel::Cli,
            "Get one PNG of the active page or PCB. Native mode captures the current zoom and can lag. Geometry mode draws observed centers and paths with optional bounds, PCB layer and net highlight. MCP returns an image and metadata, terminal JSON includes png_base64 (8 MiB decoded max). No tab change, zoom, save or file creation.",
            "viewport image capture png screenshot visible rendered canvas native picture geometry render highlight net 区域预览 几何预览 高亮网络 全图预览 当前视口 截图 看图 画布截图 图面截图 原生画面 当前画面 PCB截图 原理图截图 可见区域",
            &[
                "editor",
                "document",
                "captured_at",
                "source_stable",
                "mime_type",
                "width_px",
                "height_px",
                "bytes",
                "sha256",
                "rendered_geometry_verified",
                "mode",
                "geometry",
                "scope",
            ],
        ),
        entry::<editor::Selection>(
            "editor.selection",
            Channel::Cli,
            "Read selected primitive IDs and cursor in the active page or PCB. Optionally wait up to 8 seconds for the set to change. Page units are 10 mil, PCB mil. Cursor can be unavailable. Does not select or zoom.",
            "selected selection primitive IDs mouse position cursor wait change 选中对象 选区 获取选择 当前选中 鼠标位置 鼠标坐标 等待选择 选中变化 等待选中",
            &[
                "editor",
                "document",
                "units",
                "selection_id",
                "items",
                "total",
                "offset",
                "next_offset",
                "cursor",
                "cursor_status",
                "changed",
                "timed_out",
                "samples",
                "observed_ms",
            ],
        ),
        entry::<editor::View>(
            "editor.view",
            Channel::Cli,
            "Replace or clear selection, fit selection, all or a region in the active page (10 mil) or PCB (mil). Changing selection can clear existing IDs first. Checks the resulting set. Zoom only checks native response. No design edits or save.",
            "selection select fit locate viewport zoom highlight clear region 定位对象 选择图元 选中图元 清空选择 取消选中 视图缩放 定位图元 缩放全部 缩放区域",
            &[
                "editor",
                "document",
                "kind",
                "units",
                "state",
                "verified",
                "phase",
                "dispatched",
                "previous_count",
                "selected_count",
                "selection_matches",
                "zoom_accepted",
                "region",
                "edited",
                "saved",
            ],
        ),
        entry::<project::Documents>(
            "project.documents",
            Channel::Cli,
            "List boards, schematics, pages and PCBs in one open JLCEDA Pro project via CLI. Requires its exact name. Counts and the active page or PCB (null if neither) ignore row filters. No tab changes.",
            "documents tree list hierarchy board schematic pages pageid pageuuid page_id documentid documentuuid pcb pcbid pcbuuid pcb_id schematicid schematicuuid schematic_id boardid boarduuid active tab cli current 工程目录 工程文档目录 工程结构 工程文档 图页ID 页面ID 原理图页ID 文档ID 图页UUID 文档UUID 原理图ID 原理图UUID PCBID PCBUUID 逻辑板ID 逻辑板UUID 图页列表 原理图列表 电路板 当前图页 活动文档",
            &[
                "editor",
                "active",
                "counts",
                "total",
                "offset",
                "next_offset",
                "items",
            ],
        ),
        entry::<crate::schematic::PageQuery>(
            "schematic.page",
            Channel::Cli,
            "Read the active JLCEDA schematic page via CLI. Choose summary, components, pins, wires, texts, graphics, nets from wires or selection. Exact project name required. Coordinates in 10 mil, rotation in degrees. Never switches tabs or saves.",
            "schematic active page designator part components pins wires net nets text selection graphics 图形 矩形 圆 多边形 读取原理图 查看原理图 读取图页 原理图内容 原理图摘要 器件列表 元件 引脚 管脚 导线 网络 文本 选中对象 位号 属性 当前页",
            &[
                "editor",
                "page",
                "view",
                "units",
                "total",
                "offset",
                "next_offset",
                "items",
            ],
        ),
        entry::<crate::review::Review>(
            "schematic.netlist",
            Channel::Cli,
            "Read the active schematic's native JLCEDA netlist via CLI. Choose summary, components, pins, nets, BOM groups or review findings. pin_coverage distinguishes unknown names and missing pin lists from explicit empty nets. May span pages and exclude parts disabled for PCB conversion. Findings are independent of DRC. No changes.",
            "schematic native netlist bill materials pin connections designator bom findings 当前原理图 网表 物料清单 物料汇总 网络连接 引脚连接 位号审查 待核对",
            &[
                "editor",
                "page",
                "netlist_version",
                "pin_coverage",
                "view",
                "total",
                "offset",
                "next_offset",
                "items",
            ],
        ),
        entry::<crate::review::Drc>(
            "schematic.drc",
            Channel::Cli,
            "Run native strict DRC on the current schematic. Compare ordered detail groups before and after the gate. Only the active page source is guarded. passed is null if the gate passes with groups. To continue, rerun with batch_id and next_offset as offset. No panel, edits or saves.",
            "schematic drc erc check 原理图检查 电气检查 设计规则检查 原生检查",
            &[
                "editor",
                "page",
                "gate_passed",
                "passed",
                "passed_basis",
                "native_scope",
                "source_guard_scope",
                "same_native_run",
                "details_rechecked",
                "pagination",
                "batch_id",
                "total",
                "offset",
                "next_offset",
                "items",
            ],
        ),
        entry::<crate::export::Export>(
            "schematic.export",
            Channel::Cli,
            "Export the active JLCEDA drawing (PNG/SVG), BOM (CSV) or netlist (JSON) via CLI to one new local file, up to 10 MiB. Requires exact project, project ID, active page ID and path. Re-reads and hashes the file. Does not save or edit the project.",
            "schematic export image drawing png svg bom csv json netlist 原理图导出 导出原理图 导出物料表 导出图片 图面 物料表 导出网表 图片 资料",
            &[
                "editor", "page", "format", "output", "bytes", "sha256", "verified",
            ],
        ),
        entry::<crate::edit::module::Plan>(
            "schematic.module",
            Channel::Cli,
            "Check a reusable module on the active schematic via CLI. Give project, project_id, page_id, origin and ordered system parts with 10 mil offsets. Bind existing placements and then isolated two-pin wires in order. Returns at most one ten-minute schematic.apply request. Complete means observed on this page only. No edit or save. Catalog reads may use the network.",
            "schematic module template circuit plan step continue placement alias 模块 原理图模块 电路模块 模板 模块预览 原理图模板 电路模板 模块放置 模块接线 继续模块 逐步放置 器件别名",
            &[
                "editor",
                "page",
                "revision",
                "complete",
                "confirmed",
                "step",
                "remaining",
                "confirmation_scope",
                "prior_execution_verified",
                "persistence_verified",
                "before",
                "plan_id",
                "expires_unix",
                "request",
                "units",
                "applied",
            ],
        ),
        entry::<crate::edit::Request>(
            "schematic.preview",
            Channel::Cli,
            "Preview an edit to text, system parts, wires, net ports or graphics, or a save via CLI on the active schematic. Native replace_part requires save=true and can reset properties. Changes can affect connections. Requires exact project, project ID and page ID. Returns the current target, content revision and ten-minute plan ID. No edits, saves or disk writes.",
            "schematic edit preview change text save revision 原理图操作预览 原理图编辑 编辑原理图 修改原理图 文字修改 文本新增 删除文字 计划 保存文档 指纹 器件放置 器件变换 旋转镜像 修改位号 删除器件 元件属性 add_part update_part replace_part remove_part placement 器件替换 换件 drawing wire connection pin net port rectangle polygon circle 导线连线 改网络名 网络端口 画图 圆 矩形 多边形",
            &[
                "editor",
                "page",
                "revision",
                "before",
                "plan_id",
                "expires_unix",
                "request",
                "units",
                "applied",
            ],
        ),
        entry::<crate::edit::Apply>(
            "schematic.apply",
            Channel::Cli,
            "Apply one ten-minute plan from schematic.preview or schematic.module via desktop CLI. Backs up the active page locally, then edits text, ordinary parts, wiring, ports or graphics, or saves. replace_part writes source asynchronously. save=true includes all pending document edits. Only verifies the live page. Never replay an unknown result.",
            "schematic apply edit text save 原理图执行 原理图编辑 编辑原理图 修改原理图 应用变更 文字修改 文本新增 删除文字 保存文档 器件放置 器件变换 器件属性 删除器件 换件 器件替换 接线 导线 网络端口 图形 drawing wire port graphic",
            &[
                "plan_id",
                "page_id",
                "state",
                "primitive_id",
                "previous_primitive_id",
                "source_accepted",
                "verified",
                "saved",
                "before_revision",
                "after_revision",
                "phase",
                "operation",
            ],
        ),
        entry::<crate::state::Status>(
            "operation.status",
            Channel::Local,
            "Read a local CLI edit receipt or cancellation by plan ID. Check available backup and revision, see recovery advice. No editor access, retry or automatic restore.",
            "receipt backup operation status recovery 回执 记录 备份核验 计划状态 检查回执 操作状态 任务状态 恢复",
            &[
                "plan_id",
                "record",
                "backup_verified",
                "intent",
                "state",
                "result",
                "recovery",
            ],
        ),
        entry::<crate::state::History>(
            "operation.history",
            Channel::Local,
            "Page through local CLI edit receipts for one exact project ID, newest first. Metadata only, no editor calls or backup reads. Cancellations without a project are available via operation.status only. Check incomplete before relying on counts.",
            "local operation history recent task logs record recovery project receipt 本地历史 操作历史 任务历史 工程操作记录 项目执行历史 回执列表 任务进度 未完成",
            &[
                "project_id",
                "total",
                "offset",
                "items",
                "next_offset",
                "incomplete",
            ],
        ),
        entry::<crate::state::Cancel>(
            "operation.cancel",
            Channel::Local,
            "Block one unexpired CLI edit plan ID before it starts by reserving its local receipt. Requires the exact ID. No verification of project or origin. Cannot stop an edit already started, undo changes, block a file action or affect another state directory.",
            "operation cancel block task plan CLI edit local 取消操作 中止计划 取消计划 取消任务 取消预览 停止未执行计划",
            &[
                "plan_id",
                "state",
                "time_unix",
                "expires_unix",
                "scope",
                "project_verified",
            ],
        ),
        entry::<crate::parts::Libraries>(
            "parts.libraries",
            Channel::Cli,
            "Resolve the current project and system library IDs in a selected JLCEDA window. Excludes personal and team lists. No edits.",
            "project system libraries library_id lookup roles roles list 库列表 可用库 读取工程库 工程库ID 系统库ID 库标识 器件库列表",
            &["editor", "observed_at", "items", "scope"],
        ),
        entry::<crate::parts::Assets>(
            "parts.assets",
            Channel::Cli,
            "Search a project or system library by explicit library_id, asset_type and query. For system devices, properties can replace query. One native page only. Requires exact library evidence, may contact the service. No edits.",
            "asset_type keyword properties 按属性搜索 型号搜索 精确检索 library assets device symbol footprint model search 工程库搜索 库内搜索 搜索符号 搜索封装 搜索模型 搜索库对象 查找库元件",
            &[
                "editor",
                "observed_at",
                "role",
                "library_id",
                "asset_type",
                "search_mode",
                "page",
                "page_size",
                "may_have_more",
                "items",
                "scope",
            ],
        ),
        entry::<crate::parts::Asset>(
            "parts.asset",
            Channel::Cli,
            "Read one device, symbol, footprint or model by explicit type, library ID and object ID. Summary or symbol pins / footprint pads. Only the current project and system library. May contact the service. No model payload, edits or reverse lookup.",
            "library object asset_type id links symbol pins footprint pads model metadata geometry 库对象 库详情 符号详情 封装详情 库内引脚 库内焊盘 模型元数据 库对象关联",
            &[
                "editor",
                "observed_at",
                "role",
                "library_id",
                "asset_type",
                "asset",
                "view",
                "units",
                "items",
                "total",
                "offset",
                "next_offset",
                "scope",
            ],
        ),
        entry::<crate::parts::Instance>(
            "parts.instance",
            Channel::Cli,
            "Inspect one placed part on the active schematic page by primitive ID. Compare instance and project references, pins, symbol pins, pads, number groups or page attributes. Project geometry can be unavailable. No candidate, placement, personal-library edits or fit claims.",
            "placed part component device instance project library identity pins symbol pads pin mapping footprint actual 图上器件 在图器件 已放器件 器件实例 工程器件 实际封装 现场引脚 引脚焊盘 实例核对 工程库引用",
            &[
                "editor",
                "page",
                "view",
                "instance",
                "project_library_id",
                "project_device",
                "references",
                "summary",
                "units",
                "available",
                "items",
                "total",
                "offset",
                "next_offset",
                "scope",
                "observed_at",
            ],
        ),
        entry::<crate::parts::Search>(
            "parts.search",
            Channel::Cli,
            "Search a system device keyword page or a list of exact LCSC codes. Optional filters only screen these results and distinguish unknown values. Requires the open project name. May contact the library provider. Does not read personal libraries, edit or place parts.",
            "library search query compare parts component device lcsc part number supplier model specifications materials 器件搜索 元件搜索 搜索器件 搜索元件 查询元件 查询器件 查找元件 查找料号 器件检索 元件选型 系统器件库 料号查询 物料比较 系统库 查找器件 封装搜索 立创商城 规格参数 参数筛选 单位换算 候选比较 选型筛选 阻值范围",
            &[
                "editor",
                "source",
                "screening",
                "comparison",
                "observed_at",
                "items",
                "missing",
                "page",
                "may_have_more",
            ],
        ),
        entry::<crate::parts::Compare>(
            "parts.compare",
            Channel::Cli,
            "Compare two explicit system device IDs and expected supplier codes. Choose a unit for multi-part symbols. Review selected attributes and numbered symbol pins or footprint pads in local coordinates. May contact the system library. No datasheet fetch, purchasing, placement or electrical fit claim.",
            "compare devices candidates specifications attributes pins pads footprint package terminal difference 对比器件 比较器件 规格对照 候选比较 封装差异 引脚差异 候选参数对照 器件对比 比较封装 引脚焊盘对照 物料选型",
            &[
                "editor",
                "source",
                "library_id",
                "observed_at",
                "left",
                "right",
                "attributes",
                "summary",
                "view",
                "units",
                "items",
                "total",
                "offset",
                "next_offset",
                "scope",
            ],
        ),
        entry::<crate::parts::Inspect>(
            "parts.inspect",
            Channel::Cli,
            "Inspect a system device by ID via CLI. May contact the system library. Compare selected symbol unit pin numbers to footprint pad numbers. Symbol units 10 mil, footprint mil. Check device geometry status and unmatched numbers. Only approved HTTPS datasheet references can appear, with no document fetch. No edits.",
            "library device compare inspect pins pads model datasheet symbol footprint attributes 系统库 系统器件库 器件详情 元件详情 器件资料 数据手册 符号引脚 封装焊盘 引脚映射 匹配核对 型号 规格参数",
            &[
                "editor",
                "device",
                "view",
                "units",
                "items",
                "offset",
                "total",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::Inspect>(
            "file.inspect",
            Channel::File,
            "Read a local folder-format .eprj3 project from an absolute index or directory path. Page through source documents, profile declarations or recognized files and their digests. Includes deleted document status. No EDA, edits or saves.",
            "eprj3 folder inspect profile files documents boards schematics pages pcb blob library source resources path 文件工程 文件目录 项目目录 工程文件 文件指纹 文档列表 文件读取 工程索引 图页清单 资源列表 无环境",
            &["project", "view", "items", "offset", "total", "next_offset"],
        ),
        entry::<crate::eprj::Records>(
            "file.records",
            Channel::File,
            "Read effective JSON records in a local .eprj3 project. Select an absolute index or folder path. Filter by document, record type, ID or parent. Set history for physical rows including conflicts and deletions. No EDA or changes.",
            "eprj3 history records primitives attribute log filter raw source component file 文件记录 读取原语 属性 源码 有效记录 删除记录 历史 冲突 元件 文件查询",
            &[
                "project",
                "history",
                "items",
                "offset",
                "total",
                "next_offset",
            ],
        ),
        entry::<crate::audit::Audit>(
            "schematic.audit",
            Channel::Cli,
            "Inspect wire segments and live part pins on the active schematic page via CLI. Requires the exact open project name. Cross-checks component and wire records against a stable source. Optional grid in 10 mil units. Summary covers the page, filters limit details. Exact orthogonal contacts only. No edits, junction or connectivity check.",
            "schematic geometry audit wire pins contacts orthogonal crossing overlap grid observation 原理图几何 导线交点 导线审查 重叠 交叉 连接点 禁连 悬空 栅格 网格",
            &[
                "editor",
                "page",
                "units",
                "source",
                "limitations",
                "summary",
                "total",
                "offset",
                "items",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::review::Review>(
            "file.review",
            Channel::File,
            "Review a local folder-format .eprj3 project by absolute path. Page through sheets, components, attributes, material fields, wire names, duplicate designators or references. Excludes unresolved records. No EDA, edits or electrical inference.",
            "eprj3 file review schematic components bill materials bom nets duplicates references pages 文件审查 文件原理图 文件元件 物料清单 位号重复 网络名 文档关联 断链",
            &[
                "project",
                "view",
                "summary",
                "total",
                "offset",
                "items",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::diff::Compare>(
            "file.diff",
            Channel::File,
            "Compare two local .eprj3 projects using absolute path and other_path. Separate effective record changes from document placement, index metadata, physical file changes and unresolved conflicts. No EDA or writes.",
            "eprj3 file diff compare record history changes layout references 文件比较 工程对比 工程差异 变更记录 比较工程 文件变化",
            &[
                "before",
                "after",
                "view",
                "summary",
                "total",
                "offset",
                "items",
                "next_offset",
            ],
        ),
        entry::<crate::pcb::Inspect>(
            "pcb.inspect",
            Channel::Cli,
            "Read native layers, outline, drawing segments, components, labels, pads, tracks, arcs, nets, vias, pours or text from the active PCB. Mil and degrees for board geometry. pad_links, netlist, net_objects, rules and component_bounds compare selected native or source evidence and require expected_snapshot on continuation. No edit, repour or connection proof.",
            "pcb active read layers outline board tracks arcs nets copper vias footprint pads components texts pcb读取 读取PCB 板框 层叠信息 元件摆放 封装焊盘 铜层 走线 过孔 铺铜 丝印 板层 焊盘网络 焊盘归属 引脚与焊盘 pad_links 焊盘映射 安装孔证据 原生板网表 网络图元 板级规则 规则模板 元件边界 包围框 位号丝印 netlist rules component_bounds net_objects designators 焊盘归属 焊盘网络 图元清单 网络图元 器件框 位号 原生网表 板级规则 线宽规则 包围盒 component_bounds pad_links net_objects designators rules drawing 板面图形 板框圆弧 丝印线",
            &[
                "editor",
                "pcb",
                "snapshot_id",
                "coverage",
                "electrical_verified",
                "view",
                "geometry_unit",
                "angle_unit",
                "layer_scope",
                "items",
                "total",
                "offset",
                "next_offset",
                "scope",
                "length_measurement",
                "net",
                "component_id",
            ],
        ),
        entry::<crate::pcb::Drc>(
            "pcb.drc",
            Channel::Cli,
            "Run a native check on the active PCB and verify the refreshed result, or read the host cache with last (passed=null, original target unknown). Continue with last, batch_id and next_offset. No PCB edits or save.",
            "pcb drc rules violations design checks pcb检查 规则检查 设计规则 违规 检查结果 板级检查",
            &[
                "editor",
                "pcb",
                "mode",
                "state",
                "passed",
                "failed_rules",
                "reported_violations",
                "checked_at",
                "result_scope",
                "source_stable",
                "batch_id",
                "detail_count_matches",
                "items",
                "total",
                "offset",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::edit::Request>(
            "file.preview",
            Channel::File,
            "Preview one TEXT or ATTR value revision on an .eprj3 page. Match IDs, old value and ATTR key. Device, Symbol and Footprint changes are excluded. Checks NET groups, same-page Designator uniqueness and attribute locks. No writes. Ten-minute plan.",
            "eprj3 file preview edit attribute text value replace copy revision 文件编辑 文件修改 文件预览 修改副本 文本替换 属性变更",
            &[
                "request",
                "plan_id",
                "expires_unix",
                "source_sha256",
                "change",
                "applied",
            ],
        ),
        entry::<crate::eprj::edit::Apply>(
            "file.apply",
            Channel::File,
            "Write a new local .eprj3 directory from file.preview request and plan_id. Appends one revision and re-reads the copy. Existing paths are refused. An interrupted copy can be incomplete. No EDA or source edits.",
            "eprj3 file apply edit copy output write verify 文件写入 文件复制 文件保存 输出副本 写出副本 文件执行",
            &[
                "plan_id",
                "applied",
                "verified",
                "output_dir",
                "entry",
                "source_sha256",
                "output_sha256",
                "change",
            ],
        ),
        entry::<crate::eprj::create::Request>(
            "file.create_preview",
            Channel::File,
            "Preview a new local .eprj3 folder with one schematic, named sheets, text and individual named wire segments. Give a new absolute output_dir, schematic and pages. Wires sharing an endpoint on the same page must agree on the net. Coordinates in 10 mil. No EDA or writes.",
            "file eprj3 create preview design schematic page sheet new wire text 创建文件工程 新建工程预览 创建工程预览 生成原理图 多页 创建图页",
            &[
                "plan_id",
                "expires_unix",
                "request",
                "entry",
                "board_id",
                "schematic_id",
                "pages",
                "units",
                "scope",
                "applied",
            ],
        ),
        entry::<crate::eprj::create::Apply>(
            "file.create",
            Channel::File,
            "Create a new .eprj3 folder from file.create_preview request and plan_id. Re-read the files to check the schematic and sheets. Existing paths are refused. A failed write can leave an incomplete directory. No desktop validation.",
            "file eprj3 create project write new sheet schematic 建立工程 新建工程 创建工程 创建文件工程 新建目录工程 写出工程",
            &[
                "plan_id",
                "entry",
                "board_id",
                "schematic_id",
                "pages",
                "units",
                "scope",
                "output_dir",
                "output_sha256",
                "applied",
                "verified",
            ],
        ),
        entry::<crate::sheets::Preview>(
            "project.page_preview",
            Channel::Cli,
            "Preview adding a page under the active schematic or renaming the active page. Requires the open project name and ID, schematic and current page IDs, kind and new name. Returns a ten-minute plan bound to the page inventory. No changes.",
            "cli schematic page preview add create rename sibling tab 新增图页预览 图页改名预览 图页管理 新建页面 重命名图页",
            &[
                "editor",
                "page",
                "revision",
                "inventory_sha256",
                "page_count",
                "plan_id",
                "expires_unix",
                "request",
                "effects",
                "applied",
            ],
        ),
        entry::<crate::sheets::Apply>(
            "project.page_apply",
            Channel::Cli,
            "Apply a project.page_preview request and plan_id once. Edits the project tree. A new sibling page opens in a new tab, then receives its name. A failure may leave a new page. Check operation.status. Does not save the original page.",
            "cli schematic apply add page rename tab 新增图页 图页改名 图页管理 写入图页 重命名图页",
            &[
                "plan_id",
                "operation",
                "page_id",
                "schematic_id",
                "target_page_id",
                "name",
                "state",
                "verified",
                "opened_new_tab",
                "before_revision",
            ],
        ),
        entry::<crate::eprj::library::Inspect>(
            "file.library",
            Channel::File,
            "Inspect embedded device references, symbol pins (10 mil), footprint pads (mil), attributes or 3D model declarations in a local .eprj3 directory. Number comparisons cover all units together. Unnumbered pads are counted separately from invalid numbers. No EDA, model downloads, fit checks or edits.",
            "file eprj3 library symbol device footprint pin pad terminal compare model number embedded 文件库 器件库 内嵌库 符号引脚 封装焊盘 模型属性 编号对照",
            &[
                "project",
                "view",
                "summary",
                "units",
                "items",
                "total",
                "offset",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::create::design::Request>(
            "file.design_preview",
            Channel::File,
            "Preview one shared device placed on one or more pages of a new .eprj3 folder project. Each instance supports counterclockwise quarter turns followed by optional left-right reflection. Symbol and pin coordinates use 10 mil, top rectangular SMD pads use mil. Returns a ten-minute plan, all instances and terminal coordinates for the first placement. No EDA, external library access or disk writes.",
            "file eprj3 design preview symbol pin device part custom footprint pad terminals SMD instances 文件器件设计预览 新建自定义器件 符号设计 封装设计 生成焊盘 引脚 多实例 多页器件 重复放置 rotate mirror 旋转 镜像",
            &[
                "plan_id",
                "entry",
                "board_id",
                "schematic_id",
                "pages",
                "document_id",
                "device_id",
                "symbol_id",
                "footprint_id",
                "component_id",
                "value_attribute_id",
                "instances",
                "terminals",
                "units",
                "scope",
                "applied",
                "request",
                "expires_unix",
            ],
        ),
        entry::<crate::eprj::create::design::Apply>(
            "file.design",
            Channel::File,
            "Write file.design_preview to a new .eprj3 directory. Re-read each placed instance including its rotation and mirror, shared library links, pin numbers and pads. Terminal page coordinates describe the first placement. An interrupted write can leave an incomplete directory. No system or personal library changes, desktop validation, PCB placement or connectivity checks.",
            "file eprj3 design write create custom device symbol pin footprint pad instances 文件生成器件 创建符号 写入封装 焊盘 落盘 多实例 多页器件 重复放置",
            &[
                "plan_id",
                "entry",
                "board_id",
                "schematic_id",
                "pages",
                "document_id",
                "device_id",
                "symbol_id",
                "footprint_id",
                "component_id",
                "value_attribute_id",
                "instances",
                "terminals",
                "units",
                "scope",
                "applied",
                "output_dir",
                "output_sha256",
                "verified",
            ],
        ),
        entry::<crate::substitution::Inspect>(
            "schematic.substitution",
            Channel::Cli,
            "Compare an active schematic part with a specific system device. Requires exact project name and ID, page and primitive IDs, candidate device ID and expected part code. Projects numbered pins in 10 mil and reports local contact risks. No replacement, save or electrical equivalence claim.",
            "schematic compare device part replacement substitution risk disconnect candidate placement pins components schematic compare footprint 换件检查 器件替换对照 替换风险 原理图元件候选 引脚变化 断线",
            &[
                "editor",
                "page",
                "view",
                "placed",
                "candidate",
                "candidate_unit_count",
                "unavailable",
                "contact_scope",
                "observed_at",
                "units",
                "basis",
                "total",
                "offset",
                "next_offset",
                "items",
            ],
        ),
        entry::<crate::interfaces::Inspect>(
            "schematic.interfaces",
            Channel::Cli,
            "Inspect loaded schematic pages for named markers, designator groups and aliases. Requires the active project name and ID and a page ID. Probe native source by part or exact sibling page without opening tabs. Names alone do not establish connectivity. No edits.",
            "schematic interfaces pages markers netflag netport alias cross page component lookup source pin properties 跨页接口 跨页连接 跨页网络 跨图页 网络标志 端口 板内同名 位号冲突 分部 别名 归属页 源记录",
            &[
                "editor",
                "page",
                "schematic",
                "view",
                "parent_page_count",
                "observed_at",
                "inventory_scope",
                "source_scope",
                "connectivity",
                "pagination_unit",
                "record",
                "items",
                "units",
                "total",
                "offset",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::connections::Inspect>(
            "file.connections",
            Channel::File,
            "Trace schematic wire endpoints, pin positions, pad numbers and ambiguous contacts in a local .eprj3 directory. Groups use exact endpoints on one page, in 10 mil. Segment net is the group name. direct_net is a verified direct NET attribute or null. Read-only geometry evidence, no desktop or electrical validation.",
            "file eprj3 connections wires nets pins mapping ambiguous endpoints contacts geometry 文件连线 文件网络 端点 引脚位置 连接检查 连通性 碰接 歧义",
            &[
                "project",
                "view",
                "summary",
                "units",
                "rules",
                "total",
                "items",
                "offset",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::wiring::Request>(
            "file.wiring_preview",
            Channel::File,
            "Preview adding, renaming or removing one named straight wire in a local .eprj3 sheet. Needs an absolute source, new output directory, document ID and change. Coordinates in 10 mil. Optionally match expected_source_sha256 against file.connections project.sha256 at preview and write. Reports endpoint and pin effects. No disk writes or EDA.",
            "file eprj3 preview wire edit connection add rename remove 文件编辑 导线修改 连接预览 导线 网络名 线段",
            &[
                "plan_id",
                "request",
                "expires_unix",
                "source_sha256",
                "change",
                "connections",
                "units",
                "scope",
                "applied",
            ],
        ),
        entry::<crate::eprj::wiring::Apply>(
            "file.wiring",
            Channel::File,
            "Write a file.wiring_preview request and plan_id to a new project folder within ten minutes. Re-read geometry and pin changes from disk. Source unchanged. Failure can leave an incomplete output. No desktop or electrical verification.",
            "file eprj3 write apply edit wire connection rename remove 文件接线写入 导线 副本 修改网络名 线段",
            &[
                "plan_id",
                "output_dir",
                "entry",
                "source_sha256",
                "output_sha256",
                "change",
                "connections",
                "units",
                "scope",
                "applied",
                "verified",
            ],
        ),
        entry::<crate::eprj::board::Inspect>(
            "file.board",
            Channel::File,
            "Inspect PCB records in a local .eprj3 directory. Read board or layer declarations, outline evidence, placements, nets, tracks, board pads, vias, references and unparsed items. Coordinates in mil. Components compare declared instance and device model IDs only. No desktop, editing, model loading, assembly, net inference, DRC or fabrication checks.",
            "file eprj3 pcb board copper inspect outline tracks layers via placements nets pads model instance modelid 文件读板 文件PCB 电路板 板框 层叠 板层 铜层 走线 过孔 元件 焊盘 布局 离线文件 板上模型 模型标识 模型声明",
            &[
                "project",
                "view",
                "summary",
                "units",
                "scope",
                "model_scope",
                "total",
                "items",
                "offset",
                "next_offset",
            ],
        ),
        entry::<crate::pcb::audit::Inspect>(
            "pcb.audit",
            Channel::Cli,
            "Inspect straight signal traces, ordinary through vias, supported round openings and outline distances on the active PCB via CLI. Units in mil. Reports whether a requested ID entered the model before filtering. Pad copper and pours are excluded. No edits, native DRC or manufacturing verdict.",
            "pcb audit distance signal trace via edge outline hole net model overlap geometry PCB审查 PCB几何 接触 铜线距离 孔距 孔到板边 板边距 导线接触 过孔 短路候选",
            &[
                "editor",
                "pcb",
                "view",
                "units",
                "coverage",
                "target_modeled",
                "pair_search",
                "numerical_band_mil",
                "observed_axis_aligned_rectangle_mil",
                "total",
                "items",
                "offset",
                "next_offset",
            ],
        ),
        entry::<crate::pcb::export::Export>(
            "pcb.export",
            Channel::Cli,
            "Export one active PCB viewport PNG, native BOM or pick-and-place CSV, or Gerber ZIP to a new local file (up to 10 MiB). Verify the active source and disk readback. Check recognized Gerber mm/X45Y45 and drill mm declarations, not fabrication completeness. No PCB edit or save.",
            "PCB 导出 制造 制板 光绘 钻孔 贴片 坐标 物料清单 视口 图像 png bom csv gerber zip placement pick place fabrication drill assembly",
            &[
                "editor",
                "pcb",
                "format",
                "output",
                "bytes",
                "sha256",
                "readback_verified",
                "source_stability",
                "format_check",
            ],
        ),
        entry::<crate::board_compare::Capture>(
            "board.capture_schematic",
            Channel::Cli,
            "Observe the active schematic netlist under one exact logical board. Cache projected component, pin and net evidence in this program's local state for board.compare_netlist. Reads expire in 15 minutes. Later access removes expired records. Does not change tabs, edit or save the design.",
            "board capture netlist schematic project parent 搭配网表 原理图网表采集 采集原理图 暂存原理图网表 网表对照 逻辑板 设计一致性 图板一致性",
            &[
                "editor",
                "board_id",
                "schematic_id",
                "page_id",
                "capture_id",
                "captured_at",
                "expires_at",
                "revision",
                "coverage",
                "retention",
                "next",
            ],
        ),
        entry::<crate::board_compare::Compare>(
            "board.compare_netlist",
            Channel::Cli,
            "Compare a previous board.capture_schematic observation against the current PCB of the same window, project and board. Check identifiers, references, terminal numbers, native net declarations and placed pads. Use expected_snapshot for continuation. Observations are asynchronous and do not verify routed copper. No tab change, edit or save.",
            "compare nets schematic pcb board capture_id mismatch connectivity pad pin 对比网表 比较网表 图板一致性 设计一致性 引脚焊盘对照 核对网表 逻辑板 网络差异 原理图和PCB对比 原理图与PCB 一致性检查 网表对照 网表差异",
            &[
                "editor",
                "board_id",
                "schematic_id",
                "page_id",
                "pcb_id",
                "capture_id",
                "captured_at",
                "expires_at",
                "schematic_revision",
                "pcb_revision",
                "snapshot_id",
                "view",
                "schematic_coverage",
                "pcb_coverage",
                "unfiltered_status_counts",
                "total",
                "offset",
                "next_offset",
                "items",
                "simultaneous",
                "electrical_verified",
                "scope",
            ],
        ),
        entry::<crate::pcb::write::Request>(
            "pcb.preview",
            Channel::Cli,
            "Preview a single native PCB primitive edit in mil on the selected active tab. Check target identity, layer locks and direct object ownership for removal. Unchanged placement is rejected. No save or DRC. Returns the exact request and single-use plan for pcb.apply.",
            "PCB 预览 设计 移动 封装 板框 丝印 孔 打孔 走线 过孔 覆铜 铺铜 线路 布线 直线 铜线 预检 placement edit layout outline track via pour silkscreen",
            &[
                "editor",
                "pcb",
                "before",
                "revision",
                "plan_id",
                "expires_unix",
                "request",
                "units",
                "save_scope",
                "may_initialize_unassigned_net",
                "applied",
            ],
        ),
        entry::<crate::pcb::write::Apply>(
            "pcb.apply",
            Channel::Cli,
            "Apply one pcb.preview plan after backing up its PCB source. Verify the requested primitive and full document delta. The editor may initialize or remove an unused empty net and its default rule selector. An optional save includes all pending edits in the active PCB. Check operation.status after an uncertain result.",
            "PCB 应用 写入 设计 移动 封装 板框 丝印 孔 打孔 走线 过孔 覆铜 铺铜 线路 布线 直线 铜线 placement edit layout outline track via pour silkscreen",
            &[
                "plan_id",
                "pcb_id",
                "state",
                "operation",
                "primitive_id",
                "accepted",
                "applied",
                "saved",
                "verified",
                "phase",
                "source_delta",
                "before_revision",
            ],
        ),
        entry::<crate::eprj::export::Export>(
            "file.export",
            Channel::File,
            "Export an .eprj3 project or one sheet to a new external file. materials_csv protects formula-like text and escapes leading apostrophes. connections_json excludes unsupported sheet axes. Check omitted pages and coverage. Rechecks source and disk output. No editor or electrical validation.",
            "file eprj3 schematic export materials csv components connections json bom wires nets 文件导出 导出物料 导出连接 物料清单 明细 元件 位号 原理图 连接 端点 网络 导线",
            &[
                "project",
                "scope",
                "document_id",
                "format",
                "output",
                "bytes",
                "sha256",
                "source_snapshot_rechecked",
                "readback_verified",
                "selected_pages",
                "omitted_pages",
                "coverage",
            ],
        ),
        entry::<crate::eprj::compare_library::Compare>(
            "file.compare_library",
            Channel::File,
            "Compare two explicit embedded DEVICE IDs in .eprj3 folders by trimmed terminal number. Report unnumbered pads separately and leave indeterminate count changes null. Show duplicate or uncertain matches, symbol pin fields (10 mil), footprint pads (mil), attributes and model declarations. No editor, model loading, placement or fit validation.",
            "file eprj3 compare library devices footprint symbol pins pads differences models attributes 文件 器件库 内嵌器件 比较器件 对比封装 引脚 焊盘 端子编号 差异 3D 模型 属性 替换核对",
            &[
                "view",
                "before",
                "after",
                "units",
                "scope",
                "total",
                "offset",
                "items",
                "next_offset",
            ],
        ),
        entry::<crate::eprj::board_edit::Request>(
            "file.board_preview",
            Channel::File,
            "Preview one PCB record revision in a local .eprj3 folder: a straight trace width, normal via diameters (mil) or plain silkscreen text. Requires an exact PCB and standalone unlocked object with matching original values. Simulates a separate copy. No write, editor or DRC.",
            "file local eprj3 pcb board preview wire trace track width via diameter hole silk label text 文件 PCB 板级修订 走线 线宽 普通过孔 孔径 丝印 文字 替换 修改 预览",
            &[
                "source_sha256",
                "change",
                "units",
                "scope",
                "request",
                "plan_id",
                "expires_unix",
                "applied",
            ],
        ),
        entry::<crate::eprj::board_edit::Apply>(
            "file.board_apply",
            Channel::File,
            "Write an exact file.board_preview plan to a new local project directory. Append one PCB revision, reread the files, verify the record and recheck the input snapshot. Refuses existing outputs. An interrupted write may leave a partial directory. No editor, DRC or fabrication checks.",
            "file local eprj3 pcb board apply write track width via diameter silk text 文件 PCB 板级修订 走线 线宽 过孔 孔径 丝印 修改 执行 副本 写入",
            &[
                "source_sha256",
                "change",
                "units",
                "scope",
                "applied",
                "verified",
                "plan_id",
                "entry",
                "output_dir",
                "output_sha256",
            ],
        ),
    ]
});

pub fn lookup(id: &str) -> Option<&'static Capability> {
    CATALOG.iter().find(|cap| cap.id == id)
}

impl Capability {
    pub fn matches(&self, query: &str) -> bool {
        if let Some(hit) = self.specific_match(query) {
            return hit;
        }
        let words = self.keywords.to_lowercase();
        // Treat "page ID" as one concept. An unrelated ID in another
        // keyword must not make its namespace match "project ID".
        let mut terms = query.split_whitespace();
        if let (Some(noun), Some(suffix @ ("id" | "uuid")), None) =
            (terms.next(), terms.next(), terms.next())
        {
            return words
                .split_whitespace()
                .any(|word| word.strip_suffix(suffix) == Some(noun));
        }
        query
            .split_whitespace()
            .all(|part| self.id.contains(part) || words.contains(part))
            || self.matching_kind(query).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn frequent_queries_reach_the_intended_operation_without_suggesting_undo() {
        for (query, expected) in [
            ("读取原理图", "schematic.page"),
            ("图页 ID", "project.documents"),
            ("page ID", "project.documents"),
            ("project ID", "editor.info"),
            ("跨页连接", "schematic.interfaces"),
            ("原理图模块", "schematic.module"),
            ("电路模板", "schematic.module"),
            ("continue module", "schematic.module"),
            ("原理图 编辑", "schematic.preview"),
            ("系统器件库", "parts.search"),
            ("器件库", "parts.inspect"),
            ("搜索元件", "parts.search"),
            ("新建工程", "file.create"),
            ("计划状态", "operation.status"),
            ("操作历史", "operation.history"),
            ("取消计划", "operation.cancel"),
        ] {
            assert!(
                lookup(expected).unwrap().matches(&query.to_lowercase()),
                "{query}"
            );
        }
        assert!(!lookup("operation.cancel").unwrap().matches("撤销"));
    }

    #[test]
    fn document_identity_queries_target_the_project_inventory() {
        for query in [
            "PCB ID",
            "PCB UUID",
            "pcb_id",
            "原理图 ID",
            "schematic UUID",
            "schematic_id",
            "board ID",
            "逻辑板 UUID",
            "document UUID",
            "工程文档目录",
        ] {
            let hits: Vec<_> = CATALOG
                .iter()
                .filter(|cap| cap.matches(&query.to_lowercase()))
                .map(|cap| cap.id)
                .collect();
            assert_eq!(hits, ["project.documents"], "{query}");
        }
        let docs = lookup("project.documents").unwrap();
        for query in ["project id", "device id", "footprint uuid"] {
            assert!(!docs.matches(query), "{query}");
        }
    }

    #[test]
    fn registry_has_unique_searchable_ids_with_closed_schemas() {
        let mut ids = std::collections::HashSet::new();
        for cap in CATALOG.iter() {
            assert!(ids.insert(cap.id));
            assert!(cap.matches(cap.id));
            assert!(!cap.summary.is_empty() && !cap.returns.is_empty());
            assert_eq!(cap.schema["type"], "object", "{}", cap.id);
            assert_eq!(cap.schema["additionalProperties"], false, "{}", cap.id);
        }
    }
}
