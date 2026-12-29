'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const manifest = require('./extension.json');
const source = name => readFileSync(require.resolve(name), 'utf8');
const script = new vm.Script(source('./reader.js').replace('  // @project-reader', () => source('./project.js')));
const code = 'a1'.repeat(8) + 'f3'.repeat(8);
const token = 'e4'.repeat(16);
const flush = () => new Promise(resolve => setImmediate(resolve));
const base = 'http://127.0.0.1:50191';

function harness(pcb = false) {
  const x = {
    posts: [], notices: [], reads: 0, identities: 0,
    tab: {uuid:'page', tabId:'tab', documentType:pcb ? 3 : 1, parentProjectUuid:'project'},
    version:'3.2.91', proof:code.slice(16), scope:'live', now:1800000000000,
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
      showInputDialog: (...args) => { x.hint = args[1]; x.title = args[2]; x.input = args.at(-1); },
      showConfirmationMessage: (prompt, ...args) => { x.prompt = prompt; x.action = args[1]; x.confirm = args.at(-1); },
      showInformationMessage: value => x.notices.push(value)
    },
    sys_ClientUrl: {
      request: async (url, method, data, options) => {
        x.posts.push({url, method, body:JSON.parse(data), options});
        const route = url.slice(base.length);
        if (x.reject === route) throw new Error(data);
        let result = {ok:true};
        if (route === '/pair') result = {proof:x.proof, scope:x.scope, expires_at:x.expires};
        if (route === '/connect') result = {ok:true, token};
        if (route === '/poll') {
          const job = await new Promise(resolve => { x.deliver = resolve; });
          result = {ok:true, job};
        }
        return {
          status:route === '/pair' ? x.pairStatus ?? 200 : x.status ?? 200,
          url:x.redirect ? 'https://example.invalid/' : url, redirected:x.redirect,
          text: async () => JSON.stringify(result)
        };
      }
    },
    dmt_SelectControl: {getCurrentDocumentInfo: () => { x.tabReads++; return {...x.tab}; }},
    dmt_Project: {getCurrentProjectInfo: () => {
      x.identities++;
      return {uuid:'project', friendlyName:'示例', data:[{private:'omit'}]};
    }},
    dmt_Schematic: {
      getAllSchematicsInfo: () => pcb ? [] : [eda.dmt_Schematic.getCurrentSchematicInfo()],
      getAllSchematicPagesInfo: () => pcb ? [] : [eda.dmt_Schematic.getCurrentSchematicPageInfo()],
      getCurrentSchematicPageInfo: () => ({uuid:'page', name:'电源', parentSchematicUuid:'sch'}),
      getCurrentSchematicInfo: () => ({uuid:'sch', parentProjectUuid:'project'})
    },
    dmt_Pcb: {getAllPcbsInfo: () => pcb ? [eda.dmt_Pcb.getCurrentPcbInfo()] : [], getCurrentPcbInfo: () => ({uuid:'page', name:'主板', parentProjectUuid:'project'})},
    [pcb ? 'pcb_PrimitiveComponent' : 'sch_PrimitiveComponent']: {
      getAll: (...args) => {
        if (!pcb && args[0] !== 'part') return undefined;
        x.reads++;
        x.args = args;
        return x.rows;
      }
    }
  };
  x.schematic = eda.sch_PrimitiveComponent;
  x.tabReads = 0;
  x.eda = eda;
  const context = vm.createContext({eda, Blob, setTimeout: cb => setImmediate(cb), Date:{now: () => x.now}});
  script.runInContext(context);
  x.entry = context.edaEsbuildExportName;
  x.open = async (input = '50191-' + code) => {
    await x.entry.connectionSettings();
    if (x.input) await x.input(input);
  };
  let serial = 0;
  x.send = async (request = { op:'overview', scope:'active' }, timeout_ms) => {
    const id = (++serial).toString(16).padStart(32, '0');
    const deliver = x.deliver;
    x.deliver = undefined;
    deliver({id, request, timeout_ms});
    await flush();
    const body = x.posts.find(p => p.url.endsWith('/reply') && p.body.id === id)?.body;
    if (body) assert.equal(body.token, token);
    x.page = body?.data?.pages?.[0];
    return body;
  };
  x.connect = async () => { await x.open(); await x.confirm(true); };
  return x;
}

