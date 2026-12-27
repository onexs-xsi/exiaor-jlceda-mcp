const test=require('node:test');
const assert=require('node:assert/strict');
const {workflowResult,padRouteTarget,padRouteFromMap}=require('./pcb_steps.js');
const id='pcb.route_pads';
const editor={project:'Board',project_id:'P',window_id:'a'.repeat(64)};
const context={...editor,pcb_id:'B',page_id:''};
const rev='b'.repeat(64);
function sample(){
  const a={project:'Board',project_id:'P',pcb_id:'B',net:'N',layer:1,width_mil:6,path:'x',
    start_pad:{component_id:'U',pad_id:'Ua'},end_pad:{component_id:'J',pad_id:'Jb'}};
  const points=[{x:3,y:8},{x:17,y:8},{x:17,y:-5}];
  const requests={},endpoints={};
  for(const [key,at,local,number] of [['start_pad',points[0],'a','01'],['end_pad',points[2],'b','2']]){
    const ref=a[key];
    requests[key]={...ref,at,layer:1};
    endpoints[key]={...ref,requested_at:at,requested_layer:1,requested_net:'N',observed_at:at,observed_layer:1,
      observed_net:'N',candidate_count:1,pad_number:number,source_local_id:local,state:'met',reason:null};
  }
  const steps=points.slice(1).map((end,i)=>({index:i,kind:'add_track',status:'pending',from_layer:1,to_layer:1,net:'N',
    geometry:{start:points[i],end,line_width:6},bound_id:null,matching_ids:[],relations:[],relation_count:0,
    route_constraints:{requested:requests,...endpoints,met:true}}));
  const args={...editor,pcb_id:'B',start_pad:a.start_pad,end_pad:a.end_pad,net:'N',layer:1,line_width:6,start:points[0],
    steps:points.slice(1).map(to=>({kind:'track',to}))};
  const v={workflow:'route_pads',editor,pcb:{id:'B'},tab:'tab',revision:rev,position_unit:'mil',path:'x',net:'N',layer:1,width_mil:6,
    state:'ready',coverage:{manufacturing_clearance_checked:false,explicit_prefix:0},electrical_verified:false,applied:false,saved:false,
    route:{id:'pcb.route',args},draft:{points,steps},endpoints,next:{id:'pcb.preview',index:0,args:{...editor,pcb_id:'B',save:false,
      expected_revision:rev,change:{kind:'add_track',layer:1,net:'N',...steps[0].geometry,route_guard:true,route_constraints:requests}}}};
  return {a,v};
}
test('template output reconstructs a read-only form and opens no write action',()=>{
  const {a,v}=sample(),m=workflowResult(id,v,a);
  assert.equal(m.rows.length,2);
  assert.match(m.title,/草稿可复核/);
  const next=padRouteTarget(id,v,a,structuredClone(a),context);
  assert.deepEqual(next,v.route);
  assert.equal(next.id,'pcb.route');
  assert.ok(Object.isFrozen(next.args.steps));
  assert.equal(padRouteTarget(id,v,a,{...a,width_mil:7},context),null);
  for(const changed of [{pcb_id:'else'},{page_id:'sch'},{project_id:'other'},{window_id:'c'.repeat(64)}])
    assert.equal(padRouteTarget(id,v,a,a,{...context,...changed}),null);
});
test('blocked and coincident paths offer only the route form and preserve the reason',()=>{
  for(const state of ['blocked','needs_binding']){
    const {a,v}=sample();v.state=state;v.next=null;v.draft.steps[0].status=state;
    if(state==='needs_binding')v.draft.steps[0].matching_ids=['wire'];
    else v.draft.steps[0].reason='existing_contact_or_unresolved_geometry';
    assert.equal(padRouteTarget(id,v,a,a,context).id,'pcb.route');
    assert.ok(workflowResult(id,v,a).warnings.length);
  }
});
test('unverified endpoints produce a reason and no handoff; contradictory replies fall back',()=>{
  const {a,v}=sample();v.state='endpoints_unverified';v.next=v.draft=v.route=null;
  Object.assign(v.endpoints.end_pad,{state:'unverified',reason:'pad_center_or_membership_unverified'});
  assert.match(workflowResult(id,v,a).notes.join(' '),/无法带入/);
  assert.equal(padRouteTarget(id,v,a,a,context),null);
  v.route={id:'pcb.route',args:{}};
  assert.equal(workflowResult(id,v,a),null);
});
test('altered endpoint, direction, gap, inspection state or extra handoff fields disable the template',()=>{
  const changes=[
    v=>{v.endpoints.start_pad.source_local_id='other';},
    v=>{v.route.args.steps[0]={kind:'track',to:{x:3,y:-5}};},
    v=>{v.route.args.min_outline_gap_mil=10;},
    v=>{v.route.args.completed_ids=['unrequested'];},
    v=>{v.next.args.change.line_width=12;},
    v=>{v.saved=true;},
    v=>{v.draft.steps[1].route_constraints.end_pad={...v.endpoints.end_pad,pad_number:'3'};}
  ];
  for(const change of changes){
    const {a,v}=sample();const copy=structuredClone(v);change(copy);
    assert.equal(workflowResult(id,copy,a),null);
    assert.equal(padRouteTarget(id,copy,a,a,context),null);
  }
});
test('map conversion respects the selected shape, exact owners, and the original standalone-pad workflow',()=>{
  const {a,v}=sample(),fromMap=padRouteFromMap(v.route,'x');
  assert.deepEqual(fromMap,{id,args:{...a,window_id:editor.window_id}});
  assert.equal(padRouteFromMap(v.route,'y'),null);
  const horizontal=structuredClone(v.route);
  horizontal.args.steps=horizontal.args.steps.slice(0,1);
  assert.equal(padRouteFromMap(horizontal,'').args.path,'direct');
  delete horizontal.args.start_pad.component_id;
  assert.equal(padRouteFromMap(horizontal,''),null);
  assert.equal(padRouteFromMap({id:'schematic.preview',args:{}},'direct'),null);
  v.route.args.completed_ids=['existing'];
  assert.equal(padRouteFromMap(v.route,'x'),null);
});

