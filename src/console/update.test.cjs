'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll,deferred,settle}=require('./test_dom.cjs');
const code=readFileSync(require.resolve('./update.js'),'utf8');

async function open(approve,pendingStage,patch={}){
  const {window,root}=createDom(code,'update.js');
  const calls=[],messages=[],copied=[];
  const element=(tag,css,text)=>{
    const n=new root.constructor(tag);n.className=css;if(text)n.textContent=text;return n;
  };
  const button=(label,action)=>{
    const b=element('button','',label);b.addEventListener('click',action);return b;
  };
  const panel=(title,action)=>{
    const p=element('section','',title);
    if(action)p.append(action);
    return p;
  };
  const info={name:'exiaor-jlceda-mcp',version:'1.0.0',desktop:true,revision:'unknown'};
  const call=async(op,args,confirmed)=>{
    calls.push({op,args,confirmed});
    if(op==='update_processes')return patch.processes?.()??{path:'current.exe',servers:0,blockers:[]};
    if(op==='update_exit')return patch.exit();
    if(['update_check','update_prepare','update_download'].includes(op))return patch.online(op,args);
    if(op==='update_status')return {...info,sha256:'b'.repeat(64)};
    if(op==='read')return {...info,...patch.server};
    const packageArgs=op==='update_stage'?args.request:args;
    const summary={
      verified:true,activated:false,candidate_executed:false,client_changed:false,network_used:false,
      manifest_sha256:packageArgs.sha256,manifest:packageArgs.manifest,
      current:{...info,sha256:'b'.repeat(64)},candidate:{name:info.name,version:'1.1.0',revision:'1'.repeat(40),
        desktop:true,target:'x86_64-pc-windows-msvc',program:{sha256:'d'.repeat(64)}}
    };
    if(op==='update_verify'){
      if(patch.pending)await patch.pending.promise;
      return {...summary,operation:'verify_update',verified_files:4,read_only:true,...patch.verify};
    }
    const preview={...summary,operation:'stage_update',destination:packageArgs.dest,plan_id:'f'.repeat(64),staged:false};
    if(op==='update_inspect')return preview;
    assert.equal(op,'update_stage');
    assert.equal(confirmed,true);
    assert.equal(args.plan_id,'f'.repeat(64));
    if(pendingStage)await pendingStage.promise;
    return {...preview,staged:true,verified_files:4,staged_manifest:packageArgs.dest+'\\update.json',...patch.stage};
  };
  let identity=null;
  window.renderUpdate(root,()=>identity,{element,button,panel,call,copyText:text=>copied.push(text),confirm:async(...args)=>
    typeof approve==='function'?approve(...args):approve,notify:(...m)=>messages.push(m)});
  // The version page can open before the initial hello completes.
  identity=info;
  await settle();
  assert.deepEqual(calls.splice(0).map(c=>c.op),['update_processes']);
  const fields=findAll(root,n=>n.localName==='input' && n.id!=='update-download-dest');
  [fields[0].value,fields[1].value,fields[2].value]=['update.json','A'.repeat(64),'next'];
  const stage=named(root,'暂存到新目录');
  assert.ok(stage.disabled);
  if(patch.fresh)return {root,calls,fields,stage,messages,copied};
  await named(root,'预览升级').fire();
  assert.equal(calls[0].args.sha256,'a'.repeat(64));
  assert.equal(stage.disabled,false);
  assert.match(root.textContent,/当前运行版本 1\.0\.0 → 候选清单声明版本 1\.1\.0/);
  assert.match(root.textContent,/未运行候选程序，尚未核实程序自报版本/);
  return {root,calls,fields,stage,messages};
}

