'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { designEvidence } = require('./design_evidence.js');

const plan_id = '12345-' + 'a'.repeat(64);
const preview = { plan_id, expires_unix:12345, applied:false };
const output_dir = '/sample/new';
const output_sha256 = 'b'.repeat(64);
const source_sha256 = 'c'.repeat(64);
function written(v) {
  const {request, expires_unix, ...rest} = v;
  return { result:{...rest, applied:true, verified:true, output_dir, output_sha256, entry:v.entry ?? 'input.eprj3'},
    submitted:{request,plan_id} };
}
function both(id, v) {
  const {result, submitted} = written(v);
  const first = designEvidence('file.' + id + '_preview', v);
  const last = designEvidence('file.' + id, result, submitted);
  assert.equal(first?.range, '尚未写入');
  assert.equal(last?.range, '已读回');
  assert.deepEqual(first.rows, last.rows);
  assert.deepEqual(first.facts, last.facts);
  assert.ok(last.notes.join(' ').includes(output_sha256));
  return last;
}
function corrupt(id, sample, changes) {
  for (const change of changes) {
    const v = structuredClone(sample);
    change(v);
    const {result,submitted} = written(v);
    assert.equal(designEvidence('file.' + id + '_preview',v), null, String(change));
    assert.equal(designEvidence('file.' + id,result,submitted), null, String(change));
  }
}

function design() {
  const request = { project:{output_dir,schematic:'接口板',pages:[
    {title:'接口页',wires:[{start:[320,180],end:[400,180],net:'SIG'}],texts:[]},
    {title:'扩展页',wires:[],texts:[]}]},
    page:'接口页',name:'信号对',designator:'J1',value:'值一',x:260,y:180,rotation:0,mirror:false,body_width:80,body_height:40,pin_length:20,
    terminals:[{number:'01',name:'IN',side:'left',pin_y:0,pad_x:-50,pad_y:0,pad_width:32,pad_height:45},
      {number:'02',name:'OUT',side:'right',pin_y:0,pad_x:50,pad_y:0,pad_width:32,pad_height:45}],
    additional_instances:[{page:'接口页',designator:'J2',value:'值二',x:460,y:180,rotation:0,mirror:false},
      {page:'扩展页',designator:'J3',value:'值三',x:260,y:180,rotation:0,mirror:false}] };
  return {...preview, request, entry:'new.eprj3', board_id:'board',schematic_id:'sch',device_id:'device',
    symbol_id:'symbol',footprint_id:'footprint', units:{sheet:'10 mil',symbol:'10 mil',footprint:'mil',rotation:'deg'},
    pages:[{title:'接口页',document_id:'a',text_ids:[],wires:[{wire_id:'w',line_id:'l',attribute_id:'label'}]},
      {title:'扩展页',document_id:'b',text_ids:[],wires:[]}],
    instances:[{document_id:'a',component_id:'c1',value_attribute_id:'v1',designator:'J1',x:260,y:180,rotation:0,mirror:false},
      {document_id:'a',component_id:'c2',value_attribute_id:'v2',designator:'J2',x:460,y:180,rotation:0,mirror:false},
      {document_id:'b',component_id:'c3',value_attribute_id:'v3',designator:'J3',x:260,y:180,rotation:0,mirror:false}],
    document_id:'a',component_id:'c1',value_attribute_id:'v1',
    terminals:[{number:'01',pin_id:'p1',pad_id:'d1',pin_x:-60,pin_y:0,page_x:200,page_y:180,pad_x:-50,pad_y:0},
      {number:'02',pin_id:'p2',pad_id:'d2',pin_x:60,pin_y:0,page_x:320,page_y:180,pad_x:50,pad_y:0}]};
}

