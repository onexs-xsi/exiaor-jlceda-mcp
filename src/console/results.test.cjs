'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { model, page } = require('./results.js');

test('修订对照按两个快照显示更改前后与省略项',()=>{
  const a={path:'/source',other_path:'/copy',view:'revisions'};
  const b='b'.repeat(64),d='d'.repeat(64);
  const side=(line,width)=>({file:'PCB/A',line,data_sha256:b,document_conflicts:0,omitted_fields:[],fields:{width}});
  const row={change:'modified',category:'pcb_line',doc_type:'PCB',record_type:'LINE',record_id:'line1',
    coordinate_unit:'mil',changed_fields:['width'],other_changed_fields:0,before:side(1,6),after:side(4,8)};
  const v={total:1,offset:0,items:[row],next_offset:null,view:'revisions',
    before:{entry:'original.eprj3',sha256:b},after:{entry:'after.eprj3',sha256:d},
    summary:{records:2,revisions:1,unprojected_records:1,conflicts:0}};
  const read=(response=v,args=a)=>model('file.diff',response,args);
  assert.deepEqual(read().rows[0].slice(1).map(c=>c[0]),['线宽  6','线宽  8']);
  assert.equal(read(v,{...a,expected_other_sha256:b}),null);
  assert.equal(read({...v,items:[{...row,category:'page_meta'}]}),null);
  row.after.fields={};
  row.after.omitted_fields=['width'];
  assert.match(read().rows[0][2][0],/已省略/);
});

test('只请求第 101 页时，覆盖摘要先显示所查页并保留页序，数量留给分页面板',()=>{
  const pages=Array.from({length:101},(_,i)=>({name:'图页'+i,page_id:'p'+i,page_number:i+1,status:i===100?'included':'not_requested'}));
  const data={page:{schematic_id:'s'},schematic:{id:'s'},view:'summary',items:[],offset:0,total:0,next_offset:null,
    scope:{electrical_connectivity_verified:false},coverage:{pages,parent_pages:101,included:1,not_requested:100,changed:0,partial:0,unavailable:0},
    counts:{parts:2,wires:3,labels:0,symbols:0}};
  const result=model('schematic.index',data);
  assert.equal(result.headers.length,2);
  assert.equal(result.rows[0][0][1],'p100');
  assert.equal(result.rows[0][0][2],'页序 101');
  assert.equal(pages[0].page_id,'p0');
});

test('交付清单一致且有未识别项时展示覆盖不足，拒绝自相矛盾的通过标记',()=>{
  const digest='a'.repeat(64);
  const v={view:'differences',items:[],offset:0,total:0,next_offset:null,counts:{same:2,added:0,changed:0,missing:0},
    recognized_match:true,verified:false,coverage_complete:false,expected_ignored_entries:0,actual_ignored_entries:3,
    expected_sha256:digest,actual_sha256:digest,manifest_sha256:digest};
  assert.match(model('file.verify',v).title,/覆盖不完整/);
  assert.equal(model('file.verify',{...v,verified:true}),null);
  assert.equal(model('file.verify',v,{manifest_sha256:'b'.repeat(64)}),null);
});

test('核对要求显示实际料号与未定的引脚，不擅自判为符合',()=>{
  const v={project:{name:'示例',sha256:'a'.repeat(64)},items:[
    {index:0,status:'mismatch',check:{kind:'material',document_id:'a',designator:'R1',supplier_part:'C1'},
      fields:{supplier_part:{actual:'C2',status:'mismatch'}}},
    {index:1,status:'unknown',check:{kind:'pin',document_id:'a',designator:'R1',pin_number:'01',net:'GND'}}],
    offset:0,total:2,next_offset:null,summary:{matched:0,mismatch:1,unknown:1,ambiguous:0,conflict:0,missing:0},all_matched:false};
  const m=model('file.requirements',v);
  assert.match(m.rows[0][2][0],/C2/);
  assert.equal(m.rows[1][3][0],'证据不足');
  assert.equal(model('file.requirements',{...v,all_matched:true}),null);
});

