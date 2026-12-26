'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { moduleTarget, moduleReceipt, moduleContinue } = require('./module_flow.js');

const now = 1800000000;
const target = { project:'合成工程', project_id:'P', page_id:'D' };
const placements = [{alias:'输入',primitive_id:'p1'}, {alias:'输出',primitive_id:'p2'}];
const net = { net:'SIG', from:{alias:'输入',pin_number:'01'}, to:{alias:'输出',pin_number:'2'} };
function template() {
  return structuredClone({ ...target, origin:[50,-40], parts:[
    {alias:'输入',device_id:'sys',expected_part:'C1',at:[-10,0]},
    {alias:'输出',device_id:'sys',expected_part:'C1',at:[20,30],sub_part:'A',rotation:90,mirror:true}
  ], wires:[{ ...net, via:[[20,0]] }] });
}
function preview(index = 0) {
  const input = template();
  input.placements = structuredClone(placements.slice(0,index));
  const steps = input.parts.map(({alias}, i) => ({
    kind:'add_part', alias, primitive_id: input.placements[i]?.primitive_id ?? null
  }));
  steps.push({kind:'add_wire', ...structuredClone(net), primitive_id:null});
  const expires = now + 600, digest = 'a'.repeat(64);
  const result = {
    confirmed:steps.slice(0,index), remaining:steps.slice(index), step:structuredClone(steps[index]),
    complete:false, applied:false, persistence_verified:false, prior_execution_verified:false,
    confirmation_scope:'Current active page objects only. Prior execution and saved state were not checked.',
    editor:{project:target.project,project_id:target.project_id}, page:{id:target.page_id},
    units:{xy:'10 mil',rotation:'deg'}, revision:digest, expires_unix:expires, plan_id:expires+'-'+digest,
    request:{...target,save:false}
  };
  if (index === 2) {
    input.save = result.request.save = true;
    const pins = [{component_id:'p1',pin_id:'same'}, {component_id:'p2',pin_id:'same'}];
    const edit = {kind:'add_wire', net:net.net, points:[[45,-40],[70,-40],[70,-5]], pins};
    result.request.change = {kind:'drawing',edit};
    result.before = {id:null,net:null,endpoint:null,segments:[[45,-40,70,-40],[70,-40,70,-5]],
      contacts:[{...pins[1], x:70, y:-5, no_connect:false},{...pins[0], x:45, y:-40, no_connect:false}]};
  } else {
    result.request.change = {kind:'add_part', device_id:'sys', expected_part:'C1', sub_part:index ? 'A' : null,
      x:index ? 70 : 40, y:index ? -10 : -40, rotation:index ? 90 : 0, mirror:index === 1};
    result.before = {device_id:'sys',part:'C1',library_id:'system',symbol:'R',footprint:null,unit:'A'};
  }
  return [input, result];
}
function applied(flow, primitive_id) {
  return { state:'verified', verified:true, operation:flow.kind, plan_id:flow.args.plan_id,
    before_revision:flow.preview.revision, after_revision:'b'.repeat(64), page_id:target.page_id,
    primitive_id, saved:flow.args.request.save, phase:flow.args.request.save ? 'after_save' : 'readback' };
}

