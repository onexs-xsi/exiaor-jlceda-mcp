'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {libraryResult} = require('./library_results.js');
const local='file.library', diff='file.compare_library';
const digest='a'.repeat(64);
const src={document_id:'fp',file:'sch/1/parts.esch2',line:4,id:'pad-1'};
const slice=(view,items)=>({view,items,offset:0,total:items.length,next_offset:null});
const library=(view,...items)=>({...slice(view,items),project:{entry:'样板.eprj3',name:'样板',sha256:digest},
  units:{pins:'10 mil',pads:'mil',rotation:'deg'}});
const part=(id)=>({id,status:'present',terminal_count:1,distinct_numbers:1,duplicate_numbers:0,uncertain_numbers:0});
const side=(id)=>({device_id:id,sha256:digest,status:'present',issues:0,symbol:part('sym'),footprint:{...part('fp'),unnumbered:0}});
const compare=(view,...items)=>({...slice(view,items),before:side('dev1'),after:side('dev2'),
  units:{pins:'10 mil',pads:'mil',stored_rotation:'deg'}});
const rendered=(id,v)=>{const m=libraryResult(id,v);assert.ok(m);return JSON.stringify(m);};

test('mixed rotation slots remain raw and model assembly stays unverified',()=>{
  const before={status:'present',raw_parameters:[0,3,4,90,15,10,0,0,0],assembly_verified:false,rotation_order_verified:false};
  const row={...before,id:'D',model_status:'declared',transform_format:'nine_numbers',geometry_checked:false};
  assert.match(rendered(local,library('models',row)),/非正尺寸/);
  const change={key:'3D Model Transform',status:'changed',before,after:{...before,raw_parameters:[0,3,4,10,15,90,0,0,0]}};
  assert.match(rendered(diff,compare('models',change)),/变化位置 4、6/);
  assert.equal(libraryResult(diff,compare('models',{...change,status:'same_fields'})),null);
});

test('embedded device states keep unresolved comparisons distinct from a completed number count',()=>{
  const row={id:'dev',title:'连接器',status:'present',attributes_available:true,symbol:{id:'sym',status:'present',terminals:2},
    footprint:{id:'fp',status:'present',unnumbered:1,terminals:2},comparison_status:'compared',
    number_comparison:{pins_without_pad:['01'],pads_without_pin:['1'],duplicate_pins:[],duplicate_pads:[],unnumbered_pins:1,unnumbered_pads:1}};
  assert.match(rendered(local,library('devices',row)),/无对应焊盘 1 个编号（01）/);
  for(const [s,expected,patch] of [['uncertain_numbers','无法判定',{}],['no_numbered_pads','有编号的焊盘',{footprint:{...row.footprint,unnumbered:2}}],
    ['no_terminals','未读取到端子',{symbol:{...row.symbol,terminals:0}}],
    ['unresolved_reference','引用未解析',{symbol:{id:'sym',status:'missing',terminals:null}}],
    ['unavailable_device','器件信息不足',{status:'missing_metadata',attributes_available:false,symbol:{id:null,status:'unavailable',terminals:null},
      footprint:{id:null,status:'unavailable',terminals:null}}]]){
    const m=rendered(local,library('devices',{...row,...patch,comparison_status:s,number_comparison:null}));
    assert.ok(m.includes('未完成编号对照') && m.includes(expected));
  }
  assert.equal(libraryResult(local,library('devices',{...row,comparison_status:'uncertain_numbers'})),null);
});

test('library terminals retain textual identity, document status, local units and exact uncertainty',()=>{
  const base={document_id:'sym',document_status:'conflict',id:'p1',number:'01',number_status:'present',coordinate_status:'present',x:1,y:2,
    part_id:'A',source:src};
  assert.match(rendered(local,library('pins',base)),/01.*有冲突.*10 mil.*符号单元 A/);
  for(const [status,label] of [['missing','未编号'],['ambiguous','编号存在歧义'],['invalid','编号格式无效']]){
    assert.ok(rendered(local,library('pads',{...base,number:null,number_status:status,document_id:'fp',layer_id:12})).includes(label));
  }
  assert.equal(libraryResult(local,library('pins',{...base,coordinate_status:'ambiguous'})),null);
  assert.equal(libraryResult(local,library('pads',{...base,number_status:'invalid'})),null);
  const value='data:image/test;base64,'+'SECRET'.repeat(500);
  assert.doesNotMatch(rendered(local, library('pins',{...base,number:value,source:{...src,file:value},part_id:'A'.repeat(200),model:value})),/SECRET|A{120}/);
});

