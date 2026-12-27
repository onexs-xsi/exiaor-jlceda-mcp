"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {createDom, settle, findAll, one, hasClass, cls, named, deferred} = require("./test_dom.cjs");
const source = readFileSync(join(__dirname,"records.js"),"utf8");
const now = Math.floor(Date.now()/1000);
const plan = (c,expires = now+300) => expires+"-"+c.repeat(64);
const id = plan("a"), other = plan("b");
const noRecord = () => {throw Object.assign(new Error("No local record"),{code:"no_record"});};
function history(project_id, offset = 0, items = [], total = items.length, incomplete = false) {
  return {project_id,offset,items,total,incomplete,next_offset:offset+items.length<total?offset+items.length:null};
}
function receipt(plan_id,state,project_id="A") {
  const intent = {document_type:"pcb",project_id,pcb_id:"board",operation:"add_track",save:true,
    revision:"1".repeat(64), backup_sha256:"2".repeat(64),time_unix:now};
  const recovery = {backup:"verified",revision_matches:true,host_checked:false,automatic_retry:false,restored:false};
  const result = {plan_id,state,pcb_id:"board",operation:"add_track",before_revision:intent.revision,
    phase:"complete",primitive_id:"trace",accepted:true,applied:true,saved:true,verified:true};
  if (state === "save_failed") Object.assign(result,{phase:"save",verified:false,saved:false});
  if (state === "unknown") Object.assign(result,{phase:"mutation",verified:false,applied:null,saved:null,accepted:null});
  return {plan_id,state,intent,result:state==="pending_or_unknown"?null:result,recovery,backup_verified:true};
}
function cancelled(plan_id) {
  return {plan_id,state:"cancelled",intent:null,result:{plan_id,state:"cancelled",
    scope:"local_desktop_plan_id",project_verified:false,time_unix:now,expires_unix:Number(plan_id.split("-")[0])},
    recovery:{backup:"not_applicable",revision_matches:null,host_checked:false,automatic_retry:false,restored:false},backup_verified:false};
}
async function mount({project="",initial={},status=noRecord,index=({project_id,offset})=>history(project_id,offset),
  confirm=()=>false,cancel=()=>{throw new Error("unexpected cancellation");},clock,context,directory}={}) {
  const dom = createDom(clock ? "Date.now = () => window.testTime();\n"+source : source,"records.js");
  if (clock) dom.window.testTime=clock;
  dom.window.libraryCreate=require("./library_create.js");
  const calls=[],prompts=[],notices=[],links=[];
  const ui = {
    icon:()=>"<svg></svg>",documents:directory,context:context??(()=>({project_id:project})),go:(...args)=>links.push(JSON.parse(JSON.stringify(args))),
    notify:(...msg)=>notices.push(msg),
    confirm:(...msg)=>{prompts.push(msg);return confirm();},
    async call(op,packet,confirmed) {
      const {id:cap,args}=packet;
      calls.push([op,cap,structuredClone(args),confirmed]);
      if (cap==="operation.history") return index(args);
      if (cap==="operation.status") return status(args.plan_id);
      if (cap==="operation.cancel") return cancel(args.plan_id);
      throw new Error("unknown test operation: "+cap);
    },
  };
  dom.window.renderRecords(dom.root,ui,initial);
  await settle();
  return {...dom,calls,prompts,notices,links};
}
const fieldIn = form=>one(form,n=>n.localName==="input","form input");
const projectForm = root=>one(root,n=>n.localName==="form" &&
  findAll(n,field=>field.placeholder==="输入完整工程 ID").length===1,"history project form");
async function lookup(app,plan_id) {
  const form=cls(app.root,"rec-lookup"),field=fieldIn(form);
  field.value=plan_id;await field.fire("input");await form.fire("submit");
}
async function enterCancel(app,value) {
  const section=cls(app.root,"rec-cancel");
  const form=one(section,n=>n.localName==="form","cancellation form");
  const field=fieldIn(form);
  field.value=value;await field.fire("input");
  return form;
}
const writes = app=>app.calls.filter(([op])=>op==="write");

