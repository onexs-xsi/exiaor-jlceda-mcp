const {test}=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {readFileSync}=require('node:fs');
const {schematicAuditResult}=require('./schematic_audit.js');
const model=v=>schematicAuditResult('schematic.audit',v);
const pin=(owner,id,x,y,nc=false)=>({kind:'pin',component_id:owner,id,number:'01',x,y,no_connect:nc});
const wire=(id,net,segment,from,to)=>({kind:'wire',id,net,segment,from,to});
const report=(summary,items,extra={})=>({editor:{project:'示例',project_id:'P'},page:{id:'page',name:'电源',schematic_id:'S'},
  source:'Active page sch_PrimitiveWire.line and part getAllPinsByPrimitiveId.',limitations:['No junction data, connectivity proof or DRC.'],
  units:{xy:'10 mil',grid:null},summary,total:items.length,offset:0,next_offset:null,items,...extra});
const whole=(parts,pins,wires,segments,orthogonal,counts)=>({parts,pins,wires,segments,orthogonal,counts,
  observations:Object.values(counts).reduce((a,b)=>a+b,0)});

test('pins are identified by owner and local primitive ID, with separate pin numbers and native flags',()=>{
  const a=pin('first','local',2.5,-4,true),b=pin('second','local',2.5,-4,null);
  const partCounts=whole(2,2,0,0,0,{coincident_pins:1,no_connect_contact:1,pin_no_connect:1,pin_without_wire:1});
  const items=[{issue:'coincident_pins',at:[2.5,-4],first:b,second:a},{issue:'no_connect_contact',at:[2.5,-4],first:b,second:a},
    {issue:'pin_no_connect',at:[2.5,-4],first:a},{issue:'pin_without_wire',at:[2.5,-4],first:b}];
  const m=model(report(partCounts,items));
  assert.deepEqual(m.rows[0][2],['器件 second','引脚 ID local','引脚编号 01','禁连标志未知']);
  assert.deepEqual(m.rows[0][3],['器件 first','引脚 ID local','引脚编号 01','已标禁连']);
  assert.equal(m.rows[0][1][0],'(2.5, -4)');
  assert.match(m.notes.join(),/未经独立验证/);
  assert.match(m.notes.join(),/未运行电气规则检查/);
});

test('wire geometry retains segment indices, exact overlap ranges and returned net relations',()=>{
  const a=wire('a','SIG',0,[0,0],[10,0]), next=wire('a','SIG',1,[10,0],[10,4]);
  const rows=[
    {issue:'endpoint_contact',at:[10,0],first:next,second:a,relation:'same_net'},
    {issue:'crossing',at:[5,0],first:wire('b','GND',0,[5,-3],[5,3]),second:a,relation:'different_net'},
    {issue:'endpoint_on_interior',at:[7,0],first:wire('branch','',0,[7,0],[7,2]),second:a,relation:'unnamed'},
    {issue:'overlap',at:[2,0],end:[3,0],first:wire('overlay','SIG',0,[2,0],[3,0]),second:a,relation:'same_net'}
  ];
  const m=model(report(whole(0,0,4,5,5,Object.fromEntries(rows.map(r=>[r.issue,1]))),rows));
  assert.deepEqual(m.rows[0][0],['线段端点重合','同一导线的不同段','报告网名相同']);
  assert.ok(m.rows[0][2].includes('段索引 1'));
  assert.match(m.rows[1][0].join(),/内部交叉.*不同导线.*网名不同/);
  assert.match(m.rows[2][0].join(),/未报告网名/);
  assert.deepEqual(m.rows[3][1],['(2, 0) → (3, 0)']);
});

test('pin contact, diagonal and degenerate segments and the explicitly supplied grid remain distinct',()=>{
  const a=wire('w','N',0,[0,0],[10,0]), p=pin('c','p',3,0,true), diagonal=wire('d','',0,[0,0],[1.5,-3]);
  const rows=[{issue:'pin_contact',at:[3,0],first:p,second:a},{issue:'no_connect_contact',at:[3,0],first:p,second:a},
    {issue:'pin_no_connect',at:[3,0],first:p},{issue:'non_orthogonal',at:[0,0],first:diagonal},
    {issue:'zero_length',at:[2,0],first:wire('z','',0,[2,0],[2,0])},
    {issue:'off_grid',at:[1.5,-3],first:diagonal},{issue:'off_grid',at:[3,0],first:p}];
  const counts={pin_contact:1,no_connect_contact:1,pin_no_connect:1,non_orthogonal:1,zero_length:1,off_grid:2};
  const m=model(report(whole(1,1,3,3,1,counts),rows,{units:{xy:'10 mil',grid:2}}));
  assert.deepEqual(m.rows[3][0],['非正交线段']);
  assert.deepEqual(m.rows[5][1],['(1.5, -3)']);
  assert.match(m.notes.join(),/栅格步长 2.*原点/);
});

test('filters and out-of-range offsets preserve the whole-page counts, including an empty page',()=>{
  const s=whole(3,4,1,1,1,{pin_without_wire:3,pin_contact:1});
  const r={issue:'pin_without_wire',first:pin('c','p',1,-2),at:[1,-2]};
  const m=model(report(s,[r],{total:3,offset:1,next_offset:2}));
  assert.equal(m.range,'匹配 3 条 · 当前 2–2');
  assert.ok(m.facts.some(([k,n])=>k==='全页器件引脚' && n===4));
  assert.match(m.notes.join(),/筛选前.*3/);
  assert.match(model(report(s,[],{total:0})).notes.join(),/没有匹配/);
  assert.match(model(report(s,[],{total:3,offset:9})).notes.join(),/超出/);
  const window={};
  runInNewContext(readFileSync(require.resolve('./schematic_audit.js'),'utf8'),{window});
  assert.equal(window.schematicAuditResult('schematic.audit',report(whole(0,0,0,0,0,{}),[])).rows.length,0);
});

test('invalid object ownership, geometry, counts, units and pages fall back to structured JSON',()=>{
  const a=wire('a','P',0,[0,0],[10,0]),b=wire('b','N',0,[5,-1],[5,1]);
  const s=whole(0,0,2,2,2,{crossing:1});
  const r={issue:'crossing',at:[5,0],first:a,second:b,relation:'different_net'};
  const v=report(s,[r]);
  for(const patch of [{issue:'unknown'},{at:[8,0]},{relation:'same_net'},{second:a},
    {second:null},{end:[5,1]},{first:{...a,segment:2}}]) assert.equal(model({...v,items:[{...r,...patch}]}),null);
  for(const patch of [{summary:{...s,counts:{crossing:2}}},{summary:{...s,orthogonal:0}},
    {total:4},{next_offset:3},{units:{xy:'mil',grid:null}},{error:'incomplete'},{limitations:[]}])
    assert.equal(model({...v,...patch}),null);
  assert.equal(schematicAuditResult('pcb.audit',v),null);
  const p=pin('c','x',0,0);
  assert.equal(model(report(whole(1,2,0,0,0,{coincident_pins:1}),
    [{issue:'coincident_pins',at:[0,0],first:p,second:{...p}}])),null);
});
