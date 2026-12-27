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
  const args={...editor,expected_revision:rev,pcb_id:'B',start_pad:a.start_pad,end_pad:a.end_pad,net:'N',layer:1,line_width:6,start:points[0],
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
test('45° 路线按原焊盘中心及请求顺序重建，每一段都须吻合',()=>{
  const {templatePoints}=require('./pcb_steps.js'),p=(x,y)=>({x,y});
  const a=p(-4.001,5.002);
  for(const [b,first,last] of [[p(30.002,-16.001),p(17.002,-16.001),p(8.999,5.002)],
    [p(-7.002,15.003),p(-7.002,8.003),p(-4.001,12.002)]]){
    assert.deepEqual(templatePoints(a,b,'diagonal_first'),[a,first,b]);
    assert.deepEqual(templatePoints(b,a,'diagonal_first'),[b,last,a]);
    assert.deepEqual(templatePoints(a,b,'diagonal_last'),[a,last,b]);
    assert.deepEqual(templatePoints(b,a,'diagonal_last'),[b,first,a]);
  }
  for(const direction of ['diagonal_first','diagonal_last']){
    for(const b of [p(a.x,8.001),p(11.45,a.y),p(.002,9.005)])assert.deepEqual(templatePoints(a,b,direction),[a,b]);
    const off=p(-.00012,-.00012),b=p(.00027,.00027);
    assert.deepEqual(templatePoints(off,b,direction),[off,b]);
    assert.equal(templatePoints(off,p(3,2),direction),null);
    assert.equal(templatePoints(p(1e-16,0),p(10,10),direction),null);
    assert.equal(templatePoints(a,a,direction),null);
    const s=sample(),v=s.v,corner=direction==='diagonal_first'?p(16,-5):p(4,8);
    v.path=s.a.path=direction;v.draft.points[1]=corner;
    v.draft.steps[0].geometry.end=corner;v.draft.steps[1].geometry.start=corner;
    v.route.args.steps[0].to=corner;v.next.args.change.end=corner;
    assert.deepEqual(padRouteTarget(id,v,s.a,s.a,context),v.route);
    v.draft.points[1]=p(9,3);
    assert.equal(padRouteTarget(id,v,s.a,s.a,context),null);
  }
});
test('图面选取 45° 模板保留铜距和原坐标；无法精确生成拐点则不交接',()=>{
  const map=require('./map_links.js'),owner={kind:'component',id:'U'};
  const a={kind:'pad',shape:'point',id:'Ua',basis:'native_component_pad_center',owner_id:'U',number:'01',net:'N',layer:1,data:[3,8]};
  const b={...a,id:'Ub',number:'02',data:[17,-5]};
  const board={view:'canvas',editor,document:{kind:'pcb',id:'B'},items:[owner,a,b]};
  for(const [axis,corner] of [['diagonal_first',[16,-5]],['diagonal_last',[4,8]]]){
    const draft=map.prepare(board,a,b,{axis,width:'6',copper:'3.5'});
    assert.deepEqual(draft.points,[a.data,corner,b.data]);
    const next=padRouteFromMap(draft.next,axis);
    assert.equal(next.id,'pcb.route_pads');assert.equal(next.args.path,axis);
    assert.equal(next.args.min_foreign_copper_gap_mil,3.5);
  }
  b.data=[17.1234,-5];
  const denied=map.prepare(board,a,b,{axis:'diagonal_first',width:'6'});
  assert.equal(denied.next,undefined);assert.deepEqual(denied.points,[a.data,b.data]);
  assert.match(denied.message,/0\.001 mil/);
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
    v=>{v.route.args.min_outline_gap_mil=10;},v=>{delete v.route.args.expected_revision;},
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
  const {a,v}=sample();
  // A checked route must not be converted back to an unbound map draft.
  assert.equal(padRouteFromMap(v.route,'x'),null);
  delete v.route.args.expected_revision;
  const fromMap=padRouteFromMap(v.route,'x');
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
function chamferExample(){
  const {a,v}=withCopper(2.25);
  v.path=a.path='avoid_45';
  const points=[{x:3,y:8},{x:12.667,y:8},{x:17,y:3.667},{x:17,y:-5}];
  v.draft.orthogonal_points=structuredClone(v.draft.points);
  v.draft.points=points;
  v.route.args.min_outline_gap_mil=0;
  v.route.args.steps=points.slice(1).map(to=>({kind:'track',to}));
  v.draft.steps=points.slice(1).map((end,index)=>{
    const step=structuredClone(v.draft.steps[0]);
    step.index=index;
    step.geometry={start:points[index],end,line_width:6};
    step.route_constraints.requested.min_outline_gap_mil=0;
    step.route_constraints.outline={requested_gap_mil:0,state:'met',outline_id:'edge',nominal_gap_mil:3};
    return step;
  });
  v.next.args.change.end=points[1];
  v.next.args.change.route_constraints.min_outline_gap_mil=0;
  v.planning={method:'bounded_orthogonal_envelopes',state:'ready',reason:null,rounds:1,
    states_examined:11,obstacles:2,drc_run:false};
  return {a,v};
}

test('45° 避障在千分 mil 网格上根据正交顶点重算退距，保留线宽、板边及铜距',()=>{
  const {a,v}=chamferExample();
  const model=workflowResult(id,v,a);
  assert.equal(model.rows.length,3);
  assert.ok(model.facts.some(([k,n])=>k==='45° 削角'&&n==='1 处'));
  assert.deepEqual(padRouteTarget(id,v,a,a,context),v.route);
  for(const f of [r=>delete r.draft.orthogonal_points,r=>r.draft.orthogonal_points[1].y++,
    r=>r.draft.orthogonal_points[0].x+=0.0001,r=>r.draft.points[1].x+=0.001,
    r=>r.draft.steps[1].route_constraints.met=false,r=>r.draft.steps[1].geometry.line_width=3,
    r=>r.draft.steps[1].route_constraints.foreign_copper.state='unverified',
    r=>r.route.args.expected_revision='3'.repeat(64),r=>r.draft.vertices=r.draft.points]){
    const report=structuredClone(v);f(report);
    assert.equal(padRouteTarget(id,report,a,a,context),null,String(f));
  }
  v.state=v.planning.state='planning_unverified';
  v.planning.reason='chamfer_unavailable';
  v.draft=v.next=v.route=v.coverage=null;
  assert.match(workflowResult(id,v,a).warnings[0],/32 段上限.*45°/);
  assert.equal(padRouteTarget(id,v,a,a,context),null);
});

test('在图面选择同层避障只交接端点，不画假定折角，不丢失零间距',()=>{
  const {prepare}=require('./map_links.js');
  const pad={kind:'pad',shape:'point',basis:'native_component_pad_center',owner_id:'P',net:'N',layer:1};
  const start={...pad,id:'P1',number:'1',data:[0,0]},end={...pad,id:'P2',number:'2',data:[12,20]};
  const board={view:'canvas',editor,document:{kind:'pcb',id:'B'},items:[{kind:'component',id:'P'},start,end]};
  for(const axis of ['avoid','avoid_45']){
    const options={axis,width:'5',copper:'0'};
    const draft=prepare(board,start,end,options);
    assert.deepEqual(draft.points,[start.data,end.data]);
    assert.equal(draft.next.id,'pcb.route_pads');
    assert.equal(draft.next.args.path,axis);
    assert.equal(draft.next.args[gapKey],0);
    assert.equal(draft.next.args.multilayer,undefined);
    assert.equal(draft.next.args.steps,undefined);
    assert.equal(prepare(board,start,end,{...options,copper:''}).next,undefined);
    end.layer=2;
    assert.equal(prepare(board,start,end,options).next,undefined);
    end.layer=1;
  }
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
    state:'partial',summary:{requested:2,candidates:1,existing_paths:0,unresolved:1},items:[
      {...pair,state:'candidate',index:0,reason:null,prior_indices:[],prior_segments:0,prior_vias:0,draft,route,planning},
      {...other,state:'planning_unverified',reason:'endpoint_not_corroborated',index:1,prior_indices:[0],prior_segments:2,prior_vias:0,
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
  assert.match(workflowResult(id,missing,a).rows[1][3][1],/未找到板框.*pcb\.inspect/);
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

function layeredSample(){
  const {a,v}=withCopper(5),cfg={signal_layers:[1,2],end_layer:2,via_diameter_mil:10,via_hole_diameter_mil:5,max_vias:2};
  v.path=a.path='avoid_layers';a.multilayer=cfg;v.multilayer={...cfg};
  v.route.args.min_outline_gap_mil=0;
  v.planning={method:'bounded_multilayer_orthogonal',state:'ready',reason:null,round_limit:3,
    state_limit:20000,outline_edge_test_limit:500000,rounds:1,states_examined:19,outline_edge_tests:90,
    obstacles:2,unknown_envelopes:0,vias_used:1,drc_run:false};
  const [start,at,end]=v.draft.points;
  const [first,last]=v.draft.steps;
  const via={...last,index:1,kind:'add_via',from_layer:1,to_layer:2,geometry:{at,diameter:10,hole_diameter:5}};
  Object.assign(last,{index:2,from_layer:2,to_layer:2});
  v.draft.steps=[first,via,last];v.draft.points=[start,at,at,end];
  v.draft.vertices=v.draft.points.map((p,i)=>({...p,layer:i<2?1:2}));
  v.route.args.steps.splice(1,0,{kind:'via',to_layer:2,diameter:10,hole_diameter:5});
  Object.assign(v.endpoints.end_pad,{observed_layer:2,requested_layer:2});
  for(const s of v.draft.steps){
    const e=s.route_constraints;
    Object.assign(e.requested,{min_outline_gap_mil:0});
    e.requested.end_pad.layer=2;
    e.end_pad=v.endpoints.end_pad;
    e.outline={requested_gap_mil:0,state:'met',outline_id:'edge',nominal_gap_mil:3};
  }
  return {a,v};
}

test('跨层草稿逐步显示过孔并重建只读手动路径；断裂、层或孔径不符均不能交接',()=>{
  const {a,v}=layeredSample();
  const m=workflowResult(id,v,a);
  assert.ok(m?.rows[1][1].includes('贯穿过孔 · 1 → 2'));
  assert.ok(m.facts.some(([key,n])=>key==='采用贯穿孔'&&n===1));
  assert.deepEqual(padRouteTarget(id,v,a,a,context),v.route);
  for(const mutate of [
    r=>r.draft.vertices[2].y++,r=>r.draft.points[2]={x:0,y:0},
    r=>r.planning.vias_used++,r=>r.route.args.steps[1].hole_diameter++,
    r=>r.multilayer.signal_layers=[1,15],r=>r.endpoints.end_pad.observed_layer=1,
    r=>r.draft.steps[1].to_layer=1,r=>r.draft.steps[1].route_constraints.foreign_copper.state='unverified'
  ]){
    const copy=structuredClone(v);mutate(copy);
    assert.equal(padRouteTarget(id,copy,a,a,context),null);
  }
  Object.assign(v,{state:'planning_unverified',route:null,next:null,draft:null,coverage:null});
  Object.assign(v.planning,{state:v.state,reason:'through_span_unverified',vias_used:null});
  assert.match(workflowResult(id,v,a).warnings.join(' '),/贯穿孔经过的层叠未核实/);
  assert.equal(padRouteTarget(id,v,a,a,context),null);
});

test('多网候选分别计算同层线和全层孔；保留换层位置和每步的最低证据数',()=>{
  const {groupRoutes}=require('./pcb_steps.js'),group='pcb.route_group';
  const {a,v}=makeGroup(),{a:single,v:layered}=layeredSample();
  const row=v.items[0],d=row.draft;
  a.pairs[0].multilayer=single.multilayer;row.multilayer=structuredClone(single.multilayer);
  row.planning={...layered.planning,state:'candidate'};
  d.vertices=layered.draft.vertices;d.points=layered.draft.points;
  d.steps=layered.draft.steps.map(s=>({...structuredClone(d.steps[0]),
    kind:s.kind==='add_via'?'via':'track',from_layer:s.from_layer,to_layer:s.to_layer}));
  row.route.args.steps=layered.route.args.steps;
  const later=v.items[1];
  later.prior_segments=1;later.prior_vias=1;
  let m=workflowResult(group,v,a);
  assert.match(m.rows[0][3].join(' '),/步骤 2.*1 → 2/);
  assert.match(m.rows[1][2].join(' '),/1 段.*1 个贯穿孔/);
  assert.deepEqual(groupRoutes(group,v,a,a,context),[{index:0,route:row.route}]);
  // A subsequent request which permits drilling also considers foreign
  // segments on other layers, even if those layers are not selected for tracks.
  const cfg={...single.multilayer,end_layer:1,signal_layers:[1,15]};
  a.pairs[1].multilayer=cfg;later.multilayer=cfg;later.prior_segments=2;
  m=workflowResult(group,v,a);
  assert.match(m.rows[1][2].join(' '),/2 段.*1 个贯穿孔/);
  for(const mutate of [copy=>copy.items[1].prior_vias=0,copy=>copy.items[1].prior_segments=1,
    copy=>copy.items[0].draft.steps[1].to_layer=1,copy=>copy.items[0].route.args.steps[1].diameter++]){
    const copy=structuredClone(v);mutate(copy);
    assert.deepEqual(groupRoutes(group,copy,a,a,context),[]);
  }
});

test('图面可以选两面同网器件焊盘，进入未执行的表单，工艺参数由用户填写',()=>{
  const {prepare}=require('./map_links.js');
  const pad={kind:'pad',shape:'point',basis:'native_component_pad_center',owner_id:'P',net:'N',layer:1};
  const start={...pad,id:'P1',number:'1',data:[0,0]},end={...pad,id:'P2',number:'2',data:[12,0],layer:2};
  const board={view:'canvas',editor,document:{kind:'pcb',id:'B'},items:[{kind:'component',id:'P'},start,end]};
  const config={axis:'avoid_layers',width:'5',copper:'0'};
  const proposed=prepare(board,start,end,config);
  assert.equal(proposed.next.id,id);
  assert.deepEqual(proposed.next.args.multilayer,{end_layer:2});
  assert.deepEqual(proposed.next.args.start_pad,{component_id:'P',pad_id:'P1'});
  assert.equal(proposed.next.args[gapKey],0);
  assert.equal(proposed.next.args.steps,undefined);
  assert.equal(prepare(board,start,end,{...config,axis:'direct'}).next,undefined);
  assert.equal(prepare(board,start,end,{...config,copper:''}).next,undefined);
  end.net='OTHER';assert.equal(prepare(board,start,end,config).next,undefined);
  end.net='N';delete end.owner_id;end.basis='source_matched_board_pad_center';
  assert.equal(prepare(board,start,end,config).next,undefined);
});

test('焊盘和组候选进入单线路由必须与同一来源修订一致，写后回原表单而非沿用虚拟占用',()=>{
  const {bind,matches,sourceForm}=require('./route_pair.js');
  for(const [name,{a,v},index] of [[id,sample(),null],['pcb.route_group',makeGroup(),0]]){
    const b=bind(name,v,a,a,context,index);
    assert.ok(b);
    const observed={workflow:'route',revision:v.revision,tab:v.tab,editor:v.editor,pcb:v.pcb,
      applied:false,saved:false,electrical_verified:false};
    assert.ok(matches(b,context,b.args,observed));
    for(const [scope,args,response] of [[context,b.args,{...observed,revision:'8'.repeat(64)}],
      [context,b.args,{...observed,tab:'other'}],[{...context,page_id:'page'},b.args,observed],
      [context,{...b.args,line_width:99},observed]])assert.equal(matches(b,scope,args,response),false);
    assert.deepEqual(sourceForm(b,context,{...b.args,expected_revision:'c'.repeat(64),completed_ids:['actual-line']}),{id:name,args:a});
    assert.equal(sourceForm(b,{...context,window_id:'9'.repeat(64)}),null);
    assert.equal(bind(name,v,a,a,{...context,pcb_id:''},index),null);
    assert.equal(bind(name,v,a,a,{...context,project_id:''},index),null);
    assert.equal(bind(name,v,a,{...a,project:'another'},context,index),null);
  }
});

// Simulate the single-route observation, preview and matching verified receipt.
// No source form manufactures the completed ID or the post-write revision.
function finishRouteStep(binding,after,tab=binding.tab){
  const controls=require('./pcb_steps.js'),args=binding.args,ids=args.completed_ids??[];
  const sampleRow=(args[gapKey]==null?sample():withCopper(args[gapKey])).v.draft.steps[0];
  const e=sampleRow.route_constraints;
  if(args.min_outline_gap_mil!=null){
    e.requested.min_outline_gap_mil=args.min_outline_gap_mil;
    e.outline={state:'met',requested_gap_mil:args.min_outline_gap_mil,outline_id:'edge',nominal_gap_mil:4};
  }
  let at=args.start;
  const steps=args.steps.map((s,i)=>{
    const row={...sampleRow,index:i,bound_id:ids[i]??null,status:ids[i]?'bound':'pending',
      geometry:{start:at,end:s.to,line_width:args.line_width}};
    at=s.to;return row;
  });
  const i=ids.length,change={kind:'add_track',net:args.net,layer:args.layer,...steps[i].geometry,route_guard:true,route_constraints:e.requested};
  const request={...editor,pcb_id:'B',expected_revision:binding.revision,save:false,change};
  const obs={workflow:'route',state:'ready',editor,pcb:{id:'B'},tab,revision:binding.revision,units:{position:'mil',rotation:'degree'},
    coverage:{explicit_prefix:i,manufacturing_clearance_checked:false},applied:false,saved:false,electrical_verified:false,steps,
    next:{id:'pcb.preview',index:i,args:request}};
  const target=controls.target('pcb.route',obs,args,args,context);
  assert.ok(target);
  const plan_id='1090-'+rev;
  const preview={editor,request,route_constraints:e,revision:binding.revision,applied:false,expires_unix:1090,plan_id};
  const next={id:'pcb.apply',args:{request,plan_id}},step=controls.apply(target,context,preview,next,1000);
  assert.ok(step);
  const receipt={state:'verified',verified:true,accepted:true,applied:true,saved:false,phase:'complete',plan_id,pcb_id:'B',
    primitive_id:'line-'+i,operation:'add_track',before_revision:binding.revision,after_revision:after,
    source_delta:{initialized_unassigned_net:false,removed_unused_unassigned_net:false,sequential_tickets:true}};
  assert.equal(controls.resume(step,next.args,{...receipt,state:'unknown',verified:false}),null);
  return controls.resume(step,next.args,receipt);
}

test('已确认的单段回执可续接同一焊盘路线或同一组的已选路线，每步重新读板，也可随时回原清单',()=>{
  const {bind,continueRoute,matches,sourceForm}=require('./route_pair.js');
  const pad=sample(),group=makeGroup(),item=group.v.items[0];
  const [start,,end]=item.draft.points;
  item.draft.points=[start,{x:10,y:start.y},{x:10,y:end.y},end];
  item.draft.steps.push(structuredClone(item.draft.steps[0]));
  item.route.args.steps=item.draft.points.slice(1).map(to=>({kind:'track',to}));
  group.v.items[1].prior_segments=3;
  for(const [name,{a,v},index] of [[id,pad,null],['pcb.route_group',group,0]]){
    const first=bind(name,v,a,a,context,index);
    assert.ok(first);
    const length=first.args.steps.length;
    let binding=first;
    for(let i=0;i<length;i++){
      const after=['c','d','e'][i].repeat(64);
      const confirmed=finishRouteStep(binding,after);
      const ids=Array.from({length:i+1},(_,j)=>'line-'+j);
      assert.deepEqual(confirmed.completed_ids,ids);
      assert.equal(continueRoute(binding,context,structuredClone(confirmed)),null);
      assert.equal(continueRoute(binding,{...context,pcb_id:'other'},confirmed),null);
      if(i===0){
        assert.equal(continueRoute(binding,context,finishRouteStep(binding,after,'different-tab')),null);
        confirmed.completed_ids[i]='wrong';
        assert.equal(continueRoute(binding,context,confirmed),null);
        confirmed.completed_ids[i]=ids[i];
      }
      const handoff=continueRoute(binding,context,confirmed);
      assert.deepEqual(sourceForm(binding,context,confirmed),{id:name,args:a});
      if(i+1===length){assert.equal(handoff,null);break;}
      assert.deepEqual(handoff.args,{...first.args,completed_ids:ids,expected_revision:after});
      assert.equal(handoff.id,'pcb.route');
      binding=handoff.routeSource;
      const observation={workflow:'route',revision:after,editor,pcb:{id:'B'},tab:v.tab,applied:false,saved:false,electrical_verified:false};
      assert.ok(matches(binding,context,handoff.args,observation));
      assert.equal(matches(binding,context,handoff.args,{...observation,revision:rev}),false);
      assert.deepEqual(sourceForm(binding,context),{id:name,args:a});
    }
  }
});

function observed(pair){
  const cfg=pair.multilayer;
  const vertices=[{x:0,y:0},{x:-3.125,y:7.5},{x:3,y:7.5}];
  const existing_path={net:pair.net,layer:pair.layer,outline_id:'edge',segment_count:2,
    start_pad:{...pair.start_pad,number:'01',at:{...vertices[0]}},
    end_pad:{...pair.end_pad,number:'2',at:{...vertices[2]}},
    segment_ids:[pair.net+'-line-1',pair.net+'-line-2'],vertices,clearance_verified:false,electrical_verified:false};
  const state='existing_path_observed';
  const planning={state,method:cfg?'bounded_multilayer_orthogonal':'bounded_orthogonal_envelopes',
    rounds:0,states_examined:0,outline_edge_tests:8,obstacles:0,unknown_envelopes:0,reason:null,drc_run:false,
    ...(cfg?{state_limit:20000,round_limit:3,outline_edge_test_limit:500000,vias_used:null}:
      {state_limit:6200,round_limit:3,outline_edge_test_limit:320000})};
  return {planning,state,existing_path,draft:null,route:null};
}
function observedSample(multi=false){
  const {a,v}=withCopper(5);
  v.path=a.path=multi?'avoid_layers':'avoid';
  if(multi){
    a.multilayer={signal_layers:[1,2],end_layer:1,via_diameter_mil:10,via_hole_diameter_mil:5,max_vias:2};
    v.multilayer={...a.multilayer};
  }
  const r=observed(a);
  Object.assign(v,r,{next:null,coverage:null,endpoints:structuredClone({
    start_pad:r.existing_path.start_pad,end_pad:r.existing_path.end_pad})});
  return {a,v};
}

test('同网已有斜线按原 ID 和原始负坐标显示，零搜索且不能带入候选',()=>{
  for(const multi of [false,true]){
    const {a,v}=observedSample(multi),m=workflowResult(id,v,a);
    assert.match(m.title,/仅观察到已有路径/);
    assert.deepEqual(m.rows,[[['1 · N-line-1'],['0, 0'],['-3.125, 7.5']],[['2 · N-line-2'],['-3.125, 7.5'],['3, 7.5']]]);
    assert.match(JSON.stringify(m.facts),/Ua.*01.*Jb/);
    assert.match(m.warnings.join(''),/电气.*DRC/);
    assert.equal(padRouteTarget(id,v,a,a,context),null);
    if(multi){
      for(const mutate of [o=>o.planning.vias_used=0,o=>o.multilayer.end_layer=2]){
        const copy=structuredClone(v);mutate(copy);
        assert.equal(workflowResult(id,copy,a),null);
      }
      a.multilayer.end_layer=v.multilayer.end_layer=2;
      assert.equal(workflowResult(id,v,a),null);
    }
  }
});

test('existing copper requires consistent endpoints, exact native evidence and no contradictory candidate handoff',()=>{
  const {a,v}=observedSample();
  for(const mutate of [
    (p,o)=>o.state='ready',(p,o)=>o.next={},(p,o)=>o.draft={},(p,o)=>o.route={},
    (p,o)=>o.planning.states_examined=1,(p,o)=>o.planning.rounds=1,(p,o)=>o.planning.outline_edge_tests=5,
    (p,o)=>o.planning.reason='state_budget',(p,o)=>o.planning.drc_run=true,(p,o)=>o.saved=true,
    (p,o)=>o.endpoints.start_pad.number='1',(p,o)=>o.endpoints.end_pad.at.y=0,
    p=>p.layer=2,p=>p.net='other',p=>p.segment_count=1,p=>p.segment_ids.pop(),
    p=>p.segment_ids[1]=p.segment_ids[0],p=>p.segment_ids[0]=p.outline_id,p=>p.segment_ids[0]='',
    p=>p.segment_ids[1]='界'.repeat(171),p=>p.segment_ids[0]=p.start_pad.pad_id,
    p=>p.vertices[0].x=1,p=>p.vertices.reverse(),p=>p.vertices[1].x=0.00001,p=>p.vertices[1]=p.vertices[0],
    p=>p.start_pad.pad_id='other',p=>p.end_pad.component_id='U',p=>p.clearance_verified=true,p=>delete p.electrical_verified
  ]){
    const copy=structuredClone(v);
    mutate(copy.existing_path,copy);
    assert.equal(workflowResult(id,copy,a),null,String(mutate));
    assert.equal(padRouteTarget(id,copy,a,a,context),null);
  }
  const ordinary=sample();
  ordinary.v.existing_path=v.existing_path;
  assert.equal(padRouteTarget(id,ordinary.v,ordinary.a,ordinary.a,context),null);
  v.path=a.path='x';
  assert.equal(workflowResult(id,v,a),null);
});

test('一至六十四个实际线段可查，超过上限不能作为路径证据',()=>{
  for(const n of [1,64,65]){
    const {a,v}=observedSample(),p=v.existing_path;
    p.segment_count=n;
    p.segment_ids=Array.from({length:n},(_,i)=>'seg'+i);
    p.vertices=Array.from({length:n+1},(_,x)=>({x,y:0}));
    p.end_pad.at=v.endpoints.end_pad.at={...p.vertices[n]};
    v.planning.outline_edge_tests=n*4;
    const m=workflowResult(id,v,a);
    if(n>64)assert.equal(m,null);
    else assert.equal(m.rows.length,n);
  }
});

test('observed group rows neither reserve nor produce routes, only actual candidates retain their own index',()=>{
  const {groupRoutes}=require('./pcb_steps.js'),group='pcb.route_group';
  const {a,v}=makeGroup();
  const see=i=>Object.assign(v.items[i],observed(a.pairs[i]),{reason:null});
  const actions=()=>groupRoutes(group,v,a,a,context);
  const model=()=>workflowResult(group,v,a);
  see(1);
  Object.assign(v.summary,{existing_paths:1,unresolved:0});
  assert.deepEqual(actions(),[{index:0,route:v.items[0].route}]);
  assert.match(model().rows[1][3].join(' '),/已有路径.*M-line-1.*-3\.125, 7\.5.*M-line-2/);
  assert.match(model().rows[1][2].join(' '),/1 条.*无新增/);
  // An observation first must not add any footprint to the second candidate.
  v.items.reverse();a.pairs.reverse();
  v.items.forEach((r,index)=>Object.assign(r,{index,prior_indices:[],prior_segments:0}));
  assert.deepEqual(actions(),[{index:1,route:v.items[1].route}]);
  for(const mutate of [
    x=>x.items[0].prior_segments++,x=>x.items[1].prior_indices=[0],
    x=>x.items[1].existing_path=x.items[0].existing_path,x=>x.items[0].route=x.items[1].route,
    x=>x.items[0].existing_path.layer=2,x=>x.items[0].reason='unsupported_coordinate_grid',
    x=>x.summary.existing_paths=0,x=>x.summary.unresolved=1,x=>x.state='candidates'
  ]){
    const bad=structuredClone(v);mutate(bad);
    assert.equal(workflowResult(group,bad,a),null,String(mutate));
    assert.deepEqual(groupRoutes(group,bad,a,a,context),[]);
  }
  see(1);
  Object.assign(v.summary,{existing_paths:2,candidates:0});
  v.state='existing_paths_observed';
  assert.deepEqual(actions(),[]);
  assert.deepEqual(model().facts.slice(0,3).map(r=>r[1]),[0,2,0]);
  assert.match(model().warnings.join(''),/电气.*DRC/);
  const second=v.items[1].existing_path;
  second.outline_id='wrong';assert.equal(model(),null);
  second.outline_id='edge';second.segment_ids[0]=v.items[0].existing_path.segment_ids[1];
  assert.equal(model(),null);
});

test('an observed row and an unresolved row are partial, with no new candidate',()=>{
  const {a,v}=makeGroup(),group='pcb.route_group';
  Object.assign(v.items[0],observed(a.pairs[0]));
  Object.assign(v.items[1],{prior_indices:[],prior_segments:0});
  Object.assign(v.summary,{existing_paths:1,candidates:0});
  assert.deepEqual(workflowResult(group,v,a).facts.slice(0,3).map(r=>r[1]),[0,1,1]);
  v.state='unavailable';
  assert.equal(workflowResult(group,v,a),null);
});
