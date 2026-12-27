'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const api=require('./library_link.js');

const plan_id='12345-'+'a'.repeat(64),revision='b'.repeat(64);
const request={project:'演示',project_id:'p',page_id:'sheet',library_id:'project',
  symbol_id:'s',symbol_name:'双端',footprint_id:'f',footprint_name:'双焊盘',name:'接插件',designator:'J?'};
const target={library_id:'project',page_id:'sheet'};
const evidence={inventory_sha256:'1'.repeat(64),assets_sha256:'2'.repeat(64),mapping_sha256:'3'.repeat(64),terminal_count:2};
const read={...target,...evidence,editor:{project:'演示',project_id:'p',window_id:'4'.repeat(64)},request,plan_id,
  expires_unix:12345,applied:false,revision,symbol_unit:'10 mil',footprint_unit:'mil',
  mapping:[{number:'01',pin_x:-10,pin_y:0,pad_x:-20,pad_y:5},{number:'2',pin_x:10,pin_y:0,pad_x:20,pad_y:5}]};
const write={...target,...evidence,operation:'link_project_device',phase:'complete',state:'verified',verified:true,plan_id,
  before_revision:revision,after_revision:revision,window_id:read.editor.window_id,project_id:'p',
  name:'接插件',device_id:'d',symbol_id:'s',footprint_id:'f',readback_sha256:'5'.repeat(64),
  device_evidence:'project_search',saved:false,independent_persistence_verified:false};

test('only show the submitted project pair and explicitly separated local units',()=>{
  const card=api.preview(read,request);
  assert.deepEqual(card.rows[0],[['01'],['(-10, 0)'],['(-20, 5)']]);
  assert.deepEqual(card.headers,['共用编号','引脚 · 10 mil','焊盘 · mil']);
  for(const change of [{page_id:'x'},{library_id:'team'},{footprint_name:'other'},{symbol_id:'f'}])
    assert.equal(api.preview(read,{...request,...change}),null);
  for(const change of [{mapping:[read.mapping[0],read.mapping[0]]},{footprint_unit:'mm'},{terminal_count:3},
      {assets_sha256:''},{plan_id:'1-'+'a'.repeat(64)}])
    assert.equal(api.preview({...read,...change},request),null);
});

test('a project-search observation is not a detail read; unknown never implies absence',()=>{
  const args={request,plan_id};
  const card=api.receipt(write,args);
  assert.equal(card.tone,'good');
  assert.match(JSON.stringify(card.rows),/未取得器件详情/);
  for(const change of [{saved:true},{device_id:'s'},{symbol_id:'another'},{after_revision:'5'.repeat(64)},
      {operation:'create_project_device'},{readback_sha256:''}]){
    assert.equal(api.receipt({...write,...change},args),null);
  }
  const partial=api.receipt({...write,phase:'create_device',state:'unknown',verified:false,device_id:null},args);
  assert.equal(partial.tone,'warn');
  assert.match(partial.note,/不要重试/);
});
