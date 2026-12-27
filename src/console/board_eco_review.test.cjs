'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {createDom,named}=require('./test_dom.cjs');
const compare=require('./board_compare.js');
const sha='a'.repeat(64), hash='b'.repeat(64);
const input=readFileSync(join(__dirname,'board_eco_review.js'),'utf8');
const review=require('./board_eco_review.js');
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

  Object.assign(change_scope,{schematic_subset:false,subset_only:false,paired_components:1,
    unpaired_schematic_components:0,unpaired_pcb_components:0,terminal_evidence:{number_groups:1,paired_terminals:1,
      net_agree:1,net_differ:0,both_empty:0,unverified:0,unknown_number_observations:0,incomplete_inventories:0}});
  delete row.evidence.eco;
  const brief={total:1,statuses:{reference_change_candidate:1},categories:{candidate:1},change_scope};
  const summary={...brief,schematic_coverage:coverage,pcb_coverage:coverage,gaps:[],parent_count:1,
    electrical_verified:false,schematic_live_verified:false,simultaneous:false,
    native_change_set_verified:false,routed_copper_compared:false};
  const {view,...a}=compareArgs;
  const v={...a,editor,schematic_id:'s',page_id:'pg',captured_at,expires_at,
    baseline_at:captured_at+1,observed_at:captured_at+1,baseline_created:true,baseline_id:'eco-'+expires_at+'-'+hash,
    snapshot_id:sha,baseline_snapshot_id:sha,pcb_revision:sha,baseline_pcb_revision:sha,schematic_revision:hash,
    observation_changed:false,pcb_source_changed:false,summary,baseline_summary:brief,
    items:[{...row,transition:'remaining'}],transitions:{remaining:1,added:0,disappeared:0},total:1,
    offset:0,next_offset:null,simultaneous:false,saved:false,applied:false,resolution_verified:false,schematic_live_verified:false};
  return {ctx,v,a};
}
test('原清单可带入无筛选基线，初次读取只给复核和预检表单',()=>{
  const {ctx,v,a}=sample();
  const report={...v,view:'changes',schematic_coverage:v.summary.schematic_coverage,pcb_coverage:v.summary.pcb_coverage,
    change_scope:v.summary.change_scope,unfiltered_category_counts:{candidate:1},electrical_verified:false};
  const eco=require('./board_eco.js');
  assert.deepEqual(eco.reviewTarget(report,{...a,view:'changes',designator:'C1',change_category:'candidate'},ctx),
    {id:'board.eco_review',args:a});
  assert.equal(eco.reviewTarget(report,{...a,view:'changes'},{...ctx,page_id:'pg'}),null);
  const model=review.result('board.eco_review',v,a);
  assert.ok(model);
  assert.equal(model.rows[0][0][0],'基线');
  const exact={...a,baseline_id:v.baseline_id};
  assert.deepEqual(review.choicesFor(v,a,ctx).map(([,act])=>act),[
    {id:'board.eco_review',args:exact},
    {id:'board.import_preview',args:{...exact,expected_snapshot:v.snapshot_id}}
  ]);
  for(const patch of [{project_id:'z'},{window_id:hash},{pcb_id:'z'},{page_id:'pg'},{board_id:'z'}])
    assert.deepEqual(review.choicesFor(v,a,{...ctx,...patch}),[]);
  for(const patch of [{capture_id:'old'},{expected_snapshot:sha},{pcb_id:'wrong'},{baseline_id:v.baseline_id},{offset:1}])
    assert.equal(review.result('board.eco_review',v,{...a,...patch}),null);
  for(const patch of [{saved:true},{baseline_created:false},{baseline_pcb_revision:hash},
    {summary:{...v.summary,native_change_set_verified:true}},{resolution_verified:true},{summary:{...v.summary,total:0}},
    {items:[{...v.items[0],transition:'disappeared'}]}])
    assert.equal(review.result('board.eco_review',{...v,...patch},a),null);
  const old=sample(-1000);
  assert.ok(review.result('board.eco_review',old.v,old.a));
  assert.deepEqual(review.choicesFor(old.v,old.a,old.ctx),[]);
});
test('消失项用原基线分类，当前证据不足不能带入整板预检。翻页沿用同一快照，重查清空快照',()=>{
  const {ctx,v,a}=sample();
  const before={...v.items[0],transition:'disappeared'};
  const changed={...before,category:'unknown',status:'reference_unverified',transition:'added'};
  Object.assign(v,{baseline_created:false,observation_changed:true,pcb_source_changed:true,snapshot_id:hash,pcb_revision:hash,
    total:2,items:[before],next_offset:1,transitions:{remaining:0,added:1,disappeared:1},
    summary:{...v.summary,categories:{unknown:1},statuses:{reference_unverified:1},gaps:['unknown_rows']}});
  const base={...a,baseline_id:v.baseline_id};
  const m=review.result('board.eco_review',v,{...base,limit:1});
  assert.equal(m.rows[0][0][0],'本次未见');
  assert.match(m.warnings.join(''),/未核实/);
  const [first,next]=review.choicesFor(v,{...base,limit:1},ctx);
  assert.deepEqual(first[1],{id:'board.eco_review',args:base});
  assert.deepEqual(next[1],{id:'board.eco_review',args:{...base,offset:1,limit:1,expected_snapshot:hash}});
  Object.assign(v,{offset:1,items:[changed],next_offset:null});
  assert.equal(review.result('board.eco_review',v,next[1].args).rows[0][0][0],'新增观察');
  assert.equal(review.result('board.eco_review',v,{...next[1].args,expected_snapshot:sha}),null);
  assert.equal(review.choicesFor(v,next[1].args,ctx).length,1);
});
test('新的采集、清单修改和活动板切换都会使旧按钮失效，从不自动导入',async()=>{
  for(const what of ['open','capture','change','switch','expired','busy']){
    const {ctx,v,a}=sample();
    const {window,root}=createDom(input,'board_eco_review.js');
    const opened=[];
    let current=ctx,token=a.capture_id;
    window.boardCompare={...compare,lookup:()=>token};
    const choices={current:()=>current,context:ctx,args:a,open:next=>opened.push(JSON.parse(JSON.stringify(next)))};
    assert.equal(window.boardEcoReview.attach(root,v,a,choices),true);
    assert.equal(opened.length,0);
    if(what==='capture')token='net-1-'+sha;
    if(what==='change')v.items[0].pcb_designator='C9';
    if(what==='switch')current={...ctx,pcb_id:'other'};
    if(what==='expired')v.expires_at=1;
    if(what==='busy')current=null;
    await named(root,'带入整板导入预检').fire();
    assert.deepEqual(opened,what==='open'?[{id:'board.import_preview',args:{...a,
      baseline_id:v.baseline_id,expected_snapshot:v.snapshot_id}}]:[]);
  }
});
