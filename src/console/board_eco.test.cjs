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


function padSample(){
  const example=sample(),{args,report,preview,row}=example;
  const change={kind:'reassign_pad_net',unique_id:'uid',designator:'U2-A',number:'01',from:'SCL',to:'时钟'};
  const sampleNet=net=>({count:1,null_or_unknown_nets:0,nets:[net],other_net_names:0});
  Object.assign(row,{kind:'terminal',status:'pin_net_change_candidate',number:'01',
    schematic_designator:'U2-A',pcb_designator:'U2-A',schematic_value:change.to,pcb_value:change.from,
    evidence:{matched_by:'unique_id_and_exact_pin_number',
      schematic_pins:sampleNet(change.to),placed_pads:sampleNet(change.from),pcb_declarations:sampleNet(change.from),
      pad_assignment:{status:'agrees',number:'01',net:change.from},
      eco:{eligible:true,reason:null,change:structuredClone(change),requires_preview:true}}});
  args.change=change;
  Object.assign(preview,{operation:'eco_pad_net',request:structuredClone(args)});
  Object.assign(preview.before,{designator:change.designator,pad_id:'item-pad01',number:'01',net:change.from,
    pad_locked:false,contacts:0});
  const submitted={request:preview.request,plan_id:preview.plan_id};
  const result={operation:preview.operation,state:'verified',phase:'complete',applied:true,accepted:true,
    change:structuredClone(change),pcb_id:'pcb',project_id:'project',window_id:sha,primitive_id:'item',
    plan_id:preview.plan_id,verified:true,saved:false,pad_net_verified:true,other_records_unchanged:true,
    transport_stage:null,schematic_live_verified:false,independent_persistence_verified:false,
    before_revision:sha,after_revision:hash,pad_id:'item-pad01',number:'01',net:change.to,contacts:0};
  return {...example,submitted,result};
}

test('改网只交接确切 UID、位号和字符串脚号，板上原网到采集目标网保持方向',async()=>{
  const {args,row,report,compareArgs,ctx}=padSample();
  const expected={id:'board.eco_preview',kind:'reassign_pad_net',args};
  const take=()=>eco.target(report,compareArgs,ctx,0);
  assert.deepEqual(take(),expected);
  assert.equal(take().args.change.number,'01');
  assert.equal(take().args.expected_pcb_revision,report.pcb_revision);
  const detail=compare.result('board.compare_netlist',report,compareArgs).rows[0][4].join(' ');
  assert.match(detail,/单焊盘改网.*SCL.*时钟/);
  for(const drift of ['none','revision','terminal','window']){
    const data=structuredClone(report),opened=[];
    const {window,root}=createDom(input,'board_eco.js');
    window.boardCompare={...compare,lookup:()=>report.capture_id};
    const choices={context:ctx,args:compareArgs,current:()=>drift==='window'?{...ctx,window_id:hash}:ctx,
      open:v=>opened.push(JSON.parse(JSON.stringify(v)))};
    assert.ok(window.boardEco.attach(root,data,compareArgs,choices));
    assert.equal(opened.length,0);
    if(drift==='revision')data.pcb_revision=sha;
    if(drift==='terminal')data.items[0].number='1';
    await named(root,'预检改网 U2-A · 焊盘 01').fire();
    assert.deepEqual(opened,drift==='none'?[expected]:[]);
  }
  report.items.push(structuredClone(row));
  Object.assign(report,{total:2,unfiltered_category_counts:{candidate:2}});
  assert.equal(take(),null);
});

test('只筛改网时，可按原位号重新查候选，不带旧的网络、页码、快照或执行参数',async()=>{
  const {row,report,compareArgs,ctx,editor}=padSample();
  const change_status='pin_net_change_candidate';
  Object.assign(row,{pcb_designator:'U2',schematic_designator:'U3'});
  row.evidence.eco={eligible:false,reason:'designator_change_pending',change:null,requires_preview:true};
  Object.assign(compareArgs,{net:'SCL',offset:0,expected_snapshot:sha,change_status});
  Object.assign(report,{change_status,items:[row,{...row,number:'02'}],total:2,unfiltered_category_counts:{candidate:2}});
  assert.equal(eco.target(report,compareArgs,ctx,0),null);
  const model=compare.result('board.compare_netlist',report,compareArgs);
  assert.match(model.rows[0][4].join(' '),/先核对位号候选.*重新读取变更清单/);
  const {window,root}=createDom(input,'board_eco.js'),opened=[];
  window.boardCompare={...compare,lookup:()=>report.capture_id};
  const choices={context:ctx,args:compareArgs,current:()=>ctx,open:v=>opened.push(JSON.parse(JSON.stringify(v)))};
  assert.ok(window.boardEco.attach(root,report,compareArgs,choices));
  const btn=named(root,'重查位号 U2');
  await btn.fire();
  assert.deepEqual(opened,[{id:'board.compare_netlist',args:{...editor,board_id:'b',pcb_id:'pcb',
    capture_id:report.capture_id,view:'changes',designator:'U2',change_category:'candidate',change_status:'reference_change_candidate'}}]);
  row.pcb_designator='U4';
  await btn.fire();
  assert.equal(opened.length,1);
});