test('manual update identifies blockers and only requests exit after confirmation',async()=>{
  let approve=false,blockers=[37],failure='update_busy';
  const current={path:'current.exe',servers:2};
  const {root,calls,copied}=await open((title,text)=>{
    assert.match(text,/current\.exe/);
    return approve;
  },null,{fresh:true,processes:()=>({...current,blockers}),exit:()=>{if(failure)throw {code:failure};}});
  const exit=named(root,'退出并释放文件');
  assert.ok(exit.disabled);
  assert.match(root.textContent,/v1\.0\.0.*2 个后台 MCP 服务.*PID 37/);
  await named(root,'复制路径').fire();
  assert.deepEqual(copied,['current.exe']);
  blockers=[];
  await named(root,'刷新占用').fire();
  await exit.fire();
  assert.deepEqual(calls.map(c=>c.op),['update_processes']);
  approve=true;
  await exit.fire();
  assert.match(root.textContent,/任务结束后重试/);
  assert.ok(!root.inert && !exit.disabled);
  failure=null;
  await exit.fire();
  assert.ok(root.inert && exit.disabled);
  const last=calls.at(-1);
  assert.equal(last.op,'update_exit');
  assert.equal(last.confirmed,true);
  assert.deepEqual(Object.keys(last.args),[]);
});

test('local update staging requires the exact visible review and explicit confirmation',async()=>{
  const declined=await open(false);
  await declined.stage.fire();
  assert.equal(declined.calls.length,1);
  const p=await open(true);
  p.fields[2].value='another';
  await p.fields[2].fire('input');
  assert.ok(p.stage.disabled);
  await named(p.root,'预览升级').fire();
  await p.stage.fire();
  assert.equal(p.calls.at(-1).args.request.dest,'another');
  assert.ok(p.stage.disabled);
  assert.match(p.root.textContent,/已暂存并读回/);
  assert.equal(p.messages.length,0);
});

test('a destination edit without an input event cannot stage a stale package',async()=>{
  const p=await open(true);
  p.fields[2].value='another';
  await p.stage.fire();
  assert.equal(p.calls.length,1);
  assert.ok(p.stage.disabled);
});

test('a detached update panel reports only a redacted staging outcome',async()=>{
  for(const fail of [true,false]){
    const pending=deferred();
    const p=await open(true,pending);
    const done=p.stage.fire();
    await settle();
    assert.equal(p.calls.at(-1).op,'update_stage');
    p.root.parentNode.replaceChildren();
    if(fail)pending.reject({code:'update_incomplete',message:'PRIVATE'});
    else pending.resolve();
    await done;
    assert.equal(p.messages.length,1);
    assert.match(p.messages[0][0],fail?/勿运行/:/未切换/);
    assert.doesNotMatch(JSON.stringify(p.messages),/PRIVATE|update\.json|next|[a-f0-9]{64}/i);
  }
});

test('a staged package is rechecked by the old program with only its manifest and the original trusted digest',async()=>{
  const p=await open(true);
  await p.stage.fire();
  const staged='next\\update.json';
  assert.equal(p.calls.length,2);
  await named(p.root,'填入暂存清单').fire();
  assert.equal(p.calls.length,2);
  assert.deepEqual(p.fields.map(n=>n.value),[staged,'a'.repeat(64),'']);
  await named(p.root,'只读复核整包').fire();
  const {op,args,confirmed}=p.calls.at(-1);
  assert.equal(op,'update_verify');
  assert.notEqual(confirmed,true);
  assert.deepEqual({...args},{manifest:staged,sha256:'a'.repeat(64)});
  assert.match(p.root.textContent,/只读复核通过.*四个约定文件/);
  assert.ok(p.stage.hidden && p.stage.disabled);
});

test('a lost staging result can be checked directly, with no destination or previous plan',async()=>{
  const p=await open(false,null,{fresh:true});
  p.fields[0].value=require('node:path').resolve('示例包','update.json');
  p.fields[2].value='';
  await named(p.root,'只读复核整包').fire();
  assert.deepEqual(p.calls.map(r=>r.op),['update_verify']);
  assert.equal(p.calls[0].args.manifest,p.fields[0].value);
  assert.ok(!Object.hasOwn(p.calls[0].args,'dest'));
  assert.match(p.root.textContent,/只读复核通过/);
  assert.ok(p.stage.disabled);
});

