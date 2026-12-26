(() => {
  'use strict';

  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const string = v => typeof v === 'string';
  const id = v => string(v) && v.length > 0;
  const count = v => Number.isSafeInteger(v) && v >= 0;
  const finite = Number.isFinite;
  const point = v => Array.isArray(v) && v.length === 2 && v.every(finite);
  const xy = p => '(' + p.join(', ') + ')';
  const mil = v => v + ' mil';
  const show = s => /^data:/i.test(s) ? '数据内容已省略' : s.length > 100 ? s.slice(0, 99) + '…' : s;
  const net = s => s ? '网络 ' + show(s) : '未命名网络';
  const known = (names, key) => string(key) && Object.hasOwn(names, key);
  const kinds = { through_via: '贯通过孔', round_pad_hole: '圆形焊盘孔', round_slot_region: '圆形槽区' };
  const sides = { inside: '矩形内', outside: '矩形外', on_edge: '矩形边上' };
  const terminals = { track_start: '走线起点', track_end: '走线终点', via: '过孔中心' };
  const relations = { different_nets: '异名网络', same_net: '同名网络', unnamed: '含未命名网络' };
  const evidence = { positive_nominal_overlap: '名义铜形状重叠', within_numerical_band: '接近相切，落在数值容差内' };
  const basis = {
    coincident_reported_endpoints: '报告端点重合', crossing_reported_centerlines: '报告中心线相交',
    nominal_round_strokes: '圆端直线模型', centerline_enters_annulus: '走线中心线进入铜环',
    nominal_stroke_and_annulus: '圆端直线与铜环模型', nominal_annuli: '双铜环模型'
  };
  const views = {
    summary: ['PCB 几何概览', []],
    contacts: ['铜几何接触', ['第一对象 / 网络', '第二对象 / 网络', '证据 / 共享层', '名义重叠判别量']],
    groups: ['同网几何分组', ['对象 / 网络', '组标识', '组内对象数']],
    unmatched: ['未观察到同网接触的端点或过孔', ['对象 / 网络', '位置类型', '坐标（mil）']],
    hole_distances: ['圆孔与圆形槽区间距', ['被测开孔', '最近开孔', '边缘间距']],
    edge_distances: ['圆孔到板框直线的距离', ['被测开孔', '最近板框线段', '孔边到中心线距离']]
  };
  const summaryCounts = {
    modeled_objects: '已建模铜对象', named_groups: '同网几何组', positive_overlap_pairs: '名义正重叠对',
    different_named_net_overlaps: '异名网络正重叠对', near_tangencies: '接近相切对', unmatched_named_terminals: '未观察到同网接触的端点及过孔'
  };

  function contact(r, band) {
    if (!id(r.first) || !id(r.second) || !string(r.first_net) || !string(r.second_net)
        || !known(evidence, r.evidence) || !known(basis, r.basis) || !known(relations, r.relation)
        || !finite(r.overlap_margin_mil) || !Array.isArray(r.layers) || !r.layers.length
        || !r.layers.every(n => count(n) && n > 0)) return null;
    const relation = !r.first_net || !r.second_net ? 'unnamed' : r.first_net === r.second_net ? 'same_net' : 'different_nets';
    if (r.first === r.second || r.relation !== relation || (r.evidence === 'positive_nominal_overlap'
        ? r.overlap_margin_mil <= band : Math.abs(r.overlap_margin_mil) > band)) return null;
    return [[show(r.first), net(r.first_net)], [show(r.second), net(r.second_net)],
      [evidence[r.evidence], relations[r.relation], '层号 ' + r.layers.join('、')],
      [mil(r.overlap_margin_mil), basis[r.basis]]];
  }
  function opening(r) {
    return object(r) && id(r.id) && known(kinds, r.kind) && point(r.center) && finite(r.diameter) && r.diameter > 0;
  }
  const detail = r => [show(r.id), kinds[r.kind], '中心 ' + xy(r.center), '直径 ' + mil(r.diameter)];
  function distanceRow(view, r, rectangle) {
    if (!opening(r) || !string(r.net)) return null;
    const target = [...detail(r), net(r.net)], n = r.nearest, edge = view === 'edge_distances';
    if (edge) {
      if (rectangle === null ? r.center_relative_to_rectangle !== null : !known(sides, r.center_relative_to_rectangle)) return null;
      target.push(rectangle === null ? '孔心相对板框位置未知' : '孔心在' + sides[r.center_relative_to_rectangle]);
    }
    if (n === null) return [target, [edge ? '无可测板框直线' : '无其他已建模开孔'], ['无距离值']];
    if (!object(n) || !id(n.id) || !finite(n.gap_mil)) return null;
    const gap = [mil(n.gap_mil)];
    if ('gap_relation' in n || 'numerical_band_mil' in n) {
      const band = n.numerical_band_mil;
      if (!finite(band) || band < 0) return null;
      const expected = n.gap_mil < -band ? 'negative_gap' : n.gap_mil > band ? 'positive_gap' : 'within_numerical_band';
      if (n.gap_relation !== expected) return null;
      if (expected === 'within_numerical_band') gap.push('接近相切，正负号不确定', '数值容差 ' + mil(band));
    }
    if (edge) {
      if (!point(n.from) || !point(n.to)) return null;
      return [target, [show(n.id), '起点 ' + xy(n.from), '终点 ' + xy(n.to)], gap];
    }
    return opening(n) ? [target, detail(n), gap] : null;
  }
  function row(v, r) {
    const view = v.view;
    if (view === 'contacts') return contact(r, v.numerical_band_mil);
    if (view === 'groups' && id(r.id) && id(r.net) && id(r.group_id) && count(r.member_count) && r.member_count > 0)
      return [[show(r.id), net(r.net)], [show(r.group_id)], [String(r.member_count)]];
    if (view === 'unmatched' && id(r.id) && id(r.net) && known(terminals, r.location) && point(r.point))
      return [[show(r.id), net(r.net)], [terminals[r.location]], [xy(r.point)]];
    if (view === 'hole_distances' || view === 'edge_distances') return distanceRow(view, r, v.observed_axis_aligned_rectangle_mil);
    return null;
  }

  function auditResult(action, v) {
    if (action !== 'pcb.audit' || !object(v) || v.error || v.issue || v.ok === false || Object.hasOwn(v, 'state')
        || !known(views, v.view) || !id(v.pcb?.id) || v.units !== 'mil' || !Array.isArray(v.items)
        || v.items.length > 100 || !v.items.every(object) || !count(v.total) || !count(v.offset)) return null;
    const end = v.offset + v.items.length, c = v.coverage;
    if ((v.items.length ? end > v.total : v.offset < v.total) || v.next_offset !== (end < v.total ? end : null)
        || ![null, true, false].includes(v.target_modeled) || (v.target_modeled === false && v.total !== 0)
        || c?.native_drc_run !== false || c.manufacturing_rules_checked !== false
        || ![c.modeled_objects, c.round_openings, c.straight_outline_segments].every(count)) return null;
    const [title, headers] = views[v.view];
    const m = { title, headers, rows: [], facts: [], warnings: [],
      subject: [v.editor?.project, v.pcb.name, v.pcb.id].filter(id).map(show).join(' · '),
      range: '共 ' + v.total + ' 项' + (v.items.length && v.items.length < v.total ? ' · 已取 ' + (v.offset + 1) + '–' + end + ' 项' : ''),
      notes: ['坐标和尺寸单位为 mil。本次未运行原生 DRC，也未核查制造规则。'] };
    const distances = v.view === 'edge_distances' || v.view === 'hole_distances';
    const model = distances ? '开孔模型' : '铜几何模型';
    m.facts.push(['指定对象', v.target_modeled === null ? '未按 ID 限定' : v.target_modeled ? '已纳入' + model : '未纳入' + model]);
    if (!v.items.length) {
      if (v.total) m.notes.push('当前偏移量超出本次匹配结果范围。');
      else if (v.target_modeled === false) m.warnings.push('模型未收录指定 ID，无法评价该对象。');
      else m.notes.push('当前模型与筛选条件下没有匹配条目。');
    }
    if (distances) {
      m.facts.push(['已建模圆形开孔', String(c.round_openings)]);
      m.notes.push('仅量取普通过孔、居中圆形焊盘孔和已识别的圆形槽区。偏心孔、其他槽形和封装内切口可能更近。');
      if (count(c.native?.native_slot_pad_holes) && c.native.native_slot_pad_holes)
        m.warnings.push('本板有 ' + c.native.native_slot_pad_holes + ' 个长槽焊盘孔未参与圆孔距离计算。');
      if (v.view === 'edge_distances') {
        const rect = v.observed_axis_aligned_rectangle_mil;
        if (rect !== null && !(Array.isArray(rect) && rect.length === 4 && rect.every(finite) && rect[0] < rect[2] && rect[1] < rect[3])) return null;
        m.facts.push(['已建模板框直线段', String(c.straight_outline_segments)]);
        m.notes.push('数值容差以外的负距离表示板框线段进入圆孔范围。孔心内外判断仅适用于识别出的单个四边轴对齐矩形。');
      } else m.notes.push('数值容差以外的负间距表示两个开孔的名义范围重叠。');
    } else {
      if (!finite(v.numerical_band_mil) || v.numerical_band_mil < 0) return null;
      const scan = v.pair_search;
      if (!object(scan) || !count(scan.x_candidates_examined)) return null;
      if (scan.scope === 'requested_primitive') {
        if (!id(scan.id) || v.target_modeled === null || !['contacts', 'unmatched'].includes(v.view)) return null;
        m.facts.push(['查找邻件的对象', show(scan.id)]);
      } else if (scan.scope === 'requested_net') {
        if (v.view !== 'groups' || v.target_modeled === null || !id(scan.id) || !(scan.net === null || id(scan.net))
            || (v.target_modeled === false && scan.net !== null) || (scan.net === null && (v.total || scan.x_candidates_examined))
            || v.total > 1 || v.items.some(r => r.id !== scan.id || r.net !== scan.net)) return null;
        m.facts.push(['分组查询对象', show(scan.id)], ['分组比较范围', scan.net === null ? '无可用于分组的网名' : net(scan.net)]);
      } else if (scan.scope !== 'all_modeled_objects' || scan.id !== null) return null;
      if (Array.isArray(c.modeled_signal_layers) && c.modeled_signal_layers.length && c.modeled_signal_layers.every(count))
        m.facts.push(['已建模信号层号', c.modeled_signal_layers.join('、')]);
      if (count(c.native?.vias_without_modeled_outer_layer) && c.native.vias_without_modeled_outer_layer)
        m.warnings.push('缺少可建模表层，' + c.native.vias_without_modeled_outer_layer + ' 个过孔仅计入开孔。');
      for (const [field, label] of [['unrecognized_enabled_copper_layer_ids', '已启用但层号未识别'],
        ['unresolved_copper_layer_status_ids', '层状态未知'], ['conflicting_copper_layer_ids', '层记录有冲突']]) {
        const layers = c.native?.[field];
        if (Array.isArray(layers) && layers.length && layers.every(count)) m.warnings.push(label + ' · ' + layers.join('、'));
      }
      m.notes.push('按启用信号层的直线走线和表层通孔铜环建模。焊盘铜面、弧线、覆铜和过孔内层连接不在模型内。第三方孔槽可能移除接触处的铜，也可能在两个接触点之间截断走线。');
      if (v.view === 'contacts') m.notes.push('数值容差为 ' + mil(v.numerical_band_mil) + '。名义重叠判别量仅用于区分重叠和近切。');
      if (v.view === 'unmatched' || v.view === 'groups') m.notes.push('仅列具名网络。其他未建模的铜形状也可能提供连接。');
    }
    if (v.view === 'summary') {
      if (v.target_modeled !== null || v.total !== 1) return null;
      if (v.items.length) {
        const s = v.items[0];
        if (!Object.keys(summaryCounts).every(key => count(s[key])) || s.modeled_objects !== c.modeled_objects) return null;
        for (const [key, label] of Object.entries(summaryCounts)) m.facts.push([label, String(s[key])]);
      }
    } else {
      for (const item of v.items) {
        const cells = row(v, item);
        if (!cells) return null;
        m.rows.push(cells);
      }
    }
    return m;
  }
  if (typeof window !== 'undefined') window.auditResult = auditResult;
  if (typeof module !== 'undefined' && module.exports) module.exports = { auditResult };
})();
