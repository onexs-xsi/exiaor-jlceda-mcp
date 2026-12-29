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
    'parts.create_apply':'parts.create_preview',
    'board.import_apply':'board.import_preview',
    'board.eco_apply':'board.eco_preview',
    'parts.link_apply':'parts.link_preview',
    'parts.place_apply':'parts.place_preview',
    'editor.save':'editor.save_scope','editor.save_pages':'editor.review_pages',
    'schematic.apply': 'schematic.preview', 'project.page_apply': 'project.page_preview',
    'project.structure_apply': 'project.structure_preview',
    'pcb.apply': 'pcb.preview', 'file.apply': 'file.preview', 'file.create': 'file.create_preview',
    'file.design': 'file.design_preview', 'file.wiring': 'file.wiring_preview', 'file.board_apply': 'file.board_preview',
    'file.board_batch_apply':'file.board_batch_preview',
    'file.batch_apply':'file.batch_preview'
  };
  const liveReads='plugin.overview plugin.search plugin.assess plugin.bom plugin.nets';
  add('plugin.project plugin.documents plugin.compare '+liveReads,{
    session_id:['插件连接标识','使用已授权的连接。可填入 plugin.project 返回的 session_id，防止误用重新配对的工程。']
  });
  add(liveReads,{
    scope:['图纸范围','留空默认读取当前活动图纸。project 查询整个工程，可能临时切页。指定图纸时请留空。'],
    document_id:['指定图纸','填入 plugin.documents 返回的原理图页或 PCB 标识。与 scope 二选一。查询其他图纸可能临时切页。']
  });
  add('plugin.search plugin.assess plugin.bom plugin.nets plugin.compare',{
    revision:['查询摘要','翻页时原样带回上次结果的 revision，并保持图纸和条件不变。重新查询时留空。'],
    offset:['起始位置','从头查询时留空。续页请使用上次结果的 next_offset。']
  });
  add('plugin.compare',{
    pcb_id:['对照 PCB','填入 plugin.documents 返回的 PCB 标识。工程有多张 PCB 时必须指定一张。'],
    include_matches:['包含匹配项','默认仅列差异和需要核对的位号。']
  });
  add('plugin.search',{
    field:['检索字段','默认搜索全部支持的字段。可限定为位号、引脚号、网络名等。'],
    exact:['完整匹配','只匹配整个字段，忽略大小写。']
  });
  const pageTools = 'parts.instance schematic.page schematic.netlist schematic.drc schematic.audit schematic.interfaces schematic.substitution schematic.index';
  const boardTools = 'pcb.inspect pcb.drc pcb.audit pcb.assembly_compare';
  const fileTools = 'file.inspect file.records file.diff file.library file.compare_library file.review file.connections file.board file.verify file.requirements';
  const paged = [pageTools, boardTools, fileTools, 'parts.inspect parts.asset parts.compare parts.binding board.compare_netlist board.eco_review review.drc_compare editor.tabs editor.selection project.documents operation.history'].join(' ');
  add(paged, {
    offset: ['跳过条数', '从 0 开始。继续查看同一查询时可填上次返回的 next_offset。'],
    limit: ['每次返回上限', '限制本次返回条数，不改变筛选范围。']
  });

  // 桌面目标、查询和导出。
  add([pageTools, boardTools, 'editor.info editor.map editor.viewport editor.tabs editor.selection editor.navigate editor.view editor.save_scope editor.review_pages operation.recheck project.documents project.page_preview project.structure_preview parts.search parts.inspect parts.create_preview parts.creation_status parts.placement_status parts.place_preview parts.link_preview',
    'schematic.module schematic.connections schematic.substitution_batch schematic.preview schematic.export schematic.report pcb.preview pcb.export pcb.route pcb.route_pads pcb.route_group pcb.route_pair pcb.route_bundle pcb.placement pcb.arrange board.capture_schematic board.compare_netlist board.eco_review board.import_preview board.eco_preview review.drc_capture parts.compare parts.select parts.binding parts.libraries parts.assets parts.asset'].join(' '), {
    project: ['桌面工程名称', '填写用户已打开的可见窗口中的完整工程名。重名时带上窗口标识。'],
    window_id: ['窗口标识', '从 editor.windows 或上次核验结果复制完整标识。切换窗口或模式后请重新查询。'],
    project_id: ['桌面工程标识', '使用工程文档目录中的工程 UUID，名称与标识须指向同一工程。']
  });
  add(pageTools + ' schematic.module schematic.connections schematic.substitution_batch schematic.preview schematic.export schematic.report project.page_preview parts.create_preview parts.creation_status parts.placement_status parts.place_preview parts.link_preview', {
    page_id: ['当前图页标识', '填写桌面当前活动原理图页的 UUID，用于核对操作前的目标。']
  });
  add(boardTools + ' pcb.preview pcb.export pcb.route pcb.route_pads pcb.route_group pcb.route_pair pcb.route_bundle pcb.placement pcb.arrange', {
    pcb_id: ['当前 PCB 标识', '使用活动 PCB 文档的 UUID，注意与逻辑板标识区分。']
  });
  add('editor.windows',{project:['完整工程名','只列出与名称完全一致的可见用户窗口，列表不会打开工程。']});
  add('editor.tabs editor.navigate',{expected_revision:['预期标签修订','可填上一次 editor.tabs 返回的 revision，标签列表或焦点变化将停止操作。']});
  add('editor.navigate editor.map editor.viewport editor.selection editor.view editor.save_scope operation.recheck',{
    document_id:['图页或 PCB 标识','使用 project.documents 中文档的完整 id。缩放与选中要求该文档已经处于活动状态。'],
    tab_id:['活动标签标识','填 editor.tabs 中活动文档的 tab_id，同名文档不要通过标题判断。'],
    'change.tab_id':['切换目标标签','填 editor.tabs 中指定文档的 tab_id。只激活已打开的标签。'],
    'change.ids':['新选中集合','输入 1 至 100 个不重复的原语标识。选择前可能先清除当前选中项。'],
    'change.zoom':['同时定位','确认选择准确后再缩放视口。'],
    expected_ids:['原选中集合','填写原语标识数组，只有集合一致才执行。空数组要求没有选中对象。'],
    previous_ids:['上一次完整选择','最多 4096 个选中标识，顺序不影响比较。留空时以本次开始时为准。'],
    wait_ms:['等待变化时长','以毫秒计，0 到 8000。收到变化后提前返回。仅首屏可等候。'],
    expected_selection:['选择标识','继续翻页时核对上次的 selection_id。']
  });
  add('editor.viewport',{
    mode:['画面来源','native 读取当前画面，geometry 以原生坐标独立生成几何预览。其余选项只用于 geometry。'],
    bounds:['局部范围','按 [最小 X, 最小 Y, 最大 X, 最大 Y] 截取。图页单位为 10 mil，PCB 为 mil。'],
    layer:['只看指定板层','仅限 PCB。只显示有该层编号的对象，未标层的对象会被略过。'],
    highlight_net:['高亮网络','填写准确网名。仅高亮已带该网名的几何对象，其余图形变暗。'],
    labels:['显示标注','优先显示器件标注。空间不足时自动略过相互遮挡的标注。']
  });
  add('editor.map',{
    view:['结果范围','默认 summary 只读数量和范围，objects 分页查看几何。canvas 可能返回大量数据。'],
    family:['对象类型','按器件、走线、引脚、板框层图形等几何类别筛选。'],
    query:['对象关键词','按位号、标注、网络或原语标识片段查找。'],
    layer:['板层编号','仅用于 PCB。精确匹配原生层编号。'],
    net:['网络名称','精确匹配图元报告的网络名。'],
    bounds:['查看区域','按对象范围与 [min_x,min_y,max_x,max_y] 相交筛选。未计入笔画宽度。'],
    offset:['跳过条数','仅用于 objects。继续时需带回快照。'],
    limit:['每页条数','仅用于 objects。默认 20 条。'],
    expected_snapshot:['图面快照','使用上次返回的 snapshot_id，分页时保持活动文档与筛选条件一致。']
  });
  add('schematic.report',{
    format:['报告格式','html 为可离线阅读和打印的报告，json 为结构化报告。'],
    expected:['预期物料','每个料号一项，例如 [{"supplier_part":"C123","quantity":2,"footprint":"0603"}]。可选 manufacturer_part 和 footprint。'],
    schematic_id:['所属原理图','指定时须与活动图页的上级标识相符。']
  });
  add('parts.instance',{id:['图上器件标识','填原理图组件行的原语 id，不能用系统库器件标识代替。'],
    view:['实例视图','查看摘要、页面引脚、符号引脚、封装焊盘、精确编号对应关系或直接属性。']});
  add('parts.search',{filters:['候选筛选','每条填写 key、op 和字符串 value。可对带单位的数值和区间比较，未知项单列。']});
  add('pcb.inspect',{expected_snapshot:['板级快照','pad_links、netlist、net_objects、component_bounds 和 rules 续页需要首页的 snapshot_id。']});
  add('editor.review_pages',{
    document_id:['当前图页标识','以本次 editor.save_scope 核实的活动图页为准。'],
    scope_id:['已核对的范围','从 editor.save_scope 的 review_request 原样带入。'],
    page_ids:['所有关联图页标识','当前页在前，按列出的顺序核对同一原理图下全部已开图页。此操作会切换标签。']
  });
  add('editor.save_scope',{after_save:['保存后操作','stay 保持标签打开。reopen 保存并关闭后重开同一文档。close 保存后关闭标签。预览不会改变图纸。']});
  add('operation.recheck',{plan_id:['原计划标识','只读对照本机回执和活动文档。不确定结果不会自动重试或变更为成功。'],
    save_schematic_id:['关联保存的原理图标识','仅供 save_pages 逐页对照。填父原理图 UUID 和当前已核实的窗口标识，可在重连后核查当前活动的备份页。']});
  add('schematic.export schematic.report',{confirmed_scope:['确认的保存范围','可能触发宿主保存的格式需先查看 editor.save_scope，再填写该次 scope_id。']});
  add('project.documents', {
    expected_snapshot: ['目录快照', '续页时填上一次的 snapshot_id，保持工程窗口、活动图纸、完整目录和筛选条件一致。重新查询时留空。'],
    id: ['文档或逻辑板标识', '按文档目录中的完整 id 精确筛选，与显示名称区分。'],
    parent_id: ['上级标识', '查图页时填原理图标识，查原理图或 PCB 时填逻辑板标识。'],
    kind: ['文档类别', '仅筛选返回的文档行，工程统计和当前活动文档保持原范围。'],
    name: ['文档名称片段', '按名称包含关系筛选，忽略大小写。同名文档可用标识区分。']
  });
  add('project.structure_preview', {
    document_id:['备份锚点 · 活动图纸标识','填写工程目录 active.id。提交前只备份这张图页或 PCB 的源内容。请在 EDA 中保持它处于活动状态。'],
    kind:['工程目录操作','选择新建或改名。新建不指定已有逻辑板，编辑器可能同时生成默认文档。'],
    target_id:['改名目标标识','仅改名时填写所选对象的 UUID。请核对目录中同一行的类型和名称。'],
    name:['新名称','同类名称须唯一，1 至 80 个字符。避免首尾空白、末尾句点、控制字符和文件名保留标点。']
  });
  add('project.structure_preview',{target_id:['逻辑板标识','选取目录中 board 行的 UUID。此操作只申请修改逻辑板名称。']},'rename_board');
  add('project.structure_preview',{target_id:['原理图标识','填写 schematic 行的 UUID，请勿使用其下的图页标识。']},'rename_schematic');
  add('project.structure_preview',{target_id:['PCB 标识','填写 pcb 行的 UUID，请勿使用所属逻辑板的标识。']},'rename_pcb');
  add('project.page_preview', {
    page_ids: ['完整图页顺序','填当前原理图全部图页的标识数组，包含当前页，按新顺序排列且不重复。'],
    kind: ['图页操作', 'add_page 在当前原理图下新建图页。rename_page 只重命名当前页。reorder_pages 调整同一原理图的全部页序。'],
    schematic_id: ['所属原理图标识', '填写当前图页所属原理图的 UUID。新页会与当前页同属一张原理图。'],
    name: ['新图页名称', '在所属原理图内唯一，最多 80 个字符，首尾不留空白。']
  });
  add('schematic.page pcb.inspect', {
    include_revision:['读取文档修订','从活动页源取得本次修订。要从结果打开编辑预览，请勾选；切换目标后重新读取。']
  });
  add('schematic.page', {
    parent_id:['标注的所属原语','annotations 需要所属器件或导线的精确 id。'],
    key:['标注属性名','按 Designator、Name 或 NET 精确筛选。'],
    marked:['禁连状态','在 no_connect 查禁连标记或未标记的引脚。'],
    bounds:['待核对区域','placement 视图使用 [min_x,min_y,max_x,max_y]，单位为 10 mil。'],
    margin:['区域余量','非负整数，单位为 10 mil。不据此判断布置或电气合规。'],
    id: ['图页原语标识', '精确筛选组件、引脚、导线、文字、图形或选中项。查引脚时另填所属组件标识。'],
    designator: ['组件位号', '只在 components 视图按当前图页的完整位号筛选。'],
    net: ['导线网名', '用于 wires、net_markers 和 nets 视图，精确匹配当前图页导线上的网名。'],
    component_id: ['图页组件标识', '在 pins 或 no_connect 视图使用同页 components 返回的原语 id。'],
    properties: ['包含自定义属性', '仅用于 components 视图。']
  });
  add('schematic.netlist', {
    page_id: ['当前图页标识', '用于核对桌面当前页。原生网表可能包含同一原理图的其他页。'],
    designator: ['网表位号', '仅在 components 或 pins 视图按完整位号筛选。'],
    net: ['网表网络名', '仅在 nets 或 pins 视图按原生网表的完整网络名筛选。']
  });
  add('schematic.index',{
    schematic_id:['父原理图标识','取 project.documents 中活动图页所属的原理图 ID。'],
    target_page_id:['只查这张图页','选填同一父图内的图页 ID。其他页记为未请求，编辑器不会切换标签。'],
    view:['查询内容','先看 summary 或 pages 的逐页覆盖情况。parts、pins 补查器件详情，nets、wires、markers 分开显示名称、线组和标记。'],
    designator:['精确位号','仅查器件或引脚时可用。多个分部可能对应同一位号。'],
    component_id:['器件原语标识','仅查器件或引脚时可用。图页之间可能重号。'],
    pin_number:['引脚编号','仅用于 pins。按字符串精确匹配，保留前导零。'],
    net:['网络名','用于网络、线组或标记。名称相同不代表跨页已经电气连通。'],
    expected_snapshot:['上次索引摘要','续查传入原 snapshot_id。切换视图或筛选条件后从头查询。']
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
  add('schematic.substitution_batch', {
    targets:['待替换器件','按检查顺序列出 2 至 24 个普通器件的原语 id 和确切位号 designator，不重复。所有目标必须在同一活动图页。'],
    expected_part:['目标料号','一个系统库候选的完整大写商城料号。所有器件均与这一个候选对照。'],
    expected_revision:['指定图页修订','可选，填上一次读取的图页摘要。修订已变化时停止。']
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
    rule_type:['规则类型','仅 rules，使用源规则类型标识。'],
    rule_name:['规则名称','仅 rules，按规则或选择器的精确名称筛选。'],
    id: ['PCB 原语标识', '按板框、元件、焊盘、走线、圆弧、过孔、覆铜或文字的完整原语标识筛选。'],
    layer: ['桌面板层编号', '按编辑器原生层编号筛选板层、元件、焊盘、走线、圆弧、覆铜或文字。'],
    designator: ['元件位号', '按完整位号筛选元件、位号、元件外框、网表或焊盘关联。'],
    component_id: ['封装实例标识', '用于焊盘、焊盘关联或位号。只查看指定封装实例。'],
    net: ['PCB 网络名', 'net_objects 必填已有的具名网络。其他视图按网络精确筛选，查空网名时在 JSON 中填空字符串。']
  });
  add('pcb.assembly_compare',{
    view:['核对结果','items 逐位号列出差异与原因。summary 只看全表统计。'],
    bom_csv:['已有物料表 CSV','选填本机原生物料 CSV 的绝对路径，与 bom_xlsx 二选一。单份上限 3 MiB。两项都留空时从当前 PCB 读取原生 CSV。'],
    bom_xlsx:['已有物料表 XLSX','选填桌面导出的 .xlsx 绝对路径，与 bom_csv 互斥。每份上限 3 MiB，限一个可见工作表、首行表头，不支持公式。'],
    placement_csv:['已有贴片表 CSV','选填本机毫米贴片 CSV 的绝对路径，与 placement_xlsx 二选一。单份上限 3 MiB。两项都留空时读取当前 PCB 原生 CSV。'],
    placement_xlsx:['已有贴片表 XLSX','选填桌面导出的毫米贴片坐标 .xlsx 绝对路径，与 placement_csv 互斥。单份上限 3 MiB，仅一个可见工作表、首行为表头，不能含公式。'],
    status:['按主状态筛选','可选一致、缺失、重复、面冲突、已排除或证据不足。其他问题保留在每一行的原因中。'],
    designator:['精确位号','仅在 items 视图生效。大小写须与板上和表格中的记录一致。'],
    expected_snapshot:['本次对账摘要','续查传入上次 snapshot_id，板源、资料或筛选有变化时从头查询。']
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
  add('parts.inspect schematic.substitution schematic.substitution_batch', {
    device_id: ['系统库器件标识', '使用系统器件搜索返回的 device_id，料号另填。'],
    sub_part: ['符号单元名称', '使用器件详情列出的精确单元名。多单元器件需指定单元才能核对引脚。']
  });
  add('parts.inspect', {
    expected_part: ['核对料号', '可填写器件搜索得到的完整立创商城料号。与指定器件不符时拒绝读取。']
  });
  add('schematic.export schematic.report pcb.export', {
    output: ['新导出文件', '提供带匹配扩展名的本机绝对文件路径。父目录须已存在，不覆盖已有文件。']
  });
  add('schematic.export', {
    format: ['导出格式', 'PNG、SVG 或 PDF 导出图纸。物料 CSV、XLSX 与网表 JSON 使用原理图上下文。原文最多 10 MiB，超过 5 MiB 须能无损压缩至 CLI 回包范围。'],
    scope:['请求范围','PNG 与 SVG 留空使用宿主默认范围。PDF 默认当前页。物料和网表不能限定单页。'],
    schematic_id:['原理图标识','如提供，须与当前页的上级原理图一致。']
  });
  add('pcb.export', {
    format: ['导出内容', '当前视口 PNG、PCB 物料表或测试点清单（CSV、XLSX）、贴片坐标 CSV 或 XLSX、Gerber ZIP、装配 STEP 或原生 PADS 网表（pads_netlist_asc）。Gerber 和贴片坐标请求毫米，测试点未指定单位。工作簿只核对结构。导出不代表制造检查通过。'],
    output: ['新导出文件', '提供匹配扩展名的本机绝对路径，父目录须存在，不覆盖已有文件。PCB 物料、测试点和贴片坐标分别选用 .csv 或 .xlsx。装配用 .step，可能加载关联模型，需另查模型覆盖和位置。PADS 网表用 .asc，按 UTF-8 写入。原文上限为 STEP 32 MiB、其余 10 MiB。超过 5 MiB 须能在内存中无损压缩至 CLI 回包范围。']
  });
  add('pcb.export', {
    output: ['PCB 物料工作簿', '在已有目录中指定新 .xlsx 文件的本机绝对路径。仅核对工作簿结构，未逐格核实物料或器件覆盖。']
  }, 'bom_xlsx');
  add('pcb.export', {
    output: ['PCB 测试点清单', '在已有目录中指定新 .csv 文件的本机绝对路径。保留原生文件编码，仅表头也可导出，不能据此判断是否设置了测试点。另查坐标单位、原点和测试点覆盖。']
  }, 'test_point_csv');
  add('pcb.export', {
    output: ['PCB 测试点工作簿', '在已有目录中指定新 .xlsx 文件的本机绝对路径。只核对工作簿结构，测试点内容、单位和原点须另行核对。']
  }, 'test_point_xlsx');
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
  add('review.drc_capture',{
    page_id:['当前图页标识','与 PCB 标识二选一。原生检查面向整份当前原理图，前后只核对活动页源码。'],
    pcb_id:['当前 PCB 标识','与图页标识二选一。本次检查将刷新原生 PCB 检查缓存。'],
    output:['新留档文件','本机现有目录内的新 .json 绝对路径。文件包含对象标识与规则信息，请妥善保管。']
  });
  add('review.drc_compare',{
    current:['本次留档','提供本机 JSON 路径 path 和独立保存的 sha256。'],
    previous:['上次留档','可选。提供同一工程和检查范围的 path 与 sha256。'],
    rule:['原生规则','按完整规则名匹配。'],object_id:['对象标识','按完整原生标识筛选。'],
    net:['网络名称','精确匹配留档记录里的网络。'],status:['状态','observed 单次观察，appeared 新出现，persisted 仍有，disappeared 本次未见，unknown 证据不足。'],
    expected_snapshot:['对照摘要','续页使用上次结果中的 snapshot_id，保持文件与条件不变。']
  });
  add('board.capture_schematic',{
    check_project_footprints:['复查工程库封装定义','可选。单页器件清单核实后按封装 UUID 读取当前工程库。变更清单及整板复查沿用此选项，不读外库，不比较已放实例的几何。']
  });
  add('board.eco_review',{
    baseline_id:['整板基线','首次留空以记录整板证据。之后使用同一基线编号重新读取。'],
    expected_snapshot:['复核快照','翻页时填入本次复核的 snapshot_id。开始新一轮复查时留空。']
  });
  add('board.eco_preview',{
    expected_pcb_revision:['变更清单的板面修订','改网必填，改号可选。取同一份 board.compare_netlist 清单的 pcb_revision。pcb.inspect 的 revision 用于文档核对，两者不可混用。'],
    change:['单项工程变更','使用变更清单中已核实的一个位号候选或单焊盘改网候选。'],
    'change.kind':['操作','rename_designator 修改位号，reassign_pad_net 更改通过接触检查的焊盘的已有网络分配。'],
    'change.unique_id':['器件唯一标识','取自变更清单的器件 Unique ID，须能在双方唯一对应。'],
    'change.designator':['器件位号','改网时填写两侧相同的精确位号。'],
    'change.number':['原始脚号','按原始字符串填写，保留前导零，须唯一对应到一个器件焊盘。'],
    'change.from':['PCB 当前值','改号填当前位号，改网填焊盘当前非空网名。'],
    'change.to':['原理图目标值','改号填尚未占用的位号，改网填已存在且另有已核实焊盘的目标网名。'],
    save:['显式保存','此操作只能填 false 或留空。']
  });
  add('board.import_preview',{
    baseline_id:['整板基线','填原 board.eco_review 建立的基线编号。'],
    expected_snapshot:['基线快照','来自基线创建时返回的 snapshot_id。'],
    schematic_recheck_capture_id:['再采集标识','在建立基线之后，回到相同原理图和图页重新采集，填入新的 capture_id。']
  });
  add('board.compare_netlist',{
    view:['对照视图','findings 只看发现，components 与 terminals 分看器件和端子，all 查看全部，changes 整理为只读变更清单。'],
    change_category:['变更类别','仅 changes 可用。candidate 查待复核候选，ambiguous 查歧义，unknown 查证据不足。省略则列出这三类。'],
    change_status:['精确变更状态','仅 changes 可用。填完整的 status，例如 reference_change_candidate 为逐件位号候选，footprint_namespace_differs 为跨库封装待核。与其他条件取交集。']
  });
  add('board.capture_schematic board.compare_netlist board.eco_review board.import_preview board.eco_preview',{
    board_id:['逻辑板标识','原理图与 PCB 的共同上级板标识。请从当前工程目录核对。'],
    page_id:['当前图页标识','选择该逻辑板下的原理图页。'],
    schematic_id:['所属原理图标识','须与活动页的上级原理图一致。'],
    pcb_id:['活动 PCB 标识','切换到同一工程的目标 PCB 后再读取。'],
    capture_id:['原理图采集标识','使用本窗口 15 分钟内采集的原理图摘要。'],
    designator:['器件位号','按两侧的精确位号查看。'],
    net:['网络名称','按精确网络名筛选端子或观察行。'],
    expected_snapshot:['对照快照','续页时使用原查询的 snapshot_id。']
  });
  add('parts.select',{
    candidates:['候选器件','1～8 个不同的系统器件，每项填写 device_id 和 expected_part。多单元器件还可指定 sub_part。'],
    requirements:['必选条件','至少一项。每项填写 field、op 和字符串 value。规格用 spec 加 key，允许 eq、within、covers、gte、lte。公差属性名填 tolerance_key。'],
    preferences:['偏好条件','与必选条件合计最多 12 项。仅在同一组内按偏好符合数排序，缺少证据不加分。']
  });
  add('parts.link_preview',{
    library_id:['工程库标识','仅填当前工程库的 project。'],
    symbol_id:['现有符号标识','用 parts.asset 核实单分部符号，填写原始 UUID。'],
    symbol_name:['现有符号全名','须与符号标识和清单逐字一致。'],
    footprint_id:['现有封装标识','同一工程库中已核实的封装 UUID。'],
    footprint_name:['现有封装全名','须与封装标识和清单逐字一致。'],
    name:['新器件名称','工程库中没有被其它器件占用的名称，最多 64 个字符。'],
    designator:['位号模板','1 至 8 个大写字母加问号，例如 U?。'],
    supplier_part:['供应商料号','选填已确认的 C 编号，不核实供应商目录。']
  });
  add('parts.place_preview',{
    creation_plan_id:['创建或关联计划号','使用本机已核实的 parts.create_apply 或 parts.link_apply 回执，须在原工程窗口内。'],
    previous_placement_plan_id:['前次放置计划号','选填。再放一个实例时，保留原创建或关联计划号，另填同一器件上次已核实的放置计划号。未定回执不可用。'],
    x:['原点 X（10 mil）','在活动原理图页上定位，支持半格。'],
    y:['原点 Y（10 mil）','在活动原理图页上定位，支持半格。'],
    rotation:['旋转角度（°）','按 90 度的倍数旋转，默认 0。'],
    mirror:['镜像','默认不镜像，请对照引脚坐标。'],
    expected_revision:['预期图页修订','选填，若与当前目标页不同则停止。']
  });
  add('parts.creation_status',{plan_id:['创建或关联计划号','填入本机原创建或关联回执的完整计划号。仅查询，不改变原操作状态。']});
  add('parts.placement_status',{plan_id:['放置计划号','填入本机原放置回执的完整计划号。须有已登记的图元标识。']});
  add('parts.layout',{
    pattern:['排列方式','dual_wrap 双排环绕，dual_pairs 左奇右偶，quad 四边逆时针。顶视图从左列最上方的 1 脚开始。'],
    pins_per_side:['每边脚数','双排 1–64，四边 1–32。总数含中心焊盘不超过 128。'],
    pitch_mm:['同边脚距（mm）','相邻焊盘中心间距。所有毫米尺寸都填正十进制文本，最多六位小数。'],
    gap_x_mm:['左右中心距（mm）','左右两列焊盘中心线之间的距离。'],
    gap_y_mm:['上下中心距（mm）','仅 quad 必填。双排留空。'],
    pad_length_mm:['焊盘长度（mm）','左右两列沿 X，上下两行沿 Y。'],
    pad_width_mm:['焊盘宽度（mm）','同边沿脚距方向的尺寸。'],
    ep_width_mm:['中心焊盘宽 X（mm）','选填，独立 EP 须同时填写宽和高。'],
    ep_height_mm:['中心焊盘高 Y（mm）','与 EP 宽度一同填写或一同留空。']
  });
  add('parts.create_preview',{
    continue_plan_id:['续建所依据的计划号','首次创建请留空。中断后先核对操作记录与原工程库。保留原始参数，填入最近一次可核对的中断计划号。'],
    library_id:['工程库标识','从当前工程的库列表取得 project，仅接受这一工程库。'],
    name:['器件名称','作为新器件、符号和封装的名称。三类资产中都不能重名。'],
    designator:['位号模板','1 至 8 个大写字母加问号，例如 U?。'],
    supplier_part:['供应商料号','可省略，只填已明确的 C 编号。不会核实供应商目录。'],
    body_width:['符号宽（10 mil）','以原点为中心，宽度为 2 至 10000 的偶数。'],
    body_height:['符号高（10 mil）','以原点为中心，高度为 2 至 10000 的偶数。'],
    pin_length:['引脚长度（10 mil）','两侧相同，取 1 至 10000 的整数。'],
    terminals:['引脚与焊盘','按编号一一对应，1 至 128 对。引脚纵坐标用 10 mil，顶层矩形贴片焊盘中心与尺寸用 mil，支持 0.001 mil 网格。双列脚距换算只更新焊盘 Y，带入前请核对宽高。']
  });
  add('parts.binding',{
    scope:['核对范围','默认 project_assets 严格核对库归属。若工程库为 project，可选 project_geometry 两次读取当前工程几何，另列元数据差异，不证明实际绑定。'],
    library_id:['当前工程库标识','取自 parts.libraries 的 project 条目。符号和封装都必须属于这个库。'],
    symbol_id:['元件符号标识','工程库的符号 UUID。仅支持普通元件符号。'],
    footprint_id:['封装标识','同一工程库的封装 UUID。'],
    sub_parts:['全部单元','多单元符号必填，列出 parts.asset 返回的所有单元名，最多 32 个，不重复。'],
    expected_mapping_sha256:['编号映射摘要','可选。续页时输入上次的 mapping_sha256，证据变化后请从头核对。']
  });
  add('parts.compare',{
    left:['左侧候选','指定系统库 device_id、expected_part 和可选 sub_part。'],
    right:['右侧候选','指定另一个器件或同器件的另一明确单元。'],
    'left.device_id':['左侧器件标识','使用系统器件搜索结果的 device_id。'],
    'right.device_id':['右侧器件标识','使用系统器件搜索结果的 device_id。'],
    'left.expected_part':['左侧料号','填写 C 开头的完整料号。'],
    'right.expected_part':['右侧料号','填写 C 开头的完整料号。'],
    'left.sub_part':['左侧符号单元','多单元符号应填写实际单元名称。'],
    'right.sub_part':['右侧符号单元','多单元符号应填写实际单元名称。'],
    attributes:['规格清单','最多 12 个不重复的属性名，保留大小写。']
  });
  add('parts.assets parts.asset', {
    library_id:['库标识','从 parts.libraries 的可用库中选择。对象标识只有在同一个库内才有效。'],
    asset_type:['对象类型','device 为器件，symbol 为符号，footprint 为封装，model 只返回模型元数据。']
  });
  add('parts.assets', {
    properties:['系统器件属性','仅系统库器件可用，与关键词二选一。可按名称、型号、供应商编号、值、符号名或封装名检索。'],
    'properties.part_number':['原生型号字段','按宿主 partNumber 查询，核对详情中的制造商型号。'],
    'properties.supplier_id':['供应商编号','精确查询供应商编号，核对候选的料号。'],
    query:['库内关键词','在明确指定的库和对象类型中搜索，本次可能联网。'],
    page:['搜索页码','从 1 开始，沿用原查询、库和对象类型。'],
    page_size:['每页数量','查询到满页时，可以手动请求下一页。']
  });
  add('parts.asset', {
    id:['库对象标识','使用该库内的对象标识。请区分图页图元、料号和库对象。'],
    view:['详情范围','summary 查看元数据。pins 用于符号，pads 用于封装。'],
    sub_part:['符号单元','多单元时按摘要中精确名称选择。仅用于符号引脚查询。']
  });
  add('pcb.route pcb.route_pads', {
    min_foreign_copper_gap_mil:['异网铜最小净距（mil）','可选，填写非负数。逐步核对同层其他网络的当前铜外缘，曲线、焊盘及覆铜按包围范围保守检查。证据不足时停止。仍需原生 DRC。']
  });
  add('pcb.route_bundle',{
    lanes:['同序焊盘对','按横向位置递增或递减排列 3 至 8 对。每项填 net、line_width、焊盘中心 start 和 end（x、y，mil）、start_pad 和 end_pad（component_id、完整 pad_id）。完成前缀按顺序填写 completed_ids。'],
    layer:['共用信号层','填写所有焊盘所在的同一个信号层编号。只生成直线段。'],
    axis:['前进主轴','填 x 或 y，各对焊盘须沿主轴同向前进，另一轴的顺序保持不变。'],
    bend:['折转方式','orthogonal 使用直角折线，diagonal45 使用 45° 斜段。'],
    station_choice:['折转位置','选填。沿前进方向在公共区间取 middle、first_quarter 或 last_quarter。未指定时依次比较三个位置。已有走线须逐段复核原几何。'],
    min_lane_gap_mil:['组内最小铜边净距（mil）','与异网净距取较大值，核对所有线路对。'],
    min_foreign_copper_gap_mil:['异网铜最小净距（mil）','同时核对当前板面已有的异网铜。'],
    min_outline_gap_mil:['板边最小净距（mil）','按直边闭合板框中心线核对。']
  });
  add('pcb.route_pair',{
    lanes:['两条路径','填两个不同的网名和四个实例焊盘。各行给出 net、layer、line_width、start、start_pad、end_pad 和 steps。已核实的图元标识可按顺序填入 completed_ids。'],
    template:['平移模板','同层平移时可以省略 steps 并提供 kind 和两点 ends。direct 为直线，x 先横后竖，y 先竖后横。'],
    length_tuning:['局部 U 型补长','仅用于给定的水平或垂直线段。lane_index、step_index 从 0 开始。side 按前进方向填 left 或 right。max_offset_mil 与 end_margin_mil 分别限制偏移和两端保留长度。'],
    min_pair_gap_mil:['两线铜边最小净距（mil）','另受异网铜最小净距约束，按两者中的较大值核对。'],
    max_length_difference_mil:['平面长度差上限（mil）','按中心线计算，不含孔壁长度。不能据此确认等时延。'],
    min_foreign_copper_gap_mil:['异网铜最小净距（mil）','既用于板上已有铜，也用于两条候选之间。'],
    min_outline_gap_mil:['板边最小净距（mil）','按当前 PCB 的直边板框中心线核对。'],
    parallel_gap_mil:['平行统计间距上限（mil）','选填。仅影响同层同向平行覆盖长度的统计。']
  });
  add('pcb.route_group',{
    pairs:['有序焊盘对','按顺序填 2 至 8 对。每对填写不同的 net、起始层 layer、width_mil，以及 start_pad、end_pad 的 component_id 和 pad_id。默认同层。需要换层的行另填 multilayer，包含 signal_layers、end_layer、via_diameter_mil、via_hole_diameter_mil 和 max_vias。'],
    min_foreign_copper_gap_mil:['异网铜最小净距（mil）','必填非负数。前序候选走线占用所在层，贯穿过孔占用所有层。'],
    min_outline_gap_mil:['板边最小净距（mil）','必填非负数。按单一闭合直边板框中心线检查。']
  });
  add('pcb.route_pads',{
    path:['路径方式','direct 为直线，x 先横后竖，y 先竖后横。diagonal_first 先斜，diagonal_last 后斜，按 0.001 mil 网格生成 45° 拐点。avoid 在同层正交避障，avoid_45 先正交避障再按线宽做 45° 削角并复核全程，avoid_layers 允许按 multilayer 指定的信号层与贯穿孔搜索。避障时须填写异网铜净距。'],
    multilayer:['换层与贯穿孔','仅 avoid_layers 必填。指定 signal_layers、end_layer、via_diameter_mil、via_hole_diameter_mil、max_vias。请按实际板层和工艺填写。'],
    'multilayer.signal_layers':['允许走线的信号层','填 2 至 4 个不重复、已启用且未锁定的信号层编号，含两个焊盘所在层。例如双面板可选 [1,2]。'],
    'multilayer.end_layer':['终点焊盘所在层','填写该器件实例焊盘实际所在的信号层。允许与起始层相同。'],
    'multilayer.via_diameter_mil':['贯穿孔外径（mil）','填写过孔铜盘外径，须大于钻孔直径。'],
    'multilayer.via_hole_diameter_mil':['贯穿孔孔径（mil）','填写正数钻孔直径，小于过孔铜盘外径。'],
    'multilayer.max_vias':['最多使用的贯穿过孔数','允许 1 至 4 个。同层端点需要绕到其他层再返回时通常至少需要 2 个，候选也可以采用零孔。'],
    min_foreign_copper_gap_mil:['异网铜最小净距（mil）','avoid、avoid_45 和 avoid_layers 必填，其余可选。走线核对同层异网铜，贯穿过孔核对跨层铜。附近铜无法核实，或低于要求时不交接。仍需原生 DRC。'],
    layer:['起始铜层','填写起点实例焊盘所在的信号层编号。终点位于不同层时请选择 avoid_layers，并明确填写 multilayer.end_layer。'],
    net:['网络','两个焊盘必须属于同一具名网络。'],
    width_mil:['线宽（mil）','每段共用此正数线宽。'],
    min_outline_gap_mil:['板边最小间距（mil）','可选。要求铜边到已识别直边板框中心线达到指定净距。'],
    'start_pad.component_id':['起点器件标识','使用 pcb.inspect 的 pad_links 视图中已核实的父器件。'],
    'start_pad.pad_id':['起点焊盘标识','使用实例焊盘完整 ID。'],
    'end_pad.component_id':['终点器件标识','使用同板目标焊盘的父器件。'],
    'end_pad.pad_id':['终点焊盘标识','使用目标实例焊盘完整 ID。']
  });
  add('pcb.route', {
    expected_revision:['预期板面修订','保留试排返回的原始修订。板面改变后重新读取来源，再按实物编号核对已完成的线段。'],
    start:['路径起点','起点用 {"x":10,"y":20}，单位 mil。'],
    'start.x':['起点 X 坐标','板级绝对坐标，单位 mil。'],
    'start.y':['起点 Y 坐标','板级绝对坐标，单位 mil。'],
    layer:['起始铜层','1 为顶层，2 为底层，15～44 为内层。必须是启用的信号层。'],
    net:['指定网络','已有网络的完整名称。'],line_width:['线宽','所有直线段的线宽，单位为 mil。'],
    steps:['有序路径','输入 1～32 步。例如 [{"kind":"track","to":{"x":100,"y":20}},{"kind":"via","to_layer":2,"hole_diameter":10,"diameter":22}]。'],
    min_outline_gap_mil:['到板边的最小距离','可选。检查走线和过孔外缘至闭合直边板框中心线的距离，单位 mil。'],
    start_pad:['起点焊盘','可选。填 pad_id，器件焊盘另填 component_id。起点需要与焊盘中心、铜层和网络相符。'],
    end_pad:['终点焊盘','可选。提供目标焊盘及其所属器件的原语标识，并核对终点位置和网络。'],
    'start_pad.pad_id':['起点焊盘标识','查当前板 pad_links 的精确焊盘标识。'],
    'start_pad.component_id':['起点器件标识','独立焊盘省略此项，器件焊盘必填。'],
    'end_pad.pad_id':['终点焊盘标识','查当前板 pad_links 的精确焊盘标识。'],
    'end_pad.component_id':['终点器件标识','独立焊盘省略此项，器件焊盘必填。'],
    completed_ids:['已核实的原语标识','连续前几步的标识数组。仅在核对后手动提供，或从刚才的成功回执带回。']
  });
  add('pcb.placement', {
    fixed_components:['固定器件姿态','逐项填写 id、at、layer 和 rotation。后续各步都重新核对，任何元件改变位置、板面或角度时请重新规划。'],
    forbidden_rects:['禁放矩形','每项填 min、max 两个 {x,y} 点，绝对坐标，单位 mil。目标包络不能接触矩形边缘。'],
    moves:['摆件顺序','1～64 颗器件，按顺序提供 id、designator、from 和 to。两处均要 at（x、y，单位 mil）和 rotation（绝对角度），from 另需 layer。'],
    min_component_gap_mil:['器件最小净距','可选。按平面投影比较实例外接框，含异面器件。给定后必须证实净距。'],
    min_outline_gap_mil:['板边最小净距','可选。比较器件外接框和可确认的矩形板边中心线，不含刀径。']
  });
  add('pcb.arrange',{
    component_ids:['器件标识清单','按摆放顺序输入 1～64 个实例 ID。保留方向和板面。'],
    fixed_ids:['固定器件','选填至多 32 个固定实例 ID。与待摆放清单不得重复，后续移动都核对原位姿态。'],
    layout:['排布方式','align 沿指定轴对齐，distribute 在起终坐标之间等距分布，grid 从原点按行试放，最多 4096 格。单位 mil。'],
    forbidden_rects:['禁放矩形','绝对坐标，单位 mil。每项填 min、max 两个 {x,y} 点。接触边界也会阻止试放。'],
    min_component_gap_mil:['器件最小净距','平面包络间隔，单位 mil。默认 0，仍不允许重叠。'],
    min_outline_gap_mil:['板边最小净距','外框到可核实矩形板边的最小距离，单位 mil。默认 0。']
  });
  add('schematic.preview', {
    'change.edit.wire_id':['关联导线','从网络标记读取同一图页的明确端点记录，核对网名与导线。'],
    'change.edit.pin':['延伸终点引脚','指定 component_id 和 pin_id 才会连接器件。省略时延伸至悬空点。'],
    'change.edit.wires':['与器件一起变更的导线','1～16 条。每条给原导线 id、net 和新路径 points，保留原先引脚连接。'],
    'change.edit.wire_ids':['网络内的导线','按原语标识给出当前页该网所有可改名的导线，不得与已有网络合并。'],
    'change.edit.marker_ids':['同时改名的标记','完整列出需要随导线改名的同网端口或标记 ID。漏列或碰到其他网络时会停止。'],
    'change.edit.mirror':['镜像状态','绝对镜像值。带线移动时省略此项保持当前方向，镜像变更需核对符号投影。'],
    'change.edit.new_net':['新网络名','不可与当前网络、已有网络或端口冲突。'],
    'change.edit.component_id':['器件原语标识','查当前页器件的原语 id，不能用位号代替。'],
    'change.edit.pin_id':['引脚标识','取当前图页指定器件的精确引脚标识。'],
    'change.edit.number':['引脚编号','按字符串填写，与图上编号一致，保留前导零。'],
    'change.edit.marked':['禁连标志','开启为标记禁连，关闭为撤销。不能代替断开导线。']
  });
  add('schematic.preview',{'change.edit.items':['标注清单','每条提供 parent_id、key 和要调整的位置、角度或可见性。坐标 x、y 成对输入。']},'adjust_annotations');
  add('schematic.preview',{'change.edit.items':['批量添加图形','逐条填 shape 和几何，不含既有图元 id。text 需原文，可填 font_size（1～1024）、bold、italic、underline。arc 用 start、reference、end 三个绝对点 [x,y] 定义，单位 10 mil。可能部分完成。']},'add_graphics');
  add('schematic.preview',{
    'change.edit.net':['连接网名','核对整条连接的非空网名。相同名称可能影响其他图页。'],
    'change.edit.from':['起点引脚','提供起点器件 component_id 和字符串脚号 number。'],
    'change.edit.to':['终点引脚','提供终点器件 component_id 和字符串脚号 number。'],
    'change.edit.first_axis':['先走方向','斜向两点选择先横向 x 或先竖向 y。实测引脚和自动折点可在 5 mil 半格。不能与中间点同时使用。'],
    'change.edit.via':['中间拐点','按顺序填入图页上的整数绝对坐标 [x,y]，单位 10 mil。仅填中间点。']
  },'connect_pins');
  add('schematic.preview',{
    'change.edit.id':['主导线标识','单页原理图中连接两个引脚的独立正交导线。'],
    'change.edit.net':['已有网名','必须与这根导线的唯一网名一致。'],
    'change.edit.points':['分支路径','单位为 10 mil。2～16 个绝对坐标点，从线段内部垂直引出，终点落在指定空闲脚上。'],
    'change.edit.pin':['目标引脚','填写器件 component_id 和本实例的 pin_id，两者都必填。'],
    'change.edit.additional_branches':['其他分支','选填，最多 7 条。每条填写 points 和 pin，须在原导线上各自垂直引出，分支间不得相碰。']
  },'branch_wire');
  for(const side of ['from','to']){
    const name=side==='from'?'起点':'终点';
    add('schematic.preview',{
      ['change.edit.'+side+'.component_id']:[name+'器件标识','取当前图页的器件原语 id。'],
      ['change.edit.'+side+'.number']:[name+'脚号','严格使用字符串编号，保留前导零。'],
      ['change.edit.'+side+'.pin_id']:[name+'引脚标识','可选。给定时须与指定器件和脚号一致。']
    },'connect_pins');
  }
  add('schematic.preview',{'change.edit.items':['图形清单','每项带 shape、id 与完整几何。text 可另填 font_size（1～1024）、bold、italic、underline。arc 用 start、reference、end 三个绝对坐标对 [x,y]，不传角度。坐标单位为 10 mil。']},'update_graphics');
  add('schematic.preview',{'change.edit.items':['位号清单','每项提供器件 id、当前位号 from 和同前缀目标位号 to。不能交换或占用已有位号。']},'renumber_parts');
  add('pcb.preview',{
    'change.layer':['目标层','3 为顶层丝印，4 为底层丝印，11 为板框层。只添加单段 Polyline，删除用 graphic_polyline。'],
    'change.sweep_degrees':['有向扫角','单位为度，非零且绝对值小于 360。'],
    'change.line_width':['线宽','单位为 mil。']
  },'add_graphic_line add_graphic_arc');
  add('pcb.preview',{
    expected_revision:['预期板修订','从 PCB 路径或摆件清单带回。预览和执行时都需一致。'],
    'change.placement_limits':['摆件净距要求','按平面投影核对器件外接框和矩形板边。'],
    'change.expected_pose':['原位姿','指定器件原坐标、角度、层和位号。应与当前活动板一致。'],
    'change.route_constraints':['路径约束','从 pcb.route 返回的本步请求原样带入。逐步核对已要求的焊盘、板框和异网铜净距条件。'],
    'change.route_guard':['核对附近铜和焊盘','要求原生对象和源记录能说明邻近物体与接触关系。不代替 DRC。'],
    'change.points':['多边形轮廓','依次给出 3～128 个 {x,y} 顶点，单位 mil。末点不能重复首点。']
  });
  add('pcb.preview', {
    'change.id':['目标板级原语','取当前 PCB 原语 id。核对归属、层和锁定状态。'],
    'change.net':['现有网络名','须与原语当前网络一致。无网走线和过孔使用空字符串。'],
    'change.layer':['当前铜层','指定目标原语所在铜层，不会移动到另一层。']
  },'modify_track modify_via rebuild_pour');
  add('pcb.preview',{
    'change.component_id':['所属器件','精确的已放器件原语 id。'],
    'change.designator':['当前位号','按位号查询结果精确匹配。仅移动标注位置。'],
    'change.id':['位号属性标识','读取 PCB 的 designators 视图，取可见位号的属性 id。']
  },'move_designator');
  add('schematic.connections', {
    connections:['独立接线清单','按顺序填写 1～16 项，每项含 from、to 和唯一新网名 net。两端均要 component_id、实例内 pin_id、原样脚号 number（字符串）。斜向选 first_axis 为 x 或 y，或填最多 14 个整数绝对折点 via，二者互斥。单位 10 mil。实测引脚和自动折点允许半格。'],
    completed_ids:['已核实的导线原语','按序填写从第 0 项开始、连续完成的导线原语 ID 数组。首次填 []。中断后先核对现场和回执，避免把相似导线归为已完成。']
  });
  add('schematic.module', {
    repeat:['重复放置','仅重复器件组时填写，例如 {"count":3,"step":[100,0]}。总数含第一组，最多 64 个器件。不同时布线。'],
    'repeat.count':['总组数','包含初始组，2 到 16 组。别名从第二组起依次追加 @2、@3。'],
    'repeat.step':['组间位移','连续两组的 [dx,dy]，至少一个非零，单位为 10 mil。'],
    origin: ['模块原点', '当前图页上的绝对坐标 [x, y]，单位 10 mil。器件和拐点使用相对坐标。'],
    parts: ['器件清单', '按放置顺序填写 alias、device_id、expected_part、at。别名和位置各自唯一。多单元器件须填写 sub_part。'],
    wires: ['两脚连线', '用 from 和 to 指定 alias 与 pin_number。编号按字符串填写，保留前导零。via 为相对原点的直角拐点，最多 14 个。'],
    placements: ['已放器件', '从首件开始依次填写 alias 和本页的 primitive_id。结果不明时先核实回执及图页。'],
    wire_ids: ['已接导线', '全部器件核对后才可填写。按连线顺序提供图页上的导线原语 ID。'],
    save: ['执行本步时保存图页', '本次仅读取。确认执行本步时将一并保存整个图页的待保存修改。']
  });
  add('schematic.preview', {
    expected_revision:['原理图页预期修订','来自 schematic.page 的 revision。源内容改变时，请重新读取图页并复核。']
  });
  add('schematic.preview pcb.preview', {
    change: ['单项变更', '可先选定操作以展开字段，或按参数结构填写一项带 kind 的 JSON 对象。'],
    save: ['执行时保存整个文档', '预览不保存。执行时选择保存会一并保存文档中已有的待保存修改。']
  });
  add('schematic.preview', {
    save: ['执行时必须保存', '此操作要求选择“是”。执行会保存整个图页，包括已有待保存修改。']
  }, 'replace_part replace_parts save_document');
  add('schematic.preview', {
    'change.id': ['图页组件标识', '填写当前图页上普通组件的原语 id，注意区分系统库器件标识。']
  }, 'replace_part update_part remove_part');
  add('schematic.preview', {
    'change.id': ['文字原语标识', '填写当前图页 texts 视图中的原语 id。']
  }, 'replace_text remove_text');
  add('schematic.preview', {
    'change.sub_part': ['放置单元名称', '多单元器件需核对符号单元列表并填写准确单元名。'],
    'change.library_id': ['工程库标识（可选）', '省略使用系统库。指定时仅接受 parts.libraries 返回的当前工程库标识，器件、符号、封装须能核实同库归属。']
  }, 'add_part');
  add('schematic.preview', {
    'change.designator': ['新位号', '填写要赋给该组件的位号。省略此项则保留原位号。'],
    'change.properties': ['其他属性', '按 JSON 对象填写，属性值使用字符串。位号等有专门字段的属性请分开填写。'],
    'change.bom': ['纳入物料清单', '设置此组件是否参与物料清单。省略则保留现有设置。'],
    'change.pcb': ['参与 PCB 转换', '设置此组件是否转入 PCB。省略则保留现有设置。']
  }, 'update_part');
  add('schematic.preview', {
    'change.expected_part': ['候选料号', '须与候选器件一致，使用大写 C 加数字。']
  }, 'add_part replace_part replace_parts');
  add('schematic.preview', {
    'change.device_id': ['候选器件标识', '使用系统器件搜索返回的 device_id。']
  }, 'replace_part replace_parts');
  add('schematic.preview', {
    'change.device_id': ['候选器件标识', '系统库填写 parts.search 返回的 device_id。放置工程库器件需同时填写 library_id，并使用该库 parts.asset 里的器件 id。']
  }, 'add_part');
  add('schematic.preview', {
    'change.targets':['换料清单','同一图页 2～6 项，按执行顺序填写 id、designator 与 current_part。每项都须与现有器件相符。所有目标使用同一候选，出错后请按回执逐件复核。']
  }, 'replace_parts');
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
  add('schematic.preview',{
    'change.edit.id':['独立圆弧 ID','从活动图页的 graphics 结果选取 type 为 arc 的原语。锁定、分组或从属图形不可删除。']
  },'remove_arc');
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
    'change.edit.net': ['标志网名', '使用导线已有的明确网名。'],
    'change.edit.wire_id': ['连接导线标识', '填写要核对的独立导线原语 id。']
  }, 'add_net_flag remove_net_flag');
  add('schematic.preview', {
    'change.edit.identification': ['标志样式', 'Power 电源，Ground 地，AnalogGround 模拟地，ProtectGround 保护地。'],
    'change.edit.rotation': ['旋转角度', '单位为度。'],
    'change.edit.mirror': ['镜像', '控制标志的镜像方向。']
  }, 'add_net_flag');
  add('schematic.preview', {
    'change.edit.id': ['标志标识', '填写标志本身的原语 id，另填接触它的导线 id。']
  }, 'remove_net_flag');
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
    'change.primitive': ['待移除原语类别', '须与指定标识的实际板级原语类别一致。仅限未锁定的对象。移除无网络的非金属化孔焊盘、直线走线或贯通过孔时，编辑器可能一并移除不再使用的空网络及默认规则选择器。删除某网络上的最后一个过孔时也请核对具名网络清理提示。'],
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
  }, 'add_track');
  add('pcb.preview', {
    'change.net': ['覆铜网络名', '须为已有的具名网络。本操作只添加区域定义，不重新铺铜。']
  }, 'add_pour_rect');
  add('pcb.preview', {
    'change.line_width': ['线宽', '填正数，单位为 mil。']
  }, 'add_track add_text add_outline_rect add_outline_polygon');
  add('pcb.preview', {
    'change.net': ['过孔网络名', '通常填写已有网络。未分配时用空字符串，编辑器可能初始化空网络及默认规则选择器。仅启用建网选项时填写尚不存在的精确网名。'],
    'change.create_named_net': ['同时创建新网络', '默认关闭。只用于独立贯通过孔。必须提供尚不存在的网名，不与布线保护或端点约束合用。'],
    'change.route_transition': ['走线换层', '由路线预检携带，仅用于受保护的具名网络过孔。预览和应用均会复核两个信号层，过孔仍为贯穿孔。'],
    'change.route_transition.from_layer': ['换层前信号层', '走线到达过孔时的层号，须启用且未锁定。'],
    'change.route_transition.to_layer': ['换层后信号层', '走线从过孔离开的层号，须与来向不同、启用且未锁定。'],
    'change.hole_diameter': ['孔径', '单位为 mil，须为正数并小于过孔外径。'],
    'change.diameter': ['过孔外径', '单位为 mil，须大于孔径。']
  }, 'add_via');
  add('pcb.preview', {
    'change.number': ['焊盘编号', '填写非空编号。此操作新增带非金属化圆孔的无网络多层焊盘。编辑器可能初始化空网络及默认规则选择器。'],
    'change.hole_diameter': ['非金属化孔径', '单位为 mil，须为正数且不超过焊盘直径。'],
    'change.pad_diameter': ['圆形焊盘直径', '单位为 mil，须大于或等于孔径。']
  }, 'add_npth_pad');
  add('pcb.preview', {
    'change.id': ['独立孔焊盘标识', '须为未锁定、圆焊盘圆孔且无网络的独立非镀通孔。'],
    'change.hole_diameter': ['目标孔径', '单位为 mil。保留焊盘外径，孔径不可大于外径。']
  }, 'modify_npth_pad');
  add('pcb.preview', {
    'change.points': ['板框顶点', '按顺序填写 3 至 128 个 {x, y}。单位为 mil，末尾不重复首点，边不得相交。']
  }, 'add_outline_polygon');
  add('pcb.preview', {
    'change.rotation': ['目标角度', '单位为度。填大于等于 0 且小于 360 的数。']
  }, 'move_component add_text');
  for (const axis of ['x', 'y']) {
    const a = axis.toUpperCase();
    add('schematic.preview', { ['change.' + axis]: [a + ' 坐标', '图页坐标，单位为 10 mil。'] }, 'add_part add_text');
    add('schematic.preview', { ['change.' + axis]: ['目标 ' + a + ' 坐标', '移动时 X 和 Y 须一起填写，单位为 10 mil。'] }, 'update_part');
    for (const [kind, point] of [['add_rectangle', '左上角'], ['add_circle', '圆心'], ['add_net_port', '端口'], ['add_net_flag', '标志']]) {
      add('schematic.preview', { ['change.edit.' + axis]: [point + ' ' + a + ' 坐标', '填整数，单位为 10 mil。'] }, kind);
    }
    add('pcb.preview', { ['change.at.' + axis]: ['目标 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。'] }, 'add_text add_npth_pad modify_npth_pad add_via move_component');
    add('pcb.preview', {
      ['change.start.' + axis]: ['起点 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。'],
      ['change.end.' + axis]: ['终点 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。起点和终点须不同。']
    }, 'add_track modify_track add_graphic_line add_graphic_arc');
    add('pcb.preview', {
      ['change.rect.min.' + axis]: ['最小 ' + a + ' 坐标', 'PCB 绝对坐标，单位为 mil。'],
      ['change.rect.max.' + axis]: ['最大 ' + a + ' 坐标', '单位为 mil。须大于同一轴的最小坐标。']
    }, 'add_outline_rect add_pour_rect resize_outline_rect');
  }

  // 文件渠道。区分入口、源文档、导出文件、新工程目录与副本目录。
  add(fileTools + ' file.preview file.wiring_preview file.board_preview file.batch_preview file.board_batch_preview file.export file.manifest', {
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
    expected_source_sha256:['原工程摘要','可选。填写上次对照的 before.sha256，原目录变化时停止。'],
    expected_other_sha256:['对照工程摘要','可选。填写上次对照的 after.sha256，对照目录变化时停止。'],
    view: ['比较范围', 'revisions 查看图页和板级字段的前后值，records 比较有效记录，files 比较实际文件，conflicts 单列冲突。汇总不受筛选影响。'],
    record_type: ['比较的记录类型', '仅限 records、revisions 和 conflicts 视图，按完整记录类型筛选，例如 COMPONENT 或 ATTR。']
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
  add('file.manifest file.verify file.requirements',{
    expected_source_sha256:['预期工程摘要','可选。填写所读工程的 SHA-256。核对副本续页时使用上次返回的 actual_sha256。']
  });
  add('file.manifest',{
    output:['交付清单','工程目录外的新 .json 文件绝对路径，父目录须已存在。']
  });
  add('file.verify',{
    manifest_path:['原始交付清单','选择 file.manifest 输出的 JSON 文件，填写绝对路径。'],
    manifest_sha256:['原始清单摘要','独立保存的 manifest_sha256，64 位小写十六进制。'],
    view:['文件范围','differences 只查差异，files 列出全部已识别文件。']
  });
  add('file.requirements',{
    checks:['核对清单','填写 1～100 项 JSON 数组。每项列出 document_id、designator。material 可指定 supplier_part 等字段，pin 须指定 pin_number 和 net 或 unconnected 为 true。']
  });
  add('file.export', {
    format: ['文件导出格式', 'materials_csv 导出组件明细，未判定是否纳入物料清单。connections_json 导出各页独立的端点证据。'],
    scope: ['导出范围', 'project 跳过已删除、状态未定和冲突图页。page 只导出指定图页。至少需要一个符合条件的图页。'],
    document_id: ['导出图页标识', '仅选择 page 时必填，使用有效的 SCH_PAGE 文档 UUID。选择 project 时省略。'],
    output: ['新导出文件', '在源工程目录外指定新的 .csv 或 .json 绝对文件路径，父目录须已存在。']
  });
  add('file.board_batch_preview',{
    expected_source_sha256:['预期源摘要','可提供 file.board 的 project.sha256。预览和写出时均须匹配。'],
    changes:['板级变更清单','填写 1～32 项，每项含 document_id、record_id、change。按原工程填写 line_width、via_size 或 silk_text 的原值和新值。尺寸单位为 mil。']
  });
  add('file.batch_preview',{
    expected_source_sha256:['预期源摘要','可提供 file.inspect 返回的 project.sha256，预览与执行时均需一致。'],
    changes:['多页变更清单','按原工程身份逐项填写 1～32 个对象。kind 可为 edit、wiring、rename_page 或 reorder_pages。改名需指定图页 document_id、old_title 和 new_title。不可重复修改同一目标或引用前一步新建的记录。']
  });
  add('file.preview file.wiring_preview file.board_preview file.batch_preview file.board_batch_preview', {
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
