'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll}=require('./test_dom.cjs');
const api=require('./library_create.js');

const project={project:'示例',project_id:'p',window_id:'1'.repeat(64),page_id:'s'};
const base=api.template(project,'pair');
const plan_id='12345-'+'2'.repeat(64);
const read={editor:project,library_id:'project',page_id:'s',plan_id,expires_unix:12345,applied:false,
  revision:'3'.repeat(64),inventory_sha256:'4'.repeat(64),layout:api.geometry(base),
  request:base,symbol_unit:'10 mil',footprint_unit:'mil'};
const write={state:'verified',verified:true,operation:'create_project_device',plan_id,phase:'complete',
  project_id:'p',window_id:project.window_id,page_id:'s',library_id:'project',name:base.name,
  before_revision:read.revision,after_revision:read.revision,independent_persistence_verified:false,saved:false,
  symbol_id:'a',footprint_id:'b',device_id:'c',terminal_count:2,layout_sha256:'5'.repeat(64),
  device_evidence:'project_search',definition_sha256:'6'.repeat(64),readback_sha256:'7'.repeat(64)};
const args={request:base,plan_id};

test('presets retain the selected page only and check both diagram units',()=>{
  for(const [kind,count] of [['pair',2],['four',4],['eight',8]]){
    const r=api.template({...project,supplier_part:'C123'},kind);
    assert.equal(r.supplier_part,undefined);
    assert.equal(r.window_id,project.window_id);
    assert.equal(r.page_id,'s');
    const rows=api.geometry(r);
    assert.equal(rows.length,count);
    assert.deepEqual(rows.map(t=>t.pin_rotation),rows.map(t=>t.pin_x<0?180:0));
  }
  assert.throws(()=>api.template({...project,library_id:'other'},'pair'));
  const changed=structuredClone(base);
  changed.terminals[1].pad_x=0;
  assert.throws(()=>api.geometry(changed),/接触/);
});

test('a preview must match the selected project, terminals, orientation and units',()=>{
  assert.equal(api.preview(read,base).rows.length,2);
  for(const delta of [{window_id:'6'.repeat(64)},{page_id:'another'},{body_width:80}]){
    assert.equal(api.preview(read,{...base,...delta}),null);
  }
  const changed=structuredClone(read);
  changed.layout[0].pin_rotation=0;
  assert.equal(api.preview(changed,base),null);
  assert.equal(api.preview({...read,footprint_unit:'mm'},base),null);
  const submitted=api.template(project,'four');
  const normalised=structuredClone(submitted);
  delete submitted.terminals[1].direction;
  assert.ok(api.preview({...read,request:normalised,layout:api.geometry(normalised)},submitted));
});

test('readback distinguishes search evidence, incomplete stages and conflicting receipts',()=>{
  assert.equal(api.receipt(write,args).tone,'good');
  assert.match(JSON.stringify(api.receipt(write,args)),/未取得详情/);
  for(const delta of [{device_id:'a'},{terminal_count:3},{project_id:'elsewhere'},{saved:true},{verified:false}]){
    assert.equal(api.receipt({...write,...delta},args),null);
  }
  const unknown={...write,state:'unknown',verified:false,phase:'inspect_footprint',device_id:null};
  const card=api.receipt(unknown,args);
  assert.equal(card.tone,'warn');
  assert.match(card.note,/勿自动重试/);
  assert.match(JSON.stringify(card.rows),/核对新封装/);
  assert.equal(api.receipt({...unknown,phase:'invented'},args),null);
});

test('a continued preview identifies all reused objects and binds the prior plan in the receipt',()=>{
  const id='12340-'+'a'.repeat(64),r={...base,continue_plan_id:id};
  const v={...read,request:r,continuation_sha256:'e'.repeat(64),
    continuation:{phase:'inspect_symbol',created:{symbol_id:'first'},pending_source:'symbol'}};
  const card=api.preview(v,r);
  assert.match(card.title,/继续创建/);
  assert.match(JSON.stringify(card.facts),/first/);
  assert.equal(api.preview({...v,continuation_sha256:null},r),null);
  assert.equal(api.preview({...v,continuation:{...v.continuation,pending_source:'footprint'}},r),null);
  assert.equal(api.receipt(write,{plan_id,request:r}),null);
  assert.ok(api.receipt({...write,continue_plan_id:id,continued_from_phase:'inspect_symbol'},{plan_id,request:r}));
  assert.equal(api.template(r,'four').continue_plan_id,undefined);
});

function dom(){
  const path=require.resolve('./library_create.js');
  return createDom(readFileSync(path,'utf8'),path);
}

const paused={state:'unknown',verified:false,operation:'create_project_device',phase:'inspect_symbol',
  page_id:'s',window_id:project.window_id,project_id:'p',library_id:'project',plan_id,
  before_revision:read.revision,saved:false,independent_persistence_verified:false,symbol_id:'sym'};