test('shared template uses distinct sheet and placement IDs in preview and write', () => {
  const v = design(), m = both('design',v);
  assert.equal(m.rows.length,5);
  assert.deepEqual(m.facts,[['图页',2],['实例',3],['每件引脚',2]]);
  assert.deepEqual(m.rows[2], [['J3','值三'],['扩展页','中心 (260, 180) × 10 mil · 0° · 未镜像','图页 b'],['实例 c3','值属性 v3']]);
  assert.match(m.notes.join(' '),/首件 J1/);
  assert.match(m.notes.join(' '),/封装焊盘为 mil/);
  corrupt('design',v,[
    v=>v.pages.reverse(), v=>v.pages[1].document_id='a', v=>v.pages[0].wires=[],
    v=>v.instances.pop(), v=>v.instances[2].document_id='a', v=>v.instances[2].component_id='c2',
    v=>v.instances[2].value_attribute_id='v1', v=>v.instances[1].designator='J1', v=>v.instances[2].x=261,
    v=>v.component_id='c3', v=>v.symbol_id='device', v=>v.terminals[1].pin_id='p1',
    v=>v.terminals[0].number='1', v=>v.terminals[1].pad_x=60, v=>v.terminals[1].page_x=520,
    v=>v.units.sheet='mil', v=>v.units.footprint='10 mil', v=>v.request.additional_instances=null
  ]);
});

test('only default arrays may be added to a submitted design preview', () => {
  const v = design();
  v.instances.length = 1;
  v.request.additional_instances = [];
  const submitted = structuredClone(v.request);
  delete submitted.additional_instances;
  delete submitted.project.pages[1].wires;
  delete submitted.project.pages[1].texts;
  assert.equal(designEvidence('file.design_preview',v,submitted).rows.length,3);
  assert.ok(designEvidence('file.design',written(v).result,{request:submitted,plan_id}));
  delete submitted.project.pages[0].wires;
  assert.equal(designEvidence('file.design_preview',v,submitted),null);
});

// Independent answers for local pins (-60,7) and (60,0) at (100,200).
const poses = [
  [0,false,[40,207],[160,200]], [0,true,[160,207],[40,200]],
  [90,false,[93,140],[100,260]], [90,true,[107,140],[100,260]],
  [180,false,[160,193],[40,200]], [180,true,[40,193],[160,200]],
  [270,false,[107,260],[100,140]], [270,true,[93,260],[100,140]]
];
function oriented([rotation,mirror,left,right] = poses[3]) {
  const v = design();
  for (const [i,a] of [v.request,...v.request.additional_instances].entries()) {
    const pose = i === 0 ? {x:100,y:200,rotation,mirror} : {rotation:i === 1 ? 180 : 0,mirror:i === 1};
    Object.assign(a,pose);
    Object.assign(v.instances[i],pose);
  }
  v.terminals[0].pin_y = v.request.terminals[0].pin_y = 7;
  [v.terminals[0].page_x,v.terminals[0].page_y] = left;
  [v.terminals[1].page_x,v.terminals[1].page_y] = right;
  return v;
}

test('八种姿态分别按首件坐标核对，追加实例保持独立', () => {
  for (const pose of poses) {
    const v = oriented(pose), m = both('design',v);
    assert.equal(m.rows[0][1][1],'中心 (100, 200) × 10 mil · ' + pose[0] + '° · ' + (pose[1] ? '左右镜像' : '未镜像'));
    assert.match(m.rows[1][1][1],/180° · 左右镜像/);
    assert.match(m.rows[2][1][1],/0° · 未镜像/);
    assert.match(m.notes.join(' '),/逆时针旋转.*左右镜像/);
    for (const [i,at] of [pose[2],pose[3]].entries()) {
      const row=m.rows[m.rows.length-2+i];
      assert.deepEqual(row[0],['首件 J1 · 引脚 0'+(i+1),i?'OUT':'IN']);
      assert.deepEqual(row[1],['接口页','图页落点 (' + at.join(', ') + ') × 10 mil','图页 a']);
      assert.deepEqual(row[2],[
        '符号局部 ' + (i?'(60, 0)':'(-60, 7)') + ' × 10 mil · 引脚 p'+(i+1),
        '封装局部 ' + (i?'(50, 0)':'(-50, 0)') + ' mil · 焊盘 d'+(i+1)
      ]);
    }
    corrupt('design',v,[
      x=>x.terminals[0].page_x++, x=>x.terminals[1].page_y--,
      x=>x.instances[0].mirror=!pose[1], x=>x.instances[2].rotation=90,
      x=>x.request.additional_instances[0].mirror=false
    ]);
  }
});

