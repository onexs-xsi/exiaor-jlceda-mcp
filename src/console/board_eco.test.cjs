'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {createDom,named}=require('./test_dom.cjs');
const compare=require('./board_compare.js');
const eco=require('./board_eco.js');
const sha='a'.repeat(64), hash='b'.repeat(64);
const input=readFileSync(join(__dirname,'board_eco.js'),'utf8');
function sample(shift=0){
  const captured_at=Math.floor(Date.now()/1000)-4+shift, expires_at=captured_at+900;
  const editor={project:'示例工程',project_id:'project',window_id:sha};
  const change={kind:'rename_designator',unique_id:'uid',from:'C1',to:'C12'};
  const ctx={...editor,pcb_id:'pcb',page_id:''};
  const compareArgs={...editor,board_id:'b',pcb_id:'pcb',capture_id:'net-'+captured_at+'-'+sha,view:'changes'};
  const change_scope={direction:'schematic_to_pcb',applied:false,saved:false,executable:false,
    schematic_omitted:0,opaque_pads_part_entries:0,pads_part_table_present:true,
    footprint_geometry_compared:false,unnumbered_mounting_holes_excluded:0,routed_copper_compared:false};
  const coverage={parts:1,terminal_observations:2,omitted_unscoped_parts:0};
  const row={kind:'component',status:'reference_change_candidate',category:'candidate',
    schematic_unique_id:'uid',pcb_unique_id:'uid',schematic_designator:'C12',pcb_designator:'C1',
    schematic_value:'C12',pcb_value:'C1',evidence:{matched_by:'unique_id',pcb_source_reference_agrees:true,
      eco:{change,eligible:true,reason:null,requires_preview:true}}};
  const report={...compareArgs,editor,change_scope,schematic_coverage:coverage,pcb_coverage:coverage,
    page_id:'pg',schematic_id:'s',snapshot_id:sha,schematic_revision:sha,pcb_revision:hash,captured_at,expires_at,
    simultaneous:false,electrical_verified:false,unfiltered_category_counts:{candidate:1},items:[row],
    offset:0,total:1,next_offset:null};
  const args={...editor,board_id:'b',pcb_id:'pcb',capture_id:compareArgs.capture_id,expected_pcb_revision:hash,change,save:false};
  const expires_unix=captured_at+300,plan_id=expires_unix+'-'+hash;
  const preview={request:structuredClone(args),applied:false,saved:false,editor,pcb:{id:'pcb'},plan_id,expires_unix,
    revision:sha,pcb_revision:hash,schematic_revision:sha,operation:'eco_designator',captured_at,
    capture_expires_at:expires_at,schematic_scope:'project_or_parent_netlist',schematic_live_verified:false,
    schematic_id:'s',page_id:'pg',simultaneous:false,save_scope:'none',
    before:{component_id:'item',attribute_id:'label',component_locked:false,attribute_locked:false,
      unique_id:'uid',designator:'C1',other_evidence:sha,pads:2}};
  return {args,editor,compareArgs,report,ctx,preview,row};
}

test('单件位号候选保持同板、同窗口与当前清单修订，只打开预检',()=>{
  const {args,report,ctx,compareArgs}=sample();
  const action={id:'board.eco_preview',kind:'rename_designator',args};
  assert.deepEqual(eco.target(report,compareArgs,ctx,0),action);
  const model=compare.result('board.compare_netlist',report,compareArgs);
  assert.match(model.rows[0][4].join(' '),/逐件预检/);
  const blocked=structuredClone(report);
  Object.assign(blocked.items[0].evidence.eco,{eligible:false,change:null,reason:'footprint_id_conflict'});
  assert.match(compare.result('board.compare_netlist',blocked,compareArgs).rows[0][4].join(' '),/封装编号不同/);
  assert.equal(eco.target(blocked,compareArgs,ctx,0),null);
  for(const patch of [{window_id:hash},{project_id:'other'},{pcb_id:'other'},{page_id:'page'},{document_id:'else'}])
    assert.equal(eco.target(report,compareArgs,{...ctx,...patch},0),null);
  for(const patch of [{capture_id:'old'},{board_id:'other'},{view:'all'},{expected_snapshot:hash}])
    assert.equal(eco.target(report,{...compareArgs,...patch},ctx,0),null);
  const old=sample(-1000);
  assert.equal(eco.target(old.report,old.compareArgs,ctx,0),null);
});

test('点击时重新核对身份、清单、目录与本页输入，旧行不会打开新目标',async()=>{
  for(const drift of ['none','pcb','row','form','capture','history','busy']){
    const {args,row,report,ctx,compareArgs}=sample();
    const {window,root}=createDom(input,'board_eco.js');
    const opened=[];
    let current=ctx,latest=report.capture_id;
    window.boardCompare={...compare,lookup:()=>latest};
    const choices={context:ctx,args:compareArgs,current:()=>current,open:v=>opened.push(JSON.parse(JSON.stringify(v)))};
    assert.equal(window.boardEco.attach(root,report,compareArgs,choices),true);
    if(drift==='pcb')current={...ctx,pcb_id:'new'};
    if(drift==='row')row.pcb_unique_id='other';
    if(drift==='form')compareArgs.designator='other';
    if(drift==='capture')report.capture_id='other';
    if(drift==='history')latest='net-12-'+hash;
    if(drift==='busy')current=null;
    await named(root,'预检位号 C1 → C12').fire();
    assert.deepEqual(opened,drift==='none'?[{id:'board.eco_preview',kind:'rename_designator',args}]:[]);
  }
});

test('预览只显示完整绑定，回执核对单项读回且从不称已保存',()=>{
  const {preview:v,args:a}=sample();
  const {save,...optional}=a;
  assert.ok(eco.preview(v,optional));
  for(const patch of [{applied:true},{plan_id:'old'},{pcb:{id:'other'}},{saved:true},{pcb_revision:sha},
    {before:{...v.before,unique_id:'other'}},{before:{...v.before,attribute_locked:true}},
    {editor:{...v.editor,window_id:hash}},{schematic_live_verified:true},{simultaneous:true}])
    assert.equal(eco.preview({...v,...patch},a),null);
  assert.equal(eco.preview(v,{...a,save:true}),null);
  const older=sample(-450);
  assert.equal(eco.preview(older.preview,older.args),null);
  const submitted={request:v.request,plan_id:v.plan_id};
  const result={operation:v.operation,state:'verified',phase:'complete',applied:true,accepted:true,
    change:a.change,pcb_id:'pcb',project_id:'project',window_id:sha,primitive_id:'item',
    plan_id:v.plan_id,verified:true,saved:false,designator_verified:true,other_records_unchanged:true,
    transport_stage:null,schematic_live_verified:false,independent_persistence_verified:false,
    before_revision:sha,after_revision:hash};
  assert.match(eco.receipt(result,submitted).title,/已读回.*未保存/);
  for(const patch of [{plan_id:'wrong'},{pcb_id:'other'},{window_id:hash},{project_id:'other'},{saved:true},
    {state:'unknown'},{verified:false},{phase:'readback'},{accepted:null},{other_records_unchanged:null},
    {transport_stage:'reply_unbound'},{change:{...a.change,to:'C13'}},{after_revision:sha}])
    assert.equal(eco.receipt({...result,...patch},submitted),null);
});
