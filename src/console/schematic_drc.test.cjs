'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { schematicDrcResult, nextSchematicDrc } = require('./schematic_drc.js');

const batch = 'a'.repeat(64), project = '合成原理图';
const base = {
  editor:{ project, project_id:'p', editor_version:'4', mode:'ONLINE' },
  page:{ id:'d', schematic_id:'s', name:'信号页' },
  native_scope:'current_schematic', source_guard_scope:'active_page_only',
  same_native_run:false, details_rechecked:true, pagination:'rerun_and_match_batch',
  batch_id:batch, offset:0, next_offset:null, total:0, items:[],
  gate_passed:true, passed:true, passed_basis:'native_gate_passed_and_details_empty'
};
const pending = { ...base, total:3, items:[{rule:'检查一',children:[{id:1},{id:2}]}], next_offset:1,
  passed:null, passed_basis:'native_gate_passed_with_detail_groups' };
const failed = { gate_passed:false, passed:false, passed_basis:'native_gate_failed' };
const model = value => schematicDrcResult('schematic.drc', value);

test('browser exports are independent of PCB summaries and the result table records the limited scope', () => {
  const pcb = () => 'PCB', window = { drcResult:pcb };
  runInNewContext(readFileSync(require.resolve('./schematic_drc.js'),'utf8'), {window});
  assert.equal(window.drcResult,pcb);
  const m = window.schematicDrcResult('schematic.drc',base);
  assert.equal(m.facts[0][1],'通过');
  assert.equal(m.facts[1][1],'通过');
  assert.equal(m.rows.length,0);
  assert.match(m.subject,/合成原理图.*原理图 s.*信号页.*d/);
  assert.match(m.notes.join(),/当前原理图.*仅限活动图页.*无法证明.*同一次/);
  assert.equal(window.nextSchematicDrc({project,limit:1},pending).batch_id,batch);
  assert.equal(schematicDrcResult('pcb.drc',base),null);
});

test('a successful gate with detail groups has a null conclusion, even past the last group', () => {
  const m = model(pending);
  assert.deepEqual(m.facts,[['综合结论','待核实'],['原生严格检查','通过'],['顶层明细分组','3']]);
  assert.match(m.warnings.join(),/passed=null/);
  assert.match(m.range,/1–1 \/ 3/);
  assert.match(m.notes.join(),/重新运行.*完整有序明细.*batch_id=.*offset=1/);
  assert.doesNotMatch(JSON.stringify(m),/mode=last|缓存/);
  const beyond = model({...pending,offset:4294967295,next_offset:null,items:[]});
  assert.equal(beyond.facts[0][1],'待核实');
  assert.match(beyond.range,/超出/);
  assert.doesNotMatch(beyond.notes.join(),/offset=/);
});

test('a failed strict check is conclusive even without any group', () => {
  for (const report of [base,pending]) {
    const m = model({...report,...failed});
    assert.equal(m.facts[0][1],'未通过');
    assert.equal(m.facts[1][1],'未通过');
    assert.equal(m.rows.length,report.items.length);
  }
  assert.match(model({...base,...failed}).warnings.join(), /未返回明细分组/);
});

test('group multiplicity and order survive pagination without promoting child records to violations', () => {
  const unknown = { nested:{rule:'private'}, custom:'private' };
  const group = {rule:'r',children:[{id:'private'},{id:'private'}]};
  const m = model({...pending,offset:1,total:5,next_offset:null,items:[group,unknown,group,
    {name:'data:text/plain,private',message:'x'.repeat(500)}]});
  assert.equal(m.rows.length,4);
  assert.deepEqual(m.rows.map(row => row[0][0]),['2','3','4','5']);
  assert.deepEqual(m.rows[0].slice(1),m.rows[2].slice(1));
  assert.match(m.rows[0][1].join(), /rule.*r/);
  assert.match(m.rows[0][2].join(), /数组.*2 项/);
  assert.match(m.rows[1][1].join(),/JSON/);
  assert.doesNotMatch(JSON.stringify(m), /private|x{120}/);
  assert.match(m.notes.join(), /顶层分组.*违规条数/);
});

