(() => {
  'use strict';

  // 仅生成通用表格的纯文本模型。原始属性、变换值和复合键均不进入表格。
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const nullable = s => s === null || text(s);
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const known = (table, key) => text(key) && Object.hasOwn(table, key);
  const show = s => {
    if (!text(s)) return '—';
    if (/^\s*data:/i.test(s)) return '数据已省略';
    if (s.length > 120) return s.slice(0, 119) + '…';
    return s === s.trim() && !/\s\s|[\r\n\t]/.test(s) ? s : JSON.stringify(s);
  };
  const location = r => text(r?.document_id) && text(r.file) && count(r.line) && r.line > 0 &&
    !/(^[/\\]|:|(^|[/\\])\.\.([/\\]|$))/.test(r.file) ? show(r.file) + ' 第 ' + r.line + ' 行' : null;
  const pcb = r => 'PCB ' + show(r.document_id);

  const reasons = {
    missing_document: '找不到器件文档', wrong_type: '文档类型不符', deleted: '器件已删除',
    conflict: '器件文档冲突', missing_metadata: '缺少器件元数据', ambiguous_metadata: '器件元数据不唯一',
    unsupported_device_attribute: '不支持内联器件引用', missing_device_reference: '无器件引用',
    ambiguous_or_invalid_device_reference: '器件引用有歧义或无效',
    separate_model_attributes: '存在独立模型属性，来源未判定',
    missing_attributes: '缺少属性集', invalid_attributes: '属性集无效'
  };
  const modelNames = { absent: '未声明模型', invalid: '模型值无效', value_omitted: '模型值已省略' };
  const formats = {
    absent: '未声明变换', nine_numbers: '变换含九个数值', unsupported_matrix: '矩阵格式未支持',
    invalid: '变换格式无效', value_omitted: '变换值已省略', unknown_format: '变换格式未知'
  };
  function declaration(d, instance, row) {
    if (!d || !text(d.status)) return null;
    const src = d.source;
    const hasRecord = ['present', 'missing_attributes', 'invalid_attributes'].includes(d.status);
    if (hasRecord) {
      if (!location(src) || src.field !== (instance ? 'attrs' : 'attributes')) return null;
      if (instance ? src.document_id !== row.document_id || src.file !== row.file || src.line !== row.line
        : src.document_id !== row.device_id || !row.device_resolved) return null;
    } else if (src !== null || instance !== (d.status === 'separate_model_attributes')) return null;
    const lines = [];
    if (d.status === 'present') {
      if (d.model_status === 'declared') {
        if (!text(d.model_id) || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(d.model_id)) return null;
        lines.push(d.model_id);
      } else {
        if (d.model_id !== null || !known(modelNames, d.model_status)) return null;
        lines.push(modelNames[d.model_status]);
      }
      if (!known(formats, d.transform_format)) return null;
      lines.push(formats[d.transform_format]);
    } else {
      if (!known(reasons, d.status) || d.model_status !== 'unavailable' ||
          d.model_id !== null || d.transform_format !== 'unavailable') return null;
      lines.push(reasons[d.status], '模型与变换不可核对');
    }
    if (!instance && row.device_id) lines.push('器件 ' + show(row.device_id));
    if (!instance && src) lines.push(location(src));
    return lines;
  }

  function component(r) {
    const e = r?.model_evidence;
    if (!location(r) || r.type !== 'COMPONENT' || e?.model_loaded !== false ||
        e.geometry_checked !== false || e.assembly_checked !== false ||
        ![r.x, r.y, r.angle].every(n => n === null || Number.isFinite(n)) ||
        !(r.layer_id === null || Number.isSafeInteger(r.layer_id))) return null;
    const linked = text(r.id) && new TextEncoder().encode(r.id).length <= 512;
    if (linked && (![r.designator, r.name, r.value, r.device_id, r.footprint_id].every(nullable) ||
        ![r.device_resolved, r.footprint_resolved, r.has_pad_net_key].every(v => typeof v === 'boolean') ||
        (r.device_resolved && !r.device_id) || (r.footprint_resolved && !r.footprint_id))) return null;
    if (!linked && (r.device_resolved !== undefined || !(r.id === null || typeof r.id === 'string' ||
        Number.isFinite(r.id)))) return null;
    const a = declaration(e.instance, true, r);
    const b = declaration(e.device, false, r);
    if (!a || !b) return null;
    const x = e.instance.model_id;
    const y = e.device.model_id;
    const comparison = x && y ? (x === y ? 'same_id' : 'different_id') : 'unavailable';
    if (comparison !== e.reference_comparison) return null;
    const match = { same_id: '标识相同', different_id: '标识不同', unavailable: '无法对照' };
    const position = r.x === null || r.y === null ? '坐标不全' : '(' + r.x + ', ' + r.y + ') mil';
    const angle = r.angle === null ? '角度未知' : r.angle + '°';
    const ref = [match[comparison]];
    if (linked) {
      ref.push((r.footprint_resolved ? '封装 ' : '封装未解析 ') + show(r.footprint_id));
      if (!r.has_pad_net_key) ref.push('未见焊盘网络键');
    }
    return [
      [linked ? (r.designator ? show(r.designator) : '位号缺失或有歧义') : '实例标识不受支持',
        ...[r.name, r.value].filter(text).map(show), pcb(r), ...(linked ? ['实例 ' + show(r.id)] : []), location(r)],
      [...a, position, angle + ' · 层 ' + (r.layer_id ?? '未知')], b, ref
    ];
  }

  function board(r) {
    if (!text(r?.document_id) || !(r.title === null || typeof r.title === 'string') ||
        ![r.files, r.effective_records, r.conflicts].every(count) ||
        typeof r.skipped !== 'boolean' || (r.conflicts && !r.skipped)) return null;
    return [[show(r.title), pcb(r)], [r.files + ' 个文件'], [String(r.effective_records)],
      [r.skipped ? '已跳过，文档状态不确定' : '已读取', r.conflicts + ' 条冲突']];
  }

  const mappingNames = {
    local_id_match: '局部标识匹配', invalid_mapping_key: '映射键无效',
    unresolved_mapping_component: '实例未解析', unresolved_mapping_footprint: '封装未解析',
    missing_local_id: '缺少局部标识', pad_identity_mismatch: '焊盘身份不符',
    missing_or_ambiguous_local_primitive: '局部对象缺失或不唯一'
  };
  function mapping(r) {
    if (!location(r) || !['PAD_NET', 'FOOTPRINT_NET'].includes(r.type) || !known(mappingNames, r.status) ||
        ![r.net, r.component_id, r.footprint_id, r.local_id, r.pad_number].every(nullable)) return null;
    const pad = r.type === 'PAD_NET';
    const src = r.local_source;
    const status = [mappingNames[r.status]];
    if (r.status === 'local_id_match') {
      if (!location(src) || !r.component_id || !r.local_id || src.document_id !== r.footprint_id ||
          src.id !== r.local_id || (pad && (!r.pad_number || src.type !== 'PAD'))) return null;
      status.push(location(src));
    } else if (src !== undefined) return null;
    return [[r.net ? show(r.net) : '网名不可用', pad ? '焊盘映射' : '封装映射'],
      ['实例 ' + show(r.component_id), pcb(r), location(r)],
      ['局部 ID ' + show(r.local_id), '封装 ' + show(r.footprint_id), ...(pad ? ['焊盘号 ' + show(r.pad_number)] : [])],
      status];
  }

  const views = {
    boards: ['PCB 文档', ['标题与标识', '来源', '有效记录数', '读取状态'], board],
    components: ['板上器件与模型声明', ['位号与来源', '实例声明与位置', '器件模板声明', '模型标识对照'], component],
    mappings: ['封装网络映射', ['网络', '板上来源', '封装对象', '核对结果与来源'], mapping]
  };
  function boardResult(id, v) {
    if (id !== 'file.board' || !known(views, v?.view) || v.issue || v.error || v.ok === false ||
        Object.hasOwn(v, 'state') || !text(v.project?.name) || !count(v.project.conflicts) ||
        !Array.isArray(v.items) || v.items.length > 100 || !count(v.total) || !count(v.offset)) return null;
    const s = v.summary;
    if (!s || ![s.boards, s.components, s.mappings, s.issues, s.unknown].every(count) ||
        s[v.view] < v.total || (v.view === 'boards' && s.boards !== v.total)) return null;
    const end = v.offset + v.items.length;
    if ((v.items.length ? end > v.total : v.offset < v.total) ||
        v.next_offset !== (end < v.total ? end : null)) return null;
    const [title, headers, format] = views[v.view];
    const rows = v.items.map(format);
    if (rows.some(r => !r)) return null;
    const range = '共 ' + v.total + ' 项' + (v.items.length && v.items.length !== v.total
      ? ' · 已取 ' + (v.offset + 1) + '–' + end + ' 项' : '');
    const facts = [['PCB 文档', String(s.boards)], ['板上器件', String(s.components)],
      ['网络映射', String(s.mappings)], ['未解释记录', String(s.unknown)]];
    const warnings = [];
    if (v.project.conflicts) warnings.push('工程共有 ' + v.project.conflicts + ' 条冲突。');
    if (s.issues) warnings.push('所选范围有 ' + s.issues + ' 项需复核，可查看问题视图。');
    const notes = ['统计在网络和层筛选前汇总。仅读取有效记录，冲突文档跳过，不判断板框闭合、连通、设计规则或可制造性。'];
    if (v.view === 'components') {
      if (v.units?.coordinates !== 'mil' || v.units.angles !== 'deg CCW' || !text(v.model_scope)) return null;
      notes.push('位置为板上坐标，逆时针角度为正。仅对照实例与关联器件模板的模型短标识，单侧声明未经核实，不推断优先级。',
        '九个数值只表示变换格式。未加载模型、计算变换或验证几何与装配。');
    }
    if (v.view === 'mappings') notes.push('仅核对显式映射的局部标识，焊盘映射另核对编号。封装内几何未投影到板上。');
    if (!rows.length) notes.push(v.total ? '当前偏移量已超出结果范围。' : '本次没有返回条目。');
    return { title, subject: show(v.project.name), range, facts, notes, warnings, headers, rows };
  }

  if (typeof window === 'undefined') module.exports = { boardResult };
  else window.boardResult = boardResult;
})();