test('an inconsistent verification receipt cannot validate the folder or leave a pending stage',async()=>{
  for(const verify of [{plan_id:'f'.repeat(64)},{staged:false},{read_only:false},{verified_files:3},
    {activated:true},{client_changed:true},{candidate_executed:true},{network_used:true},{operation:'stage_update'},
    {manifest:'PRIVATE'},{manifest_sha256:'d'.repeat(64)},{candidate:null},{current:null}]){
    const p=await open(true,null,{verify});
    await named(p.root,'只读复核整包').fire();
    assert.ok(p.stage.hidden && p.stage.disabled);
    assert.match(p.root.textContent,/复核未通过/);
    assert.doesNotMatch(p.root.textContent,/PRIVATE|只读复核通过/);
    assert.deepEqual(p.calls.map(r=>r.op),['update_inspect','update_verify']);
  }
});

test('a late verify reply cannot approve or re-enable a superseded review',async()=>{
  const pending=deferred(),p=await open(true,null,{pending});
  const done=named(p.root,'只读复核整包').fire();
  await settle();
  assert.ok(p.stage.disabled && named(p.root,'预览升级').disabled);
  p.fields[0].value='changed';
  pending.resolve();
  await done;
  assert.equal(p.calls.length,2);
  assert.ok(p.stage.hidden && p.stage.disabled);
  assert.doesNotMatch(p.root.textContent,/只读复核通过|候选清单声明版本/);
});

test('a wrong staged location or member count cannot be offered as the read-only destination',async()=>{
  for(const stage of [{verified_files:3},{staged_manifest:'PRIVATE\\update.json'},{staged_manifest:null}]){
    const p=await open(true,null,{stage});
    await p.stage.fire();
    assert.ok(p.stage.disabled && named(p.root,'填入暂存清单').hidden);
    assert.doesNotMatch(p.root.textContent,/PRIVATE|已暂存并读回/);
    assert.equal(p.calls.length,2);
  }
});

test('local identity check only covers the current console process',async()=>{
  for(const server of [{},{desktop:false},{revision:'foreign'},{version:'1.1.0'}]){
    const p=await open(false,null,{fresh:true,server});
    await named(p.root,'核对当前程序').fire();
    assert.deepEqual(p.calls.map(c=>c.op),['update_status','read']);
    assert.equal(p.calls[1].args.id,'server.info');
    assert.deepEqual(Object.keys(p.calls[1].args.args),[]);
    assert.match(p.root.textContent,Object.keys(server).length?/无法核实中控台进程/:/当前中控台 server\.info.*1\.0\.0/);
    assert.match(p.root.textContent,/每个外部客户端.*server\.info/);
  }
});

const dest=require('node:path').win32.join('Z:', '示例 包', '新版本'),sha256='a'.repeat(64),plan_id='e'.repeat(64);
function release(op,state='newer'){
  const file=c=>({bytes:2048,sha256:c.repeat(64)});
  const current={name:'exiaor-jlceda-mcp',version:'1.0.0',revision:'unknown',target:'x86_64-pc-windows-msvc',
    desktop:true,staging_supported:true,...file('b')};
  const version=state==='newer'?'1.1.0':state==='local_newer'?'0.9.9':'1.0.0';
  const repository='https://github.com/onexs-xsi/exiaor-jlceda-mcp';
  const candidate={schema:1,repository,name:current.name,version,revision:'1'.repeat(40),
    target:current.target,desktop:true,program:file(state==='same_build'?'b':'d'),inventory:file('c'),notices:file('f')};
  const check=op==='update_check',staged=op==='update_download';
  return {current,candidate,state,operation:check?'check_release':'download_update',tag:'v'+version,
    release_url:repository+'/releases/tag/v'+version,manifest_sha256:sha256,network_used:true,staged,
    activated:false,candidate_executed:false,client_changed:false,...(check?{}:{destination:dest,plan_id}),
    ...(staged?{verified:true,verified_files:4,staged_manifest:dest+'\\update.json'}:{})};
}
async function online(approve,mock=op=>release(op)){
  const p=await open(approve,null,{online:mock,fresh:true});
  const find=named(p.root,'检查 GitHub 更新'),prepare=named(p.root,'预览下载');
  const download=named(p.root,'下载到新目录'),handoff=named(p.root,'带入离线复核');
  const [input]=findAll(p.root,n=>n.id==='update-download-dest');
  assert.ok(input.parentNode.hidden);
  await find.fire();
  assert.equal(p.calls.length,1);
  assert.deepEqual({...p.calls[0].args},{});
  return {...p,find,prepare,input,download,handoff};
}

