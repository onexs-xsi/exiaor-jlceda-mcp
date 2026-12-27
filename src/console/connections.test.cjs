'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named}=require('./test_dom.cjs');
const {result,target,matches,bind,resume,original}=require('./connections.js');
const editor={project:'Example',project_id:'p',window_id:'a'.repeat(64)}, revision='b'.repeat(64);
const scope={...editor,page_id:'sheet'}, ctx={...scope,pcb_id:''};
const body=readFileSync(require.resolve('./connections.js'),'utf8');
const leg=(component,number)=>({component_id:component,pin_id:'local',number});
const links=[
  {net:'N1',from:leg('A','01'),to:leg('B','2')},
  {net:'N2',from:leg('C','3'),to:leg('D','4'),first_axis:'y'},
  {net:'N3',from:leg('E','a'),to:leg('F','b'),via:[[5,10],[5,15]]}
];
const paths=[[[0,0],[10,0]],[[20,0],[20,5],[30,5]],[[0,10],[5,10],[5,15],[10,15]]];
function oneStep(c,index,points,bound_id) {
  const ends=[c.from,c.to],terminals=ends.map((t,i)=>({...t,no_connect:false,point:i?points.at(-1):points[0]}));
  return {index,bound_id,status:bound_id?'bound':'pending',reason:null,net:c.net,
    before:{terminals,wire:{kind:'add_wire',points,net:c.net,
      pins:ends.map(({component_id,pin_id})=>({component_id,pin_id}))}}};
}
function observe(n=1){
  const completed_ids=['wA','wB','wC'].slice(0,n);
  const args={...scope,connections:links,completed_ids};
  const steps=links.map((c,i)=>oneStep(c,i,paths[i],completed_ids[i]??null));
  const v={workflow:'connections',editor,page:{id:'sheet'},tab_id:'tab',revision,position_unit:'10 mil',
    steps,state:n===links.length?'complete':'ready',applied:false,saved:false,
    coverage:{requested_connections:3,resolved_paths:3,unresolved_connections:0,
      evaluated_path_pairs:3,parent_schematic_pages:1},
    next:n===links.length?null:{id:'schematic.preview',index:n,args:{
      ...scope,save:false,expected_revision:revision,change:{kind:'drawing',edit:{kind:'connect_pins',...links[n]}}
    }}};
  return structuredClone({args,v});
}

test('the next editable preview binds exact pin spelling, completed IDs, layer scope and the page revision',()=>{
  for(const i of [0,1,2]){
    const {v,args}=observe(i);
    const model=result(args,v);
    assert.equal(model.rows.length,3);
    assert.match(model.rows[0][1][0],/01/);
    assert.match(model.rows[1][2][0],/\(20, 5\)/);
    assert.equal(model.facts[0][1],i);
    const step=target(args,v,args,ctx);
    assert.equal(step.kind,'connect_pins');
    assert.equal(step.index,i);
    assert.equal(step.id,'schematic.preview');
    assert.deepEqual(step.args,v.next.args);
    assert.equal(step.args.expected_revision,v.revision);
    assert.equal(step.args.save,false);
    assert.ok(matches(step,v.next.args,v.steps[i].before));
    v.steps[i].before.terminals[0].number='edited';
    assert.equal(matches(step,v.next.args,v.steps[i].before),false);
    v.next.args.save=true;
    assert.equal(matches(step,v.next.args),false);
    assert.equal(step.args.save,false);
  }
  const {args,v}=observe(3);
  assert.match(result(args,v).title,/符合/);
  assert.equal(target(args,v,args,ctx),null);
});

test('measured half-grid pins keep exact projected paths while manual bends stay integer-only',async()=>{
  const ui=pinUi();
  for(const x of [10.25,2147483647.5,-2147483648.5,NaN,Infinity,null,'10.5',true]){
    ui.show('A',x);
    assert.equal(ui.root.children.length,0);
  }
  ui.show('A',-1.5);await named(ui.root,'记作起点').fire();
  ui.show('B',698.5,{y:5.5});await named(ui.root,'接到此脚').fire();
  assert.equal(ui.calls[0].args.connections[0].first_axis,'x');
  const {args,v}=observe();
  v.steps[1]=oneStep(args.connections[1],1,[[20.5,-0.5],[20.5,5.5],[30,5.5]],null);
  const draft=target(args,v,args,ctx);
  assert.ok(matches(draft,v.next.args,v.steps[1].before));
  assert.match(result(args,v).rows[1][2][0],/\(20\.5, 5\.5\)/);
  v.steps[1].before.wire.points[1][0]=20;
  assert.equal(target(args,v,args,ctx),null);
  for(const x of [20.25,2147483647.5,-2147483648.5,null,'20.5']){
    v.steps[1]=oneStep(args.connections[1],1,[[x,0],[x,5],[30,5]],null);
    assert.equal(target(args,v,args,ctx),null);
  }
  const manual=observe(2);
  const c=manual.args.connections[2];
  c.via=[[5.5,10],[5.5,15]];
  manual.v.next.args.change.edit.via=c.via;
  manual.v.steps[2]=oneStep(c,2,[[0,10],...c.via,[10,15]],null);
  assert.equal(target(manual.args,manual.v,manual.args,ctx),null);
});

