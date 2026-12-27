'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {createDom,named}=require('./test_dom.cjs');
const {session}=require('./eco_workflow.js');
const sha='a'.repeat(64),hash='b'.repeat(64);
const first='board.capture_schematic', review='board.eco_review', preview='board.import_preview', apply='board.import_apply';
const observe=(s,id,v,a,c)=>s.observe(s.begin(id,a,c),id,v,a,c);
function next(s,c,id){
  const args=s.model(c).actions.find(([,d])=>d.id===id)?.[1]?.args;
  return args && JSON.parse(JSON.stringify(args));
}
function sample(shift=0){
  const captured_at=Math.floor(Date.now()/1000)-4+shift, expires_at=captured_at+900;
  const editor={project:'示例工程',project_id:'project',window_id:sha};
  const change={kind:'rename_designator',unique_id:'uid',from:'C1',to:'C12'};
  const ctx={...editor,board_id:'b',pcb_id:'pcb',page_id:''};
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
  const v={...a,editor,tab_id:"board-tab",schematic_id:'s',page_id:'pg',captured_at,expires_at,
    baseline_at:captured_at+1,observed_at:captured_at+1,baseline_created:true,baseline_id:'eco-'+expires_at+'-'+hash,
    snapshot_id:sha,baseline_snapshot_id:sha,pcb_revision:sha,baseline_pcb_revision:sha,schematic_revision:hash,
    observation_changed:false,pcb_source_changed:false,summary,baseline_summary:brief,
    items:[{...row,transition:'remaining'}],transitions:{remaining:1,added:0,disappeared:0},total:1,
    offset:0,next_offset:null,simultaneous:false,saved:false,applied:false,resolution_verified:false,schematic_live_verified:false};

  const board={...editor,board_id:'b'},sc={...board,page_id:'pg',schematic_id:'s'};
  const page={...sc,pcb_id:'',document_id:'pg',tab_id:'source-tab'};
  const pcb={...ctx,document_id:'pcb',tab_id:v.tab_id};
  const one={...sc,editor,captured_at,expires_at,coverage,capture_id:v.capture_id,tab_id:page.tab_id,revision:hash};
  const repeated=captured_at+2;
  const two={...one,capture_id:'net-'+repeated+'-'+hash,captured_at:repeated,expires_at:repeated+900};
  return {v,a,sc,page,pcb,one,two};
}
function started(s=session(),captures=null){
  const x=sample();
  assert.equal(observe(s,first,x.one,x.sc,x.page),true);
  if(captures)assert.equal(captures.remember(x.one,x.sc),true);
  assert.deepEqual(next(s,x.pcb,review),x.a);
  assert.equal(observe(s,review,x.v,x.a,x.pcb),true);
  return {...x,s};
}
test('第二次原页采集只沿用首次明确请求的工程库核对，选项或证据变化停止交接',()=>{
  for(const enabled of [false,true]){
    const {one,two,sc,page,pcb,v,a}=sample(),s=session();
    const coverage={...one.coverage,project_definitions_requested:enabled,project_definitions:enabled?1:0};
    const args={...sc,check_project_footprints:enabled};
    assert.ok(observe(s,first,{...one,coverage},args,page));
    v.summary.schematic_coverage=v.summary.pcb_coverage=coverage;
    assert.ok(observe(s,review,v,a,pcb));
    const again=next(s,page,first);
    assert.deepEqual(again,enabled?args:sc);
    assert.ok(observe(s,first,{...two,coverage},again,page));
    assert.equal(next(s,pcb,preview).schematic_recheck_capture_id,two.capture_id);
  }
  for(const change of ['disabled','missing','changed','different_report']){
    const {one,two,sc,page,pcb,v,a}=sample(),s=session();
    const enabled={...one.coverage,project_definitions_requested:true,project_definitions:1};
    const off={...one.coverage,project_definitions_requested:false,project_definitions:0};
    const args={...sc,check_project_footprints:true};
    assert.ok(observe(s,first,{...one,coverage:enabled},args,page));
    if(change==='different_report'){
      assert.equal(observe(s,review,v,a,pcb),false);
    }else{
      v.summary.schematic_coverage=v.summary.pcb_coverage=enabled;
      assert.ok(observe(s,review,v,a,pcb));
      const coverage=change==='disabled'?off:change==='missing'?one.coverage:{...enabled,project_definitions:0};
      assert.equal(observe(s,first,{...two,coverage},change==='disabled'?sc:args,page),false);
    }
    assert.equal(next(s,pcb,preview),undefined);
  }
});
test('单焊盘与位号各查各的候选。脚号、焊盘标识或网络错配时只提示核对回执',()=>{
  for(const patch of [{},{pad_id:'item-another'},{number:'1'},{net:'VCC'},{contacts:1},{pad_net_verified:false}]){
    const s=session(),{one,sc,page,pcb,v,a}=sample();
    const change={kind:'reassign_pad_net',unique_id:'uid',designator:'C1',number:'01',from:'VCC',to:'GND'};
    v.baseline_summary.statuses=v.summary.statuses={pin_net_change_candidate:1};
    Object.assign(v.items[0],{kind:'terminal',status:'pin_net_change_candidate',number:'01',
      schematic_designator:'C1',pcb_designator:'C1',schematic_value:'GND',pcb_value:'VCC',evidence:{}});
    assert.ok(observe(s,first,one,sc,page));
    assert.ok(observe(s,review,v,a,pcb));
    assert.deepEqual(next(s,pcb,'board.compare_netlist'),{...a,view:'changes',
      change_category:'candidate',change_status:'pin_net_change_candidate'});
    const request={...a,expected_pcb_revision:v.pcb_revision,change,save:false};
    const expires_unix=v.captured_at+200,plan_id=expires_unix+'-'+sha;
    const pre={request,operation:'eco_pad_net',plan_id,expires_unix,editor:v.editor,pcb:{id:v.pcb_id},tab_id:v.tab_id,
      revision:hash,pcb_revision:v.pcb_revision,schematic_revision:v.schematic_revision,
      schematic_id:v.schematic_id,page_id:v.page_id,captured_at:v.captured_at,capture_expires_at:v.expires_at,
      schematic_scope:'project_or_parent_netlist',schematic_live_verified:false,simultaneous:false,
      applied:false,saved:false,save_scope:'none',before:{component_id:'item',attribute_id:'label',other_evidence:sha,
        component_locked:false,attribute_locked:false,designator:'C1',unique_id:'uid',pads:2,
        pad_id:'item-pad01',number:'01',pad_locked:false,net:'VCC',contacts:0}};
    assert.ok(observe(s,'board.eco_preview',pre,request,pcb));
    assert.match(s.model(pcb).note,/焊盘.*DRC/);
    const receipt={operation:pre.operation,plan_id,state:'verified',phase:'complete',verified:true,accepted:true,
      change,project_id:pcb.project_id,window_id:pcb.window_id,pcb_id:pcb.pcb_id,primitive_id:'item',
      saved:false,applied:true,contacts:0,pad_id:'item-pad01',number:'01',net:'GND',pad_net_verified:true,
      other_records_unchanged:true,transport_stage:null,schematic_live_verified:false,
      independent_persistence_verified:false,before_revision:hash,after_revision:sha,...patch};
    const success=Object.keys(patch).length===0;
    assert.equal(observe(s,'board.eco_apply',receipt,{plan_id,request},pcb),success);
    assert.match(s.model(pcb).note,success?/焊盘.*未保存.*DRC/:/回执/);
    assert.deepEqual(next(s,pcb,review),{...a,baseline_id:v.baseline_id});
    assert.ok(s.model(pcb).actions.every(([,t])=>[review,'operation.status'].includes(t.id)));
  }
});
test('单件入口只查位号清单。整板基线取自同一首份采集，重采集不冒充位号确认',()=>{
  const {s,pcb,a,v}=started();
  assert.deepEqual(next(s,pcb,'board.compare_netlist'),{...a,view:'changes',change_category:'candidate',
    change_status:'reference_change_candidate'});
  assert.ok(!s.model(pcb,review).actions.some(([,item])=>item.id==='board.compare_netlist'));
  assert.ok(s.model(pcb).actions.every(([,x])=>!x.id.endsWith('_apply')));
  assert.deepEqual(s.model(pcb,'board.compare_netlist').actions,[]);
  const before=s.begin(review,a,pcb);
  assert.equal(s.observe(before,review,{...v,tab_id:'other'},a,pcb),false);
  assert.deepEqual(s.model(pcb).actions,[]);
});
function pair(owner,captures){
  const x=started(owner,captures),{s,one,two,page,pcb,sc,v,a}=x;
  assert.deepEqual(next(s,page,first),sc);
  assert.equal(observe(s,first,two,sc,page),true);
  if(captures)assert.equal(captures.remember(two,sc),true);
  const r={...a,baseline_id:v.baseline_id,expected_snapshot:v.snapshot_id,schematic_recheck_capture_id:two.capture_id};
  assert.deepEqual(next(s,pcb,preview),r);
  assert.equal(r.capture_id,one.capture_id);
  const expires_unix=v.captured_at+135;
  const pre={operation:'native_eco_import',state:'preview',editor:v.editor,request:{...r},
    plan_id:expires_unix+'-'+sha,expires_unix,schematic_id:v.schematic_id,page_id:v.page_id,tab_id:v.tab_id,
    board_id:r.board_id,pcb_id:r.pcb_id,snapshot_id:v.snapshot_id,
    captured_at:v.captured_at,baseline_at:v.baseline_at,schematic_rechecked_at:two.captured_at,
    capture_expires_at:v.expires_at,schematic_revision:hash,pcb_revision:sha,revision:sha,
    scope:'native_whole_board',save_scope:'none',force:false,saved:false,applied:false,
    dispatched:false,simultaneous:false,native_change_set_verified:false,schematic_live_verified:false,summary:v.summary};
  return {...x,r,pre};
}
function returned({r,pre,v}){
  const args={request:r,plan_id:pre.plan_id};
  const receipt={operation:pre.operation,scope:pre.scope,plan_id:pre.plan_id,board_id:r.board_id,pcb_id:r.pcb_id,
    project_id:r.project_id,window_id:sha,capture_id:r.capture_id,baseline_id:r.baseline_id,
    schematic_recheck_capture_id:r.schematic_recheck_capture_id,snapshot_id:sha,tab_id:v.tab_id,native_parent_id:'s',
    before_revision:sha,pcb_revision:sha,after_revision:null,observed_pcb_revision:sha,post_source_relation:'unchanged',
    state:'unknown',phase:'readback',transport_stage:null,dispatched:true,native_returned:true,accepted:null,
    applied:null,force:false,saved:false,verified:false,native_change_set_verified:false,schematic_live_verified:false,
    independent_persistence_verified:false};
  return {args,receipt};
}
test('双采集严格保留旧网表与新采集号。整板只打开预检表单，未知回执仍按首份采集复核',()=>{
  const {s,pcb,a,r,pre,v}=pair();
  assert.equal(observe(s,preview,pre,r,pcb),true);
  assert.equal(s.model(pcb).actions.length,0);
  const {args,receipt}=returned({r,pre,v});
  assert.equal(observe(s,apply,receipt,args,pcb),true);
  const again={...a,baseline_id:r.baseline_id};
  assert.deepEqual(next(s,pcb,review),again);
  assert.deepEqual(next(s,pcb,'operation.status'),{plan_id:pre.plan_id});
  assert.equal(next(s,pcb,preview),undefined);
  assert.equal(observe(s,review,{...v,baseline_created:false,observed_at:pre.schematic_rechecked_at+1},again,pcb),true);
  assert.equal(next(s,pcb,preview),undefined);
  assert.match(s.model(pcb).note,/回执/);
});
test('已派发的双采集流程用首个采集复核，下一页锁定最新快照，不能再进入导入',()=>{
  const source=['board_compare','board_eco_review','eco_workflow']
    .map(name=>readFileSync(join(__dirname,name+'.js'),'utf8')).join('\n');
  for(const drift of ['none','capture','tab','baseline','plan','expired','same']){
    const {window}=createDom(source,'eco_workflow.js');
    window.nativeEco=require('./board_eco_native.js');
    const {s,pcb,one,two,sc,a,v,pre,r}=pair(window.ecoWorkflow,window.boardCompare);
    const {receipt,args}=returned({v,pre,r});
    assert.equal(window.boardCompare.lookup(pcb,v.board_id),two.capture_id);
    assert.ok(observe(s,preview,pre,r,pcb));
    if(drift==='plan')receipt.plan_id='1-'+sha;
    assert.equal(observe(s,apply,receipt,args,pcb),drift!=='plan');
    const base={...a,baseline_id:v.baseline_id};
    const after={...v,baseline_created:false,observed_at:two.captured_at+1};
    const query={...base,limit:1};
    if(drift!=='same')Object.assign(after,{observation_changed:true,pcb_source_changed:true,
      snapshot_id:hash,pcb_revision:hash,total:2,next_offset:1,items:[{...v.items[0],transition:'disappeared'}],
      transitions:{remaining:0,disappeared:1,added:1}});
    if(drift==='baseline'){
      query.baseline_id=after.baseline_id='eco-'+v.expires_at+'-'+sha;
      assert.equal(observe(s,review,after,query,pcb),false);
    }else assert.equal(observe(s,review,after,query,pcb),true);
    const choices=(c=pcb)=>JSON.parse(JSON.stringify(window.boardEcoReview.choicesFor(after,query,c).map(([,x])=>x)));
    const ctx=drift==='tab'?{...pcb,tab_id:'another'}:pcb;
    if(drift==='capture'){
      const t=two.captured_at+1;
      assert.ok(window.boardCompare.remember({...two,capture_id:'net-'+t+'-'+sha,captured_at:t,expires_at:t+900},sc));
    }
    if(drift==='expired')after.expires_at=1;
    if(!['none','same'].includes(drift)){
      assert.deepEqual(choices(ctx),[]);
      continue;
    }
    const listed=choices();
    assert.deepEqual(listed[0],{id:review,args:base});
    assert.equal(next(s,pcb,preview),undefined);
    if(drift==='same'){assert.equal(listed.length,1);continue;}
    assert.deepEqual(listed[1],{id:review,args:{...base,offset:1,limit:1,expected_snapshot:after.snapshot_id}});
    assert.equal(listed.length,2);
    assert.equal(listed[1].args.capture_id,one.capture_id);
    assert.deepEqual(JSON.parse(JSON.stringify(next(s,pcb,'operation.status'))),{plan_id:pre.plan_id});
    const secondPage={...after,offset:1,next_offset:null,items:[{...v.items[0],transition:'added'}]};
    assert.ok(observe(s,review,secondPage,listed[1].args,pcb));
    assert.equal(choices().length,0);
    assert.equal(window.boardEcoReview.choicesFor(secondPage,listed[1].args,pcb).length,1);
  }
});
test('失败、超时、混入其他计划或标签的写回包仅可复核，不带入任何写入',()=>{
  for(const fail of [null,{code:'timeout'},{state:'verified',saved:true}]){
    const {s,pcb,r,pre,a}=pair();
    assert.ok(observe(s,preview,pre,r,pcb));
    assert.equal(observe(s,apply,fail,{request:r,plan_id:pre.plan_id},pcb),false);
    assert.deepEqual(next(s,pcb,review),{...a,baseline_id:r.baseline_id});
    assert.ok(s.model(pcb).actions.every(([,t])=>[review,'operation.status'].includes(t.id)));
    assert.equal(next(s,pcb,preview),undefined);
  }
});
test('新增端子证据缺口和零器件清单只显示复核提示，不能带入新采集或整板导入',()=>{
  for(const empty of [true,false]){
    const {one,sc,page,pcb,v,a}=sample(),s=session();
    const coverage={...one.coverage,parts:empty?0:1,terminal_observations:empty?0:2};
    const status=empty?'component_extra_candidate':'component_add_candidate';
    const summary=v.summary;
    summary.statuses=v.baseline_summary.statuses={[status]:1};
    summary.schematic_coverage=coverage;
    summary.gaps=[empty?'schematic_inventory_empty':'new_component_terminals_unverified'];
    if(!empty)summary.new_component_terminals={candidates:1,unverified_components:1,missing_inventories:0,
      empty_inventories:0,pin_observations:2,invalid_numbers:1,duplicate_number_rows:0,
      unknown_nets:0,explicit_unassigned:0};
    v.items=[{...v.items[0],status,evidence:{}}];
    assert.ok(observe(s,first,{...one,coverage},sc,page));
    assert.ok(observe(s,review,v,a,pcb));
    assert.match(s.model(pcb).note,empty?/清单为空/:/新增.*端子/);
    assert.equal(next(s,page,first),undefined);
    assert.equal(next(s,pcb,preview),undefined);
    assert.deepEqual(next(s,pcb,review),{...a,baseline_id:v.baseline_id});
  }
});
test('同秒令牌、后续换图、清单缺口、期限与派发前换签均不得进整板预检',()=>{
  for(const patch of [{revision:sha},{page_id:'else'},{tab_id:'other'},{board_id:'other'},{editor:{window_id:hash}},
    {coverage:{parts:2,terminal_observations:2,omitted_unscoped_parts:0}}, {captured_at:1,expires_at:901}]){
    const {s,two,sc,page,pcb}=started();
    assert.equal(observe(s,first,{...two,...patch},sc,page),false);
    assert.equal(next(s,pcb,preview),undefined);
  }
  const {s,a,v,page,sc,pcb,two}=started();
  const sameSecond={...two,captured_at:v.baseline_at,expires_at:v.baseline_at+900,capture_id:'net-'+v.baseline_at+'-'+hash};
  assert.equal(observe(s,first,sameSecond,sc,page),false);
  assert.equal(next(s,pcb,preview),undefined);
  const changed={...v,baseline_created:false,summary:{...v.summary,gaps:['unknown_rows']}};
  assert.ok(observe(s,review,changed,{...a,baseline_id:v.baseline_id},pcb));
  assert.equal(next(s,page,first),undefined);
  assert.equal(next(s,pcb,preview),undefined);
  for(const patch of [{tab_id:'bad'},{snapshot_id:hash},{baseline_at:v.baseline_at-1},{force:true},
    {schematic_revision:sha},{pcb_revision:hash},{summary:{...v.summary,total:99}}]){
    const h=pair();
    assert.equal(observe(h.s,preview,{...h.pre,...patch},h.r,h.pcb),false);
    assert.equal(next(h.s,h.pcb,preview),undefined);
  }
});
test('手动换窗口、板、图页或标签清除旧目标，异步过期回包和过期标识不可复用',()=>{
  for(const drift of [{window_id:hash},{project_id:'x'},{board_id:'x'},{pcb_id:'x'},{document_id:'x'},{tab_id:'x'}]){
    const {s,pcb}=pair();
    assert.deepEqual(s.model({...pcb,...drift}).actions,[]);
    assert.equal(next(s,pcb,preview),undefined);
  }
  const {s,page,sc,one,pcb}=started();
  const old=s.begin(first,sc,page),newer=s.begin(first,sc,page);
  assert.equal(s.observe(old,first,one,sc,page),false);
  assert.equal(s.observe(newer,first,one,sc,pcb),false);
  assert.equal(next(s,pcb,review),undefined);
  const past=sample(-1000);
  assert.equal(observe(session(),first,past.one,past.sc,past.page),false);
});
test('只在用户点击且目标仍一致时交到预检参数，不运行表单',async()=>{
  const code=readFileSync(join(__dirname,'eco_workflow.js'),'utf8');
  for(const drift of ['open','busy','target','fresh','stale']){
    const {root,window}=createDom(code,'eco_workflow.js');
    window.boardCompare={...require('./board_compare.js'),lookup:()=>null};
    window.boardEcoReview=require('./board_eco_review.js');
    const s=window.ecoWorkflow,{one,sc,v,page,a,two,pcb}=sample();
    const seen=[];
    let ctx=pcb;
    assert.equal(observe(s,first,one,sc,page),true);
    assert.equal(observe(s,review,v,a,pcb),true);
    assert.equal(observe(s,first,two,sc,page),true);
    s.render(root,{context:()=>pcb,current:()=>ctx,open:d=>seen.push(JSON.parse(JSON.stringify(d)))});
    assert.equal(seen.length,0);
    if(drift==='busy')ctx=null;
    if(drift==='target')ctx={...pcb,window_id:hash};
    if(drift==='fresh')window.boardCompare.lookup=()=>v.capture_id;
    if(drift==='stale')s.begin(review,a,pcb);
    await named(root,'填写整板导入预检').fire();
    assert.equal(seen.length,drift==='open'?1:0);
    if(seen.length)assert.deepEqual(seen[0],{id:preview,args:{...a,baseline_id:v.baseline_id,
      expected_snapshot:v.snapshot_id,schematic_recheck_capture_id:two.capture_id}});
  }
});
