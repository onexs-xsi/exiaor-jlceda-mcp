(() => {
  'use strict';

  // 只匹配已知工具和完整字段路径。提示不代替服务端校验，默认值从原结构展示。
  const tips = new Map();
  function add(tools, fields, kinds = '') {
    for (const tool of tools.split(' ')) {
      for (const [path, tip] of Object.entries(fields)) {
        for (const kind of kinds.split(' ')) tips.set(tool + '/' + path + '/' + kind, tip);
      }
    }
  }
  const applies = {
    'schematic.apply': 'schematic.preview', 'project.page_apply': 'project.page_preview',
    'pcb.apply': 'pcb.preview', 'file.apply': 'file.preview', 'file.create': 'file.create_preview',
    'file.design': 'file.design_preview', 'file.wiring': 'file.wiring_preview', 'file.board_apply': 'file.board_preview'
  };
  const pageTools = 'schematic.page schematic.netlist schematic.drc schematic.audit schematic.interfaces schematic.substitution';
  const boardTools = 'pcb.inspect pcb.drc pcb.audit';
  const fileTools = 'file.inspect file.records file.diff file.library file.compare_library file.review file.connections file.board';
  const paged = [pageTools, boardTools, fileTools, 'parts.inspect project.documents operation.history'].join(' ');
  add(paged, {
    offset: ['跳过条数', '从 0 开始。继续查看同一查询时可填上次返回的 next_offset。'],
    limit: ['每次返回上限', '限制本次返回条数，不改变筛选范围。']
  });

  // 桌面目标、查询和导出。
  add([pageTools, boardTools, 'editor.info project.documents project.page_preview parts.search parts.inspect',
    'schematic.module schematic.preview schematic.export pcb.preview pcb.export'].join(' '), {
    project: ['桌面工程名称', '填写用户已打开的可见窗口中的完整工程名。需要唯一匹配的窗口。'],
    project_id: ['桌面工程标识', '使用工程文档目录中的工程 UUID，名称与标识须指向同一工程。']
  });
  add(pageTools + ' schematic.module schematic.preview schematic.export project.page_preview', {
    page_id: ['当前图页标识', '填写桌面当前活动原理图页的 UUID，用于核对操作前的目标。']
  });
  add(boardTools + ' pcb.preview pcb.export', {
    pcb_id: ['当前 PCB 标识', '使用活动 PCB 文档的 UUID，注意与逻辑板标识区分。']
  });
  add('project.documents', {
    id: ['文档或逻辑板标识', '按文档目录中的完整 id 精确筛选，与显示名称区分。'],
    parent_id: ['上级标识', '查图页时填原理图标识，查原理图或 PCB 时填逻辑板标识。'],
    kind: ['文档类别', '仅筛选返回的文档行，工程统计和当前活动文档保持原范围。'],
    name: ['文档名称片段', '按名称包含关系筛选，忽略大小写。同名文档可用标识区分。']
  });
  add('project.page_preview', {
    kind: ['图页操作', 'add_page 在当前原理图下新建图页。rename_page 只重命名当前页。'],
    schematic_id: ['所属原理图标识', '填写当前图页所属原理图的 UUID。新页会与当前页同属一张原理图。'],
    name: ['新图页名称', '在所属原理图内唯一，最多 80 个字符，首尾不留空白。']
  });
  add('schematic.page', {
    id: ['图页原语标识', '精确筛选组件、引脚、导线、文字、图形或选中项。查引脚时另填所属组件标识。'],
    designator: ['组件位号', '只在 components 视图按当前图页的完整位号筛选。'],
    net: ['导线网名', '只用于 wires 和 nets 视图，精确匹配当前图页导线上的网名。'],
    component_id: ['图页组件标识', '仅在 pins 视图填写，使用同页 components 返回的原语 id。'],
    properties: ['包含自定义属性', '仅用于 components 视图。']
  });
  add('schematic.netlist', {
    page_id: ['当前图页标识', '用于核对桌面当前页。原生网表可能包含同一原理图的其他页。'],
    designator: ['网表位号', '仅在 components 或 pins 视图按完整位号筛选。'],
    net: ['网表网络名', '仅在 nets 或 pins 视图按原生网表的完整网络名筛选。']
  });
  add('schematic.interfaces', {
    view: ['接口视图', 'source 可只填目标页名，按已加载的组件标识查源数据。source_pins 和 source_properties 需同时指定目标页名及组件标识或位号。'],
    target_page: ['目标图页名称', '填写同一原理图下的完整页名，可选当前页。仅用于 pages 和源数据视图，不填图页 UUID。'],
    id: ['组件原语标识', '用于 markers、parts 或源数据视图。标识可能跨页重复，查源数据时与位号二选一。'],
    designator: ['普通组件位号', '用于 designators、parts 或源数据视图。查源数据时不能同时填原语标识。'],
    unique_id: ['组件唯一标识', '仅用于 aliases 和 parts 视图，按已放置组件的唯一标识精确匹配。'],
    net: ['标记网名', '用于 net_names 和 markers 视图。精确匹配端口、网络标识或跨页连接符报告的名称。'],
    repeated_only: ['只显示重复组', '仅用于 net_names、designators 或 aliases，保留出现多次的分组。']
  });
  add('schematic.substitution', {
    id: ['待核对的组件标识', '填写当前图页中已放置普通组件的原语 id。候选器件另填系统库标识。'],
    expected_part: ['候选料号', '填写与候选系统器件匹配的完整立创商城料号。'],
    pin_number: ['引脚编号', '仅用于 pins、terminals 或 contacts。查无编号引脚时在 JSON 中填空字符串。']
  });
  add('schematic.audit', {
    issue: ['观察项类型', '仅筛选明细，汇总仍覆盖当前图页。'],
    id: ['原语标识', '精确匹配任一侧的导线、器件或引脚原语标识。'],
    net: ['导线网名', '匹配任一侧的完整导线网名。查未命名导线时在 JSON 中填空字符串。'],
    grid: ['检查网格步长', '填正整数，单位为 10 mil，原点为 (0,0)。省略时不做偏离网格检查。']
  });
  add('pcb.inspect', {
    id: ['PCB 原语标识', '按板框、元件、焊盘、走线、圆弧、过孔、覆铜或文字的完整原语标识筛选。'],
    layer: ['桌面板层编号', '按编辑器原生层编号筛选板层、元件、焊盘、走线、圆弧、覆铜或文字。'],
    designator: ['元件位号', '仅在 components 视图按完整位号筛选 PCB 元件。'],
    component_id: ['封装实例标识', '仅用于 pads 视图。填写后只查看该实例的焊盘。'],
    net: ['PCB 网络名', '精确筛选焊盘、走线、圆弧、网络、过孔或覆铜。查空网名时在 JSON 中填空字符串。']
  });
  add('pcb.audit', {
    id: ['被查原语标识', '接触视图匹配任一侧，距离视图选择被测孔。分组按目标所在的网络比较。返回目标是否纳入模型，汇总不支持此筛选。'],
    net: ['被查网络名', '按完整网名筛选。接触视图匹配任一侧，距离视图选择被测孔。汇总视图不支持此筛选。'],
    relation: ['接触双方的网络关系', '仅用于 contacts，可筛选同网、异网或存在未命名网络的接触。']
  });
  add('schematic.drc', {
    batch_id: ['检查批次标识', '首页可留空。续页需带回上次返回的 64 位小写十六进制 batch_id 和 next_offset 对应的偏移量，会重新检查并核对批次。'],
    offset: ['跳过顶层分组数', '从 0 开始。重新检查首页时清空批次标识。偏移量大于 0 时必须同时提供批次标识。']
  });
  add('pcb.drc', {
    mode: ['检查方式', 'run 只在首页执行并刷新编辑器结果。last 仅读取上次结果，可能早于当前修改，不能据此判定当前板通过。'],
    batch_id: ['检查批次标识', '续页用 last，填上次返回的 64 位小写十六进制 batch_id 和 next_offset 对应的偏移量。刷新时留空。']
  });
  add('parts.search', {
    query: ['系统库关键词', '与精确料号列表二选一。仅关键词查询支持分页。'],
    codes: ['立创商城料号列表', '填写 1 到 20 个不重复料号的 JSON 数组，例如 ["C123","C456"]。按料号查询时省略关键词和分页。'],
    attributes: ['对比规格名', '最多 12 个区分大小写的字段名，按 JSON 数组填写。查不到的值为 null。'],
    page: ['搜索页码', '关键词搜索从第 1 页开始。'],
    page_size: ['每页数量', '仅用于关键词搜索。']
  });
  add('parts.inspect schematic.substitution', {
    device_id: ['系统库器件标识', '使用系统器件搜索返回的 device_id，料号另填。'],
    sub_part: ['符号单元名称', '使用器件详情列出的精确单元名。多单元器件需指定单元才能核对引脚。']
  });
  add('parts.inspect', {
    expected_part: ['核对料号', '可填写器件搜索得到的完整立创商城料号。与指定器件不符时拒绝读取。']
  });
  add('schematic.export pcb.export', {
    output: ['新导出文件', '提供带匹配扩展名的本机绝对文件路径。父目录须已存在，不覆盖已有文件。']
  });
  add('schematic.export', {
    format: ['导出格式', 'PNG 和 SVG 导出图纸。物料 CSV 和网表 JSON 可能包含同一原理图的其他页。']
  });
  add('pcb.export', {
    format: ['导出内容', '可选当前视口 PNG、物料 CSV、贴片坐标 CSV 或 Gerber ZIP。导出不代表制造检查通过。']
  });
  add('operation.history', {
    project_id: ['工程标识', '按桌面工程 UUID 查询本机操作回执，不访问编辑器。']
  });
  add('operation.status', {
    plan_id: ['计划标识', '填写桌面编辑或取消操作的完整计划标识。只查本机回执，不恢复或重放。']
  });
  add('operation.cancel', {
    plan_id: ['待取消计划标识', '仅限尚未开始且未过期的桌面计划。本机按标识阻止执行，不能撤销已完成的操作或取消文件写入。']
  });

  // 桌面编辑。同名动作须按所属工具及嵌套路径分别处理。
  add('schematic.module', {
    origin: ['模块原点', '当前图页上的绝对坐标 [x, y]，单位 10 mil。器件和拐点使用相对坐标。'],
    parts: ['器件清单', '按放置顺序填写 alias、device_id、expected_part、at。别名和位置各自唯一。多单元器件须填写 sub_part。'],
    wires: ['两脚连线', '用 from 和 to 指定 alias 与 pin_number。编号按字符串填写，保留前导零。via 为相对原点的直角拐点，最多 14 个。'],
    placements: ['已放器件', '从首件开始依次填写 alias 和本页的 primitive_id。结果不明时先核实回执及图页。'],
    wire_ids: ['已接导线', '全部器件核对后才可填写。按连线顺序提供图页上的导线原语 ID。'],
    save: ['执行本步时保存图页', '本次仅读取。确认执行本步时将一并保存整个图页的待保存修改。']
  });
  add('schematic.preview pcb.preview', {
    change: ['单项变更', '可先选定操作以展开字段，或按参数结构填写一项带 kind 的 JSON 对象。'],
    save: ['执行时保存整个文档', '预览不保存。执行时选择保存会一并保存文档中已有的待保存修改。']
  });
  add('schematic.preview', {
    save: ['执行时必须保存', '此操作要求选择“是”。执行会保存整个图页，包括已有待保存修改。']
  }, 'replace_part save_document');
  add('schematic.preview', {
    'change.id': ['图页组件标识', '填写当前图页上普通组件的原语 id，注意区分系统库器件标识。']
  }, 'replace_part update_part remove_part');
  add('schematic.preview', {
    'change.id': ['文字原语标识', '填写当前图页 texts 视图中的原语 id。']
  }, 'replace_text remove_text');
  add('schematic.preview', {
    'change.sub_part': ['放置单元名称', '多单元器件需填写系统器件详情中的准确单元名。']
  }, 'add_part');
  add('schematic.preview', {
    'change.designator': ['新位号', '填写要赋给该组件的位号。省略此项则保留原位号。'],
    'change.properties': ['其他属性', '按 JSON 对象填写，属性值使用字符串。位号等有专门字段的属性请分开填写。'],
    'change.bom': ['纳入物料清单', '设置此组件是否参与物料清单。省略则保留现有设置。'],
    'change.pcb': ['参与 PCB 转换', '设置此组件是否转入 PCB。省略则保留现有设置。']
  }, 'update_part');
  add('schematic.preview', {
    'change.device_id': ['候选器件标识', '使用系统器件搜索返回的 device_id。'],
    'change.expected_part': ['候选料号', '须与候选器件一致，使用大写 C 加数字。']
  }, 'add_part replace_part');
  add('schematic.preview', {
    'change.current_part': ['原器件料号', '填写当前实例的准确料号，须与候选料号不同。替换可能重置属性。']
  }, 'replace_part');
  add('schematic.preview', {
    'change.rotation': ['器件旋转角度', '使用 0、90、180 或 270 度。']
  }, 'add_part update_part');
  add('schematic.preview', {
    'change.edit.net': ['新增导线网名', '填写非空网名，首尾不留空白。网名可能影响其他图页的连接。'],
    'change.edit.points': ['导线路径', '按顺序填写 2 到 16 个整数坐标对 [x,y]，单位为 10 mil。水平与竖直线段交替，不可自交或自接触。'],
    'change.edit.pins': ['接触的引脚', '逐个声明接触端点的 component_id 和 pin_id，最多两对。不得接触禁连引脚。']
  }, 'add_wire');
  add('schematic.preview', {
    'change.edit.points': ['图形顶点', '填 3 到 64 个整数坐标对 [x,y]，单位为 10 mil。相邻点不能相同，图形不作为导线。']
  }, 'add_polygon');
  add('schematic.preview', {
    'change.edit.id': ['完整导线标识', '按图页导线原语 id 操作，范围包含整条导线及其分支。']
  }, 'rename_wire remove_wire');
  add('schematic.preview', {
    'change.edit.net': ['新导线网名', '修改整条独立导线及其分支的网名。不能留空或含首尾空白。']
  }, 'rename_wire');
  add('schematic.preview', {
    'change.edit.net': ['端口网名', '须与目标位置唯一的导线端点同名。'],
    'change.edit.direction': ['端口方向', 'IN 表示输入，OUT 表示输出，BI 表示双向。']
  }, 'add_net_port');
  add('schematic.preview', {
    'change.edit.id': ['网络端口标识', '填写要移除的网络端口原语 id，勿填所在导线的标识。']
  }, 'remove_net_port');
  add('schematic.preview', {
    'change.edit.width': ['矩形宽度', '填正整数，单位为 10 mil。'],
    'change.edit.height': ['矩形高度', '填正整数，单位为 10 mil。']
  }, 'add_rectangle');
  add('schematic.preview', {
    'change.edit.radius': ['圆半径', '填正整数，单位为 10 mil。']
  }, 'add_circle');
  add('pcb.preview', {
    'change.id': ['封装实例标识', '填写当前 PCB 上未锁定的封装实例 id。移动和旋转保持原板面。']
  }, 'move_component');
  add('pcb.preview', {
    'change.primitive': ['待移除原语类别', '须与指定标识的实际板级原语类别一致。仅限未锁定的对象。移除无网络的非金属化孔焊盘、直线走线或贯通过孔时，编辑器可能一并移除不再使用的空网络及默认规则选择器。'],
    'change.id': ['待移除原语标识', '填写当前 PCB 上与所选原语类别匹配的完整 id。']
  }, 'remove');
  add('pcb.preview', {
    'change.layer': ['信号层编号', '须为启用且未锁定的信号层。顶层 1、底层 2、内层 15 到 44。']
  }, 'add_track add_pour_rect');
  add('pcb.preview', {
    'change.layer': ['丝印层编号', '顶层丝印填 3，底层丝印填 4。'],
    'change.font_size': ['文字大小', '填正数，单位为 mil。']
  }, 'add_text');
  add('pcb.preview', {
    'change.net': ['网络名', '精确匹配已有网络。未分配网络请在 JSON 中填空字符串，编辑器可能初始化空网络及默认规则选择器。']
  }, 'add_track add_via');
  add('pcb.preview', {
    'change.net': ['覆铜网络名', '须为已有的具名网络。本操作只添加区域定义，不重新铺铜。']
  }, 'add_pour_rect');
  add('pcb.preview', {
    'change.line_width': ['线宽', '填正数，单位为 mil。']
  }, 'add_track add_text add_outline_rect');
  add('pcb.preview', {
    'change.hole_diameter': ['孔径', '单位为 mil，须为正数并小于过孔外径。'],
    'change.diameter': ['过孔外径', '单位为 mil，须大于孔径。']
  }, 'add_via');
  add('pcb.preview', {
    'change.number': ['焊盘编号', '填写非空编号。此操作新增带非金属化圆孔的无网络多层焊盘。编辑器可能初始化空网络及默认规则选择器。'],
    'change.hole_diameter': ['非金属化孔径', '单位为 mil，须为正数且不超过焊盘直径。'],
    'change.pad_diameter': ['圆形焊盘直径', '单位为 mil，须大于或等于孔径。']
  }, 'add_npth_pad');
  add('pcb.preview', {
    'change.rotation': ['目标角度', '单位为度。填大于等于 0 且小于 360 的数。']
  }, 'move_component add_text');
  for (const axis of ['x', 'y']) {
    const a = axis.toUpperCase();
    add('schematic.preview', { ['change.' + axis]: [a + ' 坐标', '图页坐标，单位为 10 mil。'] }, 'add_part add_text');
    add('schematic.preview', { ['change.' + axis]: ['目标 ' + a + ' 坐标', '移动时 X 和 Y 须一起填写，单位为 10 mil。'] }, 'update_part');
    for (const [kind, point] of [['add_rectangle', '左上角'], ['add_circle', '圆心'], ['add_net_port', '端口']]) {
      add('schematic.preview', { ['change.edit.' + axis]: [point + ' ' + a + ' 坐标', '填整数，单位为 10 mil。'] }, kind);
    }
    add('pcb.preview', { ['change.at.' + axis]: ['目标 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。'] }, 'add_text add_npth_pad add_via move_component');
    add('pcb.preview', {
      ['change.start.' + axis]: ['起点 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。'],
      ['change.end.' + axis]: ['终点 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。起点和终点须不同。']
    }, 'add_track');
    add('pcb.preview', {
      ['change.rect.min.' + axis]: ['最小 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。'],
      ['change.rect.max.' + axis]: ['最大 ' + a + ' 坐标', '单位为 mil。须大于同一轴的最小坐标。']
    }, 'add_outline_rect add_pour_rect');
  }

  // 文件渠道。区分入口、源文档、导出文件、新工程目录与副本目录。
  add(fileTools + ' file.preview file.wiring_preview file.board_preview file.export', {
    path: ['文件工程路径', '本机 .eprj3 入口文件或仅含一个入口的工程目录，使用绝对路径。']
  });
  add('file.diff file.compare_library', {
    path: ['原工程路径', '作为比较基准，填写第一份 .eprj3 入口或工程目录的绝对路径。'],
    other_path: ['对比工程路径', '作为变更后的一侧，填写第二份 .eprj3 入口或工程目录的绝对路径。']
  });
  add('file.inspect file.diff', {
    document_id: ['文档标识或索引键', '填写完整文档 UUID 或工程索引中的对应键。查看 files 时请省略。'],
    doc_type: ['文档类型', '按完整类型筛选，例如 SCH_PAGE、DEVICE 或 PCB。查看 files 时请省略。']
  });
  add('file.diff', {
    view: ['比较范围', 'records 比较有效记录，files 比较实际文件，conflicts 单列冲突。汇总不受筛选影响。'],
    record_type: ['比较的记录类型', '仅限 records 和 conflicts 视图，按完整记录类型筛选，例如 COMPONENT 或 ATTR。']
  });
  add('file.records', {
    document_id: ['记录所属文档标识', '按文档 UUID 精确筛选。省略时包含所有文档。'],
    doc_type: ['记录所属文档类型', '按 DOCHEAD 中的类型精确筛选，例如 SCH_PAGE、SYMBOL 或 DEVICE。'],
    record_type: ['记录类型', '例如 COMPONENT、ATTR、WIRE 或 META。查询 DOCHEAD 时须启用历史记录。'],
    parent_id: ['上级记录标识', '精确匹配 data.parentId。例如查询组件的属性时填写组件标识。'],
    record_id: ['记录外层标识', '按 JSON 字符串或整数填写。文本 "1" 和数字 1 是不同标识。中控台支持的整数范围为 -9007199254740991 到 9007199254740991。超出时请在终端通过 --stdin 传入原始整数。'],
    history: ['包含历史记录', '开启后按文件和行号返回物理记录，包括文档头、冲突及删除记录。'],
    include_large_data: ['显示大记录内容', '要读取超过 16 KiB 的记录内容，需指定 document_id 并将 limit 设为 1。']
  });
  add('file.review file.connections file.preview file.wiring_preview', {
    document_id: ['图页文档标识', '使用该文件工程内 SCH_PAGE 文档的 UUID。']
  });
  add('file.review', {
    view: ['审查内容', '按图页、组件、属性、物料、网名、重复位号或引用查看。统计和重复位号检查覆盖整个工程。'],
    designator: ['实例位号', '精确匹配组件显式填写的位号。只筛选 components、materials、duplicates 或 attributes 中的直属属性。'],
    net: ['导线或总线网名', '仅在 nets 视图精确匹配 NET 属性。同名不代表连通。']
  });
  add('file.connections', {
    view: ['连接证据', '按图页分别查看端点分组、引脚、线段、接触或疑点。计数覆盖所选图页，先于明细筛选。'],
    designator: ['引脚所属组件位号', '只在 pins 视图按完整位号筛选。'],
    net: ['端点分组网名', '只用于 nets、segments 和 pins，精确匹配名称无歧义的分组。']
  });
  add('file.library', {
    document_id: ['内嵌文档标识', '查看引脚用符号标识，焊盘用封装标识，属性和模型用器件标识。'],
    number: ['引脚或焊盘编号', '仅用于 pins 或 pads。按去除首尾空白后的文本匹配，保留前导零。']
  });
  add('file.compare_library', {
    number: ['对比编号', '仅用于 numbers、pins 或 pads。按去除首尾空白后的文本匹配，保留前导零。'],
    device_id: ['原器件标识', '从第一份工程的内嵌库中选择 DEVICE 文档 UUID。'],
    other_device_id: ['对比器件标识', '从第二份工程的内嵌库中选择 DEVICE 文档 UUID。']
  });
  add('file.export', {
    format: ['文件导出格式', 'materials_csv 导出组件明细，未判定是否纳入物料清单。connections_json 导出各页独立的端点证据。'],
    scope: ['导出范围', 'project 跳过已删除、状态未定和冲突图页。page 只导出指定图页。至少需要一个符合条件的图页。'],
    document_id: ['导出图页标识', '仅选择 page 时必填，使用有效的 SCH_PAGE 文档 UUID。选择 project 时省略。'],
    output: ['新导出文件', '在源工程目录外指定新的 .csv 或 .json 绝对文件路径，父目录须已存在。']
  });
  add('file.preview file.wiring_preview file.board_preview', {
    output_dir: ['新副本目录', '填写源工程之外尚不存在的绝对目录路径。父目录须已存在，执行时保留原工程。']
  });
  add('file.preview', {
    record_type: ['待改记录类型', 'TEXT 表示图页文字，ATTR 表示属性。只替换一条记录的字符串值。'],
    new_value: ['替换后的值', '须不同于原值。NET 和 Designator 需 1 至 512 个 UTF-8 字节，不含首尾空白或控制字符。其他可置空的字段请在 JSON 中明确填写。'],
    record_id: ['目标记录标识', '填写 TEXT 或 ATTR 自身的外层标识，勿填所属组件标识。'],
    attribute_key: ['属性名', '只在替换 ATTR 时填写，须与原属性名完全一致。Device、Symbol、Footprint 引用不能由此替换。'],
    old_value: ['原始文本值', '须与记录当前的 data.value 字符串完全一致。']
  });
  add('file.create_preview', {
    output_dir: ['新工程目录', '填写尚不存在的绝对目录路径。父目录须已存在，末级目录名同时用作工程名和入口文件名。'],
    schematic: ['原理图名称', '同时用作逻辑板名称。新工程不生成 PCB。'],
    pages: ['图页列表', '至少一页，标题忽略大小写后仍须唯一。文字与导线坐标用整数，单位为 10 mil，Y 轴向上。网名限 1 至 512 个 UTF-8 字节，无首尾空白或控制字符。']
  });
  add('file.design_preview', {
    name: ['内嵌器件名称', '同时用于新符号和新封装的标题。'],
    value: ['器件初始值', '用作内嵌器件及首个图页实例的 Value 属性。'],
    body_width: ['符号主体宽度', '填正偶数，单位为 10 mil。'],
    body_height: ['符号主体高度', '填正偶数，单位为 10 mil。'],
    pin_length: ['水平引脚长度', '填正整数，单位为 10 mil。'],
    page: ['放置图页名称', '须与新工程图页列表中的一个标题完全一致。'],
    designator: ['实例位号', '用英文字母后接数字，例如 U1，最多 512 字节。'],
    x: ['符号中心 X', '图页整数坐标，单位为 10 mil。'],
    y: ['符号中心 Y', '图页整数坐标，单位为 10 mil。'],
    rotation: ['首件逆时针旋转角度', '可选 0、90、180、270 度，默认 0。先旋转，再镜像。'],
    mirror: ['首件左右镜像', '默认关闭。旋转后将局部 X 取反，再移至图页中心坐标。'],
    terminals: ['引脚与焊盘对', '1 到 1024 对，编号唯一，编号和引脚名各不超过 512 个 UTF-8 字节。引脚相对符号中心，单位为 10 mil。封装内焊盘位置与尺寸用 mil，焊盘不能接触。'],
    additional_instances: ['追加器件实例', '可选 JSON 数组。每项填 page、designator、value、x、y。可各自填 rotation 和 mirror，默认 0 度和不镜像。位号全工程唯一，图页名称须准确。同页中心不能重复，坐标单位为 10 mil。']
  });
  add('file.wiring_preview', {
    expected_source_sha256: ['来源工程指纹', '可选。使用 file.connections 返回的 project.sha256，64 位小写十六进制。预览与写出均核对，来源有变需重新读取。']
  });
  add('file.wiring_preview', {
    'change.net': ['新增导线网名', '填写非空网名，最多 512 个 UTF-8 字节。仅新增一条带 NET 属性的直线导线。'],
    'change.start': ['导线起点', '填整数对 [x,y]，单位为 10 mil，Y 轴向上。网名标注位于起点。'],
    'change.end': ['导线终点', '填不同于起点的整数对 [x,y]，单位为 10 mil，Y 轴向上。仅新增一条直线段。']
  }, 'add_wire');
  add('file.wiring_preview', {
    'change.wire_id': ['导线标识', '取文件连接分析 segments 视图中的 wire_id。'],
    'change.old_net': ['原网名', '须与该导线当前的 NET 属性完全一致。']
  }, 'rename_wire remove_wire');
  add('file.wiring_preview', {
    'change.new_net': ['新网名', '仅替换这条导线的 NET 属性，不批量改名。须与原值不同，非空且最多 512 个 UTF-8 字节。']
  }, 'rename_wire');
  add('file.board', {
    view: ['板级记录', '查看 PCB 文档中的板级信息。pads 仅含板级焊盘，封装内焊盘请查内嵌器件库。'],
    net: ['板级网络名', '仅在 nets、tracks、pads、vias 或 mappings 视图按完整名称筛选。'],
    layer_id: ['文件板层编号', '按层号精确筛选板层、板框、元件、走线或焊盘。']
  });
  add('file.board file.board_preview', {
    document_id: ['PCB 文档标识', '使用文件内 PCB 文档的 UUID，注意与逻辑板或封装标识区分。']
  });
  add('file.board_preview', {
    record_id: ['板级原语标识', '填写独立 LINE、VIA 或 STRING 的外层标识，限 1 到 16 位小写英文字母或数字。']
  });
  add('file.board_preview', {
    'change.net': ['原网络名', '须与记录的 netName 完全一致，非空且最多 512 个 UTF-8 字节。此操作不修改网络名。']
  }, 'line_width via_size');
  add('file.board_preview', {
    'change.layer_id': ['信号层编号', '按文件板层记录填写。顶层 1、底层 2、内层信号层 15 到 46。'],
    'change.old_width_mil': ['原线宽', '填写原走线的准确宽度，单位为 mil。'],
    'change.new_width_mil': ['新线宽', '填不同于原线宽的正数，单位为 mil。']
  }, 'line_width');
  add('file.board_preview', {
    'change.old_text': ['原丝印文字', '填写与原 STRING 记录完全一致的单行文字，最多 512 个 UTF-8 字节。'],
    'change.new_text': ['新丝印文字', '填写与原值不同的非空单行文字，最多 512 个 UTF-8 字节。'],
    'change.layer_id': ['丝印层编号', '顶层丝印填 3，底层丝印填 4。仅限独立文字。']
  }, 'silk_text');
  add('file.board_preview', {
    'change.old_diameter_mil': ['原过孔外径', '填写记录中的原外径，单位为 mil。'],
    'change.old_hole_mil': ['原孔径', '填写记录中的原孔径，单位为 mil。'],
    'change.new_diameter_mil': ['新过孔外径', '须大于新孔径，单位为 mil。'],
    'change.new_hole_mil': ['新孔径', '填正数，单位为 mil。']
  }, 'via_size');

  function describeField(toolId, keys, info, kind = '') {
    if (typeof toolId !== 'string' || !Array.isArray(keys) || !keys.length
        || keys.some(k => typeof k !== 'string' || !/^[a-z][a-z0-9_]*$/.test(k))
        || !info || typeof info !== 'object' || typeof kind !== 'string') return null;
    let id = toolId;
    let path = keys.join('.');
    if (Object.hasOwn(applies, id)) {
      id = applies[id];
      if (path === 'plan_id') return { label: '预览计划标识', hint: '使用 ' + id + ' 返回的完整有效标识，配套请求须保持原样。' };
      if (path === 'request') return { label: '原始预览请求', hint: '直接带入 ' + id + ' 返回的 request。需要改动时请重新预览。' };
      if (!path.startsWith('request.')) return null;
      path = path.slice('request.'.length);
    }
    if (id === 'file.design_preview' && path.startsWith('project.')) {
      id = 'file.create_preview';
      path = path.slice('project.'.length);
    }
    const prefix = id + '/' + path + '/';
    const tip = tips.get(prefix + kind) || tips.get(prefix);
    if (!tip) return null;
    const [label, hint] = tip;
    const range = ['limit', 'page_size'].includes(path) && Number.isFinite(info.minimum) && Number.isFinite(info.maximum)
      ? '允许范围为 ' + info.minimum + ' 到 ' + info.maximum + '。' : '';
    return { label, hint: hint + range };
  }

  if (typeof window === 'undefined' && typeof module !== 'undefined') module.exports = { describeField };
  else window.describeField = describeField;
})();