test('装配对账保留全量统计、单项冲突及外部来源提示',()=>{
  const data={view:'items',pcb:{id:'A'},source:{bom:{origin:'user_selected_csv'},placement:{origin:'native_active_pcb'}},
    summary:{rows:10,manufacturing_verified:false,status_counts:{matched:9,side_conflict:1,duplicate:0,missing:0,excluded:0,unknown:0}},
    offset:0,total:1,next_offset:null,items:[{designator:'R1',board_side:'top',board_count:1,bom_count:1,placement_count:1,
      placement_sides:{top:0,bottom:1},status:'side_conflict',reasons:['side_conflict']}]};
  const result=model('pcb.assembly_compare',data);
  assert.equal(result.rows[0][2][0],'面冲突');
  assert.match(result.warnings[0],/物料表/);
  assert.ok(result.facts.some(([key,value])=>key==='一致'&&value==='9'));
  const path='/chosen/private-name.xlsx';
  const args={pcb_id:'A',project_id:'project',project:'示例工程',bom_xlsx:path,placement_csv:'/selected/positions.csv'};
  const book={origin:'user_selected_xlsx',format:'xlsx',encoding:null,delimiter:null,active_board_capture:false,
    rows:2,sha256:'a'.repeat(64)};
  const csv={origin:'user_selected_csv',format:'csv',active_board_capture:false,rows:4,sha256:'b'.repeat(64)};
  const v={...data,editor:{project_id:'project',project:'示例工程'},source:{bom:book,placement:csv}};
  const mixed=model('pcb.assembly_compare',v,args);
  assert.equal(mixed.warnings.length,2);
  assert.match(mixed.warnings[0],/物料表.*本机 XLSX/);
  assert.match(mixed.warnings[1],/贴片表.*本机 CSV/);
  assert.match(mixed.notes.join(' '),/物料表原文件 SHA-256.*单个可见工作表/);
  assert.doesNotMatch(JSON.stringify(mixed),/private-name|positions.csv|工作表名称/);
  for(const patch of [{pcb_id:'stale'},{bom_csv:'/chosen/other.csv'},{placement_xlsx:path},{bom_xlsx:null}])
    assert.equal(model('pcb.assembly_compare',v,{...args,...patch}),null);
  const twoBooks={...v,source:{bom:book,placement:book},items:[],total:0,view:'summary'};
  assert.ok(model('pcb.assembly_compare',twoBooks,{...args,placement_csv:null,placement_xlsx:path}));
  for(const patch of [{format:'csv'},{delimiter:'tab'},{encoding:'utf-8'},{active_board_capture:true}])
    assert.equal(model('pcb.assembly_compare',{...v,source:{bom:{...book,...patch},placement:csv}},args),null);
  data.summary.manufacturing_verified=true;
  assert.equal(model('pcb.assembly_compare',data),null);
});

test('跨页摘要列出未取得页，分部和带前导零的引脚仍保留来源',()=>{
  const source={page:{id:'p',schematic_id:'s'},schematic:{id:'s',name:'模块'},view:'summary',items:[],
    total:0,offset:0,next_offset:null,scope:{electrical_connectivity_verified:false},
    coverage:{parent_pages:2,included:1,partial:0,unavailable:1,changed:0,not_requested:0,
      pages:[{page_id:'p',name:'信号',status:'included'},{page_id:'q',name:'电源',status:'unavailable'}]},
    counts:{parts:1,wires:1,symbols:0,labels:1}};
  const result=model('schematic.index',source);
  assert.equal(result.rows.length,2);
  assert.ok(result.warnings.length);
  const items=[{page_id:'p',component_id:'a',unit:'B',designator:'U1',pin_id:'abc',pin_number:'01'}];
  const pins=model('schematic.index',{...source,view:'pins',total:1,items});
  assert.equal(pins.rows[0][1][0],'01');
  assert.equal(pins.rows[0][2][0],'信号');
});

