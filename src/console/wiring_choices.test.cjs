'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createDom,named} = require('./test_dom.cjs');
const script = readFileSync(join(__dirname,'wiring_choices.js'),'utf8');
const path = require('node:path').win32.join('X:', '样例', '源工程'), hash = 'ad'.repeat(32);
const pin = {document_id:'页1',component_id:'U1',pin_id:'P1',designator:'U1',point:[22,-9],
  local:[1,2],contact:'wire_endpoint',net:'GND',group_id:0};
const segment = {document_id:'页2',wire_id:'W1',source_id:'L1',source_type:'LINE',segment_index:0,
  start:[0,1.25],end:[5,4],group_id:0,net:'信号',direct_net:'信号',wire_segment_count:1};

function setup(view='pins') {
  const dom = createDom(script,'wiring_choices.js');
  const args = {path,view}, open = [], notices = [];
  const value = {project:{name:'工程',entry:'示例.eprj3',sha256:hash,conflicts:0,ignored_entries:0},
    view,units:{coordinates:'10 mil',rotation:'deg'}, summary:{pages:2,issues:0},
    offset:0,total:1,next_offset:null,items:[structuredClone(view === 'pins' ? pin : segment)]};
  const bridge = {args,context:{path:''},current:()=>({path:''}),open:v=>open.push(structuredClone(v)),
    notify:s=>notices.push(s)};
  const attach = (i=0, action='file.connections') => dom.window.wiringChoices.attach(dom.root,action,value,i,bridge);
  return {...dom,args,value,bridge,open,notices,attach,row:value.items[0]};
}

test('具体引脚只带入图页起点和源指纹，不继承局部坐标、推导网名或目的目录',async()=>{
  const f=setup();
  Object.assign(f.args,{net:'GND',designator:'U1'});
  f.value.items.unshift({...pin,document_id:'另一页',point:[4,5]});
  f.value.total=2;
  assert.equal(f.attach(1),true);
  assert.deepEqual(f.open,[]);
  await named(f.root,'作为接线起点').fire();
  assert.deepEqual(f.open,[{id:'file.wiring_preview',kind:'add_wire',args:{
    path,document_id:'页1',expected_source_sha256:hash,change:{kind:'add_wire',start:[22,-9]}}}]);
});

test('只按单线段 WIRE 的直接 NET 提供改名和移除，省略新名与目录',async()=>{
  const f=setup('segments');
  f.bridge.context.path=path;
  f.bridge.current=()=>({path});
  Object.assign(f.args,{document_id:'页2',offset:10,limit:1,net:'信号'});
  Object.assign(f.value,{total:19,offset:10,next_offset:11});
  assert.equal(f.attach(),true);
  for (const [name,kind] of [['预览导线改名','rename_wire'],['预览移除导线','remove_wire']]) {
    await named(f.root,name).fire();
    assert.deepEqual(f.open.at(-1),{id:'file.wiring_preview',kind,args:{
      path,document_id:'页2',expected_source_sha256:hash,change:{kind,wire_id:'W1',old_net:'信号'}}});
  }
});

test('继承组名、歧义、多段、WIRE.dots 与无可靠身份时没有导线操作',()=>{
  for (const fields of [{direct_net:null},{direct_net:'邻线'},{net:null},{direct_net:undefined},
    {wire_segment_count:2},{source_type:'WIRE'},{source_id:'W1'},{wire_id:''},{document_id:' 页'},
    {direct_net:'铜'.repeat(171),net:'铜'.repeat(171)}]) {
    const f=setup('segments');Object.assign(f.row,fields);
    assert.equal(f.attach(),false);assert.equal(f.root.children.length,0);
  }
});

test('读写坐标精度不同，缺图页位置或分数引脚不能舍入为起点',()=>{
  for (const fields of [{point:[0.25,3]},{point:[2147483648,1]},{point:['2',4]},{point:null},
    {point:[9]},{point:[1,2,3]},{contact:'interior_only'},{component_id:''},{pin_id:null}]) {
    const f=setup();Object.assign(f.row,fields);assert.equal(f.attach(),false);
  }
  const f=setup();f.row.point=[-2147483648,2147483647];assert.equal(f.attach(),true);
});

test('不接受范围、分页、渠道、图页、工程状态或指纹失配的行',()=>{
  for (const change of [
    f=>{f.value.project.sha256='x'.repeat(64);},f=>{f.value.project.conflicts=1;},
    f=>{f.value.project.ignored_entries=1;},f=>{f.value.summary.issues=1;f.args.document_id='页1';},
    f=>{f.args.document_id='另一页';},f=>{f.args.net='VDD';},f=>{f.args.designator='U2';},
    f=>{f.args.path='relative';},f=>{f.args.view='segments';},f=>{f.value.units.coordinates='mm';},
    f=>{f.value.next_offset=7;},f=>{f.args.offset=2;},f=>{f.value.error={};},
    f=>{f.bridge.context.path='/another';},f=>{f.args.output_dir='/out';}
  ]) {const f=setup();change(f);assert.equal(f.attach(),false);}
  const f=setup();assert.equal(f.attach(0,'file.review'),false);assert.equal(f.attach(1),false);
});

test('点击时重新核对活跃表单、路径和指纹，失效入口不打开预览',async()=>{
  for (const change of [f=>{f.bridge.current=()=>null;},f=>{f.bridge.current=()=>({path:'/another'});},
    f=>{f.bridge.current=()=>{throw new Error();};},f=>{f.args.path='/different';},
    f=>{f.args.designator='U2';},f=>{f.value.project.sha256='cd'.repeat(32); }]) {
    const f=setup();assert.equal(f.attach(),true);change(f);
    await named(f.root,'作为接线起点').fire();
    assert.deepEqual(f.open,[]);assert.equal(f.notices.length,1);
  }
});
