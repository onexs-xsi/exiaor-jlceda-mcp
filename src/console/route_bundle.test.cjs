'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {target,result}=require('./route_bundle.js');
const id='pcb.route_bundle',h='b'.repeat(64),context={project:'Demo',project_id:'p',pcb_id:'b',window_id:h};
function fixture(){
  const lanes=[0,1,2].map(i=>({net:'N'+i,line_width:4,start:{x:0,y:10*i},end:{x:30,y:10*i},
    start_pad:{component_id:'U',pad_id:'Up'+i},end_pad:{component_id:'V',pad_id:'Vp'+i}}));
  const args={...context,lanes,layer:1,axis:'x',bend:'orthogonal',min_lane_gap_mil:6,min_foreign_copper_gap_mil:3,min_outline_gap_mil:1};
  const v={workflow:'route_bundle',state:'ready',units:'mil',editor:context,pcb:{id:'b'},revision:h,tab:'t',axis:'x',layer:1,bend:'orthogonal',
    min_lane_gap_mil:6,min_foreign_copper_gap_mil:3,min_outline_gap_mil:1,applied:false,saved:false,drc_run:false,electrical_verified:false,
    planning:{method:'ordered_staggered_bank_templates',candidate_limit:21,candidates_evaluated:1,station_choice:'middle',requested_station_choice:null,
      stagger_mil:0,stations_mil:[null,null,null],primary_sign:1},
    spacing:{required_mil:6,met:true,pairs:[[0,1],[0,2],[1,2]].map(([i,j])=>({lanes:[i,j],met:true,compared:1,violations:0,
      closest_steps:[0,0],nominal_gap_mil:(j-i)*10-4}))},
    lanes:lanes.map((l,index)=>({index,net:l.net,line_width:4,start_pad:l.start_pad,end_pad:l.end_pad,points:[l.start,l.end],
      planar_length_mil:30,corroborated:true,board_state:'ready',reported_board_relations:2,minimum_reported_outline_gap_mil:4,completed_ids:[],issues:[]}))};
  v.next={id:'pcb.route',lane_index:0,expected_revision:h,args:{...context,expected_revision:h,layer:1,net:'N0',line_width:4,start:lanes[0].start,
    start_pad:lanes[0].start_pad,end_pad:lanes[0].end_pad,steps:[{kind:'track',to:lanes[0].end}],min_foreign_copper_gap_mil:3,min_outline_gap_mil:1}};
  return structuredClone({args,v});
}
test('三条总线的顺序、全部间距对和唯一只读交接均与原参数相符',()=>{
  const {args,v}=fixture();
  assert.equal(result(id,v,args).rows.length,3);
  assert.deepEqual(target(id,v,args,args,context),v.next);
  for(const mutate of [r=>r.next.id='pcb.preview',r=>r.next.expected_revision='a'.repeat(64),
    r=>delete r.next.args.expected_revision,r=>r.lanes[1].points[1]={x:20,y:10},r=>r.spacing.pairs.splice(1,1),
    r=>r.planning.stations_mil[0]=10,r=>r.next.args.line_width=5,r=>r.lanes[2].corroborated=false]){
    const r=structuredClone(v);mutate(r);assert.equal(target(id,r,args,args,context),null);
  }
  assert.equal(target(id,v,args,{...args,axis:'y'},context),null);
  assert.equal(target(id,v,args,args,{...context,pcb_id:'another'}),null);
});
test('显式位置必须与本次参数匹配，直行线路仍然没有折点',()=>{
  const {args,v}=fixture();args.station_choice='last_quarter';
  assert.equal(target(id,v,args,args,context),null);
  Object.assign(v.planning,{requested_station_choice:'last_quarter',station_choice:'last_quarter',candidate_limit:7});
  assert.ok(target(id,v,args,args,context));
  assert.match(JSON.stringify(result(id,v,args).facts),/全部直行/);
  for(const mutation of [{station_choice:'first_quarter'},{candidate_limit:21},{requested_station_choice:null}]){
    const other=structuredClone(v);Object.assign(other.planning,mutation);assert.equal(target(id,other,args,args,context),null);
  }
});
test('总线板面变化后只把已核实的图元 ID 带回所选线路',()=>{
  const {bind,sourceForm}=require('./route_pair.js'),{args,v}=fixture();
  const b=bind(id,v,args,args,context,0);
  assert.ok(b);
  assert.equal(bind(id,v,args,args,context,1),null);
  const resumed={...b.args,expected_revision:'c'.repeat(64),completed_ids:['actual']};
  const next=sourceForm(b,context,resumed);
  assert.deepEqual(next,{id,args:{...args,lanes:[{...args.lanes[0],completed_ids:['actual']},...args.lanes.slice(1)]}});
  assert.equal(sourceForm(b,context,{...resumed,expected_revision:h}),null);
});
test('拒绝超限、已有待绑定或未核实的步骤后，不提供下一条路径',()=>{
  const {args,v}=fixture();
  v.state='board_preflight_not_ready';v.lanes[0].corroborated=false;v.lanes[0].board_state='needs_binding';
  v.lanes[0].issues=[{step_index:0,status:'needs_binding',reason:'endpoint_or_clearance_unconfirmed'}];v.next=null;
  assert.match(result(id,v,args).title,/未就绪/);assert.equal(target(id,v,args,args,context),null);
  Object.assign(v.lanes[0].issues[0],{outline_state:'unverified',outline_reason:'single_outline_unverified',
    outline_detail:'outline_source_mismatch'});
  assert.match(JSON.stringify(result(id,v,args).rows[0]),/板框证据不一致/);
  v.spacing.met=false;Object.assign(v.spacing.pairs[0],{violations:1,met:false,nominal_gap_mil:0});
  v.state='bundle_spacing_not_met';
  assert.match(result(id,v,args).title,/线间距/);assert.equal(target(id,v,args,args,context),null);
});
