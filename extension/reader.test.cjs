'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const manifest = require('./extension.json');
const source = name => readFileSync(require.resolve(name), 'utf8');
const script = new vm.Script(source('./reader.js').replace('  // @project-reader', () => source('./project.js')));
const code = 'a1'.repeat(8) + 'f3'.repeat(8);
const base = 'http://127.0.0.1:50191';

function harness(pcb = false) {
  const x = {
    posts: [], notices: [], reads: 0, identities: 0,
    tab: {uuid:'page', tabId:'tab', documentType:pcb ? 3 : 1, parentProjectUuid:'project'},
    version:'3.2.91', proof:code.slice(16), scope:'project', now:1800000000000,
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
      showInputDialog: (...args) => { x.title = args[2]; x.input = args.at(-1); },
      showConfirmationMessage: (prompt, ...args) => { x.prompt = prompt; x.action = args[1]; x.confirm = args.at(-1); },
      showInformationMessage: value => x.notices.push(value)
    },
    sys_ClientUrl: {
      request: async (url, method, data, options) => {
        x.posts.push({url, method, body:JSON.parse(data), options});
        const pair = url.endsWith('/pair');
        if (!pair && x.reject) throw new Error(data);
        return {
          status:pair ? 200 : x.status ?? 200, url:x.redirect ? 'https://example.invalid/' : url, redirected:x.redirect,
          text: async () => JSON.stringify(pair ? {proof:x.proof, scope:x.scope, expires_at:x.expires} : {ok:true})
        };
      }
    },
    dmt_SelectControl: {getCurrentDocumentInfo: () => ({...x.tab})},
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
  x.eda = eda;
  const context = vm.createContext({eda, Blob, Date:{now: () => x.now}});
  script.runInContext(context);
  x.entry = context.edaEsbuildExportName;
  x.open = async (input = '50191-' + code) => {
    x.entry.connectionSettings();
    if (x.input) await x.input(input);
  };
  return x;
}

