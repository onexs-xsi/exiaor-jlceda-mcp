const {test}=require("node:test");
const assert=require("node:assert/strict");
const {summary}=require("./library_recheck.js");

const editor={project:"演示",project_id:"p",window_id:"a".repeat(64)};
const a={...editor,page_id:"page",plan_id:"100-"+'b'.repeat(64)};
const data={editor,page_id:"page",plan_id:a.plan_id,operation:"create_project_device",
  original_state:"unknown",original_phase:"bind_device",revision:"1".repeat(64),library_id:"project",
  backup_verified:true,page_revision_matches:true,terminal_count:2,terminal_mapping:"matches",
  pairing:"same_numbers",association:"consistent",symbol_link:"declared",footprint_link:"declared",
  device_evidence:"project_search",definition:"matches",readback:"not_recorded",
  observation_count:2,record_updated:false,placement_authorized:false,
  items:["symbol","footprint","device"].map((asset_type,i)=>({asset_type,name:"示例器件",name_matches:1,
    recorded_id:i===2?null:asset_type,id:asset_type,identity:i===2?"name_only":"matched",
    terminals:i===2?null:2,source:i===2?"not_applicable":"read"}))};

test("same-name current device and matching terminals cannot revise an interrupted operation",()=>{
  const m=summary(data,a);
  assert.match(m.warnings.join(""),/结果未知/);
  assert.match(JSON.stringify(m.facts),/详情不可用/);
  assert.match(JSON.stringify(m.rows[2]),/仅同名候选/);
  assert.deepEqual(m.targets,[]);
  for(const change of [{plan_id:"101-"+'c'.repeat(64)},{page_id:"other"},{project_id:"other"},{window_id:"d".repeat(64)}])
    assert.equal(summary(data,{...a,...change}),null);
  for(const change of [{symbol_link:"conflict"},{pairing:"repeated"},{placement_authorized:true},{observation_count:1}])
    assert.equal(summary({...data,...change},a),null);
});

test("scope and conflict warnings stay separate from the recorded state",()=>{
  const v={...data,operation:"link_project_device",original_phase:"verify_device",page_revision_matches:false,
    association:"conflict",footprint_link:"outside_scope",device_evidence:null,definition:"differs"};
  const m=summary(v,a);
  assert.match(m.warnings.join(""),/修订已变化/);
  assert.match(JSON.stringify(m.rows[2]),/归属不符/);
  assert.match(JSON.stringify(m.facts),/关联冲突/);
});