test('GitHub check is manual and only a strictly newer package reveals the download form',async()=>{
  for(const [state,label] of [['local_newer',/不提供降级/],['same_version',/摘要不同/],['same_build',/无需下载/]]){
    const p=await online(true,op=>release(op,state));
    assert.match(p.root.textContent,label);
    assert.ok(p.input.parentNode.hidden && p.download.disabled);
  }
  for(const patch of [{state:'same_build'},{release_url:'PRIVATE'},{network_used:false},{staged:true}]){
    const p=await online(true,op=>({...release(op),...patch}));
    assert.ok(p.input.parentNode.hidden);
    assert.doesNotMatch(p.root.textContent,/PRIVATE|有更高版本/);
  }
  const p=await online(true,()=>{throw {code:'update_unpublished',message:'PRIVATE'};});
  assert.match(p.root.textContent,/暂无可用的正式发布包/);
  assert.doesNotMatch(p.root.textContent,/PRIVATE/);
});

test('download uses one reviewed plan and only hands the verified new manifest to a manual offline read',async()=>{
  let consent=false;
  const seen=[];
  const p=await online((title,text)=>{seen.push([title,text]);return consent;});
  assert.ok(!p.input.parentNode.hidden);
  p.input.value='relative';
  await p.prepare.fire();
  assert.equal(p.calls.length,1);
  p.input.value=dest;
  await p.prepare.fire();
  assert.deepEqual({...p.calls[1].args},{dest,sha256});
  await p.download.fire();
  assert.equal(p.calls.length,2);
  for(const field of [dest,sha256,'1'.repeat(40),'d'.repeat(64),'v1.1.0'])assert.ok(seen[0][1].includes(field));
  consent=true;
  await p.download.fire();
  assert.deepEqual(p.calls.map(c=>c.op),['update_check','update_prepare','update_download']);
  assert.deepEqual(p.calls.map(c=>c.confirmed===true),[false,false,true]);
  assert.deepEqual(JSON.parse(JSON.stringify(p.calls[2].args)),{request:{dest,sha256},plan_id});
  assert.ok(p.download.disabled && !p.handoff.parentNode.hidden);
  assert.match(p.root.textContent,/已下载并读回四个文件/);
  await p.handoff.fire();
  assert.equal(p.calls.length,3);
  assert.deepEqual(p.fields.map(f=>f.value),[dest+'\\update.json',sha256,'']);
  await named(p.root,'只读复核整包').fire();
  assert.equal(p.calls.at(-1).op,'update_verify');
  assert.match(p.root.textContent,/只读复核通过/);
});

test('changing the destination during confirmation or switching verification modes revokes approval',async()=>{
  const gate=deferred(),p=await online(()=>gate.promise);
  p.input.value=dest;
  await p.prepare.fire();
  const done=p.download.fire();
  await settle();
  p.input.value=dest+'2';
  gate.resolve(true);
  await done;
  assert.equal(p.calls.length,2);
  assert.ok(p.download.disabled);
  p.input.value=dest;
  await p.prepare.fire();
  await named(p.root,'预览升级').fire();
  assert.ok(p.download.disabled && !p.stage.disabled);
  await p.find.fire();
  assert.ok(p.stage.disabled && p.download.disabled);
});

test('changed package or incomplete receipts do not enable an offline handoff',async()=>{
  for(const [phase,patch] of [['update_prepare',{manifest_sha256:'b'.repeat(64)}],
    ['update_prepare',{candidate:{...release('update_check').candidate,revision:'a'.repeat(40)}}],
    ['update_download',{plan_id:'b'.repeat(64)}],['update_download',{verified_files:3}],
    ['update_download',{staged_manifest:'PRIVATE'}],['update_download',{client_changed:true}]]){
    const p=await online(true,op=>op===phase?{...release(op),...patch}:release(op));
    p.input.value=dest;
    await p.prepare.fire();
    if(phase==='update_download')await p.download.fire();
    assert.ok(p.download.disabled && p.handoff.parentNode.hidden);
    assert.doesNotMatch(p.root.textContent,/PRIVATE|已下载并读回/);
  }
});