test('registration stays silent, only the two manual menu items invoke capture', () => {
  const x = harness();
  x.entry.activate();
  assert.deepEqual(Object.keys(x.entry), ['activate','connectionSettings']);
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

test('V3 schematic project reads each page independently, strips private fields, preserves absent and blank values', async () => {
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
  assert.deepEqual(x.posts[1].body, {code, snapshots:[{
    protocol:1, project:{name:'示例', id:'project'}, document:{name:'电源', id:'page', kind:'schematic'},
    component_check:'unverified', objects:[], unavailable:['wire','netflag','netport','netlabel'],
    components:[
      {id:'part', designator:'R7', name:'电阻', value:'10k', footprint:'0603', pins:[{number:'01'}]},
      {id:'p2', footprint:''}, {id:'p3'}, {id:'p4', footprint:'uuid:ref'}
    ]
  }]});
  assert.match(x.notices[0], /本机已读取.*中控台核对图纸/);
});

test('long project IDs wrap only in the V3 confirmation, never in the submitted identity', async () => {
  const x = harness();
  const id = '1234567890abcdef'.repeat(4);
  x.tab.parentProjectUuid = id;
  x.eda.dmt_Project.getCurrentProjectInfo = () => ({uuid:id, name:'示例'});
  x.eda.dmt_Schematic.getCurrentSchematicInfo = () => ({uuid:'sch', parentProjectUuid:id});
  await x.open();
  assert.ok(!x.prompt.includes(id));
  assert.ok(x.prompt.replaceAll('\n', '').includes(id));
  await x.confirm(true);
  assert.equal(x.posts[1].body.snapshots[0].project.id, id);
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
  assert.deepEqual(x.posts[1].body.snapshots[0].components[0].pins, [{number:'A1'}]);
});

test('PCB uses the actual pad number and net in a PCB-only project', async () => {
  const x = harness(true);
  await x.open();
  await x.confirm(true);
  assert.deepEqual(x.args, []);
  assert.equal(x.posts[1].body.snapshots[0].document.kind, 'pcb');
  assert.deepEqual(x.posts[1].body.snapshots[0].components[0].pins, [{number:'2', net:'VOUT'}]);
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
  const [row] = x.posts[1].body.snapshots[0].components;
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
    assert.equal(x.action, '在本机读取');
    assert.match(x.prompt, /仅传给本机中控台/);
    assert.equal(x.reads, 0);
    await x.confirm(true);
    assert.equal(x.posts.length, 2);
  }
});

test('missing interfaces identify the actual operation without reading components', async () => {
  for (const [service, method] of [['sys_Dialog','showInputDialog'], ['sys_ClientUrl','request'],
    ['dmt_Pcb','getAllPcbsInfo'], ['dmt_Project','getCurrentProjectInfo']]) {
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

test('no transfer on cancel, target mismatch, tab change, duplicate ID or excessive count', async () => {
  for (const change of [
    x => { x.tab.parentProjectUuid = 'other'; },
    x => { x.tab.tabId = 'another'; },
    x => { x.rows[0].getAllPins = () => { x.tab.tabId = 'new'; return []; }; },
    x => { x.rows.push(x.rows[0]); },
    x => { x.rows = new Array(10001).fill(x.rows[0]); },
    x => {
      x.rows = Array.from({length:4200}, (_, i) => ({
        getState_PrimitiveId: () => 'u-' + i,
        getState_Name: () => '页'.repeat(340)
      }));
    }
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
  assert.match(x.notices[0], /已取消.*重新生成配对码/);
});

test('uncertain delivery neither retries nor exposes host errors, payload or pairing details', async () => {
  const x = harness();
  x.reject = true;
  await x.open();
  await x.confirm(true);
  assert.equal(x.posts.length, 2);
  assert.match(x.notices[0], /不会重试/);
  assert.doesNotMatch(x.notices[0], /a1a1|R7|示例|重新生成/);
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
  assert.equal(x.reads, 0);
  assert.deepEqual(batches.map(group => group.length), [16,16,3]);
  assert.deepEqual(batches.flat(), ids);
  assert.deepEqual(filters.filter(([kind]) => kind === 'part'), [['part',false],['part',false]]);
  assert.equal(filters.every(args => args[1] === false), true);
  const snapshot = x.posts[1].body.snapshots[0];
  assert.equal(snapshot.component_check, 'stable');
  assert.equal(snapshot.components.length, ids.length);
  assert.deepEqual(snapshot.unavailable, ['wire']);
});

test('a changed, repeated, missing or substituted component ID blocks the entire submission', async () => {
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
    assert.equal(x.posts.length, 1);
    assert.match(x.notices[0], /目标已变化/);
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
  assert.equal(calls, 2);
  const snapshot = x.posts[1].body.snapshots[0];
  assert.equal(snapshot.component_check, 'unverified');
  assert.deepEqual(snapshot.components, [
    {id:'part', designator:'R7', value:'10k'},
    {id:'C2', designator:'C2', pins:[{number:'2'}]}
  ]);
  assert.match(x.notices[0], /部分引脚或焊盘信息未知/);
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
  assert.deepEqual(queries, ['part','unknown']);
  const rows = x.posts[1].body.snapshots[0].components;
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
  assert.match(x.prompt, /导线、网络标识、端口和标签/);
  await x.confirm(true);
  assert.deepEqual(filters, [['part',false],['netflag',false],['netport',false],['netlabel',false]]);
  const snapshot = x.posts[1].body.snapshots[0];
  assert.deepEqual(snapshot.objects, [
    {kind:'wire', id:'w1', net:'EN'},
    {kind:'netflag', id:'netflag-1', net:'GND'},
    {kind:'netport', id:'netport-1'},
    {kind:'netlabel', id:'netlabel-1', net:''}
  ]);
  assert.deepEqual(snapshot.unavailable, []);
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
  assert.match(x.prompt, /直线、圆弧、过孔和铺铜/);
  await x.confirm(true);
  const snapshot = x.posts[1].body.snapshots[0];
  assert.deepEqual(snapshot.objects, [
    {kind:'line', id:'Line-1', net:'GND', layer:1},
    {kind:'arc', id:'Arc-1', layer:3},
    {kind:'via', id:'Via-1', net:'GND'},
    {kind:'pour', id:'Pour-1', net:'GND'}
  ]);
  assert.deepEqual(snapshot.unavailable, []);
});

test('optional collections fail as a group, cross-kind duplicates are not sent, excess is never truncated', async () => {
  const x = harness(true);
  x.eda.pcb_PrimitiveLine = {getAll: () => [{getState_PrimitiveId: () => 'part'}]};
  x.eda.pcb_PrimitiveArc = {getAll: () => { throw new Error('unavailable'); }};
  x.eda.pcb_PrimitiveVia = {getAll: () => []};
  await x.open();
  await x.confirm(true);
  assert.deepEqual(x.posts[1].body.snapshots[0].unavailable, ['line','arc','pour']);
  assert.deepEqual(x.posts[1].body.snapshots[0].objects, []);
  const y = harness();
  y.eda.sch_PrimitiveWire = {getAllPrimitiveId: () => Array(50001).fill('wire')};
  await y.open();
  await y.confirm(true);
  assert.equal(y.posts.length, 1);
  assert.match(y.notices[0], /超过单张数据容量/);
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
  assert.deepEqual(x.posts[1].body.snapshots[0].components, [{id:'part',name:boundary}]);
  assert.deepEqual(x.posts[1].body.snapshots[0].objects, [{id:'😀'.repeat(64), kind:'wire'}]);

  for (const id of [' R', 'c\n1', '😀'.repeat(64) + '1']) {
    const y = harness();
    y.rows[0].getState_PrimitiveId = () => id;
    await y.open();
    await y.confirm(true);
    assert.equal(y.posts.length, 1);
    assert.match(y.notices[0], /标识.*重新生成/);
  }
});

test('empty ID placeholders require independent confirmation before reporting empty collections', async () => {
  const x = harness();
  x.schematic.getAllPrimitiveId = () => [];
  x.schematic.get = () => [];
  await x.open();
  await x.confirm(true);
  assert.equal(x.posts.length, 1);
  assert.match(x.notices[0], /目标已变化/);

  for (const canProbe of [false, true]) {
    const y = harness();
    y.schematic.getAllPrimitiveId = () => [];
    y.schematic.get = () => [];
    if (canProbe) y.schematic.getAll = () => [];
    else delete y.schematic.getAll;
    await y.open();
    await y.confirm(true);
    const snapshot = y.posts[1].body.snapshots[0];
    assert.equal(snapshot.component_check, canProbe ? 'stable' : 'unverified');
    assert.deepEqual(snapshot.unavailable, canProbe ? ['wire'] : ['wire','netflag','netport','netlabel']);
    assert.deepEqual(snapshot.components, []);
  }
});

test('server cutoff overrides the local budget before acquisition or before upload', async () => {
  for (const timing of ['pair','confirm','pins']) {
    const x = harness();
    x.expires = x.now / 1000 + (timing === 'pair' ? 0 : 10);
    if (timing === 'pins') x.rows[0].getAllPins = () => { x.now += 9500; return []; };
    await x.open();
    if (timing === 'pair') assert.equal(x.identities, 0);
    else {
      if (timing === 'confirm') x.now += 10000;
      await x.confirm(true);
    }
    assert.equal(x.reads, timing === 'pins' ? 1 : 0);
    assert.equal(x.posts.length, 1);
    assert.match(x.notices[0], /到期.*重新生成/);
  }
});

test('an explicit rejection suggests a new code without silently retrying', async () => {
  const x = harness();
  x.expires = x.now / 1000 + 240;
  x.status = 400;
  await x.open();
  await x.confirm(true);
  assert.equal(x.posts.length, 2);
  assert.match(x.notices[0], /拒绝.*重新生成/);
  assert.doesNotMatch(x.notices[0], /本机已读取|未能确认/);
});
