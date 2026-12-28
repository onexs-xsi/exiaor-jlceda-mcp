'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const manifest = require('./extension.json');
const script = new vm.Script(readFileSync(require.resolve('./reader.js'), 'utf8'));
const code = 'a1'.repeat(8) + 'f3'.repeat(8);
const base = 'http://127.0.0.1:50191';

function harness(pcb = false) {
  const x = {
    posts: [], notices: [], reads: 0, identities: 0,
    tab: {uuid:'page', tabId:'tab', documentType:pcb ? 3 : 1, parentProjectUuid:'project'},
    version:'3.2.91', proof:code.slice(16),
    rows: [{
      getState_PrimitiveId: () => 'part',
      getState_Name: () => '电阻',
      getState_Designator: () => 'R7',
      getState_Footprint: () => ({name:'0603', uuid:'package'}),
      getState_OtherProperty: () => ({Value:'10k', Private:'omit'}),
      getAllPins: async () => [{getState_PinNumber: () => '01', getState_PinName: () => 'not a net'}],
      getState_Pads: () => [{padNumber:2, net:'VOUT', primitiveId:'not-shared'}]
    }]
  };
  const eda = {
    sys_Environment: {
      isClient: () => true, isJLCEDAProEdition: () => true,
      getEditorCurrentVersion: (...args) => { assert.equal(args.length, 0); return x.version; }
    },
    sys_Dialog: {
      showInputDialog: (...args) => { x.input = args.at(-1); },
      showConfirmationMessage: (prompt, ...args) => { x.prompt = prompt; x.confirm = args.at(-1); },
      showInformationMessage: value => x.notices.push(value)
    },
    sys_ClientUrl: {
      request: async (url, method, data, options) => {
        x.posts.push({url, method, body:JSON.parse(data), options});
        const pair = url.endsWith('/pair');
        if (!pair && x.reject) throw new Error(data);
        return {
          status:200, url:x.redirect ? 'https://example.invalid/' : url, redirected:x.redirect,
          text: async () => JSON.stringify(pair ? {proof:x.proof} : {ok:true})
        };
      }
    },
    dmt_SelectControl: {getCurrentDocumentInfo: () => ({...x.tab})},
    dmt_Project: {getCurrentProjectInfo: () => {
      x.identities++;
      return {uuid:'project', friendlyName:'示例', data:[{private:'omit'}]};
    }},
    dmt_Schematic: {
      getCurrentSchematicPageInfo: () => ({uuid:'page', name:'电源', parentSchematicUuid:'sch'}),
      getCurrentSchematicInfo: () => ({uuid:'sch', parentProjectUuid:'project'})
    },
    dmt_Pcb: {getCurrentPcbInfo: () => ({uuid:'page', name:'主板', parentProjectUuid:'project'})},
    [pcb ? 'pcb_PrimitiveComponent' : 'sch_PrimitiveComponent']: {
      getAll: (...args) => { x.reads++; x.args = args; return x.rows; }
    }
  };
  x.schematic = eda.sch_PrimitiveComponent;
  const context = vm.createContext({eda, Blob});
  script.runInContext(context);
  x.entry = context.edaEsbuildExportName;
  x.open = async (input = '50191-' + code) => {
    x.entry.capturePage();
    if (x.input) await x.input(input);
  };
  return x;
}

test('registration stays silent, only the two manual menu items invoke capture', () => {
  const x = harness();
  x.entry.activate();
  assert.deepEqual(Object.keys(x.entry), ['activate','capturePage']);
  assert.deepEqual(Object.keys(manifest.headerMenus), ['sch','pcb']);
  for (const menu of Object.values(manifest.headerMenus)) {
    assert.equal(menu[0].menuItems[0].registerFn, 'capturePage');
  }
  assert.equal(x.input, undefined);
  assert.equal(x.identities + x.reads + x.posts.length, 0);
});

