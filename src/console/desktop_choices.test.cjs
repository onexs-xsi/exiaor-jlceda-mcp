'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll}=require('./test_dom.cjs');
const {choices,numbering,wirePoints}=require('./desktop_choices.js');
const source=readFileSync(require.resolve('./desktop_choices.js'),'utf8');
const editor={project:'电源',project_id:'P',window_id:'a'.repeat(64)};
const revision='c'.repeat(64),context={...editor,page_id:'page',pcb_id:''};
const seed={...editor,page_id:'page',include_revision:true};
const left={type:'part',id:'r1',designator:'R1',supplier_id:'C12',name:'10k',properties:{Value:'10k'}};
const right={type:'part',id:'r2',designator:'R2'};
const schematic=(view,items)=>({editor,page:{id:'page'},view,revision,items,offset:0,total:items.length});
const load=(v,args={},index=0,scope=context)=>choices('schematic.page',{...seed,view:v.view,...args},v,index,scope);
const candidate=(items,kind)=>items.find(i=>i.next.kind===kind)?.next;
const copy=x=>JSON.parse(JSON.stringify(x));

test('only verified project, window, page, filter and source revision identify an editable component',()=>{
  const v=schematic('components',[left]),edits=load(v,{id:'r1',designator:'R1'});
  const take=candidate(edits,'update_part');
  assert.deepEqual(take.args,{...editor,page_id:'page',expected_revision:revision,save:false,change:{kind:'update_part',id:'r1'}});
  const replacement=candidate(edits,'replace_part').args;
  assert.deepEqual(replacement.change,{kind:'replace_part',id:'r1',current_part:'C12'});
  assert.ok(!Object.hasOwn(replacement,'save'));
  assert.ok(!JSON.stringify(replacement).includes('10k'));
  assert.ok(!Object.hasOwn(replacement.change,'device_id'));
  for(const args of [{view:'wires'},{id:'r2'},{designator:'R2'},{page_id:'another'},
      {project_id:'other'},{window_id:'e'.repeat(64)},{offset:2},{include_revision:false}])
    assert.equal(candidate(load(v,args),'update_part'),undefined);
  for(const patch of [{issue:'stale'},{revision:null},{revision:'R1'},{items:[left,left],total:2},
      {items:[{...left,type:'netflag'}]},{offset:1},{total:0},{page:{id:'x'}}])
    assert.equal(candidate(load({...v,...patch}),'update_part'),undefined);
  assert.equal(load(v,{},0,{...context,pcb_id:'B'}).length,0);
  assert.equal(load(v,{},0,{...context,page_id:'X'}).length,0);
  assert.equal(candidate(load({...v,items:[right]}),'replace_part'),undefined);
});

test('a read without a source revision offers an explicit re-read, never an editable plan',()=>{
  const v={...schematic('components',[left]),snapshot_id:revision,revision:null};
  const args={...seed,include_revision:false,view:'components',designator:'R1'};
  assert.equal(load(v,args).some(a=>a.next.id.endsWith('.preview')),false);
  assert.deepEqual(load(v,args,null).map(i=>i.next),[{id:'schematic.page',args:{...args,include_revision:true}}]);
});

test('unordered reversed orthogonal spans form one path; branches and crossings require manual review',()=>{
  const row={id:'w',net:'3V3',line:[4,4,4,0,4,0,2,0,4,4,9,4,0,0,2,0]};
  const v=schematic('wires',[row]);
  const route=candidate(load(v,{net:'3V3'}),'reroute_wire');
  assert.equal(route.args.expected_revision,revision);
  assert.deepEqual(route.args.change.edit,{kind:'reroute_wire',id:'w',net:'3V3',
    points:[[9,4],[4,4],[4,0],[0,0]]});
  assert.deepEqual(candidate(load(v),'rename_wire').args.change.edit,{kind:'rename_wire',id:'w'});
  assert.equal(load(v,{net:'3v3'}).length,0);
  for(const bad of [[],[0,0,1,1],[0,0,1,0,1,0,0,0],[0,0,1,0,1,0,1,2,1,0,2,0],
    [0,0,4,0,4,0,3,0],[0,0,4,0,4,0,4,2,4,2,2,2,2,2,2,-1],[0,0,1,0,4,4,4,9],
    [0,0,0,0],[0,0,1,0,1],[0,0,3.4,0]])assert.equal(wirePoints(bad),null);
  const search=load(schematic('nets',[{net:'3V3',wires:2}]))[0].next;
  assert.deepEqual(search.args,{...seed,view:'wires',net:'3V3'});
});