test('resuming preserves the submitted text and terminals and only ever targets a new preview',()=>{
  const request=structuredClone({...base,name:'板载 · 01',supplier_part:'C0012'});
  request.terminals[0].number='01';
  request.terminals[0].name='数据 / 正';
  delete request.terminals[1].direction;
  const sent={request,plan_id};
  const expected={id:'parts.create_preview',args:{...request,continue_plan_id:plan_id}};
  const pairs={footprint_id:'fp'},all={...pairs,device_id:'device'};
  for(const [phase,ids] of [['inspect_symbol',{}],['verify_symbol',{}],['inspect_footprint',pairs],
      ['verify_symbol',pairs],['verify_footprint',pairs],['verify_symbol',all],['verify_footprint',all],['verify_device',all]]){
    const v={...paused,phase,...ids};
    const next=api.resume(v,sent,project);
    assert.deepEqual(next,expected);
    next.args.terminals[0].number='02';
    assert.equal(request.terminals[0].number,'01');
    assert.equal(Object.hasOwn(request,'continue_plan_id'),false);
    assert.equal(api.receipt(v,sent).tone,'warn');
  }
  const prior='12222-'+'a'.repeat(64),continued={...sent,request:{...request,continue_plan_id:prior}};
  const repeated={...paused,continue_plan_id:prior,continued_from_phase:'inspect_symbol'};
  assert.equal(api.resume(repeated,continued,project),null);
  assert.deepEqual(api.resume({...repeated,phase:'verify_symbol'},continued,project),expected);
});

test('a missing ID, uncertain dispatch or unrelated form cannot authorize a continuation shortcut',()=>{
  for(const delta of [{symbol_id:null},{symbol_id:''},{device_id:'gap'},{phase:'write_symbol'},
      {phase:'bind_device',footprint_id:'fp'},{phase:'inspect_footprint'},{phase:'verify_device'},
      {phase:'inspect_footprint',footprint_id:'sym'},{after_revision:read.revision},
      {plan_id:'22222-'+'b'.repeat(64)},{state:'verified'},{verified:true},{saved:true}])
    assert.equal(api.resume({...paused,...delta},args,project),null);
  for(const delta of [{project:'another'},{project_id:'else'},{window_id:''},{pcb_id:'pcb'},
      {document_id:'another'},{page_id:'another'}])
    assert.equal(api.resume(paused,args,{...project,...delta}),null);
  for(const delta of [{library_id:'system'},{save:true},{continue_plan_id:null},{terminals:[]},
      {terminals:[{...base.terminals[0],extra:true}]}])
    assert.equal(api.resume(paused,{...args,request:{...base,...delta}},project),null);
  assert.equal(api.resume(write,args,project),null);
});

test('a continuation button is single-use and rechecks edits, returned IDs and active tab',async()=>{
  for(const drift of ['none','form','receipt','tab']){
    const {root,window,clipboard}=dom(),v={...paused},opens=[],errors=[];
    const ctx={...project,tab_id:'t'},now={args:structuredClone(args),context:{...ctx}};
    window.libraryCreate.attachResume(root,v,args,ctx,()=>now,next=>opens.push(next),msg=>errors.push(msg));
    if(drift==='form')now.args.request.terminals[0].name='changed';
    if(drift==='receipt')v.symbol_id='changed';
    if(drift==='tab')now.context.tab_id='new';
    const b=named(root,'带原设计预览续建');
    assert.deepEqual(opens,[]);
    await b.fire();
    assert.ok(b.disabled);
    assert.deepEqual(clipboard,[]);
    assert.equal(opens.length,drift==='none'?1:0);
    assert.equal(errors.length,drift==='none'?0:1);
    if(!errors.length)assert.deepEqual(JSON.parse(JSON.stringify(opens[0])),api.resume(paused,args,ctx));
  }
});

test('terminal rows round-trip optional fields and reject a fractional pad position',()=>{
  const {root,window}=dom();
  const data=structuredClone(base.terminals);
  delete data[0].direction;
  const row=window.libraryCreate.terminals(data);
  root.append(row.label);
  assert.deepEqual(JSON.parse(JSON.stringify(row.value())),data);
  const input=findAll(root,n=>n.localName==='input' && n.value==='-40')[0];
  input.value='1.5';
  assert.throws(()=>row.value(),/整数/);
  assert.throws(()=>window.libraryCreate.terminals([{other:1}]),/JSON/);
});

test('a delayed template confirmation cannot overwrite newer edits',async()=>{
  const {root,window}=dom();
  let data=base,calls=0;
  const node=window.libraryCreate.designer({read:()=>data,active:()=>true,
    confirm:async()=>{data={...base,name:'改名'};return true;},commit:()=>calls++});
  root.append(node);
  await named(root,'带入模板').fire();
  assert.equal(calls,0);
  assert.match(root.textContent,/参数已改变/);
});
