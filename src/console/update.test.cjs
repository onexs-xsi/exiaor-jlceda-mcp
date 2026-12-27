'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll,deferred,settle}=require('./test_dom.cjs');
const code=readFileSync(require.resolve('./update.js'),'utf8');

async function open(approve,pendingStage){
  const {window,root}=createDom(code,'update.js');
  const calls=[],messages=[];
  const element=(tag,css,text)=>{
    const n=new root.constructor(tag);n.className=css;if(text)n.textContent=text;return n;
  };
  const button=(label,action)=>{
    const b=element('button','',label);b.addEventListener('click',action);return b;
  };
  const info={name:'exiaor-jlceda-mcp',version:'1.0.0',revision:'unknown'};
  const call=async(op,args,confirmed)=>{
    calls.push({op,args,confirmed});
    if(op==='update_status')return {...info,sha256:'b'.repeat(64)};
    if(op==='update_inspect')return {
      verified:true,staged:false,activated:false,candidate_executed:false,manifest_sha256:args.sha256,manifest:args.manifest,destination:args.dest,
      plan_id:'f'.repeat(64),current:{...info,sha256:'b'.repeat(64)},candidate:{name:info.name,version:'1.1.0',revision:'1'.repeat(40),
        desktop:true,target:'x86_64-pc-windows-msvc',program:{sha256:'d'.repeat(64)}}
    };
    assert.equal(op,'update_stage');
    assert.equal(confirmed,true);
    assert.equal(args.plan_id,'f'.repeat(64));
    if(pendingStage)await pendingStage.promise;
    return {plan_id:args.plan_id,staged:true,verified:true,activated:false,client_changed:false,candidate_executed:false};
  };
  let identity=null;
  window.renderUpdate(root,()=>identity,{element,button,call,confirm:async()=>approve,notify:(...m)=>messages.push(m)});
  assert.equal(calls.length,0);
  // The setup page can open before the initial hello completes.
  identity=info;
  const fields=findAll(root,n=>n.localName==='input');
  [fields[0].value,fields[1].value,fields[2].value]=['update.json','A'.repeat(64),'next'];
  const stage=named(root,'暂存到新目录');
  assert.ok(stage.disabled);
  await named(root,'预览升级').fire();
  assert.equal(calls[0].args.sha256,'a'.repeat(64));
  assert.equal(stage.disabled,false);
  assert.match(root.textContent,/当前运行版本 1\.0\.0 → 候选清单声明版本 1\.1\.0/);
  assert.match(root.textContent,/未运行候选程序，尚未核实程序自报版本/);
  return {root,calls,fields,stage,messages};
}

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
