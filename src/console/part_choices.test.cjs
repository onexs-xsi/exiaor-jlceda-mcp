'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createDom, named, one, findAll } = require('./test_dom.cjs');
const { partChoice, partTarget } = require('./part_choices.js');

const search = 'parts.search', inspect = 'parts.inspect', single = 'schematic.preview', template = 'schematic.module';
const editor = {project:'合成图页',project_id:'p'}, target = {...editor,page_id:'sheet',pcb_id:''};
const args = {...editor,query:'C12'};
function hits() {
  return {editor:{...editor},source:'system',page:1,may_have_more:true,missing:[],
    items:Array.from({length:9},(_,i)=>({device_id:'dev'+i,part:'C1234',name:'器件'+i}))};
}
function details(units = ['A','B']) {
  return {editor:{...editor},view:'summary',offset:0,total:1,next_offset:null,items:[{pins:null,pads:4,number_comparison:null}],
    device:{source:'system',id:'dev8',part:'C1234',sub_parts:units,selected_sub_part:units.length===1 ? units[0] : null}};
}
const lookup = {...editor,device_id:'dev8',expected_part:'C1234',view:'summary'};

test('the original absolute row selects its exact system ID even with repeated supplier codes', () => {
  const v = hits(), row = partChoice(search,args,v,8,target);
  assert.deepEqual(partTarget(row,inspect,target),{id:inspect,args:lookup});
  const part = {device_id:'dev8',expected_part:'C1234'};
  assert.deepEqual(partTarget(row,single,target),{id:single,kind:'add_part',
    args:{...editor,page_id:'sheet',save:false,change:{kind:'add_part',...part}}});
  const initial = partTarget(row,template,target);
  assert.deepEqual(initial,{id:template,args:{...editor,page_id:'sheet',save:false,
    parts:[{alias:'P1',...part,at:[0,0]}]}});
  assert.equal(initial.args.origin,undefined);
  assert.equal(initial.args.plan_id,undefined);
  assert.equal(partTarget(row,'schematic.apply',target),null);
  assert.equal(partTarget(row,single,target,'A'),null);
  initial.args.parts[0].at[0] = 11;
  v.items[8].device_id = 'replacement';
  assert.equal(partTarget(row,single,target).args.change.device_id,'dev8');
  assert.deepEqual(partTarget(row,template,target).args.parts[0].at,[0,0]);
});

test('a keyword fragment is never substituted for an absent or ambiguous part number', () => {
  for (const part of [null,undefined,'C1234 / C1235','123','C1 ','x10']) {
    const v = hits();
    v.items[0].part = part;
    const choice = partChoice(search,args,v,0,target);
    assert.deepEqual(partTarget(choice,inspect,target),{id:inspect,args:{...editor,device_id:'dev0',view:'summary'}});
    assert.equal(partTarget(choice,single,target),null);
    assert.equal(partTarget(choice,template,target),null);
  }
  const exact = {...hits(),page:null,may_have_more:false};
  assert.ok(partChoice(search,{...editor,codes:['c1234']},exact,0,target));
  assert.equal(partChoice(search,{...editor,codes:['C12']},exact,0,target),null);
  assert.equal(partChoice(search,args,exact,0,target),null);
});

test('system results are scoped to the submitted project, device, query page and exact unit', () => {
  const v = hits(), summary = details();
  for (const i of [null,'1',-1,0.5,9]) assert.equal(partChoice(search,args,v,i,target),null);
  for (const patch of [{source:'private'},{items:[]},{items:[{}]},{page:2},{ok:false},{editor:{}},{issue:'bad'}]) {
    assert.equal(partChoice(search,args,{...v,...patch},0,target),null);
  }
  for (const patch of [{project:'another'},{project_id:'other'}]) {
    assert.equal(partChoice(search,{...args,...patch},v,0,target),null);
    assert.equal(partChoice(search,args,v,0,{...target,...patch}),null);
  }
  for (const patch of [{device_id:'dev0'},{expected_part:'C1'},{sub_part:'A'},{view:'pins'},{offset:10}]) {
    assert.equal(partChoice(inspect,{...lookup,...patch},summary,null,target),null);
  }
  for (const units of [['A','A'],['A',''],[1]]) {
    assert.equal(partChoice(inspect,lookup,details(units),null,target),null);
  }
  assert.equal(partChoice(inspect,lookup,summary,0,target),null);
  assert.equal(partChoice('schematic.preview',args,v,0,target),null);
});

