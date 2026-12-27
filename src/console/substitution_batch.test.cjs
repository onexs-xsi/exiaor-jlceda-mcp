const test=require('node:test');
const assert=require('node:assert/strict');
const {model,choices}=require('./substitution_batch.js');
const context={project:'示例',project_id:'P',window_id:'a'.repeat(64),page_id:'page'};
function fixture() {
  const targets=Array.from({length:7},(_,i)=>({id:'part'+i,designator:'R'+(i+1)}));
  const a={...context,device_id:'device',expected_part:'C200',targets};
  const items=targets.map((r,index)=>({...r,index,status:'for_preview',reason:'preconditions_observed',
    current_part:'C100',pin_count:2,contact_count:2,route_count:1}));
  const revision='b'.repeat(64);
  const groups=[[0,1,2,3,4],[5,6]].map(indices=>({indices,preview:{id:'schematic.preview',args:{...context,
    expected_revision:revision,save:true,change:{kind:'replace_parts',device_id:a.device_id,expected_part:a.expected_part,
      targets:indices.map(i=>({...targets[i],current_part:'C100'}))}}}}));
  const v={workflow:'substitution_batch',revision,editor:context,page:{id:context.page_id},
    candidate:{device_id:a.device_id,expected_part:a.expected_part,sub_part:null,pin_count:2,issue:null},
    items,summary:{requested:7,for_preview:7,incompatible:0,unknown:0},groups,save_scope_isolated:true,
    saved:false,applied:false,plan_created:false};
  return {v:structuredClone(v),a};
}

test('七个目标分为 5 + 2，核对所有当前料号和页面修订后才允许打开预览',()=>{
  const {v,a}=fixture();
  assert.equal(model(v,a).rows.length,7);
  assert.deepEqual(choices(v,a,a,context).map(g=>g.preview),v.groups.map(g=>g.preview));
  assert.deepEqual(choices(v,a,{...a,device_id:'other'},context),[]);
  assert.deepEqual(choices(v,a,a,{...context,page_id:'different'}),[]);
  for(const mutate of [v=>v.items[6].current_part='C123',v=>v.groups[1].indices[0]=1,
    v=>v.groups[1].preview.args.expected_revision='c'.repeat(64),v=>v.groups[0].preview.id='schematic.apply',
    v=>v.groups[0].preview.args.change.targets[0].id='another',v=>v.groups.pop(),
    v=>v.groups[0].preview.args.save=false,v=>v.save_scope_isolated=false,v=>v.plan_created=true]){
    const bad=structuredClone(v);mutate(bad);
    assert.equal(model(bad,a),null);
    assert.deepEqual(choices(bad,a,a,context),[]);
  }
});

test('遇到封装不符或证据缺失时展示逐项原因，不能只带入通过的目标',()=>{
  const {v,a}=fixture();
  v.groups=[];
  Object.assign(v.items[1],{status:'incompatible',reason:'footprint_mismatch'});
  Object.assign(v.items[6],{status:'unknown',reason:'candidate_pins_unverified',pin_count:null});
  v.summary={requested:7,for_preview:5,incompatible:1,unknown:1};
  assert.equal(model(v,a).rows[1][3][1],'封装不符');
  assert.equal(model(v,a).rows[6][3][1],'候选引脚未核实');
  assert.deepEqual(choices(v,a,a,context),[]);
});