const gapKey='min_foreign_copper_gap_mil';
function withCopper(gap=5){
  const {a,v}=sample();
  a[gapKey]=v.route.args[gapKey]=gap;
  for(const s of v.draft.steps){
    const e=s.route_constraints;
    e.requested[gapKey]=gap;
    e.foreign_copper={requested_gap_mil:gap,basis:'current_copper_outer_envelopes',
      state:'met',reason:null,below_minimum:0,unverified_candidates:0,modeled_pairs:1,
      envelope_exclusions:2,examples:[],examples_omitted:0};
  }
  return structuredClone({a,v});
}

test('避障结果保留原端点、板框和净距，不能带入伪造折点或未完成搜索',()=>{
  const {a,v}=withCopper();
  v.path=a.path='avoid';
  v.route.args.min_outline_gap_mil=0;
  for(const s of v.draft.steps){
    const e=s.route_constraints;
    e.requested.min_outline_gap_mil=0;
    e.outline={requested_gap_mil:0,state:'met',outline_id:'edge',nominal_gap_mil:3};
  }
  v.planning={method:'bounded_orthogonal_envelopes',state:'ready',reason:null,rounds:1,states_examined:11,
    obstacles:2,drc_run:false};
  assert.deepEqual(padRouteTarget(id,v,a,a,context),v.route);
  const bad=structuredClone(v);
  bad.draft.points[1].y++;
  assert.equal(padRouteTarget(id,bad,a,a,context),null);
  v.state=v.planning.state='search_limit';
  v.planning.reason='state_budget';
  v.draft=v.next=v.route=v.coverage=null;
  assert.match(workflowResult(id,v,a).title,/搜索上限/);
  assert.equal(padRouteTarget(id,v,a,a,context),null);
});
test('异网铜约束从焊盘草稿保留到路径、单步预览和活动板修订',()=>{
  const {target}=require('./pcb_steps.js');
  for(const gap of [0,3.25]){
    const {a,v}=withCopper(gap);
    assert.deepEqual(padRouteTarget(id,v,a,a,context),v.route);
    const manual={...v,workflow:'route',steps:v.draft.steps,units:{position:'mil',rotation:'degree'}};
    const step=target('pcb.route',manual,v.route.args,v.route.args,context);
    assert.ok(step);
    assert.equal(step.args.expected_revision,v.revision);
    assert.equal(step.args.change.route_constraints[gapKey],gap);
    assert.equal(step.args.save,false);
    const {apply}=require('./pcb_steps.js');
    const plan_id='1090-'+rev;
    const preview={request:step.args,plan_id,editor,revision:rev,expires_unix:1090,applied:false,
      route_constraints:structuredClone(manual.steps[0].route_constraints)};
    const next={id:'pcb.apply',args:{request:step.args,plan_id}};
    assert.ok(apply(step,context,preview,next,1000));
    delete preview.route_constraints.foreign_copper;
    assert.equal(apply(step,context,preview,next,1000),null);
    assert.match(workflowResult(id,v,a).notes.join(' '),/异网铜/);
    manual.steps.at(-1).route_constraints.foreign_copper.state='unverified';
    assert.equal(target('pcb.route',manual,v.route.args,v.route.args,context),null);
  }
});