test('registration stays silent, only the two manual menu items open connection settings', () => {
  const x = harness();
  x.entry.activate();
  assert.deepEqual(Object.keys(x.entry), ['activate','deactivate','connectionSettings']);
  assert.equal(manifest.engines.eda, '*');
  assert.deepEqual(Object.keys(manifest.headerMenus), ['sch','pcb']);
  for (const menu of Object.values(manifest.headerMenus)) {
    assert.equal(menu[0].menuItems[0].registerFn, 'connectionSettings');
    assert.equal(menu[0].menuItems[0].title, '连接设置');
  }
  assert.equal(x.input, undefined);
  x.entry.connectionSettings();
  assert.equal(x.title, 'JLCEDA MCP · 连接设置');
  assert.equal(typeof x.input, 'function');
  assert.equal(x.identities + x.reads + x.posts.length, 0);
});

test('pairing, approval and idle polling never access document APIs or a canvas', async () => {
  const x = harness();
  const touched = [];
  for (const service of ['dmt_SelectControl','dmt_Schematic','dmt_Pcb','dmt_EditorControl','sch_PrimitiveComponent']) {
    Object.defineProperty(x.eda, service, { get() { touched.push(service); throw new Error(service); } });
  }
  await x.connect();
  await x.confirm(true);
  assert.match(x.prompt, /示例.*project/);
  assert.doesNotMatch(x.prompt, /电源|page/);
  assert.match(x.prompt, /不读取图纸或切换页面/);
  assert.equal(x.action, '允许连接');
  assert.deepEqual(x.posts.map(p => p.url), ['/pair','/connect','/poll'].map(r => base + r));
  assert.deepEqual(x.posts.map(p => p.body), [
    {prefix:code.slice(0,16), scope:'live'}, {code, project:{id:'project', name:'示例'}}, {token}
  ]);
  for (const p of x.posts) {
    assert.equal(p.method, 'POST');
    assert.equal(p.options.headers['Content-Type'], 'text/plain;charset=UTF-8');
    assert.equal(p.options.redirect, 'error');
    assert.equal(p.options.credentials, 'omit');
  }
  x.deliver(null);
  await flush();
  assert.equal(x.identities, 2);
  const { data } = await x.send({op:'project'});
  assert.deepEqual(data, {project:{id:'project', name:'示例'}});
  assert.deepEqual(touched, []);
  assert.equal(x.posts.filter(p => p.url.endsWith('/reply')).length, 1);
});

test('a menu disconnect cancels an outstanding poll and ignores a late job', async () => {
  const x = harness();
  await x.connect();
  x.entry.connectionSettings();
  assert.equal(x.action, '断开连接');
  await x.confirm(true);
  assert.equal(x.posts.at(-1).url, base + '/disconnect');
  assert.deepEqual(x.posts.at(-1).body, {token});
  assert.equal(await x.send(), undefined);
  assert.equal(x.posts.length, 4);
  assert.equal(x.reads + x.tabReads, 0);
});

test('querying the active sheet uses fresh EDA data and no directory APIs', async () => {
  const x = harness();
  delete x.tab.parentProjectUuid;
  delete x.eda.dmt_Pcb;
  delete x.eda.dmt_Schematic.getAllSchematicsInfo;
  x.rows.push(
    {getState_PrimitiveId: () => 'p2', getState_Footprint: () => ({name:''})},
    {getState_PrimitiveId: () => 'p3'},
    {getState_PrimitiveId: () => 'p4', getState_Footprint: () => ({uuid:'ref'})}
  );
  await x.connect();
  const { data } = await x.send();
  assert.deepEqual(x.args, ['part', false]);
  assert.equal(x.reads, 1);
  assert.deepEqual(data, {project:{name:'示例', id:'project'}, pages:[{
    project:{name:'示例', id:'project'}, document:{name:'电源', id:'page', kind:'schematic'},
    component_check:'unverified', objects:[], unavailable:['wire','netflag','netport','netlabel'],
    components:[
      {id:'part', designator:'R7', name:'电阻', value:'10k', footprint:'0603', pins:[{number:'01'}]},
      {id:'p2', footprint:''}, {id:'p3'}, {id:'p4', footprint:'uuid:ref'}
    ]
  }]});
  x.rows[0].getState_Designator = () => 'R8';
  await x.send();
  assert.equal(x.reads, 2);
  assert.equal(x.page.components[0].designator, 'R8');
});

