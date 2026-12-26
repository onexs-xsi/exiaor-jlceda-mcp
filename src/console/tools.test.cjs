'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  prepare, loadDefinition, fillTarget, fileChoice, effect, previewTarget, resultTarget, validateArgs, parse, formValue, setPath, sameValues
} = require('./tools.js');

// Only schema fragments and synthetic values. No host, DOM, files or transport.
const target = { project: '示意图', project_id: 'p', page_id: 'sheet', pcb_id: 'board', path: 'source' };
test('PCB DRC continuation pins the host observation and never refreshes', () => {
  const { drcPage } = require('./tools.js');
  const args={project:'Demo',limit:1};
  const first={mode:'run',editor:{project:'Demo',project_id:'pr'},pcb:{id:'b'},batch_id:'a'.repeat(64),
    source_stable:true,offset:0,next_offset:1,items:[{}],total:3};
  const next=drcPage(args,first);
  assert.deepEqual(next,{...args,mode:'last',project_id:'pr',pcb_id:'b',batch_id:first.batch_id,offset:1});
  const cached={...first,mode:'last',offset:1,next_offset:2};
  assert.deepEqual(drcPage(next,cached),{...next,offset:2});
  for(const edit of [{mode:'run'},{offset:0},{source_stable:false},{next_offset:3},{batch_id:null},
    {batch_id:'f'.repeat(64)},{pcb:{id:'other'}},{editor:{project:'Demo',project_id:'other'}}])
    assert.equal(drcPage(next,{...cached,...edit}),null);
  assert.deepEqual(args,{project:'Demo',limit:1});
});
const text = { type: 'string' };
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const info = (id, channel, inputSchema, tool = 'eda_read') => ({ id, channel, inputSchema, tool });
const start = (entry, args) => prepare(entry.id, '', entry, entry, args, target);

test('a verified file copy hands off only its returned directory and fingerprint', () => {
  const plan_id = '123-' + 'a'.repeat(64), path = '/copy', hash = 'b'.repeat(64);
  const result = { plan_id, output_dir: path, output_sha256: hash, verified: true, applied: true };
  for (const id of ['file.create','file.design','file.apply','file.wiring','file.board_apply']) {
    const project = { output_dir: path, path: '/source' };
    const submitted = { plan_id, request: id === 'file.design' ? { project } : project };
    assert.deepEqual(resultTarget(id, submitted, result),
      { view: 'files', initial: { path, expectedHash: hash } });
    for (const diff of [{ plan_id: 'other' }, { output_dir: '/source' }, { output_sha256: 'bad' },
        { applied: false }, { verified: false }, { code: 'verify_failed' }]) {
      assert.equal(resultTarget(id, submitted, { ...result, ...diff }), null);
    }
    assert.equal(resultTarget(id, submitted, { code: 'outcome_unknown' }, true), null);
    assert.equal(resultTarget('file.export', submitted, result), null);
  }
});

test('only a matching receipt can open the submitted project history', () => {
  const plan_id = '123-' + 'b'.repeat(64);
  const initial = { plan_id };
  const request = { project_id: 'project', page_id: 'page', pcb_id: 'pcb' };
  const data = { plan_id, request };
  const value = { plan_id, state: 'verified', verified: true, page_id: 'page', pcb_id: 'pcb' };
  for (const id of ['schematic.apply','project.page_apply','pcb.apply']) {
    assert.deepEqual(resultTarget(id, data, value), { view: 'records', initial: { ...initial, project_id: 'project' } });
    for (const change of [{ plan_id: 'other' }, { state: 'unknown' }, { project_id: 'other' },
        { page_id: null, pcb_id: null }]) assert.equal(resultTarget(id, data, { ...value, ...change }), null);
    const failed = Object.assign(new Error('check receipt'), { code: 'outcome_unknown' });
    assert.deepEqual(resultTarget(id, data, failed, true), { view: 'records', initial });
    assert.equal(resultTarget(id, data, { code: 'outcome_unknown', notSent: true }, true), null);
    assert.equal(resultTarget(id, data, { code: 'invalid_args' }, true), null);
  }
  const cancelled = { plan_id, state: 'cancelled', project_verified: false };
  assert.deepEqual(resultTarget('operation.cancel', initial, cancelled), { view: 'records', initial });
  for (const bad of ['04-', '18446744073709551616-', 'x-']) {
    const invalid = { plan_id: bad + 'a'.repeat(64) };
    assert.equal(resultTarget('operation.cancel', invalid, { ...cancelled, ...invalid }), null);
  }
});

