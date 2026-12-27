const {test}=require('node:test');
const assert=require('node:assert/strict');
const {result,target,bind,matches,sourceForm}=require('./route_pair.js');

const id='pcb.route_pair',window_id='a'.repeat(64),revision='b'.repeat(64);
const context={project:'demo',project_id:'p',pcb_id:'b',window_id};
function fixture(){
  const lanes=['P','N'].map((net,i)=>({net,layer:1,line_width:4,start:{x:0,y:i*10},
    start_pad:{component_id:'U',pad_id:'U'+net},end_pad:{component_id:'V',pad_id:'V'+net},
    steps:[{kind:'track',to:{x:30,y:i*10}}]}));
  const args={...context,lanes,min_pair_gap_mil:6,min_foreign_copper_gap_mil:4,
    min_outline_gap_mil:1,max_length_difference_mil:0,parallel_gap_mil:8};
  const pair={met:true,length:{planar_mil:[30,30],difference_mil:0,max_difference_mil:0,margin_mil:0,met:true},
    spacing:{requested_pair_gap_mil:6,required_foreign_gap_mil:4,effective_minimum_mil:6,violations:0,
      compared:1,through_envelope_pairs:0,different_layer_exclusions:0,closest:{steps:[0,0],nominal_gap_mil:6,margin_mil:0},met:true},
    parallel:{maximum_edge_gap_mil:8,same_direction_pairs:1,covered_mil:[30,30]},layers:{start:[1,1],transitions:[[],[]],same_sequence:true}};
  const value={workflow:'route_pair',units:'mil',state:'ready',revision,editor:{...context},pcb:{id:'b'},tab:'t',template:null,
    applied:false,saved:false,electrical_verified:false,drc_run:false,impedance_verified:false,via_barrel_length_included:false,pair,
    lanes:lanes.map((l,index)=>({index,net:l.net,start_pad:l.start_pad,end_pad:l.end_pad,state:'ready',steps:1,
      requested_path:{start:l.start,layer:l.layer,line_width:l.line_width,steps:l.steps},issues:[],bound_prefix:0,all_steps_corroborated:true})),
    next:{id:'pcb.route',lane_index:0,expected_revision:revision,
      args:{...context,...lanes[0],expected_revision:revision,min_foreign_copper_gap_mil:4,min_outline_gap_mil:1}}};
  return structuredClone({args,value});
}
test('explicit and translated template inputs reconstruct the same one-line read form',()=>{
  const {args,value}=fixture();
  assert.match(result(id,value,args).title,/单线复核/);
  assert.deepEqual(target(id,value,args,args,context),value.next);
  args.template={kind:'direct',ends:args.lanes.map(l=>l.steps[0].to)};
  args.lanes.forEach(l=>delete l.steps);value.template='direct';
  assert.deepEqual(target(id,value,args,args,context),value.next);
  assert.equal(target(id,value,args,args,{...context,pcb_id:'other'}),null);
  assert.equal(target(id,value,args,{...args,min_pair_gap_mil:9},context),null);
});
test('disputed layers, bounds, phase or writable targets cannot yield an action',()=>{
  for(const change of [
    v=>v.next.id='pcb.preview',v=>v.next.expected_revision='d'.repeat(64),v=>delete v.next.args.expected_revision,v=>v.next.args.save=true,
    v=>v.next.lane_index=1,v=>v.lanes[0].bound_prefix=1,v=>v.pair.layers.transitions[0].push([1,2]),
    v=>v.pair.spacing.violations=1,v=>v.drc_run=true
  ]){
    const {args,value}=fixture();change(value);
    assert.equal(result(id,value,args),null);
    assert.equal(target(id,value,args,args,context),null);
  }
});
test('显示实板缺框原因并保留只读核对提示',()=>{
  const {args,value:v}=fixture();
  v.state='board_preflight_not_ready';v.next=null;
  const issue={index:0,status:'blocked',reason:'requested_route_constraint_not_met',outline_state:'unverified',
    outline_reason:'single_outline_unverified',outline_detail:'outline_missing'};
  Object.assign(v.lanes[0],{all_steps_corroborated:false,state:'blocked',issues:[issue]});
  assert.match(JSON.stringify(result(id,v,args).rows[0]),/未找到板框.*pcb\.inspect/);
  assert.equal(target(id,v,args,args,context),null);
  delete issue.outline_detail;
  assert.equal(result(id,v,args),null);
});