test('documents lists only the tree and distinguishes an unrelated active tab', async () => {
  const x = harness();
  await x.connect();
  const first = await x.send({op:'documents'});
  assert.equal(first.data.active_document_id, 'page');
  assert.deepEqual(first.data.documents, [{id:'page', name:'电源', kind:'schematic'}]);
  x.tab.uuid = 'home';
  assert.equal((await x.send({op:'documents'})).data.active_document_id, null);
  assert.equal(x.reads, 0);
});

test('unsupported operations and invalid scopes never read any drawing', async () => {
  const x = harness();
  await x.connect();
  for (const request of [{op:'openDocument'},{op:'overview'},{op:'search',query:'x',field:'*',scope:'active'},
    {op:'bom',scope:'project',document_id:'page'},{op:'compare',scope:'active'}]) {
    assert.equal((await x.send(request)).error, 'plugin_unsupported');
  }
  assert.equal(x.tabReads + x.reads, 0);
});

test('project changes before or after confirmation never touch a drawing in the new project', async () => {
  for (const confirmed of [false,true]) {
    const x = harness();
    await x.open();
    if (confirmed) await x.confirm(true);
    x.eda.dmt_Project.getCurrentProjectInfo = () => ({uuid:'other', name:'other'});
    if (confirmed) {
      assert.equal((await x.send()).error, 'project_changed');
      assert.equal(x.posts.at(-1).url, base + '/reply');
      assert.equal(x.deliver, undefined);
    } else {
      await x.confirm(true);
      assert.equal(x.posts.length, 1);
    }
    assert.equal(x.reads + x.tabReads, 0);
  }
});

test('long project IDs wrap only in the V3 confirmation, never in the bound identity', async () => {
  const x = harness();
  const id = '1234567890abcdef'.repeat(4);
  x.tab.parentProjectUuid = id;
  x.eda.dmt_Project.getCurrentProjectInfo = () => ({uuid:id, name:'示例'});
  x.eda.dmt_Schematic.getCurrentSchematicInfo = () => ({uuid:'sch', parentProjectUuid:id});
  await x.open();
  assert.ok(!x.prompt.includes(id));
  assert.ok(x.prompt.replaceAll('\n', '').includes(id));
  await x.confirm(true);
  assert.equal(x.posts[1].body.project.id, id);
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
  await x.send();
  assert.deepEqual(x.page.components[0].pins, [{number:'A1'}]);
});

test('PCB uses the actual pad number and net in a PCB-only project', async () => {
  const x = harness(true);
  await x.open();
  await x.confirm(true);
  await x.send();
  assert.deepEqual(x.args, []);
  assert.equal(x.page.document.kind, 'pcb');
  assert.deepEqual(x.page.components[0].pins, [{number:'2', net:'VOUT'}]);
});

test('V3 PCB resolves a value label and its standard footprint field without sending other properties', async () => {
  const x = harness(true);
  Object.assign(x.rows[0], {
    getState_Name: () => '={Value}',
    getState_Footprint: () => ({uuid:'package'}),
    getState_OtherProperty: () => ({Value:'10K', Footprint:'R0603', Private:'omit'})
  });
  await x.open();
  await x.confirm(true);
  await x.send();
  const [row] = x.page.components;
  assert.equal(row.name, '10K');
  assert.equal(row.footprint, 'R0603');
  assert.doesNotMatch(JSON.stringify(row), /Private|omit/);
});

test('connection uses available APIs independently of version, edition and environment flags', async () => {
  for (const version of ['2.9.1', 'V3.2.212', '4.1.140', '', undefined]) {
    const x = harness();
    x.version = version;
    x.eda.sys_Environment.isClient = () => false;
    x.eda.sys_Environment.isJLCEDAProEdition = () => false;
    if (version === undefined) delete x.eda.sys_Environment;
    await x.open();
    assert.equal(x.action, '允许连接');
    assert.match(x.prompt, /查询结果交给本机中控台/);
    assert.equal(x.reads, 0);
    await x.confirm(true);
    assert.equal(x.posts.length, 3);
    assert.equal(x.reads + x.tabReads, 0);
  }
});

