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
    'schematic.preview schematic.export pcb.preview pcb.export'].join(' '), {
    project: ['桌面工程名称', '填写用户已打开的可见窗口中的完整工程名。需要唯一匹配的窗口。'],
    project_id: ['桌面工程标识', '使用工程文档目录中的工程 UUID，名称与标识须指向同一工程。']
  });
  add(pageTools + ' schematic.preview schematic.export project.page_preview', {
    page_id: ['当前图页标识', '填写桌面当前活动原理图页的 UUID，用于核对操作前的目标。']
  });
  add(boardTools + ' pcb.preview pcb.export', {
    pcb_id: ['当前 PCB 标识', '使用活动 PCB 文档的 UUID，注意与逻辑板标识区分。']
  });
  add('project.documents', {
    kind: ['文档类别', '仅筛选返回的文档行，工程统计和当前活动文档保持原范围。'],
    name: ['文档名称片段', '按名称包含关系筛选，忽略大小写。同名文档可用标识区分。']
  });
  add('project.page_preview', {
    schematic_id: ['所属原理图标识', '填写当前图页所属原理图的 UUID。新页会与当前页同属一张原理图。'],
    name: ['新图页名称', '在所属原理图内唯一，最多 80 个字符，首尾不留空白。']
  });
  add('schematic.page', {
    component_id: ['图页组件标识', '仅在 pins 视图填写，使用同页 components 返回的原语 id。'],
    properties: ['包含自定义属性', '仅用于 components 视图。']
  });
  add('schematic.audit', {
    grid: ['检查网格步长', '填正整数，单位为 10 mil，原点为 (0,0)。省略时不做偏离网格检查。']
  });
  add('pcb.inspect', {
    component_id: ['封装实例标识', '仅用于 pads 视图。填写后只查看该实例的焊盘。'],
    net: ['网络名', '精确匹配。查找空网名时在 JSON 中填空字符串，留空表单会省略此项。']
  });
  add('pcb.drc', {
    mode: ['检查方式', 'run 会运行检查并刷新编辑器结果。last 仅读取上次结果，可能早于当前修改。']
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
  add('schematic.preview pcb.preview', {
    change: ['单项变更', '可先选定操作以展开字段，或按参数结构填写一项带 kind 的 JSON 对象。'],
    save: ['执行时保存整个文档', '预览不保存。执行时选择保存会一并保存文档中已有的待保存修改。']
  });
  add('schematic.preview', {
    save: ['执行时必须保存', '此操作要求选择“是”。执行会保存整个图页，包括已有待保存修改。']
  }, 'replace_part save_document');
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
    'change.edit.points': ['导线路径', '按顺序填写 2 到 16 个整数坐标对 [x,y]，单位为 10 mil。水平与竖直线段交替，不可自交或自接触。'],
    'change.edit.pins': ['接触的引脚', '逐个声明接触端点的 component_id 和 pin_id，最多两对。不得接触禁连引脚。']
  }, 'add_wire');
  add('schematic.preview', {
    'change.edit.points': ['图形顶点', '填 3 到 64 个整数坐标对 [x,y]，单位为 10 mil。相邻点不能相同，图形不作为导线。']
  }, 'add_polygon');
  add('schematic.preview', {
    'change.edit.id': ['完整导线标识', '按图页导线原语 id 操作，范围包含整条导线及其分支。']
  }, 'rename_wire remove_wire');
  add('pcb.preview', {
    'change.layer': ['信号层编号', '须为启用且未锁定的信号层。顶层 1、底层 2、内层 15 到 44。']
  }, 'add_track add_pour_rect');
  add('pcb.preview', {
    'change.layer': ['丝印层编号', '顶层丝印填 3，底层丝印填 4。'],
    'change.font_size': ['文字大小', '填正数，单位为 mil。']
  }, 'add_text');
  add('pcb.preview', {
    'change.net': ['网络名', '精确匹配已有网络。未分配网络请在 JSON 中填空字符串，编辑器可能初始化空网络及规则。']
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
    other_path: ['对比工程路径', '作为变更后的一侧，填写第二份 .eprj3 入口或工程目录的绝对路径。']
  });
  add('file.records', {
    record_id: ['记录外层标识', '按 JSON 字符串或整数填写。文本 "1" 和数字 1 是不同标识。'],
    history: ['包含历史记录', '开启后按文件和行号返回物理记录，包括文档头、冲突及删除记录。'],
    include_large_data: ['显示大记录内容', '要读取超过 16 KiB 的记录内容，需指定 document_id 并将 limit 设为 1。']
  });
  add('file.review file.connections file.preview file.wiring_preview', {
    document_id: ['图页文档标识', '使用该文件工程内 SCH_PAGE 文档的 UUID。']
  });
  add('file.library', {
    document_id: ['内嵌文档标识', '查看引脚用符号标识，焊盘用封装标识，属性和模型用器件标识。']
  });
  add('file.library file.compare_library', {
    number: ['引脚或焊盘编号', '按文本填写，保留前导零。']
  });
  add('file.compare_library', {
    device_id: ['原器件标识', '从第一份工程的内嵌库中选择 DEVICE 文档 UUID。'],
    other_device_id: ['对比器件标识', '从第二份工程的内嵌库中选择 DEVICE 文档 UUID。']
  });
  add('file.export', {
    scope: ['导出范围', 'project 跳过已删除、状态未定和冲突图页。page 只导出指定图页。至少需要一个符合条件的图页。'],
    document_id: ['导出图页标识', '仅选择 page 时必填，使用有效的 SCH_PAGE 文档 UUID。选择 project 时省略。'],
    output: ['新导出文件', '在源工程目录外指定新的 .csv 或 .json 绝对文件路径，父目录须已存在。']
  });
  add('file.preview file.wiring_preview file.board_preview', {
    output_dir: ['新副本目录', '填写源工程之外尚不存在的绝对目录路径。父目录须已存在，执行时保留原工程。']
  });
  add('file.preview', {
    record_id: ['目标记录标识', '填写 TEXT 或 ATTR 自身的外层标识，勿填所属组件标识。'],
    attribute_key: ['属性名', '只在替换 ATTR 时填写，须与原属性名完全一致。'],
    old_value: ['原始文本值', '须与记录当前的 data.value 字符串完全一致。']
  });
  add('file.create_preview', {
    output_dir: ['新工程目录', '填写尚不存在的绝对目录路径。父目录须已存在，末级目录名同时用作工程名和入口文件名。'],
    schematic: ['原理图名称', '同时用作逻辑板名称。新工程不生成 PCB。'],
    pages: ['图页列表', '至少一页，标题忽略大小写后仍须唯一。文字与导线坐标用整数，单位为 10 mil，Y 轴向上。']
  });
  add('file.design_preview', {
    page: ['放置图页名称', '须与新工程图页列表中的一个标题完全一致。'],
    designator: ['实例位号', '用英文字母后接数字，例如 U1。'],
    x: ['符号中心 X', '图页整数坐标，单位为 10 mil。'],
    y: ['符号中心 Y', '图页整数坐标，单位为 10 mil。'],
    terminals: ['引脚与焊盘对', '1 到 1024 对，编号唯一。引脚位置相对符号中心，单位为 10 mil。封装内焊盘位置与尺寸用 mil，焊盘不能接触。']
  });
  add('file.wiring_preview', {
    'change.start': ['导线起点', '填整数对 [x,y]，单位为 10 mil，Y 轴向上。网名标注位于起点。'],
    'change.end': ['导线终点', '填不同于起点的整数对 [x,y]，单位为 10 mil，Y 轴向上。仅新增一条直线段。']
  }, 'add_wire');
  add('file.wiring_preview', {
    'change.wire_id': ['导线标识', '取文件连接分析 segments 视图中的 wire_id。'],
    'change.old_net': ['原网名', '须与该导线当前的 NET 属性完全一致。']
  }, 'rename_wire remove_wire');
  add('file.board file.board_preview', {
    document_id: ['PCB 文档标识', '使用文件内 PCB 文档的 UUID，注意与逻辑板或封装标识区分。']
  });
  add('file.board_preview', {
    record_id: ['板级原语标识', '填写独立 LINE、VIA 或 STRING 的外层标识，限 1 到 16 位小写英文字母或数字。']
  });
  add('file.board_preview', {
    'change.layer_id': ['信号层编号', '按文件板层记录填写。顶层 1、底层 2、内层信号层 15 到 46。'],
    'change.old_width_mil': ['原线宽', '填写原走线的准确宽度，单位为 mil。'],
    'change.new_width_mil': ['新线宽', '填不同于原线宽的正数，单位为 mil。']
  }, 'line_width');
  add('file.board_preview', {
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
