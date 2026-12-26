'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { model, page } = require('./results.js');

test('multi-page device previews match each slot to a page and distinguish the first pin list', () => {
  const request = { name:'测试器件', page:'甲', project:{pages:[{title:'甲'}, {title:'乙'}]},
    x:5, y:10, value:'A', designator:'J1', terminals:[{number:'01'}],
    additional_instances:[{page:'乙', designator:'J2', x:5, y:10, value:'B'}] };
  const instances = [
    {document_id:'a', component_id:'c1', value_attribute_id:'v1', designator:'J1', x:5, y:10},
    {document_id:'b', component_id:'c2', value_attribute_id:'v2', designator:'J2', x:5, y:10}
  ];
  const v = { request, applied:false, expires_unix:1000, plan_id:'1000-'+'a'.repeat(64),
    device_id:'dev', units:{sheet:'10 mil', symbol:'10 mil', footprint:'mil'},
    terminals:[{number:'01'}], pages:[{document_id:'a',title:'甲'},{document_id:'b',title:'乙'}],
    instances, document_id:'a', component_id:'c1', value_attribute_id:'v1' };
  const run = changes => model('file.design_preview', {...v,...changes});
  const view = run({});
  assert.equal(view.range,'尚未写入');
  assert.match(view.notes.join(' '), /首件 J1/);
  assert.deepEqual(view.rows[1], [['J2','B'],['乙','(5, 10)'],['c2']]);
  for (const changes of [{document_id:'a'}, {component_id:'c1'}, {designator:'J1'}, {x:4}]) {
    assert.equal(run({instances:[instances[0], {...instances[1], ...changes}]}),null);
  }
  for (const changes of [{applied:true}, {terminals:[]}, {instances:[]}, {component_id:'c2'},
      {device_id:''}, {expires_unix:1001}, {request:null}]) assert.equal(run(changes), null);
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
