'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { moduleResult } = require('./module_results.js');
const model = v => moduleResult('schematic.module', v);

const part = (alias, primitive_id = null) => ({ kind: 'add_part', alias, primitive_id });
const wire = (primitive_id = null) => ({ kind: 'add_wire', net: 'SIG',
  from: { alias: '输入', pin_number: '01' }, to: { alias: '输出', pin_number: '2' }, primitive_id });
const digest = 'e'.repeat(64), expires = 1800000000;
const request = change => ({ project: '合成工程', project_id: 'project', page_id: 'page', save: false, change });
function receipt(confirmed, remaining) {
  const complete = remaining.length === 0;
  return { complete, confirmed, remaining, step: remaining.length ? structuredClone(remaining[0]) : null,
    confirmation_scope: 'Current active page objects only. Prior execution and saved state were not checked.',
    persistence_verified: false, prior_execution_verified: false, applied: false,
    request: null, plan_id: complete ? null : expires + '-' + digest, expires_unix: complete ? null : expires,
    units: { xy: '10 mil', rotation: 'deg' }, editor: { project: '合成工程', project_id: 'project' },
    page: { id: 'page', name: '图页' }, revision: digest };
}
function place() {
  const r = receipt([part('输入', 'p1')], [part('输出'), wire()]);
  r.request = request({ kind: 'add_part', device_id: 'sys1', expected_part: 'C123', sub_part: null,
    x: 0, y: -5, rotation: 90, mirror: false });
  r.before = { device_id: 'sys1', part: 'C123', library_id: 'system', symbol: 'R', footprint: null, unit: 'A' };
  return r;
}
function route() {
  const r = receipt([part('输入', 'p1'), part('输出', 'p2')], [wire()]);
  const pins = [{ component_id: 'p1', pin_id: 'local' }, { component_id: 'p2', pin_id: 'local' }];
  r.request = request({ kind: 'drawing', edit: { kind: 'add_wire', net: 'SIG', points: [[0,0],[10,0],[10,5]], pins } });
  r.request.save = true;
  r.before = { id: null, net: null, endpoint: null, segments: [[0,0,10,0],[10,0,10,5]],
    contacts: [{ ...pins[1], x: 10, y: 5, no_connect: false }, { ...pins[0], x: 0, y: 0, no_connect: false }] };
  return r;
}
test('部分绑定后只列一个放置动作，标明系统器件、实际单元、坐标和保存范围', () => {
  const v = place(), m = model(v);
  assert.match(m.subject, /合成工程.*project.*图页.*page/);
  assert.match(m.range, /1 \/ 3/);
  assert.match(m.rows[0].flat().join(), /下一步.*输出.*C123.*sys1.*单元 A.*\(0, -5\).*90°.*无镜像/);
  assert.deepEqual(m.rows[1], [['已观测绑定','器件'],['输入'],['图页原语 p1']]);
  assert.equal(m.rows.length, 2);
  assert.match(m.notes.join(), /10 mil.*未要求保存/);
  assert.match(m.notes.join(), /执行过.*是否已保存.*未核实/);
  assert.match(m.notes.join(), /前一次写入结果不明.*原计划号/);
  assert.doesNotMatch(JSON.stringify(m.rows), /SIG/);
});
test('导线使用相对组件的原语 ID、精确引脚编号、完整路线及整页保存警告', () => {
  const m = model(route());
  assert.match(m.rows[0][1].join(), /输入 · 引脚 01 · p1 \/ local.*输出 · 引脚 2 · p2 \/ local/);
  assert.deepEqual(m.rows[0][2], ['2 个线段', '(0, 0) → (10, 0) → (10, 5)']);
  assert.match(m.warnings.join(), /整个活动图页.*其他待保存/);
  assert.equal(m.rows.filter(row => row[0][0].startsWith('下一步')).length, 1);
});
test('首次读取没有绑定时只给出首件预览', () => {
  const v = place();
  v.confirmed = [];
  v.remaining = [part('输入'), part('输出'), wire()];
  v.step = part('输入');
  const m = model(v);
  assert.match(m.range, /0 \/ 3/);
  assert.equal(m.rows.length, 1);
  assert.match(m.rows[0][0].join(), /下一步.*输入/);
});
test('全部匹配只显示活动图页上的已绑定对象；较长绑定列表保留总数', () => {
  const bound = [part('输入','p1'), part('输出','p2'), ...Array.from({length:5}, (_,i) => part('R'+i,'r'+i)), wire('w')];
  const m = model(receipt(bound, []));
  assert.match(m.title, /当前图页.*匹配/);
  assert.match(m.range, /8 \/ 8/);
  assert.equal(m.rows.length, 6);
  assert.match(m.rows.at(-1).flat().join(), /已观测绑定.*导线.*SIG.*图页原语 w/);
  assert.equal(m.rows.some(row => row[0][0].startsWith('下一步')), false);
  assert.match(m.notes.join(), /末六项/);
  assert.doesNotMatch(JSON.stringify(m), /已保存成功|写入成功/);
});
test('未知状态、图页或计划不符、绑定不连贯及下一步身份矛盾均交回 JSON', () => {
  assert.equal(moduleResult('schematic.apply', place()), null);
  for (const mutate of [
    v => v.applied = true, v => v.complete = true, v => v.persistence_verified = true, v => v.saved = false,
    v => v.step.alias = '其他', v => v.request.project_id = '另一个工程', v => v.request.page_id = '兄弟页',
    v => v.expires_unix++, v => v.revision = 'short', v => v.units.xy = 'mil',
    v => v.remaining[0].primitive_id = 'not-null', v => v.remaining.push(part('输入')), v => v.before.part = 'C124',
    v => v.request.change.sub_part = 'B', v => v.request.change.rotation = 15, v => v.request.change.kind = 'remove_part'
  ]) {
    const v = place(); mutate(v); assert.equal(model(v), null);
  }
  for (const mutate of [
    v => v.confirmed[1].primitive_id = 'p1', v => v.request.change.edit.pins.reverse(), v => v.before.contacts[0].no_connect = true,
    v => v.before.segments[1][3] = 6, v => v.request.change.edit.net = 'OTHER',
    v => v.remaining[0].to.alias = '陌生器件', v => v.before.contacts.pop(),
    v => { v.request.change.edit.points = [[0,0],[5,0],[10,0],[10,5]]; v.before.segments = [[0,0,5,0],[5,0,10,0],[10,0,10,5]]; }
  ]) {
    const v = route(); mutate(v); assert.equal(model(v), null);
  }
  const done = receipt([part('输入','p1')], []);
  done.plan_id = expires + '-' + digest;
  assert.equal(model(done), null);
});
test('浏览器入口只生成通用表格的文本模型', () => {
  const window = {};
  runInNewContext(readFileSync(require.resolve('./module_results.js'), 'utf8'), { window });
  const v = place(); v.before.symbol = '<符号>'; v.before.footprint = 'data:model/private';
  const m = window.moduleResult('schematic.module', v);
  assert.ok(m.rows.every(r => r.length === m.headers.length && r.every(c => c.every(s => typeof s === 'string'))));
  assert.match(m.rows[0][1].join(), /<符号>/);
  assert.doesNotMatch(JSON.stringify(m), /model\/private/);
});