test("project history uses its exact ID and paging; index presence never becomes a verified checksum",async()=>{
  const items=Array.from({length:11},(_,i)=>({plan_id:plan(i.toString(16)),time_unix:now-i,
    state:"verified",operation:"add_track",verified:true,backup_present:true,pcb_id:"board"}));
  const app=await mount({project:"A",index:({project_id,offset,limit})=>
    history(project_id,offset,items.slice(offset,offset+limit),items.length,true)});
  assert.deepEqual(app.calls[0],["read","operation.history",{project_id:"A",offset:0,limit:10},false]);
  assert.match(app.root.textContent,/索引不完整/);
  assert.match(cls(app.root,"rec-list").textContent,/备份存在 · 待校验/);
  assert.doesNotMatch(cls(app.root,"rec-list").textContent,/SHA-256 校验通过/);
  await named(app.root,"下一页").fire();
  assert.equal(app.calls.at(-1)[2].offset,10);
  assert.equal(findAll(app.root,hasClass("rec-item")).length,1);
  assert.deepEqual(writes(app),[]);
});

test("an explicit project and plan start independent, read-only lookups even in another context",async()=>{
  const index=deferred(), status=deferred();
  const app=await mount({project:"C",initial:{project_id:"B",plan_id:id},
    index:()=>index.promise,status:()=>status.promise});
  assert.deepEqual(app.calls,[
    ["read","operation.history",{project_id:"B",offset:0,limit:10},false],
    ["read","operation.status",{plan_id:id},false],
  ]);
  status.resolve(receipt(id,"verified","A"));await settle();
  assert.match(cls(app.root,"rec-details").textContent,/与左侧历史筛选不同/);
  index.resolve(history("B",0,[{plan_id:other,state:"verified"}]));await settle();
  assert.equal(cls(app.root,"rec-item").dataset.plan,other);
  assert.equal(fieldIn(cls(app.root,"rec-lookup")).value,id);
  assert.ok(cls(app.root,"rec-details").textContent.includes(id));
  assert.match(cls(app.root,"rec-details").textContent,/与左侧历史筛选不同/);
  assert.deepEqual(writes(app),[]);
});

test("结构变更的未知新对象与备份图纸分开展示，不列出无关文档",async()=>{
  const status=receipt(id,"partial");
  Object.assign(status.intent,{save:false,operation:"add_schematic",name:"电源"});
  status.result={state:"partial",verified:false,plan_id:id,operation:"add_schematic",target_id:"fresh",
    target_pcb_id:"unrelated",name:null,pcb_id:"board",page_id:null};
  const active={project:"Demo",project_id:"A",window_id:"1".repeat(64),document_id:"board",pcb_id:"board",page_id:""};
  const app=await mount({initial:{plan_id:id},status:async()=>status,context:()=>active});
  const details=cls(app.root,"rec-details");
  assert.match(details.textContent,/新建原理图.*部分完成.*备份锚点 · PCB ID.*请求名称.*电源.*待核实对象 ID.*fresh/);
  assert.doesNotMatch(details.textContent,/unrelated|回读名称/);
  await named(details,"对照备份锚点").fire();
  assert.deepEqual(app.links,[["tools",{id:"operation.recheck",args:{
    project:"Demo",project_id:"A",window_id:active.window_id,document_id:"board",plan_id:id}}]]);
  assert.deepEqual(app.calls,[["read","operation.status",{plan_id:id},false]]);
});

test("a plan-only handoff never selects an unrelated project or writes on a missing receipt",async()=>{
  const app=await mount({project:"A",initial:{plan_id:id},confirm:()=>true});
  assert.deepEqual(app.calls,[["read","operation.status",{plan_id:id},false]]);
  assert.equal(fieldIn(projectForm(app.root)).value,"");
  assert.equal(fieldIn(cls(app.root,"rec-lookup")).value,id);
  assert.match(cls(app.root,"rec-details").textContent,/本机未查到回执.*登记前失效.*不能证明写入未执行.*勿自动重试/);
  assert.deepEqual(app.prompts,[]);
});

test("late history and missing-receipt replies cannot overwrite a typed plan in another project",async()=>{
  const previous=deferred(), missing=deferred();
  const app=await mount({initial:{project_id:"A",plan_id:id},
    index:({project_id})=>project_id==="A"?previous.promise:history(project_id,0,[{plan_id:other}]),
    status:key=>key===id?missing.promise:receipt(key,"verified","B")});
  const input=fieldIn(cls(app.root,"rec-lookup"));
  input.value=other;await input.fire("input");
  missing.reject(Object.assign(new Error("missing"),{code:"no_record"}));await settle();
  assert.equal(cls(app.root,"rec-details").textContent,"");
  const form=projectForm(app.root);
  fieldIn(form).value="B";await form.fire("submit");
  assert.equal(input.value,"");
  await lookup(app,other);
  previous.resolve(history("A",0,[{plan_id:id}]));await settle();
  assert.equal(cls(app.root,"rec-item").dataset.plan,other);
  assert.ok(cls(app.root,"rec-details").textContent.includes(other));
  assert.deepEqual(writes(app),[]);
});