test('continuation pins both identities and the exact digest; never refreshes automatically or mutates inputs', () => {
  const initial = Object.freeze({project,limit:1});
  const page = Object.freeze(pending);
  const args = {project,limit:1,page_id:'d',project_id:'p',offset:1,batch_id:batch};
  assert.deepEqual(nextSchematicDrc(initial,page),args);
  assert.equal(initial.offset,undefined);
  const second = {...pending,offset:1,next_offset:2};
  assert.deepEqual(nextSchematicDrc(args,second),{...args,offset:2});
  assert.equal(nextSchematicDrc({...args,offset:2},{...pending,offset:2,next_offset:null}),null);
  const standard = { ...pending,total:21,next_offset:20,items:Array(20).fill({unknown:true}) };
  assert.deepEqual(nextSchematicDrc({project},standard),{project,project_id:'p',page_id:'d',batch_id:batch,offset:20});
});

test('the submitted target, offset, limit and incoming batch must match before a rerun', () => {
  const args = {project,project_id:'p',page_id:'d',limit:1,batch_id:batch,offset:1};
  const current = {...pending,offset:1,next_offset:2};
  for (const patch of [
    {project:project+' '},{project_id:'other'},{page_id:'other'},{offset:0},{offset:null},{offset:1.5},
    {limit:2},{limit:undefined},{limit:0},{limit:null},{batch_id:null},{batch_id:undefined},{batch_id:'c'.repeat(64)},
    {mode:'last'},{pcb_id:'x'},{schematic_id:'s'},{unexpected:true}
  ]) assert.equal(nextSchematicDrc({...args,...patch},current),null,JSON.stringify(patch));
  assert.equal(nextSchematicDrc({project,limit:1,batch_id:'other'},pending),null);
  assert.equal(nextSchematicDrc(null,pending),null);
});

test('contradictory verdicts, obsolete and malformed results never produce a claim or a continuation', () => {
  for (const patch of [
    {passed:true},{passed:false},{passed:undefined},{gate_passed:false},{gate_passed:'true'},{passed_basis:base.passed_basis},
    {native_scope:'active_page_only'},{source_guard_scope:'current_schematic'},{details_rechecked:false},
    {same_native_run:true},{pagination:'last'},{batch_id:'A'.repeat(64)},{batch_id:null},{editor:{}},
    {page:{id:'d'}},{page:{schematic_id:'s'}},{page:{id:' ',schematic_id:'s'}},
    {total:32769},{total:0},{offset:-1},{offset:2},{next_offset:null},{next_offset:0},{next_offset:2},
    {items:[]},{items:[{}]},{items:[null]},{items:[[]]},{items:Array(101).fill({rule:'r'}),total:102,next_offset:101},
    {error:'other'},{issue:'changed'},{ok:false},{state:'passed'}
  ]) {
    const v = {...pending,...patch};
    assert.equal(model(v),null,JSON.stringify(patch));
    assert.equal(nextSchematicDrc({project,limit:1},v),null);
  }
  assert.equal(model({...base,passed:null}),null);
  assert.equal(model({...base,...failed,passed:true}),null);
  assert.equal(model({...base,offset:4294967296}),null);
  assert.equal(model({editor:base.editor,page:base.page,total:0,items:[],passed:true}),null);
});

test('interruptions disclose no host text and batch drift directs a fresh offset-zero request', () => {
  const error = Object.assign(new Error('private'),{code:'drc_result_changed'});
  const m = model(error);
  assert.deepEqual(m.facts,[]);
  assert.equal(m.subject,'');
  assert.match(m.warnings[0],/明细不同/);
  const changed = model({ok:false,error:{code:'drc_batch_changed',message:'private'}});
  assert.match(changed.warnings[0],/清空 batch_id.*偏移量.*0/);
  assert.doesNotMatch(JSON.stringify([m,changed]),/private|缓存/);
  assert.equal(model({...error,name:'Error',message:'private',notSent:true}),null);
  assert.equal(model({ok:false,error:{code:'unknown'}}),null);
  assert.equal(model({...pending,ok:false,error:{code:'drc_batch_changed'}}),null);
});