test('missing interfaces identify the actual operation without reading components', async () => {
  for (const [service, method] of [['sys_Dialog','showInputDialog'], ['sys_ClientUrl','request'],
    ['dmt_Project','getCurrentProjectInfo']]) {
    const x = harness();
    delete x.eda[service][method];
    await x.open();
    assert.ok(x.notices[0].includes(method));
    assert.equal(x.reads, 0);
    assert.equal(x.confirm, undefined);
  }
});

test('invalid input, failed proof or redirect never reaches the project', async () => {
  for (const input of ['80-'+code, '70000-'+code, '50191-'+code+'/path', 'https://example.invalid']) {
    const x = harness();
    await x.open(input);
    assert.equal(x.posts.length, 0);
  }
  for (const changes of [{proof:'incorrect'}, {scope:undefined}, {redirect:true}]) {
    const x = Object.assign(harness(), changes);
    await x.open();
    assert.equal(x.identities, 0);
    assert.equal(x.confirm, undefined);
    assert.equal(x.posts.length, 1);
  }
});

test('cancel, stale dialogs and an older console do not establish a session', async () => {
  const x = harness();
  await x.open();
  const stale = x.confirm;
  await x.open();
  await stale(true);
  await x.confirm(false);
  assert.equal(x.posts.length, 2);
  assert.equal(x.reads + x.tabReads, 0);
  assert.match(x.notices.at(-1), /已取消/);
  const y = harness();
  y.scope = 'project';
  await y.open();
  assert.equal(y.identities, 0);
  assert.match(y.notices[0], /更新本机中控台/);
});

test('a console rejecting the live handshake suggests checking the paired release without editor access', async () => {
  const x = harness();
  x.pairStatus = 400;
  await x.open();
  assert.match(x.notices[0], /配对码.*同一发布包/);
  assert.equal(x.identities + x.reads + x.tabReads, 0);
  assert.equal(x.posts.length, 1);
  assert.equal(x.prompt, undefined);
});

test('uncertain delivery never retries or exposes host errors, contents or pairing details', async () => {
  const x = harness();
  await x.connect();
  x.reject = '/reply';
  await x.send();
  assert.equal(x.posts.length, 4);
  assert.equal(x.deliver, undefined);
  assert.match(x.notices.at(-1), /连接已结束/);
  assert.doesNotMatch(x.notices.join(''), /a1a1|e4e4|R7|示例/);
});

test('expired codes and jobs stop without touching a drawing or returning partial data', async () => {
  for (const timing of ['pair','confirm']) {
    const x = harness();
    x.expires = x.now / 1000 + (timing === 'pair' ? 0 : 10);
    await x.open();
    if (timing === 'pair') assert.equal(x.identities, 0);
    else {
      x.now += 10000;
      await x.confirm(true);
    }
    assert.equal(x.posts.length, 1);
    assert.match(x.notices[0], /已到期/);
  }
  const x = harness();
  await x.connect();
  assert.equal((await x.send(undefined, 0)).error, 'plugin_timeout');
  assert.equal(x.tabReads + x.reads, 0);
  x.rows[0].getAllPins = () => { x.now += 9500; return []; };
  const result = await x.send(undefined, 2000);
  assert.equal(result.error, 'plugin_timeout');
  assert.equal(result.data, undefined);
});

test('ID enumeration reads bounded batches and rechecks membership independently of order', async () => {
  const x = harness();
  const ids = Array.from({length:35}, (_, i) => 'c-' + i);
  const batches = [], filters = [];
  x.schematic.getAllPrimitiveId = (...args) => {
    filters.push(args);
    if (args[0] !== 'part') return [];
    return batches.length ? ids.slice().reverse() : ids;
  };
  x.schematic.getAll = kind => {
    if (kind === 'part') x.reads++;
    return [];
  };
  x.schematic.get = ids => {
    batches.push(Array.from(ids));
    return Array.from(ids, id => ({getState_PrimitiveId: () => id})).reverse();
  };
  await x.open();
  assert.deepEqual(filters, []);
  await x.confirm(true);
  await x.send();
  assert.equal(x.reads, 0);
  assert.deepEqual(batches.map(group => group.length), [16,16,3]);
  assert.deepEqual(batches.flat(), ids);
  assert.deepEqual(filters.filter(([kind]) => kind === 'part'), [['part',false],['part',false]]);
  assert.equal(filters.every(args => args[1] === false), true);
  const page = x.page;
  assert.equal(page.component_check, 'stable');
  assert.equal(page.components.length, ids.length);
  assert.deepEqual(page.unavailable, ['wire']);
});

