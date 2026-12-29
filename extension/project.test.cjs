const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = new vm.Script(readFileSync(require.resolve('./project.js'), 'utf8'));

function fixture(first = 'P1', count = 2) {
  const project = { id: 'demo', name: 'Demo' };
  const pages = Array.from({ length: count }, (_, i) => ({
    uuid: 'P' + (i + 1), name: 'Sheet', parentSchematicUuid: 'sch'
  }));
  const schematics = [{ uuid: 'sch', parentProjectUuid: project.id, page: pages.slice() }];
  const pcbs = [{ uuid: 'B', name: 'Main', parentProjectUuid: project.id }];
  const x = { active: first, pages, schematics, pcbs, reads: [], opened: [], activated: [] };
  const tab = id => 'tab-' + id;
  const current = () => {
    if (x.loading) {
      x.loading = false;
      throw new Error('not yet loaded');
    }
    const item = [...pages, ...pcbs].find(d => d.uuid === x.active);
    return { project, tab: tab(x.active), document: {
      id: x.active, name: item.name, kind: pcbs.includes(item) ? 'pcb' : 'schematic'
    } };
  };
  const target = current();
  const eda = {
    dmt_Schematic: {
      getAllSchematicsInfo: () => schematics,
      getAllSchematicPagesInfo: () => pages
    },
    dmt_Pcb: { getAllPcbsInfo: () => pcbs },
    dmt_Project: { getCurrentProjectInfo: () => ({ uuid: project.id }) },
    dmt_SelectControl: { getCurrentDocumentInfo: () => ({
      tabId: tab(x.active), uuid: x.active, parentProjectUuid: project.id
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
  const valid = value => { assert.ok(value); return value; };
  const context = vm.createContext({
    eda, current, Blob, Notice: Error, changed: 'changed', identifier: valid, required: valid,
    requireThat(condition, message) { if (!condition) throw new Error(message); },
    setTimeout: fn => fn(),
    capture(active) {
      assert.equal(x.loading, false);
      assert.equal(active.document.id, x.active);
      x.reads.push(x.active);
      x.during?.(x.active);
      return { project, document: active.document };
    }
  });
  x.loading = false;
  source.runInContext(context);
  const check = () => { if (x.expired) throw new Error('expired'); };
  x.plan = () => context.planProject(target, check);
  x.run = plan => context.captureProject(target, plan, check);
  return x;
}

test('a PCB entry includes every sheet and PCB once, including identically named sheets beyond eight', async () => {
  const x = fixture('B', 9);
  x.pcbs.push({ uuid: 'B2', name: 'Main', parentProjectUuid: 'demo' });
  x.background = true;
  const plan = await x.plan();
  assert.equal(plan.documents.length, 11);
  assert.deepEqual(x.opened, []);
  assert.deepEqual(x.reads, []);
  const result = await x.run(plan);
  assert.deepEqual(Array.from(result, s => s.document.id), ['B', ...x.pages.map(p => p.uuid), 'B2']);
  assert.equal(x.active, 'B');
  assert.equal(x.activated.at(-1), 'tab-B');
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
    await assert.rejects(x.plan(), /清单/);
    assert.deepEqual(x.reads, []);
  }
});

test('tree changes before or during collection invalidate the entire result', async () => {
  const x = fixture();
  const plan = await x.plan();
  x.pcbs[0].name = 'new';
  await assert.rejects(x.run(plan), /changed/);
  assert.deepEqual(x.reads, []);
  x.during = id => { if (id === 'B') x.pages[1].name = 'new name'; };
  await assert.rejects(x.run(await x.plan()), /changed/);
  assert.equal(x.active, 'P1');
});

test('failed open, expired pairing or failed collection restore the original canvas without returning any pages', async () => {
  for (const failure of ['open', 'expiry', 'collection']) {
    const x = fixture();
    if (failure === 'open') x.failOpen = 'B';
    x.during = id => {
      if (id !== 'P2') return;
      if (failure === 'expiry') x.expired = true;
      if (failure === 'collection') throw new Error('collection');
    };
    await assert.rejects(x.run(await x.plan()), /激活|expired|collection/);
    assert.deepEqual(x.reads, ['P1', 'P2']);
    assert.equal(x.active, 'P1');
  }
});

test('restoration must succeed, and never redirects focus from a user-selected third tab', async () => {
  const x = fixture();
  x.failActivate = 'tab-P1';
  await assert.rejects(x.run(await x.plan()), /恢复/);
  const y = fixture();
  y.during = id => { if (id === 'P2') y.active = 'B'; };
  await assert.rejects(y.run(await y.plan()), /恢复/);
  assert.equal(y.active, 'B');
  assert.deepEqual(y.activated, []);
  assert.deepEqual(y.reads, ['P1', 'P2']);
});
