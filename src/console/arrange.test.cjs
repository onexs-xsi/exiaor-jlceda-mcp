'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {workflowResult,arrangementTarget,target}=require('./pcb_steps.js');

test('矩阵摆件只交接完整的只读清单，固定件和禁放区保留到单步预览',()=>{
  const doc={project:'Demo',project_id:'p',pcb_id:'b',window_id:'a'.repeat(64)};
  const {pcb_id,...editor}=doc,revision='b'.repeat(64);
  const rects=[{min:{x:1,y:1},max:{x:15,y:15}}],fixed=[{id:'F',layer:2,rotation:0,at:{x:30,y:10}}];
  const layout={kind:'grid',origin:{x:10,y:10},columns:3,rows:1,pitch_x_mil:20,pitch_y_mil:12};
  const a={...doc,component_ids:['M'],fixed_ids:['F'],forbidden_rects:rects,layout};
  const move={id:'M',designator:'U1',from:{at:{x:8,y:60},layer:1,rotation:90},to:{at:{x:50,y:10},rotation:90}};
  const limits={min_component_gap_mil:0,min_outline_gap_mil:0,forbidden_rects:rects,fixed_components:fixed};
  const template={...doc,moves:[move],...limits};
  const next={id:'pcb.preview',index:0,args:{...doc,expected_revision:revision,save:false,change:{
    kind:'move_component',id:'M',at:move.to.at,rotation:90,expected_pose:{...move.from,designator:'U1'},placement_limits:limits}}};
  const v={editor,pcb:{id:pcb_id},tab:'t',revision,applied:false,saved:false,electrical_verified:false,
    units:{position:'mil',rotation:'degree'},state:'ready',next};
  const result={...v,workflow:'arrange',layout,component_ids:a.component_ids,fixed_ids:a.fixed_ids,
    stats:{selected_instances:1},three_dimensional_clearance_verified:false,reason:null,forbidden_rects:rects,
    min_component_gap_mil:0,min_outline_gap_mil:0,moves:[move],placement:{id:'pcb.placement',args:template}};
  const take=x=>arrangementTarget('pcb.arrange',x,a,structuredClone(a),doc);
  assert.equal(take(result).id,'pcb.placement');
  assert.match(workflowResult('pcb.arrange',result,a).title,/矩阵摆件/);
  const bad=JSON.parse(JSON.stringify(result));
  bad.placement.args.fixed_components=[];
  assert.equal(take(bad),null);
  const row={index:0,id:'M',designator:'U1',from:next.args.change.expected_pose,to:move.to,status:'pending',
    clearance:{blocks_preview:false,inventory_complete:true,fixed_components:{count:1,matched:1,result:'fixed_poses_agree'},
      forbidden_rects:{count:1,intersections:0,result:'outside_all',minimum_gap_mil:30}}};
  const list={...v,workflow:'placement',steps:[row]};
  assert.deepEqual(target('pcb.placement',list,template,template,doc)?.args,next.args);
  row.clearance.fixed_components.matched=0;
  assert.equal(target('pcb.placement',list,template,template,doc),null);
});