test('execution follows the returned tool, refusing mismatched schemas', () => {
  const entry = info('server.info', 'local', obj({}));
  assert.equal(start(entry).writing, false);
  assert.equal(start(info('file.export', 'file', obj({ path: text }), 'eda_write')).writing, true);
  assert.throws(() => start({ ...entry, tool: 'write' }), /不一致/);
  for (const mismatch of [{ id: 'file.inspect' }, { channel: 'file' }, { tool: 'eda_write' }]) {
    assert.throws(() => prepare(entry.id, '', entry, { ...entry, ...mismatch }, {}, {}), /不一致/);
  }
  assert.throws(() => prepare(entry.id, 'add_wire', entry, entry, {}, {}), /不一致/);
});

test('prefill is limited to declared top-level fields of the selected channel', () => {
  const records = info('file.records', 'file', obj({ path: text, document_id: text }, ['path']));
  assert.deepEqual(start(records, { document_id: 'doc' }).args, { path: 'source', document_id: 'doc' });
  assert.deepEqual(start(records, { path: 'override' }).args, { path: 'override' });
  const local = info('operation.history', 'local', obj({ project_id: text }));
  assert.deepEqual(start(local).args, { project_id: 'p' });
  const cli = info('schematic.preview', 'cli', obj({ project: text, project_id: text, page_id: text }));
  assert.deepEqual(start(cli).args, { project: '示意图', project_id: 'p', page_id: 'sheet' });
  assert.deepEqual(start(cli, { project: '另一个示意图' }).args, { project: '另一个示意图' });
  assert.deepEqual(start(cli, { project_id: 'other' }).args, { project_id: 'other' });
  const { args, contextKeys } = start(cli, { page_id: '' });
  assert.equal(args.page_id, '');
  assert.equal(fillTarget(args, contextKeys, target, true), 1);
  assert.equal(args.page_id, 'sheet');
  assert.deepEqual(prepare(cli.id, '', cli, cli, {}, {}).args, {});
});

test('switching a file clears scoped input while preserving comparison and view settings', () => {
  const previous = { path: 'first', other_path: 'second', view: 'materials', limit: 10,
    offset: 20, document_id: 'd', record_id: 'p', output_dir: 'copy', change: { kind: 'line_width', line_id: 'l' } };
  assert.equal(fileChoice(previous,'path','first'), previous);
  assert.deepEqual(fileChoice(previous,'path','third'), {
    path: 'third', other_path: 'second', view: 'materials', limit: 10
  });
  assert.deepEqual(fileChoice(previous,'other_path','third','line_width'), {
    path: 'first', other_path: 'third', view: 'materials', limit: 10, change: {kind:'line_width'}
  });
  assert.equal(previous.change.line_id, 'l');
});

test('page and schematic IDs must belong to the same target before filling blanks', () => {
  const keys=['project_id','page_id','schematic_id'];
  const target={project_id:'verified',page_id:'p1',schematic_id:'s1'};
  const data={page_id:'p2'};
  assert.equal(fillTarget(data, keys, target), 0);
  assert.deepEqual(data,{page_id:'p2'});
  const aligned={page_id:'p1'};
  assert.equal(fillTarget(aligned, keys, target), 2);
  assert.deepEqual(aligned,target);
});

test('rule checks and active document changes describe the actual side effects', () => {
  assert.match(effect('pcb.drc',{}), /刷新/);
  assert.match(effect('pcb.drc',{mode:'last'}), /只读取/);
  assert.match(effect('schematic.drc',{}), /不保存/);
  const impact = (kind, net, save) => effect('pcb.apply', {request:{change:{kind,net},save}});
  assert.match(impact('add_npth_pad', undefined, true), /未分配网络.*整份/);
  assert.match(impact('add_npth_pad', undefined, false), /多层焊盘.*非金属化圆孔.*mil/);
  assert.match(impact('add_pour_rect', 'GND', false), /定义.*不重新铺铜/);
  assert.match(impact('add_via', 'GND', true), /顶底信号层.*活动铜层.*未锁定/);
  assert.match(effect('pcb.export',{format:'gerber_zip'}), /非金属化.*没有识别到钻孔文件/);
  assert.match(impact('add_via', '', false), /未分配网络.*不自动保存/);
  assert.doesNotMatch(impact('add_track','GND',true), /未分配网络/);
  const removal = primitive => effect('pcb.apply', {request:{change:{kind:'remove',primitive}}});
  for (const item of ['npth_pad','copper_line','through_via']) {
    assert.match(removal(item), /空网络.*一并移除.*默认规则/);
  }
  assert.doesNotMatch(removal('silkscreen_text'), /默认规则/);
  assert.match(effect('schematic.apply',{request:{change:{kind:'replace_part'},save:true}}), /换件.*整份/);
});