test("status honors the plan identity; unknown, pending, and failed save remain distinct",async()=>{
  const pending=plan("c");
  const app=await mount({status:key=>receipt(key,key===id?"unknown":key===other?"save_failed":"pending_or_unknown")});
  await lookup(app,id);
  assert.match(cls(app.root,"rec-details").textContent,/执行结果未知/);
  assert.match(cls(app.root,"rec-details").textContent,/变更已应用未记录/);
  assert.match(cls(app.root,"rec-details").textContent,/已保存未记录/);
  await lookup(app,other);
  assert.match(cls(app.root,"rec-details").textContent,/保存失败/);
  assert.match(cls(app.root,"rec-details").textContent,/变更已应用是/);
  assert.match(cls(app.root,"rec-details").textContent,/已保存否/);
  await lookup(app,pending);
  assert.match(cls(app.root,"rec-details").textContent,/结果待查/);
  assert.deepEqual(app.calls.map(c=>c.slice(0,2)),Array(3).fill(["read","operation.status"]));
  const wrong=await mount({initial:{plan_id:id},status:()=>receipt(other,"verified")});
  const mismatch=await mount({initial:{plan_id:id},status:()=>{
    const row=receipt(id,"verified");
    row.result.plan_id=other;
    return row;
  }});
  assert.match(cls(mismatch.root,"rec-details").textContent,/回执与查询的计划号不一致/);
  assert.equal(findAll(mismatch.root,hasClass("rec-backup")).length,0);
  assert.deepEqual(writes(mismatch),[]);
  assert.match(cls(wrong.root,"rec-details").textContent,/回执与查询的计划号不一致/);
  assert.doesNotMatch(cls(wrong.root,"rec-details").textContent,/执行时已核实/);
});

test("mismatched backup bytes do not imply that the document revision was independently checked",async()=>{
  const app=await mount({status:key=>{
    const row=receipt(key,"verified");
    row.recovery.revision_matches=false;
    if (key===id) {row.recovery.backup="mismatch";row.backup_verified=false;}
    return row;
  }});
  await lookup(app,id);
  const backup=cls(app.root,"rec-backup");
  assert.match(backup.textContent,/SHA-256 不匹配/);
  assert.match(backup.textContent,/备份与原修订未核验/);
  await lookup(app,other);
  assert.match(cls(app.root,"rec-backup").textContent,/SHA-256 校验通过/);
  assert.match(cls(app.root,"rec-backup").textContent,/备份与原修订不匹配/);
});

test("switching the history project clears the old receipt and ignores its outstanding status lookup",async()=>{
  const later=deferred();
  const app=await mount({project:"A",initial:{project_id:"A",plan_id:id},status:key=>key===other?later.promise:receipt(key,"verified")});
  assert.match(cls(app.root,"rec-details").textContent,/执行时已核实/);
  const form=projectForm(app.root);
  fieldIn(form).value="B";await form.fire("submit");
  assert.doesNotMatch(cls(app.root,"rec-details").textContent,/执行时已核实/);
  await lookup(app,id);
  assert.match(cls(app.root,"rec-details").textContent,/与左侧历史筛选不同/);
  await lookup(app,other);
  fieldIn(form).value="C";await form.fire("submit");
  later.resolve(receipt(other,"verified"));await settle();
  assert.doesNotMatch(cls(app.root,"rec-details").textContent,/执行时已核实/);
  assert.equal(fieldIn(cls(app.root,"rec-lookup")).value,"");
});

test("no local receipt is not proof of execution; expired unrecorded plans cannot enter the cancel form",async()=>{
  const app=await mount();
  assert.deepEqual(app.calls,[]);
  await lookup(app,"invalid");
  assert.deepEqual(app.calls,[]);
  await lookup(app,plan("a",now-60));
  assert.match(cls(app.root,"rec-details").textContent,/本机未查到回执/);
  assert.match(cls(app.root,"rec-details").textContent,/有效期已过/);
  assert.equal(findAll(app.root,hasClass("rec-cancel")).length,0);
  assert.deepEqual(writes(app),[]);
  const previous=await mount({initial:{plan_id:plan("b",now-100)},status:cancelled});
  assert.match(cls(previous.root,"rec-details").textContent,/已取消 · 未派发/);
  assert.doesNotMatch(cls(previous.root,"rec-details").textContent,/本机未查到回执/);
});