test('a changed, repeated, missing or substituted component ID blocks a partial reply', async () => {
  for (const drift of [
    (api, x) => { x.rows[0].getAllPins = () => { x.ids = ['new']; return []; }; },
    (api, x) => { x.ids = ['part','part']; },
    api => { api.get = () => []; },
    api => { api.get = () => [{getState_PrimitiveId: () => 'other'}]; },
    api => { api.get = undefined; api.getAll = () => []; }
  ]) {
    const x = harness();
    x.ids = ['part'];
    x.schematic.getAllPrimitiveId = kind => kind === 'part' ? x.ids : [];
    x.schematic.get = () => x.rows;
    drift(x.schematic, x);
    await x.open();
    await x.confirm(true);
    assert.equal((await x.send()).error, 'plugin_read_failed');
  }
});

test('a failed final enumeration is reported as unverified, and a bad pin does not erase components', async () => {
  const x = harness();
  const fail = () => { throw new Error('private detail'); };
  let calls = 0;
  x.rows[0].getAllPins = fail;
  x.rows[0].getState_Footprint = fail;
  x.rows[0].getState_Name = fail;
  x.rows.push({
    getState_PrimitiveId: () => 'C2', getState_Designator: () => 'C2',
    getState_OtherProperty: fail, getAllPins: () => [{getState_PinNumber: () => '2'}]
  });
  x.schematic.getAllPrimitiveId = kind => kind === 'part' ? (++calls === 1 ? ['part','C2'] : fail()) : [];
  x.schematic.get = fail;
  x.schematic.getAllPinsByPrimitiveId = fail;
  await x.open();
  await x.confirm(true);
  await x.send();
  assert.equal(calls, 2);
  const page = x.page;
  assert.equal(page.component_check, 'unverified');
  assert.deepEqual(page.components, [
    {id:'part', designator:'R7', value:'10k'},
    {id:'C2', designator:'C2', pins:[{number:'2'}]}
  ]);
  assert.doesNotMatch(JSON.stringify(x.posts) + x.notices.join(''), /private detail/);
});

test('PCB pad lookup by primitive ID preserves observed net and rejects unrelated pads', async () => {
  const x = harness(true);
  delete x.rows[0].getAllPins;
  delete x.rows[0].getState_Pads;
  x.rows.push({getState_PrimitiveId: () => 'unknown'});
  const queries = [];
  x.eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = id => {
    queries.push(id);
    return [
      {getState_PadNumber: () => 'A2', getState_Net: () => 'GND', getState_ParentComponentPrimitiveId: () => 'part'},
      {getState_PadNumber: () => 'B2', getState_Net: () => { throw new Error('not provided'); }}
    ];
  };
  await x.open();
  await x.confirm(true);
  await x.send();
  assert.deepEqual(queries, ['part','unknown']);
  const rows = x.page.components;
  assert.deepEqual(rows[0].pins, [{number:'A2', net:'GND'}, {number:'B2'}]);
  assert.deepEqual(rows[1], {id:'unknown'});
});

