'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {result}=require('./board_compare.js');
const {boundReadPage}=require('./read_page.js');
const digest='a'.repeat(64);
const editor={project:'示例',project_id:'project',window_id:digest};
const scope={direction:'schematic_to_pcb',applied:false,saved:false,executable:false,footprint_geometry_compared:false,
  unnumbered_mounting_holes_excluded:2,routed_copper_compared:false};
const a={...editor,board_id:'b',pcb_id:'pcb',capture_id:'net-42-'+digest,limit:1,view:'changes',change_category:'candidate'};
const coverage={parts:2,terminal_observations:6,omitted_unscoped_parts:0};
const v={...a,editor,change_scope:scope,schematic_coverage:coverage,pcb_coverage:coverage,page_id:'p',schematic_id:'s',
  captured_at:42,expires_at:942,snapshot_id:digest,schematic_revision:digest,pcb_revision:digest,simultaneous:false,
  electrical_verified:false,total:2,offset:0,next_offset:1,unfiltered_category_counts:{candidate:2,unknown:1},
  items:[{category:'candidate',kind:'terminal',status:'pin_net_change_candidate',schematic_designator:'R1',
    number:'01',schematic_value:'OUT',pcb_value:'IN',evidence:{pcb_declarations:{nets:['IN']}}}]};
const id='board.compare_netlist';
test('变更清单保留前导零、网络声明和筛选外的统计，续查锁定快照',()=>{
  const m=result(id,v,a);
  assert.equal(m.rows[0][0][1],'端子 01');
  assert.equal(m.rows[0][4][0],'IN');
  assert.deepEqual(m.facts.at(-1),['全部 · 证据不足',1]);
  assert.deepEqual(boundReadPage(id,a,v),{...a,offset:1,expected_snapshot:digest});
});
test('精确状态绑定本次回显和每一行，其他视图不能带此筛选续页',()=>{
  const change_status='pin_net_change_candidate';
  const args={...a,change_status}, reply={...v,change_status,unfiltered_status_counts:{[change_status]:2,reference_unverified:1}};
  assert.match(result(id,reply,args).range,/引脚网络差异/);
  assert.deepEqual(boundReadPage(id,args,reply),{...args,offset:1,expected_snapshot:digest});
  for(const [input,output] of [
    [a,reply],[args,v],[{...args,change_status:'reference_change_candidate'},reply],
    [args,{...reply,items:[{...v.items[0],status:'reference_change_candidate'}]}],
    [{...args,view:'all',change_category:null},{...reply,view:'all'}]
  ]){
    assert.equal(result(id,output,input),null);
    assert.equal(boundReadPage(id,input,output),null);
  }
});
test('跨库引用保留完整端子统计，不把范围声明说成漏件',()=>{
  const t={number_groups:3,paired_terminals:3,net_agree:2,net_differ:0,unverified:1,both_empty:1,
    unknown_number_observations:0,incomplete_inventories:0};
  const change_scope={...scope,paired_components:1,unpaired_schematic_components:0,unpaired_pcb_components:0,subset_only:true,
    terminal_evidence:t,schematic_subset:true,schematic_omitted:0,pads_part_table_present:true,opaque_pads_part_entries:0};
  const r={category:'unknown',kind:'component',status:'footprint_namespace_differs',schematic_designator:'U1',
    evidence:{same_designator:true,terminal_evidence:t}};
  const reply={...v,items:[r],change_scope,unfiltered_category_counts:{unknown:2}};
  const request={...a,change_category:'unknown'};
  const m=result(id,reply,request);
  assert.match(m.rows[0][4].join(' '),/一致 2.*待核实 1/);
  assert.match(m.notes.join(' '),/采集范围/);
  assert.equal(result(id,{...reply,change_scope:{...change_scope,terminal_evidence:{...t,net_agree:3}}},request),null);
});

test('项目别名两次返回同一来源只供核对，不能升级为封装关联',()=>{
  const footprint_alias={pairs:1,same_asset_id:1,project_marker_side:{schematic:1,pcb:0,neither:0},
    metadata_state:{matches_other_reference:1,owner_differs:0,unverified:0,not_applicable:0}};
  const change_scope={...scope,paired_components:1,footprint_alias};
  const alias={same_asset_id:true,project_marker_side:'schematic',metadata_state:'matches_other_reference',
    metadata_observations:2,association_verified:false};
  const show=(patch={},counts=change_scope,data={})=>{
    const r={category:'unknown',kind:'component',status:'footprint_namespace_differs',schematic_designator:'U1',
      schematic_value:{library_id:'project',id:'abc'},pcb_value:{library_id:'source',id:'abc'},
      evidence:{matched_by:'unique_id',geometry_compared:false,footprint_alias:{...alias,...patch}}};
    return result(id,{...v,...data,items:[r],change_scope:counts,unfiltered_status_counts:{footprint_namespace_differs:1},
      unfiltered_category_counts:{unknown:2}},{...a,change_category:'unknown'});
  };
  const m=show();
  assert.match(m.rows[0][4].join(' '),/封装编号相同.*两次匹配/);
  assert.match(m.notes.join(' '),/不能证明封装的几何/);
  for(const patch of [{same_asset_id:false},{project_marker_side:'pcb'},{metadata_observations:1},
      {association_verified:true},{metadata_state:'owner_differs'}])assert.equal(show(patch),null);
  assert.equal(show({},{...change_scope,footprint_alias:{...footprint_alias,pairs:2}}),null);

  const yes={...coverage,project_definitions_requested:true,project_definitions:1};
  const data={schematic_coverage:yes,pcb_coverage:yes};
  const withCounts=d=>({...change_scope,footprint_alias:{...footprint_alias,project_definition_state:d}});
  const ok={matches:1,differs:0,not_compared:0};
  const matches={project_definition_state:'matches'};
  const same=show(matches,withCounts(ok),data);
  assert.match(same.rows[0][4].join(' '),/引用同一份工程库定义/);
  assert.match(same.rows[0][1].join(' '),/证据不足/);
  assert.match(same.notes.join(' '),/库标识仍不同/);
  const differs=show({project_definition_state:'differs'},withCounts({...ok,matches:0,differs:1}),data);
  assert.match(differs.rows[0][4].join(' '),/工程库定义不同/);
  assert.match(differs.warnings.join(' '),/工程库定义不同/);
  assert.ok(show({project_definition_state:'not_compared'},withCounts({...ok,matches:0,not_compared:1}),data));
  for(const broken of [{...ok,differs:1},{...ok,matches:'1'},{...ok,matches:-1,not_compared:2},
      {...ok,matches:0.5,not_compared:0.5},{...ok,other:0},{matches:1,differs:0}])
    assert.equal(show(matches,withCounts(broken),data),null);
  for(const patch of [{},{project_definition_state:'unknown'},{project_definition_state:'differs'},
      {...matches,association_verified:true}])assert.equal(show(patch,withCounts(ok),data),null);
  assert.equal(show(matches,change_scope,data),null);
  assert.equal(show(matches,withCounts(ok),{...data,pcb_coverage:{...yes,project_definitions:0}}),null);
  assert.equal(show(matches,withCounts(ok),{...data,schematic_coverage:coverage}),null);
});