test("cancellation requires a second exact ID and explicit confirmation, then rereads one unscoped local receipt",async()=>{
  let confirmed=false,claimed=false;
  const app=await mount({initial:{plan_id:id},confirm:()=>confirmed,
    status:key=>claimed?cancelled(key):noRecord(),cancel:key=>{claimed=true;return cancelled(key).result;}});
  let form=await enterCancel(app,other);
  assert.equal(named(form,"取消此计划").disabled,true);
  await form.fire("submit");
  assert.equal(app.prompts.length,0);
  form=await enterCancel(app,id);
  await form.fire("submit");
  assert.equal(app.prompts.length,1);
  assert.match(app.prompts[0][1],/无法验证其工程归属/);
  assert.deepEqual(writes(app),[]);
  confirmed=true;await form.fire("submit");
  assert.deepEqual(writes(app),[["write","operation.cancel",{plan_id:id},true]]);
  assert.deepEqual(app.calls.at(-1),["read","operation.status",{plan_id:id},false]);
  assert.match(cls(app.root,"rec-details").textContent,/取消记录不含已验证的工程身份/);
});

test("a changed selection during confirmation discards the write; a consumed plan is never retried",async()=>{
  const answer=deferred();
  const stale=await mount({initial:{plan_id:id},confirm:()=>answer.promise});
  const form=await enterCancel(stale,id),pending=form.fire("submit");
  await settle();await lookup(stale,other);
  answer.resolve(true);await pending;
  assert.deepEqual(writes(stale),[]);
  const consumed=await mount({initial:{plan_id:id},confirm:()=>true,cancel:()=>{
    throw Object.assign(new Error("already claimed"),{code:"plan_consumed"});
  }});
  await (await enterCancel(consumed,id)).fire("submit");
  assert.equal(writes(consumed).length,1);
  assert.match(cls(consumed.root,"rec-details").textContent,/计划号已被占用/);
  assert.equal(findAll(consumed.root,hasClass("rec-cancel")).length,0);
});

test("取消回包期间切到另一个计划，完成、未知与未派发的提示保留原编号，只读核对",async()=>{
  for (const outcome of ["cancelled","unknown","unsent","wrong_id"]) {
    const pending=deferred();
    let completed=false;
    const app=await mount({initial:{plan_id:id},confirm:()=>true,cancel:()=>pending.promise,
      status:key=>key===other?receipt(other,"verified"):completed && outcome==="cancelled"?cancelled(id):noRecord()});
    const form=await enterCancel(app,id), submitted=form.fire("submit");
    await settle();
    assert.equal(writes(app).length,1);
    await lookup(app,other);
    completed=true;
    if (outcome==="cancelled" || outcome==="wrong_id") pending.resolve(cancelled(outcome==="cancelled"?id:other).result);
    else pending.reject(outcome==="unsent"?{code:"busy",notSent:true,message:"队列已满"}:{code:"outcome_unknown"});
    await submitted;
    const notice=cls(app.root,"rec-cancel-notice");
    assert.match(notice.textContent,new RegExp(id));
    assert.ok(!notice.textContent.includes(other));
    assert.match(notice.textContent,{cancelled:/已确认取消/,unknown:/没有确认本次操作的最终结果/,
      unsent:/未派发.*队列已满/,wrong_id:/取消结果尚未确认/}[outcome]);
    assert.equal(fieldIn(cls(app.root,"rec-lookup")).value,other);
    assert.ok(cls(app.root,"rec-details").textContent.includes(other));
    assert.equal(app.calls.length,3);
    await named(notice,"核对此次取消的计划号").fire();
    assert.deepEqual(app.calls.at(-1),["read","operation.status",{plan_id:id},false]);
    assert.equal(fieldIn(cls(app.root,"rec-lookup")).value,id);
    assert.equal(writes(app).length,1);
  }
});

test("队列拒绝且未派发时保留原表单，下一次点击仍需单独确认",async()=>{
  let approve=true;
  const app=await mount({initial:{plan_id:id},confirm:()=>approve,
    cancel:()=>{throw {code:"busy",notSent:true,message:"队列已满"};}});
  const form=await enterCancel(app,id);
  await form.fire("submit");
  assert.match(cls(app.root,"rec-cancel-notice").textContent,/此次取消请求未派发/);
  assert.equal(named(form,"取消此计划").disabled,false);
  assert.equal(app.calls.length,2);
  approve=false;
  await form.fire("submit");
  assert.equal(app.prompts.length,2);
  assert.equal(writes(app).length,1);
});