test('unknown, stale, substituted and reordered requests cannot authorize a preview handoff',()=>{
  for(const mutate of [
    (q,v)=>q.connections[0].from.number='1',
    (q,v)=>q.connections[0].from.pin_id='other',
    (q,v)=>delete q.connections[2].to.pin_id,
    (q,v)=>q.connections[1].first_axis='x',
    (q,v)=>q.connections[2].via[0][0]++,
    (q,v)=>q.connections[2].net='n2',
    (q,v)=>q.completed_ids=['other'],
    (q,v)=>v.steps[0].status='pending',
    (q,v)=>v.steps[2].bound_id='undeclared',
    (q,v)=>v.steps[1].before.wire.points[1][1]++,
    (q,v)=>v.steps[1].before.terminals[1].no_connect=true,
    (q,v)=>v.steps[0].before.terminals[1].number='3',
    (q,v)=>v.steps[1].before.wire.pins.reverse(),
    (q,v)=>v.steps[0].before.wire.pins[0].component_id='D',
    (q,v)=>v.steps[1].before.terminals.reverse(),
    (q,v)=>v.coverage.parent_schematic_pages=2,
    (q,v)=>v.coverage.evaluated_path_pairs=0,
    (q,v)=>v.steps[1].index='1',
    (q,v)=>v.steps.reverse(),
    (q,v)=>v.editor.window_id='c'.repeat(64),
    (q,v)=>v.page.id='other',
    (q,v)=>v.tab_id='',
    (q,v)=>v.next.index++,
    (q,v)=>v.next.id='schematic.apply',
    (q,v)=>v.next.args.expected_revision='c'.repeat(64),
    (q,v)=>v.next.args.save=true,
    (q,v)=>v.next.args.change.edit.to.number=7,
    (q,v)=>v.next.args.change.edit.from.pin_id='dangling',
    (q,v)=>v.next.args.change.edit.from={...q.connections[2].from},
    (q,v)=>v.next.args.page_id='different',
    (q,v)=>v.next.args.window_id='d'.repeat(64),
    (q,v)=>v.next.args.plan_id='plan',
    (q,v)=>v.applied=true,
    (q,v)=>v.saved=true
  ]){
    const {args,v}=observe();
    mutate(args,v);
    assert.equal(target(args,v,args,ctx),null,String(mutate));
  }
  const {args,v}=observe();
  for(const delta of [{pcb_id:'board'},{page_id:'other'},{project:'different'},{project_id:'Q'},{window_id:'c'.repeat(64)}])
    assert.equal(target(args,v,args,{...ctx,...delta}),null);
  assert.equal(target(args,v,{...args,completed_ids:[]},ctx),null);
  assert.equal(target(args,v,args,null),null);
});

test('a non-ready inventory preserves reasons and zero-based, symmetric geometry contacts',()=>{
  const {args,v}=observe(0);
  v.steps[1]=oneStep(args.connections[1],1,[[6,-3],[6,5],[30,5]],null);
  for(const i of [0,1])Object.assign(v.steps[i],{reason:'requested_paths_touch',status:'blocked',conflicts_with:[1-i]});
  v.state='blocked';v.next=null;
  const m=result(args,v);
  assert.ok(m.warnings.length);
  assert.match(m.rows[1][3].join(' '),/索引 0/);
  assert.equal(target(args,v,args,ctx),null);
  for(const peers of [[],[1],[0,0],[0,2],[100],['0'],null]){
    v.steps[1].conflicts_with=peers;
    assert.equal(result(args,v),null);
  }
  const missing=observe(0),s=missing.v.steps[1];
  delete s.before;
  s.status='blocked';s.reason='pin_or_path_unverified';
  Object.assign(missing.v,{state:'blocked',next:null});
  Object.assign(missing.v.coverage,{resolved_paths:2,unresolved_connections:1,evaluated_path_pairs:1});
  assert.match(result(missing.args,missing.v).rows[1][2][0],/未解析/);
  s.reason='unknown';
  assert.equal(result(missing.args,missing.v),null);
});

