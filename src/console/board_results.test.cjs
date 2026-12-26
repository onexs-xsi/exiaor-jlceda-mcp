'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boardResult } = require('./board_results.js');
const model = v => boardResult('file.board', v);

function page(view, items) {
  return {
    view, items, offset: 0, total: items.length, next_offset: null,
    project: { name: '合成板', conflicts: 0 },
    summary: { boards: 1, components: 2, mappings: 3, issues: 0, unknown: 0, [view]: items.length },
    units: { coordinates: 'mil', angles: 'deg CCW' }, model_scope: 'Exact ID comparison only.'
  };
}
const pcb = { document_id: 'board-a', file: 'pcb/layout.epcb2', line: 9 };
function component() {
  const declaration = source => ({
    status: 'present', model_id: 'abc-01', model_status: 'declared', transform_format: 'nine_numbers', source
  });
  return {
    ...pcb, type: 'COMPONENT', id: 'u', designator: 'U1', value: '10k', name: null,
    x: 100, y: -5, angle: 0, layer_id: 1, footprint_id: 'fp', device_id: 'dev',
    device_resolved: true, footprint_resolved: true, has_pad_net_key: true,
    model_evidence: {
      model_loaded: false, geometry_checked: false, assembly_checked: false,
      reference_comparison: 'same_id', instance: declaration({ ...pcb, field: 'attrs' }),
      device: declaration({ document_id: 'dev', file: 'pcb/layout.epcb2', line: 17, field: 'attributes' })
    }
  };
}

test('实例与模板使用各自来源，短标识相同也不表示装配已验证', () => {
  const r = component();
  r.model_evidence.instance.transform_format = 'unsupported_matrix';
  r.model_evidence.device.raw = '<script>hidden()</script>';
  const m = model(page('components', [r]));
  assert.equal(m.subject, '合成板');
  const [ref, a, b, check] = m.rows[0];
  assert.match(ref.join(' '), /U1.*10k.*board-a.*实例 u.*9 行/);
  assert.match(a.join(' '), /abc-01.*矩阵.*\(100, -5\) mil.*0°/);
  assert.match(b.join(' '), /abc-01.*九个数值.*dev.*17 行/);
  assert.equal(check[0], '标识相同');
  assert.match(m.notes.join(' '), /未加载模型.*装配/);
  assert.doesNotMatch(JSON.stringify(m), /hidden|script/);
  assert.ok(m.rows.every(row => row.length === m.headers.length &&
    row.every(cell => cell.every(s => typeof s === 'string'))));
});

test('不同标识、值省略、独立来源和冲突分别显示，不把缺失当成相同', () => {
  const r = component();
  const e = r.model_evidence;
  const result = () => model(page('components', [r])).rows[0];
  e.device.model_id = 'ABC-01';
  e.reference_comparison = 'different_id';
  assert.equal(result()[3][0], '标识不同');
  e.reference_comparison = 'unavailable';
  Object.assign(e.instance, { model_status: 'value_omitted', model_id: null });
  assert.match(result()[1][0], /省略/);
  assert.equal(result()[3][0], '无法对照');
  const unavailable = { source: null, model_status: 'unavailable', model_id: null, transform_format: 'unavailable' };
  e.instance = { ...unavailable, status: 'separate_model_attributes' };
  e.device = { ...unavailable, status: 'conflict' };
  r.device_resolved = false;
  assert.match(result()[1][0], /独立模型属性/);
  assert.match(result()[2][0], /冲突/);
  assert.equal(result()[3][0], '无法对照');
});

test('板文档分页保留跳过冲突的状态，范围与筛选前统计分开', () => {
  const v = page('boards', [{ document_id: 'board-b', title: '底板', files: 2,
    effective_records: 7, conflicts: 1, skipped: true }]);
  v.total = v.summary.boards = 3;
  v.offset = v.summary.issues = 1;
  v.project.conflicts = v.next_offset = 2;
  const m = model(v);
  assert.match(m.range, /共 3 项.*2–2/);
  assert.match(m.rows.flat(2).join(' '), /底板.*board-b.*2 个文件.*7.*已跳过.*1 条冲突/);
  assert.match(m.warnings.join(' '), /2 条冲突.*1 项/);
  assert.match(m.notes.join(' '), /筛选前/);
});

test('映射按板与封装区分同名对象，保留编号前导零，不展示复合键', () => {
  const a = { ...pcb, id: 'opaque-key', type: 'PAD_NET', component_id: 'u', footprint_id: 'fp',
    net: 'PWR', local_id: 'p', pad_number: '01', status: 'local_id_match',
    local_source: { document_id: 'fp', file: 'pcb/layout.epcb2', line: 28, id: 'p', type: 'PAD' } };
  const b = { ...a, document_id: 'board-b', status: 'pad_identity_mismatch' };
  delete b.local_source;
  const c = { ...b, type: 'FOOTPRINT_NET', net: null, pad_number: null, status: 'unresolved_mapping_component' };
  const m = model(page('mappings', [a, b, c]));
  assert.match(m.rows[0].flat().join(' '), /board-a.*焊盘号 01.*匹配.*28 行/);
  assert.match(m.rows[1].flat().join(' '), /board-b.*身份不符/);
  assert.match(m.rows[2].flat().join(' '), /网名不可用.*封装映射.*实例未解析/);
  assert.doesNotMatch(JSON.stringify(m), /opaque-key/);
  a.local_source.document_id = 'another';
  assert.equal(model(page('mappings', [a])), null);
});

test('未识别视图、可疑载荷、矛盾来源、单位或分页无法核对时交回原始结果', () => {
  const empty = page('components', []);
  assert.match(model(empty).notes.join(' '), /没有返回/);
  assert.equal(boardResult('pcb.inspect', empty), null);
  for (const value of [null, {}, { ...empty, view: 'toString' }, { ...empty, error: true },
    { ...empty, next_offset: 1 }, { ...empty, units: { coordinates: 'mm' } }]) assert.equal(model(value), null);
  for (const mutate of [
    e => { e.instance.model_id = 'data:model/step;base64,data'; },
    e => { e.instance.model_id = 'x'.repeat(65); },
    e => { e.device.source.file = '../outside'; },
    e => { e.instance.source.document_id = 'board-b'; },
    e => { e.device.transform_format = '__proto__'; },
    e => { e.reference_comparison = 'different_id'; },
    e => { e.assembly_checked = true; }
  ]) {
    const r = component();
    mutate(r.model_evidence);
    assert.equal(model(page('components', [r])), null);
  }
});