test("the local cancel window uses the same inclusive and exclusive whole-second boundaries as the backend",async()=>{
  const seconds=2_000_000_000;
  const app=await mount({clock:()=>seconds*1000+999});
  for (const [delta,allowed] of [[-1,false],[0,false],[1,true],[599,true],[600,true],[601,false]]) {
    await lookup(app,plan("a",seconds+delta));
    assert.equal(findAll(app.root,hasClass("rec-cancel")).length,Number(allowed),"seconds from now: "+delta);
  }
  assert.match(cls(app.root,"rec-details").textContent,/十分钟有效窗口/);
  const count=app.calls.length;
  await lookup(app,"18446744073709551616-"+"a".repeat(64));
  assert.equal(app.calls.length,count);
  assert.deepEqual(writes(app),[]);
});

test("a plan expiring before or during confirmation never dispatches a cancel request",async()=>{
  const seconds=2_000_000_000, key=plan("b",seconds+1);
  for (const duringPrompt of [false,true]) {
    let milliseconds=seconds*1000+999;
    const answer=deferred();
    const app=await mount({initial:{plan_id:key},clock:()=>milliseconds,confirm:()=>answer.promise});
    const form=await enterCancel(app,key);
    if (!duringPrompt) milliseconds++;
    const click=form.fire("submit");await settle();
    milliseconds=(seconds+1)*1000;
    answer.resolve(true);await click;
    assert.equal(app.prompts.length,Number(duringPrompt));
    assert.match(cls(app.root,"rec-details").textContent,/有效期已过/);
    assert.deepEqual(writes(app),[]);
  }
});

function replacementReceipt(plan_id,state) {
  const data=receipt(plan_id,state);
  data.intent={project_id:"A",operation:"replace_part",page_id:"sheet",save:true,time_unix:now,
    backup_sha256:"2".repeat(64),revision:"1".repeat(64)};
  data.result={plan_id,operation:"replace_part",page_id:"sheet",state,saved:false,
    verified:false,before_revision:data.intent.revision,primitive_id:null,
    previous_primitive_id:"old-part",source_accepted:null};
  return data;
}

test("换件源接口已接受且保存应答成功时，读回未核实仍按结果未知显示",async()=>{
  const app=await mount({initial:{plan_id:id},status:key=>{
    const data=replacementReceipt(key,"unknown");
    Object.assign(data.result,{primitive_id:"candidate",source_accepted:true,saved:true,phase:"after_save"});
    return data;
  }});
  const text=cls(app.root,"rec-details").textContent;
  assert.match(text,/执行结果未知/);
  assert.match(text,/换件前图元 IDold-part/);
  assert.match(text,/源接口返回的图元 IDcandidate/);
  assert.match(text,/源接口已接受换件是/);
  assert.match(text,/宿主报告保存成功是/);
  assert.match(text,/执行阶段保存后读回/);
  assert.match(text,/最终结果仍未核实.*勿重复换件/);
  assert.doesNotMatch(text,/执行时已核实|已保存是|变更已应用是/);
  assert.deepEqual(writes(app),[]);
});

test("换件接收证据只属于同页换件回执，切换目标或取消后清除",async()=>{
  const app=await mount({initial:{plan_id:id},status:key=>{
    if (key===id) return replacementReceipt(key,"unknown");
    if (key===plan("d")) {
      const mismatched=replacementReceipt(key,"unknown");
      Object.assign(mismatched.result,{page_id:"another-sheet",primitive_id:"foreign",source_accepted:true});
      return mismatched;
    }
    const data=key===other?receipt(key,"verified"):cancelled(key);
    Object.assign(data.result,{previous_primitive_id:"foreign",source_accepted:true});
    return data;
  }});
  const detail=()=>cls(app.root,"rec-details").textContent;
  assert.match(detail(),/源接口已接受换件未记录/);
  assert.doesNotMatch(detail(),/源接口已接受换件请求/);
  for (const key of [other,plan("d"),plan("c")]) {
    await lookup(app,key);
    assert.doesNotMatch(detail(),/源接口|换件前图元|old-part|foreign/);
  }
  assert.match(detail(),/已取消 · 未派发/);
  assert.deepEqual(writes(app),[]);
});

