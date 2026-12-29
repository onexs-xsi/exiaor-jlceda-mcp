(() => {
  'use strict';
  const structure = typeof window==='undefined' ? require('./outcomes.js').structureEvidence : window.structureEvidence;
  const libraryCreate=typeof window==='undefined'?require('./library_create.js'):window.libraryCreate;
  const nativeEco=typeof window==='undefined'?require('./board_eco_native.js'):window.nativeEco;
  const boardEco=typeof window==='undefined'?require('./board_eco.js'):window.boardEco;
  const libraryPlace=typeof window==='undefined'?require('./library_place.js'):window.libraryPlace;
  const libraryLink=typeof window==='undefined'?require('./library_link.js'):window.libraryLink;
  const pageSave = typeof window==='undefined' ? require('./save_pages.js') : window.savePages;
  const interrupted = typeof window==='undefined' ? require('./outcomes.js').interruptedReplacements : window.interruptedReplacements;

  // 文字只用于展示。执行入口、参数结构和操作类型以服务返回为准。
  const titles = {
    'plugin.project':'核对插件连接的工程','plugin.documents':'读取插件工程的图纸目录',
    'plugin.overview':'读取图纸概况','plugin.search':'检索工程器件与图元','plugin.assess':'评估工程字段完整性',
    'plugin.bom':'按图汇总器件','plugin.nets':'按图汇总网络名称','plugin.compare':'跨图核对位号与封装',
    'pcb.route_bundle':'总线路径试排',
    'pcb.route_pair':'核对双线长度与间距', 'pcb.route_group':'多网络路径试排', 'pcb.route_pads':'按焊盘生成走线草稿', 'pcb.route':'核对手动布线路径', 'pcb.placement':'核对摆件清单',
    'pcb.arrange':'对齐、等距或矩阵摆件',
    'board.capture_schematic':'采集原理图网表摘要',
    'board.eco_review':'整板变更复核',
    'board.compare_netlist':'对照原理图与 PCB 网表',
    'board.import_preview':'预检原生整板导入','board.import_apply':'请求原生整板导入',
    'board.eco_preview':'预览 PCB 单项变更','board.eco_apply':'写入 PCB 单项变更',
    'parts.select':'按条件筛选候选器件','parts.binding':'核对符号与封装编号',
    'parts.compare':'比较系统库候选器件',
    'parts.layout':'生成贴片器件端子表',
    'parts.create_preview':'预览自建器件','parts.create_apply':'写入工程库自建器件',
    'parts.creation_status':'复查自建器件',
    'parts.placement_status':'复查放置实例',
    'parts.place_preview':'预览放置自建器件','parts.place_apply':'写入自建器件放置',
    'parts.link_preview':'关联现有符号和封装','parts.link_apply':'写入关联器件',
    'editor.save_scope': '检查保存范围',
    'editor.save': '保存并核对文档',
    'editor.review_pages':'核对关联图页', 'editor.save_pages':'保存并复核关联页',
    'operation.recheck': '对照回执复核现场',
    'editor.windows': '列出同名窗口',
    'editor.viewport':'读取画面或几何预览',
    'editor.map': '读取图面坐标索引','schematic.report':'导出原理图核查报告',
    'editor.tabs': '查看已开标签',
    'editor.navigate': '打开或切换图纸',
    'editor.selection': '查看选中对象与鼠标',
    'editor.view': '选择对象与缩放',
    'parts.libraries': '查工程库与系统库',
    'parts.assets': '在指定库搜索',
    'parts.asset': '查看库对象',
    'parts.instance': '核对图上器件与封装',
    'server.info': '本机服务信息', 'editor.info': '编辑器与工程信息',
    'project.documents': '工程文档目录', 'project.page_preview': '预览图页变更',
    'project.structure_preview':'预览逻辑板与图纸的新建或改名','project.structure_apply':'应用逻辑板与图纸的新建或改名',
    'project.page_apply': '应用图页变更', 'schematic.page': '读取原理图页',
    'schematic.netlist': '原理图网表与物料', 'schematic.drc': '原理图规则检查',
    'schematic.export': '导出原理图资料', 'schematic.preview': '预览原理图编辑',
    'schematic.apply': '应用原理图编辑', 'schematic.audit': '审查导线与引脚',
    'schematic.substitution_batch':'批量换件预检', 'schematic.substitution': '核对器件替换', 'schematic.interfaces': '查看跨页接口',
    'schematic.connections':'预检原理图接线清单',
    'schematic.index':'跨页查找器件、引脚和网络',
    'schematic.module': '逐步预览原理图模块',
    'operation.status': '查询计划状态', 'operation.history': '本机操作历史',
    'operation.cancel': '取消未执行计划', 'parts.search': '搜索系统器件',
    'parts.inspect': '查看系统器件详情', 'pcb.inspect': '读取当前 PCB',
    'review.drc_capture':'保存 DRC 观察','review.drc_compare':'查询与比较 DRC 留档',
    'pcb.drc': 'PCB 规则检查', 'pcb.audit': '审查 PCB 几何',
    'pcb.export': '导出 PCB 资料', 'pcb.preview': '预览 PCB 编辑',
    'pcb.assembly_compare':'核对 PCB、BOM 和贴片表',
    'pcb.apply': '应用 PCB 编辑', 'file.inspect': '查看文件工程',
    'file.records': '查询原语与历史', 'file.review': '审查原理图与物料',
    'file.manifest':'生成交付清单','file.verify':'核对工程与交付清单','file.requirements':'核对物料和引脚要求',
    'file.diff': '比较工程差异', 'file.preview': '预览文字与属性替换',
    'file.board_batch_preview':'预览多板批量修订','file.board_batch_apply':'写出多板修订副本',
    'file.batch_preview':'预览跨页批量修订','file.batch_apply':'写出批量修订副本',
    'file.apply': '写出替换副本', 'file.create_preview': '预览新建工程',
    'file.create': '新建文件工程', 'file.library': '查看内嵌器件库',
    'file.design_preview': '预览自定义器件工程', 'file.design': '生成自定义器件工程',
    'file.connections': '查看引脚与连接证据', 'file.wiring_preview': '预览导线编辑',
    'file.wiring': '写出导线编辑副本', 'file.board': '查看 PCB 记录',
    'file.export': '导出物料或连接证据', 'file.compare_library': '比较内嵌器件',
    'file.board_preview': '预览 PCB 局部修订', 'file.board_apply': '写出 PCB 修订副本'
  };
  const channels = { cli: '桌面 CLI', plugin:'只读插件', file: '文件工程', local: '本机服务' };
  const destinations = {
    'parts.create_preview':'parts.create_apply',
    'board.import_preview':'board.import_apply',
    'board.eco_preview':'board.eco_apply',
    'parts.place_preview':'parts.place_apply',
    'parts.link_preview':'parts.link_apply',
    'editor.save_scope':'editor.save', 'editor.review_pages':'editor.save_pages',
    'schematic.preview': 'schematic.apply', 'pcb.preview': 'pcb.apply',
    'project.page_preview': 'project.page_apply', 'file.preview': 'file.apply',
    'file.board_batch_preview':'file.board_batch_apply',
    'file.batch_preview':'file.batch_apply',
    'project.structure_preview':'project.structure_apply',
    'file.create_preview': 'file.create', 'file.design_preview': 'file.design',
    'file.wiring_preview': 'file.wiring', 'file.board_preview': 'file.board_apply'
  };
  const operations = {
    viewport_png:'当前视口', bom_csv:'PCB 物料表 CSV', bom_xlsx:'PCB 物料表 XLSX', pick_place_csv:'贴片坐标 CSV', pick_place_xlsx:'贴片坐标 Excel',
    test_point_csv:'PCB 测试点 CSV', test_point_xlsx:'PCB 测试点 XLSX',
    assembly_step:'装配 STEP', gerber_zip:'光绘压缩包', pads_netlist_asc:'PADS 网表', materials_csv:'器件明细', connections_json:'接线证据',
    png:'图纸 PNG', svg:'矢量图纸', pdf:'图纸 PDF', csv:'物料表 CSV', xlsx:'物料表 Excel',
    html:'离线报告', json:'结构化数据',
    add_board:'新建逻辑板',add_schematic:'新建原理图',add_pcb:'新建 PCB',
    rename_board:'重命名逻辑板',rename_schematic:'重命名原理图',rename_pcb:'重命名 PCB',
    branch_wire:'引出导线分支',move_net_marker:'移动网络标记',extend_wire:'延伸导线',
    add_graphic_line:'添加板面直线',add_graphic_arc:'添加板面圆弧',
    reroute_wire: "重走导线",
    set_no_connect: "设置禁连",
    renumber_parts: "批量修改位号",
    modify_text: "修改丝印文字",
    resize_outline_rect: "调整矩形板框",
    activate_tab: '激活标签',
    open_document: '打开文档',
    set_selection: '选中图元',
    clear_selection: '清空选择',
    fit_selection: '缩放到选中对象',
    fit_all: '缩放到全部',
    fit_region: '缩放到区域',
    connect_pins: '按脚号接线', add_graphics:'批量添加图形',
    move_connected_part: '带线移动器件',
    rename_net: '整网改名',
    adjust_annotations: '调整标注',
    update_graphics: '批量修改图形',
    modify_track: '修改走线',
    modify_via: '修改过孔',
    add_pour_polygon: '添加多边形覆铜',
    move_designator: '移动位号',
    rebuild_pour: '重铺覆铜',
    reorder_pages: '调整图页顺序',
    add_text: '添加文字', replace_text: '修改文字', remove_text: '移除文字',
    add_part: '放置器件', update_part: '调整器件', remove_part: '移除器件',
    replace_part: '替换器件', replace_parts: '批量换料', drawing: '图形操作', save_document: '保存文档',
    add_wire: '添加导线', rename_wire: '修改网络名', remove_wire: '移除导线',
    add_net_port: '添加网络端口', remove_net_port: '移除网络端口',
    add_net_flag: '添加电源标志', remove_net_flag: '移除电源标志',
    add_rectangle: '添加矩形', add_circle: '添加圆', add_polygon: '添加多边形',
    remove_rectangle: '移除矩形', remove_circle: '移除圆', remove_arc: '移除圆弧', remove_polygon: '移除多边形',
    add_outline_rect: '添加矩形板框', add_npth_pad: '添加非金属化孔',
    add_outline_polygon: '添加多边形板框', modify_npth_pad: '修改非金属化孔',
    move_component: '移动封装', add_track: '添加走线', add_via: '添加过孔',
    add_pour_rect: '添加矩形覆铜', remove: '移除原语', line_width: '修改线宽',
    via_size: '修改过孔尺寸', silk_text: '修改丝印', add_page: '新建图页',
    rename_designator: '核对单件位号',
    reassign_pad_net: '单焊盘改网',
    rename_page: '重命名图页'
  };
  const labels = {
    asset_type:'库对象类型', library_id:'库标识',repeat:'重复阵列',rule_name:'规则名',rule_type:'规则类型',
    after_save:'保存后操作',confirmed_scope:'确认的保存范围',window_id: '窗口标识', tab_id: '标签标识', expected_revision: '预期标签修订',
    expected_selection: '预期选中集合标识', expected_snapshot: '预期板级快照',
    previous_ids: '上次选中标识', wait_ms: '等候毫秒数', expected_ids: '预期选中标识',
    page_ids: '图页顺序', filters: '筛选条件', ids: '图元标识列表', zoom: '缩放至选中内容',
    project: '工程名称', project_id: '工程标识', page_id: '图页标识', pcb_id: 'PCB 标识',
    schematic_id: '原理图标识', path: '工程路径', other_path: '比较工程路径',
    document_id: '文档标识', session_id:'插件连接标识', record_id: '记录标识', record_type: '记录类型',
    field:'检索字段', exact:'完整匹配', include_matches:'包含匹配项',
    view: '视图', offset: '跳过条数', limit: '返回条数', query: '关键词', kind: '类型',
    request: '预览请求', plan_id: '计划标识', save: '同时保存文档', output: '输出文件',
    output_dir: '新输出目录', change: '变更内容', edit: '编辑内容', format: '格式',
    text: '文字', net: '网络名称', id: '标识', name: '名称', device_id: '器件标识',
    rotation: '旋转角度', mirror: '镜像', old_value: '原值', new_value: '新值',
    layer_id: '图层编号', designator: '位号', attribute_key: '属性名'
  };
  const pretty = value => JSON.stringify(value, null, 2);
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const kindLabel = k => Object.hasOwn(operations, k) ? operations[k] + ' · ' + k : k;
  const title = id => Object.hasOwn(titles, id) ? titles[id] : id;

  function el(tag, style, ...children) {
    const node = document.createElement(tag);
    if (style) node.className = style;
    node.append(...children);
    return node;
  }
  function button(text, fn, style = '') {
    const node = el('button', 'btn ' + style, text);
    node.type = 'button';
    node.addEventListener('click', fn);
    return node;
  }
  function select(name, entries, value) {
    const node = el('select', 'select');
    node.setAttribute('aria-label', name);
    for (const [key, label] of entries) node.add(new Option(label, key));
    node.value = value;
    return node;
  }
  function badge(tool) {
    return tool === 'eda_write' ? el('span', 'tag is-write', '写入') : el('span', 'tag is-read', '读取');
  }
  const createsEmptyNet = c => c.kind === 'add_npth_pad' ||
    (['add_track', 'add_via'].includes(c.kind) && c.net === '');
  const mayClearEmptyNet = c => c.kind === 'remove' &&
    ['npth_pad', 'copper_line', 'through_via'].includes(c.primitive);

  function pcbNotice(c, before) {
    const note = [];
    if (c.kind === 'add_npth_pad') note.push('新增带编号的无网络多层焊盘，含居中的非金属化圆孔。孔径和焊盘直径均以 mil 填写。');
    if (['add_graphic_line','add_graphic_arc'].includes(c.kind)) note.push('以原生 Polyline 新增一段无网络图形，删除用 graphic_polyline。单段不代表封闭板框。');
    if (c.kind==='add_pour_polygon') note.push('创建一个多边形覆铜定义。点序隐式闭合，不会自动重新铺铜。');
    if (c.kind==='rebuild_pour') note.push('仅请求重铺此区域。重铺可能改动派生图元，核对回执后再判断结果。');
    if (c.kind==='modify_track'||c.kind==='modify_via') note.push('保留原网络归属。不会自动避障或修复连通性，变更后请运行 DRC。');
    if (c.kind==='add_outline_polygon') note.push('创建单个闭合直边轮廓。请核对板内间距以及与其他板框或切口的关系。');
    if (c.kind==='modify_npth_pad') note.push('只修改独立、无网络的非金属化孔，保留原焊盘直径和编号。请核对机械间距。');
    if (c.kind==='resize_outline_rect') note.push('仅调整选定矩形原语，核实用途及板内间距后再应用。');
    if (c.kind === 'add_pour_rect') note.push('只在已有具名网络上添加矩形覆铜定义，不重新铺铜。');
    if (c.kind === 'add_via' || (c.kind === 'remove' && c.primitive === 'through_via')) {
      note.push('仅支持普通贯通过孔。顶底信号层必须启用，活动铜层均须未锁定。');
    }
    if (c.kind === 'remove' && c.primitive === 'npth_pad') {
      note.push('移除整个板级非金属化孔焊盘。预览中原生 shape 的单位未经核实。');
      const pad = before?.default_pad_mil;
      if (pad && [pad.width, pad.height].every(n => Number.isFinite(n) && n > 0)) {
        note.push('源记录的默认焊盘宽高为 ' + pad.width + ' × ' + pad.height + ' mil。');
      }
    }
    if (c.kind === 'add_via' && c.create_named_net === true) {
      note.push('将在创建过孔的同时新增网络「'+c.net+'」和默认规则选择器。请核对拼写，删除过孔不保证清除网络。');
    }
    if (c.kind==='remove' && c.primitive==='through_via') {
      if (before?.may_remove_unused_named_net) note.push('当前仅找到这个过孔。编辑器可能同时清理网络「'+before.net+'」及其默认规则选择器。');
      else if(!before)note.push('若它是某具名网络的最后一个对象，编辑器可能同时移除该网络和默认规则选择器。请核对预览。');
    }
    if (c.kind==='remove' && c.primitive==='copper_pour' && before?.derived) {
      note.push('将连同所属生成区一起删除。已观察到子填充 '+before.derived.fill_count+' 个。');
    }
    if (createsEmptyNet(c)) note.push('编辑器可能同时创建默认未分配网络及其默认规则选择器。');
    if (mayClearEmptyNet(c) && (!before || before.may_remove_unused_unassigned_net)) {
      note.push('若移除的是无网络对象且空网络不再使用，编辑器可能一并移除未分配网络及其默认规则选择器。');
    }
    return note.join(' ');
  }

  function effect(id, args, before) {
    if(id==='pcb.assembly_compare'){
      const choice=side=>args?.[side+'_xlsx']!=null?'本机 XLSX':args?.[side+'_csv']!=null?'本机 CSV':'当前 PCB 原生 CSV';
      try { assemblyArgs(args??{}); } catch (e) { return e.message; }
      return '物料表 · '+choice('bom')+'，贴片表 · '+choice('placement')+'。只读核对，不验证制造结果。';
    }
    if (id==='review.drc_capture') return '重新执行原生检查并写入新的 JSON，包含规则、对象标识和网络证据。'+(args?.pcb_id?'PCB 检查会刷新编辑器缓存。':'只核对活动页源码，检查范围为当前原理图。')+'不主动保存设计。';
    if (id==='file.manifest') return '写入工程目录外的新 JSON 文件，包含已识别文件的相对路径、字节数和摘要。请另行保管清单摘要。';
    if (id === 'pcb.drc') {
      return args?.mode === 'last' ? '只读取宿主缓存。原检查的板和修订无法确认，不能据此判定当前设计通过。' :
        '运行并刷新原生结果。只在首页执行，续页请使用 last 和上次返回的批次标识。';
    }
    if (id === 'schematic.drc') return '运行当前原理图原生检查，前后核对明细和活动页内容，不保存原理图。续页将重新检查并比对批次。';
    if(id==='schematic.report') return '生成原生网表可能同时保存编辑器中待处理的修改。请核对保存范围和报告中的工程信息。';
    if(id==='schematic.export' && (['pdf','svg','json'].includes(args?.format) || args?.format==='png' && args.scope!=null))
      return '该宿主接口可能触发保存，确认已核对 editor.save_scope 中的文档和待保存修改。';
    if (id === 'pcb.export' && args?.format === 'bom_xlsx')
      return '将当前 PCB 的原生物料表写入新的 .xlsx 文件并读回，不保存 PCB。只检查工作簿结构，未逐格核对料号、数量或板上器件覆盖。';
    if (id === 'pcb.export' && ['test_point_csv','test_point_xlsx'].includes(args?.format)) {
      const csv=args.format==='test_point_csv';
      return '将当前 PCB 的原生测试点清单写入新的 '+(csv?'.csv':'.xlsx')+' 文件并读回，不保存 PCB。'+
        (csv?'检查 CSV 记录结构。':'仅检查工作簿结构。')+'未指定坐标单位。请核对实际单位、原点及板上测试点，导出不代表可测试性或制造检查通过。';
    }
    if (id === 'pcb.export' && args?.format === 'pick_place_xlsx')
      return '将当前 PCB 的原生贴片坐标写入新的 .xlsx 文件并读回，不保存 PCB。毫米仅为请求单位。工作簿结构检查不核实实际单位、坐标值、原点或器件是否齐全。';
    if (id === 'pcb.export' && args?.format === 'assembly_step')
      return '将向当前 PCB 请求装配 STEP，编辑器可能加载关联库模型。只写入新的 .step 文件，原文上限 32 MiB，不生成按高度估算的模型。仅核对文件结构和实体引用。请在机械 CAD 中检查器件覆盖、装配位置和碰撞。';
    if (id === 'pcb.export' && args?.format === 'gerber_zip') {
      return '请求毫米制 Gerber 图形及金属化、非金属化钻孔资料。导出成功也可能没有识别到钻孔文件。';
    }
    if (id === 'pcb.export' && args?.format === 'pads_netlist_asc')
      return '两次读取当前 PCB 的 PADS 声明，将首次原文按 UTF-8 写入指定的新 .asc 文件并读回。此操作不保存 PCB，也不检查实际电气连通。';
    if (id === 'editor.review_pages') return '仅在当前原理图的已开标签之间逐页切换并读取源码，最后核实是否回到原页。不会调用保存或关闭标签。';
    if (id === 'editor.save_pages') return '将切换并备份以下图页，向活动原理图发送一次保存请求，可能包含所有关联的待保存修改。之后逐页复核，不关闭标签。';
    if (id === 'editor.save') {
      const effect={stay:'保存后保留当前标签。',reopen:'保存并核对后会关闭此标签、重开同一文档并比对原文。',close:'保存并核对后会关闭此标签。'};
      return '保存整个活动文档，包含所有待保存修改。'+(effect[args?.request?.after_save] || '');
    }
    if (id === 'editor.view' && args?.change?.kind==='set_selection') return '将替换当前选中集合，现有选择可能先被清空。';
    if (id === 'editor.navigate') return '更改桌面 EDA 的活动标签，打开文档时可能增加标签。';
    if (id==='parts.create_apply') return '将在当前工程库创建或续建符号、顶层贴片封装与器件，打开并请求保存待写入的库标签。每一步都可能立即生效。活动页备份无法撤销工程库修改。不会放置或保存图页，部分完成后请先查看回执。';
    if (id==='board.import_apply') return '将向编辑器发送一次非强制的整板导入请求。器件、封装、网络和已有铜都可能变化。只备份当前 PCB，原生界面由你处理，不自动保存。返回值不能证明已完成，务必按原基线复查，勿重复提交。';
    if (id==='board.eco_apply') return args?.request?.change?.kind==='reassign_pad_net'?
      '将修改所选 PCB 上一个器件焊盘的网络分配。请核对原始脚号、原网、目标网和原理图是否有新变化。写前备份，写后核实其他记录。不会布线、运行 DRC 或保存。':
      '将只修改所选 PCB 上一个器件的位号。原理图来自较早的采集，确认前请核实是否又有变动。写前备份当前 PCB，读回其它记录，不自动保存。';
    if (id==='parts.place_apply') return '将在当前图页放置一个已核实的自建器件，核对全部引脚和库关联。写前备份该图页，不自动接线或显式保存。';
    if (id==='parts.link_apply') return '将复用两个已核实的库图形，仅在当前工程库新建器件。操作可能立即生效，图页备份不能撤销器件创建。不会修改原有图形、放置实例或保存图页。';
    if (id === 'project.page_apply' && args?.request?.kind==='reorder_pages') return '将按所列的完整顺序调整图页。';
    if (id==='project.structure_apply') {
      const r=args?.request;
      if (!r || !/^(add|rename)_(board|schematic|pcb)$/.test(r.kind)) return '';
      const details=[kindLabel(r.kind),'备份锚点 · '+r.document_id];
      if (before?.active) details.push('活动图纸 · '+before.active.name);
      if (r.target_id) details.push('改名目标 · '+r.target_id);
      if (before?.target) details.push('原名称 · '+before.target.name);
      details.push('新名称 · '+r.name);
      if (r.kind==='add_board') details.push('将同时创建新的原理图和 PCB。');
      else if (r.kind.startsWith('add_')) details.push('不指定已有板。编辑器可能自动创建逻辑板及配套文档。');
      details.push('只备份活动图纸，无法凭此恢复整个工程树。');
      return details.join('\n');
    }
    if (id === 'pcb.preview') return pcbNotice(args?.change || {}, before);
    if (!['pcb.apply', 'schematic.apply'].includes(id)) return '';
    const request = args?.request;
    if (!request?.change) return '';
    const change = request.change;
    const note = [kindLabel(change.kind)];
    if (id === 'pcb.apply') note.push(pcbNotice(change));
    if (change.kind==='drawing' && change.edit?.kind) {
      note.push(kindLabel(change.edit.kind));
      if (['move_connected_part','rename_net','adjust_annotations','update_graphics','add_graphics','renumber_parts'].includes(change.edit.kind))
        note.push('按清单顺序处理，异常时可能已有部分操作生效。请核对回执和活动页。');
    }
    if (change.kind === 'replace_part') note.push('换件可能重置属性或影响连接。');
    if (change.kind === 'replace_parts') note.push('批量换料按清单顺序执行，可能重置属性或影响连接。中断时请逐件复核，勿重放整批。');
    note.push(request.save ? '将保存整份当前文档，包含其他待保存修改。' : '本次修改保留在编辑器中，不自动保存。');
    return note.filter(Boolean).join(' ');
  }
  function errorText(error) {
    const assemblyErrors={
      assembly_source:'当前 PCB 或来源已变化，请核对活动板后重新读取。',
      assembly_table:'请核对原生物料表和毫米贴片表的表头与记录结构。',
      assembly_input:'每侧只能选一个已有文件，请核对本机绝对路径、扩展名和 3 MiB 上限。',
      assembly_workbook:'请选用桌面原生 XLSX。限一张可见工作表，不能含公式或外部引用，请核对行列及展开大小。',
      assembly_snapshot_changed:'板源、文件或筛选已变化。请清除偏移与快照，从头核对。'
    };
    if(Object.hasOwn(assemblyErrors,error.code))return error.code+' · '+assemblyErrors[error.code];
    if (error.code==='save_scope_changed') return '活动图纸、标签或源内容已变化，请重新检查保存范围。';
    if (error.code==='page_review_interrupted') return '未能完成逐页核对，请先检查当前标签和选区。本轮核对未请求保存。';
    const treeErrors={
      structure_ambiguous:'板名、标识或父子关系无法唯一核对。请在工程页刷新目录。',
      structure_name_conflict:'该类型已有同名对象，请检查大小写或全角字符后使用新名称。',
      structure_unavailable:'编辑器未提供所需的新建或改名方法。',
      missing_anchor:'需要可读取源内容的活动图纸。请在 EDA 激活一张图页或 PCB，刷新目录后重新预览。',
      reuse_block:'该操作可能影响复用模块及关联文档，已停止。',
      structure_partial:'新建后未能核实最终状态。请按计划编号查回执，核对目录，切勿重复新建。'
    };
    if(Object.hasOwn(treeErrors,error.code))return error.code+' · '+treeErrors[error.code];
    if (error.code === 'stale_source') return '来源工程与读取时的指纹不同，请重新读取引脚与连接证据，核对变更后再预览。';
    if (error.code === 'preview_too_large') return '补齐默认值和计划号后，写入请求超过 2 MiB。请缩小范围后重新预览。';
    return (error.code ? error.code + ' · ' : '') + error.message;
  }

  // 去掉纯书写差异，检查数字转为 JS 数值后能否按相同十进制值写回。
  function decimal(text) {
    const [base, exponent = 0] = text.toLowerCase().split('e');
    const [whole, fraction = ''] = base.replace('-', '').split('.');
    const digits = (whole + fraction).replace(/^0+/, '');
    let end = digits.length;
    while (digits[end - 1] === '0') end--;
    const sign = base.startsWith('-') ? '-' : '';
    return !digits ? sign + '0' : sign + digits.slice(0, end) + 'e' + (Number(exponent) - fraction.length + digits.length - end);
  }

  // JSON.parse 会静默覆盖重名字段。先检查合法 JSON，再在每层对象核对解码后的键。
  function parse(text) {
    const value = JSON.parse(text, (_, v) => {
      if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) {
        throw new Error('数字超出可精确处理的范围。');
      }
      return v;
    });
    const levels = [];
    for (const [token, key] of text.matchAll(/("(?:\\.|[^"\\])*")\s*:?|[{}]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
      if (token === '{') levels.push(new Set());
      else if (token === '}') levels.pop();
      else if (!key && decimal(token) !== decimal(String(Number(token)))) {
        throw new Error('数字无法按原值写回。');
      } else if (token.endsWith(':')) {
        const name = JSON.parse(key);
        if (levels.at(-1).has(name)) throw new Error('参数名重复 · ' + name);
        levels.at(-1).add(name);
      }
    }
    return value;
  }

  // 仅处理本机生成的 JSON Schema。多选分支和复杂对象保留 JSON 输入。
  function describe(schema) {
    const resolve = (node, depth = 0) => {
      if (depth > 10 || !object(node)) return {};
      const link = node.$ref;
      if (link?.startsWith('#/$defs/')) {
        const key = link.slice(8).replaceAll('~1', '/').replaceAll('~0', '~');
        return { ...resolve(schema.$defs?.[key], depth + 1), ...node };
      }
      const choices = (node.oneOf || node.anyOf || []).filter(v => v.type !== 'null');
      if (choices.length === 1) return { ...node, ...resolve(choices[0], depth + 1) };
      // 带说明的字符串枚举会生成一组 const 分支，例如图页操作和文件视图。
      if (choices.length && choices.every(v => typeof v.const === 'string')) {
        return { ...node, type: 'string', enum: choices.map(v => v.const) };
      }
      return node;
    };
    const kinds = new Set();
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!object(node)) return;
      if (node.properties?.kind && node.required?.includes('kind')) {
        const spec = resolve(node.properties.kind);
        for (const k of spec.enum || [spec.const]) if (typeof k === 'string') kinds.add(k);
      }
      Object.values(node).forEach(visit);
    }
    visit(schema);
    const fields = [];
    function flatten(parent, path) {
      for (const [key, spec] of Object.entries(parent.properties || {})) {
        const info = resolve(spec);
        const required = parent.required?.includes(key) || false;
        const keys = [...path, key];
        if (required && info.properties && path.length < 5) flatten(info, keys);
        else {
          const type = Array.isArray(info.type) ? info.type.find(v => v !== 'null') : info.type;
          const fixed = key === 'kind' ? info.const ?? (info.enum?.length === 1 ? info.enum[0] : undefined) : undefined;
          fields.push({ key, keys, info, required, type, fixed });
        }
      }
    }
    flatten(schema, []);
    return { fields, kinds: [...kinds] };
  }
  function atPath(args, path) {
    return path.reduce((obj, key) => object(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined, args);
  }
  function setPath(args, path, value) {
    let parent = args;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, key)) {
        if (value === undefined) return;
        Object.defineProperty(parent, key, { value: {}, writable: true, enumerable: true, configurable: true });
      }
      parent = parent[key];
      if (!object(parent)) throw new Error('请在 JSON 中检查 ' + key + ' 的对象结构。');
    }
    if (value === undefined) delete parent[path.at(-1)];
    else Object.defineProperty(parent, path.at(-1), { value, writable: true, enumerable: true, configurable: true });
  }

  function fillTarget(args, keys, target, blanks = false) {
    // 不把一个工程的页面或板号拼进另一个工程的初值。
    if (['project', 'project_id', 'window_id','board_id', 'page_id', 'schematic_id', 'pcb_id','document_id','tab_id'].some(
      k => keys.includes(k) && args[k] && target[k] !== args[k])) return 0;
    let count = 0;
    for (const k of keys) {
      if (target[k] && (!Object.hasOwn(args, k) || (blanks && (args[k] == null || args[k] === '')))) {
        args[k] = target[k];
        count++;
      }
    }
    return count;
  }

  function fileChoice(data, key, path, kind) {
    // File-local identifiers, paging, edit parameters and destinations cannot
    // silently move to another project. Retain the other side of a comparison.
    if (data[key] === path) return data;
    const keep = new Set(['path', 'other_path', 'view', 'limit']);
    const next = Object.fromEntries(Object.entries(data).filter(([k]) => keep.has(k)));
    next[key] = path;
    if (kind && data.change?.kind === kind) next.change = { kind };
    return next;
  }

  const assemblyLists={bom:'物料表',placement:'贴片表'};
  function assemblyChoice(data,side,ext,path) {
    if (!Object.hasOwn(assemblyLists,side) || !['csv','xlsx'].includes(ext) ||
        typeof path!=='string' || !path.toLowerCase().endsWith('.'+ext))
      throw new Error('请选择已有的 .'+ext+' 文件。');
    const key=side+'_'+ext,other=side+(ext==='csv'?'_xlsx':'_csv');
    if (path===data[key] && data[other]==null) return data;
    const next={...data,[key]:path};
    delete next[other];
    delete next.expected_snapshot;
    delete next.offset;
    return next;
  }
  function assemblyArgs(data) {
    for(const [base,title] of Object.entries(assemblyLists)){
      if (data[base+'_csv']!=null && data[base+'_xlsx']!=null)
        throw new Error(title+'只能指定一个 CSV 或 XLSX 文件。将这两项都留空，可读取当前 PCB 的原生 CSV。');
      for(const ext of ['csv','xlsx']){
        const path=data[base+'_'+ext];
        if(path!=null && (typeof path!=='string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) ||
                          !path.toLowerCase().endsWith('.'+ext)))
          throw new Error(title+'须使用已有 .'+ext+' 文件的本机绝对路径。');
      }
    }
  }

  function wiringTarget(id, data) {
    if (id !== 'file.wiring_preview' || !object(data)
        || typeof data.path !== 'string' || !data.path.trim()) return undefined;
    const next = { path: data.path };
    // Switching the wire operation must not silently drop a source check.
    if (Object.hasOwn(data, 'expected_source_sha256')) next.expected_source_sha256 = data.expected_source_sha256;
    if (typeof data.document_id === 'string' && data.document_id.trim()) next.document_id = data.document_id;
    return next;
  }

  async function loadDefinition(ui, id, kind, base) {
    if (!kind) {
      const full = base || await ui.call('schema', { id });
      return { full, info: full };
    }
    // A direct link needs one operation. Defer other branches until explicitly selected.
    return { full: base, info: await ui.call('schema', { id, kind }) };
  }

  function prepare(id, kind, full, info, seed, target) {
    if (id !== info.id || (!kind && !full)
        || (full && (id !== full.id || info.tool !== full.tool || info.channel !== full.channel || full.kind))
        || (kind || '') !== (info.kind || '') || !['eda_read', 'eda_write'].includes(info.tool)
        || !Object.hasOwn(channels, info.channel) || !object(info.inputSchema)) {
      throw new Error('工具参数与请求不一致，无法执行。');
    }
    const writing = info.tool === 'eda_write';
    const { fields: active, kinds: available } = describe(info.inputSchema);
    const kinds = !kind ? available : full ? describe(full.inputSchema).kinds : [kind];
    const format = ['pcb.export','schematic.export','file.export','schematic.report'].includes(id);
    if ((kind && format) || info.selector === 'format') {
      const f = active.find(field => field.keys.length === 1 && field.key === 'format');
      const fixed = f?.info.const ?? (f?.info.enum?.length === 1 ? f.info.enum[0] : undefined);
      if (!writing || !kind || !format || info.selector !== 'format' || !f?.required || fixed !== kind ||
          (object(seed) && Object.hasOwn(seed,'format') && seed.format !== kind)) {
        throw new Error('导出格式与所选工具参数不一致，请重新选择。');
      }
      f.fixed = fixed;
      if (!kinds.length) kinds.push(kind);
    }
    if (id === 'schematic.preview') {
      const save = active.find(f => f.key === 'save' && f.keys.length === 1);
      if (save) {
        save.checkSave = true;
        if (['replace_part', 'replace_parts', 'save_document'].includes(kind)) save.required = true;
      }
    }
    const args = object(seed) ? parse(pretty(seed)) : {};
    if (['schematic.page','pcb.inspect'].includes(id) && !Object.hasOwn(args,'include_revision') &&
        active.some(f=>f.keys.length===1&&f.key==='include_revision')) args.include_revision=true;
    const scopes = { cli: ['project', 'project_id', 'window_id','board_id', 'page_id', 'schematic_id', 'pcb_id','document_id','tab_id'], plugin:['session_id'], local: ['project_id'], file: ['path'] };
    if (info.channel==='plugin' && writing) throw new Error('插件只允许读取工程信息，无法执行写入。');
    const contextKeys = scopes[info.channel].filter(k => active.some(f => f.keys.length === 1 && f.key === k));
    fillTarget(args, contextKeys, target);
    const planned = writing && object(args.request) && typeof args.plan_id === 'string';
    for (const f of active) {
      if (!planned && f.fixed !== undefined && f.required && atPath(args, f.keys) === undefined) {
        setPath(args, f.keys, f.fixed);
      }
    }
    return { writing, kinds, active, args, contextKeys, planned };
  }

  function validateArgs(fields, data) {
    for (const f of fields) {
      const value = atPath(data, f.keys);
      if (f.checkSave && ['replace_part', 'replace_parts', 'save_document'].includes(data.change?.kind) && value !== true) {
        throw new Error('此操作要求将 save 设为“是”。执行时将保存整个图页，包含其他待保存修改。');
      }
      if (f.required && value === undefined) throw new Error('请填写 ' + f.keys.join('.') + '。');
      if (f.fixed !== undefined && value !== undefined && value !== f.fixed) {
        throw new Error('参数 ' + f.keys.join('.') + ' 与聚焦操作不一致。');
      }
    }
  }

  function sameValues(a, b, allowDefaults = false) {
    if (object(a) && object(b)) {
      return (allowDefaults || Object.keys(a).length === Object.keys(b).length)
        && Object.keys(a).every(k => Object.hasOwn(b, k)
          ? sameValues(a[k], b[k], allowDefaults)
          : allowDefaults && a[k] === null);
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((v, i) => sameValues(v, b[i], allowDefaults));
    }
    return Object.is(a, b);
  }

  // 独立核对工程、板、单位、修订和原语状态。默认关闭的路径复核字段可省略。
  function matchesPcbPreview(v, submitted) {
    const r = v.request, c = r.change, b = v.before;
    const hash = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
    const text = s => typeof s === 'string' && s.trim().length > 0;
    const prefix = v.expires_unix + '-';
    const effective={save:false,...submitted};
    if (effective.change?.route_guard===false && ['add_track','add_via'].includes(effective.change.kind)) {
      effective.change={...effective.change};
      delete effective.change.route_guard;
    }
    if (effective.change?.kind==='add_via' && effective.change.create_named_net===false) {
      effective.change={...effective.change};
      delete effective.change.create_named_net;
    }
    if (!object(submitted) || !object(c) || !sameValues(effective,r)
        || (r.expected_revision!=null && r.expected_revision!==v.revision)
        || (c.route_constraints?.min_foreign_copper_gap_mil!=null || v.route_constraints?.foreign_copper!=null) &&
           !window.pcbSteps?.copperReadback(c.route_constraints,v.route_constraints)
        || v.issue || v.error || v.code || v.ok === false || Object.hasOwn(v, 'state')
        || !hash(v.revision) || !v.plan_id.startsWith(prefix) || !hash(v.plan_id.slice(prefix.length))
        || ![r.project, r.project_id, r.pcb_id].every(text) || r.project !== v.editor?.project
        || r.project_id !== v.editor.project_id || r.window_id!=null && r.window_id!==v.editor.window_id || r.pcb_id !== v.pcb?.id
        || v.units?.length !== 'mil' || v.units.rotation !== 'degree'
        || typeof r.save !== 'boolean' || v.save_scope !== (r.save ? 'entire_active_pcb_including_pending_edits' : 'none')
        || v.may_initialize_unassigned_net !== createsEmptyNet(c)) return false;
    if (Object.hasOwn(c,'create_named_net')) {
      if (c.kind!=='add_via' || c.create_named_net!==true || !text(c.net) || c.route_guard ||
          c.route_constraints!=null || v.will_create_named_net!==c.net)return false;
    } else if (Object.hasOwn(v,'will_create_named_net')) return false;
    if (Object.hasOwn(v,'may_remove_unused_named_net')||object(b)&&Object.hasOwn(b,'may_remove_unused_named_net')) {
      if(c.kind!=='remove'||c.primitive!=='through_via'||!text(b?.net)||
          b.may_remove_unused_named_net!==b.net||v.may_remove_unused_named_net!==b.net)return false;
    }
    if (c.kind==='move_designator') return b?.id===c.id && b.locked===false && b.type==='Attribute' &&
      [3,4].includes(b.layer) && b.component_id===c.component_id && b.designator===c.designator && b.value_visible===true;
    const changed={modify_npth_pad:'Pad',modify_track:'Line',modify_via:'Via',rebuild_pour:'Pour',resize_outline_rect:'Polyline',modify_text:'String'};
    if (Object.hasOwn(changed,c.kind)) {
      if (!text(c.id) || b?.id!==c.id || b.scope!=='direct_pcb' || b.locked!==false || b.type!==changed[c.kind]) return false;
      if (c.kind==='resize_outline_rect') return b.layer===11 && b.net==='';
      if (c.kind==='modify_text') return [3,4].includes(b.layer);
      if (c.kind==='modify_npth_pad') return b.layer===12 && b.net==='' && b.plated===false &&
        b.hole?.[0]==='ROUND' && b.shape_units==='raw_native_unverified' &&
        b.default_pad_mil?.width>0 && b.default_pad_mil.width===b.default_pad_mil.height &&
        (c.hole_diameter==null || c.hole_diameter>0 && c.hole_diameter<=b.default_pad_mil.width);
      if(typeof c.net!=='string'||b.net!==c.net) return false;
      if(c.kind==='modify_via')return b.via_type===0;
      return b.layer===c.layer && (c.kind!=='rebuild_pour'||Object.hasOwn(b,'derived'));
    }
    if (c.kind !== 'remove' && c.kind !== 'move_component') {
      return ['add_graphic_line','add_graphic_arc','add_outline_rect','add_outline_polygon', 'add_text', 'add_npth_pad', 'add_track', 'add_via', 'add_pour_rect','add_pour_polygon'].includes(c.kind)
        && b === null;
    }
    if (!text(c.id) || b?.id !== c.id || b.locked !== false) return false;
    if (c.kind === 'move_component') return b.type === 'Component' && [1, 2].includes(b.layer);
    const types = {graphic_line:'Line',graphic_arc:'Arc',graphic_polyline:'Polyline',outline_polyline:'Polyline', silkscreen_text:'String', npth_pad:'Pad',
      copper_line:'Line', through_via:'Via', copper_pour:'Pour'};
    if (b.scope !== 'direct_pcb' || !text(c.primitive) || !Object.hasOwn(types, c.primitive) || b.type !== types[c.primitive]
        || (mayClearEmptyNet(c) && typeof b.net !== 'string')
        || b.may_remove_unused_unassigned_net !== (mayClearEmptyNet(c) && b.net === '')) return false;
    if (c.primitive === 'npth_pad') return b.layer === 12 && b.net === '' && b.plated === false &&
      b.hole?.[0] === 'ROUND' && b.shape_units === 'raw_native_unverified';
    if (c.primitive==='graphic_polyline'){
      const p=b.path;
      return [3,4,11].includes(b.layer) && b.net==='' && Array.isArray(p) &&
          (p.length===5 && p[2]==='L' || p.length===6 && p[2]==='ARC' && Math.abs(p[3])>0 && Math.abs(p[3])<360) &&
          p.every((v,i)=>i===2 || Number.isFinite(v)) && (p[0]!==p.at(-2)||p[1]!==p.at(-1));
    }
    if (['graphic_line','graphic_arc'].includes(c.primitive))return [3,4,11].includes(b.layer)&&b.net==='';
    if (c.primitive === 'through_via') return b.via_type === 0;
    if (c.primitive === 'outline_polyline') return b.layer === 11;
    if (c.primitive === 'silkscreen_text') return [3, 4].includes(b.layer);
    return [1, 2].includes(b.layer) || (Number.isInteger(b.layer) && b.layer >= 15 && b.layer <= 44);
  }

  function previewTarget(id, writing, result, submitted, current, now, scope) {
    if (id==='editor.save_scope' && (result?.can_save!==true || result.isolated!==true || result.review_request!=null)) return null;
    if (id==='editor.review_pages' && (!writing || !pageSave?.review(result,submitted,{},null,now))) return null;
    if (writing && id!=='editor.review_pages' || !Object.hasOwn(destinations, id) || result?.applied !== false
        || !object(result.request) || !Object.keys(result.request).length
        || typeof result.plan_id !== 'string' || !result.plan_id.trim()
        || !Number.isSafeInteger(result.expires_unix) || result.expires_unix <= now
        || !sameValues(submitted, current)) return null;
    // 预览可补入服务默认值，或省略空的可选项，但不能改动已指定的目标或操作。
    if (id==='project.structure_preview' && !structure?.preview(result,submitted)) return null;
    if (id==='parts.create_preview' && !libraryCreate?.preview(result,submitted)) return null;
    if (id==='board.import_preview')return nativeEco?.target(result,submitted,current,scope,now)??null;
    if (id==='board.eco_preview' && !boardEco?.preview(result,submitted)) return null;
    if (id==='parts.place_preview' && !libraryPlace?.preview(result,submitted)) return null;
    if (id==='parts.link_preview' && !libraryLink?.preview(result,submitted)) return null;
    if (id==='schematic.preview' && submitted?.expected_revision!=null &&
        (typeof submitted.expected_revision!=='string' || !/^[a-f0-9]{64}$/.test(submitted.expected_revision) ||
          result.revision!==submitted.expected_revision))return null;
    if (id!=='parts.create_preview' && id!=='board.eco_preview' && id!=='parts.place_preview' && id!=='parts.link_preview' && (id === 'pcb.preview' ? !matchesPcbPreview(result, submitted) : !sameValues(submitted, result.request, true))) return null;
    return { id: destinations[id], args: { request: result.request, plan_id: result.plan_id } };
  }

  function formValue(field, text) {
    if (text === '') return undefined;
    const { type, info } = field;
    if (type === 'string' && !info.enum?.length) return text;
    const value = parse(text);
    if (['integer', 'number'].includes(type) &&
        (typeof value !== 'number' || (type === 'integer' && !Number.isInteger(value)))) {
      throw new Error('请检查数值。');
    }
    return value;
  }

  // Every run refreshes the native cache. Continuing a check is a read of
  // an exact observed batch, never another run with an increased offset.
  function drcPage(args, result) {
    const batch = result?.batch_id, board = result?.pcb?.id, project = result?.editor?.project_id;
    if (!object(args) || !object(result) || result.source_stable !== true ||
        typeof batch !== 'string' || !/^[a-f0-9]{64}$/.test(batch) ||
        ![project, board, args.project].every(s => typeof s === 'string' && s.trim()) ||
        result.editor.project !== args.project || (args.project_id != null && project !== args.project_id) ||
        (args.window_id!=null && args.window_id!==result.editor.window_id) ||
        (result.editor.window_id!=null && !/^[a-f0-9]{64}$/.test(result.editor.window_id)) ||
        (args.pcb_id != null && board !== args.pcb_id) || (args.batch_id != null && batch !== args.batch_id) ||
        !['run','last'].includes(result.mode) || (args.mode ?? 'run') !== result.mode ||
        result.offset !== (args.offset ?? 0) || !Number.isSafeInteger(result.offset) || result.offset < 0 ||
        !Array.isArray(result.items) || !result.items.length || !Number.isSafeInteger(result.next_offset) ||
        result.next_offset !== result.offset + result.items.length ||
        !Number.isSafeInteger(result.total) || result.next_offset >= result.total) return null;
    return { ...args, project_id:project, ...(result.editor.window_id?{window_id:result.editor.window_id}:{}), pcb_id:board, mode:'last', batch_id:batch, offset:result.next_offset };
  }

  // A receipt lookup uses the submitted plan, never a target from a different tab.
  function resultTarget(id, submitted, result, failed = false) {
    const plan = submitted?.plan_id;
    if (typeof plan !== 'string' || !/^(?:0|[1-9][0-9]{0,19})-[0-9a-f]{64}$/.test(plan) ||
        BigInt(plan.split('-')[0]) > 18446744073709551615n || !object(result)) return null;
    const request = submitted.request;
    const initial = { plan_id: plan };
    // A stale plan may fail before registration or after a recorded host rejection.
    const desktop = ['editor.save','editor.save_pages','project.page_apply','project.structure_apply','schematic.apply','pcb.apply','parts.create_apply','board.import_apply','board.eco_apply','parts.place_apply','parts.link_apply'].includes(id);
    if (desktop && failed && !result.notSent && result.code==='stale_plan') return {view:'records',initial};
    if (id==='editor.save_pages') {
      const ok=failed ? !result.notSent && (!result.code || ['outcome_unknown','save_failed','plan_consumed','cli_timeout'].includes(result.code))
        : pageSave?.receipt(result,submitted);
      return ok?{view:'records',initial}:null;
    }
    if (id==='project.structure_apply') {
      const ok=failed ? !result.notSent && (!result.code || ['structure_partial','outcome_unknown','plan_consumed','cli_timeout'].includes(result.code))
        : structure?.receipt(result,submitted);
      return ok ? {view:'records',initial} : null;
    }
    if (failed) {
      if ((!desktop && id !== 'operation.cancel') || result.notSent ||
          !['outcome_unknown', 'save_failed', 'page_partial', 'plan_consumed', 'replacement_rejected',
            'cli_timeout'].includes(result.code)) return null;
      return { view: 'records', initial };
    }
    if (result.plan_id !== plan || result.code) return null;
    if (id==='parts.link_apply')return libraryLink?.receipt(result,submitted)?
      {view:'records',initial:{...initial,project_id:request.project_id}}:null;
    if (id==='parts.place_apply')return libraryPlace?.receipt(result,submitted)?
      {view:'records',initial:{...initial,project_id:request.project_id}}:null;
    if (id==='board.eco_apply')return boardEco?.receipt(result,submitted)?
      {view:'records',initial:{...initial,project_id:request.project_id}}:null;
    if (id==='board.import_apply')return nativeEco?.receipt(result,submitted)?
      {view:'records',initial:{...initial,project_id:request.project_id}}:null;
    if (id==='parts.create_apply')return libraryCreate?.receipt(result,submitted)?
      {view:'records',initial:{...initial,project_id:request.project_id}}:null;
    if (id==='schematic.apply' && result.verified===false && interrupted?.(result,submitted))
      return {view:'records',initial:{...initial,project_id:request.project_id}};
    if (id === 'operation.cancel') {
      return result.state === 'cancelled' && result.project_verified === false ?
        { view: 'records', initial } : null;
    }
    if (!object(request) || result.verified !== true) return null;
    if (desktop) {
      const key = id === 'pcb.apply' || (id==='editor.save' && result.pcb_id) ? 'pcb_id' : 'page_id';
      const target=['editor.save','editor.save_pages'].includes(id)?request.document_id:request[key];
      if (result.state !== 'verified' || !target || target !== result[key] ||
          (result.project_id != null && result.project_id !== request.project_id)) return null;
      if (typeof request.project_id === 'string' && request.project_id.trim()) {
        initial.project_id = request.project_id;
      }
      return { view: 'records', initial };
    }
    if (!['file.create', 'file.design', 'file.apply', 'file.wiring', 'file.board_apply','file.batch_apply','file.board_batch_apply'].includes(id)) return null;
    if(['file.batch_apply','file.board_batch_apply'].includes(id) && (result.verified!==true||result.output_sha256!==result.expected_output_sha256||
        result.change_count!==request?.changes?.length||!Array.isArray(result.changes)||result.changes.length!==result.change_count))return null;
    const path = (id === 'file.design' ? request.project : request)?.output_dir;
    const expectedHash = result.output_sha256;
    if (result.applied !== true || typeof path !== 'string' || !path.trim() || path !== result.output_dir ||
        typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) return null;
    return { view: 'files', initial: { path, expectedHash } };
  }

  if (typeof window === 'undefined' && typeof module !== 'undefined') {
    module.exports = { parse, prepare, loadDefinition, fillTarget, fileChoice, assemblyChoice, assemblyArgs, wiringTarget, effect, validateArgs, sameValues, previewTarget, resultTarget, drcPage, formValue, setPath };
    return;
  }

  function fieldControl(field, value, id, kind) {
    const { info, type, key, keys, required, fixed } = field;
    const name = keys.join('.');
    if (id==='parts.create_preview' && name==='terminals' && libraryCreate) return libraryCreate.terminals(value);
    const label = el('label', 'tool-field');
    const tip = window.describeField(id, keys, info, kind);
    const caption = el('span', 'label', tip?.label || labels[key] || key);
    if (required) caption.append(el('span', 'asterisk', ' *'));
    if (tip || labels[key] || keys.length > 1) caption.append(el('span', 'mono muted', name));
    label.append(caption);
    let input;
    const values = type === 'boolean' ? [true, false] : info.enum?.filter(v => v !== null);
    const initial = value ?? fixed;
    if (values?.length) {
      const named=key==='kind' || key==='format' && id==='pcb.export';
      const items = values.map(v => [pretty(v), v === true ? '是' : v === false ? '否' : named ? kindLabel(v) : String(v)]);
      input = select(name, [['', required ? '请选择' : '使用默认值'], ...items], initial == null ? '' : pretty(initial));
    } else if (['integer', 'number', 'string'].includes(type)) {
      input = el('input', 'input');
      input.value = initial ?? '';
      input.placeholder = info.default != null ? '默认值 ' + info.default : (type === 'string' ? '请输入' : type === 'integer' ? '整数' : '数值');
    } else {
      input = el('textarea', 'input mono');
      input.rows = 4;
      input.placeholder = type === 'array' ? 'JSON 数组 […]' : 'JSON 值';
      input.value = initial == null ? '' : pretty(initial);
    }
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.disabled = fixed !== undefined;
    input.setAttribute('aria-required', String(required));
    label.append(input);
    const hint = tip?.hint || info.description;
    if (hint) label.append(el('span', 'muted tool-hint', hint));
    return { label, input, value: () => formValue(field, input.value) };
  }

  window.operationLabel = kindLabel;
  window.toolTitle = title;
  window.renderTools = (root, ui, initial = {}) => {
    const assetPair=window.assetChoices?.pairing?.();
    // One manually picked start, local to this toolbox. Never persist a pin ID.
    const endpoints={start:null};
    const host = el('section', 'toolspace');
    const startedConnected = root.isConnected;
    root.replaceChildren(host);
    const live = () => host.parentNode === root && (!startedConnected || root.isConnected);
    const size = 8;
    let query = initial.query || '';
    let channel = Object.hasOwn(channels, initial.channel) ? initial.channel : '';
    let access = '', recent = false, offset = 0, generation = 0, timer, recentRevision;
    const current = rev => live() && generation === rev;
    function icon(name) {
      // 图标来自外壳中的固定白名单，用户内容全部使用文本节点。
      const item = new DOMParser().parseFromString(ui.icon(name), 'text/html').querySelector('svg');
      if (!item) return '';
      item.setAttribute('aria-hidden', 'true');
      return document.importNode(item, true);
    }
    function action(text, symbol, fn, style) {
      const b = button(text, fn, style);
      b.prepend(icon(symbol));
      return b;
    }
    async function copy(value, output, valid) {
      try {
        await navigator.clipboard.writeText(value);
        if (valid()) ui.notify('完整结果已复制到剪贴板。');
      } catch {
        // 切换工具、操作或结果后，不能在新视图中选中上一次请求的内容。
        if (!valid()) return;
        const area = el('textarea', 'input mono tool-clipboard');
        area.readOnly = true;
        area.value = value;
        area.spellcheck = false;
        area.setAttribute('aria-label', '手动复制完整结果');
        output.prepend(area);
        area.addEventListener('blur', () => area.remove(), { once: true });
        area.focus();
        area.select();
        ui.notify('剪贴板不可用，请在文本框中按 Ctrl+A、Ctrl+C 复制完整结果。');
      }
    }
    function list(focus = false) {
      assetPair?.sync(null,ui.context());
      const search = el('input', 'input');
      search.type = 'search';
      search.value = query;
      delete host.dataset.channel;
      const desktop=ui.desktop ? ui.desktop().mode : 'cli';
      search.placeholder = desktop==='plugin'?'搜索工具、操作或标识，例如「检索」':'搜索工具、操作或标识，例如「添加导线」';
      search.setAttribute('aria-label', '搜索工具');
      const choices=Object.entries(channels).filter(([k])=>k===desktop || k==='local' || k==='file');
      if (!choices.some(([k])=>k===channel)) channel='';
      const scope = select('渠道', [['', '全部渠道'], ...choices], channel);
      const mode = select('读写权限', [['', '全部权限'], ['read', '仅读取'], ['write', '仅写入']], access);
      const filters = el('form', 'tool-filters',
        el('div', 'tool-query', icon('search'), search), scope, mode, el('button', 'btn primary', '搜索'));
      const all = action('全部工具', 'tools', () => setRecent(false));
      const used = action('最近使用', 'clock', () => setRecent(true));
      const totals = el('span', 'muted');
      totals.setAttribute('aria-live', 'polite');
      const body = el('div', 'tool-list');
      const tabs = el('div', 'tool-row', el('div', 'tool-tabs', all, used), totals);
      host.replaceChildren(el('h1', 'tool-title', '工具目录'),
        el('p', 'tool-intro', '按任务搜索或筛选渠道。选择工具查看参数，执行前请核对目标。'),
        filters, el('div', 'panel tool-directory', tabs, body));
      const setRecent = value => {
        recent = value;
        all.setAttribute('aria-pressed', String(!value));
        used.setAttribute('aria-pressed', String(value));
        update(0);
      };
      function update(start, delay = 0, revision = start ? recentRevision : undefined) {
        clearTimeout(timer);
        const rev = ++generation;
        query = search.value;
        channel = scope.value;
        access = mode.value;
        offset = start;
        totals.textContent = '正在查找…';
        body.inert = true;
        const load = async () => {
          if (!current(rev)) return;
          // 普通搜索要求非空。每个能力标识均含命名空间分隔符。
          const named = Object.keys(titles).find(id => titles[id] === query.trim());
          const request = { query: named || query.trim() || (recent ? '' : '.'), recent, offset, limit: size };
          if (channel) request.channel = channel;
          if (access) request.access = access;
          if (recent && revision) request.recent_revision = revision;
          try {
            const page = await ui.call('find', request);
            if (!current(rev)) return;
            if (start && !page.items.length) return update(0);
            recentRevision = recent ? page.recent_revision : undefined;
            body.replaceChildren();
            totals.textContent = (recent ? '本次会话 · ' : '') + '共 ' + page.total + ' 项';
            if (recent && page.items.length) {
              body.append(el('p', 'muted tool-recent-note', '只保留工具标识和上次成功的操作类型。按当前选择填入目标，不会重放之前的请求。'));
            }
            if (!page.items.length) {
              const note = recent && !query && !channel && !access
                ? '本次会话还没有成功调用的工具。' : '没有匹配的工具，请更换关键词或筛选条件。';
              body.append(el('div', 'empty', note));
            }
            for (const cap of page.items) {
              const text = el('span', 'tool-name', el('strong', '', title(cap.id)), el('span', 'mono', cap.id));
              if (cap.kind) text.append(el('span', 'tag', kindLabel(cap.kind)));
              const item = button('', () => detail(cap.id, cap.kind), 'tool-item');
              item.append(el('span', 'tool-glyph', icon(cap.channel === 'cli' ? 'chip' : cap.channel === 'file' ? 'file' : 'tools')),
                text,
                el('span', 'muted tool-channel', channels[cap.channel]), badge(cap.tool), icon('chevron'));
              item.title = window.describeTool(cap.id) || cap.summary;
              body.append(item);
            }
            if (page.total > size) {
              const prev = button('上一页', () => update(Math.max(0, offset - size), 0, page.recent_revision));
              const next = button('下一页', () => update(page.next_offset));
              prev.disabled = offset === 0;
              next.disabled = page.next_offset == null;
              body.append(el('div', 'tool-pager', prev,
                el('span', 'muted', (1 + Math.floor(offset / size)) + ' / ' + Math.ceil(page.total / size)), next));
            }
          } catch (e) {
            if (!current(rev)) return;
            if (recent && revision && e.code === 'stale_recent') {
              ui.notify('最近使用的顺序或操作已变化，已从第一页重新读取。');
              return update(0);
            }
            totals.textContent = '查找失败';
            body.replaceChildren(el('div', 'empty', errorText(e), button('重新查找', () => update(start))));
          } finally {
            if (current(rev)) body.inert = false;
          }
        };
        if (delay) timer = setTimeout(load, delay);
        else load();
      }
      filters.addEventListener('submit', e => { e.preventDefault(); update(0); });
      search.addEventListener('input', e => { if (!e.isComposing) update(0, 220); });
      search.addEventListener('compositionend', () => update(0, 220));
      for (const filter of [scope, mode]) filter.addEventListener('change', () => update(0));
      all.setAttribute('aria-pressed', String(!recent));
      used.setAttribute('aria-pressed', String(recent));
      update(offset);
      if (focus) search.focus();
    }

    function stepLabel(step) {
      if (step.workflow) return 'PCB 清单第 '+(step.workflow.index+1)+' 步 · '+kindLabel(step.kind);
      return '模块第 ' + (step.preview.confirmed.length + 1) + ' 步 · ' + kindLabel(step.kind);
    }

    function boardContext(){
      const {board_id,document_id,schematic_id,tab_id}=ui.context();
      return {...moduleContext(),board_id,document_id,schematic_id,tab_id};
    }
    function moduleContext() {
      const {project, project_id, window_id, page_id, pcb_id} = ui.context();
      return {project, project_id, ...(window_id?{window_id}:{}),page_id, pcb_id};
    }

    // 仅由当前读取结果进入。其他入口即使提供相同计划号也不能续接模板。
    function checkStep(step, context, data) {
      if (step.workflow) {
        if (!sameValues(context,moduleContext()) || !window.pcbSteps.valid(step,context,data))
          throw new Error('PCB 目标或本步计划已改变，请返回清单重新读取。');
        return;
      }
      if (!sameValues(context, moduleContext()) || context.pcb_id ||
          ['project', 'project_id', 'window_id','page_id'].some(k => context[k] && context[k] !== step.template[k])) {
        throw new Error('当前目标已改变或与模块不符，请核对活动图页后重新读取。');
      }
      if (!sameValues(step.args, data) || !window.moduleFlow.moduleTarget(step.template, step.preview, step.template)) {
        throw new Error('本步计划已过期或参数与模块不符，请返回模板重新读取。');
      }
    }

    function openTemplate(template) {
      detail('schematic.module', '', { ...template, save:false });
      ui.notify('已重置本步保存选择。请重新核对图页、模板和绑定，再手动执行读取。');
    }

    function openList(item,source) {
      detail(item.id,'',source??item.template);
      ui.notify('已带入清单。请重新读取现场，核对后再决定是否继续。');
    }
    async function detail(id, kind = '', seed, base, binding, treePlan) {
      assetPair?.sync(id,ui.context(),seed);
      clearTimeout(timer);
      const rev = ++generation;
      const back = action('工具列表', 'back', () => list(true), 'tool-link');
      const area = el('div', 'tool-detail', el('div', 'empty', '正在读取参数结构…'));
      host.replaceChildren(back, area);
      const valid = () => current(rev);
      try {
        const { full, info } = await loadDefinition(ui, id, kind, base);
        if (!valid()) return;
        host.dataset.channel=info.channel;
        if (ui.desktop && ['cli','plugin'].includes(info.channel) && info.channel!==ui.desktop().mode)
          throw new Error('桌面模式已改变，请重新选择工具。');
        const { writing, kinds, active, args, contextKeys, planned } = prepare(id, kind, full, info, seed, ui.context());
        const step = binding?.step, flow=binding?.flow, group=binding?.pages;
        const routeSource=binding?.routeSource;
        const staleRoute='无法核对来源工程、窗口、板面修订或路径参数。请返回来源重新试排。';
        function checkRouteSource(data){
          if(!routeSource)return;
          const pending=flow??step?.workflow;
          const direct=id==='pcb.route'&&!writing&&info.channel==='cli';
          const linked=(id==='pcb.preview'&&flow&&!writing||id==='pcb.apply'&&step&&writing)&&
            pending?.id==='pcb.route'&&pending.args?.expected_revision===routeSource.revision;
          if((!direct&&!linked)||!window.routePair?.matches(routeSource,moduleContext(),direct?data:pending.template))
            throw new Error(staleRoute);
        }
        function returnRouteSource(resumed){
          if(!valid()||busy)return;
          const form=window.routePair?.sourceForm(routeSource,moduleContext(),resumed);
          if(!form)return ui.notify(staleRoute,'error');
          detail(form.id,'',form.args);
        }
        const origin=binding?.origin;
        function checkOrigin(data) {
          checkRouteSource(data);
          if(!origin)return;
          if(writing && origin.connection && (!origin.plan||!sameValues(origin.plan,data)))
            throw new Error('计划号或写入请求已改变，请从接线清单重新预检。');
          if(writing)data=data.request;
          if(!object(data?.change))throw new Error('来源对象已丢失，请重新读取。');
          const keys=['project','project_id','window_id','page_id','pcb_id','expected_revision'];
          if(origin.connection && !window.connections?.matches(origin.connection,data))
            throw new Error('引脚、网名、折点或保存选项与接线清单不同，请修改清单后重新预检。');
          const selected=c=>c.edit?.items?.map?.(p=>[p?.id,p?.parent_id,p?.key,p?.from,p?.shape]);
          const fixed=c=>[c.id,c.current_part,c.component_id,c.net,c.edit?.id,c.edit?.kind,
            c.edit?.component_id,c.edit?.pin_id,c.edit?.wire_id,selected(c)];
          if(!sameValues(origin.context,moduleContext()) ||
              keys.some(key=>data[key]!==origin.args[key]) || data.change?.kind!==origin.args.change.kind ||
              !sameValues(fixed(data.change),fixed(origin.args.change)))

            throw new Error('来源工程、图纸、修订或图元已改变。请回到目标图纸重新读取，再选择要编辑的对象。');
        }
        checkOrigin(args);
        const reviewing=id==='editor.review_pages', savingPages=id==='editor.save_pages';
        const pageContext=()=>pageSave.context(ui.context());
        function checkPages(input) {
          if ((group || reviewing || savingPages) && (!writing || info.channel!=='cli' ||
              !pageSave?.canSend(group,id,input,ui.context())))
            throw new Error('关联页、活动图纸、窗口或计划已变化。请重新检查保存范围，再逐页核对。');
        }
        if (group) checkPages(args);
        function expire(node,expires) {
          if(!expires || typeof setTimeout!=='function') return;
          timer=setTimeout(()=>{
            if(!valid() || !node.isConnected || node.disabled) return;
            node.disabled=true;
            message.textContent='逐页计划已过期，请重新检查保存范围。';
          },Math.max(0,expires*1000-Date.now()));
        }
        function checkTree(data) {
          if (!treePlan) return;
          const {preview,submitted,context}=treePlan;
          const next=previewTarget('project.structure_preview',false,preview,submitted,submitted,Date.now()/1000);
          if (!next || !writing || id!==next.id || !sameValues(next.args,data) || !sameValues(context,moduleContext()))
            throw new Error('预览计划已过期，或工程、活动图纸与参数发生变化。请重新预览。');
        }
        if (flow && (id!=='pcb.preview' || writing || kind!==flow.kind || info.channel!=='cli' ||
            !sameValues(binding.context,moduleContext()) || !window.pcbSteps.check(flow,binding.context,args))) {
          throw new Error('无法核对要预览的 PCB 步骤，请返回清单。');
        }
        if (step && (!planned || id !== step.id || kind !== step.kind || info.channel !== 'cli' || !sameValues(args, step.args))) {
          throw new Error('无法核对本步写入结构，请返回模块模板。');
        }
        const heading = el('div', 'tool-heading', el('h2', '', title(id)), badge(info.tool),
          el('span', 'muted', channels[info.channel]), el('span', 'mono', id));
        const source = el('details', 'tool-schema', el('summary', '', '参数结构与返回字段'),
          el('p', 'muted', info.description),
          el('div', 'tool-tags', ...(info.returns || []).map(v => el('span', 'tag mono', v))),
          el('pre', 'mono', pretty(info.inputSchema)));
        const explanation = window.describeTool(id) || info.description;
        const about=el('div', 'panel tool-about', heading, el('p', 'muted', explanation), source);
        area.replaceChildren(about);

        const panel = el('div', 'panel tool-input');
        const result = el('div', 'panel tool-result');
        const output = el('div', 'tool-output', el('div', 'empty', '手动执行后，结果会显示在这里。'));
        output.setAttribute('aria-live', 'polite');
        const actions = el('div', 'tool-actions');
        function invalidate() {
          if (busy || (!actions.childElementCount && !output.querySelector('.tool-error'))) return;
          actions.replaceChildren();
          output.replaceChildren(el('div', 'empty', '参数已改变。请核对目标后重新执行。'));
        }
        result.append(el('div', 'tool-row', el('h3', '', '执行结果'), actions), output);
        area.append(el('div', 'tool-columns', panel, result));

        const raw = el('textarea', 'input mono tool-json');
        raw.setAttribute('aria-label', '参数 JSON 对象');
        raw.spellcheck = false;
        raw.value = pretty(args);
        const form = el('div', 'tool-form');
        const message = el('div', 'tool-message');
        message.setAttribute('role', 'alert');
        let structured = !planned && !flow && !group, dirty = Boolean(seed), busy = false;
        const showForm = button('表单', () => switchMode(true));
        const showJson = button('JSON', () => switchMode(false));
        if (flow) {
          raw.readOnly=true;
          panel.append(el('h3','','PCB 清单第 '+(flow.index+1)+' 步 · 只读预览'),
            el('p','muted','参数来自刚才读取的板和步骤。完成预览后仍需单独确认写入。'),
            button(routeSource?'返回来源重新试排':'返回清单',()=>{
              if(valid()&&!busy)routeSource?returnRouteSource():openList(flow);
            },'tool-link'));
        }
        if (group) {
          raw.readOnly=true;
          panel.append(el('section','outcomespace is-neutral',
            el('h3','',(reviewing?'核对这些标签':'确认保存范围')+' · '+group.pages.length+' 页'),
            ...pageSave.summary(group).map(line=>el('p','',line))));
        }
        if (!step && !flow && !group) panel.append(el('div', 'tool-row', el('h3', '', '调用参数'), el('div', 'tool-tabs', showForm, showJson)));
        if (step) {
          raw.readOnly = true;
          const label = stepLabel(step);
          panel.append(el('h3', '', label), el('pre', 'mono', pretty(step.preview.step)));
          panel.append(el('p', 'muted', step.workflow?'只会提交本步，其他步骤未提交。返回清单不会撤销本计划。':'本步参数只读。返回模板可重新核对，原计划不会自动取消。'),
            button(routeSource?'返回来源重新试排':step.workflow?'返回清单':'返回原模板', () => {
              if (valid() && !busy) routeSource?returnRouteSource():step.workflow?openList(step.workflow):openTemplate(step.template);
            }, 'tool-link'));
        }
        if (!step && !flow && kinds.length) {
          const byFormat = info.selector === 'format';
          const picker = select(byFormat?'导出格式':'操作类型', [['', byFormat?'全部格式 · 完整结构':'全部操作 · 完整结构'], ...kinds.map(k => [k, kindLabel(k)])], kind);
          panel.append(el('label', 'tool-field', el('span', 'label', byFormat?'聚焦格式':'聚焦操作'), picker));
          picker.addEventListener('change', async () => {
            const next = picker.value;
            picker.value = kind;
            if (busy || next === kind) return;
            let keep;
            if (id === 'file.wiring_preview') {
              try { keep = wiringTarget(id, readArgs(false)); }
              catch { /* Incomplete JSON must not supply a page or path. */ }
            }
            const warning = keep
              ? '仅保留来源路径、已有图页标识和来源指纹。目标目录、操作参数和结果将清空。继续切换吗？'
              : '切换将清空本页参数和结果。继续切换吗？';
            if (dirty && !await ui.confirm('切换操作', warning)) return;
            if (valid() && !busy) detail(id, next, keep, full);
          });
        }
        if (!step && !flow && !group && contextKeys.length) {
          panel.append(button('从当前目标填入空项', () => {
            const target = ui.context();
            try {
              const data = readArgs();
              const count = fillTarget(data, contextKeys, target, true);
              if (!count) return ui.notify('没有可填入的空项，请先核对当前目标。');
              replace(data, structured);
              invalidate();
              dirty = true;
              ui.notify('已填入 ' + count + ' 项，请核对目标。');
            } catch (e) { message.textContent = errorText(e); }
          }, 'tool-link'));
        }
        if (id==='pcb.assembly_compare') {
          panel.append(el('p','muted','两份表可分别选择已有文件，或把相应的两项都留空，读取活动 PCB 的原生 CSV。'+
            '每份上限 3 MiB。XLSX 限桌面导出的单工作表，首行是表头，工作表可见且无公式。最多 8 万数据行、128 列，补空后共 50 万格以内。不会启动 Office。'));
          const inputs=el('div','tool-row');
          for (const [side,label] of Object.entries(assemblyLists)) for (const ext of ['csv','xlsx']) {
            const key=side+'_'+ext;
            if(typeof ui.pickInput!=='function' || !active.some(f=>f.key===key && f.keys.length===1)) continue;
            inputs.append(action('选择'+label+' '+ext.toUpperCase(),'file', async()=>{
              if(busy || !valid())return;
              try {
                const before=readArgs();
                const path=await ui.pickInput(ext);
                if(!valid() || busy || !path)return;
                if(!sameValues(before,readArgs()))return ui.notify('参数已改变，请重新选择清单。');
                const next=assemblyChoice(before,side,ext,path);
                if(next===before)return;
                if(before[side+'_csv']!=null || before[side+'_xlsx']!=null ||
                   before.offset || before.expected_snapshot){
                  const proceed=await ui.confirm('更换本次读取的'+label,
                    '将替换这一侧的来源并清除当前偏移与快照，保留另一侧来源和筛选。未修改任何文件。');
                  if(!proceed || !valid() || busy || !sameValues(before,readArgs()))return;
                }
                replace(next,structured);
                invalidate();updateHint();dirty=true;
                ui.notify('已带入'+label+'路径。请核对来源，再手动读取。');
              }catch(e){if(valid())message.textContent=errorText(e);}
            },'tool-link'));
          }
          if(inputs.children.length)panel.append(inputs);
        }
        if (info.channel === 'file' && typeof ui.pickFile === 'function') {
          for (const k of ['path', 'other_path']) {
            if (!active.some(f => f.keys.length === 1 && f.key === k)) continue;
            panel.append(action(k === 'path' ? '选择工程文件' : '选择比较文件', 'file', async () => {
              if (busy) return;
              try {
                const original = pretty(readArgs());
                const path = await ui.pickFile();
                if (!valid() || busy || typeof path !== 'string' || !path) return;
                const data = readArgs();
                if (pretty(data) !== original) return ui.notify('参数已改变，请重新选择文件。');
                if (data[k] === path) return;
                const next = fileChoice(data, k, path, kind);
                if (!sameValues(next, { ...data, [k]:path })) {
                  const proceed = await ui.confirm('切换本次调用的工程文件',
                    '将清空文档标识、筛选、分页偏移和变更参数。文件工程页的选择保持不变。');
                  if (!proceed || !valid() || busy || pretty(readArgs()) !== original) return;
                }
                replace(next, structured);
                invalidate();
                dirty = true;
                ui.notify('已更新本次调用的文件路径。请核对后执行。');
              } catch (e) { if (valid()) message.textContent = errorText(e); }
            }, 'tool-link'));
          }
        }
        if (['schematic.export','schematic.report','pcb.export','file.export','file.manifest','review.drc_capture'].includes(id) &&
            typeof ui.pickOutput === 'function' && active.some(f=>f.key==='output' && f.keys.length===1)) {
          panel.append(action('选择输出文件','file',async ()=>{
            if (busy || !valid()) return;
            try {
              const original=readArgs();
              const ext=['file.manifest','review.drc_capture'].includes(id)?'json':window.exportChoices.extension(id, original.format);
              if (!ext) throw new Error('请先选择导出格式，再指定新的输出文件。');
              const path=await ui.pickOutput(ext);
              if (!valid() || busy || !path || typeof path!=='string') return;
              if (!sameValues(original,readArgs())) return ui.notify('参数已改变，请重新选择输出文件。');
              if (!path.toLowerCase().endsWith('.'+ext)) throw new Error('文件名需以 .'+ext+' 结尾。');
              if (path===original.output) return;
              replace({...original,output:path},structured);
              invalidate();
              dirty=true;
              ui.notify('已填入路径，尚未写入。请确认使用新文件。');
            } catch(e) { if (valid()) message.textContent=errorText(e); }
          },'tool-link'));
        }
        const drc = ['pcb.drc', 'schematic.drc'].includes(id);
        const run = action(reviewing?'确认切换并核对':savingPages?'核对并保存关联页':writing ? '核对并写入' : drc ? '执行检查' : '执行读取', 'play', execute, writing ? 'tool-write' : 'primary');
        const runHint = el('span', 'muted', reviewing?'本步切换标签，不会保存图纸。':writing ? '写入前将展示完整参数并请求确认。' : '仅在点击执行时调用工具。');
        if(group?.expires) expire(run,group.expires);
        function updateHint() {
          if (!drc && !['pcb.preview','pcb.assembly_compare'].includes(id)) return;
          let args;
          try { args = readArgs(false); } catch { runHint.textContent = '请检查参数后执行。'; return; }
          runHint.textContent = effect(id, args) || '仅在点击执行时调用工具。';
          if (id === 'pcb.drc') run.lastChild.textContent = args.mode === 'last' ? '读取上次结果' : '运行并刷新';
        }
        if(id==='parts.create_preview' && libraryCreate) panel.append(libraryCreate.designer({
          read:()=>readArgs(false),active:()=>valid()&&!busy,confirm:ui.confirm,
          commit:data=>{replace(data,structured);invalidate();dirty=true;message.textContent='';}
        }));
        panel.append(form, raw, message, el('div', 'tool-row',
          runHint, run));
        panel.addEventListener('input', e => {
          if (e.target !== raw && !form.contains(e.target)) return;
          invalidate();
          updateHint();
          dirty = true;
          message.textContent = '';
        });

        const edits = new Map();
        function readArgs(focusInvalid = true) {
          const data = parse(raw.value);
          if (!object(data)) throw new Error('请提供 JSON 对象，仅填写 args 内的参数。');
          for (const [field, control] of edits) {
            try { setPath(data, field.keys, control.value()); }
            catch (e) {
              if (focusInvalid) control.input.focus();
              throw new Error(field.keys.join('.') + ' · ' + errorText(e));
            }
          }
          return data;
        }
        function replace(data, useForm) {
          if (useForm) {
            const visible = {};
            const rows = [];
            for (const f of active) {
              const value = atPath(data, f.keys);
              const control = fieldControl(f, value, id, kind);
              if (value !== undefined) {
                if (f.fixed !== undefined && f.fixed !== value) throw new Error('操作类型与聚焦选项不符。');
                setPath(visible, f.keys, control.value());
              } else if (f.fixed !== undefined && f.required) {
                throw new Error('请在 JSON 中补全 ' + f.keys.join('.') + '。');
              }
              control.input.addEventListener('input', () => edits.set(f, control));
              rows.push([f, control.label]);
            }
            // 不把表单无法呈现的参数隐藏在后台。
            if (!sameValues(visible, data)) {
              throw new Error('部分参数无法在表单中呈现，请使用 JSON 模式核对。');
            }
            const required = rows.filter(([f]) => f.required);
            const optional = rows.filter(([f]) => !f.required);
            form.replaceChildren(...required.map(([, label]) => label));
            if (!rows.length) form.append(el('p', 'muted', '此工具无需参数。'));
            if (optional.length) {
              const group = el('details', 'tool-optional', el('summary', '', '可选参数（' + optional.length + '）'),
                ...optional.map(([, label]) => label));
              group.open = !required.length || optional.some(([f]) => atPath(data, f.keys) !== undefined);
              form.append(group);
            }
          }
          raw.value = pretty(data);
          structured = useForm;
          edits.clear();
          form.hidden = !useForm;
          raw.hidden = useForm;
          showForm.setAttribute('aria-pressed', String(useForm));
          showJson.setAttribute('aria-pressed', String(!useForm));
          message.textContent = '';
        }
        function switchMode(useForm) {
          if (step || flow || structured === useForm) return;
          try { replace(readArgs(), useForm); }
          catch (e) { message.textContent = errorText(e); }
        }
        try { replace(args, structured); }
        catch (e) {
          replace(args, false);
          message.textContent = errorText(e);
        }
        const guide=id.startsWith('board.')?window.ecoWorkflow:null;
        function showEco(expected) {
          if(!guide || !valid())return;
          guide.render(about,{id,context:ui.context,
            current:()=>valid()&&!busy&&sameValues(expected,readArgs(false))?ui.context():null,
            open:next=>detail(next.id,'',next.args),notify:ui.notify});
        }
        showEco(args);
        if(routeSource&&id==='pcb.route'){
          panel.append(el('p','muted','来源 · '+title(routeSource.source)+' · 板面修订 '+routeSource.revision+'。本次路径复核须与这次试排一致。'),
            button('返回来源重新试排',()=>returnRouteSource(),'tool-link'));
        }
        if(id==='schematic.connections'){
          panel.append(el('p','muted','只读 · 每条手填唯一网名与走向。from、to 各含器件 ID、局部引脚 ID 和原样编号。'+
            '位置单位 10 mil。completed_ids 仅登记已核实、从第 0 条连续完成的导线。'));
          if(binding?.pins)panel.append(el('p','muted','来源图页修订 '+binding.pins.revision.slice(0,12)+'… · 请补齐 net 后再预检。'));
        }
        if(origin?.connection){
          panel.append(el('p','muted','第 '+origin.connection.index+' 项 · 索引从 0 开始 · '+
            origin.args.change.edit.net+'。请核对两端号码与折点。本步不保存，写入后请核对导线 ID 并重新预检整组。'));
          if(!writing)panel.append(button('返回接线清单',()=>{
            if(!valid()||busy)return;
            const list=window.connections.original(origin.connection);
            if(!list||!sameValues(origin.context,moduleContext())){
              message.textContent='活动工程或图页已改变，请先核对原目标。';
              return;
            }
            openList({id:'schematic.connections'},list);
          },'tool-link'));
        }
        if (origin && !writing) panel.append(el('p','muted','从查询结果带入 · '+(args.page_id??args.pcb_id)+
          ' · 修订 '+args.expected_revision.slice(0,12)+'…。请核对图元和拟改参数，手动执行预览。'+
          (kind==='replace_part'?' 换件需另填目标器件和料号，必须手选保存整页，将一并保存此页的其他待保存修改。':
            kind==='update_part'?' 仅填写要修改的字段，省略其他属性。':'')));
        if (planned) message.textContent = '已带入请求与计划标识，请核对后手动执行。';
        updateHint();

        async function execute() {
          if (busy || run.disabled || !valid()) return;
          let data;
          try {
            data = readArgs();
            validateArgs(active, data);
            if(id==='pcb.assembly_compare')assemblyArgs(data);
            checkOrigin(data);
            if(binding?.pins && (!sameValues(moduleContext(),binding.pins.scope) ||
               ['project','project_id','page_id','window_id'].some(k=>data[k]!==binding.pins.args[k])))
              throw new Error('引脚所在工程、窗口或图页已变化。请回到图页重新选取。');
            checkTree(data);
            checkPages(data);
            if (step) checkStep(step, binding.context, data);
            if (flow && (!sameValues(binding.context,moduleContext()) || !window.pcbSteps.check(flow,binding.context,data)))
              throw new Error('清单、参数或工程已改变，请重新读取。');
          } catch (e) {
            message.textContent = errorText(e);
            return;
          }
          const payload = { id, args: step?.args ?? data };
          const partContext=id==='parts.asset'||id==='parts.create_apply'?ui.context():null;
          assetPair?.sync(id,partContext??ui.context(),data);
          const substitutionContext=id==='schematic.substitution_batch'?moduleContext():null;
          const treeContext=id==='project.structure_preview'?moduleContext():null;
          const context = id === 'schematic.module' ? moduleContext() : null;
          const wiringContext = id==='schematic.connections'?moduleContext():null;
          const padContext=['pcb.route_bundle','pcb.route_pair','pcb.route_group','pcb.route_pads','pcb.arrange'].includes(id)?moduleContext():null;
          const listContext = ['pcb.route','pcb.placement'].includes(id) ? moduleContext() : null;
          const choiceContext = id === 'file.connections' ? () => ({path:ui.context().path || ''}) :
            id==='editor.save_scope'?pageContext:id.startsWith('board.')?boardContext:moduleContext;
          const selected=(reviewing || savingPages)?pageContext():null;
          let offered=null, reviewedPlan=null;
          const choices = ['parts.layout','board.compare_netlist','board.eco_review','parts.search','parts.inspect','parts.libraries','parts.assets','parts.asset','parts.instance','parts.compare','parts.select','parts.binding','file.connections','schematic.page','pcb.inspect','editor.tabs','editor.windows','editor.selection','editor.save_scope'].includes(id) ? {
            args:data, context:choiceContext(),endpoints,
            current:() => valid() && !busy && sameValues(readArgs(false),data) ? choiceContext() : null,
            open:next => {
              if(id==='schematic.page' && next.id==='schematic.connections'){
                return detail(next.id,'',next.args,undefined,{pins:{revision:next.pin_revision,
                  scope:choiceContext(),args:next.args}});
              }
              if (['schematic.page','pcb.inspect'].includes(id) && ['schematic.preview','pcb.preview'].includes(next.id)) {
                const origin={context:choiceContext(),args:parse(pretty(next.args))};
                return detail(next.id,next.kind,next.args,undefined,{origin});
              }
              if (next.id!=='editor.review_pages') return detail(next.id,next.kind,next.args);
              if (!offered || !pageSave.canSend(offered,next.id,next.args,ui.context()))
                return ui.notify('活动文档或保存范围已变化，请重新读取。','error');
              detail(next.id,'',offered.args,undefined,{pages:offered});
            },
            notify:ui.notify
          } : null;
          function summarize(node, value) {
            // A display failure must not hide the actual response or change its dispatch state.
            try {
              if (id==='editor.save_scope' && value?.review_request) {
                offered=pageSave.scope(value,data,choices.context);
                if(!offered) value={...value,review_request:null};
              }
              if (!value?.code && (reviewing && !reviewedPlan || savingPages && !pageSave.receipt(value,data,group))) return false;
              if (treeContext || writing && (value?.code || !['file.design', 'file.wiring'].includes(id))) {
                return window.renderOutcome(node, id, value, data,treePlan?.preview);
              }
              return window.renderResult(node, id, value, ui, data, choices);
            } catch {
              return false;
            }
          }
          function offerLookup(value, failed = false) {
            const followup=!failed && id==='review.drc_capture' && window.drcArchive?.receipt(value,data)
              ? {title:'查询这份留档',id:'review.drc_compare',args:{current:{path:value.output,sha256:value.sha256}}}
              : !failed && id==='file.manifest' && value?.readback_verified===true && value.output===data.output &&
                typeof data.path==='string' && /^[0-9a-f]{64}$/.test(value.manifest_sha256) && !value.code && !value.error
              ? {title:'填写交付核对',id:'file.verify',args:{path:data.path,manifest_path:value.output,manifest_sha256:value.manifest_sha256}}
              : null;
            if (followup) {
              const open=button(followup.title,()=>{
                if (!valid() || busy || open.parentNode!==actions) return;
                try {
                  if(!sameValues(data,readArgs(false))) throw new Error('表单已变更，请核对回执。');
                  ui.go('tools',{id:followup.id,args:followup.args});
                } catch(e) { message.textContent=errorText(e); }
              },'primary');
              actions.append(open);
              return;
            }
            const target = resultTarget(id, data, value, failed);
            if (!target) return;
            const files = target.view === 'files';
            const stale=failed && value?.code==='stale_plan';
            const open = button(files ? '查看新工程' : stale?'按计划号核对本机状态':'查看操作回执', () => {
              if (valid() && !busy && open.parentNode === actions) ui.go(target.view, target.initial);
            }, 'primary');
            open.title = files ? '读取输出目录并按写出指纹复核，不会打开桌面编辑器。' :
              stale ? '计划可能在登记前失效，也可能已有拒绝回执。仅读取本机记录，不会再次派发。' :
              '按此次计划编号只读查询本机状态，不会再次派发。';
            actions.append(open);
          }
          const problem = ui.preflight(writing ? 'write' : 'read', payload);
          if (problem) {
            message.textContent = problem + '请求未派发。';
            return;
          }
          busy = true;
          panel.inert = true;
          back.disabled = true;
          actions.inert = true;
          message.textContent = '';
          let sent = false;
          let ecoTicket=null;
          try {
            if (writing) {
              const scope = step && '只提交' + stepLabel(step) +
                '\n' + pretty(step.preview.step);
              const pageList=group && pageSave.summary(group).join('\n');
              const description = [channels[info.channel] + ' · ' + id, scope, pageList, effect(id, data,treePlan?.preview), explanation].filter(Boolean).join('\n') +
                (reviewing?'\n\n请核对清单和参数。确认后立即切换标签并读取各页。\n\n':
                  '\n\n请核对本次操作、目标与完整参数。确认后立即提交一次写入请求。\n\n') + pretty(payload);
              const confirmed = await ui.confirm(reviewing?'确认切换标签 · 本步不保存':'确认写入 · ' + title(id), description);
              if (confirmed !== true || !valid()) return;
              const reviewed = readArgs();
              checkOrigin(reviewed);
              checkTree(reviewed);
              if(selected && !sameValues(selected,pageContext())) throw new Error('当前工程或活动页已变化，未发送请求。');
              checkPages(reviewed);
              if (step) checkStep(step, binding.context, reviewed);
              else if (!sameValues(reviewed, data)) {
                message.textContent = '确认期间参数已改变，未提交写入。';
                return;
              }
            }
            actions.replaceChildren();
            output.replaceChildren(el('div', 'empty', reviewing?'正在逐页切换并核对，请勿操作编辑器…':writing ? '已提交写入，正在等待结果…' : '正在读取…'));
            sent = true;
            ecoTicket=guide?.begin(id,data,ui.context());
            const {value:response, exact} = await ui.call(writing ? 'write' : 'read', payload, writing, true);
            if(ecoTicket){
              const matched=guide.observe(ecoTicket,id,valid()&&exact===undefined?response:null,data,ui.context());
              ecoTicket=null;
              if(matched && id==='board.capture_schematic')window.boardCompare?.remember(response,data);
            }
            if (!valid()) return;
            if(reviewing && exact===undefined && sameValues(selected,pageContext()) && sameValues(data,readArgs(false)))
              reviewedPlan=pageSave.review(response,data,selected,group);
            if (id==='editor.viewport' && exact===undefined) {
              const capture=window.nativeMap.viewport(response,data);
              if(!capture) {
                output.replaceChildren(el('p','tool-error','当前视口与文档或图像信息不符，请核对文档。'));
                return;
              }
              window.showViewport(output,capture);
              const copyInfo=action('复制图像信息','copy',()=>
                copy(pretty(capture.info),output,()=>valid()&&!busy&&copyInfo.parentNode===actions));
              copyInfo.title='仅复制元数据，不含图片。';
              actions.append(copyInfo);
              return;
            }
            const content = exact ?? pretty(response);
            const rawResult = el('pre', 'mono', content);
            const summary = el('div');
            if(routeSource&&(id==='pcb.route'&&(exact!==undefined||
              !window.routePair?.matches(routeSource,moduleContext(),readArgs(false),response))||
              id==='pcb.preview'&&(exact!==undefined||response?.revision!==routeSource.revision||
                !window.routePair?.matches(routeSource,moduleContext(),flow.template)||!sameValues(readArgs(false),data)))){
              output.replaceChildren(el('p','tool-error',staleRoute),
                el('details','tool-original',el('summary','','查看本次原始结果'),rawResult));
              return;
            }
            if (exact !== undefined) {
              output.replaceChildren(el('p', 'muted', '结果包含超出界面精确表示范围的整数。保留原始 JSON，停用概览和自动填参。'), rawResult);
            } else if (summarize(summary, response)) {
              const original = el('details', 'tool-original', el('summary', '', '查看原始 JSON'), rawResult);
              output.replaceChildren(summary, original);
            } else {
              output.replaceChildren(rawResult);
              if (id==='project.structure_apply')
                output.prepend(el('p','muted','无法把本次回执与提交的工程目标核对一致。请先按原计划编号查询操作记录，避免重复写入。'));
              if (reviewing || savingPages) output.prepend(el('p','muted',reviewing?
                '无法核对完整页序、窗口、原页或计划。未带入保存，请重新检查全部相关标签。':
                '未能核对多页保存回执，请按原计划号查询操作记录，勿重复保存。'));
            }
            const copyResult = action('复制完整结果', 'copy', () =>
              copy(content, output, () => valid() && !busy && copyResult.parentNode === actions));
            copyResult.title = '复制完整结果，可能包含本机路径、工程内容和计划标识。';
            actions.append(copyResult);
            if (exact !== undefined) return;
            if(partContext) {
              const currentPart=()=>valid() && !busy ? {args:readArgs(false),context:ui.context()}:null;
              const openPart=next=>detail(next.id,'',next.args);
              if(id==='parts.asset')assetPair?.attach(actions,response,data,partContext,currentPart,openPart,ui.notify);
              if(id==='parts.create_apply')libraryCreate?.attachResume(actions,response,data,partContext,currentPart,openPart,ui.notify);
            }
            if (id==='editor.save_scope' && summary.parentNode===output) {
              window.exportChoices?.attach(summary,ui,data,response,choices.current,(next,args)=>{
                if(valid() && !busy) detail(next,'',args);
              });
            }
            if (id==='editor.save_scope' && response?.review_request && !offered)
              output.prepend(el('p','muted','无法一致核对窗口、原理图、标签和关联页序。请刷新桌面工程并重新检查保存范围。'));
            if (reviewing) {
              if(reviewedPlan) {
                const take=button('带入关联页保存',()=>{
                  if(!valid() || busy || take.parentNode!==actions) return;
                  try {
                    if(!sameValues(data,readArgs()) || !pageSave.canSend(reviewedPlan,reviewedPlan.id,reviewedPlan.args,ui.context()))
                      throw new Error('计划已过期或工程与页序已变化，请重新检查保存范围。');
                    detail(reviewedPlan.id,'',reviewedPlan.args,undefined,{pages:reviewedPlan});
                  } catch(e){ take.disabled=true;message.textContent=errorText(e); }
                },'primary');
                actions.append(take);
                expire(take,reviewedPlan.expires);
              }
              return;
            }
            if(!guide && id==='board.capture_schematic') window.boardCompare?.remember(response,data);
            if(id==='parts.create_apply'||id==='parts.link_apply'||id==='parts.place_apply'){
              const next=libraryPlace?.target(response,data,ui.context());
              if(next){
                const place=button(id==='parts.place_apply'?'预览再放一个实例':'预览放置自建器件',()=>{
                  if(!valid()||busy||place.parentNode!==actions)return;
                  try{
                    if(!sameValues(readArgs(false),data) ||
                        !sameValues(libraryPlace.target(response,data,ui.context()),next))
                      throw new Error('器件回执、工程窗口或图页已变化，请重新核对。');
                    detail(next.id,'',next.args);
                  }catch(e){place.disabled=true;message.textContent=errorText(e);}
                },'tool-link');
                actions.append(place);
              }
            }
            if (wiringContext) {
              const request=()=>{
                if(!sameValues(wiringContext,moduleContext()) || !sameValues(readArgs(false),data) ||
                  binding?.pins && response?.revision!==binding.pins.revision)return null;
                return window.connections?.target(data,response,data,wiringContext);
              };
              if(request()){
                const open=button('带入第一条待处理接线',()=>{
                  if(!valid() || busy || open.parentNode!==actions)return;
                  try{
                    const draft=request();
                    if(!draft)throw new Error('清单、目标或修订已变化，请重新预检。');
                    const origin={context:wiringContext,args:parse(pretty(draft.args)),connection:draft};
                    detail(draft.id,draft.kind,draft.args,undefined,{origin});
                  }catch(e){message.textContent=errorText(e);}
                },'primary');
                actions.append(open);
              }else if(response?.state==='ready'){
                output.prepend(el('p','muted','参数、目标、读取修订或本步证据无法与清单一致核对，请重读并预检。'));
              }
              return;
            }
            if (substitutionContext) {
              const groups=window.batchSubstitution?.choices;
              for(const {start,end,preview} of groups?.(response,data,data,substitutionContext)??[]){
                const take=button('带入第 '+(start+1)+' 至 '+(end+1)+' 项预览',()=>{
                  if(!valid()||busy||take.parentNode!==actions)return;
                  try {
                    const scope=moduleContext();
                    const choice=groups(response,data,readArgs(),scope).find(g=>g.start===start);
                    if(!choice||!sameValues(scope,substitutionContext)||!sameValues(choice.preview,preview))
                      throw new Error('预检目标或图页已变化，请重新核对。');
                    detail('schematic.preview','replace_parts',choice.preview.args);
                  } catch(e){message.textContent=errorText(e);}
                });
                actions.append(take);
              }
              return;
            }
            if (padContext && id!=='pcb.arrange' &&
                (padContext.project_id!==data.project_id || padContext.pcb_id!==data.pcb_id ||
                 !sameValues(padContext,moduleContext()) || !sameValues(readArgs(false),data))) {
              output.prepend(el('p','tool-error',staleRoute));
              return;
            }
            if (padContext && ['pcb.route_group','pcb.route_pair','pcb.route_bundle'].includes(id)) {
              const paired=id!=='pcb.route_group';
              const planner=id==='pcb.route_bundle'?window.routeBundle:window.routePair;
              const takeGroup=window.pcbSteps?.groupRoutes;
              const pair=paired?planner?.target(id,response,data,data,padContext):null;
              const routes=paired?(pair?[{index:pair.lane_index,route:pair}]:[]):takeGroup?.(id,response,data,data,padContext)??[];
              for(const {index,route} of routes){
                const take=button('复核第 '+(index+1)+' 条 · '+route.args.net.slice(0,28),()=>{
                  if(!valid()||busy||take.parentNode!==actions)return;
                  try {
                    const current=moduleContext();
                    const source=window.routePair?.bind(id,response,data,readArgs(),current,index);
                    if(!source || !sameValues(padContext,current)||!sameValues(route.args,source.args))
                      throw new Error('试排参数或工程已改变，请重新读取。');
                    detail('pcb.route','',source.args,undefined,{routeSource:source});
                  } catch(e){message.textContent=errorText(e);}
                });
                actions.append(take);
              }
              return;
            }
            if (padContext) {
              const arrange=id==='pcb.arrange';
              const takeDraft=arrange?window.pcbSteps?.arrangementTarget:window.pcbSteps?.padRouteTarget;
              if (takeDraft?.(id,response,data,data,padContext)) {
                const take=button(arrange?'带入摆件清单':'带入手动布线清单',()=>{
                  if(!valid()||busy||take.parentNode!==actions)return;
                  try {
                    const route=takeDraft(id,response,data,readArgs(),moduleContext());
                    if(!route || !sameValues(padContext,moduleContext()) || !sameValues(data,readArgs()))
                      throw new Error('草稿参数或工程已改变，请重新读取。');
                    if(arrange)detail(route.id,undefined,route.args);
                    else{
                      const source=window.routePair?.bind(id,response,data,readArgs(),moduleContext());
                      if(!source||!sameValues(source.args,route.args))throw new Error(staleRoute);
                      detail('pcb.route','',source.args,undefined,{routeSource:source});
                    }
                  } catch(e){message.textContent=errorText(e);}
                },'primary');
                actions.append(take);
              }
              return;
            }
            if (listContext) {
              const proposed=window.pcbSteps?.target(id,response,data,data,listContext);
              if (proposed) {
                const take=button('带入本步预览',()=>{
                  if(!valid()||busy||take.parentNode!==actions)return;
                  try {
                    if(!sameValues(listContext,moduleContext()) || !sameValues(readArgs(),data))
                      throw new Error('清单或工程已改变，请重新读取。');
                    if(routeSource&&(!window.routePair.matches(routeSource,moduleContext(),readArgs(),response)||
                      proposed.args.expected_revision!==routeSource.revision))throw new Error(staleRoute);
                    detail('pcb.preview',proposed.kind,proposed.args,undefined,{flow:proposed,context:listContext,routeSource});
                  } catch(e){message.textContent=errorText(e);}
                },'primary');
                actions.append(take);
              } else if(response?.state==='ready') output.prepend(el('p','muted','本步与清单或当前工程不一致，请核对完整结果。'));
              return;
            }
            if (step?.workflow) {
              const next=sameValues(readArgs(false),data) && window.pcbSteps.resume(step,payload.args,response);
              if (!next) {
                output.prepend(el('p','muted','无法核对写入结果，请先复核本步回执与原板。'));
                return;
              }
              const continuation=()=>{
                if(!routeSource || !sameValues(readArgs(false),data))return null;
                const verified=window.pcbSteps.resume(step,payload.args,response);
                if(!verified || !sameValues(next,verified))return null;
                return window.routePair?.continueRoute?.(routeSource,moduleContext(),verified);
              };
              const canContinue=!!continuation();
              if(canContinue){
                const follow=button('继续已核实的这条路径',()=>{
                  if(!valid() || busy || follow.parentNode!==actions)return;
                  const form=continuation();
                  if(!form)return ui.notify(staleRoute,'error');
                  detail(form.id,'',form.args,undefined,{routeSource:form.routeSource});
                },'primary');
                actions.append(follow);
                output.prepend(el('p','muted','保留本条路径的拐点、已完成图元和写后修订。下一步先重新读板，不会自动写入。'));
              }
              const resume=button(canContinue?'返回来源重新试排':routeSource?'带回来源重新预检':'带回清单复查',()=>{
                if (!valid() || busy || resume.parentNode!==actions)return;
                if(routeSource)returnRouteSource(next);
                else openList(step.workflow,next);
              },canContinue?'':'primary');
              actions.append(resume);
              return;
            }
            if (step) {
              const next = sameValues(readArgs(false), data) && window.moduleFlow.moduleContinue(step, payload.args, response);
              if (!next) {
                output.prepend(el('p', 'muted', '无法核实本步写入回执，请查阅该计划的实际状态并核对图页。'));
                return;
              }
              const resume = button('带回模块模板', () => {
                if (valid() && !busy && resume.parentNode === actions) openTemplate(next);
              }, 'primary');
              actions.append(resume);
              return;
            }
            if (writing) offerLookup(response);
            if (writing && origin?.connection) {
              const resumeList=()=>sameValues(origin.context,moduleContext()) && sameValues(readArgs(false),data) &&
                window.connections.resume(origin.plan,payload.args,response);
              if(!resumeList()){
                output.prepend(el('p','muted','未能将导线回执与本步计划和当前目标核对一致。请查看回执并检查图页，勿重复写入。'));
                return;
              }
              const resume=button('带回接线清单',()=>{
                if(!valid()||busy||resume.parentNode!==actions)return;
                try{
                  const next=resumeList();
                  if(!next)throw new Error('目标或参数已变化，请核对图页和回执。');
                  openList({id:'schematic.connections'},next);
                }catch(e){message.textContent=errorText(e);}
              },'primary');
              actions.append(resume);
              return;
            }
            if (context && !writing) {
              if (response?.complete === true) return;
              const next = window.moduleFlow?.moduleTarget(data, response, data);
              if (!next) {
                output.prepend(el('p', 'muted', '无法核对模块本步计划或计划已过期，请核对结果后重新读取。'));
                return;
              }
              const take = button('带入本步写入', () => {
                if (!valid() || busy || take.parentNode !== actions) return;
                try {
                  if (!sameValues(readArgs(), next.template)) throw new Error('模板已变更，请重新读取。');
                  checkStep(next, context, next.args);
                  detail(next.id, next.kind, next.args, undefined, { step:next, context });
                } catch (e) { message.textContent = errorText(e); }
              }, 'primary');
              actions.append(take);
              return;
            }
            const plan=!writing && origin?.connection && window.connections?.bind(origin.connection,response);
            if(!writing && origin?.connection && !plan){
              output.prepend(el('p','muted','预览的目标、修订、计划或引脚路径与预检不符，请返回接线清单重新预检。'));
              return;
            }
            const transfer = current => previewTarget(id, writing, response, data, current, Date.now() / 1000, ui.context());
            if (transfer(data)) {
              if (id === 'pcb.preview') {
                const note = effect(id, response.request, response.before);
                if (note) output.prepend(el('p', 'muted', note));
              }
              actions.append(button('带入写入参数', () => {
                try {
                  if (!valid() || busy) return;
                  const reviewed=readArgs();
                  checkOrigin(reviewed);
                  const next = transfer(reviewed);
                  if (!next) throw new Error('计划已过期或参数已变更，请重新预览。');
                  if (origin?.connection) {
                    if(next.id!=='schematic.apply'||!sameValues(plan,next.args))throw new Error('计划已变化，请重新预览。');
                    detail(next.id,kind,next.args,undefined,{origin:{...origin,plan}});
                  } else if (treeContext) {
                    if(!sameValues(treeContext,moduleContext())) throw new Error('当前工程或活动图纸已变化，请重新预览。');
                    detail(next.id,next.args.request.kind,next.args,undefined,undefined,{preview:response,submitted:data,context:treeContext});
                  } else if (flow) {
                    const nextStep=window.pcbSteps.apply(flow,moduleContext(),response,next,Date.now()/1000);
                    if (!nextStep || !sameValues(moduleContext(),binding.context)) throw new Error('PCB 清单与预览信息不符，请回到清单重新读取。');
                    detail(next.id, kind, next.args, undefined,{step:nextStep,context:binding.context,routeSource});
                  } else detail(next.id, kind, next.args,undefined,origin?{origin}:undefined);
                } catch (e) { message.textContent = errorText(e); }
              }));
            } else if (treeContext) {
              output.prepend(el('p','muted','无法核对工程预览或计划已过期，请核对原始结果后重新预览。'));
            } else if (id === 'pcb.preview') {
              output.prepend(el('p', 'muted', '无法核对当前 PCB 预览或计划已过期，未带入写入参数。请核对原始结果后重新预览。'));
            }
            const nextPage = () => id === 'pcb.drc' ? drcPage(data, response) :
              id === 'schematic.drc' ? window.nextSchematicDrc?.(data, response) :
                window.boundReadPage?.(id, data, response);
            const keywordPage=id==='parts.assets';
            if (!writing && (keywordPage || Number.isSafeInteger(response?.next_offset) && response.next_offset >= 0)
                && active.some(f => f.keys.length === 1 && f.key === (keywordPage?'page':'offset')) && nextPage()) {
              actions.append(button('带入下一页', () => {
                try {
                  const args = readArgs();
                  if (!sameValues(args, data)) throw new Error('参数已变更，请先重新读取。');
                  const following = nextPage();
                  if (!following) throw new Error('无法核实分页目标，请重新读取首页。');
                  replace(following, structured);
                  invalidate();
                  updateHint();
                  dirty = true;
                  ui.notify(id === 'pcb.drc' ? '已带入同一批次，请手动读取上次结果。' :
                    id === 'schematic.drc' ? '已带入检查批次，执行检查后复核下一页。' : keywordPage ? '已保留库和关键字，请手动查下一页。结果可能为空。' : '已带入原目标和偏移量。内容和顺序可能变化，请手动读取下一页。');
                } catch (e) { message.textContent = errorText(e); }
              }));
            }
          } catch (e) {
            if (valid()) {
              if (e?.notSent) sent = false;
              if(ecoTicket)guide.observe(ecoTicket,id,e?.code?{code:e.code}:null,data,ui.context());
              output.replaceChildren(el('div', 'tool-error', info.channel==='plugin' && ui.pluginError ? ui.pluginError(e) : errorText(e)));
              if (writing || id === 'schematic.drc') {
                const details = el('div');
                if (summarize(details, e)) output.prepend(details);
              }
              if (e?.notSent) output.append(el('p', 'muted', '请求未派发。请检查后重试。'));
              if (writing && sent) {
                output.append(el('p', 'muted', '请先核对目标的实际状态。结果不明时不要重复写入。'));
                if (!step) offerLookup(e, true);
              }
            }
          } finally {
            busy = false;
            panel.inert = false;
            if(sent)showEco(data);
            actions.inert = false;
            back.disabled = false;
            // 每次提交后锁住该页写入口，避免重复提交或盲目重试。
            if (writing && sent) {
              if(id==='editor.save' && ui.context().project_id===data.request?.project_id && data.request.after_save!=='stay') {
                ui.invalidateDirectory?.(data.request);
                ui.notify('保存并关闭或重开后，请在桌面工程页核对活动文档。');
              }
              if (savingPages || (reviewing && !reviewedPlan)) {
                const request=data.request??data;
                if(ui.context().project_id===request.project_id)ui.invalidateDirectory?.(request);
                ui.notify('已提交逐页操作。标签可能已切换，请核实结果与当前文档。');
              }
              if (id === 'editor.navigate' && ui.context().project_id === data.project_id) {
                ui.invalidateDirectory?.(data);
                ui.notify('切换文档后请在桌面工程页核对新的活动文档。');
              }
              if (id === 'project.page_apply' && ui.context().project_id === data.request?.project_id) {
                ui.disconnect();
                ui.notify('图页操作已提交，请重新读取工程目录核对当前活动页。');
              }
              if (id==='project.structure_apply' && ui.context().project_id===data.request?.project_id) {
                ui.invalidateDirectory?.(data.request);
                ui.notify('工程操作已提交，请先核对回执，再到桌面工程页刷新目录和活动图纸。');
              }
              run.disabled = true;
              for (const node of panel.querySelectorAll('input,select,textarea,button')) node.disabled = true;
              if(reviewing) message.textContent=reviewedPlan?
                '已确认切回原活动页，尚未保存。请核对结果，再手动带入关联页保存。':
                '未能完整核对关联页。请检查当前文档和活动标签，不要直接重试。';
              else message.textContent = step?.workflow ? '本步已提交。请核对结果，回到清单后仍需手动读取。' : step ? '本步已提交。请核对结果，回到模板后仍需手动读取。' :
                '本页已提交写入。请核对结果，如需新操作请从工具列表重新进入。';
              if (step && valid()) {
                const lookup = button('查看本步回执', () => {
                  if (valid() && !busy && lookup.parentNode === actions) ui.go('records', {plan_id:step.args.plan_id});
                });
                actions.append(lookup);
              }
            }
          }
        }
      } catch (e) {
        if (!valid()) return;
        area.replaceChildren(el('div', 'panel empty', errorText(e),
          binding?.origin?.connection && !binding.origin.plan && sameValues(binding.origin.context,moduleContext()) ?
            button('返回接线清单',()=>openList({id:'schematic.connections'},window.connections.original(binding.origin.connection))) :
          binding?.origin ? button('返回工具列表',()=>list(true)) :
          binding?.pages ? button('重新检查保存范围',()=>detail('editor.save_scope')) :
          binding?.routeSource ? button('回到来源重新试排',()=>{
            const form=window.routePair?.sourceForm(binding.routeSource,moduleContext());
            if(form)detail(form.id,'',form.args);
            else list(true);
          }) :
          binding?.flow || binding?.step?.workflow ? button('返回清单',()=>openList(binding.flow??binding.step.workflow)) :
          binding ? button('返回原模板', () => openTemplate(binding.step.template)) :
            button(kind ? '查看完整参数' : '重新获取参数', () => detail(id, '', seed))));
      }
    }

    if (initial.id) detail(initial.id, initial.kind, initial.args);
    else list();
  };
})();
