const {test}=require('node:test');
const assert=require('node:assert/strict');
const map=require('./map_model.js');
const board=require('./board_compare.js');
const route=require('./pcb_steps.js');
const editor={project:'Demo',project_id:'P',window_id:'1'.repeat(64)};
const revision='2'.repeat(64);

test('geometry links a pad to its unique parent and keeps image bytes out of copyable metadata',()=>{
  const args={...editor,document_id:'D',view:'canvas'};
  const parent={kind:'component',shape:'box',bounds:[20,10,40,30],data:[20,10,40,30],id:'part',unique_id:true};
  const pad={kind:'pad',id:'pad',unique_id:false,shape:'point',owner_id:'part',data:[33,15],bounds:[33,15,33,15]};
  const doc={id:'D',name:'Main',tab_id:'tab',kind:'pcb'};
  const v={editor,document:doc,units:'mil',source_stable:true,snapshot_id:revision,view:'canvas',
    items:[parent,pad],extent:parent.bounds,total:2,counts:{component:1,pad:1},coverage:[{family:'pads',state:'observed'}]};
  assert.ok(map.observe(v,args));
  assert.equal(map.observe(v,{...args,window_id:'a'.repeat(64)}),null);
  assert.deepEqual(map.action(pad,v).args.change.ids,['part']);
  assert.equal(map.action(pad,{...v,items:[pad]}),null);
  const png={editor,document:doc,source_stable:true,rendered_geometry_verified:false,captured_at:'2026-01-01T01:01:00Z',
    width_px:1,height_px:1,bytes:68,sha256:revision,mime_type:'image/png',
    png_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNo+A8AAgIBgG5WixMAAAAASUVORK5CYII='};
  const snapshot=map.viewport(png,args);
  assert.equal(snapshot.url,'data:image/png;base64,'+png.png_base64);
  assert.equal(Object.hasOwn(snapshot.info,'png_base64'),false);
  assert.equal(map.viewport({...png,source_stable:false},args),null);
  assert.equal(map.viewport(png,{...args,mode:"geometry"}),null);
  assert.equal(map.viewport({...png,mode:"geometry"},args),null);
});

test('board comparison handoff expires and never crosses windows or boards',()=>{
  const target={...editor,board_id:'Main',page_id:'page',schematic_id:'S'};
  const capture_id='net-500-'+revision;
  assert.equal(board.remember({...target,editor,revision,capture_id,captured_at:500,expires_at:1400,
      coverage:{parts:10,terminal_observations:17,omitted_unscoped_parts:1}},target,510),true);
  assert.equal(board.lookup(editor,'Main',1399),capture_id);
  assert.equal(board.lookup(editor,'Main',1400),null);
  assert.equal(board.lookup({...editor,window_id:revision},'Main',511),null);
  assert.equal(board.lookup(editor,'Other',511),null);
});

test('a constrained route carries one reviewed step, requires its full evidence and resumes once bound',()=>{
  const start={x:25,y:15},end={x:75,y:15},target={...editor,pcb_id:'D'};
  const a={...target,net:'VCC',start,layer:1,line_width:6,start_pad:{pad_id:'pad',component_id:'P1'},
    min_outline_gap_mil:4,steps:[{kind:'track',to:end}]};
  const requested={start_pad:{...a.start_pad,at:start,layer:1},min_outline_gap_mil:4};
  const constraints={requested,met:true,start_pad:{...a.start_pad,state:'met',candidate_count:1,requested_at:start,
    observed_at:start,requested_layer:1,observed_layer:1,requested_net:'VCC',observed_net:'VCC'},
    outline:{requested_gap_mil:4,state:'met',outline_id:'edge',nominal_gap_mil:8}};
  const geometry={start,end,line_width:6},args={...target,save:false,expected_revision:revision,change:{
    kind:'add_track',layer:1,net:'VCC',...geometry,route_guard:true,route_constraints:requested}};
  const v={editor,pcb:{id:'D'},tab:'T',workflow:'route',state:'ready',applied:false,saved:false,
    revision,electrical_verified:false,units:{position:'mil',rotation:'degree'},
    coverage:{explicit_prefix:0,manufacturing_clearance_checked:false},
    steps:[{index:0,kind:'add_track',status:'pending',from_layer:1,to_layer:1,net:'VCC',geometry,
      bound_id:null,matching_ids:[],relations:[],relation_count:0,route_constraints:constraints}],
    next:{id:'pcb.preview',index:0,args}};
  const step=route.target('pcb.route',v,a,a,target);
  assert.ok(step);
  const omitted={...a};delete omitted.window_id;
  assert.deepEqual(route.target('pcb.route',v,omitted,omitted,target).args,args);
  const stale={...a,expected_revision:'4'.repeat(64)};
  assert.equal(route.target('pcb.route',v,stale,stale,target),null);
  const plan_id='1090-'+revision,preview={request:args,plan_id,editor,revision,expires_unix:1090,applied:false};
  const reviewed=route.apply(step,target,preview,{id:'pcb.apply',args:{request:args,plan_id}},1000);
  assert.ok(reviewed);
  const value={state:'verified',verified:true,phase:'complete',accepted:true,applied:true,saved:false,plan_id,
    pcb_id:'D',primitive_id:'track',operation:'add_track',before_revision:revision,after_revision:'3'.repeat(64),
    source_delta:{initialized_unassigned_net:false,removed_unused_unassigned_net:false,sequential_tickets:true}};
  assert.deepEqual(route.resume(reviewed,reviewed.args,value).completed_ids,['track']);
  assert.equal(route.resume(reviewed,reviewed.args,value).expected_revision,undefined);
  const pinned={...a,expected_revision:revision};
  const pinnedStep=route.target('pcb.route',v,pinned,pinned,target);
  const pinnedReview=route.apply(pinnedStep,target,preview,{id:'pcb.apply',args:{request:args,plan_id}},1000);
  assert.equal(route.resume(pinnedReview,pinnedReview.args,value).expected_revision,value.after_revision);
  assert.equal(route.resume(reviewed,reviewed.args,{...value,verified:false}),null);
  const blocked=structuredClone(v);
  blocked.state='blocked';blocked.next=null;
  const row=blocked.steps[0];
  row.status='blocked';row.reason='requested_route_constraint_not_met';row.route_constraints.met=false;
  Object.assign(row.route_constraints.outline,{state:'unverified',outline_id:null,vertex_count:0,nominal_gap_mil:null,
    reason:'single_outline_unverified',detail:'outline_missing'});
  assert.match(JSON.stringify(route.workflowResult('pcb.route',blocked,a).rows),/未找到板框.*pcb\.inspect/);
  assert.equal(route.target('pcb.route',blocked,a,a,target),null);
  constraints.start_pad.observed_net='GND';
  assert.equal(route.target('pcb.route',v,a,a,target),null);
});

test('map accepts exact half-grid schematic pins without embedding projected coordinates in the edit',()=>{
  const links=require('./map_links.js');
  const pin={id:'local',kind:'pin',number:'01',owner_id:'U1',no_connect:false,shape:'point',data:[-1.5,0]};
  const end={...pin,owner_id:'U2',data:[698.5,5.5]};
  const scene={view:'canvas',editor,document:{kind:'page',id:'page'},
    items:[{kind:'component',id:'U1'},{kind:'component',id:'U2'},pin,end]};
  const draft=links.prepare(scene,pin,end,{net:'SIG',axis:'y'});
  assert.deepEqual(draft.points,[[-1.5,0],[-1.5,5.5],[698.5,5.5]]);
  assert.deepEqual(draft.next.args.change.edit,{kind:'connect_pins',net:'SIG',first_axis:'y',
    from:{component_id:'U1',pin_id:'local',number:'01'},to:{component_id:'U2',pin_id:'local',number:'01'}});
  for(const x of [10.25,2147483647.5,-2147483648.5,NaN,Infinity,null,'10.5',true]){
    end.data=[x,5.5];
    assert.equal(links.endpoint(scene,end),null);
  }
});
test('路由过孔的单步预览必须绑定同一对信号层',()=>{
  const at={x:42,y:10},ctx={...editor,pcb_id:'D'};
  const a={...ctx,start:at,layer:1,line_width:4,net:'N',steps:[{kind:'via',to_layer:15,diameter:12,hole_diameter:6}]};
  const geometry={at,diameter:12,hole_diameter:6};
  const change={kind:'add_via',net:'N',...geometry,route_guard:true,route_transition:{from_layer:1,to_layer:15}};
  const v={editor,pcb:{id:'D'},tab:'T',workflow:'route',state:'ready',applied:false,saved:false,revision,electrical_verified:false,
    units:{position:'mil',rotation:'degree'},coverage:{explicit_prefix:0,manufacturing_clearance_checked:false},
    steps:[{index:0,kind:'add_via',status:'pending',from_layer:1,to_layer:15,net:'N',geometry,bound_id:null,matching_ids:[],relations:[],relation_count:0}],
    next:{id:'pcb.preview',index:0,args:{...ctx,save:false,expected_revision:revision,change}}};
  assert.ok(route.target('pcb.route',v,a,a,ctx));
  change.route_transition.to_layer=2;
  assert.equal(route.target('pcb.route',v,a,a,ctx),null);
  delete change.route_transition;
  assert.equal(route.target('pcb.route',v,a,a,ctx),null);
});

test('map handoff keeps leading zeroes and cannot join ambiguous pins or mismatched pads',()=>{
  const links=require('./map_links.js');
  const parent={kind:'component',id:'P1'};
  const pin={id:'A',kind:'pin',number:'01',owner_id:'P1',no_connect:false,shape:'point',data:[0,0]};
  const end={...pin,id:'B',number:'02',data:[50,30]};
  const scene={view:'canvas',editor,document:{kind:'page',id:'page'},items:[parent,pin,end]};
  assert.equal(links.prepare(scene,pin,end,{net:'A'}).next,undefined);
  const request=links.prepare(scene,pin,end,{net:'A',axis:'x'});
  assert.deepEqual(request.points,[[0,0],[50,0],[50,30]]);
  assert.equal(request.next.args.change.edit.from.number,'01');
  assert.equal(request.next.args.save,false);
  scene.items.push({...pin,id:'other'});
  assert.equal(links.endpoint(scene,pin),null);
  const pad={...pin,kind:'pad',basis:'native_component_pad_center',net:'A',layer:1};
  const second={...pad,id:'B',number:'02',data:[35,0]};
  const pcb={...scene,document:{kind:'pcb',id:'D'},items:[parent,pad,second]};
  assert.equal(links.prepare(pcb,pad,second,{width:'6'}).next.args.start_pad.component_id,'P1');
  second.net='B';
  assert.equal(links.prepare(pcb,pad,second,{width:'6'}).next,undefined);
});