test('V3 schematic is page-scoped, strips private fields, preserves absent and blank values', async () => {
  const x = harness();
  delete x.tab.parentProjectUuid;
  x.rows.push(
    {getState_PrimitiveId: () => 'p2', getState_Footprint: () => ({name:''})},
    {getState_PrimitiveId: () => 'p3'},
    {getState_PrimitiveId: () => 'p4', getState_Footprint: () => ({uuid:'ref'})}
  );
  await x.open();
  assert.match(x.prompt, /示例.*project/);
  assert.match(x.prompt, /电源.*page/);
  assert.equal(x.reads, 0);
  assert.deepEqual(x.posts[0].body, {prefix:code.slice(0,16)});
  await x.confirm(true);
  await x.confirm(true);
  assert.deepEqual(x.args, ['part', false]);
  assert.equal(x.reads, 1);
  assert.deepEqual(x.posts.map(p => p.url), [base + '/pair', base + '/snapshot']);
  for (const p of x.posts) {
    assert.equal(p.method, 'POST');
    assert.equal(p.options.headers['Content-Type'], 'text/plain;charset=UTF-8');
    assert.equal(p.options.redirect, 'error');
    assert.equal(p.options.credentials, 'omit');
  }
  assert.deepEqual(x.posts[1].body, {code, snapshot:{
    protocol:1, project:{name:'示例', id:'project'}, document:{name:'电源', id:'page', kind:'schematic'},
    components:[
      {id:'part', designator:'R7', name:'电阻', value:'10k', footprint:'0603', pins:[{number:'01'}]},
      {id:'p2', footprint:''}, {id:'p3'}, {id:'p4', footprint:'uuid:ref'}
    ]
  }});
  assert.match(x.notices[0], /已提交/);
});

test('schematic pins can be provided by primitive ID without an instance getter', async () => {
  const x = harness();
  delete x.rows[0].getAllPins;
  x.schematic.getAllPinsByPrimitiveId = async id => {
    assert.equal(id, 'part');
    return [{getState_PinNumber: () => 'A1'}];
  };
  await x.open();
  await x.confirm(true);
  assert.deepEqual(x.posts[1].body.snapshot.components[0].pins, [{number:'A1'}]);
});

test('PCB uses the actual pad number and net and never opens other documents', async () => {
  const x = harness(true);
  await x.open();
  await x.confirm(true);
  assert.deepEqual(x.args, []);
  assert.equal(x.posts[1].body.snapshot.document.kind, 'pcb');
  assert.deepEqual(x.posts[1].body.snapshot.components[0].pins, [{number:'2', net:'VOUT'}]);
});

test('wrong version, invalid input, failed proof or redirect never reaches the project', async () => {
  const v4 = harness();
  v4.version = '4.1.140';
  await v4.open();
  assert.equal(v4.posts.length, 0);
  for (const input of ['80-'+code, '70000-'+code, '50191-'+code+'/path', 'https://example.invalid']) {
    const x = harness();
    await x.open(input);
    assert.equal(x.posts.length, 0);
  }
  for (const changes of [{proof:'incorrect'}, {redirect:true}]) {
    const x = Object.assign(harness(), changes);
    await x.open();
    assert.equal(x.identities, 0);
    assert.equal(x.confirm, undefined);
    assert.equal(x.posts.length, 1);
  }
});

test('no transfer on cancel, target mismatch, tab change, duplicate ID or excessive count', async () => {
  for (const change of [
    x => { x.tab.parentProjectUuid = 'other'; },
    x => { x.tab.tabId = 'another'; },
    x => { x.rows[0].getAllPins = () => { x.tab.tabId = 'new'; return []; }; },
    x => { x.rows.push(x.rows[0]); },
    x => { x.rows = new Array(10001).fill(x.rows[0]); },
    x => { x.rows[0].getState_Name = () => '页'.repeat(1500000); }
  ]) {
    const x = harness();
    await x.open();
    change(x);
    await x.confirm(true);
    assert.equal(x.posts.length, 1);
    assert.ok(x.notices.length);
  }
  const x = harness();
  await x.open();
  await x.confirm(false);
  assert.equal(x.reads, 0);
  assert.equal(x.posts.length, 1);
});

test('uncertain delivery neither retries nor exposes host errors, payload or pairing details', async () => {
  const x = harness();
  x.reject = true;
  await x.open();
  await x.confirm(true);
  assert.equal(x.posts.length, 2);
  assert.match(x.notices[0], /不会重试/);
  assert.doesNotMatch(x.notices[0], /a1a1|R7|示例/);
});
