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