test('number comparisons preserve unnumbered pads, unknown counts and exact zero separately',()=>{
  const n={pins:1,pads:1,status:'one_each'};
  const v=compare('numbers',{number:'01',before:n,after:n,counts_changed:false});
  Object.assign(v.after.footprint,{terminal_count:4,unnumbered:3});
  assert.match(rendered(diff,v),/计数相同/);
  assert.match(rendered(diff,v),/未编号 3/);
  Object.assign(v.after.footprint,{terminal_count:1,distinct_numbers:0,unnumbered:1});
  v.items[0].after={pins:1,pads:0,status:'uncertain'};
  v.items[0].counts_changed=null;
  assert.match(rendered(diff,v),/数量差异未确定/);
  v.after.footprint={id:'fp',status:'missing_document',terminal_count:null,distinct_numbers:null,duplicate_numbers:null,uncertain_numbers:null};
  v.items[0].after.pads=null;
  assert.match(rendered(diff,v),/焊盘 未评估/);
  v.items[0].counts_changed=false;
  assert.equal(libraryResult(diff,v),null);
});

test('unique term comparisons show changed values, unknown fields and limited geometry without asserting interchangeability',()=>{
  const r={number:'01',before_count:1,after_count:1,before:{source:src,width:40},after:{source:src,width:35},
    status:'changed',changed_fields:['width'],unknown_fields:['rotation']};
  const m=rendered(diff,compare('pads',r));
  assert.match(m,/40 mil/); assert.match(m,/35 mil/); assert.match(m,/无法比较 · 旋转/);
  assert.match(rendered(diff,compare('pins',{...r,before:{source:src,part_resolved:false},status:'uncertain',changed_fields:[],unknown_fields:[]})),/符号单元未解析/);
  assert.equal(libraryResult(diff,compare('pads',{...r,status:'same_fields'})),null);
  const full={source:src,x:1,y:2,rotation:0,shape:'ROUND',layer_id:1,width:40,height:35,additional_geometry:false};
  const same={...r,before:full,after:{...full},status:'same_fields',changed_fields:[],unknown_fields:[]};
  assert.match(rendered(diff,compare('pads',same)),/已比较字段相同/);
  assert.equal(libraryResult(diff,compare('pads',{...same,after:{...full,width:32}})),null);
  const duplicate={...r,before_count:2,before:null,status:'duplicate',changed_fields:[],unknown_fields:[]};
  const v=compare('pads',duplicate);
  Object.assign(v.before.footprint,{duplicate_numbers:1,terminal_count:2});
  assert.match(rendered(diff,v),/编号重复/);
});

test('issues identify the comparison side and source; unsupported views and invalid pagination fall back',()=>{
  const row={side:'after',kind:'PAD',reason:'unnumbered_pad',number_status:'missing',source:src};
  const v=compare('issues',row);
  v.after.issues=2;
  Object.assign(v,{offset:1,total:2});
  const m=rendered(diff,v);
  assert.match(m,/后项.*焊盘未编号/);assert.match(m,/原语 pad-1/);assert.match(m,/第 2–2 项/);
  for(const invalid of [{items:[{...row,side:'other'}]},{items:[{...row,kind:'PIN'}]},{next_offset:2},{code:'failed'}])
    assert.equal(libraryResult(diff,{...v,...invalid}),null);
  for(const [id,value] of [[diff,compare('models',{})],[local,library('attributes',{})],['parts.inspect',v]])
    assert.equal(libraryResult(id,value),null);
});
