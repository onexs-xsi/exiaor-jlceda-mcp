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
test('PCB comparisons show observed target, fill, default net and peers without promoting unknown results',()=>{
  const observations={record_type:'POUR',target_id:'outline',id_source:'intent',target_relation:'unchanged',
    derived_relation:'added',net_relation:null,other_records_unchanged:true,ticket_renumbering_only:true,
    other_renumbered:1,before_records:148,current_records:149,reason:null};
  const inspect=(delta={},operation='rebuild_pour')=>compare({},{operation,document:{kind:'pcb',id:'a',name:'demo'},
    removal_evidence:null,pcb_evidence:{...observations,...delta}});
  const view=inspect();
  assert.deepEqual(view.facts[0],['记录状态','unknown']);
  assert.ok(view.facts.some(([k,v])=>k==='关联填充' && v==='仅当前存在'));
  assert.ok(view.facts.some(([k,v])=>k==='其余记录' && v==='1 条仅序号变化'));
  assert.match(view.warnings.join(''),/无法判定/);
  const via=inspect({record_type:'VIA',target_relation:'removed',derived_relation:null,net_relation:'removed',
    before_records:147,current_records:144},'remove');
  assert.ok(via.facts.some(([k,v])=>k==='网络与默认规则' && v==='仅备份中存在'));
  assert.equal(inspect({record_type:'LINE'}),null);
  assert.equal(inspect({other_renumbered:888}),null);
  assert.equal(inspect({id_source:null}),null);
  assert.equal(inspect({target_relation:'success'}),null);
  assert.equal(inspect({},'save_pages'),null);
});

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

test('a structure recheck keeps directory observations separate from the anchor page',()=>{
  const row={target_id_source:'result',relation:'matches_recorded_after',reason:null,target_present:true,
    type_matches:true,reuse_detected:false,matches_requested_name:true,matches_previous_name:null,
    links_match_recorded:true,added_pages_match:true,anchor_parent_matches:true,isolated_delta:true,
    inventory_relation:'matches_recorded_after'};
  const examine=patch=>compare({}, {operation:'add_board',removal_evidence:null,source_relation:'matches_before',
    structure_evidence:{...row,...patch}});
  const view=examine({});
  assert.equal(view.title,'与操作前相同');
  assert.ok(view.facts.some(([k,v])=>k==='目录对照' && v==='与回执目录相同'));
  assert.ok(view.notes.some(s=>s.includes('锚点图纸')));
  for (const change of [{target_id_source:'missing'},{added_pages_match:false},{reuse_detected:true},
      {matches_requested_name:false},{links_match_recorded:false},{target_present:false},{isolated_delta:false},
      {inventory_relation:'differs_from_both'}])assert.equal(examine(change),null);
  const after=examine({inventory_relation:'differs_from_both',relation:'inventory_changed',isolated_delta:false,added_pages_match:false});
  assert.ok(after.facts.some(pair=>pair[1]==='目录另有变化'));
  const unknown=examine({relation:'unverified',target_id_source:'missing',target_present:null,type_matches:null,
    links_match_recorded:null,isolated_delta:null,reuse_detected:null,added_pages_match:null,
    matches_requested_name:null,reason:'missing',inventory_relation:'differs_from_before'});
  assert.match(unknown.warnings.join(''),/没有确切目标标识/);
});