test('有角度单位时逐项匹配姿态，允许用户省略默认参数，拒绝半份回执', () => {
  const v = oriented(poses[0]);
  const input = structuredClone(v.request);
  for (const part of [input,input.additional_instances[1]]) {
    delete part.rotation;
    delete part.mirror;
  }
  assert.ok(designEvidence('file.design_preview',v,input));
  assert.ok(designEvidence('file.design',written(v).result,{plan_id,request:input}));
  input.additional_instances[1].mirror = true;
  assert.equal(designEvidence('file.design_preview',v,input),null);
  assert.equal(designEvidence('file.design',written(v).result,{plan_id,request:input}),null);
  corrupt('design',v,[
    x=>delete x.instances[1].rotation, x=>delete x.instances[2].mirror, x=>delete x.units.rotation,
    x=>x.units.rotation='rad', x=>x.request.rotation=x.instances[0].rotation=360,
    x=>x.request.additional_instances[0].rotation=x.instances[1].rotation=45,
    x=>x.request.additional_instances[1].mirror=x.instances[2].mirror=0,
    x=>x.request.mirror=x.instances[0].mirror=null
  ]);
  const missing = design();
  delete missing.units.rotation;
  for (const p of [missing.request,...missing.request.additional_instances,...missing.instances]) {
    delete p.rotation; delete p.mirror;
  }
  assert.equal(designEvidence('file.design_preview',missing),null);
  const lost=written(missing);
  assert.equal(designEvidence('file.design',lost.result,lost.submitted),null);
  for (const edit of [x=>delete x.request.rotation,x=>delete x.request.additional_instances[0].mirror,
    x=>delete x.request.project.pages[1].wires]) {
    const damaged=design();
    edit(damaged);
    assert.equal(designEvidence('file.design_preview',damaged),null);
  }
});

test('先转向再左右反射，按新方向校验旋转外框和水平标签锚点', () => {
  const v = oriented();
  corrupt('design',v,[
    x=>Object.assign(x.terminals[0],{page_x:93,page_y:260}),
    x=>Object.assign(x.terminals[0],{page_x:40,page_y:207})
  ]);
  const edge = {rotation:270,mirror:false,x:-2147483648+20,y:2147483647-70};
  Object.assign(v.instances[2],edge);
  Object.assign(v.request.additional_instances[1],edge);
  both('design',v);
  corrupt('design',v,[
    x=>x.instances[2].x=x.request.additional_instances[1].x=edge.x-1,
    x=>x.instances[2].y=x.request.additional_instances[1].y=edge.y+1,
    x=>x.instances[2].rotation=x.request.additional_instances[1].rotation=0
  ]);
});

// One straight segment per wire. The add/remove cases extend a chain.
function wire(kind = 'add_wire', n = 1) {
  const add = kind === 'add_wire', remove = kind === 'remove_wire';
  const start = [320,180], end = [320,240], wire_id = 'w', old_net = add ? null : 'SIG';
  const new_net = remove ? null : add ? 'SIG' : 'SIG_NEW';
  const q = add ? {kind,start,end,net:new_net} : remove ? {kind,wire_id,old_net} : {kind,wire_id,old_net,new_net};
  const request = {path:'/sample/input',output_dir,document_id:'b',change:structuredClone(q)};
  const change = {kind,wire_id,start,end,old_net,new_net,document_id:'b',file:'sch/S/B.esch2',first_ticket:10,
    line_id:'line',attribute_id:'attr',appended_records:add||remove?3:1};
  const size = Math.max(1,n);
  function half(net) {
    const segments = net ? size : size - 1;
    return {groups:Number(segments>0),segments,pins:n,contacts:Math.max(0,segments-1),
      pins_without_endpoint:segments ? 0 : n, target_group:net && {net,pins:n,segments,wire_count:segments,
        wire_sample:Array.from({length:Math.min(20,segments)},(_,i)=>i?'wire'+i:wire_id),wire_sample_truncated:segments>20}};
  }
  function state(net,i) {
    const count = net ? size : size - 1;
    return {designator:'J'+(3+i),number:'02',point:[320,180-i*60],net:count ? net || 'SIG' : null,
      contact:count?'wire_endpoint':'no_wire_endpoint',wire_count:count,
      wire_ids_sha256:count ? (net ? 'd' : 'e').repeat(64) : null};
  }
  const pin_sample = Array.from({length:Math.min(n,20)},(_,i)=>({document_id:'b',component_id:'c'+(3+i),
    pin_id:'p2',before:state(old_net,i),after:state(new_net,i)}));
  return {...preview,request,source_sha256,change,units:'10 mil',connections:{
    before:half(old_net),after:half(new_net),changed_pin_count:n,pin_sample,pin_sample_limit:20,truncated:n>20}};
}