test('schematic metadata uses the current page and actual net fields only', async () => {
  const x = harness();
  const filters = [];
  x.eda.sch_PrimitiveWire = {
    getAll: () => [{getState_PrimitiveId: () => 'w1', getState_Net: () => 'EN'}]
  };
  x.schematic.getAll = (kind, allPages) => {
    filters.push([kind, allPages]);
    if (kind === 'part') return x.rows;
    return [{
      getState_ComponentType: () => kind,
      getState_PrimitiveId: () => kind + '-1',
      getState_Net: () => ({netflag:'GND', netlabel:''})[kind],
      getState_Name: () => 'not a network name'
    }];
  };
  await x.open();
  await x.confirm(true);
  await x.send();
  assert.deepEqual(filters, [['part',false],['netflag',false],['netport',false],['netlabel',false]]);
  const page = x.page;
  assert.deepEqual(page.objects, [
    {kind:'wire', id:'w1', net:'EN'},
    {kind:'netflag', id:'netflag-1', net:'GND'},
    {kind:'netport', id:'netport-1'},
    {kind:'netlabel', id:'netlabel-1', net:''}
  ]);
  assert.deepEqual(page.unavailable, []);
});

test('PCB metadata never reads geometry, infers net names, or sends unsupported layers', async () => {
  const x = harness(true);
  for (const [kind, layer] of [['Line',1],['Arc',3],['Via',12],['Pour',70000]]) {
    x.eda['pcb_Primitive' + kind] = {
      getAllPrimitiveId: () => [kind + '-1'],
      get: ids => [{
        getState_PrimitiveId: () => ids[0],
        getState_Net: () => kind === 'Arc' ? undefined : 'GND',
        getState_Layer: () => layer,
        getState_X: () => { throw new Error('unexpected coordinate access'); }
      }]
    };
  }
  await x.open();
  await x.confirm(true);
  await x.send();
  const page = x.page;
  assert.deepEqual(page.objects, [
    {kind:'line', id:'Line-1', net:'GND', layer:1},
    {kind:'arc', id:'Arc-1', layer:3},
    {kind:'via', id:'Via-1', net:'GND'},
    {kind:'pour', id:'Pour-1', net:'GND'}
  ]);
  assert.deepEqual(page.unavailable, []);
});

test('optional collections fail as a group, cross-kind duplicates are not sent, duplicate IDs are rejected', async () => {
  const x = harness(true);
  x.eda.pcb_PrimitiveLine = {getAll: () => [{getState_PrimitiveId: () => 'part'}]};
  x.eda.pcb_PrimitiveArc = {getAll: () => { throw new Error('unavailable'); }};
  x.eda.pcb_PrimitiveVia = {getAll: () => []};
  await x.open();
  await x.confirm(true);
  await x.send();
  assert.deepEqual(x.page.unavailable, ['line','arc','pour']);
  assert.deepEqual(x.page.objects, []);
  const y = harness();
  y.eda.sch_PrimitiveWire = {getAllPrimitiveId: () => ['wire','wire']};
  await y.open();
  await y.confirm(true);
  assert.equal((await y.send()).error, 'plugin_read_failed');
});

test('UTF-8 limits omit unusable optional fields and stop before posting invalid IDs', async () => {
  const x = harness();
  const boundary = '页'.repeat(341) + 'A';
  Object.assign(x.rows[0], {
    getState_Name: () => boundary,
    getState_Designator: () => 'R\u007f7',
    getState_Footprint: () => ({uuid:'x'.repeat(1020)}),
    getState_OtherProperty: () => ({Value:boundary + 'B'}),
    getAllPins: () => [{getState_PinNumber: () => '\ud800'}]
  });
  x.eda.sch_PrimitiveWire = {getAll: () => [{
    getState_PrimitiveId: () => '😀'.repeat(64), getState_Net: () => 'A\u0001'
  }]};
  await x.open();
  await x.confirm(true);
  await x.send();
  assert.deepEqual(x.page.components, [{id:'part',name:boundary}]);
  assert.deepEqual(x.page.objects, [{id:'😀'.repeat(64), kind:'wire'}]);

  for (const id of [' R', 'c\n1', '😀'.repeat(64) + '1']) {
    const y = harness();
    y.rows[0].getState_PrimitiveId = () => id;
    await y.open();
    await y.confirm(true);
    assert.equal((await y.send()).error, 'plugin_read_failed');
  }
});

