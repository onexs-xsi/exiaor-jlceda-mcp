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
test('原基线只带入精确改网候选筛选，清单行不会直达修改',()=>{
  const {ctx,v,a}=sample();
  v.baseline_summary.statuses=v.summary.statuses={pin_net_change_candidate:1};
  Object.assign(v.items[0],{kind:'terminal',status:'pin_net_change_candidate',number:'01',
    schematic_designator:'C1',pcb_designator:'C1',schematic_value:'GND',pcb_value:'VCC',evidence:{}});
  const options=review.choicesFor(v,a,ctx).map(([,act])=>act);
  assert.deepEqual(options[1],{id:'board.compare_netlist',args:{...a,view:'changes',
    change_category:'candidate',change_status:'pin_net_change_candidate'}});
  assert.ok(options.every(x=>!x.id.startsWith('board.eco_preview') && !x.id.endsWith('_apply')));
});
test('原清单可带入无筛选基线，重查位号与原基线预检各自绑定',()=>{
  const {ctx,v,a}=sample();
  const report={...v,view:'changes',schematic_coverage:v.summary.schematic_coverage,pcb_coverage:v.summary.pcb_coverage,
    change_scope:v.summary.change_scope,unfiltered_category_counts:{candidate:1},electrical_verified:false};
  const eco=require('./board_eco.js');
  const change_status='reference_change_candidate';
  assert.deepEqual(eco.reviewTarget({...report,change_status},{...a,view:'changes',designator:'C1',change_category:'candidate',change_status},ctx),
    {id:'board.eco_review',args:a});
  assert.equal(eco.reviewTarget(report,{...a,view:'changes'},{...ctx,page_id:'pg'}),null);
  const model=review.result('board.eco_review',v,a);
  assert.ok(model);
  assert.equal(model.rows[0][0][0],'基线');
  const exact={...a,baseline_id:v.baseline_id};
  assert.deepEqual(review.choicesFor(v,a,ctx).map(([,act])=>act),[
    {id:'board.eco_review',args:exact},
    {id:'board.compare_netlist',args:{...a,view:'changes',change_category:'candidate',change_status}},
    {id:'board.import_preview',args:{...exact,expected_snapshot:v.snapshot_id}}
  ]);
  for(const patch of [{project_id:'z'},{window_id:hash},{pcb_id:'z'},{page_id:'pg'},{board_id:'z'},{tab_id:'other'}])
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
test('新增候选按整表核实端子，明确空网可保留，未知网和缺清单阻断整板预检',()=>{
  const {v,a,ctx}=sample();
  const add={candidates:1,unverified_components:0,missing_inventories:0,empty_inventories:0,
    pin_observations:2,invalid_numbers:0,duplicate_number_rows:0,unknown_nets:0,explicit_unassigned:1};
  v.summary.statuses=v.baseline_summary.statuses={component_add_candidate:1};
  v.items=[{...v.items[0],status:'component_add_candidate',pcb_value:null,pcb_designator:null,pcb_unique_id:null,evidence:{}}];
  const render=()=>review.result('board.eco_review',v,a);
  const preview=()=>review.choicesFor(v,a,ctx).some(([,r])=>r.id==='board.import_preview');
  assert.equal(render(),null);
  v.summary.new_component_terminals=add;
  assert.match(render().notes.join(' '),/明确空网 1/);
  assert.equal(preview(),true);
  const gap='new_component_terminals_unverified';
  for(const patch of [{missing_inventories:1,pin_observations:0,explicit_unassigned:0},
      {empty_inventories:1,pin_observations:0,explicit_unassigned:0},{invalid_numbers:1},
      {duplicate_number_rows:1},{unknown_nets:1}]){
    v.summary.new_component_terminals={...add,unverified_components:1,...patch};
    v.summary.gaps=[gap];
    const m=render();
    assert.match(m.warnings.join(' '),/新增器件.*端子/);
    assert.equal(preview(),false);
    v.summary.gaps=[];
    assert.equal(render(),null);
  }
  v.summary.gaps=[gap];
  for(const patch of [{candidates:2},{unverified_components:2},{invalid_numbers:0.5},{invalid_numbers:-1},
      {invalid_numbers:2,duplicate_number_rows:1},{pin_observations:3},{unknown_nets:2},
      {empty_inventories:1},{pin_observations:0},{explicit_unassigned:3}]){
    v.summary.new_component_terminals={...add,unverified_components:1,unknown_nets:1,...patch};
    assert.equal(render(),null);
  }
  v.summary.new_component_terminals=add;
  assert.equal(render(),null);
});

test('原理图器件清单为零时只给复核和采集范围提示，空清单标记不得与数量矛盾',()=>{
  const {v,a,ctx}=sample();
  v.summary.gaps=['schematic_inventory_empty'];
  assert.equal(review.result('board.eco_review',v,a),null);
  v.summary.schematic_coverage={...v.summary.schematic_coverage,parts:0,terminal_observations:0};
  v.summary.statuses=v.baseline_summary.statuses={component_extra_candidate:1};
  v.items=[{...v.items[0],status:'component_extra_candidate',schematic_value:null,
    schematic_unique_id:null,schematic_designator:null,evidence:{}}];
  assert.match(review.result('board.eco_review',v,a).warnings.join(' '),/采集范围/);
  assert.ok(!review.choicesFor(v,a,ctx).some(([,r])=>r.id==='board.import_preview'));
  v.summary.gaps=[];
  assert.equal(review.result('board.eco_review',v,a),null);
});
test('工程库定义复核按当前与基线分别计数，跨库器件仍待核实',()=>{
  const {v,a,ctx}=sample();
  const coverage={...v.summary.schematic_coverage,project_definitions_requested:true,project_definitions:1};
  const counts={total:1,categories:{unknown:1},statuses:{footprint_namespace_differs:1}};
  const makeScope=state=>({...v.summary.change_scope,footprint_alias:{pairs:1,same_asset_id:1,
    project_marker_side:{schematic:1,pcb:0,neither:0},
    metadata_state:{matches_other_reference:1,owner_differs:0,unverified:0,not_applicable:0},
    project_definition_state:{matches:0,differs:0,not_compared:0,[state]:1}}});
  const before={transition:'disappeared',kind:'component',category:'unknown',status:'footprint_namespace_differs',
    schematic_value:{library_id:'project',id:'asset'},pcb_value:{library_id:'source',id:'asset'},
    evidence:{matched_by:'unique_id',geometry_compared:false,terminal_evidence:v.summary.change_scope.terminal_evidence,
      footprint_alias:{same_asset_id:true,project_marker_side:'schematic',metadata_state:'matches_other_reference',
        metadata_observations:2,association_verified:false,project_definition_state:'matches'}}};
  const after={...before,transition:'added',evidence:{...before.evidence,
    footprint_alias:{...before.evidence.footprint_alias,project_definition_state:'differs'}}};
  Object.assign(v,{baseline_created:false,observation_changed:true,snapshot_id:hash,
    total:2,items:[before,after],next_offset:null,transitions:{remaining:0,added:1,disappeared:1},
    baseline_summary:{...counts,change_scope:makeScope('matches')},
    summary:{...v.summary,...counts,change_scope:makeScope('differs'),schematic_coverage:coverage,
      pcb_coverage:coverage,gaps:['unknown_rows']}});
  const args={...a,baseline_id:v.baseline_id},show=()=>review.result('board.eco_review',v,args);
  const model=show();
  assert.match(model.rows[0][5].join(' '),/同一份工程库定义/);
  assert.match(model.rows[1][5].join(' '),/工程库定义不同/);
  assert.match(model.notes.join(' '),/基线跨库封装/);
  assert.match(model.warnings.join(' '),/工程库定义不同/);
  assert.ok(!review.choicesFor(v,args,ctx).some(([,r])=>r.id==='board.import_preview'));
  v.summary.pcb_coverage={...coverage,project_definitions:0};
  assert.equal(show(),null);
  // The historical PCB count is absent. This observation no longer has
  // the definition, but the earlier pair still carries its own proof.
  after.evidence.footprint_alias.project_definition_state='not_compared';
  v.summary.change_scope=makeScope('not_compared');
  assert.ok(show());
  v.baseline_summary.change_scope=makeScope('not_compared');
  assert.equal(show(),null);
});

test('同板一份父图也可能只是工程子集，跨库证据与歧义跨页可查，不能放行整板',()=>{
  const {ctx,v,a}=sample();
  const scope=v.summary.change_scope;
  Object.assign(scope,{schematic_subset:true,subset_only:true,
    footprint_alias:{pairs:1,same_asset_id:1,project_marker_side:{schematic:1,pcb:0,neither:0},
      metadata_state:{matches_other_reference:1,owner_differs:0,unverified:0,not_applicable:0}}});
  const statuses={part_scope_incomplete:1,footprint_namespace_differs:1,component_identity_ambiguous:1};
  const counts={total:3,categories:{unknown:2,ambiguous:1},statuses};
  Object.assign(v.baseline_summary,counts);
  Object.assign(v.summary,counts,{gaps:['schematic_subset','ambiguous_rows','unknown_rows']});
  Object.assign(v,{baseline_created:false,total:3,offset:1,next_offset:2,transitions:{remaining:3,added:0,disappeared:0},
    items:[{transition:'remaining',kind:'coverage',category:'unknown',status:'part_scope_incomplete',
      evidence:{subset_only:true,schematic_subset:true,schematic_omitted:0,pads_part_table_present:true,opaque_pads_part_entries:0}}]});
  const args={...a,baseline_id:v.baseline_id,limit:1,offset:1,expected_snapshot:v.snapshot_id};
  const m=review.result('board.eco_review',v,args);
  const facts=Object.fromEntries(m.facts);
  for(const label of ['同板父图','器件配对','网名一致','跨库 · 同封装编号','元数据吻合'])assert.equal(facts[label],1);
  assert.match(m.notes.join(' '),/未纳入 0 项.*不代表漏件/);
  assert.match(m.notes.join(' '),/不能证明封装的几何/);
  const options=review.choicesFor(v,args,ctx).map(([,item])=>item);
  assert.deepEqual(options.slice(2),[
    {id:'board.compare_netlist',args:{...a,view:'changes',change_category:'ambiguous'}},
    {id:'board.compare_netlist',args:{...a,view:'changes',change_category:'unknown',change_status:'footprint_namespace_differs'}}
  ]);
  assert.ok(!options.some(item=>item.id==='board.import_preview'));
  assert.equal(review.result('board.eco_review',v,{...args,change_status:'footprint_namespace_differs'}),null);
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
test('候选消失后按原始目标核对，一项基线候选在分页统计中只计一次',()=>{
  const {v,a}=sample(),args={...a,baseline_id:v.baseline_id,limit:1};
  const original={...v.items[0],transition:'disappeared',
    target_observation:{status:'differs',reason:'other_value',observed_value:'C24'}};
  const latest={...v.items[0],transition:'added',pcb_designator:'C24',pcb_value:'C24'};
  const goals={total:1,matches:0,unchanged:0,differs:1,unverified:0};
  Object.assign(v,{baseline_created:false,observation_changed:true,pcb_source_changed:true,
    pcb_revision:hash,snapshot_id:hash,total:2,items:[original],next_offset:1,
    transitions:{remaining:0,added:1,disappeared:1},target_observations:goals});
  const result=x=>review.result('board.eco_review',{...v,...x},args);
  const m=result({});
  assert.match(m.rows[0][0].join(' '),/本次未见.*其他结果.*C24/);
  assert.ok(m.facts.some(([key,n])=>key==='其他结果' && n===1));
  assert.equal(result({target_observations:{...goals,matches:1}}),null);
  assert.equal(result({target_observations:{...goals,matches:1,differs:0}}),null);
  assert.equal(result({items:[{...original,target_observation:null}]}),null);
  assert.equal(result({items:[{...original,target_observation:{...original.target_observation,terminals:{}}}]}),null);
  const page={...v,items:[latest],offset:1,next_offset:null};
  const tail={...args,offset:1,expected_snapshot:hash};
  assert.deepEqual(review.result('board.eco_review',page,tail).rows[0][0],['新增观察']);
  latest.target_observation=original.target_observation;
  assert.equal(review.result('board.eco_review',page,tail),null);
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