test('a pinned source is checked on preview and verified receipts', () => {
  const v = wire();
  v.request.expected_source_sha256 = v.source_sha256;
  both('wiring',v);
  for (const hash of [null, 'd'.repeat(64), '']) {
    v.request.expected_source_sha256 = hash;
    assert.equal(designEvidence('file.wiring_preview',v,v.request),null);
    const {result, submitted} = written(v);
    assert.equal(designEvidence('file.wiring', result, submitted),null);
  }
});

test('wire continuity uses exact page, kind, endpoints, names and pin identities', () => {
  const v = wire(), m = both('wiring',v);
  assert.equal(m.subject,'图页 b');
  assert.match(m.notes.join(' '),/\(320, 180\).*10 mil/);
  assert.deepEqual(m.rows[0][2],['实例 c3','引脚 p2']);
  assert.match(m.rows[0][1].join(' '),/无导线端点.*SIG/);
  corrupt('wiring',v,[
    v=>v.change.document_id='a', v=>v.change.kind='remove_wire', v=>v.change.start[1]++, v=>v.change.end.reverse(),
    v=>v.change.new_net='other',v=>v.units='mil',v=>v.connections.pin_sample[0].document_id='a',
    v=>v.connections.pin_sample[0].after.point[1]++,v=>v.connections.pin_sample[0].after.net='X',
    v=>{v.connections.pin_sample[0].before.point=[300,180];v.connections.pin_sample[0].after.point=[300,180];},
    v=>v.connections.changed_pin_count=0,v=>v.connections.pin_sample=[],v=>v.connections.truncated=true,
    v=>v.connections.after.target_group.pins=0,v=>v.connections.after.target_group.wire_sample=['unrelated']
  ]);
  const renamed = wire('rename_wire');
  renamed.change.end[1] = 240.125;
  assert.match(both('wiring',renamed).notes.join(' '),/SIG → SIG_NEW.*240\.125/);
  corrupt('wiring',renamed,[v=>v.change.old_net='other',v=>v.change.wire_id='wrong',v=>v.change.end[1]=240.1234]);
  const removed = wire('remove_wire');
  assert.match(both('wiring',removed).title,/移除/);
  corrupt('wiring',removed,[v=>v.change.new_net='',v=>v.connections.after.target_group={}]);
});

test('接线回执缺少图页、坐标单位或抽样标记时不构造影响摘要', () => {
  corrupt('wiring',wire(),[
    x=>delete x.change.document_id, x=>delete x.units, x=>delete x.connections.changed_pin_count,
    x=>delete x.connections.truncated, x=>delete x.connections.pin_sample_limit,
    x=>delete x.connections.after.target_group.wire_sample_truncated,
    x=>delete x.connections.pin_sample[0].document_id, x=>delete x.connections.pin_sample[0].component_id,
    x=>delete x.connections.pin_sample[0].pin_id
  ]);
});

test('no pins, a full sample and a truncated sample remain distinct', () => {
  for (const kind of ['add_wire','remove_wire','rename_wire']) {
    const empty = both('wiring',wire(kind,0));
    assert.equal(empty.rows.length,0);
    assert.match(empty.warnings.join(' '),/没有引脚端点/);
  }
  assert.deepEqual(both('wiring',wire('add_wire',20)).warnings,[]);
  const v = wire('add_wire',21), m = both('wiring',v);
  assert.equal(m.rows.length,20);
  assert.match(m.warnings.join(' '),/21.*前 20.*导线标识/);
  corrupt('wiring',v,[v=>v.connections.truncated=false,v=>v.connections.pin_sample_limit=21,
    v=>v.connections.pin_sample.pop(),v=>v.connections.pin_sample[1].component_id='c3',
    v=>v.connections.after.target_group.wire_sample_truncated=false]);
});