test('file design and wiring tables forward the actual submission and fail closed without evidence', () => {
  const submitted = { request: { page:'selected' } };
  const payload = { verified: true };
  for (const id of ['file.design_preview','file.design','file.wiring_preview','file.wiring']) {
    assert.equal(model(id, payload, submitted), null);
    try {
      globalThis.designEvidence = (tool, data, input) => {
        assert.equal(data, payload);
        assert.equal(input, submitted);
        return { tool };
      };
      assert.deepEqual(model(id, payload, submitted), { tool:id });
    } finally { delete globalThis.designEvidence; }
  }
});

const rows = (view, items, extra = {}) => ({ view, items, total: items.length, offset: 0, next_offset: null, ...extra });
const system = { source: 'system', missing: [], may_have_more: false, page: null };
const device = { source: 'system', id: 'device', name: '双单元', sub_parts: ['A', 'B'] };
const part = { device, units: { symbol: '10 mil', footprint: 'mil', rotation: 'deg' } };
const sheet = { page: { id: 'sheet' }, units: { xy: '10 mil', rotation: 'deg' } };
const pcb = { pcb: { id: 'board' }, geometry_unit: 'mil', angle_unit: 'degree' };
const project = { name: '示意工程', conflicts: 1 };
const review = { project, summary: { pages: 5, components: 17, duplicate_designators: 1, conflicted_pages: 1,
  missing_or_unknown_designators: 2, ambiguous_component_ids: 1 } };
const links = { project, units: { coordinates: '10 mil' },
  summary: { pages: 2, groups: 3, pins: 4, segments: 5, issues: 2, pins_without_endpoint: 1 } };

test('unsupported actions, views, malformed pages and failures pass through to JSON', () => {
  const v = rows('selection', [{ id: 'p' }], sheet);
  for (const id of ['', 'constructor', '__proto__', 'schematic.apply', 'file.unknown']) {
    assert.equal(model(id, v), null);
  }
  for (const patch of [
    { view: 'future' }, { view: 'toString' }, { next_offset: 5 }, { items: [null] }, { items: [{}] },
    { issue: 'page_changed' }, { ok: false }, { state: 'unknown' }, { total: 2 }, { units: {} }
  ]) assert.equal(model('schematic.page', { ...v, ...patch }), null);
});

test('library search distinguishes missing exact codes from a possible next keyword page', () => {
  const item = { device_id: 'd1', part: 'C123', name: '<b>原样文本</b>', spec: { zero: 0, flag: false } };
  const exact = model('parts.search', { ...system, items: [item], missing: ['C124'] });
  assert.match(exact.warnings.join(), /C124/);
  assert.deepEqual(exact.rows[0][1], ['<b>原样文本</b>', 'zero 0', 'flag 否']);
  const keyword = model('parts.search', { ...system, page: 2, items: [item], may_have_more: true });
  assert.match(keyword.range, /第 2 页/);
  assert.match(keyword.notes.join(), /可能/);
  assert.equal(model('parts.search', { ...system, items: [item], source: 'other' }), null);
});

test('unavailable geometry and unselected units never imply matched numbering', () => {
  const r = { pins: null, pads: 3, number_comparison: null };
  const partial = model('parts.inspect', rows('summary', [r], part));
  assert.deepEqual(partial.facts, [['引脚', '—'], ['焊盘', '3']]);
  assert.match(partial.warnings.join(), /未选择.*无法对照/);
  assert.equal(partial.rows.length, 0);
  const valid = { ...r, pins: 2, number_comparison: { pins_without_pad: ['01'], pads_without_pin: ['1'],
    duplicate_pins: [], duplicate_pads: ['B1'], unnumbered_pins: 0, unnumbered_pads: 0 } };
  const result = model('parts.inspect', rows('summary', [valid], part));
  assert.equal(result.rows[0][2][0], '01');
  assert.equal(result.rows[3][2][0], 'B1');
});