test('page identity is pinned at dispatch and the current target must still be a schematic page', () => {
  const v = hits();
  const row = partChoice(search,args,v,0,target);
  for (const current of [null,{}, {...target,page_id:'other'}, {...target,project_id:'other'},
    {...target,project:'other'}, {...target,page_id:'',pcb_id:'board'}]) {
    for (const id of [inspect,single,template]) assert.equal(partTarget(row,id,current),null);
  }
  for (const current of [{},{...editor},{...editor,page_id:'',pcb_id:'b'}]) {
    const preview = partChoice(search,args,v,0,current);
    assert.equal(partTarget(preview,inspect,current).id,inspect);
    assert.equal(partTarget(preview,single,current),null);
    assert.equal(partTarget(preview,template,current),null);
  }
  assert.equal(partChoice(search,args,v,0,{...target,pcb_id:'b'}),null);
});

test('the exact native unit is carried only when known and multiple units need an explicit choice', () => {
  const many = partChoice(inspect,lookup,details(),null,target);
  assert.equal(partTarget(many,single,target),null);
  assert.equal(partTarget({},single,target),null);
  assert.equal(partTarget(many,single,target,1),null);
  assert.equal(partTarget(many,template,target,'a'),null);
  assert.equal(partTarget(many,single,target,'A').args.change.sub_part,'A');
  assert.equal(partTarget(many,template,target,'B').args.parts[0].sub_part,'B');
  const one = partChoice(inspect,lookup,details(['U-01']),null,target);
  assert.equal(partTarget(one,single,target).args.change.sub_part,'U-01');
  const none = partChoice(inspect,lookup,details([]),null,target);
  assert.equal(Object.hasOwn(partTarget(none,single,target).args.change,'sub_part'),false);
});

function fixture() {
  const {root,window} = createDom(readFileSync(require.resolve('./part_choices.js'),'utf8'),'part_choices.js');
  const opened = [], messages = [];
  const bridge = {args,context:target,current:()=>target,open:next=>opened.push(structuredClone(next)),
    notify:msg=>messages.push(msg)};
  return {root,bridge,opened,messages,attach:window.partChoices.attach};
}

test('mounting and selecting only prepare schema navigation, invalidated inputs cannot open stale choices', async () => {
  const {root,bridge,opened,messages,attach} = fixture();
  assert.equal(attach(root,search,hits(),8,bridge),true);
  assert.deepEqual(opened,[]);
  await named(root,'详情').fire();
  assert.deepEqual(opened,[{id:inspect,args:lookup}]);
  await named(root,'单件预览').fire();
  assert.equal(opened[1].id,single);
  assert.match(messages[0],/多单元/);
  for (const current of [()=>null,()=>({...target,page_id:'changed'}),()=>{throw Error('changed input');}]) {
    bridge.current = current;
    await named(root,'模块模板').fire();
    assert.equal(opened.length,2);
  }
  assert.match(messages.at(-1),/重新查询/);
});

test('detail selector starts blank on every render and sends literal unit names only on a user click', async () => {
  const {root,bridge,opened,attach} = fixture();
  bridge.args = lookup;
  const mount = () => attach(root,inspect,details(['A','<单元 2>']),null,bridge);
  mount();
  const select = one(root,n=>n.localName === 'select');
  const place = named(root,'单件预览');
  assert.equal(place.disabled,true);
  select.value='<单元 2>';
  await select.fire('change');
  assert.equal(place.disabled,false);
  assert.equal(opened.length,0);
  await named(root,'模块模板').fire();
  assert.equal(opened[0].args.parts[0].sub_part,'<单元 2>');
  const old = place.listeners.get('click')[0];
  root.replaceChildren();
  mount();
  assert.equal(named(root,'模块模板').disabled,true);
  old();
  assert.equal(opened.length,1);
});

test('empty responses have no controls and incomplete identities keep only the detail link', () => {
  const {root,bridge,attach} = fixture(), v = hits();
  assert.equal(attach(root,search,{...v,items:[]},0,bridge),false);
  assert.equal(attach(root,search,v,0,null),false);
  assert.equal(root.children.length,0);
  v.items[0].part = null;
  assert.equal(attach(root,search,v,0,bridge),true);
  assert.deepEqual(findAll(root,n=>n.localName==='button').map(n=>n.textContent),['详情']);
});