test('只带入一条冻结的原样写入请求，保留相对坐标和前导零，不能依靠旧表单续接', () => {
  for (const i of [0,1,2]) {
    const [t, p] = preview(i);
    const flow = moduleTarget(t, p, structuredClone(t), now);
    assert.equal(flow.id, 'schematic.apply');
    assert.equal(flow.kind, i === 2 ? 'add_wire' : 'add_part');
    assert.deepEqual(flow.args, {request:p.request, plan_id:p.plan_id});
    assert.ok(Object.isFrozen(flow.args.request.change) && Object.isFrozen(flow.template.parts[1]));
    const sent = structuredClone(flow.args);
    assert.throws(() => { flow.args.request.save = true; }, TypeError);
    t.parts[0].alias = '其他'; p.request.project = '已切换'; p.step.kind = 'remove_part';
    assert.deepEqual(flow.args, sent);
    assert.equal(moduleTarget(flow.template, flow.preview, t, now), null);
    const result = applied(flow, i === 2 ? 'w1' : 'p'+(i+1));
    assert.equal(moduleReceipt(flow, sent, result), result.primitive_id);
    const next = moduleContinue(flow, sent, result);
    const expected = template();
    expected.placements = placements.slice(0, Math.min(i+1, 2));
    if (i === 2) expected.wire_ids = ['w1'];
    expected.save = false;
    assert.deepEqual(next, expected);
    assert.equal(next.wires[0].from.pin_number, '01');
    next.parts[0].alias = '可重新编辑';
    assert.equal(flow.template.parts[0].alias, '输入');
    assert.equal(Object.hasOwn(next, 'plan_id'), false);
    assert.equal(Object.hasOwn(next, 'confirmed'), false);
  }
});

test('省略绑定和导线可从单件开始，已绑定的导线只能按模板前缀继续', () => {
  const [t, v] = preview();
  delete t.placements;
  delete t.wires;
  t.parts.length = v.remaining.length = 1;
  const first = moduleTarget(t, v, t, now);
  assert.deepEqual(moduleContinue(first, first.args, applied(first, 'p1')).placements, [placements[0]]);

  const [wired, p] = preview(2);
  const prior = {net:'OLD', from:{alias:'输入',pin_number:'3'}, to:{alias:'输出',pin_number:'4'}};
  wired.wires.unshift(prior);
  wired.wire_ids = ['wire-1'];
  p.confirmed.push({ ...prior, kind:'add_wire', primitive_id:'wire-1' });
  const flow = moduleTarget(wired, p, wired, now);
  assert.deepEqual(moduleContinue(flow, flow.args, applied(flow, 'wire-2')).wire_ids, ['wire-1','wire-2']);
  assert.equal(moduleContinue(flow, flow.args, applied(flow, 'wire-1')), null);
  wired.wire_ids[0] = 'another';
  assert.equal(moduleTarget(wired, p, wired, now), null);
});

test('过期、异常未来时间、已全部匹配与确认范围异常都没有写入口', () => {
  const [t, v] = preview();
  for (const time of [NaN, Infinity, now-1, now+600, now+601]) {
    assert.equal(moduleTarget(t, v, t, time), null);
  }
  assert.ok(moduleTarget(t, v, t, now+599.99));
  const [done, v2] = preview(2);
  done.wire_ids = ['w1'];
  v2.confirmed.push({...v2.step,primitive_id:'w1'});
  Object.assign(v2, {complete:true, remaining:[], step:null, request:null, plan_id:null, expires_unix:null});
  delete v2.before;
  assert.equal(moduleTarget(done,v2,done,now), null);
  for (const patch of [{applied:true}, {prior_execution_verified:true}, {persistence_verified:true},
    {confirmation_scope:'all'}, {revision:'bad'}, {plan_id:'0-'+'b'.repeat(64)}, {step:null}, {complete:true},
    {code:'stale_plan'}, {result:{state:'cancelled'}}]) {
    assert.equal(moduleTarget(t, {...v,...patch}, t, now), null);
  }
});

test('回显本身正确也须逐项核对目标、冻结前缀、剩余顺序与模板当前放置参数', () => {
  for (const mutate of [
    t => t.project = '另一个工程', t => t.page_id = '其他图页', t => t.project_id = '另一个标识',
    t => t.save = true, t => t.parts.reverse(), t => t.parts[1].at[1]++,
    t => t.origin[0]++, t => t.origin[0] = 2147483647, t => t.parts[1].rotation = 0,
    t => t.parts[1].mirror = false, t => t.parts[1].sub_part = null,
    t => t.parts[1].device_id = 'sys2', t => t.parts[1].expected_part = 'C2',
    t => t.placements[0].primitive_id = 'p2', t => t.placements[0].alias = '输出',
    t => t.wire_ids = ['w1'], t => t.wires[0].from.pin_number = '1', t => t.wires[0].net = 'NC',
    t => t.parts[1].at = t.parts[0].at, t => t.extra = true, t => t.save = null,
    (_,p) => p.request.extra = 'unknown', (_,p) => p.request.change.text = 'extra',
    (_,p) => p.request.change.kind = 'remove_part', (_,p) => p.request.change.x++,
    (_,p) => p.request.project_id = p.editor.project_id = 'other', (_,p) => p.step.extra = true,
    (_,p) => p.remaining.pop(), (_,p) => p.confirmed[0].primitive_id = 'evil'
  ]) {
    const [t,p] = preview(1);
    mutate(t,p);
    assert.equal(moduleTarget(t,p,t,now), null, String(mutate));
  }
});