test('library pins and pads retain separate coordinate units and numeric zero', () => {
  const item = { number: 'A1', x: 0, y: -0.25, rotation: 0, length: 2, width: 1, height: 3 };
  const pins = model('parts.inspect', rows('pins', [item], part));
  const pads = model('parts.inspect', rows('pads', [item], part));
  assert.match(pins.notes.join(), /10 mil/);
  assert.match(pads.notes.join(), /为 mil/);
  assert.deepEqual(pins.rows[0][1], ['(0, -0.25)', '0°']);
  assert.equal(pads.rows[0][2][0], '1 × 3');
  assert.equal(model('parts.inspect', rows('pins', [item], { ...part, units: {} })), null);
});

test('schematic counts do not conflate ordinary parts and all components', () => {
  const data = { components: 9, parts: 6, flags: 2, wires: 4, distinct_wire_nets: 2, texts: 5, selected: 0 };
  const result = model({ id: 'schematic.page' }, rows('summary', [data], sheet));
  assert.deepEqual(result.facts.slice(0, 2), [['全部组件', '9'], ['普通器件', '6']]);
  assert.equal(result.facts.at(-1)[1], '0');
  const nets = model('schematic.page', rows('nets', [{ net: 'V', wires: 4 }], sheet));
  assert.match(nets.notes.join(), /不代表完整网表/);
});

test('PCB pad geometry uses only source-confirmed dimensions, never raw native tuples', () => {
  const unknown = { id: 'pad', layer: 1, shape: ['ELLIPSE', 1234, 45], shape_units: 'raw_native_unverified' };
  const confirmed = { ...unknown, id: 'pad2', shape: ['ELLIPSE', 1.27, 45],
    default_pad_evidence:{ status:'matched', reason:'matching_mixed_ellipse' },
    default_pad_mil: { type:'ELLIPSE', width: 50, height: 45 } };
  const result = model('pcb.inspect', rows('pads', [unknown, confirmed], pcb));
  assert.equal(result.rows[0][2][0], '—');
  assert.equal(result.rows[1][2][0], '50 × 45');
  assert.doesNotMatch(JSON.stringify(result), /1234/);
  const ambiguous = [
    {status:'unavailable',reason:'duplicate_native_id'}, {status:'conflict',reason:'number_mismatch'},
    {status:'matched',reason:'shape_mismatch'}, {status:'matched',reason:'__proto__'}, undefined
  ].map(default_pad_evidence=>({...confirmed,default_pad_evidence}));
  const r=model('pcb.inspect',rows('pads',ambiguous,pcb));
  assert.ok(r.rows.every(row=>row[2][0]==='—'));
  assert.match(r.rows[0][2][1],/重复/);
  assert.match(r.warnings.join(),/1 个焊盘/);
  const rounded={...confirmed,shape:['ELLIPSE',3.099,122],
    default_pad_evidence:{status:'matched',reason:'matching_rounded_mixed_ellipse'},
    default_pad_mil:{type:'ELLIPSE',width:122,height:122}};
  const roundedCell=model('pcb.inspect',rows('pads',[rounded],pcb)).rows[0][2];
  assert.equal(roundedCell[0],'122 × 122');
  assert.match(roundedCell[1],/舍入/);
  const outline = model('pcb.inspect', rows('outline', [], pcb));
  assert.match(outline.notes.join(), /未核验闭合/);
});

test('review keeps project-level conflict counts distinct from filtered rows and field provenance', () => {
  const data = { document_id: 's', id: 'item', designator: null, designator_source: 'invalid_designator',
    ambiguous_parent: true, page_conflicts: 1, fields: { Value: '10k', 'Supplier Part': null },
    sources: { Value: 'device', 'Supplier Part': 'uncertain_device' } };
  const result = model('file.review', rows('materials', [data], review));
  assert.match(result.range, /共 1 项/);
  assert.deepEqual(result.facts[1], ['组件', '17']);
  assert.match(result.warnings.join(), /冲突图页/);
  assert.match(result.rows[0][0].join(), /位号无效.*归属有歧义/);
  assert.deepEqual(result.rows[0][1], ['10k', '器件模板']);
  assert.equal(result.rows[0][2][1], '器件引用不确定');
});

