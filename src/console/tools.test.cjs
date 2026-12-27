'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  prepare, loadDefinition, fillTarget, fileChoice, wiringTarget, effect, previewTarget, resultTarget, validateArgs, parse, formValue, setPath, sameValues
} = require('./tools.js');

// Synthetic inputs and local scripts only. No host or transport.
test('a format selected in discovery fills format only and retains the required destination', () => {
  const id='pcb.export';
  for (const kind of ['pick_place_xlsx','bom_xlsx','test_point_csv','test_point_xlsx']) {
    const info={id,tool:'eda_write',channel:'cli',kind,selector:'format',inputSchema:{
      type:'object',required:['format','output'],properties:{
        format:{oneOf:[{type:'string',const:kind}]},output:{type:'string'}
      }
    }};
    const {active,args,kinds}=prepare(id,kind,undefined,info,{}, {});
    assert.deepEqual(args,{format:kind});
    assert.deepEqual(kinds,[kind]);
    assert.throws(()=>validateArgs(active,args),/output/);
    validateArgs(active,{...args,output:'new.'+kind.split('_').at(-1)});
    assert.throws(()=>validateArgs(active,{format:'pick_place_csv',output:'new.csv'}),/不一致/);
    assert.throws(()=>prepare(id,kind,undefined,info,{format:'pick_place_csv'},{}),/不一致/);
    assert.throws(()=>prepare(id,kind,undefined,{...info,selector:'kind'},{},{}),/不一致/);
  }
});

test('a wiring action switch carries only its source and exact sheet together', () => {
  const args = {path:'local', document_id:'p', output_dir:'copy', plan_id:'old',
    change:{kind:'rename_net', wire_id:'w', old_net:'a', new_net:'b'}};
  const picked = wiringTarget('file.wiring_preview', args);
  assert.deepEqual(picked, {path:'local', document_id:'p'});
  assert.notEqual(picked, args);
  const bound = { ...args, expected_source_sha256: 'f'.repeat(64) };
  assert.deepEqual(wiringTarget('file.wiring_preview', bound), { ...picked, expected_source_sha256: bound.expected_source_sha256 });
  assert.equal(wiringTarget('file.wiring_preview', {document_id:'p'}), undefined);
  assert.deepEqual(wiringTarget('file.wiring_preview', {path:'local', document_id:3}), {path:'local'});
  assert.equal(wiringTarget('file.wiring', args), undefined);
  assert.equal(wiringTarget('schematic.preview', args), undefined);
});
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

test('page and board read forms request the source revision when available and respect an explicit opt-out',()=>{
  for(const id of ['schematic.page','pcb.inspect']){
    const cli=info(id,'cli',obj({view:text,include_revision:{type:'boolean'}},['view']));
    assert.equal(start(cli,{view:'components'}).args.include_revision,true);
    assert.equal(start(cli,{view:'components',include_revision:false}).args.include_revision,false);
    const without=info(id,'cli',obj({view:text}));
    assert.equal(Object.hasOwn(start(without,{view:'components'}).args,'include_revision'),false);
  }
});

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

