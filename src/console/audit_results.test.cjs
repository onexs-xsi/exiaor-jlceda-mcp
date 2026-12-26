'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { auditResult } = require('./audit_results.js');

function report(view, items, extra = {}) {
  const distances = view.endsWith('_distances');
  return {
    view, items, total: items.length, offset: 0, next_offset: null, units: 'mil',
    pcb: { id: 'board', name: '板 A' }, editor: { project: '示例' }, target_modeled: null,
    coverage: { modeled_objects: 3, round_openings: 2, straight_outline_segments: 4,
      native_drc_run: false, manufacturing_rules_checked: false, modeled_signal_layers: [1, 2] },
    ...(!distances && { numerical_band_mil: 1e-9, pair_search: { scope: 'all_modeled_objects', id: null, x_candidates_examined: 2 } }),
    ...(view === 'edge_distances' && { observed_axis_aligned_rectangle_mil: [0, 0, 20, 20] }), ...extra
  };
}
const model = v => auditResult('pcb.audit', v);
const hit = { first: 'line', first_net: 'P', second: 'via', second_net: 'N', relation: 'different_nets',
  evidence: 'positive_nominal_overlap', basis: 'centerline_enters_annulus', layers: [1], overlap_margin_mil: 0.5 };
const opening = { id: 'hole', kind: 'through_via', net: 'P', diameter: 6, center: [3, 4] };
const search = id => ({ scope: 'requested_primitive', id, x_candidates_examined: 1 });

test('the browser entry constructs a text model without a DOM', () => {
  const window = {};
  runInNewContext(readFileSync(require.resolve('./audit_results.js'), 'utf8'), { window });
  const v = report('groups', [{ id: '<part>', net: 'data:text/plain,omitted', group_id: 'G', member_count: 1 }]);
  const m = window.auditResult('pcb.audit', v);
  assert.equal(m.rows[0][0][0], '<part>');
  assert.doesNotMatch(m.rows[0][0][1], /omitted/);
});

