const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runInNewContext } = require('node:vm');
const { readFileSync } = require('node:fs');
const { drcResult } = require('./drc_results.js');

const batch = 'd'.repeat(64);
const base = { mode: 'run', result_scope: 'fresh_run', source_stable: true,
  editor: { project: '示例', project_id: 'p' }, pcb: { name: '信号板', id: 'b' },
  state: 'passed', passed: true, failed_rules: 0, reported_violations: 0, detail_count_matches: true,
  checked_at: 17001, batch_id: batch, total: 0, offset: 0, next_offset: null, items: [] };
const last = { mode: 'last', result_scope: 'cached_unattributed', passed: null };
const report = (patch = {}) => drcResult('pcb.drc', { ...base, ...patch });

test('fresh and cached passing states retain different board conclusions', () => {
  const window = {};
  runInNewContext(readFileSync(require.resolve('./drc_results.js'), 'utf8'), { window });
  const live = window.drcResult('pcb.drc', base);
  assert.equal(live.facts[0][1], '通过');
  assert.match(live.subject, /读取时.*示例.*信号板.*b/);
  const cache = report(last);
  assert.deepEqual(cache.facts.slice(0,2), [['当前板检查结论','此次仅查看缓存'],['缓存记录的状态','通过']]);
  assert.match(cache.warnings.join(), /最初对哪块板/);
  assert.equal(report({ ...last, passed: true }),null);
});

test('failed checks show only returned fields, keep the native units unknown and limit long or unrelated data', () => {
  const row = { globalIndex:'v', ruleName:'线距', errorType:'几何', obj1:'a', obj1Type:'铜线',
    obj2:'b', explanation:'过近', position:{x:0,y:-4}, layerIds:[1,2], clearance:0, minDistance:3,
    irrelevant:'MUST_NOT_DISCLOSE' };
  const m = report({state:'failed',passed:false,reported_violations:2,total:2,items:[row,
    {globalIndex:'v2', explanation:'data:text/plain,private',ruleName:'x'.repeat(600)}]});
  assert.deepEqual(m.rows[0][4], ['坐标 (0, -4)','层号 1、2','原生间距 0','原生最小距离 3']);
  assert.deepEqual(m.rows[0][3], ['a（铜线）','b']);
  assert.equal(m.facts[0][1],'发现违规');
  assert.match(m.notes.join(), /未注明其单位/);
  assert.doesNotMatch(JSON.stringify(m), /MUST_NOT_DISCLOSE|private|x{120}/);
  assert.deepEqual(m.rows[1][3], ['对象未提供']);
  assert.deepEqual(m.rows[1][4], ['位置与尺寸未知']);
});

test('incomplete, pending and contradictory native counts do not imply success', () => {
  const m = report({state:'incomplete',failed_rules:2,passed:null,total:1,reported_violations:9,
    detail_count_matches:false,items:[{globalIndex:'a'}]});
  assert.equal(m.facts[0][1],'无法判定');
  assert.match(m.warnings.join(), /部分规则未完成.*明细总数不同/);
  for (const state of ['notChecked','checking']) {
    assert.match(report({state,passed:null}).notes.join(), /尚未给出已完成/);
  }
  assert.match(report({state:'failed',passed:null}).warnings.join(), /原生状态与违规数不一致/);
});

test('time and offset govern the read-only continuation prompt, including beyond the end', () => {
  const p = { state:'failed', passed:false, total:3, reported_violations:3, items:[{globalIndex:'a'}], next_offset:1 };
  const first = report(p);
  assert.match(first.range, /1–1 \/ 3/);
  assert.ok(first.notes.some(s => s.includes('mode=last、offset=1 和 batch_id=' + batch)));
  const next = report({...p,...last,offset:1,next_offset:2});
  assert.match(next.notes.join(), /mode=last、offset=2/);
  for (const checked_at of [0,null]) {
    const unknown = report({...p,checked_at,batch_id:null,next_offset:null});
    assert.match(unknown.notes.join(), /仅能查看首页/);
    assert.doesNotMatch(unknown.notes.join(), /batch_id=/);
  }
  const past = report({...p,...last,items:[],offset:9,next_offset:null});
  assert.match(past.notes.join(), /超出/);
  assert.doesNotMatch(past.notes.join(), /batch_id=/);
});

test('known host interruptions have a distinct summary without raw host messages or invented board identity', () => {
  const error = Object.assign(new Error('sensitive host detail'), {code:'incomplete_drc'});
  for (const value of [error, {ok:false,error:{code:'drc_batch_changed',message:'sensitive host detail'}}]) {
    const m = drcResult('pcb.drc',value);
    assert.deepEqual(m.facts,[]);
    assert.deepEqual(m.rows,[]);
    assert.equal(m.subject,'');
    assert.doesNotMatch(JSON.stringify(m),/sensitive/);
    assert.equal(m.warnings.length,1);
  }
  assert.equal(drcResult('pcb.drc',Object.assign(new Error('not sent'),{code:'cli_timeout',notSent:true})),null);
  assert.equal(drcResult('pcb.drc',{ok:false,error:{code:'unknown'}}),null);
  assert.equal(drcResult('pcb.drc',{...base,ok:false,error:{code:'drc_batch_changed'}}),null);
});

test('unrecognized, inconsistent or unsafe receipts are left to the full structured result', () => {
  assert.equal(drcResult('pcb.audit',base),null);
  for (const patch of [{state:'constructor'}, {source_stable:false}, {result_scope:'cached_unattributed'},
    {mode:'default'}, {checked_at:0}, {batch_id:'arbitrary'}, {detail_count_matches:false}, {items:[null]},
    {offset:1}, {checked_at:null,batch_id:null,next_offset:1}, {passed:null}, {editor:{}},
    {...last,offset:1,batch_id:null,checked_at:null}, {total:1,reported_violations:1,items:[]},
    {state:'incomplete',passed:true}, {total:1,reported_violations:1,state:'failed',passed:false,items:[{}]}])
    assert.equal(report(patch),null);
});