test('saving a whole page needs an explicit true for replacement and save actions', () => {
  const entry = info('schematic.preview', 'cli', obj({
    change: { type: 'object' }, save: { type: 'boolean', default: false }
  }, ['change']));
  for (const kind of ['save_document', 'replace_part', 'add_part']) {
    const change = { kind };
    const focused = prepare(entry.id, kind, entry, { ...entry, kind }, {}, {});
    assert.equal(focused.active.find(f => f.key === 'save').required, kind !== 'add_part');
    assert.equal(focused.args.save, undefined);
    for (const state of [focused, start(entry)]) {
      validateArgs(state.active, { change, save: true });
      for (const data of [{ change }, { change, save: false }, { change, save: 'true' }]) {
        if (kind !== 'add_part') assert.throws(() => validateArgs(state.active, data), /save.*整个图页/);
        else if (typeof data.save !== 'string') validateArgs(state.active, data);
      }
    }
  }
});

test('optional kind filters are not operations, required enum alternatives are', () => {
  const kind = { oneOf: [{ const: 'add_page' }, { const: 'rename_page' }] };
  const documents = info('project.documents', 'cli', obj({ kind: { enum: ['page', 'pcb'] } }, []));
  assert.deepEqual(start(documents).kinds, []);
  const pages = info('project.page_preview', 'cli', obj({ kind }));
  assert.deepEqual(start(pages).kinds, ['add_page', 'rename_page']);
  const focus = { ...pages, kind: 'add_page', inputSchema: obj({ kind: { oneOf: [kind.oneOf[0]] } }) };
  assert.deepEqual(prepare(pages.id, focus.kind, pages, focus, {}, {}).args, { kind: 'add_page' });
});

test('a direct operation fetches its branch only, with a full definition on demand', async () => {
  const id = 'project.page_preview', kind = 'add_page';
  const entry = info(id, 'cli', obj({ kind: { enum: [kind, 'rename_page'] } }));
  const focus = { ...entry, kind, inputSchema: obj({ kind: { const: kind } }) };
  const calls = [];
  const ui = { async call(route, payload) {
    assert.equal(route, 'schema');
    calls.push(payload);
    return payload.kind ? focus : entry;
  }};
  const direct = await loadDefinition(ui, id, kind);
  assert.deepEqual(calls, [{ id, kind }]);
  const first = prepare(id, kind, direct.full, direct.info, {}, {});
  assert.deepEqual(first.args, { kind });
  assert.deepEqual(first.kinds, [kind]);
  const expanded = await loadDefinition(ui, id, '', direct.full);
  assert.deepEqual(calls, [{ id, kind }, { id }]);
  const next = await loadDefinition(ui, id, kind, expanded.full);
  assert.deepEqual(prepare(id, kind, next.full, next.info, {}, {}).kinds, [kind, 'rename_page']);
  assert.equal((await loadDefinition(ui, id, '', next.full)).info, entry);
  assert.deepEqual(calls, [{ id, kind }, { id }, { id, kind }]);
  assert.throws(() => prepare(id, '', focus, focus, {}, {}), /不一致/);
  assert.throws(() => prepare(id, kind, undefined, entry, {}, {}), /不一致/);
  assert.throws(() => prepare(id, 'rename_page', undefined, focus, {}, {}), /不一致/);
});