test('empty ID placeholders require independent confirmation before reporting empty collections', async () => {
  const x = harness();
  x.schematic.getAllPrimitiveId = () => [];
  x.schematic.get = () => [];
  await x.open();
  await x.confirm(true);
  assert.equal((await x.send()).error, 'plugin_read_failed');

  for (const canProbe of [false, true]) {
    const y = harness();
    y.schematic.getAllPrimitiveId = () => [];
    y.schematic.get = () => [];
    if (canProbe) y.schematic.getAll = () => [];
    else delete y.schematic.getAll;
    await y.open();
    await y.confirm(true);
    await y.send();
    const page = y.page;
    assert.equal(page.component_check, canProbe ? 'stable' : 'unverified');
    assert.deepEqual(page.unavailable, canProbe ? ['wire'] : ['wire','netflag','netport','netlabel']);
    assert.deepEqual(page.components, []);
  }
});

test('BOM skips pins and objects, assessment only reads review fields and objects', async () => {
  const x = harness();
  let pins = 0, wires = 0, names = 0;
  x.rows[0].getAllPins = () => { pins++; return []; };
  x.rows[0].getState_Name = () => { names++; return 'R'; };
  x.eda.sch_PrimitiveWire = {getAll: () => { wires++; return []; }};
  await x.connect();
  await x.send({op:'bom', scope:'active'});
  assert.deepEqual(x.page.components, [{id:'part', designator:'R7', name:'R', value:'10k', footprint:'0603'}]);
  assert.equal('objects' in x.page, false);
  assert.equal('unavailable' in x.page, false);
  assert.equal(pins + wires, 0);
  await x.send({op:'assess', scope:'active'});
  assert.deepEqual(x.page.components, [{id:'part', designator:'R7', footprint:'0603'}]);
  assert.equal(wires, 1);
  assert.equal(pins, 0);
  assert.equal(names, 1);
});

test('search checks selected fields only and retrieves pins for a whole matching ID or reference', async () => {
  const x = harness();
  let pins = 0, unrelated = 0, wires = 0;
  x.rows[0].getAllPins = () => { pins++; return [{getState_PinNumber: () => '7'}]; };
  x.rows.push({
    getState_PrimitiveId: () => 'U1',
    getState_Designator: () => 'U1',
    getState_Name: () => { unrelated++; },
    getAllPins: () => { unrelated++; }
  });
  x.eda.sch_PrimitiveWire = {getAll: () => { wires++; return []; }};
  await x.connect();
  for (const field of ['designator','id']) {
    await x.send({op:'search', scope:'active', query:field === 'id' ? 'PART' : ' r7 ', field});
    assert.equal(x.page.components.length, 1);
    assert.deepEqual(x.page.components[0].pins, [{number:'7'}]);
    assert.equal('objects' in x.page, field === 'id');
  }
  await x.send({op:'search', scope:'active', query:'R', field:'designator'});
  assert.equal(x.page.components.length, 1);
  assert.equal('pins' in x.page.components[0], false);
  await x.send({op:'search', scope:'active', query:'R', field:'designator', exact:true});
  assert.deepEqual(x.page.components, []);
  assert.equal(pins, 2);
  assert.equal(unrelated, 0);
  assert.equal(wires, 1);
});

test('search for names, values, footprints, pins, nets, kinds and layers filters results before replying', async () => {
  const x = harness(true);
  x.eda.pcb_PrimitiveLine = {getAll: () => [{
    getState_PrimitiveId: () => 'line-1', getState_Layer: () => 4, getState_Net: () => 'GND'
  }]};
  await x.connect();
  const find = async (field, query) => {
    await x.send({op:'search', scope:'active', field, query, exact:true});
    return x.page;
  };
  for (const [field, query] of [['kind','LINE'],['layer','4']]) {
    const page = await find(field,query);
    assert.deepEqual(page.components, []);
    assert.equal(page.objects[0].id,'line-1');
  }
  assert.equal(x.reads, 0);
  for (const [field, query] of [['name','电阻'],['value','10K'],['footprint','0603'],['pin','2'],['net','vout']]) {
    const page = await find(field, query);
    assert.equal(page.components[0].id,'part');
    assert.equal(page.objects?.length ?? 0, 0);
  }
  const net = await find('net','GND');
  assert.deepEqual(net.components, []);
  assert.equal(net.objects[0].id, 'line-1');
  assert.deepEqual((await find('all','2')).components[0].pins, [{number:'2', net:'VOUT'}]);
  x.rows[0].getState_Pads = () => [{padNumber:1, net:'VCC'}, {padNumber:2, net:'VOUT'}];
  for (const [field, query] of [['pin','2'], ['net','vout']]) {
    const part = (await find(field, query)).components[0];
    assert.equal(part.pin_count, 2);
    assert.deepEqual(part.pins, [{number:'2', net:'VOUT'}]);
  }
  assert.equal((await find('designator','R7')).components[0].pins.length, 2);
});