const selectedSheet={project:'Demo',project_id:'A',window_id:'2'.repeat(64),document_id:'B',
  page_id:'B',schematic_id:'SCH',pcb_id:''};

function libraryRecord(operation,state='unknown',backup='missing'){
  const entry=receipt(id,state);
  const placement=operation==='place_project_device';
  const identity={operation,project_id:'A',page_id:'B',window_id:selectedSheet.window_id,library_id:'project'};
  if(placement)Object.assign(identity,{creation_plan_id:other,device_id:'device',symbol_id:'symbol',footprint_id:'fp'});
  entry.intent={...identity,document_type:'page',save:false,tab_id:'page-tab',revision:'1'.repeat(64),
    terminal_count:9,backup_sha256:'2'.repeat(64),time_unix:now};
  entry.result=state==='pending_or_unknown'?null:{...identity,plan_id:id,state,verified:state==='verified',
    saved:false,before_revision:entry.intent.revision,phase:placement?'readback':'verify_footprint',
    ...(placement?{primitive_id:'placed-part'}:{})};
  entry.backup_verified=backup==='verified';
  Object.assign(entry.recovery,{backup,revision_matches:backup==='missing'?null:backup==='verified'});
  return entry;
}

test('图页备份缺失或摘要不符时仍能只读复查工程库及实例，文档对照保持关闭',async()=>{
  for(const [operation,state] of [['create_project_device','unknown'],['link_project_device','verified'],
      ['create_project_device','pending_or_unknown'],['place_project_device','unknown'],['place_project_device','verified']]){
    for(const backup of ['missing','mismatch','verified']){
      const entry=libraryRecord(operation,state,backup),placement=operation==='place_project_device';
      const app=await mount({initial:{plan_id:id},status:()=>entry,context:()=>({...selectedSheet,path:'unrelated'})});
      const panel=cls(app.root,'rec-details');
      assert.equal(panel.textContent.includes('对照当前文档'),backup==='verified');
      assert.equal(panel.textContent.includes('仅可带入只读复查参数'),backup!=='verified');
      assert.deepEqual(app.links,[]);
      await named(panel,placement?'复查放置实例':'复查自建器件').fire();
      const {project,project_id,window_id,page_id}=selectedSheet;
      assert.deepEqual(app.links,[['tools',{id:placement?'parts.placement_status':'parts.creation_status',
        args:{project,project_id,window_id,page_id,plan_id:id}}]]);
      assert.deepEqual(app.calls,[['read','operation.status',{plan_id:id},false]]);
      assert.deepEqual(app.prompts,[]);
    }
  }
});

test('只读复查仍需目标和回执身份匹配，缺少原实例 ID 时不能推测',async()=>{
  for(const mutate of [x=>x.intent.window_id='',x=>x.intent.library_id='external',x=>x.intent.page_id='else',
      x=>x.intent.pcb_id='board',x=>x.intent.save=true,x=>x.result.project_id='other',x=>x.result.page_id='other',
      x=>x.result.window_id='3'.repeat(64),x=>x.result.operation='add_part',x=>x.result.before_revision='0'.repeat(64),
      x=>x.result.state='verified',x=>x.state=x.result.state='corrupt',x=>x.result.verified=true,
      x=>x.result=null,x=>x.result.plan_id=other,x=>x.result.primitive_id=' ',x=>delete x.result.primitive_id,
      x=>x.result.footprint_id='else',x=>x.result.creation_plan_id=id,x=>x.result.phase='prepare']){
    const entry=libraryRecord('place_project_device');
    mutate(entry);
    const app=await mount({initial:{plan_id:id},status:()=>entry,context:()=>selectedSheet});
    assert.doesNotMatch(cls(app.root,'rec-details').textContent,/复查自建器件|复查放置实例|对照当前文档/);
    assert.deepEqual(app.links,[]);
  }
  for(const diff of [{project_id:'C'},{window_id:'e'.repeat(64)},{document_id:'other'},{pcb_id:'B'},{page_id:'other'}]){
    const app=await mount({initial:{plan_id:id},status:()=>libraryRecord('create_project_device'),
      context:()=>({...selectedSheet,...diff})});
    assert.doesNotMatch(cls(app.root,'rec-details').textContent,/复查自建器件/);
  }
});

