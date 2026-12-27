(() => {
  'use strict';

  // 只解释已知的查询结果，保留服务分页与本次返回数据的区别。
  const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const text = s => typeof s === 'string' && s.length > 0;
  const has = (o, key) => object(o) && Object.hasOwn(o, key);
  const show = v => {
    if (v == null) return '—';
    if (typeof v === 'boolean') return v ? '是' : '否';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '—';
    if (typeof v !== 'string') return '见 JSON';
    if (!v) return '空字符串';
    if (/^data:/i.test(v)) return '数据内容已省略';
    return v.length > 100 ? v.slice(0, 99) + '…' : v;
  };
  const list = a => Array.isArray(a) && a.length
    ? a.slice(0, 5).map(show).join('、') + (a.length > 5 ? '… 共 ' + a.length + ' 项' : '') : '';
  const label = (k, v) => v == null ? '' : k + ' ' + show(v);
  const cell = (v, ...notes) => [show(v), ...notes.filter(Boolean)];
  const xy = (x, y) => Number.isFinite(x) && Number.isFinite(y) ? '(' + x + ', ' + y + ')' : '';
  const position = p => Array.isArray(p) ? xy(p[0], p[1]) : xy(p?.x, p?.y);
  const angle = r => Number.isFinite(r.rotation) ? r.rotation + '°' : '';
  const location = r => cell(position(r) || null, angle(r));
  const size = r => Number.isFinite(r?.width) && Number.isFinite(r?.height) ? r.width + ' × ' + r.height : '';
  const pageId = r => label('页', r.document_id);
  const group = r => label('组', r.group_id);
  const stateNames = {
    ambiguous: '有歧义', unavailable: '无法判断', absent: '未提供', component: '实例',
    invalid_designator: '位号无效', uncertain_device: '器件引用不确定', device: '器件模板',
    missing: '缺失', conflict: '冲突', present: '存在', profile_only: '仅索引', deleted: '已删除',
    unspecified: '未指定', wrong_type: '类型不符', unnamed: '未命名', named: '已命名',
    missing_pad: '缺少焊盘', number_match: '编号对应', multiple_pads: '多个同号焊盘',
    no_pad_records: '未读到焊盘记录', no_numbered_pads: '未读到带编号的焊盘',
    invalid_pad_number: '存在无法解析的焊盘编号', unsupported_pin_position: '无法定位引脚',
    invalid_pin_number: '引脚编号无法解析',
    duplicate_pin_number: '引脚重号', wire_endpoint: '导线端点', no_wire_endpoint: '无端点',
    interior_only: '仅在线段内部', shared_endpoint: '共享端点', crossing: '交叉',
    endpoint_on_interior: '端点在线段内部', pin_on_interior: '引脚在线段内部',
    coincident_pins: '引脚重合', overlap: '重叠', page_log_conflict_skipped: '已跳过冲突图页',
    unsupported_sheet_axis: '图页坐标轴不受支持', ambiguous_net_names: '网名有歧义',
    unresolved_part: '符号单元未解析', no_resolved_pins: '未解析到引脚'
  };
  const status = key => text(key) && has(stateNames, key) ? stateNames[key] : show(key);

  function table(m, value, definitions) {
    if (!has(definitions, value.view)) return null;
    const [title, headers, required, row] = definitions[value.view];
    if (!value.items.every(r => required.every(k => has(r, k)))) return null;
    return { ...m, title, headers, rows: value.items.map(row) };
  }
  function counts(m, data, names) {
    if (!Object.keys(names).every(k => count(data?.[k]))) return false;
    for (const [key, title] of Object.entries(names)) m.facts.push([title, show(data[key])]);
    return true;
  }
  function summary(m, v, title, names) {
    if (v.total !== 1 || (v.items.length && !counts(m, v.items[0], names))) return null;
    m.title = title;
    return m;
  }

  function search(m, v) {
    if (v.source !== 'system' || !Array.isArray(v.missing) || typeof v.may_have_more !== 'boolean'
        || !(v.page === null || count(v.page) && v.page > 0) || v.items.some(r => !text(r.device_id))) return null;
    m.title = '系统器件库';
    m.range = (v.page === null ? '按料号查询' : '第 ' + v.page + ' 页') + ' · 本次 ' + v.items.length + ' 项';
    if (v.may_have_more) m.notes.push('可能还有结果，可手动增加查询页码。');
    if (v.screening) {
      if (![v.screening.examined,v.screening.matched,v.screening.unknown,v.screening.rejected].every(count) ||
          v.screening.matched!==v.items.length ||
          v.screening.matched+v.screening.unknown+v.screening.rejected!==v.screening.examined) return null;
      m.facts=[['本批候选',v.screening.examined],['命中',v.screening.matched],['未命中',v.screening.rejected],['无法比较',v.screening.unknown]];
      m.notes.push('仅筛选本次候选，未入选项和原因见原始结果。');
    }
    if (Array.isArray(v.comparison)) for (const r of v.comparison.slice(0,12)){
      if (!text(r?.key)||!count(r.present)||!count(r.missing_or_unsupported))continue;
      const bounds=r.bounds&&text(r.bounds.unit)?' · '+show(r.bounds.min)+' 至 '+show(r.bounds.max)+' '+show(r.bounds.unit):'';
      m.notes.push(show(r.key)+' · 可读 '+r.present+'，缺失或不支持 '+r.missing_or_unsupported+bounds);
    }
    if (v.missing.length) m.warnings.push('未找到的料号 · ' + list(v.missing));
    m.headers = ['料号 / 型号', '名称 / 封装', '器件标识'];
    m.rows = v.items.map(r => [
      cell(r.part, label('型号', r.model), label('厂商', r.manufacturer)),
      cell(r.name, label('封装', r.footprint), ...(object(r.spec)
        ? Object.entries(r.spec).slice(0, 3).map(([k, val]) => show(k) + ' ' + show(val)) : [])),
      cell(r.device_id)
    ]);
    if (v.items.some(r => object(r.spec) && Object.keys(r.spec).length > 3)) m.notes.push('表格仅显示前三项规格。');
    return m;
  }

  function inspectPart(m, v) {
    const d = v.device;
    if (d?.source !== 'system' || !text(d.id)) return null;
    m.subject = [d.part, d.name, d.footprint, d.id].filter(text).map(show).join(' · ');
    if (d.selected_sub_part) m.notes.push(label('符号单元', d.selected_sub_part));
    else if (d.sub_parts?.length > 1) m.warnings.push('尚未选择符号单元 · ' + list(d.sub_parts));
    if (v.view === 'summary') {
      if (v.total !== 1) return null;
      m.title = '器件引脚与焊盘';
      if (!v.items.length) return m;
      const r = v.items[0], comparison = r.number_comparison;
      if (![r.pins, r.pads].every(n => count(n) || n === null)) return null;
      m.facts.push(['引脚', show(r.pins)], ['焊盘', show(r.pads)]);
      if (comparison === null) {
        m.warnings.push('缺少符号或封装几何，无法对照编号。');
        return m;
      }
      if (r.pins === null || r.pads === null) return null;
      if (!counts(m, comparison, { unnumbered_pins: '无编号引脚', unnumbered_pads: '无编号焊盘' })) return null;
      m.headers = ['编号核对', '数量', '编号示例'];
      for (const [key, name] of Object.entries({
        pins_without_pad: '引脚缺对应焊盘', pads_without_pin: '焊盘缺对应引脚',
        duplicate_pins: '引脚重号', duplicate_pads: '焊盘重号'
      })) {
        const numbers = comparison[key];
        if (!Array.isArray(numbers)) return null;
        m.rows.push([cell(name), cell(numbers.length), cell(list(numbers) || null)]);
      }
      m.notes.push('仅对照编号，不判断物理装配或型号兼容性。');
      return m;
    }
    if (v.view === 'pins' || v.view === 'pads') {
      const unit = v.view === 'pins' ? v.units?.symbol : v.units?.footprint;
      if (unit !== (v.view === 'pins' ? '10 mil' : 'mil') || v.units?.rotation !== 'deg') return null;
      m.notes.push('局部坐标和尺寸单位为 ' + unit + '，角度单位为度。');
    }
    return table(m, v, {
      pins: ['符号引脚', ['编号 / 名称', '坐标 / 角度', '方向 / 长度'], ['number'],
        r => [cell(r.number, label('名称', r.name)), location(r), cell(r.direction, label('长', r.length))]],
      pads: ['封装焊盘', ['编号 / 层', '坐标 / 角度', '尺寸 / 镀层'], ['number'],
        r => [cell(r.number, list(r.layers)), location(r), cell(size(r) || null, label('金属化', r.plated))]],
      attributes: ['器件属性', ['属性名', '值'], ['key', 'value'], r => [cell(r.key), cell(r.value)]]
    });
  }

  function schematic(m, v) {
    if (!text(v.page?.id) || v.units?.xy !== '10 mil' || v.units?.rotation !== 'deg') return null;
    m.subject = [v.editor?.project, v.page.name, v.page.id].filter(text).map(show).join(' · ');
    if (v.view === 'summary') return summary(m, v, '原理图页概览', {
      components: '全部组件', parts: '普通器件', flags: '网络标识', wires: '导线',
      distinct_wire_nets: '导线网名', texts: '文字', selected: '选中对象'
    });
    if (['components', 'pins', 'texts', 'graphics'].includes(v.view)) m.notes.push('图页坐标单位为 10 mil，角度单位为度。');
    if (v.view === 'nets') m.notes.push('只统计当前页具名导线，不代表完整网表。');
    return table(m, v, {
      components: ['图页组件', ['位号 / 类型', '器件 / 封装', '位置 / 标识'], ['id', 'type'],
        r => [cell(r.designator, show(r.type)), cell(r.device ?? r.name, label('封装', r.footprint), label('料号', r.supplier_id)),
          cell(position(r) || null, angle(r), show(r.id))]],
      pins: ['图页引脚', ['位号 / 编号', '名称 / 禁连', '坐标 / 角度'], ['id', 'component_id'],
        r => [cell(r.designator ?? r.component_id, label('引脚', r.number)), cell(r.name, label('禁连', r.no_connect)), location(r)]],
      wires: ['图页导线', ['网络', '导线标识'], ['id'], r => [cell(r.net), cell(r.id)]],
      nets: ['导线网名', ['网络', '导线数'], ['net', 'wires'], r => [cell(r.net), cell(r.wires)]],
      texts: ['图页文字', ['内容','坐标 / 角度','文字样式','标识'], ['id','text'],
        r=>[cell(r.text),location(r),cell(label('字号',r.font_size)||'字号未知',label('加粗',r.bold),
          label('斜体',r.italic),label('下划线',r.underline)),cell(r.id)]],
      graphics: ['图页图形', ['类型','位置 / 角度','标识'], ['id','type'], r=>[
        cell(r.type==='arc'?'三点圆弧':r.type),r.type==='arc'?cell('起点 '+show(position(r.start)),
          '弧上点 '+show(position(r.reference)),'终点 '+show(position(r.end))):location(r),cell(r.id)]],
      selection: ['已选对象', ['原语标识'], ['id'], r => [cell(r.id)]]
    });
  }

  const padReasons = {
    matching_source_dimensions: '与板源尺寸一致', matching_mixed_ellipse: '混合单位，按板源核对',
    matching_rounded_mixed_ellipse: '首维毫米值经舍入，按板源核对',
    component_pad: '封装内焊盘', no_direct_pad_record: '未见独立板级记录',
    not_a_direct_pad: '非独立板级焊盘', duplicate_native_id: '原生标识重复',
    duplicate_source_id: '板源标识重复', source_changed: '读取期间板源记录变化',
    source_unavailable: '板源不可用', owner_mismatch: '所属对象冲突', center_mismatch: '中心位置冲突',
    shape_mismatch: '形状冲突', layer_mismatch: '层号冲突', number_mismatch: '编号冲突',
    plating_mismatch: '金属化证据冲突', dimension_encoding_unverified: '无法确认原生尺寸单位',
    native_pad_kind_unverified: '原生类型未核实', identity_fields_incomplete: '缺少定位字段',
    shape_unverified: '形状未核实', number_unverified: '编号未核实', dimensions_unverified: '尺寸未核实'
  };
  function pcbPadSize(r) {
    const e = r.default_pad_evidence, d = r.default_pad_mil;
    const reason = e?.reason;
    const known = text(reason) && has(padReasons, reason);
    const matched = known && e.status === 'matched' && reason.startsWith('matching_') &&
      ['ELLIPSE','RECT','OBLONG'].includes(d?.type) && d.width > 0 && d.height > 0 &&
      (reason === 'matching_source_dimensions' || d.type === 'ELLIPSE') && size(d);
    const note = matched || (known && !reason.startsWith('matching_') && ['conflict','unavailable'].includes(e.status))
      ? padReasons[reason] : '默认尺寸未核实';
    return cell(matched || null, note, show(r.id));
  }

  function pcb(m, v) {
    if (!text(v.pcb?.id) || v.geometry_unit !== 'mil' || v.angle_unit !== 'degree') return null;
    m.subject = [v.editor?.project, v.pcb.name, v.pcb.id].filter(text).map(show).join(' · ');
    if (v.view === 'summary') return summary(m, v, 'PCB 概览', {
      layers: '层', nets: '原生网络条目', named_nets: '具名网络', components: '元件', pads: '焊盘', vias: '过孔', pour_regions: '覆铜区域',
      lines_all_layers: '全层直线', arcs_all_layers: '全层圆弧', polylines_all_layers: '全层折线', texts: '文字'
    });
    if (v.view === 'drawing') m.notes.push('仅列丝印和板框层直线、圆弧及折线，未核验轮廓闭合。');
    if (v.view === 'outline') m.notes.push('按板框层列出原语，未核验闭合或挖空。');
    if (v.view === 'pads') {
      m.notes.push('仅显示已核对的板源默认焊盘宽高。原生形状数组可能混用单位。');
      const conflicts = v.items.filter(r => r.default_pad_evidence?.status === 'conflict').length;
      if (conflicts) m.warnings.push('本页有 ' + conflicts + ' 个焊盘的板源与原生信息冲突，未显示其尺寸。');
    }
    if (['tracks','arcs'].includes(v.view)) m.notes.push('按铜层编号列出，未核实每一层是否为已启用的信号层。');
    if (v.view === 'copper') m.notes.push('仅列出覆铜区域定义，不表示实际填充。');
    if (!['layers', 'nets', 'copper'].includes(v.view)) m.notes.push('坐标和尺寸单位为 mil，角度单位为度。');
    const track = r => [cell(r.net, label('层', r.layer)), cell(xy(r.start_x, r.start_y) || null, xy(r.end_x, r.end_y)),
      cell(r.width, label('圆弧角', r.arc_angle), show(r.id))];
    const trackHeaders = ['网络 / 层', '起点 / 终点', '线宽 / 标识'];
    return table(m, v, {
      designators:['封装位号',['位号 / 显示','位置 / 层','标注 / 器件标识'],['id','component_id','layer','value_visible'],
        r=>[cell(r.designator,r.value_visible?'可见':'隐藏'),cell(position(r)||null,label('层',r.layer)),cell(r.id,r.component_id)]],
      layers: ['板层', ['层号 / 名称', '类型', '锁定 / 状态码'], ['layer', 'locked'],
        r => [cell(r.layer, label('名称', r.name)), cell(r.type), cell(r.locked, label('状态', r.status))]],
      components: ['元件布局', ['位号 / 名称', '层号 / 标识', '坐标 / 角度'], ['id', 'layer'],
        r => [cell(r.designator, label('名称', r.name)), cell(r.layer, show(r.id)), location(r)]],
      pads: ['焊盘', ['编号 / 网络', '坐标 / 层', '默认尺寸 / 标识'], ['id', 'layer'],
        r => [cell(r.number, label('网络', r.net)), cell(position(r) || null, label('层', r.layer)),
          pcbPadSize(r)]],
      tracks: ['铜层直线', trackHeaders, ['id', 'width'], track],
      arcs: ['铜层圆弧', trackHeaders, ['id', 'arc_angle'], track],
      drawing:['板面图形',['类型 / 图层','线宽 / 扫角','标识'],['id','kind','layer'],
        r=>[cell(r.kind,r.layer),cell(r.width,r.arc_angle),cell(r.id)]],
      outline: ['板框层原语', ['类型', '线宽', '原语标识'], ['id', 'kind'], r => [cell(r.kind), cell(r.width), cell(r.id)]],
      nets: ['网络名称', ['原生网络名'], ['net'], r => [cell(r.net)]],
      vias: ['过孔', ['网络 / 标识', '中心', '外径 / 孔径'], ['id', 'diameter', 'hole_diameter'],
        r => [cell(r.net, show(r.id)), location(r), cell(r.diameter, label('孔径', r.hole_diameter))]],
      copper: ['覆铜区域', ['名称 / 网络', '层号 / 优先级', '填充方式'], ['id', 'layer'],
        r => [cell(r.name ?? r.id, label('网络', r.net)), cell(r.layer, label('优先级', r.priority)), cell(r.fill)]],
      texts: ['PCB 文字', ['文字 / 标识', '坐标 / 角度', '层号 / 镜像'], ['id', 'text'],
        r => [cell(r.text, show(r.id)), location(r), cell(r.layer, label('镜像', r.mirrored))]]
    });
  }

  function review(m, v) {
    const s = v.summary;
    if (!counts(m, s, { pages: '图页', components: '组件', duplicate_designators: '重复位号种数',
      conflicted_pages: '冲突图页', missing_or_unknown_designators: '位号待核对', ambiguous_component_ids: '标识有歧义' })) return null;
    m.notes.push('概览统计整个工程，表格只列筛选后的结果。');
    if (s.conflicted_pages) m.warnings.push('统计包含冲突图页上的有效组件。文件导出会跳过冲突页。');
    if (s.unsupported_object_ids) m.warnings.push('跳过不支持的对象标识 ' + show(s.unsupported_object_ids) + ' 个。');
    if (v.view === 'duplicates') m.notes.push('同一位号可能对应多个符号单元。');
    if (v.view === 'nets') m.notes.push('跨页同名不表示电气连通。');
    const component = r => cell(r.designator, r.designator_source === 'component' ? '' : status(r.designator_source),
      r.ambiguous_parent ? '归属有歧义' : '', r.page_conflicts ? '图页有冲突' : '', show(r.id));
    const field = (r, key) => cell(r.fields?.[key], status(r.sources?.[key]));
    return table(m, v, {
      pages: ['工程图页', ['图页 / 标识', '有效记录', '冲突数'], ['id', 'effective_records', 'conflicts'],
        r => [cell(r.title, show(r.id)), cell(r.effective_records), cell(r.conflicts)]],
      components: ['文件组件', ['位号 / 标识', '器件 / 来源', '封装 / 来源'], ['document_id', 'id', 'fields', 'sources'],
        r => [component(r), field(r, 'Device'), [...field(r, 'Footprint'), pageId(r)]]],
      materials: ['物料字段', ['位号 / 标识', '值 / 来源', '供应商料号 / 来源'], ['document_id', 'id', 'fields', 'sources'],
        r => [component(r), field(r, 'Value'), [...field(r, 'Supplier Part'), pageId(r)]]],
      duplicates: ['重复位号', ['位号 / 标识', '工程出现次数', '图页标识'], ['id', 'occurrences', 'document_id'],
        r => [component(r), cell(r.occurrences), cell(r.document_id)]],
      attributes: ['图页属性', ['位号 / 所属对象', '属性', '值'], ['key', 'value', 'document_id'],
        r => [cell(r.designator, label('对象', r.parent_id)), cell(r.key), cell(r.value, pageId(r))]],
      nets: ['导线与总线', ['网络 / 类型', '同名页数', '标识 / 图页'], ['id', 'kind', 'document_id', 'ambiguous'],
        r => [cell(r.net, r.ambiguous ? '有歧义' : '', show(r.kind)), cell(r.same_name_page_count), cell(r.id, pageId(r))]],
      references: ['文档与库引用', ['目标类型 / 来源', '目标标识', '状态 / 图页'], ['target_type', 'status', 'document_id'],
        r => [cell(r.target_type, status(r.source)), cell(r.target_id), cell(status(r.status), pageId(r))]]
    });
  }

  function connections(m, v) {
    if (v.units?.coordinates !== '10 mil' || !counts(m, v.summary, {
      pages: '范围内图页', groups: '端点组', pins: '已解析引脚', segments: '线段', issues: '待核对项', pins_without_endpoint: '无端点引脚'
    })) return null;
    m.notes.push('所选页筛选前统计。组号仅在同页内有效，坐标单位为 10 mil。只有重合的导线端点归组，未验证电气连通。');
    if (v.summary.issues) m.warnings.push('存在未解析或有歧义的记录，请查看待核对项（issues）。');
    if (v.items.some(r => !text(r.document_id))) return null;
    const references = (label, items) => Array.isArray(items) && items.length ? label + ' ' + list(items) : '';
    if (v.view === 'pins' || v.view === 'segments' || v.view === 'contacts') {
      m.notes.push('引脚和线段索引从 0 开始，仅在各自图页内有效。比较不同快照时用图页、实例和引脚标识核对同一引脚。');
    }
    if (v.view === 'contacts' && v.items.some(r =>
        (r.kind === 'coincident_pins' && (!Array.isArray(r.pins) || r.pins.length < 2 || !r.pins.every(count))) ||
        (r.kind === 'pin_on_interior' && !count(r.pin_index)))) return null;
    return table(m, v, {
      nets: ['端点组', ['网络 / 状态', '组号 / 图页', '线段 / 引脚'], ['group_id', 'name_status', 'segments', 'pins'],
        r => [cell(r.net, status(r.name_status), r.name_status === 'ambiguous' ? list(r.names) : ''),
          cell(r.group_id, pageId(r)), cell(r.segments, label('引脚', r.pins))]],
      pins: ['引脚接触证据', ['位号 / 引脚', '网络 / 接触', '页内坐标 / 焊盘'],
        ['pin_index', 'component_id', 'pin_id', 'contact', 'pad_mapping'],
        r => [cell(r.designator ?? r.component_id, label('引脚', r.number), label('引脚索引', r.pin_index),
            pageId(r), label('实例', r.component_id), label('引脚标识', r.pin_id)),
          cell(r.net, status(r.contact), group(r)), cell(position(r.point) || null, status(r.pad_mapping))]],
      segments: ['导线线段', ['网络 / 组号', '起点 / 终点', '导线 / 图页'], ['segment_index', 'group_id', 'start', 'end', 'wire_id'],
        r => [cell(r.net, group(r), text(r.direct_net) ? label('直接网名', r.direct_net) : '未核实直接网名'),
          cell(position(r.start) || null, position(r.end)),
          cell(r.wire_id, label('线段索引', r.segment_index), label('该导线段数', r.wire_segment_count), pageId(r))]],
      contacts: ['几何接触', ['类型 / 图页', '位置 / 索引', '是否归组'], ['kind', 'joins'],
        r => [cell(status(r.kind), pageId(r)), cell(position(r.point) || null, references('线段索引', r.segments),
          references('引脚索引', r.pins), label('引脚索引', r.pin_index)), cell(r.joins, group(r))]],
      issues: ['待核对项', ['原因', '对象标识', '图页标识'], ['id', 'reason'],
        r => [cell(status(r.reason)), cell(r.id), cell(r.document_id)]]
    });
  }

  function schematicIndex(m,v) {
    const c=v.coverage;
    if(!text(v.schematic?.id) || v.page?.schematic_id!==v.schematic.id || !Array.isArray(c?.pages) ||
        c.pages.length!==c.parent_pages || v.scope?.electrical_connectivity_verified!==false ||
        !counts(m,c,{parent_pages:'图页',included:'已读取',partial:'部分读取',unavailable:'未取得',changed:'读取时变化',not_requested:'未请求'}) ||
        !counts(m,v.counts,{parts:'器件',wires:'线组',symbols:'网络符号',labels:'网络标签'}))return null;
    m.subject=[v.editor?.project,v.schematic.name,v.schematic.id].filter(text).map(show).join(' · ');
    const states={included:'已读取',partial:'部分读取',changed:'读取时变化',unavailable:'未取得',not_requested:'未请求'};
    const names=new Map();
    for(const p of c.pages){
      if(!text(p?.page_id)||names.has(p.page_id)||!has(states,p.status))return null;
      names.set(p.page_id,p.name??p.page_id);
    }
    const owner=r=>cell(names.get(r.page_id),r.page_id);
    if(c.changed||c.unavailable||c.partial)m.warnings.push('部分图页或器件详情无法核实，请查看图页覆盖情况。');
    m.notes.push('坐标单位为 10 mil。读取范围为两轴 ±1,000,000。同名网络仍需核对网表。');
    if(v.view==='summary'||v.view==='pages'){
      m.title='原理图索引 · 图页覆盖';
      const brief=v.view==='summary';
      const pages=brief?[...c.pages.filter(p=>p.status!=='not_requested'),...c.pages.filter(p=>p.status==='not_requested')].slice(0,100):v.items;
      m.headers=brief?['图页','读取状态']:['图页','读取状态','器件 / 线组'];
      m.rows=pages.map(r=>[
        cell(r.name,r.page_id??r.id,label('页序',r.page_number)),cell(states[r.status],r.reason),
        ...(brief?[]:[cell(r.counts?r.counts.parts+' / '+r.counts.wires:null)])]);
      if(brief){
        m.range='共 '+c.parent_pages+' 页';
        if(c.parent_pages>100)m.notes.push('优先列出请求范围，共展示 100 页。切换 pages 可分页查看所选图页的器件和线组数量。');
      }
      return m;
    }
    if(!v.items.every(r=>names.has(r.page_id)))return null;
    return table(m,v,{
      parts:['跨页器件',['位号 / 分部','图页','引脚数 / 器件标识'],['component_id','detail_status'],r=>[
        cell(r.designator,r.unit,r.component_id),owner(r),cell(r.pin_count,r.device_id,r.detail_status==='observed'?'':r.detail_status)]],
      pins:['跨页引脚',['位号 / 分部','编号 / 名称','图页'],['component_id','pin_id','pin_number'],r=>[
        cell(r.designator,r.unit,r.component_id),cell(r.pin_number,r.pin_name,r.pin_id),owner(r)]],
      nets:['图页网络名称',['网络名','图页','线组 / 标签 / 符号'],['net','same_name_pages'],r=>[
        cell(r.net,label('同名图页',r.same_name_pages)),owner(r),cell([r.wires,r.labels,r.symbols].join(' / '))]],
      wires:['跨页线组',['网络名','图页','顶点数'],['id','net'],r=>[cell(r.net,r.id),owner(r),cell(r.point_count)]],
      markers:['跨页网络标记',['网络名 / 类别','图页','位置 / 父线网名'],['id','type'],r=>[
        cell(r.net,r.marker_type??r.type,r.id),owner(r),cell(position(r),label('父线',r.wire_net))]]
    });
  }

  const assemblySources=typeof window==='undefined'?require('./read_page.js').assemblySources:window.assemblySources;
  function assemblyCompare(m,v,args) {
    if(!assemblySources?.(args,v.source) || args!=null && (args.pcb_id!==v.pcb?.id ||
        args.project_id!==v.editor?.project_id || args.project!==v.editor?.project ||
        args.window_id!=null && args.window_id!==v.editor?.window_id ||
        args.expected_snapshot!=null && args.expected_snapshot!==v.snapshot_id))return null;
    const s=v.summary, by=s?.status_counts;
    const states={matched:'一致',missing:'缺失',duplicate:'重复',side_conflict:'面冲突',excluded:'已排除',unknown:'待核实'};
    const sides={top:'顶面',bottom:'底面'};
    const reasons={duplicate_board:'板上重号',duplicate_bom:'物料表重号',duplicate_placement:'贴片表重号',
      absent_on_board:'板上未找到',absent_from_bom:'物料表缺项',absent_from_placement:'贴片表缺项',
      side_conflict:'面别不同',excluded_from_bom:'明确不加入物料表',bom_inclusion_conflict:'加入物料表的设置与表格不符',
      board_identity_incomplete:'板上身份未核实',bom_references_incomplete:'物料表有未识别行',
      placement_references_incomplete:'贴片表有未识别行',side_unverified:'面别不明',bom_inclusion_unknown:'物料设置不明',
      inventory_or_table_incomplete:'无法核对全部资料'};
    if(!text(v.pcb?.id)||!['items','summary'].includes(v.view)||s?.manufacturing_verified!==false||
        !counts(m,by,states)||!count(s.rows)||Object.keys(states).reduce((a,k)=>a+by[k],0)!==s.rows||
        !v.items.every(r=>has(states,r.status)&&count(r.board_count)&&Array.isArray(r.reasons)))return null;
    m.title='装配资料核对';
    m.subject=[v.editor?.project,v.pcb.name,v.pcb.id].filter(text).map(show).join(' · ');
    m.notes.push('统计覆盖整份清单。行内数字依次为板上器件、物料表和贴片表的出现次数。');
    for(const [key,name] of [['bom','物料表'],['placement','贴片表']]){
      const meta=v.source[key],native=meta.origin==='native_active_pcb',xlsx=meta.origin==='user_selected_xlsx';
      m.facts.push([name+'来源',native?'当前 PCB · 原生 CSV':xlsx?'指定 XLSX':'指定 CSV']);
      if(count(meta.rows))m.facts.push([name+'数据行',show(meta.rows)]);
      if(!native)m.warnings.push(name+'来自指定的本机 '+(xlsx?'XLSX':'CSV')+'，无法独立确认所属板。');
      if(digest(meta.sha256))m.notes.push(name+'原文件 SHA-256 · '+meta.sha256.slice(0,12)+'…');
      if(xlsx)m.notes.push(name+'从单个可见工作表读取，首行作表头。');
    }
    if(s.bom_unresolved_rows||s.placement_unresolved_rows)
      m.warnings.push('无法解析的行 · 物料表 '+show(s.bom_unresolved_rows)+'，贴片表 '+show(s.placement_unresolved_rows));
    m.notes.push('贴片表缺行时请先确认是否需要贴装。这里只核对位号和面别，坐标、原点和角度仍需复查。');
    if(v.view==='summary'){m.range='共 '+s.rows+' 项';return m;}
    m.headers=['位号 / 板面','板上 / 物料 / 贴片','核对结果'];
    m.rows=v.items.map(r=>[
      cell(r.designator??'未识别位号',sides[r.board_side]??'面别待核实',list(r.component_ids)),
      cell([r.board_count,r.bom_count,r.placement_count].map(show).join(' / '),
        r.placement_sides?'贴片 · 顶 '+show(r.placement_sides.top)+'，底 '+show(r.placement_sides.bottom):''),
      cell(states[r.status],r.reasons.map(k=>has(reasons,k)?reasons[k]:show(k)).join('、'))]);
    return m;
  }

  const digest = s => typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
  function revisionChanges(m,v,a) {
    const s=v.summary;
    if(v.view!=='revisions'||!object(s)||!digest(v.before?.sha256)||!digest(v.after?.sha256)||
       !text(v.before.entry)||!text(v.after.entry)||!['records','revisions','unprojected_records','conflicts'].every(k=>count(s[k]))||
       s.records!==s.revisions+s.unprojected_records||v.total>s.revisions||
       a&&(a.view!=='revisions'||a.expected_source_sha256!=null&&a.expected_source_sha256!==v.before.sha256||
          a.expected_other_sha256!=null&&a.expected_other_sha256!==v.after.sha256))return null;
    const kinds={page_meta:['图页','SCH_PAGE','META',null],page_text:['图页文字','SCH_PAGE','TEXT','10 mil'],
      attribute:['属性','SCH_PAGE','ATTR','10 mil'],wire:['导线','SCH_PAGE','WIRE',null],
      schematic_line:['图页线段','SCH_PAGE','LINE','10 mil'],pcb_line:['PCB 走线','PCB','LINE','mil'],
      pcb_via:['过孔','PCB','VIA','mil'],pcb_string:['板上文字','PCB','STRING','mil']};
    const titles={key:'属性名',value:'内容',title:'图页标题',schematic:'父原理图',zIndex:'顺序',angle:'角度',rotation:'旋转',
      parentId:'上级标识',layerId:'图层',netName:'网络',width:'线宽',viaDiameter:'过孔外径',holeDiameter:'孔径',
      text:'文字',locked:'锁定',fontSize:'字号',mirror:'镜像',centerX:'中心 X',centerY:'中心 Y',
      startX:'起点 X',startY:'起点 Y',endX:'终点 X',endY:'终点 Y',viaType:'过孔类型',dots:'接点',lineGroup:'线段组',x:'X',y:'Y'};
    const states={modified:'修改',added:'新增',removed:'移除'},rows=[];
    let profiles=0,omissions=0,docConflicts=false;
    for(const r of v.items) {
      if(!has(kinds,r.category)||!has(states,r.change)||!Array.isArray(r.changed_fields)||
        r.changed_fields.some(k=>!has(titles,k))||new Set(r.changed_fields).size!==r.changed_fields.length||
        r.other_changed_fields!==null&&!count(r.other_changed_fields)||
        a&&['record_type','document_id','doc_type'].some(k=>a[k]!=null&&r[k]!==a[k]))return null;
      const [type,doc,record,unit]=kinds[r.category];
      if(r.doc_type!==doc||r.record_type!==record||r.coordinate_unit!==unit||
        (r.before===null)!==(r.change==='added')||(r.after===null)!==(r.change==='removed'))return null;
      const side=[];
      for(const entry of [r.before,r.after]) {
        if(entry===null){side.push(['无此记录']);continue;}
        if(!object(entry)||!object(entry.fields)||!Array.isArray(entry.omitted_fields)||
          !text(entry.file)||!count(entry.line)||!digest(entry.data_sha256)||!count(entry.document_conflicts)||
          entry.omitted_fields.some(k=>!has(titles,k)||has(entry.fields,k)))return null;
        if(r.category==='page_meta'){
          if(!['consistent','inconsistent','missing','ambiguous'].includes(entry.profile_status))return null;
          if(entry.profile_status!=='consistent')profiles++;
        }
        if(entry.document_conflicts)docConflicts=true;
        const lines=r.changed_fields.map(k=>{
          const hidden=entry.omitted_fields.includes(k);
          if(hidden)omissions++;
          return titles[k]+'  '+(hidden?'已省略':has(entry.fields,k)?show(entry.fields[k]):'无此字段');
        });
        if(r.category==='attribute'&&text(entry.fields.key)&&!r.changed_fields.includes('key'))lines.unshift(show(entry.fields.key));
        if(r.category==='page_meta')lines.push(entry.profile_status==='consistent'?'索引相符':'索引待核对');
        side.push([...lines,show(entry.file)+' · '+entry.line+' 行']);
      }
      const details=[type+' · '+states[r.change],r.record_id_omitted?'标识已省略':show(r.record_id)];
      if(unit)details.push('坐标单位 '+unit);
      if(r.other_changed_fields!==0)details.push(r.other_changed_fields==null?'有未展开数据':'另有 '+r.other_changed_fields+' 个字段变化');
      rows.push([details,...side]);
    }
    m.subject=show(v.before.entry)+' → '+show(v.after.entry);
    m.title='工程副本字段对照';
    m.facts=[['有效记录变化',s.records],['支持对照',s.revisions],['未展开记录',s.unprojected_records],['冲突变化',s.conflicts]];
    m.headers=['记录 / 变化','原工程','对照工程'];m.rows=rows;
    if(profiles)m.warnings.push('部分图页索引与记录无法一致核对。请查看 profile 视图。');
    if(docConflicts||s.conflicts)m.warnings.push('存在冲突证据，请在 conflicts 视图查看详情。');
    if(omissions)m.notes.push('省略了部分字段，例如自定义属性值或长文本。');
    m.notes.push('汇总覆盖两份工程，明细按当前筛选和分页展示。角度单位为度。字段变化不能证明实际连通或制造合规。');
    return m;
  }
  function verifyFiles(m,v,a) {
    const states={same:'相同',changed:'变化',missing:'缺失',added:'新增'};
    if (!['differences','files'].includes(v.view) || !digest(v.manifest_sha256) || !digest(v.actual_sha256) ||
        !digest(v.expected_sha256) || !count(v.expected_ignored_entries) || !count(v.actual_ignored_entries) ||
        a && (a.manifest_sha256!==v.manifest_sha256 || (a.view??'differences')!==v.view ||
          a.expected_source_sha256!=null && a.expected_source_sha256!==v.actual_sha256) ||
        !counts(m,v.counts,states)) return null;
    const c=v.counts, differences=c.changed+c.missing+c.added;
    const complete=!v.expected_ignored_entries && !v.actual_ignored_entries;
    const match=!differences && v.expected_sha256===v.actual_sha256;
    if (v.recognized_match!==match || v.coverage_complete!==complete || v.verified!==(match && complete) ||
        v.total!==differences+(v.view==='files'?c.same:0) || !v.items.every(r=>text(r.file) &&
        has(states,r.status) && c[r.status]>0 && (v.view==='files' || r.status!=='same'))) return null;
    m.title=v.verified?'工程与清单一致':match?'已识别文件一致，覆盖不完整':'工程与清单有差异';
    if (!complete) m.warnings.push('未识别项在原清单中有 '+v.expected_ignored_entries+' 项，当前工程中有 '+v.actual_ignored_entries+' 项。');
    m.notes.push('清单摘要 '+v.manifest_sha256+'。请独立核实清单来源。');
    m.headers=['相对路径','结果','清单记录','当前文件'];
    const detail=(bytes,hash)=>cell(count(bytes)?bytes+' 字节':null,hash??'');
    m.rows=v.items.map(r=>[cell(r.file),cell(states[r.status]),detail(r.expected_bytes,r.expected_sha256),detail(r.actual_bytes,r.actual_sha256)]);
    return m;
  }

  function requirements(m,v,a) {
    const states={matched:'符合',mismatch:'不符',missing:'缺失',conflict:'冲突',ambiguous:'有歧义',unknown:'证据不足'};
    const names={supplier_part:'供应商料号',manufacturer_part:'制造商型号',footprint_id:'封装标识',
      footprint_title:'封装名称',add_into_bom:'加入物料表',convert_to_pcb:'转入 PCB'};
    if (!digest(v.project.sha256) || !counts(m,v.summary,states) || v.total<1 || v.total>100 ||
        Object.keys(states).reduce((n,k)=>n+v.summary[k],0)!==v.total || v.all_matched!==(v.summary.matched===v.total) ||
        a && (a.checks?.length!==v.total || a.expected_source_sha256!=null && a.expected_source_sha256!==v.project.sha256) ||
        !v.items.every((r,i)=>r.index===v.offset+i && has(states,r.status) && v.summary[r.status]>0 &&
          ['pin','material'].includes(r.check?.kind) && text(r.check.document_id) && text(r.check.designator))) return null;
    m.title=v.all_matched?'所列要求全部符合':'物料与引脚核对';
    m.notes.push('按图页分别核对，汇总包含全部要求。端点几何无法证明实际电气连通。');
    if (v.project.ignored_entries) m.warnings.push('工程另有 '+show(v.project.ignored_entries)+' 项未识别。');
    m.headers=['序号 / 位号','要求','文件中的证据','结果'];
    m.rows=v.items.map(r=>{
      const c=r.check, pin=c.kind==='pin', keys=Object.keys(names).filter(k=>has(c,k));
      const ask=pin?cell('引脚 '+show(c.pin_number),c.unconnected?'无接触证据':label('网络',c.net)):
        keys.map(k=>names[k]+' '+show(c[k]));
      const found=pin?cell(r.observed_net,status(r.contact),position(r.point),group(r)):
        keys.map(k=>names[k]+' '+show(r.fields?.[k]?.actual)+(r.fields?.[k]?' · '+show(states[r.fields[k].status]):''));
      return [cell((r.index+1)+' · '+c.designator,pageId(c),label('分部',r.part_id??c.part_id)),ask,found,
        cell(states[r.status],r.reason?show(r.reason):'')];
    });
    return m;
  }

  const formatters = {
    'file.diff':revisionChanges,'file.verify':verifyFiles,'file.requirements':requirements,
    'pcb.assembly_compare':assemblyCompare,
    'schematic.index':schematicIndex,
    'parts.inspect': inspectPart, 'parts.search': search, 'schematic.page': schematic,
    'pcb.inspect': pcb, 'file.review': review, 'file.connections': connections
  };

  function model(action, v, submitted) {
    const id = typeof action === 'string' ? action : action?.id;
    if (id==='schematic.substitution_batch') return globalThis.batchSubstitution?.model(v,submitted)??null;
    if (id==='parts.layout') return globalThis.libraryPattern?.model(v,submitted)??null;
    if (id==='parts.create_preview') return globalThis.libraryCreate?.preview(v,submitted)??null;
    if (id==='board.import_preview') return globalThis.nativeEco?.preview(v,submitted)??null;
    if (id==='board.eco_preview') return globalThis.boardEco?.preview(v,submitted)??null;
    if (id==='parts.creation_status') return globalThis.libraryRecheck?.summary(v,submitted)??null;
    if (id==='parts.placement_status') return globalThis.placementCheck?.summary(v,submitted)??null;
    if (id==='parts.place_preview') return globalThis.libraryPlace?.preview(v,submitted)??null;
    if (id==='parts.link_preview') return globalThis.libraryLink?.preview(v,submitted)??null;
    if (id==='board.capture_schematic' || id==='board.compare_netlist') return globalThis.boardCompare?.result(id,v,submitted)??null;
    if (id==='board.eco_review') return globalThis.boardEcoReview?.result(id,v,submitted)??null;
    if (['parts.libraries','parts.assets','parts.asset','parts.instance','parts.compare','parts.select','parts.binding'].includes(id))
      return globalThis.assetResult?.(id,v,submitted) ?? null;
    if(id==='schematic.page' && ['no_connect','annotations','bbox','placement','net_markers'].includes(v?.view))
      return globalThis.desktopResult?.(id,v,submitted) ?? null;
    if (['editor.windows','editor.tabs','editor.selection','editor.save_scope','operation.recheck'].includes(id) || id==='pcb.inspect' &&
        ['pad_links','netlist','rules','component_bounds','net_objects'].includes(v?.view))
      return globalThis.desktopResult?.(id,v,submitted) ?? null;
    if (['file.design_preview','file.design','file.wiring_preview','file.wiring'].includes(id)) {
      return globalThis.designEvidence?.(id, v, submitted) ?? null;
    }
    if (id === 'file.library' || id === 'file.compare_library') return globalThis.libraryResult?.(id, v) ?? null;
    if (id === 'editor.map') return globalThis.nativeMap?.observe(v,submitted)?.model ?? null;
    if (id === 'file.board') return globalThis.boardResult?.(id, v) ?? null;
    if (id==='pcb.route_pair') return globalThis.routePair?.result(id,v,submitted) ?? null;
    if (id==='pcb.route_bundle') return globalThis.routeBundle?.result(id,v,submitted) ?? null;
    if (['pcb.arrange','pcb.route_pads','pcb.route_group','pcb.route','pcb.placement'].includes(id)) return globalThis.pcbSteps?.workflowResult(id,v,submitted) ?? null;
    if (id === 'pcb.audit') return globalThis.auditResult?.(id, v) ?? null;
    if (id==='review.drc_compare') return globalThis.drcArchive?.compare(v,submitted)??null;
    if (id === 'pcb.drc') return globalThis.drcResult?.(id, v) ?? null;
    if (id === 'schematic.drc') return globalThis.schematicDrcResult?.(id, v) ?? null;
    if (id === 'schematic.audit') return globalThis.schematicAuditResult?.(id, v) ?? null;
    if (id==='schematic.connections') return globalThis.connections?.result(submitted,v)??null;
    if (id === 'schematic.module') return globalThis.moduleResult?.(id, v) ?? null;
    if (!text(id) || !has(formatters, id) || !object(v) || v.issue || v.error || v.ok === false || has(v, 'state')
        || !Array.isArray(v.items) || v.items.length > 500 || !v.items.every(object)) return null;
    const m = { facts: [], notes: [], warnings: [], headers: [], rows: [], subject: '' };
    if (id !== 'parts.search') {
      if ((id!=='file.requirements' && !text(v.view)) || !count(v.total) || !count(v.offset) || v.items.length > 100) return null;
      const end = v.offset + v.items.length;
      if (v.items.length > 0 ? end > v.total : v.offset < v.total) return null;
      if (v.next_offset !== (end < v.total ? end : null)) return null;
      m.range = '共 ' + v.total + ' 项' + (v.items.length && v.items.length !== v.total
        ? ' · 已取 ' + (v.offset + 1) + '–' + end + ' 项' : '');
    }
    if (id.startsWith('file.') && !['file.verify','file.diff'].includes(id)) {
      if (!text(v.project?.name)) return null;
      m.subject = show(v.project.name);
      if (v.project.conflicts) m.warnings.push('工程有 ' + show(v.project.conflicts) + ' 条冲突。');
    }
    if (!v.items.length && v.view!=='summary' && id!=='file.verify') m.notes.push(v.total ? '当前偏移量已超出结果范围。' : '本次没有返回条目。');
    return formatters[id](m, v, submitted);
  }

  // 仅对已收到的表格行分段展示，不发出请求。
  const groupSize = 8;
  function page(rows, index) {
    const size = groupSize;
    const pages = Math.ceil(rows.length / size);
    const selected = Math.max(0, Math.min(index, pages - 1));
    return { selected, pages, rows: rows.slice(selected * size, (selected + 1) * size) };
  }

  if (typeof window === 'undefined' && typeof module !== 'undefined') {
    module.exports = { model, page };
    return;
  }

  function element(tag, cls, value) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value != null) node.textContent = value;
    return node;
  }
  function renderTable(root, m, onRow) {
    const grid = element('table');
    grid.setAttribute('aria-label', m.title);
    const header = grid.createTHead().insertRow();
    for (const title of m.headers) {
      const th = element('th', '', title);
      th.scope = 'col';
      header.append(th);
    }
    const body = grid.createTBody();
    root.append(grid);
    const prev = element('button', 'btn', '上一组');
    const next = element('button', 'btn', '下一组');
    const label = element('span');
    label.setAttribute('aria-live', 'polite');
    prev.type = next.type = 'button';
    let index = 0;
    function draw(n) {
      const slice = page(m.rows, n);
      index = slice.selected;
      body.replaceChildren();
      for (const [rowIndex, row] of slice.rows.entries()) {
        const tr = body.insertRow();
        row.forEach((lines, col) => {
          const td = tr.insertCell();
          td.dataset.column = m.headers[col];
          lines.forEach((part, i) => td.append(element(i ? 'small' : 'span', '', part)));
          if (onRow && col === row.length - 1) onRow(td, index * groupSize + rowIndex);
        });
      }
      prev.disabled = index === 0;
      next.disabled = index + 1 >= slice.pages;
      label.textContent = '本次结果 · ' + (index + 1) + ' / ' + slice.pages;
      return slice.pages;
    }
    if (draw(0) > 1) {
      const controls = element('div', 'rs-controls');
      prev.addEventListener('click', () => draw(index - 1));
      next.addEventListener('click', () => draw(index + 1));
      controls.append(label, prev, next);
      root.append(controls);
    }
  }

  window.renderResult = (root, action, value, ui, submitted, choices) => {
    try {
      const m = model(action, value, submitted);
      if (!m) return false;
      if (action==='editor.save_scope' && value.related_documents?.length>1) {
        m.facts=m.facts.map(([label,n])=>[label==='可保存'?'可单独保存':label,n]);
        if (value.review_request) {
          m.warnings.push('多页保存会向当前原理图发送一次保存请求，可能包含以下关联标签的全部待保存修改。不会关闭或重开标签。');
        }
      }
      const block = element('section', 'resultspace');
      const header = element('div', 'rs-top');
      header.append(element('strong', '', m.title), element('span', '', m.range));
      block.append(header);
      if (m.subject) block.append(element('div', 'rs-subject', m.subject));
      if(['schematic.page','pcb.inspect'].includes(action)&&value?.view!=='summary'&&value?.items?.length){
        if(submitted?.include_revision===true && /^[a-f0-9]{64}$/.test(value.revision)){
          const note=element('div','rs-note','修订 '+value.revision.slice(0,12)+'… · 带入编辑后仍需核对目标和参数，手动执行预览。');
          note.title=value.revision;
          block.append(note);
        }else if(choices)block.append(element('div','rs-note','要打开编辑表单，请先带上文档修订重新读取。'));
      }
      if (m.facts.length) {
        const grid = element('dl', 'rs-facts');
        for (const [title, number] of m.facts) {
          const card = element('div');
          card.append(element('dt', '', title), element('dd', '', number));
          grid.append(card);
        }
        block.append(grid);
      }
      for (const n of m.warnings) block.append(element('div', 'rs-warning', n));
      for (const n of m.notes) block.append(element('div', 'rs-note', n));
      if(action==='parts.layout')window.libraryPattern?.attach(block,value,submitted,choices);
      if(action==='pcb.route_pair')window.routePair?.attach(block,value,submitted);
      if(action==='board.compare_netlist')window.boardEco?.attach(block,value,submitted,choices);
      if(action==='board.eco_review')window.boardEcoReview?.attach(block,value,submitted,choices);
      const attach = (container, index) => action === 'file.connections'
        ? window.wiringChoices?.attach(container, action, value, index, choices)
        : ['parts.search','parts.inspect'].includes(action)
        ? window.partChoices?.attach(container, action, value, index, choices)
        : window.desktopChoices?.attach(container, action, value, index, choices);
      if (['parts.inspect','parts.asset','parts.instance','parts.compare','parts.select','parts.binding','editor.save_scope','editor.selection',
           'schematic.page','pcb.inspect'].includes(action)) attach(block, null);
      if (m.rows.length) renderTable(block, m, choices ? attach : null);
      root.replaceChildren(block);
      return true;
    } catch {
      // 外层保留原始 JSON。无法安全解释的结果不显示局部概览。
      return false;
    }
  };
})();