test('异网铜净距不足或证据不全保留逐段原因，拒绝任何后续链接',()=>{
  for(const below of [0,1]){
    const {a,v}=withCopper(0);
    const s=v.draft.steps.at(-1),e=s.route_constraints;
    const reason=below?'foreign_copper_below_minimum':'foreign_copper_gap_unverified';
    Object.assign(e.foreign_copper,{state:below?'blocked':'unverified',below_minimum:below,reason,
      unverified_candidates:1-below,examples:[{id:'near',type:'Line',layer:1,net:'VDD',
        nominal_gap_mil:below?0:null,reason:below?reason:'unsupported_geometry_or_grid'}]});
    Object.assign(s,{status:'blocked',reason:'requested_route_constraint_not_met'});
    e.met=false;
    const next=v.next,route=v.route;
    Object.assign(v,{route:null,next:null,state:'blocked'});
    const m=workflowResult(id,v,a);
    assert.ok(m.warnings.some(s=>s.includes('停止交接')));
    assert.match(m.rows.at(-1)[2].join(' '),/near/);
    assert.equal(padRouteTarget(id,v,a,a,context),null);
    for(const forged of [{next},{route},{state:'ready'}])
      assert.equal(workflowResult(id,{...v,...forged},a),null);
  }
});

test('删除、混淆、伪造后续步骤的异网净距证据均不能交接',()=>{
  for(const mutate of [
    (a,v)=>delete a[gapKey],(a,v)=>delete v.route.args[gapKey],
    (a,v)=>v.next.args.change.route_constraints[gapKey]++,
    (a,v,e)=>e.requested[gapKey]++,(a,v,e)=>delete e.foreign_copper,
    (a,v,e,g)=>g.requested_gap_mil++,(a,v,e,g)=>g.basis='other',
    (a,v,e,g)=>g.unverified_candidates=1,(a,v,e,g)=>g.examples_omitted=1,
    (a,v,e,g)=>g.envelope_exclusions=-1,(a,v,e,g)=>g.modeled_pairs=30002,
    (a,v,e,g)=>g.reason='foreign_copper_below_minimum'
  ]){
    const {a,v}=withCopper(),e=v.draft.steps.at(-1).route_constraints;
    mutate(a,v,e,e.foreign_copper);
    assert.equal(padRouteTarget(id,v,a,a,context),null);
  }
  const {a,v}=sample();
  v.draft.steps[1].route_constraints.foreign_copper={state:'met'};
  assert.equal(padRouteTarget(id,v,a,a,context),null);
});

test('图面指定的异网净距连同焊盘所有者进入模板，空值省略、负数拒绝',()=>{
  const map=require('./map_links.js');
  const owner={kind:'component',id:'P'};
  const pad={kind:'pad',shape:'point',basis:'native_component_pad_center',owner_id:'P',net:'N',layer:1};
  const start={...pad,id:'Pa',number:'1',data:[0,0]},end={...pad,id:'Pb',number:'2',data:[12,5]};
  const board={view:'canvas',editor,document:{kind:'pcb',id:'B'},items:[owner,start,end]};
  const draft=copper=>map.prepare(board,start,end,{axis:'x',width:'5',copper}).next;
  assert.equal(draft('-1'),undefined);
  assert.equal(draft('abc'),undefined);
  assert.equal(Object.hasOwn(padRouteFromMap(draft(''),'x').args,gapKey),false);
  assert.equal(padRouteFromMap(draft('0'),'x').args[gapKey],0);
  assert.equal(padRouteFromMap(draft('4.5'),'x').args[gapKey],4.5);
});