test('a changed tab during processing discards the result', async () => {
  const x = harness();
  x.rows[0].getAllPins = () => { x.tab.tabId = 'new'; return []; };
  await x.connect();
  const result = await x.send();
  assert.equal(result.error, 'plugin_read_failed');
  assert.equal(result.data, undefined);
});

test('unload invalidates a pending confirmation or a pending poll without rereading the editor', async () => {
  const x = harness();
  await x.open();
  x.entry.deactivate();
  await x.confirm(true);
  assert.equal(x.posts.length, 1);
  await x.connect();
  await x.entry.deactivate();
  assert.equal(x.posts.at(-1).url, base + '/disconnect');
  assert.equal(await x.send(), undefined);
  assert.equal(x.tabReads + x.reads, 0);
});

test('a failed console check before opening another drawing ends the session without a reply', async () => {
  const x = harness();
  x.eda.dmt_Schematic.getAllSchematicPagesInfo = () => [
    x.eda.dmt_Schematic.getCurrentSchematicPageInfo(),
    {uuid:'other',name:'Other',parentSchematicUuid:'sch'}
  ];
  let opened = false;
  x.eda.dmt_EditorControl = {openDocument() { opened = true; }, activateDocument() {}};
  await x.connect();
  x.reject = '/continue';
  assert.equal(await x.send({op:'bom',scope:'document',document_id:'other'}), undefined);
  assert.equal(x.posts.at(-1).url, base + '/continue');
  assert.deepEqual(x.posts.at(-1).body, {token, id:'1'.padStart(32,'0')});
  assert.equal(opened, false);
  assert.equal(x.reads, 0);
});

test('a new menu instance asks only the original instance to show a single local confirmation', async () => {
  const owner = harness();
  const menu = harness(true);
  const messages = [];
  const tasks = new Map();
  owner.eda.sys_MessageBus = menu.eda.sys_MessageBus = {
    subscribe(topic, callback) {
      tasks.set(topic,callback);
      return { cancel: () => tasks.delete(topic) };
    },
    publish(topic,message) {
      messages.push(message);
      tasks.get(topic)?.(message);
    }
  };
  await owner.connect();
  const before = owner.identities;
  await menu.entry.connectionSettings();
  assert.equal(menu.input, undefined);
  assert.equal(menu.prompt, undefined);
  assert.match(owner.prompt, /示例.*project/);
  assert.equal(owner.posts.at(-1).url, base + '/poll');
  await owner.confirm(false);
  assert.equal(owner.posts.at(-1).url, base + '/poll');
  await menu.entry.connectionSettings();
  await owner.confirm(true);
  assert.equal(owner.posts.at(-1).url, base + '/disconnect');
  assert.equal(owner.identities, before);
  assert.equal(owner.tabReads + owner.reads + menu.identities + menu.tabReads + menu.reads, 0);
  assert.equal(menu.posts.length, 0);
  assert.deepEqual(messages, [
    'connected','connected',true,'confirmDisconnect','connected',true,'confirmDisconnect'
  ]);
  assert.equal(tasks.size,0);
  await menu.entry.connectionSettings();
  assert.equal(typeof menu.input,'function');
  assert.match(menu.hint,/中控台.*断开/);
});

test('absent or unavailable private messaging leaves manual pairing and console management available', async () => {
  for (const bus of [undefined, {}, {subscribe() {throw new Error('unsupported');},publish() {}},
    {subscribe() {},publish() {}}]) {
    const x = harness();
    x.eda.sys_MessageBus = bus;
    await x.entry.connectionSettings();
    assert.match(x.hint,/配对不读取图纸或切换页面.*中控台.*断开/);
    assert.equal(x.identities + x.reads + x.tabReads + x.posts.length, 0);
    await x.connect();
    assert.equal(x.posts.at(-1).url, base + '/poll');
  }
});
