'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createDom,named,settle} = require('./test_dom.cjs');
const {ledger} = require('./tasks.js');
const {prepare} = require('./tools.js');

const source = readFileSync(join(__dirname,'desktop_mode.js'),'utf8');
const cli = {mode:'cli', generation:0, phase:'cli', owner:false};
const idle = {mode:'plugin', generation:1, phase:'idle', owner:false};
const snapshot = {...idle,phase:'ready',owner:true,snapshot_id:'sample',captured_at:1000,
  component_count:1,project:{name:'Example',id:'P'}, document:{id:'D',name:'Power',kind:'schematic'}};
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
        f.state={...idle,owner:true,phase:'pairing',expires_at:300};
        return {...f.state,code:'one-time-code'};
      }
      if(op==='plugin_allow') return f.state=snapshot;
      if(op==='plugin_disconnect') return f.state=idle;
      if(op==='read') return f.result;
      throw Error(op);
    },
  });
  return {...f,api,show:async state=>{f.state=state;await api.refresh();},
    review:async result=>{
      f.result=result;root.replaceChildren();api.renderReview(root,{}, {tab:'assess'});await settle();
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