test('来源绑定同时复核窗口、标签、修订和原参数，只将已核实的单步编号带回正确线路',()=>{
  const {args,value}=fixture(),binding=bind(id,value,args,structuredClone(args),context,0);
  assert.ok(binding&&Object.isFrozen(binding.args.steps));
  assert.equal(bind(id,value,args,args,context,1),null);
  const observed={workflow:'route',revision,tab:'t',editor:value.editor,pcb:value.pcb,applied:false,saved:false,electrical_verified:false};
  assert.ok(matches(binding,context,binding.args,observed));
  for(const changed of [{revision:'c'.repeat(64)},{tab:'else'},{pcb:{id:'other'}},
    {editor:{...value.editor,window_id:'f'.repeat(64)}},{workflow:'route_group'}]){
    assert.equal(matches(binding,context,binding.args,{...observed,...changed}),false);
  }
  assert.equal(matches(binding,{...context,pcb_id:'else'},binding.args),false);
  assert.equal(matches(binding,context,{...binding.args,line_width:10}),false);
  assert.equal(matches(structuredClone(binding),context,binding.args),false);
  assert.equal(sourceForm(binding,context,{...binding.args,completed_ids:['exact']}),null);
  const next=sourceForm(binding,context,{...binding.args,expected_revision:'c'.repeat(64),completed_ids:['exact']});
  assert.equal(next.id,id);assert.deepEqual(next.args.lanes[0].completed_ids,['exact']);
  assert.equal(next.args.lanes[1].completed_ids,undefined);
  assert.equal(sourceForm(binding,context,{...binding.args,net:'N',completed_ids:['exact']}),null);
  assert.equal(sourceForm(binding,context,{...binding.args,completed_ids:['first','second']}),null);
  args.lanes[0].net='changed';
  assert.equal(sourceForm(binding,context).args.lanes[0].net,'P');
});

test('局部 U 型补长只交接按原段、边距和方向重建的五段轨迹',()=>{
  const {args,value:v}=fixture();
  args.lanes[1].steps[0].to.x=46;
  v.lanes[1].requested_path.steps=structuredClone(args.lanes[1].steps);
  const req={lane_index:0,step_index:0,side:'right',end_margin_mil:5,max_offset_mil:10};
  args.length_tuning=req;
  const replacement=[[5,0],[5,-8],[25,-8],[25,0],[30,0]].map(([x,y])=>({kind:'track',to:{x,y}}));
  v.length_tuning={method:'rectangular_u',request:req,state:'candidate',reason:null,before_planar_mil:[30,46],
    before_difference_mil:16,offset_mil:8,added_mil:16,replacement_steps:replacement};
  v.next.args.steps=structuredClone(replacement);
  v.lanes[0].requested_path.steps=structuredClone(replacement);
  v.lanes[0].steps=5;
  v.pair.length.planar_mil=[46,46];
  v.pair.spacing.compared=5;
  Object.assign(v.pair.parallel,{same_direction_pairs:2,covered_mil:[10,10]});
  assert.equal(target(id,v,args,args,context).args.steps.length,5);
  assert.match(JSON.stringify(result(id,v,args).facts),/增加 16 mil/);
  for(const mutate of [r=>r.length_tuning.replacement_steps[1].to.y=8,
    r=>r.length_tuning.before_planar_mil[0]++,r=>r.next.args.steps.pop(),r=>r.length_tuning.offset_mil=9]){
    const copy=structuredClone(v);mutate(copy);assert.equal(target(id,copy,args,args,context),null);
  }
  const blocked=structuredClone(v);
  Object.assign(blocked.length_tuning,{state:'unavailable',reason:'offset_limit',offset_mil:0,added_mil:0,replacement_steps:[]});
  args.length_tuning={...req,max_offset_mil:7};blocked.length_tuning.request=args.length_tuning;
  blocked.lanes[0].steps=1;blocked.lanes[0].requested_path.steps=args.lanes[0].steps;
  Object.assign(blocked.pair.length,{planar_mil:[30,46],met:false,difference_mil:16,margin_mil:-16});
  blocked.pair.met=false;blocked.pair.spacing.compared=1;
  Object.assign(blocked.pair.parallel,{covered_mil:[30,30],same_direction_pairs:1});
  blocked.state='tuning_unavailable';blocked.next=null;
  assert.match(result(id,blocked,args).title,/无法补长/);
  assert.equal(target(id,blocked,args,args,context),null);
});