test('a stale desktop plan offers a local lookup without presuming registration or replaying',()=>{
  const plan_id='123-'+'a'.repeat(64), data={plan_id,request:{project_id:'A',page_id:'p'}};
  for(const id of ['editor.save','editor.save_pages','project.page_apply','project.structure_apply','schematic.apply','pcb.apply']){
    const stale=Object.assign(new Error('expired binding'),{code:'stale_plan'});
    assert.deepEqual(resultTarget(id,data,stale,true),{view:'records',initial:{plan_id}});
    assert.equal(resultTarget(id,data,stale,false),null);
    assert.equal(resultTarget(id,data,{...stale,notSent:true},true),null);
  }
  for(const id of ['file.apply','operation.cancel','editor.navigate'])
    assert.equal(resultTarget(id,data,{code:'stale_plan'},true),null);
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
  assert.match(effect('pcb.export',{format:'bom_xlsx'}),/PCB.*\.xlsx.*工作簿结构.*数量/);
  for(const extension of ['csv','xlsx']) {
    const hint=effect('pcb.export',{format:'test_point_'+extension});
    assert.match(hint,/PCB.*测试点清单.*未指定坐标单位.*原点/);
    assert.ok(hint.includes('.'+extension));
    assert.doesNotMatch(hint,/毫米|贴片/);
  }
  const workbook=effect('pcb.export',{format:'pick_place_xlsx'});
  assert.match(workbook,/当前 PCB.*新的 \.xlsx 文件并读回.*不保存 PCB/);
  assert.match(workbook,/毫米仅为请求单位.*不核实实际单位、坐标值、原点或器件是否齐全/);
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
  const expected_revision='f'.repeat(64);
  const stamped={...sheet,expected_revision};
  const linked={...normalized,revision:expected_revision,request:{...normalized.request,expected_revision}};
  assert.equal(previewTarget('schematic.preview',false,linked,stamped,stamped,10)?.id,'schematic.apply');
  for(const patch of [{revision:'e'.repeat(64)},{revision:undefined},{request:normalized.request}])
    assert.equal(previewTarget('schematic.preview',false,{...linked,...patch},stamped,stamped,10),null);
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

test('only an explicitly requested standalone via may carry a matching new net',()=>{
  const change={kind:'add_via',net:'SIG',at:{x:90,y:80},hole_diameter:10,diameter:22};
  const plain=boardPlan(change,null),next=boardPlan({...change,create_named_net:true},null);
  assert.equal(boardTransfer({...plain.request,change:{...change,create_named_net:false}},plain).id,'pcb.apply');
  assert.equal(boardTransfer(plain.request,{...plain,will_create_named_net:'SIG'}),null);
  assert.equal(boardTransfer(next.request,next),null);
  assert.equal(boardTransfer(next.request,{...next,will_create_named_net:'sig'}),null);
  assert.equal(boardTransfer(next.request,{...next,will_create_named_net:'SIG'}).id,'pcb.apply');
  for (const patch of [{route_guard:true},{kind:'add_track'},{net:''}]) {
    const p=boardPlan({...next.request.change,...patch},null);
    assert.equal(boardTransfer(p.request,{...p,will_create_named_net:p.request.change.net}),null);
  }
});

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

test('a possible named net cleanup belongs to the exact last via and the preview',()=>{
  const before={id:'v',type:'Via',net:'SIG',via_type:0,scope:'direct_pcb',locked:false,
    may_remove_unused_unassigned_net:false,may_remove_unused_named_net:'SIG'};
  const v=boardPlan({kind:'remove',primitive:'through_via',id:'v'},before);
  assert.equal(boardTransfer(v.request,v),null);
  assert.equal(boardTransfer(v.request,{...v,may_remove_unused_named_net:'sig'}),null);
  v.may_remove_unused_named_net='SIG';
  assert.equal(boardTransfer(v.request,v).id,'pcb.apply');
  assert.match(effect('pcb.preview',v.request,before),/可能.*SIG.*规则选择器/);
  assert.equal(boardTransfer(v.request,{...v,before:{...before,net:'other'}}),null);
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

// 在合成页面上跑真实按钮与异步确认。仅补齐工具页使用的文本节点和选择器。
const { readFileSync } = require('node:fs');
const { createDom, settle, named, findAll, cls } = require('./test_dom.cjs');
const browserTools = `
  const structuredClone = v => window.clone(v);
  const clearTimeout = () => {};
  Date.now = () => window.now;
  class DOMParser { parseFromString() { return {querySelector:() => null}; } }
  const create = document.createElement;
  class Option {
    constructor(text, value) {
      const option = create('option');
      option.textContent = text;
      option.value = value;
      return option;
    }
  }
  const node = value => typeof value !== 'object' ? document.createTextNode(value) : value;
  document.createElement = tag => {
    const n = create(tag), append = n.append.bind(n);
    n.append = (...items) => append(...items.map(node));
    n.prepend = (...items) => n.replaceChildren(...items, ...n.children);
    n.add = item => n.append(item);
    if (tag === 'select') n.options = n.children;
    n.querySelectorAll = selector => window.findAll(n, child => selector.split(',').includes(child.localName));
    return n;
  };
` + ['module_results.js','module_flow.js','outcomes.js','tools.js'].map(file => readFileSync(require.resolve('./' + file),'utf8')).join('\n');

test('多页核对与保存分别确认，取消任一确认都不派发。读回原页后才可手动带入',async()=>{
  const source=['desktop_choices.js','save_pages.js'].map(file=>readFileSync(require.resolve('./'+file),'utf8')).join('\n');
  const {root,window}=createDom(source+'\n'+browserTools,'tools.js');
  const editor={project:'示例',project_id:'P',window_id:'a'.repeat(64)};
  const input={...editor,document_id:'p'};
  const context={...input,page_id:'p',schematic_id:'sch',pcb_id:''};
  const active={kind:'page',id:'p',tab_id:'tp',name:'控制',schematic_id:'sch',active:true};
  const docs=[{...active,id:'q',tab_id:'tq',name:'电源',active:false},active];
  const revision='c'.repeat(64),scope_id='b'.repeat(64),plan_id='600-'+revision;
  const review_request={...input,page_ids:['p','q'],scope_id};
  const scope={editor,active,open_documents:docs,related_documents:docs,review_request,scope_id,revision,
    can_confirm_export_scope:true,after_save:'stay',unresolved_page_tabs:0,unresolved_pcb_tabs:0,
    can_save:false,all_tabs_identified:true,applied:false,same_document_multiple_tabs:false,
    isolated:false,other_sources_verified:false,unsaved_changes_known:false,plan_id:null,expires_unix:null,request:null};
  const request={...review_request,pages_sha256:'d'.repeat(64)};
  const review={editor,active_restored:true,saved:false,applied:false,sequential:true,request,plan_id,
    scope_id,expires_unix:600,pages:[{id:'p',tab_id:'tp',revision},{id:'q',tab_id:'tq',revision}]};
  const saved={plan_id,scope_id,verified_pages:2,operation:'save_pages',page_id:'p',saved:true,
    dispatched:true,transport_error:null,
    state:'verified',verified:true,phase:'complete',active_restored:true,host_accepted:true,
    independent_persistence_verified:false,before_revision:revision,after_revision:revision};
  const stages={'editor.save_scope':[input,scope],'editor.review_pages':[review_request,review],
    'editor.save_pages':[{request,plan_id},saved]};
  Object.assign(window,{findAll,now:100000,clone:structuredClone,describeTool:()=>'',describeField:()=>null,
    renderResult:(node,id,v,ui,data,links)=>window.desktopChoices.attach(node,id,v,null,links)});
  const sends=[],prompts=[],cleared=[];
  let approved=false;
  const ui={context:()=>context,preflight:()=>null,icon:()=>'',notify:()=>{},
    confirm:async(title,message)=>{prompts.push([title,message]);return approved;},
    invalidateDirectory:r=>cleared.push(structuredClone(r)),
    call:async(op,q,confirmed)=>{
      const [args,value]=stages[q.id];
      if(op==='schema')return {id:q.id,channel:'cli',tool:value===scope?'eda_read':'eda_write',
        inputSchema:obj(Object.fromEntries(Object.entries(args).map(([key,v])=>[key,{type:Array.isArray(v)?'array':typeof v}])))};
      sends.push([op,structuredClone(q.args),confirmed]);return {value};
    }};
  window.renderTools(root,ui,{id:'editor.save_scope',args:input});
  await settle();
  const click=label=>named(root,label).fire();
  await click('执行读取');
  await click('逐页核对');
  assert.equal(cls(root,'tool-json').readOnly,true);
  await click('确认切换并核对');
  assert.match(prompts.at(-1)[0],/本步不保存/);
  assert.equal(sends.length,1);
  approved=true;
  await click('确认切换并核对');
  assert.deepEqual(sends.at(-1),['write',review_request,true]);
  assert.deepEqual(cleared,[]);
  await click('带入关联页保存');
  assert.equal(sends.length,2);
  approved=false;
  await click('核对并保存关联页');
  assert.match(prompts.at(-1)[1],/待保存修改[\s\S]*原活动页 · 控制[\s\S]*关联页 1 · 电源/);
  assert.equal(sends.length,2);
  approved=true;
  await click('核对并保存关联页');
  assert.deepEqual(sends.at(-1),['write',{request,plan_id},true]);
  assert.deepEqual(cleared,[request]);
  assert.equal(named(root,'核对并保存关联页').disabled,true);
  named(root,'查看操作回执');
});

function structurePlan() {
  const hash='1'.repeat(64), expires_unix=Math.floor(Date.now()/1000)+300;
  const editor={project:'示例',project_id:'P',window_id:hash};
  const request={...editor,document_id:'pcb',kind:'rename_schematic',target_id:'s',name:'新名称'};
  const plan_id=expires_unix+'-'+hash;
  const preview={editor,plan_id,expires_unix,request,applied:false,inventory_sha256:hash,revision:hash,
    active:{kind:'pcb',name:'底板',id:'pcb',parent_id:'b'},target:{kind:'schematic',name:'原名称',id:'s',parent_id:'b'}};
  const receipt={plan_id,operation:request.kind,name:request.name,verified:true,state:'verified',
    before_revision:hash,inventory_sha256:hash,after_inventory_sha256:'2'.repeat(64),
    page_id:null,pcb_id:'pcb',target_id:'s',target_pcb_id:'pcb',target_schematic_id:'s',board_id:'b',
    active_document_id:'pcb',active_tab_changed:false,added_pages:0};
  return {editor,request,preview,receipt,plan_id};
}

test('结构计划精确匹配工程、窗口、活动图纸和目标，回执跳转只查本计划',()=>{
  const {request,preview,receipt,plan_id}=structurePlan();
  const transfer=v=>previewTarget('project.structure_preview',false,v,request,request,Date.now()/1000);
  const next=transfer(preview);
  assert.deepEqual(next,{id:'project.structure_apply',args:{request,plan_id}});
  for(const change of [{target:null},{active:{...preview.active,id:'x'}},{target:{...preview.target,kind:'pcb'}},
    {editor:{...preview.editor,window_id:'3'.repeat(64)}},{request:{...request,target_id:'wrong'}},
    {request:{...request,extra:'other'}},{inventory_sha256:null},{applied:true}])
    assert.equal(transfer({...preview,...change}),null);
  assert.deepEqual(resultTarget(next.id,next.args,receipt),{view:'records',initial:{plan_id}});
  assert.equal(resultTarget(next.id,next.args,{...receipt,target_id:'pcb'}),null);
  assert.deepEqual(resultTarget(next.id,next.args,{code:'outcome_unknown'},true),{view:'records',initial:{plan_id}});
  assert.equal(resultTarget(next.id,next.args,{code:'outcome_unknown',notSent:true},true),null);
  const add={...request,kind:'add_board'};
  delete add.target_id;
  assert.match(effect(next.id,{request:add}),/新建逻辑板.*\n.*备份锚点[\s\S]*新的原理图和 PCB/);
});

test('按目标改名只预填聚焦表单，手动核对后派发一次，并使目录缓存失效',async()=>{
  const {root,window}=createDom(browserTools,'tools.js');
  Object.assign(window,{findAll,now:Date.now(),clone:structuredClone,describeTool:()=>'',describeField:()=>null});
  const {editor,request,preview,receipt,plan_id}=structurePlan();
  const ctx={...editor,document_id:'pcb',pcb_id:'pcb',page_id:''};
  const calls=[],confirmations=[],invalidations=[],visits=[];
  const schema=obj({project:text,project_id:text,document_id:text,window_id:text,
    kind:{type:'string',const:request.kind},target_id:text,name:text});
  let approve=false;
  const ui={
    context:()=>ctx,icon:()=>'',preflight:()=>null,notify:()=>{},
    invalidateDirectory:r=>invalidations.push(structuredClone(r)),
    go:(id,args)=>visits.push([id,structuredClone(args)]),
    confirm:async(_,details)=>{confirmations.push(details);return approve;},
    call:async(op,payload,confirmed)=>{
      calls.push([op,structuredClone(payload),confirmed]);
      if(op==='schema'){
        const write=payload.id==='project.structure_apply';
        return {...payload,channel:'cli',tool:write?'eda_write':'eda_read',
          inputSchema:write?obj({request:schema,plan_id:text}):schema};
      }
      return {value:op==='read'?preview:receipt};
    }
  };
  window.renderTools(root,ui,{id:'project.structure_preview',kind:request.kind,args:request});
  await settle();
  const click=label=>named(root,label).fire();
  assert.deepEqual(calls.map(c=>c[0]),['schema']);
  assert.match(root.textContent,/重命名原理图/);
  await click('执行读取');
  assert.match(root.textContent,/备份锚点.*底板.*原名称/);
  await click('带入写入参数');
  await settle();
  assert.deepEqual(calls.map(c=>c[0]),['schema','read','schema']);
  assert.deepEqual(calls.at(-1)[1],{id:'project.structure_apply',kind:request.kind});
  await click('核对并写入');
  assert.match(confirmations[0],/备份锚点 · pcb[\s\S]*改名目标 · s[\s\S]*原名称 · 原名称/);
  assert.equal(calls.length,3);
  ctx.pcb_id='other';approve=true;
  await click('核对并写入');
  assert.equal(confirmations.length,1);
  ctx.pcb_id='pcb';
  await click('核对并写入');
  assert.deepEqual(calls.at(-1),['write',{id:'project.structure_apply',args:{plan_id,request}},true]);
  assert.deepEqual(invalidations,[request]);
  assert.equal(named(root,'核对并写入').disabled,true);
  await click('查看操作回执');
  assert.deepEqual(visits,[['records',{plan_id}]]);
});

test('recent paging keeps the revision through navigation and starts fresh after a change', async () => {
  const {root, window} = createDom(browserTools, 'tools.js');
  Object.assign(window, {findAll, clone:structuredClone, describeTool:()=>''});
  const queries=[], notices=[];
  let revision='1111222233334444';
  const caps = ['server.info','file.inspect','file.review','file.connections','file.records','file.diff',
    'file.board','file.library','file.compare_library'].map(id => ({id, channel:id==='server.info'?'local':'file',tool:'eda_read'}));
  window.renderTools(root, {
    icon:()=>'',notify:m=>notices.push(m),
    call:async (op,q)=>{
      assert.equal(op,'find');
      queries.push(structuredClone(q));
      if (q.recent_revision && q.recent_revision!==revision) throw {code:'stale_recent'};
      const data = caps.slice(q.offset, q.offset+q.limit);
      return {items:data, total:caps.length, next_offset:q.offset+data.length===caps.length ? null : q.offset+data.length,
        ...(q.recent ? {recent_revision:revision} : {})};
    }
  });
  await settle();
  const click = label => named(root,label).fire();
  assert.equal(queries.length,1);
  await click('最近使用');
  assert.equal(queries.at(-1).recent_revision,undefined);
  await click('下一页');
  assert.equal(queries.at(-1).recent_revision,revision);
  assert.equal(queries.at(-1).offset,8);
  await click('上一页');
  assert.equal(queries.at(-1).recent_revision,revision);
  assert.equal(queries.at(-1).offset,0);
  const old=revision;
  revision='2222333344445555';
  caps.unshift(caps.pop());
  await click('下一页');
  assert.equal(queries.at(-2).recent_revision,old);
  assert.equal(queries.at(-1).offset,0);
  assert.equal(queries.at(-1).recent_revision,undefined);
  assert.equal(notices.length,1);
  assert.match(cls(root,'tool-list').textContent,/file\.compare_library/);
  await click('下一页');
  assert.equal(queries.at(-1).recent_revision,revision);
  await click('全部工具');
  assert.equal(queries.at(-1).recent_revision,undefined);
  await click('下一页');
  assert.equal(queries.at(-1).recent_revision,undefined);
});

test('装配资料的两个来源可混用，换表重置续页，JSON 冲突不提交',async()=>{
  const {assemblyChoice,assemblyArgs}=require('./tools.js');
  const first={project:'演示',project_id:'P',pcb_id:'B',bom_csv:'/native/bom.csv',
    placement_xlsx:'/native/place.xlsx',offset:10,limit:10,expected_snapshot:'b'.repeat(64),status:'missing'};
  const book=assemblyChoice(first,'bom','xlsx','/native/bom.XLSX');
  assert.deepEqual(book,{project:'演示',project_id:'P',pcb_id:'B',bom_xlsx:'/native/bom.XLSX',
    placement_xlsx:first.placement_xlsx,limit:10,status:'missing'});
  assert.ok(first.bom_csv && first.expected_snapshot);
  assert.equal(assemblyChoice(first,'bom','csv',first.bom_csv),first);
  assert.throws(()=>assemblyChoice(first,'placement','xlsx','/x.xlsx.pdf'),/xlsx/);
  for(const inputs of [{},{bom_csv:'/board/b.csv'},{placement_xlsx:book.placement_xlsx},book,
      {placement_csv:'/输入/板.csv',bom_xlsx:'/x.xlsx'}])assemblyArgs(inputs);
  for(const invalid of [{...first,bom_xlsx:'/new.xlsx'},{...book,placement_csv:'/other.csv'},
      {bom_xlsx:'a.xlsx'},{bom_csv:'/my.xlsx'},{placement_xlsx:' '},{placement_csv:['/opt/p.csv']}])
    assert.throws(()=>assemblyArgs(invalid),/绝对路径|只能指定/);
  assert.match(effect('pcb.assembly_compare',first),/物料表.*本机 CSV.*贴片表.*本机 XLSX/);
  assert.match(effect('pcb.assembly_compare',{}),/当前 PCB 原生 CSV.*当前 PCB 原生 CSV/);
});

test('选择已有文件后需手动读取，不将迟到的路径覆盖表单',async()=>{
  const {root,window}=createDom(browserTools,'tools.js');
  Object.assign(window,{findAll,now:Date.now(),clone:structuredClone,describeTool:()=>'',describeField:()=>null});
  const id='pcb.assembly_compare',input={project:'演示',project_id:'P',pcb_id:'B'};
  const calls=[],selected=[];
  const ui={context:()=>input,icon:()=>'',notify:()=>{},preflight:()=>null,confirm:async()=>true,
    pickInput:async ext=>{selected.push(ext);return '/chosen/parts.'+ext;},
    call:async(op,q)=>{
      calls.push(op);
      return {id,channel:'cli',tool:'eda_read',inputSchema:obj(Object.fromEntries(
        [...Object.keys(input),'bom_csv','bom_xlsx','placement_csv','placement_xlsx'].map(k=>[k,{type:'string'}])),Object.keys(input))};
    }};
  window.renderTools(root,ui,{id,args:input});
  await settle();
  const raw=()=>cls(root,'tool-json'),click=label=>named(root,label).fire();
  await click('选择物料表 XLSX');
  assert.deepEqual(JSON.parse(raw().value),{...input,bom_xlsx:'/chosen/parts.xlsx'});
  await click('选择贴片表 CSV');
  const both={...input,bom_xlsx:'/chosen/parts.xlsx',placement_csv:'/chosen/parts.csv'};
  assert.deepEqual(JSON.parse(raw().value),both);
  ui.confirm=async()=>false;
  await click('选择物料表 CSV');
  assert.deepEqual(JSON.parse(raw().value),both);
  ui.pickInput=async()=>{raw().value=JSON.stringify(input);return '/other.xlsx';};
  await click('选择贴片表 XLSX');
  assert.deepEqual(JSON.parse(raw().value),input);
  assert.deepEqual(selected,['xlsx','csv','csv']);
  assert.deepEqual(calls,['schema']);
});

async function moduleForm() {
  const {root, window} = createDom(browserTools, 'tools.js');
  Object.assign(window, { findAll, now:Date.now(), clone:structuredClone, describeTool:()=>'', describeField:()=>null });
  const target = { project:'合成工程', project_id:'P', page_id:'D' };
  const part = {alias:'输入',device_id:'sys',expected_part:'C1',at:[-10,0]};
  const input = { ...target, save:true, origin:[50,-40], parts:[part] };
  const step = {kind:'add_part',alias:part.alias,primitive_id:null};
  const expires = Math.floor(Date.now()/1000) + 300, digest = 'a'.repeat(64);
  const change = {kind:'add_part', device_id:'sys', expected_part:'C1', sub_part:null,
    x:40, y:-40, rotation:0, mirror:false};
  const preview = {
    confirmed:[], remaining:[step], step,
    complete:false, applied:false, persistence_verified:false, prior_execution_verified:false,
    confirmation_scope:'Current active page objects only. Prior execution and saved state were not checked.',
    editor:{project:target.project,project_id:target.project_id}, page:{id:target.page_id},
    units:{xy:'10 mil',rotation:'deg'}, revision:digest, expires_unix:expires, plan_id:expires+'-'+digest,
    before:{device_id:'sys',part:'C1',library_id:'system',symbol:'R',footprint:null,unit:'A'},
    request:{...target,save:true,change}
  };
  const receipt = { state:'verified', verified:true, operation:step.kind, plan_id:preview.plan_id,
    before_revision:preview.revision, after_revision:'b'.repeat(64), page_id:target.page_id,
    primitive_id:'fresh', saved:true, phase:'after_save' };
  const calls = [], confirmations = [], visits = [];
  const ui = {
    context:() => target, icon:()=>'', notify:()=>{}, preflight:()=>null,
    go:(view,initial) => visits.push([view,structuredClone(initial)]),
    confirm:async (_, text) => { confirmations.push(text); return true; },
    call:async (op,payload,confirmed) => {
      calls.push([op,structuredClone(payload),confirmed]);
      if (op === 'schema') {
        const values = payload.kind ? {request:{},plan_id:'x'} : input;
        const properties = Object.fromEntries(Object.entries(values).map(([k,v]) =>
          [k, {type:Array.isArray(v) ? 'array' : typeof v}]));
        return {...payload,channel:'cli',tool:payload.kind ? 'eda_write':'eda_read',inputSchema:obj(properties)};
      }
      return {value:op === 'write' ? receipt : preview};
    }
  };
  window.renderTools(root,ui,{id:'schematic.module',args:input});
  await settle();
  const raw = () => cls(root,'tool-json');
  const click = label => named(root,label).fire();
  const enter = async () => { await click('执行读取'); await click('带入本步写入'); };
  return {root,ui,window,target,input,preview,receipt,calls,confirmations,visits,click,raw,enter};
}

test('模块只带入冻结的本步请求，核验成功后手动返回模板且清除保存选择', async () => {
  const {input,preview,calls,confirmations,click,raw,enter,visits} = await moduleForm();
  await enter();
  const args = {plan_id:preview.plan_id,request:preview.request};
  assert.equal(raw().readOnly,true);
  assert.deepEqual(JSON.parse(raw().value),args);
  assert.deepEqual(calls.map(c=>c[0]),['schema','read','schema']);
  assert.deepEqual(calls.at(-1)[1],{id:'schematic.apply',kind:'add_part'});
  await click('核对并写入');
  assert.equal(confirmations.length,1);
  assert.match(confirmations[0],/模块第 1 步/);
  assert.deepEqual(calls.at(-1),['write',{id:'schematic.apply',args},true]);
  await click('查看本步回执');
  assert.deepEqual(visits,[['records',{plan_id:preview.plan_id}]]);
  await click('带回模块模板');
  assert.deepEqual(calls.map(c=>c[0]),['schema','read','schema','write','schema']);
  assert.deepEqual(JSON.parse(raw().value),{...input,save:false,placements:[{alias:input.parts[0].alias,primitive_id:'fresh'}]});
});

test('取消确认不自动写入，允许回到原模板重新核对', async () => {
  const {input,ui,click,raw,enter,calls} = await moduleForm();
  await enter();
  ui.confirm = async () => false;
  await click('核对并写入');
  await click('返回原模板');
  assert.deepEqual(JSON.parse(raw().value),{...input,save:false});
  assert.deepEqual(calls.map(c=>c[0]),['schema','read','schema','schema']);
});

test('模板改动、失配步骤和过期计划不得带入本步', async () => {
  for (const issue of ['template','step','expired']) {
    const {root,preview,input,raw,click,calls} = await moduleForm();
    if (issue === 'step') preview.step.alias = 'another';
    if (issue === 'expired') preview.expires_unix = 1;
    await click('执行读取');
    if (issue === 'template') {
      raw().value = JSON.stringify({...input,save:false});
      await click('带入本步写入');
    }
    assert.equal(calls.length,2);
    assert.doesNotMatch(root.textContent,/核对并写入/);
  }
});

test('确认前后复查目标、参数和有效期，未派发时不允许推进', async () => {
  for (const issue of ['before','during','page','expired']) {
    const {ui,raw,click,calls,enter,root,target,window} = await moduleForm();
    await enter();
    if (issue === 'before') raw().value = '{}';
    ui.confirm = async () => {
      if (issue === 'before') assert.fail('改动后不应请求确认');
      if (issue === 'during') raw().value = '{}';
      if (issue === 'expired') window.now += 600000;
      if (issue === 'page') target.page_id = 'changed';
      return true;
    };
    await click('核对并写入');
    assert.equal(calls.length,3);
    assert.doesNotMatch(root.textContent,/带回模块模板/);
  }
});

test('核验失败或计划不符仅可定位原回执，不带回绑定', async () => {
  for (const patch of [{verified:false},{plan_id:'other'},{phase:'readback'}]) {
    const {root,receipt,enter,click} = await moduleForm();
    Object.assign(receipt,patch);
    await enter();
    await click('核对并写入');
    assert.doesNotMatch(root.textContent,/带回模块模板/);
    named(root,'查看本步回执');
    assert.equal(named(root,'核对并写入').disabled,true);
  }
});

test('传输中断保留计划定位，不自动重试本步', async () => {
  const {root,ui,calls,click,enter,preview,visits} = await moduleForm();
  await enter();
  ui.call = async (op,payload) => {
    calls.push([op,payload]);
    throw new Error('中断');
  };
  await click('核对并写入');
  assert.doesNotMatch(root.textContent,/带回模块模板/);
  await click('查看本步回执');
  assert.deepEqual(visits,[['records',{plan_id:preview.plan_id}]]);
  assert.deepEqual(calls.map(c=>c[0]),['schema','read','schema','write']);
});
