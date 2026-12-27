'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {result,target}=require('./board_eco_native.js');
const h='a'.repeat(64),op='native_eco_import';
const r={project:'demo',project_id:'p',board_id:'board',pcb_id:'pcb',capture_id:'net-1000-'+h,
  schematic_recheck_capture_id:'net-1020-'+h,baseline_id:'eco-1900-'+h,expected_snapshot:h};
const ctx={project:'demo',project_id:'p',pcb_id:'pcb',window_id:h,page_id:''};
const v={operation:op,state:'preview',editor:ctx,request:{...r,window_id:null},plan_id:'1300-'+h,expires_unix:1300,
  schematic_id:'s',page_id:'page',tab_id:'tab',board_id:'board',pcb_id:'pcb',snapshot_id:h,
  captured_at:1000,baseline_at:1010,schematic_rechecked_at:1020,capture_expires_at:1900,schematic_revision:h,
  pcb_revision:h,revision:h,scope:'native_whole_board',save_scope:'none',force:false,saved:false,applied:false,
  dispatched:false,simultaneous:false,native_change_set_verified:false,schematic_live_verified:false,
  summary:{categories:{candidate:2},parent_count:1,gaps:[],native_change_set_verified:false,schematic_live_verified:false}};
test('预检交接绑定两份原理图采集、原板和期限，无手动确认时只提供表单',()=>{
  assert.match(result('board.import_preview',v,r).title,/待确认/);
  const next=target(v,r,r,ctx,1100);
  assert.deepEqual(next,{id:'board.import_apply',args:{plan_id:v.plan_id,request:v.request}});
  assert.equal(target(v,r,r,ctx,1300),null);
  assert.equal(target(v,r,{...r,expected_snapshot:'c'.repeat(64)},ctx,1100),null);
  assert.equal(target(v,r,r,{...ctx,pcb_id:'other'},1100),null);
  for(const mutate of [s=>s.force=true,s=>s.schematic_live_verified=true,s=>s.summary.gaps=['unknown'],
    s=>s.baseline_at=s.schematic_rechecked_at,s=>s.schematic_revision=null]){
    const copy=structuredClone(v);mutate(copy);assert.equal(target(copy,r,r,ctx,1100),null);
  }
});
test('原生真、假和无返回均不代表整板变更已完成',()=>{
  const a={request:r,plan_id:v.plan_id};
  const receipt={operation:op,scope:'native_whole_board',plan_id:v.plan_id,board_id:r.board_id,pcb_id:r.pcb_id,
    project_id:r.project_id,window_id:h,capture_id:r.capture_id,baseline_id:r.baseline_id,
    schematic_recheck_capture_id:r.schematic_recheck_capture_id,snapshot_id:h,tab_id:'tab',native_parent_id:'s',
    before_revision:h,pcb_revision:h,after_revision:null,observed_pcb_revision:h,post_source_relation:'unchanged',
    state:'unknown',phase:'readback',transport_stage:null,dispatched:true,native_returned:true,accepted:null,
    applied:null,force:false,saved:false,verified:false,native_change_set_verified:false,schematic_live_verified:false,
    independent_persistence_verified:false};
  for(const answer of [true,false,null])assert.match(result('board.import_apply',{...receipt,native_returned:answer},a).title,/待核对/);
  const lost={...receipt,phase:'transport',dispatched:null,native_returned:null,transport_stage:'no_confirmed_reply',
    post_source_relation:'unavailable',observed_pcb_revision:null};
  assert.match(result('board.import_apply',lost,a).title,/派发情况未知/);
  assert.match(result('board.import_apply',{...lost,state:'rejected',dispatched:false,applied:false,transport_stage:'not_attempted'},a).title,/未派发/);
  for(const patch of [{state:'verified'},{applied:true},{saved:true},{post_source_relation:'changed'}, {transport_stage:'reply_unbound'}])
    assert.equal(result('board.import_apply',{...receipt,...patch},a),null);
});
