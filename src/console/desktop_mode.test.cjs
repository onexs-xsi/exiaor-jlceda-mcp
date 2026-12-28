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
const snapshot = {...idle,phase:'ready',owner:true,snapshot_id:'sample',captured_at:1000,
  component_count:1,project:{name:'Example',id:'P'}, document:{id:'D',name:'Power',kind:'schematic'}};
const sheet={...snapshot.document,captured_at:1000,component_count:1,component_check:'stable',unavailable:[]};
const board={id:'B',name:'Layout',kind:'pcb',captured_at:1100,component_count:2,component_check:'unverified',unavailable:['via']};
const single={...snapshot,documents:[sheet],approved_id:'sample'};
const multi={...single,snapshot_id:'both',approved_id:'both',document:board,documents:[sheet,board]};
function fixture() {
  const {root,window} = createDom(source,'desktop_mode.js');
  const f = {root,state:cli,calls:[],answers:[],toasts:[]};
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
    confirm:()=>f.answers.shift(),notify:msg=>f.toasts.push(msg),go:()=>{},
    changed(){root.replaceChildren();api.renderSettings(root);},
    async call(op,args,confirmed) {
      if(op==='desktop_status') return f.state;
      f.calls.push(JSON.parse(JSON.stringify([op,args,confirmed])));
      if(op==='desktop_switch') return f.state=idle;
      if(op==='plugin_pair') {
        f.state={...idle,owner:true,phase:'pairing',expires_at:300,documents:f.state.documents,approved_id:f.state.approved_id};
        return {...f.state,code:'one-time-code'};
      }
      if(op==='plugin_allow') return f.state=f.state.documents?.length?multi:single;
      if(op==='plugin_cancel') return f.state=f.state.documents?.length?single:idle;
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

test('the pairing code and the grant are never part of the same view',async()=>{
  const f=fixture();
  await f.show(idle);
  await named(f.root,'生成配对码').fire();
  assert.match(f.root.textContent,/one-time-code/);
  assert.equal(f.api.state().code,undefined);
  assert.ok(named(f.root,'切换到官方 CLI').disabled);
  await f.show({...snapshot,phase:'pending'});
  assert.doesNotMatch(f.root.textContent,/one-time-code/);
  assert.match(f.root.textContent,/Power/);
  f.answers.push(true,true);
  await named(f.root,'授权读取快照').fire();
  await named(f.root,'断开并清除').fire();
  assert.deepEqual(f.calls,[['plugin_pair',{generation:1},true],
    ['plugin_allow',{snapshot_id:'sample'},true],['plugin_disconnect',{generation:1},true]]);
  assert.equal(f.api.state().phase,'idle');
  assert.doesNotMatch(f.root.textContent,/Power/);
  await f.show({...idle,phase:'other'});
  assert.doesNotMatch(f.root.textContent,/断开并清除|授权读取快照/);
});

test('a review cannot display a replacement snapshot or make a desktop write',async()=>{
  const f=fixture();
  await f.show(snapshot);
  await f.review({...snapshot,snapshot_id:'replaced'});
  assert.match(f.root.textContent,/快照或工程身份已改变/);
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

test('append binds to the active grant, cancel keeps it and authorization replaces it',async()=>{
  const f=fixture();
  await f.show(single);
  await named(f.root,'追加图纸').fire();
  assert.match(f.root.textContent,/先前授权仍有效/);
  f.answers.push(true);
  await named(f.root,'取消配对').fire();
  assert.equal(f.api.state().snapshot_id,'sample');
  await named(f.root,'追加图纸').fire();
  await f.show({...single,phase:'pending',document:board,snapshot_id:'both'});
  assert.match(f.root.textContent,/Power/);
  assert.match(f.root.textContent,/Layout/);
  f.answers.push(true);
  await named(f.root,'授权追加本张').fire();
  assert.deepEqual(f.calls,[
    ['plugin_pair',{generation:1,append_to:'sample'},true],['plugin_cancel',{generation:1},true],
    ['plugin_pair',{generation:1,append_to:'sample'},true],['plugin_allow',{snapshot_id:'both'},true]]);
  assert.match(f.root.textContent,/2 张图纸/);
  await f.show({...multi,problem:'这张图纸已授权。'});
  assert.match(f.root.textContent,/这张图纸已授权/);
  await f.show({...multi,documents:Array.from({length:8},(_,i)=>({...sheet,id:'D'+i})),snapshot_id:'full'});
  assert.ok(named(f.root,'追加图纸').disabled);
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
  assert.match(f.root.textContent,/快照或工程身份已改变/);
});