test('focused drawing preserves both discriminators and required nested fields', () => {
  const add = obj({ kind: { const: 'add_wire' }, points: { type: 'array' }, net: text });
  const remove = obj({ kind: { const: 'remove_wire' }, id: text });
  const drawing = obj({ kind: { const: 'drawing' }, edit: { $ref: '#/$defs/Drawing' } });
  const schema = choices => ({
    ...obj({ project: text, change: { $ref: '#/$defs/Change' } }),
    $defs: { Change: { oneOf: [drawing] }, Drawing: { oneOf: choices } }
  });
  const full = info('schematic.preview', 'cli', schema([add, remove]));
  const focus = { ...full, kind: 'add_wire', inputSchema: schema([add]) };
  const seed = { change: { edit: { net: 'N1' } } };
  const { active, args, kinds } = prepare(full.id, focus.kind, full, focus, seed, target);
  assert.deepEqual(kinds, ['drawing', 'add_wire', 'remove_wire']);
  assert.deepEqual(args.change, { kind: 'drawing', edit: { kind: 'add_wire', net: 'N1' } });
  assert.deepEqual(seed, { change: { edit: { net: 'N1' } } });
  assert.throws(() => validateArgs(active, args), /change\.edit\.points/);
  setPath(args, ['change', 'edit', 'points'], [[0, 0], [3, 0]]);
  validateArgs(active, args);
  args.change.edit.kind = 'remove_wire';
  assert.throws(() => validateArgs(active, args), /聚焦操作/);
});

test('existing apply requests stay intact, even with incomplete nested fields', () => {
  const request = obj({ path: text, change: obj({ kind: { const: 'silk_text' } }) });
  const apply = info('file.board_apply', 'file', obj({ request, plan_id: text }), 'eda_write');
  const seed = { request: { change: {} }, plan_id: 'token' };
  const state = start(apply, seed);
  assert.equal(state.planned, true);
  assert.deepEqual(state.contextKeys, []);
  assert.deepEqual(state.args, seed);
  assert.throws(() => validateArgs(state.active, state.args), /request\.path/);
});

test('preview transfer accepts only live, unapplied, matching requests and known destinations', () => {
  const request = { path: 'source', document_id: 'doc', output_dir: 'out',
    change: { kind: 'add_wire', start: [0, 0], end: [5, 0], net: 'N1' } };
  const result = { request, plan_id: 'token', expires_unix: 60, applied: false };
  const transfer = (patch, current = request) =>
    previewTarget('file.wiring_preview', false, { ...result, ...patch }, request, current, 10);
  assert.deepEqual(transfer({}), { id: 'file.wiring', args: { request, plan_id: 'token' } });
  const sheet = { project: '示意图', project_id: 'p', page_id: 'sheet',
    change: { kind: 'add_text', x: 0, y: 0, text: '说明' } };
  const normalized = { ...result, request: { ...sheet, save: false } };
  assert.deepEqual(previewTarget('schematic.preview', false, normalized, sheet, sheet, 10),
    { id: 'schematic.apply', args: { request: normalized.request, plan_id: 'token' } });
  for (const patch of [
    { request: [] }, { request: { ...request, path: 'other' } }, { plan_id: ' ' },
    { request: { ...request, change: { kind: 'remove_wire' } } },
    { expires_unix: 10 }, { expires_unix: undefined }, { applied: true }, { applied: undefined }
  ]) assert.equal(transfer(patch), null);
  assert.equal(transfer({}, { ...request, change: { kind: 'remove_wire' } }), null);
  assert.equal(previewTarget('file.wiring_preview', true, result, request, request, 10), null);
  assert.equal(previewTarget('file.inspect', false, result, request, request, 10), null);
});

function boardPlan(change, before, save = false) {
  const digest = 'b'.repeat(64);
  const editor = { project: '示意图', project_id: 'p', mode: 'OFFLINE', editor_version: '4' };
  return { request: { project: editor.project, project_id: editor.project_id, pcb_id: 'b', change, save },
    before, applied: false, editor, pcb: { id: 'b' }, expires_unix: 60, plan_id: '60-' + digest, revision: digest,
    units: { length: 'mil', rotation: 'degree' }, save_scope: save ? 'entire_active_pcb_including_pending_edits' : 'none',
    may_initialize_unassigned_net: false };
}
const boardTransfer = (submission, result) =>
  previewTarget('pcb.preview', false, result, submission, submission, 10);

test('PCB previews bind the active board, plan, units, save scope and empty-net behavior', () => {
  const via = { kind:'add_via', net:'', at:{x:100,y:20}, diameter:24, hole_diameter:12 };
  const v = { ...boardPlan(via, null), may_initialize_unassigned_net:true };
  const submitted = { ...v.request };
  delete submitted.save;
  assert.deepEqual(boardTransfer(submitted,v), { id:'pcb.apply', args:{ request:v.request, plan_id:v.plan_id } });
  const saved = { ...boardPlan(via, null, true), may_initialize_unassigned_net:true };
  assert.equal(boardTransfer(saved.request, saved).id, 'pcb.apply');
  assert.equal(boardTransfer(submitted, saved), null);
  for (const patch of [
    { editor:{ ...v.editor, project:'other' } }, { editor:{ ...v.editor, project_id:'other' } },
    { pcb:{ id:'other' } }, { units:{ ...v.units, length:'mm' } }, { units:{ ...v.units, rotation:'rad' } },
    { before:{} }, { revision:'not-a-hash' }, { expires_unix:61 }, { may_initialize_unassigned_net:false },
    { save_scope:saved.save_scope }, { code:'no_active_pcb' }, { request:{ ...v.request, extra:true } }
  ]) assert.equal(boardTransfer(submitted, { ...v, ...patch }), null);
});