test('复查按钮在图页、窗口或目录变化后不转交旧目标',async()=>{
  for(const operation of ['create_project_device','place_project_device'])for(const drift of ['document_id','window_id','directory']){
    const ctx={...selectedSheet};
    let directory={};
    const app=await mount({initial:{plan_id:id},status:()=>libraryRecord(operation),
      context:()=>ctx,directory:()=>directory});
    const inspect=named(app.root,operation==='place_project_device'?'复查放置实例':'复查自建器件');
    if(drift==='directory')directory={};
    else ctx[drift]='changed';
    await inspect.fire();
    assert.deepEqual(app.links,[]);
    assert.deepEqual(app.calls,[['read','operation.status',{plan_id:id},false]]);
  }
});
test('单文档需激活同一窗口及备份图页，只预填当前文档，不携带其他上下文',async()=>{
  const status=()=>{
    const row=receipt(id,'rejected');
    delete row.intent.pcb_id;
    Object.assign(row.intent,{page_id:'B',document_type:'page',window_id:selectedSheet.window_id,operation:'add_part'});
    row.result={state:'rejected',plan_id:id,page_id:'B',verified:false,applied:false,saved:false};
    return row;
  };
  for(const diff of [{page_id:'C',document_id:'C'},{document_id:''},{page_id:'',pcb_id:'B'},
      {project_id:'X'},{window_id:'a'.repeat(64)},{window_id:''}]){
    const app=await mount({initial:{plan_id:id},context:()=>({...selectedSheet,...diff}),status});
    const panel=cls(app.root,'rec-details');
    assert.match(panel.textContent,/变更已拒绝.*手动激活.*刷新目录/);
    assert.doesNotMatch(panel.textContent,/对照当前文档/);
    assert.deepEqual(app.calls,[['read','operation.status',{plan_id:id},false]]);
  }
  const ctx={...selectedSheet,path:'unrelated'};
  let directory={};
  const app=await mount({initial:{plan_id:id},context:()=>ctx,directory:()=>directory,status});
  const check=named(app.root,'对照当前文档');
  ctx.document_id=ctx.page_id='C';
  await check.fire();
  ctx.document_id=ctx.page_id='B';
  directory={};
  await check.fire();
  assert.deepEqual(app.links,[]);
  await lookup(app,id);
  await named(app.root,'对照当前文档').fire();
  assert.deepEqual(app.links,[['tools',{id:'operation.recheck',args:{
    project:'Demo',project_id:'A',window_id:ctx.window_id,document_id:'B',plan_id:id}}]]);
  assert.deepEqual(app.calls.map(c=>c[1]),['operation.status','operation.status']);
});
test('传输观察只说明调用链进度，未绑定的答复不能变成保存或持久化证据',async()=>{
  for(const [stage,label] of [
    ['not_attempted',/进程未能启动/],['no_confirmed_reply',/无法判断保存调用是否执行/],
    ['reply_unbound',/收到调用答复.*保存结果未知/]
  ]){
    const data=groupReport();
    Object.assign(data.result,{transport_stage:stage,host_accepted:null});
    const app=await mount({initial:{plan_id:id},status:()=>data});
    const text=cls(app.root,'rec-details').textContent;
    assert.match(text,label);
    assert.match(text,/宿主确认保存未核实/);
    assert.doesNotMatch(text,/已进入原生保存调用是|宿主确认保存是|磁盘已持久化是/);
    assert.deepEqual(writes(app),[]);
  }
});

test('native acknowledgement followed by a readback deadline does not certify the group',async()=>{
  const report=groupReport();
  Object.assign(report.result,{phase:'readback_deadline',host_accepted:true,saved:true,dispatched:true,
    transport_stage:null,transport_error:null,active_restored:null});
  const app=await mount({initial:{plan_id:id},status:()=>report});
  const details=cls(app.root,'rec-details').textContent;
  assert.match(details,/宿主确认保存是/);
  assert.match(details,/剩余时间不足.*逐页读回/);
  assert.doesNotMatch(details,/执行时已核实|已保存是|已核对图页数/);
  assert.deepEqual(writes(app),[]);
});

function groupReport(old=false) {
  const data=receipt(id,'unknown');
  data.intent={project_id:'A',page_id:'A',window_id:'1'.repeat(64),operation:'save_pages',save:true,
    revision:'3'.repeat(64),scope_id:'4'.repeat(64),related_pages:[{id:'B',tab_id:'tabB'}],
    ...(old?{}:{save_schematic_id:'SCH'})};
  data.result={plan_id:id,state:'unknown',operation:'save_pages',page_id:'A',saved:null,
    before_revision:data.intent.revision,verified:false,host_accepted:false,scope_id:data.intent.scope_id,
    dispatched:null,active_restored:null,transport_error:'cli_timeout',independent_persistence_verified:false};
  return data;
}