test('候选交接拒绝冲突支撑、模糊编号、反向网络和不满足条件的提示',()=>{
  for(const mutate of [
    r=>r.pcb_designator='U2',r=>r.schematic_unique_id='x',r=>r.number=1,r=>r.pcb_value='时钟',
    r=>r.evidence.pcb_declarations.count=2,r=>r.evidence.placed_pads.nets=['E'],
    r=>r.evidence.schematic_pins.null_or_unknown_nets=1,r=>r.evidence.schematic_pins.other_net_names=1,
    r=>r.evidence.pad_assignment.status='ambiguous',r=>r.evidence.pad_assignment.net='other',
    r=>r.evidence.pad_assignment.number='1',r=>r.evidence.matched_by='unique_id',
    r=>r.evidence.eco.change.number='1',r=>r.evidence.eco.change.designator='other',
    r=>r.evidence.eco.change.from='时钟',r=>r.evidence.eco.change.to='SCL',r=>r.evidence.eco.change.pad_id='injected',
    r=>r.evidence.eco.requires_preview=false,r=>r.evidence.eco.eligible=false]){
    const {row,report,compareArgs,ctx}=padSample();
    mutate(row);
    assert.equal(eco.target(report,compareArgs,ctx,0),null,String(mutate));
  }
  const {row,report,compareArgs,ctx}=padSample();
  Object.assign(row.evidence.eco,{eligible:false,change:null,reason:'target_net_anchor_missing'});
  assert.match(compare.result('board.compare_netlist',report,compareArgs).rows[0][4].join(' '),/目标网.*端/);
  assert.equal(eco.target(report,compareArgs,ctx,0),null);
});

test('改网预检精确匹配板修订、锁、原网和接触数，原始名字上限按 UTF-8 字节',()=>{
  const {args,preview:v}=padSample();
  const m=eco.preview(v,args);
  assert.match(m.range,/U2-A.*01.*SCL.*时钟/);
  assert.match(JSON.stringify(m),/DRC/);
  assert.match(m.notes.join(' '),/手动确认/);
  const edit=(patch,request={})=>{
    const a={...args,...request,change:{...args.change,...patch}};
    return eco.preview({...v,request:a},a);
  };
  assert.ok(edit({to:'界'.repeat(42)+'AB'}));
  assert.ok(edit({to:'😀'.repeat(32)}));
  for(const raw of ['',null,1,'a b','x"y','x\\y','a\n','网络　A','data:test','\u0081','\ud800','界'.repeat(43),'😀'.repeat(33)]){
    assert.equal(edit({to:raw}),null);
    assert.equal(edit({number:raw}),null);
  }
  for(const patch of [{to:'scl'},{from:' '},{number:'1'},{designator:'U2-a'},{unique_id:'x'},
      {kind:'rename_designator'},{extra:true}])assert.equal(edit(patch),null);
  assert.equal(edit({},{expected_pcb_revision:null}),null);
  assert.equal(edit({},{expected_pcb_revision:undefined}),null);
  for(const patch of [{pad_id:''},{pad_id:v.before.component_id},{pad_id:'other-pad01'},{pads:30001},{pad_locked:true},{net:'时钟'},
      {contacts:null},{contacts:1},{pads:0},{number:'1'},{attribute_locked:true},{component_locked:true}])
    assert.equal(eco.preview({...v,before:{...v.before,...patch}},args),null);
  for(const patch of [{operation:'eco_designator'},{pcb_revision:sha},{saved:true},{applied:true}])
    assert.equal(eco.preview({...v,...patch},args),null);
});

test('改网回执只展示已核实的目标脚号与目标网，未知、串单、位号回执均不能代替',()=>{
  const {result,submitted}=padSample();
  const m=eco.receipt(result,submitted);
  assert.match(m.title,/未保存/);
  assert.match(m.note,/未布线.*DRC/);
  assert.match(JSON.stringify(m.rows),/pad01.*01.*SCL.*时钟/);
  for(const patch of [{operation:'eco_designator'},{primitive_id:''},{pad_id:'item'},{pad_id:'other-pad01'},{pad_id:''},
      {net:'SCL'},{number:'1'},{number:1},{contacts:1},{pad_net_verified:false},{designator_verified:true},
      {plan_id:'wrong'},{pcb_id:'bad'},{window_id:hash},{project_id:'bad'},{saved:true},
      {state:'unknown'},{verified:false},{other_records_unchanged:false},{change:{...result.change,to:'x'}}])
    assert.equal(eco.receipt({...result,...patch},submitted),null);
});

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