test('file endpoint group zero, conflicting names and crossing evidence remain distinct', () => {
  const data = { document_id: 'p', group_id: 0, name_status: 'ambiguous', net: null, names: ['N1', 'N2'], segments: 2, pins: 0 };
  const nets = model('file.connections', rows('nets', [data], links));
  assert.deepEqual(nets.rows[0][0], ['—', '有歧义', 'N1、N2']);
  assert.deepEqual(nets.rows[0][1], ['0', '页 p']);
  assert.match(nets.notes.join(), /未验证电气连通/);
  const crossing = { document_id: 'p', kind: 'crossing', joins: false, segments: [0, 1], point: null };
  const contacts = model('file.connections', rows('contacts', [crossing], links));
  assert.equal(contacts.rows[0][2][0], '否');
  assert.match(contacts.warnings.join(), /issues/);
});

test('contacts can be traced to sheet-local pins and segments, including index zero', () => {
  const row = {document_id:'sheet', joins:false, point:[1,2]};
  const view = (id, entries) => model('file.connections', rows(id, entries, links));
  const contacts = view('contacts', [
    {...row, kind:'coincident_pins', pins:[0,2]},
    {...row, kind:'pin_on_interior', pin_index:0, segments:[1]}
  ]);
  assert.match(contacts.rows[0].flat().join(), /引脚索引 0、2/);
  assert.match(contacts.rows[1].flat().join(), /线段索引 1.*引脚索引 0/);
  assert.equal(view('contacts', [{...row, kind:'coincident_pins', pins:[0]}]), null);
  assert.equal(view('contacts', [{...row, kind:'pin_on_interior'}]), null);
  const pins = view('pins', [{...row, designator:'J3', pin_id:'pid', component_id:'cmp', pin_index:0,
    number:'01', contact:'no_wire_endpoint', pad_mapping:'number_match'}]);
  assert.match(pins.rows[0].flat().join(), /J3.*引脚 01.*引脚索引 0.*页 sheet.*实例 cmp.*引脚标识 pid/);
  const lines = view('segments', [{...row, segment_index:0, wire_id:'w', group_id:0, start:[1,2], end:[3,4]}]);
  assert.match(lines.rows[0].flat().join(), /w.*线段索引 0.*页 sheet/);
});

test('file pad evidence distinguishes absence of records from unsupported numbers', () => {
  const reasons = ['no_pad_records', 'no_numbered_pads', 'invalid_pad_number', 'unsupported_pin_position',
    'invalid_pin_number'];
  const issues = reasons.map(reason => ({ document_id: 'p', id: 'J1', reason }));
  const data = model('file.connections', rows('issues', issues, links));
  assert.deepEqual(data.rows.map(row => row[0][0]), [
    '未读到焊盘记录', '未读到带编号的焊盘', '存在无法解析的焊盘编号', '无法定位引脚',
    '引脚编号无法解析'
  ]);
});

test('table navigation covers only returned rows and leaves service offsets alone', () => {
  const items = Array.from({ length: 18 }, (_, n) => ({ id: 'id' + n }));
  const v = rows('selection', items, { ...sheet, total: 60, offset: 20, next_offset: 38 });
  const result = model('schematic.page', v);
  assert.match(result.range, /60.*21–38/);
  assert.equal(page(result.rows, 0).pages, 3);
  assert.equal(page(result.rows, 1).rows[0][0][0], 'id8');
  assert.equal(page(result.rows, 100).rows.length, 2);
  assert.equal(v.next_offset, 38);
  assert.equal(v.items.length, 18);
  const empty = model('schematic.page', rows('selection', [], { ...sheet, total: 2, offset: 4 }));
  assert.match(empty.notes.join(), /偏移量/);
});
