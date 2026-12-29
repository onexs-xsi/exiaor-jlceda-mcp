'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createDom,named,settle,one} = require('./test_dom.cjs');
const {ledger} = require('./tasks.js');
const {prepare} = require('./tools.js');

const source = readFileSync(join(__dirname,'desktop_mode.js'),'utf8');
const cli = {mode:'cli', generation:0, phase:'cli', owner:false};
const idle = {mode:'plugin', generation:1, phase:'idle', owner:false};
const sheet={id:'D',name:'Power',kind:'schematic',captured_at:1000,component_count:1,object_count:3,component_check:'stable',unavailable:[]};
const board={id:'B',name:'Layout',kind:'pcb',captured_at:1000,component_count:2,object_count:4,component_check:'unverified',unavailable:['via']};
const snapshot = {...idle,phase:'ready',owner:true,snapshot_id:'sample',captured_at:1000,
  component_count:1,object_count:3,project:{name:'Example',id:'P'},documents:[sheet]};
const multi={...snapshot,snapshot_id:'both',component_count:3,object_count:7,documents:[sheet,board]};
function fixture() {
  const {root,window} = createDom(source,'desktop_mode.js');
  const f = {root,state:cli,calls:[],answers:[],toasts:[],copies:[],prompts:[]};
  const element = (tag,style,caption) => {
    const node = new root.constructor(tag);
    node.className=style||'';
    if(typeof caption==='string') node.textContent=caption;
    else if(caption) node.append(caption);
    return node;
  };
  const button = (text,action) => {
    const node = element('button','',text);
    node.addEventListener('click',action);
    return node;
  };
  const panel = (title,badge) => {
    const node = element('section','',title);
    if(badge) node.append(badge);
    return node;
  };
  const api = window.createDesktopMode({
    element,button,panel,titlebar:(title,text,control)=>panel(title,control),
    glyph:()=>element('svg'),line:(k,v)=>element('div','',k+v),
    confirm:(title,message)=>{f.prompts.push(message);return f.answers.shift();},
    copyText:code=>f.copies.push(code),notify:msg=>f.toasts.push(msg),go:()=>{},
    changed(){root.replaceChildren();api.renderSettings(root);},
    async call(op,args,confirmed) {
      if(op==='desktop_status') return f.state;
      f.calls.push(JSON.parse(JSON.stringify([op,args,confirmed])));
      if(op==='desktop_switch') return f.state=idle;
      if(op==='plugin_pair') {
        f.state={...idle,owner:true,phase:'pairing',expires_at:300,documents:[]};
        return {...f.state,code:'one-time-code'};
      }
      if(op==='plugin_allow') return f.state={...f.state,phase:'ready'};
      if(op==='plugin_cancel') return f.state=idle;
      if(op==='plugin_disconnect') return f.state=idle;
      if(op==='read') return typeof f.result==='function'?f.result(args):f.result;
      throw Error(op);
    },
  });
  return {...f,api,show:async state=>{f.state=state;await api.refresh();},
    review:async (result,tab='assess')=>{
      f.result=result;root.replaceChildren();api.renderReview(root,{}, {tab});await settle();
    }};
}

test('switch requires a second confirmation for unresolved CLI receipts',async()=>{
  const f=fixture();
  await f.show({...cli,unresolved:1,review_id:'unresolved'});
  f.answers.push(true,false,true,true);
  await named(f.root,'切换到只读插件').fire();
  assert.equal(f.calls.length,0);
  await named(f.root,'切换到只读插件').fire();
  assert.deepEqual(f.calls,[['desktop_switch',{mode:'plugin',generation:0,reviewed:'unresolved'},true]]);
  assert.equal(f.api.state().phase,'idle');
});

test('one pairing code and one grant cover the entire project without persisting the code',async()=>{
  const f=fixture();
  await f.show(idle);
  await named(f.root,'生成配对码').fire();
  assert.match(f.root.textContent,/one-time-code/);
  assert.match(f.root.textContent,/JLCEDA MCP → 连接设置.*在本机读取/);
  await named(f.root,'复制配对码').fire();
  assert.deepEqual(f.copies,['one-time-code']);
  assert.equal(f.api.state().code,undefined);
  assert.ok(named(f.root,'切换到官方 CLI').disabled);
  await f.show({...multi,phase:'pending'});
  assert.doesNotMatch(f.root.textContent,/one-time-code/);
  assert.match(f.root.textContent,/Power/);
  assert.match(f.root.textContent,/Layout/);
  assert.match(f.root.textContent,/器件 3 · 图元 7/);
  assert.match(f.root.textContent,/1 张图纸有未核实/);
  f.answers.push(true,true);
  await named(f.root,'允许本机客户端读取').fire();
  assert.match(f.prompts[0],/2 张图纸 · 1 张原理图 · 1 张 PCB/);
  assert.match(f.prompts[0],/本机同一用户下的 MCP 客户端和终端/);
  assert.ok(named(f.root,'检索与评估'));
  assert.doesNotMatch(f.root.textContent,/追加图纸/);
  await named(f.root,'断开并清除').fire();
  assert.deepEqual(f.calls,[['plugin_pair',{generation:1},true],
    ['plugin_allow',{snapshot_id:'both'},true],['plugin_disconnect',{generation:1},true]]);
  assert.equal(f.api.state().phase,'idle');
  assert.doesNotMatch(f.root.textContent,/Power/);
  await f.show({...idle,phase:'other'});
  assert.doesNotMatch(f.root.textContent,/断开并清除|允许本机客户端读取/);
});