test('only the exact live preview and verified readback append one wire to the observed prefix',()=>{
  const {args,v}=observe(), draft=target(args,v,args,ctx);
  const preview={editor,page:v.page,revision,applied:false,request:v.next.args,before:v.steps[1].before,
    plan_id:'1999999999-'+revision,expires_unix:1999999999};
  const receipt={plan_id:preview.plan_id,page_id:scope.page_id,state:'verified',verified:true,saved:false,
    operation:'connect_pins',phase:'readback',primitive_id:'wB',before_revision:revision,after_revision:'c'.repeat(64)};
  for(const delta of [{editor:{...editor,window_id:'d'.repeat(64)}},{revision:receipt.after_revision},
    {page:{id:'other'}},{before:v.steps[0].before},{applied:true},{expires_unix:20},{request:{...preview.request,save:true}}])
    assert.equal(bind(draft,{...preview,...delta}),null);
  const plan=bind(draft,preview), submitted=structuredClone(plan);
  assert.deepEqual(original(draft),args);
  for(const delta of [{state:'unknown'},{saved:true},{verified:false},{phase:'after_save'},{code:'partial'},
    {page_id:'other'},{operation:'add_wire'},{plan_id:'another'},{before_revision:receipt.after_revision},
    {after_revision:revision},{after_revision:null},{primitive_id:''},{primitive_id:'B'},{primitive_id:'wA'}])
    assert.equal(resume(plan,submitted,{...receipt,...delta}),null);
  assert.equal(resume(plan,{...submitted,plan_id:'changed'},receipt),null);
  assert.equal(resume(submitted,submitted,receipt),null);
  const altered=structuredClone(submitted);
  altered.request.change.edit.from.number='bad';
  assert.equal(resume(plan,altered,receipt),null);
  const snapshot=structuredClone(args);
  args.completed_ids.push('other');
  assert.deepEqual(original(draft),snapshot);
  assert.deepEqual(resume(plan,submitted,receipt),{...snapshot,completed_ids:['wA','wB']});
  assert.deepEqual(original(draft),snapshot);
});
test('choosing a destination opens the same page component form and preserves the selected pin',async()=>{
  const x=pinUi();
  x.show('A',0);
  await named(x.root,'记作起点').fire();
  assert.deepEqual(x.calls,[]);
  await named(x.root,'选择终点器件').fire();
  assert.deepEqual(x.calls,[{id:'schematic.page',args:{...scope,view:'components',include_revision:true}}]);
  assert.equal(x.memo.start.pin.component_id,'A');
});

function pinUi(){
  const {root,window}=createDom(body,'connections.js');
  const memo={},calls=[];
  let current=ctx;
  function show(id,x,patch={}){
    const pin={component_id:id,pin_id:'local',id:'local',number:'01',no_connect:false,x,y:3,...patch};
    const v={editor,page:{id:'sheet'},revision,units:{xy:'10 mil',rotation:'deg'},view:'pins',items:[pin]};
    const args={...scope,component_id:id,view:'pins',include_revision:true};
    root.replaceChildren();
    window.connections.attach(root,v,0,{context:ctx,args,current:()=>current,endpoints:memo,
      open:n=>calls.push(JSON.parse(JSON.stringify(n)))});
    return v;
  }
  return {root,show,calls,memo,change:scope=>{current=scope;}};
}
test('two explicit pin gestures seed the read-only form with placement-local IDs, including leading zeroes',async()=>{
  const x=pinUi();
  x.show('A',0);await named(x.root,'记作起点').fire();
  x.show('B',7);
  assert.deepEqual(x.calls,[]);
  const button=named(x.root,'接到此脚');
  await button.fire();
  assert.equal(x.calls.length,1);
  assert.equal(x.calls[0].id,'schematic.connections');
  assert.equal(x.calls[0].pin_revision,revision);
  assert.deepEqual(x.calls[0].args,{...scope,completed_ids:[],
    connections:[{from:leg('A','01'),to:leg('B','01'),net:''}]});
  assert.equal(x.memo.start,null);
  await button.fire();
  assert.equal(x.calls.length,1);
});
test('re-read required after a different tab target, a fresh revision, changed inputs or ambiguous pin identity',async()=>{
  for(const drift of [x=>x.change(null),x=>x.change({...ctx,page_id:'another'}),
    (x,v)=>v.revision='e'.repeat(64),(x,v)=>v.items[0].number='1',
    (x,v)=>v.items[0].no_connect=true,(x,v)=>v.items[0].pin_id='other',
    (x,v)=>v.items.push({...v.items[0],id:'duplicate'})]){
    const x=pinUi();
    x.show('A',0);await named(x.root,'记作起点').fire();
    const v=x.show('B',4);
    drift(x,v);
    await named(x.root,'接到此脚').fire();
    assert.deepEqual(x.calls,[]);
  }
});
