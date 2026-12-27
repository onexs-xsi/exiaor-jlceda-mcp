'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash,webcrypto}=require('node:crypto');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const script=['pcb_guard.js','source_guard.js','board_compare_common.js','board_eco_native.js']
  .map(f=>readFileSync(require.resolve('./'+f),'utf8')).join('\n');
const run=new AsyncFunction('eda','req','uuid','friendlyName','version','readImportObservation','globalThis',script);
const hash=s=>createHash('sha256').update(s).digest('hex');

function setup(){
  const outer={type:'DOCHEAD',id:'d'},head={uuid:'pcb',docType:'PCB'};
  const body='{"type":"CANVAS","id":"c"}||{}|';
  const s={tab:'t',extraParent:false,body,answer:true,sourceReads:0,calls:[]};
  const tree={board_name:'board',schematic_count:1,sibling_pages:['pg']};
  const tree_digest=hash(JSON.stringify([tree,['sch']]));
  const scope={board_id:'b',schematic_id:'sch',page_id:'pg',pcb_id:'pcb',tab_id:'t',guard:'g'.repeat(64),
    version:'4.1.140',pcb_revision:hash(JSON.stringify([outer,head,hash(body)])),
    not_before:Math.floor(Date.now()/1000)-20,expires:Math.floor(Date.now()/1000)+100,mode:'dispatch'};
  const pcb={uuid:'pcb',parentBoardName:'board',parentProjectUuid:'p'};
  const eda={
    dmt_Project:{getCurrentProjectInfo:async()=>({uuid:'p',friendlyName:'Demo'})},
    dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:3,parentProjectUuid:'p',uuid:'pcb',tabId:s.tab})},
    dmt_Pcb:{getCurrentPcbInfo:async()=>pcb,getAllPcbsInfo:async()=>[pcb]},
    dmt_Board:{getAllBoardsInfo:async()=>[{uuid:'b',name:'board',parentProjectUuid:'p'}]},
    dmt_Schematic:{getAllSchematicsInfo:async()=>[
      {uuid:'sch',parentBoardName:'board',parentProjectUuid:'p'},
      ...(s.extraParent?[{uuid:'other',parentBoardName:'board',parentProjectUuid:'p'}]:[])],
      getAllSchematicPagesInfo:async()=>[{uuid:'pg',parentSchematicUuid:'sch'}]},
    sys_FileManager:{getDocumentSource:async()=>{
      s.sourceReads++;return JSON.stringify(outer)+'||'+JSON.stringify(head)+'|\n'+s.body;
    }},
    pcb_Document:{importChanges:async(...args)=>{
      s.calls.push(args);
      if(s.throw)throw Error('native exception');
      if(s.after)s.after();
      return s.answer;
    }}
  };
  const execute=()=>run(eda,{input:scope},'p','Demo','4.1.140',async()=>{
    if(s.during)s.during();
    return {revision:scope.pcb_revision,guard:scope.guard,parent_count:1,tree_digest:s.observedTree??tree_digest,tab_id:'t'};
  },{crypto:webcrypto,TextEncoder});
  return {s,scope,eda,execute};
}
test('仅检查可用性不派发，实际非强制调用仅传一个明确的父图 UUID',async()=>{
  for(const answer of [true,false,undefined]){
    const {s,scope,execute}=setup();
    scope.mode='available';
    assert.equal((await execute()).phase,'available');assert.equal(s.calls.length,0);
    scope.mode='dispatch';s.answer=answer;
    const r=await execute();
    assert.deepEqual(s.calls,[['sch']]);assert.equal(r.native_returned,answer??null);
    assert.equal(r.dispatched,true);assert.equal(r.observed_pcb_revision,scope.pcb_revision);
    assert.equal(r.verified,undefined);assert.equal(r.applied,undefined);
  }
});
test('双读间切标签、父图新增、板源变化或计划过期均拦在调用之前',async()=>{
  for(const change of [(s)=>s.tab='other',(s)=>s.extraParent=true,(s)=>s.body+='\n{}',
    (_,q)=>q.expires=q.not_before]){
    const {s,scope,execute}=setup();s.during=()=>change(s,scope);
    const r=await execute();assert.equal(r.dispatched,false);assert.equal(r.phase,'precondition');
    assert.deepEqual(s.calls,[]);
  }
});
test('本次原生返回布尔与写后源关系独立，抛错及切页都不再次派发',async()=>{
  for(const change of [(s)=>s.throw=true,(s)=>s.after=()=>{s.tab='other';},
    (s)=>s.after=()=>{s.body+='\n{}';}]){
    const {s,scope,execute}=setup();change(s);
    const r=await execute();assert.equal(s.calls.length,1);assert.equal(r.dispatched,true);
    if(s.throw||s.tab==='other')assert.equal(r.observed_pcb_revision,null);
    else assert.notEqual(r.observed_pcb_revision,scope.pcb_revision);
  }
});
test('同父图增页仍保留原页、标签、板源，导入前必须对照整套归属',async()=>{
  const {s,eda,execute}=setup();
  s.during=()=>{eda.dmt_Schematic.getAllSchematicPagesInfo=async()=>[
    {uuid:'pg',parentSchematicUuid:'sch'},{uuid:'pg2',parentSchematicUuid:'sch'}
  ];};
  const reply=await execute();
  assert.equal(reply.dispatched,false);
  assert.equal(reply.phase,'precondition');
  assert.deepEqual(s.calls,[]);
});
test('拒绝不同观察的归属摘要，原生调用后新增图页时只能保留派发事实',async()=>{
  const a=setup();
  a.s.observedTree='a'.repeat(64);
  assert.equal((await a.execute()).dispatched,false);
  assert.deepEqual(a.s.calls,[]);
  const b=setup();
  b.s.after=()=>{b.eda.dmt_Schematic.getAllSchematicPagesInfo=async()=>[
    {uuid:'pg2',parentSchematicUuid:'sch'},{uuid:'pg',parentSchematicUuid:'sch'}
  ];};
  const r=await b.execute();
  assert.equal(r.dispatched,true);
  assert.equal(r.observed_pcb_revision,null);
  assert.deepEqual(b.s.calls,[['sch']]);
});
