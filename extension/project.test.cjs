const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = name => readFileSync(require.resolve(name), 'utf8');
const script = new vm.Script(source('./reader.js')
  .replace('  // @project-reader', () => source('./project.js'))
  .replace('return { activate() {}, deactivate, connectionSettings };', 'return { query };'));

function fixture(first = 'P1', count = 2) {
  const project = { id: 'demo', name: 'Demo' };
  const pages = Array.from({ length: count }, (_, i) => ({
    uuid: 'P' + (i + 1), name: 'Sheet', parentSchematicUuid: 'sch'
  }));
  const schematics = [{ uuid: 'sch', parentProjectUuid: project.id, page: pages.slice() }];
  const pcbs = [{ uuid: 'B', name: 'Main', parentProjectUuid: project.id }];
  const x = { active: first, loading: false, pages, schematics, pcbs, reads: [], opened: [], activated: [] };
  const tab = id => 'tab-' + id;
  const info = () => {
    if (x.loading) {
      x.loading = false;
      throw new Error('not yet loaded');
    }
    return [...pages, ...pcbs].find(item => item.uuid === x.active);
  };
  function components(kind) {
    if (kind && kind !== 'part') return [];
    assert.equal(x.loading, false);
    x.reads.push(x.active);
    x.during?.(x.active);
    return [{
      getState_PrimitiveId: () => 'part',
      getState_Designator: () => 'R7',
      getState_Footprint: () => '0603',
      getState_Name: () => { x.names++; return 'R'; },
      getAllPins: () => { x.pins++; return []; }
    }];
  }
  x.names = x.pins = 0;
  const eda = {
    sch_PrimitiveComponent: {getAll: components},
    pcb_PrimitiveComponent: {getAll: components},
    dmt_Schematic: {
      getAllSchematicsInfo: () => schematics,
      getAllSchematicPagesInfo: () => pages,
      getCurrentSchematicPageInfo: info
    },
    dmt_Pcb: { getAllPcbsInfo: () => pcbs, getCurrentPcbInfo: info },
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: x.foreign ? 'other' : project.id, name:project.name }) },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({
      tabId: tab(x.active), uuid: x.active, parentProjectUuid: project.id,
      documentType: x.active === 'home' ? 0 : x.active.startsWith('B') ? 3 : 1
    }) },
    dmt_EditorControl: {
      openDocument(id) {
        x.opened.push(id);
        if (x.failOpen === id) return undefined;
        if (!x.background) x.active = id;
        x.loading = true;
        return tab(id);
      },
      activateDocument(id) {
        x.activated.push(id);
        if (x.failActivate === id) return false;
        x.active = id.slice(4);
        return true;
      }
    }
  };
  const context = vm.createContext({eda, Blob, setTimeout: fn => fn()});
  script.runInContext(context);
  const check = () => { if (x.expired) throw new Error('expired'); };
  x.switches = 0;
  function beforeSwitch() {
    if (++x.switches === x.denySwitch) throw new Error('cancelled');
  }
  x.run = (request = {op:'bom',scope:'project'}) => context.edaEsbuildExportName.query(project, request, check, beforeSwitch);
  return x;
}

test('directory does not open any drawing, explicit project scope reads each sheet and PCB once', async () => {
  const x = fixture('B', 9);
  x.pcbs.push({ uuid: 'B2', name: 'Main', parentProjectUuid: 'demo' });
  x.background = true;
  const plan = await x.run({op:'documents'});
  assert.equal(plan.documents.length, 11);
  assert.deepEqual(x.opened, []);
  assert.deepEqual(x.reads, []);
  const result = await x.run();
  assert.deepEqual(Array.from(result.pages, s => s.document.id), ['B', ...x.pages.map(p => p.uuid), 'B2']);
  assert.equal(x.active, 'B');
  assert.equal(x.activated.at(-1), 'tab-B');
});