function makeGroup(){
  const {a:single,v:d}=sample();
  const {net,layer,width_mil,start_pad,end_pad}=single;
  const pair={net,layer,width_mil,start_pad,end_pad};
  const other={...pair,net:'M',start_pad:{component_id:'A',pad_id:'Aa'},end_pad:{component_id:'B',pad_id:'Bb'}};
  const a={...editor,pcb_id:'B',pairs:[pair,other],min_outline_gap_mil:1,[gapKey]:5};
  const points=d.draft.points,edge={state:'met',requested_gap_mil:1,nominal_gap_mil:2};
  const gap={state:'met',requested_gap_mil:5,below_minimum:0,unverified_candidates:0,modeled_pairs:1,envelope_exclusions:1};
  const draft={points,start_pad:{...start_pad,number:'01',at:points[0]},end_pad:{...end_pad,number:'2',at:points.at(-1)},
    steps:points.slice(1).map(()=>({contact_clear:true,outline:edge,foreign_copper:gap}))};
  const planning={state:'candidate',method:'bounded_orthogonal_envelopes',reason:null,states_examined:12,drc_run:false};
  const route=d.route;
  Object.assign(route.args,{min_outline_gap_mil:1,[gapKey]:5});
  const v={workflow:'route_group',editor,pcb:{id:'B'},tab:'tab',revision:rev,position_unit:'mil',shared_observation:true,
    min_outline_gap_mil:1,[gapKey]:5,applied:false,saved:false,drc_run:false,electrical_verified:false,next:null,
    state:'partial',summary:{requested:2,candidates:1,unresolved:1},items:[
      {...pair,state:'candidate',index:0,reason:null,prior_indices:[],prior_segments:0,draft,route,planning},
      {...other,state:'planning_unverified',reason:'endpoint_not_corroborated',index:1,prior_indices:[0],prior_segments:2,
        draft:null,route:null,planning:null}
    ]};
  return {a:structuredClone(a),v:JSON.parse(JSON.stringify(v))};
}

test('多网试排只能带入对应的只读复核表单，保留同层预留条数和每段净距',()=>{
  const id='pcb.route_group',{groupRoutes}=require('./pcb_steps.js'),{a,v}=makeGroup();
  const m=workflowResult(id,v,a);
  assert.equal(m.rows[1][2][0],'1 条 · 2 段');
  const missing=structuredClone(v);
  Object.assign(missing.items[1],{reason:'single_outline_unverified',detail:'outline_missing'});
  assert.match(workflowResult(id,missing,a).rows[1][3][1],/第 11 层未见板框/);
  const next=groupRoutes(id,v,a,a,context);
  assert.deepEqual(next,[{index:0,route:v.items[0].route}]);
  assert.ok(Object.isFrozen(next[0].route.args.steps));
  assert.deepEqual(groupRoutes(id,v,a,{...a,[gapKey]:3},context),[]);
  assert.deepEqual(groupRoutes(id,v,a,a,{...context,pcb_id:'other'}),[]);
  for(const mutate of [
     v=>v.items[1].prior_segments--,v=>v.items[1].prior_indices=[],
     v=>v.items[0].draft.steps[1].foreign_copper.below_minimum++,
     v=>v.items[0].draft.points[1].x++,v=>v.items[0].route.args.steps[0].to.x++,
     v=>v.items[0].route.id='pcb.apply',v=>v.items[0].route.args.save=true,
     v=>v.summary.candidates++,v=>v.items[1].draft=v.items[0].draft,v=>v.shared_observation=false
  ]){
    const copy=structuredClone(v);mutate(copy);
    assert.equal(workflowResult(id,copy,a),null);
    assert.deepEqual(groupRoutes(id,copy,a,a,context),[]);
  }
});
