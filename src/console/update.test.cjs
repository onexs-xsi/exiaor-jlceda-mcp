'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createDom,named,findAll}=require('./test_dom.cjs');
const code=readFileSync(require.resolve('./update.js'),'utf8');

async function open(approve){
  const {window,root}=createDom(code,'update.js');
  const calls=[];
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
      verified:true,staged:false,activated:false,manifest_sha256:args.sha256,manifest:args.manifest,destination:args.dest,
      plan_id:'f'.repeat(64),current:{...info,sha256:'b'.repeat(64)},candidate:{name:info.name,version:'1.1.0',program:{sha256:'d'.repeat(64)}}
    };
    assert.equal(op,'update_stage');
    assert.equal(confirmed,true);
    assert.equal(args.plan_id,'f'.repeat(64));
    return {plan_id:args.plan_id,staged:true,verified:true,activated:false,client_changed:false,candidate_executed:false};
  };
  window.renderUpdate(root,info,{element,button,call,confirm:async()=>approve});
  assert.equal(calls.length,0);
  const fields=findAll(root,n=>n.localName==='input');
  [fields[0].value,fields[1].value,fields[2].value]=['update.json','A'.repeat(64),'next'];
  const stage=named(root,'暂存到新目录');
  assert.ok(stage.disabled);
  await named(root,'预览升级').fire();
  assert.equal(calls[0].args.sha256,'a'.repeat(64));
  assert.equal(stage.disabled,false);
  return {root,calls,fields,stage};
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
});

test('a destination edit without an input event cannot stage a stale package',async()=>{
  const p=await open(true);
  p.fields[2].value='another';
  await p.stage.fire();
  assert.equal(p.calls.length,1);
  assert.ok(p.stage.disabled);
});