test('one requested document never opens or reads its siblings', async () => {
  for (const first of ['P1', 'B', 'home']) {
    const x = fixture(first);
    await x.run({op:'bom',scope:'document',document_id:'P2'});
    assert.deepEqual(x.opened, ['P2']);
    assert.deepEqual(x.reads, ['P2']);
    assert.equal(x.active, first);
    assert.equal(x.activated.at(-1), 'tab-' + first);
  }
  const y = fixture();
  await y.run({op:'bom',scope:'document',document_id:'P1'});
  assert.deepEqual(y.opened, []);
  assert.deepEqual(y.reads, ['P1']);
  await assert.rejects(y.run({op:'bom',scope:'document',document_id:'other'}), {code:'unknown_document'});
  assert.deepEqual(y.opened, []);
});

test('comparison opens the selected board and schematics only, without retrieving names or pins', async () => {
  const x = fixture('B');
  x.pcbs.push({uuid:'B2',name:'Main',parentProjectUuid:'demo'});
  await assert.rejects(x.run({op:'compare',scope:'project'}), {code:'comparison_scope'});
  await assert.rejects(x.run({op:'compare',scope:'project',pcb_id:'P2'}), {code:'unknown_document'});
  assert.deepEqual(x.reads, []);
  const result = await x.run({op:'compare',scope:'project',pcb_id:'B2'});
  assert.deepEqual(x.reads, ['P1','P2','B2']);
  assert.equal(x.active, 'B');
  assert.equal(x.names + x.pins, 0);
  for (const page of result.pages) {
    assert.equal('objects' in page, false);
    assert.deepEqual(Object.keys(page.components[0]), ['id','designator','footprint']);
  }
});

test('ambiguous, missing and foreign documents prevent a partial plan', async () => {
  for (const tamper of [
    x => x.pages.pop(),
    x => x.schematics[0].page.pop(),
    x => { x.pcbs[0].parentProjectUuid = 'other'; },
    x => { x.pcbs[0].uuid = 'P2'; },
    x => { x.pages[1].parentSchematicUuid = 'other'; },
    x => { x.schematics[0].parentProjectUuid = 'other'; }
  ]) {
    const x = fixture();
    tamper(x);
    await assert.rejects(x.run(), /清单/);
    assert.deepEqual(x.reads, []);
  }
});

test('switching to a different project stops all further canvas access', async () => {
  const x = fixture();
  x.during = id => { if (id === 'P2') x.foreign = true; };
  await assert.rejects(x.run(), {code:'project_changed'});
  assert.deepEqual(x.reads, ['P1','P2']);
  assert.deepEqual(x.opened, ['P2']);
  assert.deepEqual(x.activated, []);
});

test('an expired job does not switch another tab', async () => {
  const x = fixture();
  x.during = id => { if (id === 'P2') x.expired = true; };
  await assert.rejects(x.run(), /expired/);
  assert.deepEqual(x.reads, ['P1','P2']);
  assert.deepEqual(x.opened, ['P2']);
  assert.deepEqual(x.activated, []);
});

test('open or read failure restores the starting canvas and rejects partial results', async () => {
  for (const failure of ['open', 'read']) {
    const x = fixture();
    if (failure === 'open') x.failOpen = 'B';
    x.during = id => { if (failure === 'read' && id === 'P2') throw new Error('read'); };
    await assert.rejects(x.run(), /激活|read/);
    assert.deepEqual(x.reads, ['P1', 'P2']);
    assert.equal(x.active, 'P1');
  }
});

test('restoration must succeed, and never redirects focus from a user-selected third tab', async () => {
  const x = fixture();
  x.failActivate = 'tab-P1';
  await assert.rejects(x.run(), /恢复/);
  const y = fixture();
  y.during = id => { if (id === 'P2') y.active = 'B'; };
  await assert.rejects(y.run(), /恢复/);
  assert.equal(y.active, 'B');
  assert.deepEqual(y.activated, []);
  assert.deepEqual(y.reads, ['P1', 'P2']);
});

test('revocation stops before switching pages and leaves restoration available', async () => {
  for (const step of [1, 2]) {
    const x = fixture();
    x.denySwitch = step;
    await assert.rejects(x.run(), /cancelled/);
    assert.deepEqual(x.opened, step === 1 ? [] : ['P2']);
    assert.deepEqual(x.reads, step === 1 ? ['P1'] : ['P1','P2']);
    assert.equal(x.active, 'P1');
  }
});
