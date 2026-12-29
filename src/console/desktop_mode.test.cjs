'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {createDom,named,settle,one,deferred} = require('./test_dom.cjs');
const {ledger} = require('./tasks.js');
const {prepare} = require('./tools.js');

const source = ['read_page.js','desktop_mode.js'].map(name=>readFileSync(join(__dirname,name),'utf8')).join('\n');
const cli = {mode:'cli', generation:0, phase:'cli', owner:false};
const idle = {mode:'plugin', generation:1, phase:'idle', owner:false};
const sheet={id:'D',name:'Power',kind:'schematic'};
const board={id:'B',name:'Layout',kind:'pcb'};
const connection={session_id:'current',project:{name:'Example',id:'P'}};
const ready={...idle,...connection,phase:'ready',owner:true};
const directory={...connection,documents:[sheet,board],active_document_id:'D'};
const revision='a'.repeat(64);
const result={...connection,revision,documents:[sheet],scope:'active',limitations:[],total:0,offset:0,items:[],
  coverage:{components:2,objects:1,repeated_designators:0,unverified_documents:0,
    primitive_coverage:{wire:{available:1,unavailable:0,not_read:0}}}};
const submit=f=>one(f.root,n=>n.localName==='form').fire('submit');
async function pick(f,label,value) {
  const node=one(f.root,n=>n.attributes.get('aria-label')===label,label);
  node.value=value;await node.fire('change');
}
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
        f.state={...idle,owner:true,phase:'pairing',expires_at:300};
        return {...f.state,code:'one-time-code'};
      }
      if(op==='plugin_allow') return f.state={...f.state,phase:'ready'};
      if(op==='plugin_cancel') return f.state=idle;
      if(op==='plugin_disconnect') return f.state=idle;
      if(op==='read' && args.id==='plugin.documents') return f.directory;
      if(op==='read') return typeof f.result==='function'?f.result(args):f.result;
      throw Error(op);
    },
  });
  return {...f,api,show:async state=>{f.state=state;await api.refresh();},
    review:async (response=result,tab='assess',list=directory)=>{
      f.directory=list;f.result=response;root.replaceChildren();api.renderReview(root,{}, {tab});await settle();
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

test('pairing and granting the project never fetch the directory or its contents',async()=>{
  const f=fixture();
  await f.show(idle);
  await named(f.root,'生成配对码').fire();
  assert.match(f.root.textContent,/one-time-code/);
  assert.match(f.root.textContent,/JLCEDA MCP → 连接设置.*允许连接/);
  await named(f.root,'复制配对码').fire();
  assert.deepEqual(f.copies,['one-time-code']);
  assert.equal(f.api.state().code,undefined);
  assert.ok(named(f.root,'切换到官方 CLI').disabled);
  await f.show({...ready,phase:'pending'});
  assert.doesNotMatch(f.root.textContent,/one-time-code|Power|Layout/);
  assert.match(f.root.textContent,/Example.*工程 IDP/);
  f.answers.push(true,true);
  await named(f.root,'允许本机客户端读取').fire();
  assert.match(f.prompts[0],/全部原理图页和 PCB/);
  assert.match(f.prompts[0],/授权时不读取图纸，也不切换页面/);
  assert.match(f.prompts[0],/本机同一用户下的 MCP 客户端和终端/);
  assert.ok(named(f.root,'检索与评估'));
  await f.api.refresh();
  await named(f.root,'断开连接').fire();
  assert.deepEqual(f.calls,[['plugin_pair',{generation:1},true],
    ['plugin_allow',{session_id:'current'},true],['plugin_disconnect',{generation:1},true]]);
  assert.equal(f.api.state().phase,'idle');
  assert.doesNotMatch(f.root.textContent,/Example/);
  await f.show({...idle,phase:'other'});
  assert.doesNotMatch(f.root.textContent,/断开连接|允许本机客户端读取/);
});

test('a replacement session cannot supply results or enable writes',async()=>{
  const f=fixture();
  await f.show(ready);
  await f.review({...result,session_id:'replaced'});
  assert.equal(f.calls.length,0);
  await submit(f);
  assert.match(f.root.textContent,/读取结果或工程身份已改变/);
  assert.deepEqual(f.calls[0].slice(0,2),['read',{id:'plugin.assess',args:{session_id:'current',scope:'active',offset:0,limit:15}}]);
  const info={id:'plugin.search',tool:'eda_read',channel:'plugin',
    inputSchema:{type:'object',properties:{session_id:{type:'string'}}}};
  assert.deepEqual(prepare(info.id,'',info,info,{},ready).args,{session_id:'current'});
  const bad={...info,tool:'eda_write'};
  assert.throws(()=>prepare(info.id,'',bad,bad,{},ready),/无法执行写入/);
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

test('refusing access and invalid grant information do not expose drawings',async()=>{
  const f=fixture();
  await f.show({...ready,phase:'pending'});
  f.answers.push(false,true);
  await named(f.root,'允许本机客户端读取').fire();
  assert.equal(f.calls.length,0);
  await named(f.root,'拒绝连接').fire();
  assert.deepEqual(f.calls,[['plugin_cancel',{generation:1},true]]);
  for (const invalid of [{session_id:''},{project:{id:''}},{owner:false}]) {
    await f.show({...ready,phase:'pending',...invalid});
    assert.equal(f.api.state().phase,'unavailable');
    assert.doesNotMatch(f.root.textContent,/允许本机客户端读取/);
  }
});

test('directory is fetched only on request, includes all sheets, and rejects duplicate IDs',async()=>{
  const f=fixture();
  const sheets=Array.from({length:12},(_,i)=>({...sheet,id:'D'+i}));
  await f.show(ready);
  await f.review(result,'overview',{...directory,documents:[...sheets,board],active_document_id:'D1'});
  assert.equal(f.calls.length,0);
  await named(f.root,'读取图纸目录').fire();
  assert.match(f.root.textContent,/13 张图纸 · 12 张原理图 · 1 张 PCB/);
  assert.deepEqual(f.calls.map(c=>c[1]),[{id:'plugin.documents',args:{session_id:'current'}}]);
  await f.review(result,'overview',{...directory,documents:[sheet,sheet]});
  await named(f.root,'读取图纸目录').fire();
  assert.match(f.root.textContent,/读取结果或工程身份已改变/);
  assert.doesNotMatch(f.root.textContent,/Power/);
});

test('opening tabs, changing filters and clearing the query never start a read',async()=>{
  const f=fixture();
  await f.show(ready);
  await f.review(({args})=>({...result,scope:args.scope,
    documents:args.scope==='project'?[sheet,board]:[sheet]}),'overview');
  for (const tab of ['工程检索','完整性评估','器件汇总','网络汇总','跨图核对','图纸概况']) await named(f.root,tab).fire();
  assert.equal(f.calls.length,0);
  await submit(f);
  assert.match(f.root.textContent,/Power/);
  assert.doesNotMatch(f.root.textContent,/Layout|undefined/);
  await named(f.root,'完整性评估').fire();
  await pick(f,'图纸范围','project');
  assert.equal(f.calls.length,1);
  await submit(f);
  assert.match(f.root.textContent,/Layout/);
  assert.doesNotMatch(f.root.textContent,/undefined/);
  await named(f.root,'器件汇总').fire();
  const query=one(f.root,n=>n.type==='search');
  query.value='C1';await query.fire('input');query.value='';await query.fire('input');
  assert.deepEqual(f.calls.map(c=>c[1]),[
    {id:'plugin.overview',args:{session_id:'current',scope:'active'}},
    {id:'plugin.assess',args:{session_id:'current',scope:'project',offset:0,limit:15}}
  ]);
});

test('document queries pin the session and revision when advancing to another page',async()=>{
  const f=fixture();
  await f.show(ready);
  await f.review(({args})=>({...result,scope:'document',documents:[board],total:16,offset:args.offset,
    next_offset:args.offset?null:15,items:[{target:'object',object_kind:'via',document_id:'B',id:'v'+args.offset,net:'GND',layer:null}]}),'search');
  await named(f.root,'读取图纸目录').fire();
  await pick(f,'图纸范围','document:B');await pick(f,'检索字段','net');
  const exact=one(f.root,n=>n.type==='checkbox');exact.checked=true;await exact.fire('change');
  const query=one(f.root,n=>n.type==='search');query.value='GND';await query.fire('input');
  assert.equal(f.calls.length,1);
  await submit(f);
  assert.match(f.root.textContent,/过孔/);
  await named(f.root,'下一页').fire();
  assert.match(f.root.textContent,/v15/);
  assert.deepEqual(f.calls.slice(1).map(row=>row[1].args),[0,15].map(offset=>({
    offset,limit:15,session_id:'current',document_id:'B',query:'GND',field:'net',exact:true,
    ...(offset?{revision}:{})
  })));
});

test('comparison waits for one PCB and rejects rows from a different board',async()=>{
  const f=fixture();
  const other={...board,id:'B2'};
  await f.show(ready);
  await f.review({...result,scope:'project',documents:[sheet,board],summary:{matched:0,review:1,unknown_designators:0},items:[
    {designator:'R1',status:'pcb_only',message:'此项不应显示。',pcb:[{document_id:'B2'}],schematic:[]}
  ],total:1},'compare',{...directory,documents:[sheet,board,other]});
  assert.equal(f.calls.length,0);
  await named(f.root,'读取图纸目录').fire();
  await pick(f,'对照 PCB','B');
  assert.equal(f.calls.length,1);
  await submit(f);
  assert.deepEqual(f.calls[1][1],{id:'plugin.compare',args:{pcb_id:'B',session_id:'current',offset:0,limit:15}});
  assert.doesNotMatch(f.root.textContent,/此项不应显示/);
  assert.match(f.root.textContent,/读取结果或工程身份已改变/);
});

test('disconnect discards a reply already in flight',async()=>{
  const f=fixture(),wait=deferred();
  await f.show(ready);
  await f.review(()=>wait.promise,'overview');
  const request=submit(f);
  await f.show(idle);
  wait.resolve(result);
  await request;
  assert.equal(f.calls.length,1);
  assert.equal(f.api.state().phase,'idle');
  assert.doesNotMatch(f.root.textContent,/Power|Example/);
});