test('PCB removals use exact unlocked board targets and only verified source pad dimensions', () => {
  const before = { id:'p', type:'Pad', scope:'direct_pcb', locked:false, layer:12, net:'', plated:false,
    shape:['ELLIPSE',1.016,40], shape_units:'raw_native_unverified', hole:['ROUND',20],
    default_pad_mil:{type:'ELLIPSE',width:40,height:40}, may_remove_unused_unassigned_net:true };
  const v = boardPlan({ kind:'remove', primitive:'npth_pad', id:'p' }, before);
  assert.equal(boardTransfer(v.request,v).id,'pcb.apply');
  for (const patch of [{id:'other'}, {type:'Via'}, {scope:null}, {locked:true}, {locked:null},
    {layer:1}, {net:'GND'}, {plated:true}, {may_remove_unused_unassigned_net:false}]) {
    assert.equal(boardTransfer(v.request,{ ...v, before:{ ...before,...patch } }),null);
  }
  const note = effect('pcb.preview', v.request, before);
  assert.match(note, /单位未经核实.*40 × 40 mil/);
  assert.doesNotMatch(note, /1\.016/);
  assert.doesNotMatch(effect('pcb.preview',v.request,{...before,default_pad_mil:null}), /1\.016|宽高/);
  const line = boardPlan({kind:'remove',primitive:'copper_line',id:'p'},
    {id:'p', type:'Line', scope:'direct_pcb', locked:false, layer:15, net:'GND', may_remove_unused_unassigned_net:false});
  assert.equal(boardTransfer(line.request,line).id,'pcb.apply');
  assert.doesNotMatch(effect('pcb.preview',line.request,line.before), /一并移除/);
  const move = boardPlan({kind:'move_component',id:'c',at:{x:1,y:2},rotation:0},
    {id:'c', type:'Component', locked:false, layer:2, at:{x:0,y:0}, rotation:0});
  assert.equal(boardTransfer(move.request,move).id,'pcb.apply');
  for (const patch of [{id:'other'}, {locked:true}, {layer:3}]) {
    assert.equal(boardTransfer(move.request,{...move,before:{...move.before,...patch}}),null);
  }
});

test('JSON rejects duplicate decoded keys and numbers that would change in transit', () => {
  assert.throws(() => parse('{"x":[{"a":0,"\\u0061":1}]}'), /重复/);
  assert.deepEqual(parse('[{"x":"{ } : 1e900"},{"x":0.01230e+1}]'), [{ x: '{ } : 1e900' }, { x: .123 }]);
  for (const number of ['1e400', '9007199254740993', '0.10000000000000001', '1e-900', '-0']) {
    assert.throws(() => parse(number), /数字/);
  }
});

test('form round trips preserve typed values and refuse hidden or coerced parameters', () => {
  const field = type => ({ type, info: {} });
  assert.equal(formValue(field('boolean'), 'false'), false);
  assert.equal(formValue(field('integer'), '0'), 0);
  assert.equal(formValue(field('string'), '001'), '001');
  assert.equal(formValue(field('string'), ''), undefined);
  assert.throws(() => formValue(field('integer'), '1.5'), /数值/);
  assert.equal(formValue({ type: 'string', info: { enum: ['a'] } }, '"a"'), 'a');
  const a = { x: 0, y: [false, '001', { z: '原值' }] };
  assert.ok(sameValues(a, { y: [false, '001', { z: '原值' }], x: 0 }));
  for (const b of [{ ...a, extra: null }, { ...a, x: '0' }, { ...a, y: [false, 1] }]) {
    assert.equal(sameValues(a, b), false);
  }
  assert.equal(sameValues({}, { text: '' }), false);
  assert.equal(sameValues({ text: 'ab' }, { text: 'a\nb' }), false);
  assert.throws(() => setPath({ change: [] }, ['change', 'kind'], 'add_wire'), /对象结构/);
});