test('unverified, mismatched and partial data always fall back to raw results', () => {
  for (const [id,v] of [['file.design',design()],['file.wiring',wire()]]) {
    const {result,submitted} = written(v);
    assert.equal(designEvidence(id,result),null);
    assert.equal(designEvidence(id,result,{...submitted,plan_id:'456-'+source_sha256}),null);
    for (const patch of [{plan_id:'bad'},{output_sha256:null},{output_dir:'/wrong'},{verified:false},{applied:false},{request:{}},
      {state:'partial'},{code:'output_unverified'},{ok:false},{error:'unknown'}]) {
      assert.equal(designEvidence(id,{...result,...patch},submitted),null);
    }
    for (const patch of [{request:{}},{request:null},{verified:true},{expires_unix:12346},{applied:true}]) {
      assert.equal(designEvidence(id+'_preview',{...v,...patch}),null);
    }
  }
  assert.equal(designEvidence('file.create',design()),null);
});

test('Windows targets stay distinct and values are returned only as bounded plain text', () => {
  const v = design(), path = require('node:path').win32.join('X:', 'sample', 'new');
  v.request.value = 'data:text/plain,hidden';
  v.request.additional_instances[1].value = '<script>';
  v.request.project.output_dir = path;
  const submitted = {request:v.request,plan_id};
  const applied = {...written(v).result,output_dir:path};
  const m = designEvidence('file.design',applied,submitted);
  assert.equal(m.rows[0][0][1],'数据内容已省略');
  assert.equal(m.rows[2][0][1],'<script>');
  assert.equal(designEvidence('file.design',{...applied,output_dir:path+'-other'},submitted),null);
});

test('双页样例同坐标、同模板引脚，接线只影响请求的图页与实例', () => {
  const project = design(), {instances,terminals} = project;
  const source = written(project).result;
  const at = (part, pin) => [part.x + pin.pin_x, part.y + pin.pin_y];
  assert.deepEqual(at(instances[0],terminals[1]),at(instances[2],terminals[1]));

  // 同一条新增支线，扩展页只有 J3。接口页还会改变另一端 J2 所在组的导线成员。
  for (const index of [2,0]) {
    const placement = instances[index], sheet = project.pages.find(p => p.document_id === placement.document_id);
    const v = wire('add_wire',index ? 1 : 2), impact = v.connections;
    v.request.path = source.output_dir;
    v.request.output_dir = output_dir + '-copy';
    v.source_sha256 = source.output_sha256;
    v.request.document_id = v.change.document_id = placement.document_id;
    v.change.file = 'sch/' + project.request.project.schematic + '/' + sheet.title + '.esch2';
    v.change.wire_id = 'branch';
    impact.before.pins = impact.after.pins = index ? 2 : 4;
    impact.before.pins_without_endpoint = 2;
    impact.after.pins_without_endpoint = index ? 1 : 2;
    impact.after.target_group.wire_sample = index ? ['branch'] : ['branch','w'];
    for (const [i,p] of impact.pin_sample.entries()) {
      const component = instances[index+i], pin = terminals[i ? 0 : 1];
      p.document_id = component.document_id;
      p.component_id = component.component_id;
      p.pin_id = pin.pin_id;
      for (const state of [p.before,p.after]) {
        state.designator = component.designator;
        state.number = pin.number;
        state.point = at(component,pin);
      }
    }
    const {result,submitted} = written(v);
    result.output_dir = v.request.output_dir;
    result.output_sha256 = 'e'.repeat(64);
    result.entry = source.entry;
    const m = designEvidence('file.wiring',result,submitted);
    assert.match(m.notes.join(' '),new RegExp(sheet.title));
    assert.deepEqual(m.rows.map(r=>r[2]),index ? [['实例 c3','引脚 p2']] : [['实例 c1','引脚 p2'],['实例 c2','引脚 p1']]);
    assert.match(m.rows[0][1].join(' '),index ? /无导线端点/ : /SIG.*1.*SIG.*2/);
    submitted.request.document_id = instances[index ? 0 : 2].document_id;
    assert.equal(designEvidence('file.wiring',result,submitted),null);
    assert.equal(designEvidence('file.wiring_preview',v,submitted.request),null);
  }
});