test('renumber drafts contain only filled rows and keep each exact old ID, case and designator',()=>{
  const rows=[left,right,{...right,id:'r3',designator:'R?'},{type:'netflag',id:'mark'}];
  assert.deepEqual(numbering(rows,['','R4','R5','']),[
    {id:'r2',from:'R2',to:'R4'},{id:'r3',from:'R?',to:'R5'}]);
  for(const names of [['',''],['R0',''],['R3','R3'],['R4','R4'],['C3',''],['R2','R1'],['R?',''],['R04','']])
    assert.equal(numbering(rows.slice(0,2),names),null);
  assert.equal(numbering(rows,['R8','','','R10']),null);
  assert.equal(numbering([left,left],['R7','']),null);
  const many=Array.from({length:33},(_,i)=>({...left,id:'id'+i,designator:'R'+(i+1)}));
  assert.equal(numbering(many,many.map((_,i)=>'R'+(100+i))),null);
});

test('batch drafts open once by deliberate click, never dispatch and reject changed input, project and old rows',async()=>{
  const {root,window}=createDom(source,'desktop_choices.js');
  const v=schematic('components',[left,right]),args={...seed,view:'components'};
  const opened=[],errors=[];
  let current=context;
  const bridge={args,context,current:()=>current,open:draft=>opened.push(copy(draft)),notify:s=>errors.push(s)};
  assert.equal(window.desktopChoices.attach(root,'schematic.page',v,null,bridge),true);
  const inputs=findAll(root,n=>n.localName==='input');
  assert.equal(inputs.length,2);
  const send=named(root,'带入改位号表单');
  await send.fire();
  inputs[1].value='R8';
  current=null;await send.fire();
  current={...context,page_id:'other'};await send.fire();
  assert.equal(opened.length,0);
  current=context;await send.fire();
  assert.equal(opened.length,1);
  assert.equal(opened[0].args.expected_revision,revision);
  assert.deepEqual(opened[0].args.change.edit,{kind:'renumber_parts',items:[{id:'r2',from:'R2',to:'R8'}]});
  assert.equal(opened[0].args.save,false);
  v.revision='f'.repeat(64);await send.fire();
  assert.equal(opened.length,1);
  assert.equal(errors.length,4);
});

test('selection IDs first open typed, read-only forms; editing uses the next observation and real revision',()=>{
  const pcb={...context,page_id:'',pcb_id:'B'};
  const document={kind:'pcb',id:'B',tab_id:'tb'};
  const selection_id='b'.repeat(64);
  const v={editor,document,selection_id,units:'mil',items:['seg'],offset:0,total:1};
  const read=(q,p)=>choices('editor.selection',{...editor,document_id:'B',...q},p??v,0,pcb);
  assert.ok(read().length);
  assert.ok(read().every(r=>r.next.id==='pcb.inspect'&&r.next.args.id==='seg'&&r.next.args.include_revision===true));
  for(const patch of [{expected_selection:revision},{tab_id:'other'},{document_id:'other'}])assert.deepEqual(read(patch),[]);
  const args=read().find(l=>l.next.args.view==='tracks').next.args;
  const result={editor,pcb:{id:'B'},view:'tracks',offset:0,total:1,revision,items:[
    {id:'seg',net:'GND',layer:1,locked:false,start_x:0,start_y:3,end_x:21,end_y:3,width:5}]};
  const edit=(r,c=pcb)=>candidate(choices('pcb.inspect',args,r,0,c),'modify_track');
  assert.equal(edit(result).args.expected_revision,revision);
  assert.equal(edit(result).args.save,false);
  assert.equal(edit(result).args.change.id,'seg');
  for(const drift of [{revision:null,snapshot_id:revision},{pcb:{id:'C'}},{view:'vias'},
    {items:[{...result.items[0],id:'different'}]},{items:[{...result.items[0],locked:true}]}])
    assert.equal(edit({...result,...drift}),undefined);
  assert.equal(edit(result,context),undefined);
});