test('nominal contacts and near tangencies retain distinct evidence, nets, margin and layers', () => {
  const near = { ...hit, second_net: '', relation: 'unnamed', basis: 'nominal_stroke_and_annulus',
    evidence: 'within_numerical_band', overlap_margin_mil: -1e-10 };
  const m = model(report('contacts', [hit, near], { target_modeled: true, pair_search: search('via') }));
  assert.match(m.subject, /示例.*板 A.*board/);
  assert.deepEqual(m.facts[0], ['指定对象', '已纳入铜几何模型']);
  assert.deepEqual(m.facts[1], ['查找邻件的对象', 'via']);
  assert.deepEqual(m.rows[0], [['line', '网络 P'], ['via', '网络 N'], ['名义铜形状重叠', '异名网络', '层号 1'],
    ['0.5 mil', '走线中心线进入铜环']]);
  assert.match(m.rows[1][2].join(), /接近相切.*未命名/);
  assert.match(m.rows[1][3][0], /-1e-10 mil/);
  assert.match(m.notes.join(), /1e-9 mil/);
  assert.match(m.notes.join(), /第三方孔槽/);
  assert.doesNotMatch(m.rows.flat(3).join(), /短路|交点坐标|实测/);
});
test('groups and unmatched expose only returned membership and terminal evidence', () => {
  const g = model(report('groups', [{ id: 'line', net: 'P', group_id: 'G', member_count: 3 }]));
  assert.deepEqual(g.rows[0], [['line', '网络 P'], ['G'], ['3']]);
  const u = model(report('unmatched', [{ id: 'via', net: 'P', location: 'via', point: [0, -6] }],
    { total: 15, offset: 6, next_offset: 7 }));
  assert.match(u.range, /15.*7–7/);
  assert.deepEqual(u.rows[0], [['via', '网络 P'], ['过孔中心'], ['(0, -6)']]);
  assert.match(u.notes.join(), /未建模.*连接/);
});
test('hole and outline distances show the signed gap and geometry actually reported', () => {
  const h = model(report('hole_distances', [{ ...opening, nearest: {
    id: 'slot', kind: 'round_slot_region', center: [7, 4], diameter: 4, gap_mil: -1
  } }], { target_modeled: true }));
  assert.match(h.facts[0][1], /开孔模型/);
  assert.deepEqual(h.rows[0][1], ['slot', '圆形槽区', '中心 (7, 4)', '直径 4 mil']);
  assert.deepEqual(h.rows[0][2], ['-1 mil']);
  assert.match(h.notes.join(), /偏心孔/);
  const e = model(report('edge_distances', [{ ...opening, center_relative_to_rectangle: 'inside',
    nearest: { id: 'side', from: [0, 0], to: [0, 20], gap_mil: 0 } }]));
  assert.match(e.rows[0][0].join(), /孔心在矩形内/);
  assert.deepEqual(e.rows[0][1], ['side', '起点 (0, 0)', '终点 (0, 20)']);
  assert.deepEqual(e.rows[0][2], ['0 mil']);
  const unknown = model(report('edge_distances', [{ ...opening, nearest: null, center_relative_to_rectangle: null }],
    { observed_axis_aligned_rectangle_mil: null, coverage: { ...report('edge_distances', []).coverage, straight_outline_segments: 0 } }));
  assert.match(unknown.rows[0][0].join(), /位置未知/);
  assert.deepEqual(unknown.rows[0][2], ['无距离值']);
  const single = model(report('hole_distances', [{ ...opening, nearest: null }]));
  assert.match(single.rows[0][1][0], /无其他/);
});
test('filtered empty, absent target, later empty page and unfiltered queries keep their scope', () => {
  const audited = modeled => model(report('contacts', [], { target_modeled: modeled,
    ...(modeled !== null && { pair_search: search('target') }) }));
  assert.match(audited(true).notes.join(), /筛选条件/);
  assert.match(audited(false).warnings.join(), /未收录/);
  assert.match(audited(null).facts[0][1], /未按 ID/);
  const past = model(report('groups', [], { total: 2, offset: 3 }));
  assert.match(past.notes.join(), /偏移量/);
  assert.match(past.notes.join(), /未运行原生 DRC/);
});
test('summary fits the standard result cards with no invented table entries', () => {
  const m = model(report('summary', [{ modeled_objects: 3, named_groups: 2, positive_overlap_pairs: 1,
    different_named_net_overlaps: 0, near_tangencies: 0, unmatched_named_terminals: 2 }]));
  assert.deepEqual(m.facts.at(-1), ['未观察到同网接触的端点及过孔', '2']);
  assert.deepEqual(m.rows, []);
});
test('target-group scope shows the selected net, distinguishes missing and unnamed, and rejects rows on another net', () => {
  const scan = { scope: 'requested_net', id: 'line', net: 'P', x_candidates_examined: 3 };
  const r = { id: 'line', net: 'P', group_id: 'A', member_count: 3 };
  const v = report('groups', [r], { target_modeled: true, pair_search: scan });
  assert.match(model(v).facts.flat().join(), /分组比较范围,网络 P/);
  assert.equal(model({ ...v, items: [{ ...r, net: 'other' }] }), null);
  for (const modeled of [false, true]) {
    const empty = report('groups', [], { target_modeled: modeled, pair_search: { ...scan, net: null, x_candidates_examined: 0 } });
    assert.match(model(empty).facts.flat().join(), /无可用于分组的网名/);
  }
  const empty = report('groups', [], { target_modeled: true, pair_search: { ...scan, x_candidates_examined: 0 } });
  empty.coverage.native = { unrecognized_enabled_copper_layer_ids: [80], vias_without_modeled_outer_layer: 1 };
  assert.match(model(empty).warnings.join(), /1 个过孔仅计入开孔.*80/);
});
test('a signed nominal distance inside the band remains visible without a definite overlap conclusion', () => {
  const n = { id: 'other', kind: 'round_pad_hole', center: [0.3, 0], diameter: 0.4,
    gap_mil: -5.551115123125783e-17, numerical_band_mil: 1e-14, gap_relation: 'within_numerical_band' };
  const v = report('hole_distances', [{ ...opening, center: [0, 0], diameter: 0.2, nearest: n }]);
  v.coverage.native = { native_slot_pad_holes: 2 };
  const m = model(v);
  assert.deepEqual(m.rows[0][2], ['-5.551115123125783e-17 mil', '接近相切，正负号不确定', '数值容差 1e-14 mil']);
  assert.match(m.warnings.join(), /2 个长槽焊盘孔/);
  n.gap_relation = 'negative_gap';
  assert.equal(model(v), null);
});
test('unknown shapes, incompatible receipts, units and malformed pages fall back to JSON', () => {
  const valid = report('contacts', [hit]);
  assert.equal(auditResult('pcb.drc', valid), null);
  for (const patch of [{ view: 'constructor' }, { units: 'mm' }, { target_modeled: undefined },
    { state: 'unknown' }, { issue: 'audit_size' }, { coverage: null }, { total: 2 }, { next_offset: 3 },
    { target_modeled: false }, { pair_search: search('unconfirmed') }, { items: [null] },
    { items: [{ ...hit, basis: 'some_new_geometry' }] }, { items: [{ ...hit, relation: 'same_net' }] },
    { items: [{ ...hit, overlap_margin_mil: -0.5 }] }]) assert.equal(model({ ...valid, ...patch }), null);
  assert.equal(model(report('hole_distances', [{ ...opening, nearest: { id: 'partial', gap_mil: 5 } }])), null);
  assert.equal(model(report('edge_distances', [{ ...opening, nearest: null, center_relative_to_rectangle: 'inside' }],
    { observed_axis_aligned_rectangle_mil: null })), null);
});