test('同页共用引脚 ID 按实例分行，组合身份和成员变化都要匹配', () => {
  const v = wire('add_wire',2), m = both('wiring',v);
  assert.deepEqual(m.rows.map(row => row[2]),[['实例 c3','引脚 p2'],['实例 c4','引脚 p2']]);
  corrupt('wiring',v,[
    v=>{
      const [first,other] = v.connections.pin_sample;
      other.component_id = first.component_id;
      other.pin_id = 'another';
      other.before.designator = other.after.designator = first.before.designator;
    },
    v=>{
      const [first,other] = v.connections.pin_sample;
      other.before.point = other.after.point = first.before.point;
    },
    v=>v.connections.pin_sample[1].before.wire_ids_sha256 = 'd'.repeat(64),
    v=>v.connections.pin_sample[1].after.wire_ids_sha256 = 'f'.repeat(64),
    v=>v.connections.pin_sample[0].before.net = 'OTHER',
    v=>v.connections.before.pins_without_endpoint = 1,
    v=>v.connections.after.segments++,
    v=>v.connections.after.target_group.wire_sample.pop(),
    v=>v.change.first_ticket = 0, v=>v.change.file = '../B.esch2',
    v=>v.request.change.wire_id = 'stale'
  ]);
  const rename = wire('rename_wire');
  corrupt('wiring',rename,[
    v=>v.connections.after.target_group.wire_sample = ['w','different'],
    v=>v.connections.after.contacts++, v=>v.connections.after.groups=0,
    v=>v.connections.pin_sample[0].after.wire_ids_sha256 = 'e'.repeat(64)
  ]);
});

test('引脚截断和导线截断分别提示，未列出的引脚不能推断出具体身份', () => {
  const v = wire('rename_wire',21), impact = v.connections;
  for (const side of ['before','after']) {
    const g = impact[side].target_group;
    g.wire_count = 20;
    g.wire_sample_truncated = false;
    for (const row of impact.pin_sample) row[side].wire_count = 20;
  }
  const m = both('wiring',v);
  assert.equal(m.facts[0][1],21);
  assert.equal(m.rows.length,20);
  assert.equal(m.warnings.length,1);
  assert.match(m.warnings[0],/前 20.*未显示 1/);
  const sparse = wire('rename_wire',20);
  sparse.request.change.wire_id = sparse.change.wire_id = 'zz';
  for (const side of ['before','after']) {
    const half = sparse.connections[side];
    half.segments = half.target_group.wire_count = half.target_group.segments = 21;
    half.target_group.wire_sample_truncated = true;
    for (const p of sparse.connections.pin_sample) p[side].wire_count = 21;
  }
  const all = both('wiring',sparse);
  assert.equal(all.warnings.length,1);
  assert.match(all.warnings[0],/导线标识/);
});

test('拒绝错配输出入口、源副本、默认数组之外的参数和有矛盾的回执', () => {
  corrupt('design',design(),[
    v=>v.entry='different.eprj3', v=>v.request.project.pages[1]=null,
    v=>v.request.additional_instances[1].page='接口页',
    v=>v.request.terminals[0].side='right', v=>v.request.body_width=82,
    v=>v.request.body_height=0, v=>v.request.additional_instances[0].x=2147483647,
    v=>v.request.additional_instances[0].value=' '
  ]);
  for (const [id,v] of [['file.design',design()],['file.wiring',wire()]]) {
    const {submitted,result} = written(v);
    const wrong = structuredClone(submitted);
    if (id === 'file.design') wrong.request.additional_instances.reverse();
    else wrong.request.change.net = 'OTHER';
    assert.equal(designEvidence(id,result,wrong),null);
    assert.equal(designEvidence(id,result,{...submitted,extra:true}),null);
    for (const patch of [{partial:true},{success:false},{status:'failed'},{issue:'mismatch'},{verified:1},{entry:'../new.eprj3'}]) {
      assert.equal(designEvidence(id,{...result,...patch},submitted),null);
    }
  }
  const {result,submitted} = written(wire());
  assert.equal(designEvidence('file.wiring',{...result,output_sha256:source_sha256},submitted),null);
});
