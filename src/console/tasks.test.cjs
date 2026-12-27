'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ledger}=require('./tasks.js');
const {resultTarget}=require('./tools.js');
const {interruptedReplacements}=require('./outcomes.js');
const plan_id='123-'+'a'.repeat(64);

test('队列与工作线程分段确认，乱序完成和迟到的通知不影响其他任务',()=>{
  let t=1;
  const store=ledger(()=>t++);
  assert.equal(store.start(1,'support_preview',{id:'support.preview'}),false);
  store.start(2,'read',{id:'pcb.inspect',args:{project:'不保留的输入'}});
  store.start(3,'read',{id:'file.verify'});
  assert.equal(store.progress(2,'queued'),true);
  assert.equal(store.progress(2,'processing'),true);
  assert.equal(store.progress(2,'queued'),false);
  store.finish({seq:3,ok:true,exact_json:'{"id":9007199254740999}'});
  assert.equal(store.result(3),'{"id":9007199254740999}');
  assert.equal(store.display(3),'{"id":9007199254740999}');
  assert.equal(store.progress(3,'processing'),false);
  assert.equal(store.list()[0].phase,'processing');
  assert.ok(!JSON.stringify(store.list()).includes('不保留的输入'));
  store.clear();
  assert.equal(store.list().length,1);
  assert.equal(store.result(3),null);
  store.finish({seq:2,ok:false,error:{code:'not_found'}});
  assert.equal(store.list()[0].phase,'failed');
});

test('只保存有限响应，拒绝视口与异常写入成功推断',()=>{
  const store=ledger(()=>1,3,10,10);
  for(const seq of [1,2,3]){
    store.start(seq,'read',{id:seq===3?'editor.viewport':'file.inspect'});
    store.finish({seq,ok:true,data:'示例'});
  }
  assert.equal(store.result(1),null);
  assert.equal(store.result(2),'"示例"');
  assert.equal(store.result(3),null);
  store.start(4,'write',{id:'schematic.apply',args:{plan_id}});
  store.finish({seq:4,ok:true,data:{verified:false,plan_id,state:'unknown'}});
  assert.equal(store.list()[0].phase,'review');
  assert.equal(store.list()[0].plan,plan_id);
  assert.equal(store.list().length,3);
  assert.equal(store.result(4),null);
  store.start(5,'write',{id:'schematic.apply',args:{plan_id}});
  store.finish({seq:5,ok:false,error:{not_sent:true,code:'busy'}});
  assert.equal(store.list()[0].phase,'unsent');
  assert.equal(store.list()[0].plan,null);
});

test('中断的换料只在原计划、图页和逐件顺序一致时展示确认数量与回执入口',()=>{
  const targets=[{id:'a',designator:'R1'},{id:'b',designator:'R2'},{id:'c',designator:'R3'}];
  const request={project:'示例',project_id:'pr',page_id:'p',save:true,change:{kind:'replace_parts',targets}};
  const s={request,plan_id};
  const steps=targets.map(({id,designator})=>({previous_primitive_id:id,designator,primitive_id:null,state:'not_attempted',source_accepted:null}));
  Object.assign(steps[0],{state:'confirmed',primitive_id:'d',source_accepted:true});
  steps[1].state='unknown';
  const receipt={operation:'replace_parts',plan_id,page_id:'p',verified:false,state:'unknown',phase:'dispatch',saved:false,
    before_revision:'f'.repeat(64),confirmed_steps:1,planned_steps:3,primitive_id:'d',replacement_steps:steps};
  const target=v=>resultTarget('schematic.apply',s,v);
  assert.deepEqual(target(receipt),{view:'records',initial:{plan_id,project_id:'pr'}});
  const result=interruptedReplacements(receipt,s);
  assert.equal(result.tone,'warn');
  assert.ok(result.rows.some(r=>r[1]==='1 / 3'));
  for(const bad of [{page_id:'other'},{plan_id:'other'},{replacement_steps:steps.slice().reverse()},
    {confirmed_steps:2},{saved:true}])assert.equal(target({...receipt,...bad}),null);
  const lost={...receipt,phase:'transport',saved:null,confirmed_steps:0,primitive_id:null,
    replacement_steps:steps.map(x=>({...x,source_accepted:null,primitive_id:null,state:'unknown'}))};
  assert.equal(target(lost).view,'records');
  assert.equal(interruptedReplacements(lost,s).rows.filter(r=>r[1]==='结果未知').length,3);
});