test('封装诊断将已加载实例未命中与封装读取不完整分开，不展示未纳入的记录',()=>{
  const request={...editor,board_id:'b',page_id:v.page_id,schematic_id:v.schematic_id};
  const counts={observed:0,uid_missing:0,identity_conflict:0,identity_ambiguous:0,
    loaded_instance_not_found:1,reference_unavailable:1};
  const examples={uid_missing:[],identity_conflict:[],identity_ambiguous:[],
    loaded_instance_not_found:['U2'],reference_unavailable:['R15']};
  const read=d=>result('board.capture_schematic',{...v,revision:digest,coverage,
    footprint_diagnostics:{included:2,omitted:0,counts,examples,...d}},request);
  const report=read({});
  assert.match(report.warnings.join(' '),/已加载的实例中未找到.*U2.*封装引用不完整.*R15/);
  assert.match(report.notes.join(' '),/未命中实例不能证明缺少封装/);
  for(const bad of [{included:0},{omitted:1},{counts:{...counts,observed:1}},
      {examples:{...examples,identity_conflict:['D1']}},{examples:{...examples,loaded_instance_not_found:['other page']}}])
    assert.equal(read(bad),null);
});

test('定义核对须符合采集参数、器件总数和视图，旧响应只按原有证据展示',()=>{
  const capture='board.capture_schematic';
  const args={...editor,board_id:'b',page_id:v.page_id,schematic_id:v.schematic_id};
  const yes={...coverage,project_definitions_requested:true,project_definitions:1};
  const off={...coverage,project_definitions_requested:false,project_definitions:0};
  const read=(params,coverage)=>result(capture,{...v,revision:digest,coverage},{...args,...params});
  assert.ok(read({},coverage));
  assert.ok(read({check_project_footprints:false},off));
  assert.ok(read({check_project_footprints:true},yes));
  for(const params of [{},{check_project_footprints:false},{check_project_footprints:1}])assert.equal(read(params,yes),null);
  for(const bad of [coverage,off,{...yes,project_definitions_requested:1},{...yes,project_definitions:3},
      {...yes,project_definitions:0.5},{...yes,project_definitions_requested:false}])
    assert.equal(read({check_project_footprints:true},bad),null);
  for(const bad of [{...off,project_definitions:1},{...yes,project_definitions:3},{...coverage,project_definitions:0}])
    assert.equal(read({},bad),null);
  const both={...v,schematic_coverage:yes,pcb_coverage:yes};
  assert.ok(result(id,both,a));
  assert.equal(result(id,{...both,pcb_coverage:off},a),null);
  const report={...both,view:'components',total:0,next_offset:null,items:[]};
  const ordinary={...a,view:'components',change_category:null};
  assert.ok(result(id,{...report,pcb_coverage:off},ordinary));
  assert.equal(result(id,report,ordinary),null);
});

test('变更清单不接纳可执行标记或跨类别行',()=>{
  assert.equal(result(id,{...v,change_scope:{...scope,executable:true}},a),null);
  assert.equal(result(id,v,{...a,change_category:'unknown'}),null);
  assert.equal(boundReadPage(id,{...a,change_category:'ambiguous'},v),null);
});

test('源网络冲突与跨库引用均保留，不能据此建议换件',()=>{
  const r={...v.items[0],category:'ambiguous',status:'pcb_pad_assignment_conflict',
    evidence:{...v.items[0].evidence,pad_assignment:{status:'net_conflict',net:'OTHER'}}};
  const m=result(id,{...v,items:[r],unfiltered_category_counts:{ambiguous:2,unknown:1},
    unfiltered_status_counts:{footprint_namespace_differs:1}},{...a,change_category:'ambiguous'});
  assert.equal(m.rows[0][4][1],'板源 · OTHER');
  assert.match(m.notes.join(' '),/尚不能据此判断需要换封装/);
});