test('重连后仅预填当前选中的已备份页，旧回执明确父图证据边界',async()=>{
  for(const old of [false,true])for(const idPage of ['A','B']){
    const ctx={...selectedSheet,page_id:idPage,document_id:idPage};
    const app=await mount({project:'A',initial:{project_id:'A',plan_id:id},status:()=>groupReport(old),context:()=>ctx});
    const panel=cls(app.root,'rec-details');
    assert.match(panel.textContent,/宿主确认保存未核实/);
    assert.match(panel.textContent,/保存结果未知/);
    assert.equal(panel.textContent.includes('早期记录'),old);
    assert.doesNotMatch(panel.textContent,/已保存是/);
    await named(panel,'带入本页只读对照').fire();
    const {project,project_id,window_id,schematic_id}=ctx;
    assert.deepEqual(app.links,[['tools',{id:'operation.recheck',args:{
      project,project_id,window_id,document_id:idPage,plan_id:id,save_schematic_id:schematic_id}}]]);
    assert.equal(app.calls.length,2);
    assert.deepEqual(writes(app),[]);
  }
});

test('wrong project, parent, page, stale query and changed selection never supply an operation recheck',async()=>{
  const foreign=[{project_id:'C'},{window_id:''},{schematic_id:'other'},{document_id:'other'},
    {page_id:'C',document_id:'C'},{pcb_id:'pcb'},{page_id:''}];
  for(const patch of foreign){
    const ctx={...selectedSheet,...patch};
    const app=await mount({initial:{plan_id:id},status:()=>groupReport(),context:()=>ctx});
    assert.doesNotMatch(app.root.textContent,/带入本页只读对照/);
  }
  for(const drift of ['window_id','schematic_id','page_id','project_id','refresh','directory','form']){
    let directory={};
    const ctx={...selectedSheet};
    const app=await mount({project:'A',initial:{project_id:'A',plan_id:id},status:()=>groupReport(),context:()=>ctx,directory:()=>directory});
    const check=named(app.root,'带入本页只读对照');
    if(drift==='refresh')await named(app.root,'刷新工程历史').fire();
    else if(drift==='directory')directory={};
    else if(drift==='form'){
      await lookup(app,other);
      assert.equal(check.isConnected,false);
      assert.deepEqual(app.links,[]);
      continue;
    }
    else ctx[drift]='changed';
    await check.fire();
    assert.deepEqual(app.links,[]);
    assert.deepEqual(writes(app),[]);
  }
});

test('incomplete local evidence never appears as saved or an editor acknowledgement',async()=>{
  const reply=groupReport();
  reply.result=null;
  reply.recovery.missing_save_field='dispatched';
  const app=await mount({initial:{plan_id:id},status:()=>reply});
  const panel=cls(app.root,'rec-details');
  assert.match(panel.textContent,/回执缺少核验字段 dispatched/);
  assert.doesNotMatch(panel.textContent,/已保存是|宿主确认保存是|执行时已核实/);
});

test("工程库创建未获保存答复时仅说明中断环节和如何复查",async()=>{
  const entry=receipt(id,"unknown");
  Object.assign(entry.intent,{operation:"create_project_device",save:false});
  Object.assign(entry.result,{operation:entry.intent.operation,phase:"verify_footprint",failure_step:"save_response"});
  const read=async()=>cls((await mount({initial:{plan_id:id},status:()=>entry})).root,"rec-details").textContent;
  assert.match(await read(),/中断环节未取得编辑器明确的保存成功答复.*不要重放/);
  entry.result.failure_step="private-details";
  assert.doesNotMatch(await read(),/private-details|重放保存/);
  delete entry.result.failure_step;
  assert.doesNotMatch(await read(),/中断环节/);
});

test("native rejection labels do not claim the request was never dispatched",async()=>{
  const app=await mount({initial:{plan_id:id},status:key=>replacementReceipt(key,"rejected")});
  assert.match(cls(app.root,"rec-details").textContent,/变更已拒绝/);
  assert.doesNotMatch(cls(app.root,"rec-details").textContent,/执行前已拒绝|未派发/);
});