test('同一局部原语号可属于不同器件，顺序、接点、路径及相对拐点都要匹配', () => {
  for (const mutate of [
    t => t.wires[0].via = [], t => t.wires[0].via = [[20,1]], t => t.placements.reverse(),
    t => t.wires[0].to.pin_number = '03', t => t.wires[0].net = 'ERR',
    (_,p) => p.request.change.edit.net = 'ERR', (_,p) => p.request.change.edit.pins.reverse(),
    (_,p) => p.before.contacts[0].no_connect = true, (_,p) => p.before.contacts[0].x++,
    (_,p) => p.before.segments[1][3]++, (_,p) => p.request.change.edit.points[0][0]++,
    (_,p) => p.request.change.edit.pins[0].component_id = 'sys', (_,p) => p.request.change.edit.pins[0].extra = true
  ]) {
    const [t,p] = preview(2);
    mutate(t,p);
    assert.equal(moduleTarget(t,p,t,now), null, String(mutate));
  }
});

test('只有精确请求和读回修订、新图元、阶段、保存结果全部匹配才能续接', () => {
  for (const i of [1,2]) {
    const [t,p] = preview(i);
    const flow = moduleTarget(t,p,t,now);
    const result = applied(flow, 'fresh');
    const reject = (s, v) => {
      assert.equal(moduleReceipt(flow, s, v), null);
      assert.equal(moduleContinue(flow, s, v), null);
    };
    for (const patch of [
      {plan_id:'other'}, {page_id:'other'}, {project_id:'other'}, {verified:false}, {state:'unknown'},
      {state:'save_failed'}, {state:'cancelled'}, {error:'retry'}, {code:'plan_consumed'},
      {applied:false}, {not_sent:true}, {result:{state:'rejected'}},
      {before_revision:'c'.repeat(64)}, {after_revision:'bad'}, {after_revision:p.revision},
      {primitive_id:'p1'}, {primitive_id:''}, {primitive_id:' new'}, {operation:'remove_part'},
      {saved:!t.save}, {phase:t.save ? 'readback' : 'after_save'}
    ]) reject(flow.args, {...result,...patch});
    for (const k of Object.keys(result)) {
      const partial = {...result}; delete partial[k]; reject(flow.args,partial);
    }
    const edited = structuredClone(flow.args);
    edited.request.save = !edited.request.save;
    reject(edited,result);
    reject({...flow.args,confirmed:true},result);
    reject(flow.args,{state:'verified',result});
    assert.equal(moduleContinue(structuredClone(flow),flow.args,result),null);
    const next = moduleContinue(flow, flow.args, result);
    assert.equal(moduleTarget(next, p, next, now), null);
  }
});

test('浏览器仅安装核对函数，结果检查未加载时不会带入写入', () => {
  const window = {};
  const context = {window,structuredClone};
  runInNewContext(readFileSync(require.resolve('./module_flow.js'), 'utf8'), context);
  const [t,p] = preview();
  assert.equal(window.moduleFlow.moduleTarget(t,p,t,now),null);
  runInNewContext(readFileSync(require.resolve('./module_results.js'), 'utf8'), context);
  assert.equal(window.moduleFlow.moduleTarget(t,p,t,now).kind,'add_part');
});
