const {test}=require("node:test");
const assert=require("node:assert/strict");
const {summary}=require("./placement_check.js");

function fixture(){
    const hash="a".repeat(64),args={project:"示例",project_id:"demo",page_id:"page",plan_id:"2-"+hash};
    const pose={x:10.5,y:20,rotation:0,mirror:false};
    const ref={status:"matches",owner:"empty",source:"matches",attribute:"matches",live:"matches",names:"matches"};
    const value={editor:{project:"示例",project_id:"demo",window_id:hash},revision:hash,page_id:"page",primitive_id:"p",
        plan_id:args.plan_id,creation_plan_id:"1-"+hash,library_id:"project",record_updated:false,replay_authorized:false,
        original_state:"unknown",original_phase:"readback",observation_count:2,current:"matches",creation_verified:true,
        library_observed:true,backup_verified:true,terminal_count:1,observed_count:1,pin_quality:"observed",
        expected_pins_sha256:hash,pins_sha256:hash,units:{xy:"10 mil",rotation:"deg"},
        expected_pose:pose,observed_pose:pose,listed_pose:pose,source_pose:pose,
        checks:{instance:"present",source:"present",unit:"part_id",annotation:"pending",library_scope:"matched",pins:"matches",pose:"matches",
            supplier:"matches",flags:"matches",layout:"matches",definition:"matches",readback:"differs",
            post_library:"unknown",library_content:"unknown",references:{device:ref,symbol:ref,footprint:{...ref,source:"empty"}}},
        items:[{number:"01",expected_x:0.5,expected_y:20,observed_x:0.5,observed_y:20,status:"matches"}]};
    return {value,args};
}
test("current pin match does not qualify empty owners or promote an uncertain placement",()=>{
    const {value,args}=fixture();
    const view=summary(value,args);
    assert.match(view.title,/当前实例一致/);
    assert.match(view.warnings.join(""),/原放置结果仍未知/);
    assert.match(view.warnings.join(""),/库摘要或定义有变化/);
    assert.match(view.facts.flat().join(""),/归属为空.*原文空值/);
    assert.deepEqual(view.rows[0],[["01"],["0.5，20"],["0.5，20"],["一致"]]);
    assert.deepEqual(view.targets,[]);
});
test("foreign plans, missing unit evidence and contradictory terminal details cannot show a match",()=>{
    const {value,args}=fixture();
    assert.equal(summary(value,{...args,plan_id:value.creation_plan_id}),null);
    assert.equal(summary(value,{...args,window_id:"b".repeat(64)}),null);
    value.checks.unit="unknown";
    assert.equal(summary(value,args),null);
    value.current="unknown";
    assert.match(summary(value,args).title,/证据不足/);
    value.items[0].observed_y=21;
    assert.equal(summary(value,args),null);
});