test('等比示意使用原路径的层、孔和方向，切换显示只影响图形',async()=>{
  const {readFileSync}=require('node:fs'),{createDom,findAll,named}=require('./test_dom.cjs');
  const {root,window}=createDom('document.createElementNS=(_,tag)=>document.createElement(tag);\n'+
    readFileSync(require.resolve('./route_pair.js'),'utf8'),'route-pair-diagram');
  const {args,value:v}=fixture();
  for(const [i,l] of args.lanes.entries()){
    l.steps=[{kind:'track',to:{x:15,y:10*i}},{kind:'via',to_layer:2,diameter:4,hole_diameter:2},
      {kind:'track',to:{x:30,y:10*i}}];
    v.lanes[i].requested_path.steps=structuredClone(l.steps);v.lanes[i].steps=3;
  }
  const net='<script>net</script>';args.lanes[0].net=v.lanes[0].net=v.next.args.net=net;
  v.next.args.steps=structuredClone(args.lanes[0].steps);
  v.pair.layers.transitions=[[[1,2]],[[1,2]]];
  Object.assign(v.pair.spacing,{compared:7,through_envelope_pairs:5,different_layer_exclusions:2});
  v.pair.parallel.same_direction_pairs=2;
  assert.equal(window.routePair.attach(root,v,args),true);
  const nodes=t=>findAll(root,n=>n.localName===t);
  assert.equal(nodes('script').length,0);
  assert.equal(nodes('svg')[0].attributes.get('preserveAspectRatio'),'xMidYMid meet');
  assert.equal(nodes('circle').filter(n=>n.attributes.get('class')==='pairplot-via').length,4);
  assert.match(root.textContent,/贯穿孔 · 顶层 1 → 底层 2/);
  assert.equal(nodes('polyline').length,4);
  const toggle=named(root,'A 实线 · '+net);await toggle.fire();
  assert.equal(toggle.attributes.get('aria-pressed'),'false');
  assert.equal(nodes('g').find(n=>n.attributes.get('class')==='pairplot-lane lane-0').attributes.get('display'),'none');
  const select=nodes('select')[0];select.value='2';await select.fire('change');
  assert.equal(nodes('g').filter(n=>n.attributes.get('opacity')==='0.19').length,2);
  v.lanes[0].requested_path.steps[0].to.x=999;
  assert.equal(window.routePair.attach(root,v,args),false);
  assert.equal(nodes('svg').length,1);
});

test('从双线结果手动读取单线时修订变化，保留原始回包并返回原双线表单',async()=>{
  const {readFileSync}=require('node:fs');
  const {createDom,settle,named,findAll,cls}=require('./test_dom.cjs');
  const browser=`
    const clearTimeout=()=>{}, structuredClone=v=>window.clone(v);
    const create=document.createElement;
    document.createElement=tag=>{
      const node=create(tag),append=node.append.bind(node);
      node.append=(...items)=>append(...items.map(x=>typeof x==='object'?x:document.createTextNode(x)));
      node.prepend=(...items)=>node.replaceChildren(...items,...node.children);
      return node;
    };
  `+['route_pair.js','tools.js'].map(f=>readFileSync(require.resolve('./'+f),'utf8')).join('\n');
  const {root,window}=createDom(browser,'route-pair-handoff');
  const {args,value}=fixture(),calls=[];
  let proposals=0;
  Object.assign(window,{clone:structuredClone,describeTool:()=>'',describeField:()=>null,
    renderResult:()=>false,pcbSteps:{target:()=>{proposals++;return null;}}});
  const ui={context:()=>({...context,page_id:''}),preflight:()=>null,icon:()=>'',notify:()=>{},
    call:async(op,q)=>{
      if(op==='schema')return {id:q.id,description:'',channel:'cli',tool:'eda_read',
        inputSchema:{type:'object',properties:{}}};
      calls.push([op,q.id]);
      return {value:q.id===id?value:{workflow:'route',state:'ready',pcb:value.pcb,editor:value.editor,
        tab:value.tab,revision:'c'.repeat(64),applied:false,saved:false,electrical_verified:false}};
    }};
  window.renderTools(root,ui,{id,args});
  await settle();
  await named(root,'执行读取').fire();
  await named(root,'复核第 1 条 · P').fire();
  await named(root,'执行读取').fire();
  assert.match(root.textContent,/请返回来源重新试排/);
  assert.match(root.textContent,/查看本次原始结果/);
  assert.equal(proposals,0);
  assert.equal(findAll(root,n=>n.localName==='button'&&n.textContent==='带入本步预览').length,0);
  await named(root,'返回来源重新试排').fire();
  assert.deepEqual(JSON.parse(cls(root,'tool-json').value),args);
  assert.deepEqual(calls,[['read',id],['read','pcb.route']]);
});
