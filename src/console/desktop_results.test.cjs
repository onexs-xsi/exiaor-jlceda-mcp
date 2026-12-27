'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {desktopResult}=require('./desktop_results.js');

const editor={project:'test',project_id:'p',window_id:'1'.repeat(64)};
const args={...editor,document_id:'a',plan_id:'2'.repeat(64)};
const evidence={id_source:'result',relation:'removed_with_ticket_compaction',reason:null,
  target_present:false,direct_attributes_before:31,direct_attributes_remaining:0,current_direct_attributes:0,
  residual_references:0,neighbors_unchanged:false,ticket_compaction_only:true,renumbered_records:1,
  before_records:39,current_records:7};
function compare(delta={},extra={}){
  return desktopResult('operation.recheck',{editor,document:{id:'a',name:'test page'},plan_id:args.plan_id,
    source_relation:'differs_from_before',live_revision:'a'.repeat(64),before_revision:'b'.repeat(64),
    backup_verified:true,automatic_retry:false,restored:false,receipt_modified:false,persistence_verified:false,
    operation:'remove_part',recorded_state:'unknown',removal_evidence:{...evidence,...delta},...extra},args);
}
test('removal comparison keeps an uncertain receipt separate from live ticket changes',()=>{
  const view=compare();
  assert.deepEqual(view.facts[0],['记录状态','unknown']);
  assert.ok(view.facts.some(pair=>pair[1]==='0 / 31'));
  assert.ok(view.facts.some(pair=>pair[1]==='1 条'));
  assert.match(view.notes.join(''),/回执/);
  assert.match(view.warnings.join(''),/无法判定/);
  const delta={id_source:'intent',neighbors_unchanged:true,ticket_compaction_only:false,renumbered_records:0,
    relation:'removed_only',before_records:8,direct_attributes_before:0};
  assert.ok(compare(delta,{operation:'remove_text'}));
  const residual=compare({...delta,current_records:8,direct_attributes_remaining:1,direct_attributes_before:1,
    before_records:9,relation:'residual'});
  assert.match(residual.warnings.join(''),/核对当前图页/);
  assert.match(compare({id_source:'missing',relation:'unverified',reason:'missing'}).warnings.join(''),/缺少目标标识/);
});
test('contradictory removal evidence cannot render as a clean result',()=>{
  for(const change of [{renumbered_records:null},{renumbered_records:0},{neighbors_unchanged:true},
    {before_records:40},{target_present:true},{current_direct_attributes:1},{residual_references:1},
    {direct_attributes_remaining:1},{id_source:'conflict'},{relation:'other'}])assert.equal(compare(change),null);
  for(const extra of [{operation:'update_part'},{automatic_retry:true},{persistence_verified:true},
    {receipt_modified:true},{backup_verified:false}])assert.equal(compare({},extra),null);
});