test('a review cannot display a replacement snapshot or make a desktop write',async()=>{
  const f=fixture();
  await f.show(snapshot);
  await f.review({...snapshot,snapshot_id:'replaced'});
  assert.match(f.root.textContent,/读取结果或工程身份已改变/);
  assert.deepEqual(f.calls[0].slice(0,2),['read',{id:'plugin.assess',args:{snapshot_id:'sample',offset:0,limit:15}}]);
  const info={id:'plugin.search',tool:'eda_read',channel:'plugin',
    inputSchema:{type:'object',properties:{snapshot_id:{type:'string'}}}};
  assert.deepEqual(prepare(info.id,'',info,info,{},snapshot).args,{snapshot_id:'sample'});
  const bad={...info,tool:'eda_write'};
  assert.throws(()=>prepare(info.id,'',bad,bad,{},snapshot),/无法执行写入/);
});

test('task history keeps no plugin payload and drops old CLI results without clearing files',()=>{
  const store=ledger();
  ['plugin.search','file.inspect','editor.info'].forEach((id,i)=>{
    store.start(i+1,'read',{id});
    store.finish({seq:i+1,ok:true,data:{id}});
  });
  assert.equal(store.result(1),null);
  assert.ok(store.result(3));
  store.invalidateDesktop();
  assert.ok(store.result(2));
  assert.equal(store.result(3),null);
});

test('large projects have no eight-page cap and refusal clears the entire pending scope',async()=>{
  const f=fixture();
  const sheets=Array.from({length:12},(_,i)=>({...sheet,id:'D'+i}));
  await f.show({...multi,phase:'pending',documents:[...sheets,board]});
  assert.match(f.root.textContent,/13 张图纸 · 12 张原理图 · 1 张 PCB/);
  f.answers.push(false,true);
  await named(f.root,'允许本机客户端读取').fire();
  assert.equal(f.calls.length,0);
  await named(f.root,'拒绝并清除').fire();
  assert.deepEqual(f.calls,[['plugin_cancel',{generation:1},true]]);
  assert.equal(f.api.state().phase,'idle');
  assert.doesNotMatch(f.root.textContent,/Power|Layout/);
});

test('a missing or repeated document identity cannot be authorized',async()=>{
  for (const documents of [[],[sheet,sheet],[sheet,{...board,id:''}]]) {
    const f=fixture();
    await f.show(idle);
    await f.show({...multi,phase:'pending',documents});
    assert.equal(f.api.state().phase,'unavailable');
    assert.doesNotMatch(f.root.textContent,/允许本机客户端读取/);
  }
});

test('document and field filters bind subsequent pages to the approved selection',async()=>{
  const f=fixture();
  await f.show(multi);
  await f.review(({args})=>({...multi,documents:[board],limitations:[],total:16,offset:args.offset,
    next_offset:args.offset?null:15,items:[{target:'object',object_kind:'via',document_id:'B',id:'v'+args.offset,net:'GND',layer:null}]}),'search');
  const pick=async(label,value)=>{
    const node=one(f.root,n=>n.attributes.get('aria-label')===label,label);
    node.value=value;await node.fire('change');
  };
  assert.ok(named(f.root,'工程检索'));
  await pick('图纸范围','B');await pick('检索字段','net');
  const exact=one(f.root,n=>n.type==='checkbox');exact.checked=true;await exact.fire('change');
  const query=one(f.root,n=>n.type==='search');query.value='GND';await query.fire('input');
  await one(f.root,n=>n.localName==='form').fire('submit');
  assert.match(f.root.textContent,/过孔/);
  await named(f.root,'下一页').fire();
  assert.match(f.root.textContent,/v15/);
  assert.deepEqual(f.calls.map(row=>row[1].args),[0,15].map(offset=>({
    offset,limit:15,snapshot_id:'both',document_id:'B',query:'GND',field:'net',exact:true
  })));
});

test('comparison waits for one PCB, uses all sheets, and refuses rows from a different board',async()=>{
  const f=fixture();
  const other={...board,id:'B2'};
  await f.show({...multi,documents:[sheet,board,other]});
  await f.review({...multi,summary:{matched:0,review:1,unknown_designators:0},items:[
    {designator:'R1',status:'pcb_only',message:'此项不应显示。',pcb:[{document_id:'B2'}],schematic:[]}
  ],limitations:[],total:1,offset:0},'compare');
  assert.equal(f.calls.length,0);
  const select=one(f.root,n=>n.attributes.get('aria-label')==='对照 PCB');
  select.value='B';await select.fire('change');
  assert.deepEqual(f.calls[0][1],{id:'plugin.compare',args:{pcb_id:'B',snapshot_id:'both',offset:0,limit:15}});
  assert.doesNotMatch(f.root.textContent,/此项不应显示/);
  assert.match(f.root.textContent,/读取结果或工程身份已改变/);
});
