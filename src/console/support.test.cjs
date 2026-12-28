"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {createDom, cls, named, findAll, deferred} = require("./test_dom.cjs");

const source = readFileSync(join(__dirname, "support.js"), "utf8");
const caps = {read:2,write:1};
const probe = {schema:2, version:"1.2.3", cli:"available", cli_file_version:"4.1.140", storage:"absent", revision:"unknown",
  os:"windows",arch:"x86_64",target_env:"msvc",pointer_bits:64,capabilities:{cli:caps,file:caps,local:caps}};
const panic = {kind:"panic",version:"1.2.3",revision:"unknown",os:"windows",arch:"x86_64",
  scene:"serve",module:"mcp",site:7,hour_utc:490000};
const history = {schema:1,status:"ok",limit:8,retention_days:14,events:[panic]};
const destination = "https://example.invalid/reports";
const report_id = "a".repeat(32), sha256 = "b".repeat(64);
const preview = (target="probe", data=probe) => ({
  target, destination, report_id, sha256, send_supported:true, retention_days:90,
  payload:{schema:1, kind:target==="probe"?"probe":"panic", report_id, consent:"once", data}
});
const ack = {status:"accepted", report_id, destination};

function page(...results) {
  const dom = createDom(source, "support.js");
  const calls = [], prompts = [], answers = [], copied = [];
  const dispose=dom.window.renderSupport(dom.root, {
    async call(op, args={}, confirmed=false) {
      calls.push(structuredClone({op,args,confirmed}));
      if(op==="support_discard") return {};
      const reply = results.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
    async confirm(title,message) {prompts.push({title,message});return answers.shift();},
    copyText(text) {copied.push(text);}
  });
  return {...dom,dispose,calls,prompts,answers,copied,click:label=>named(dom.root,label).fire()};
}

test("候选文件版本与窗口核对分开，仅接受 Windows 数字版本", async () => {
  const p = page(probe,{...probe,cli_file_version:null});
  await p.click("查看本机环境");
  assert.match(p.root.textContent,/4\.1\.140/);
  assert.match(p.root.textContent,/editor\.info/);
  await p.click("查看本机环境");
  assert.match(p.root.textContent,/未读到数字版本/);
  for (const patch of [{cli:"unavailable"},{os:"other"},{cli_file_version:"4.01.140"},
      {cli_file_version:"4.1.140.0"},{cli_file_version:"65536.1.140"},{cli_file_version:"private path"}]) {
    const other=page({...probe,...patch});
    await other.click("查看本机环境");
    assert.match(other.root.textContent,/无法检查环境/);
    assert.doesNotMatch(other.root.textContent,/private path/);
  }
});

test("打开不采集，预览展示完整 JSON，取消与重复授权相互独立", async () => {
  const p = page(preview(), ack);
  assert.equal(p.calls.length,0);
  await p.click("预览环境报告");
  assert.deepEqual(JSON.parse(cls(p.root,"support-json").textContent),preview().payload);
  p.answers.push(false,true);
  await p.click("发送这份报告");
  assert.equal(p.calls.length,1);
  assert.ok(p.prompts[0].message.includes(destination));
  assert.match(p.prompts[0].message,/90 天/);
  await p.click("发送这份报告");
  assert.deepEqual(p.calls[1],{op:"support_send",args:{report_id,sha256},confirmed:true});
  await p.click("复制回执号");
  assert.deepEqual(p.copied,[report_id]);
});

test("序号漂移拒绝发送，清空本机记录须单独确认，部分完成明示", async () => {
  const p = page(history,preview("panic-1",{...panic,site:9}),{schema:1,status:"partial",removed:1});
  await p.click("查看记录");
  await cls(p.root,"support-event").fire();
  assert.match(p.root.textContent,/预览无法核对/);
  assert.equal(findAll(p.root,n=>n.textContent==="发送这份报告").length,0);
  p.answers.push(false,true);
  await p.click("清空本机记录");
  assert.equal(p.calls.length,2);
  await p.click("清空本机记录");
  assert.deepEqual(p.calls[2],{op:"support_clear",args:{},confirmed:true});
  assert.match(p.root.textContent,/部分记录无法处理/);
});

test("同小时同版本的记录分列提交和区段，旧记录的未知提交不能匹配新记录", async () => {
  const newer={...panic,revision:"abc123def456"};
  const p=page({...history,events:[panic,newer,{...panic,site:0}]},preview("panic-1",newer));
  await p.click("查看记录");
  const rows=findAll(p.root,n=>n.className==="support-event");
  assert.match(rows[0].textContent,/提交未声明 · 区段 7/);
  assert.match(rows[1].textContent,/提交 abc123def456 · 区段 7/);
  assert.match(rows[2].textContent,/区段 未知/);
  await rows[0].fire();
  assert.match(p.root.textContent,/预览无法核对/);
  assert.equal(findAll(p.root,n=>n.textContent==="发送这份报告").length,0);
});

test("迟到的预览无法覆盖刷新，离开页面后旧确认不生效", async () => {
  const pending = deferred(), answer = deferred();
  const p = page(pending.promise,history,preview("panic-1",panic));
  const request = p.click("预览环境报告");
  await p.click("查看记录");
  pending.resolve(preview());
  await request;
  assert.equal(findAll(p.root,n=>n.textContent==="发送这份报告").length,0);
  await cls(p.root,"support-event").fire();
  p.answers.push(answer.promise);
  const sending = p.click("发送这份报告");
  p.documentNode.replaceChildren();
  answer.resolve(true);
  await sending;
  assert.equal(p.calls.length,3);
});

test("时钟异常时允许明确清空未显示的记录，仍须单独确认", async () => {
  const p=page({...history,status:"partial",events:[]},{schema:1,status:"ok",removed:1});
  await p.click("查看记录");
  assert.match(p.root.textContent,/时钟/);
  p.answers.push(false,true);
  await p.click("清空本机记录");
  assert.match(p.prompts[0].message,/暂时隐藏/);
  assert.equal(p.calls.length,1);
  await p.click("清空本机记录");
  assert.deepEqual(p.calls[1],{op:"support_clear",args:{},confirmed:true});
});

test("异常报告临时失败后只在再次授权时复用同一编号与摘要", async () => {
  const failure=Object.assign(Error(),{code:"receiver_unavailable"});
  const p=page(history,preview("panic-1",panic),failure,ack);
  await p.click("查看记录");
  await cls(p.root,"support-event").fire();
  p.answers.push(true,false,true);
  await p.click("发送这份报告");
  assert.match(p.root.textContent,/沿用同一编号/);
  assert.deepEqual(p.copied,[]);
  await p.click("复制重试信息");
  assert.deepEqual(JSON.parse(p.copied[0]),{target:"panic-1",report_id,sha256});
  await p.click("重新确认并发送");
  assert.equal(p.calls.length,3);
  await p.click("重新确认并发送");
  assert.match(p.prompts[2].message,/序号以预览时为准.*未过期/);
  assert.deepEqual(p.calls[2],p.calls[3]);
  assert.match(p.root.textContent,/已确认收到/);
  assert.equal(cls(p.root,"support-recovery").textContent,"");
});

test("未确认时保留原编号，不自动重发，也不把错误细节或不同编号当成回执", async () => {
  const failure = Object.assign(Error("private-input"),{code:"report_unconfirmed"});
  const p = page(preview(),failure,{...ack,report_id:"0".repeat(32)});
  p.answers.push(true,true);
  await p.click("预览环境报告");
  await p.click("发送这份报告");
  assert.equal(p.calls.length,2);
  assert.match(p.root.textContent,/未收到确认/);
  assert.doesNotMatch(p.root.textContent,/private-input/);
  await p.click("复制重试信息");
  assert.deepEqual(JSON.parse(p.copied[0]),{target:"probe",report_id,sha256});
  await p.click("重新确认并发送");
  assert.equal(p.prompts.length,2);
  assert.deepEqual(p.calls[1],p.calls[2]);
  assert.doesNotMatch(p.root.textContent,/已确认收到/);
  assert.equal(cls(p.root,"support-recovery").textContent,"");
});

test("限流后刷新会撤下原重试信息，变化的报告不会生成替代重试参数", async () => {
  const failure=code=>Object.assign(Error(),{code});
  const p=page(preview(),failure("report_throttled"),history,preview("panic-1",panic),
    failure("diagnostic_changed"));
  p.answers.push(true,true);
  await p.click("预览环境报告");
  await p.click("发送这份报告");
  const key=named(p.root,"复制重试信息");
  await p.click("查看记录");
  assert.equal(key.isConnected,false);
  await cls(p.root,"support-event").fire();
  await p.click("发送这份报告");
  assert.match(p.root.textContent,/记录或环境已变化/);
  assert.equal(cls(p.root,"support-recovery").textContent,"");
  assert.deepEqual(p.copied,[]);
});

const retryInfo=(target="probe")=>JSON.stringify({target,report_id,sha256});
async function paste(p,text){
  const details=cls(p.root,"support-resume"),input=cls(p.root,"support-retry-input");
  if(!details.open){details.open=true;await details.fire("toggle");}
  input.value=text;
  await input.fire("input");
  return input;
}
const noSend=p=>assert.equal(findAll(p.root,n=>n.localName==="button" &&
  ["发送这份报告","重新确认并发送"].includes(n.textContent)).length,0);

test("恢复原预览并手动确认重发，不按当前序号重新选择异常", async()=>{
  const target="panic-8",receipt=retryInfo(target).padEnd(512," ");
  const newer={...panic,revision:"abc123def456",site:23};
  const p=page({...history,events:[newer]},preview(target,panic),ack);
  await p.click("查看记录");
  const input=await paste(p,receipt);
  assert.equal(p.calls.length,1);
  await p.click("本机核对");
  assert.equal(input.value,"");
  assert.deepEqual(p.calls[1],{op:"support_resume",args:{receipt},confirmed:false});
  assert.equal(p.calls.length,2);
  assert.equal(p.prompts.length,0);
  assert.match(p.root.textContent,/异常报告（已按编号与摘要核对）/);
  assert.doesNotMatch(p.root.textContent,/第 8 条/);
  assert.deepEqual(JSON.parse(cls(p.root,"support-json").textContent).data,panic);
  p.answers.push(true);
  await p.click("重新确认并发送");
  assert.match(p.prompts[0].message,/异常报告（已按编号与摘要核对）/);
  assert.doesNotMatch(p.prompts[0].message,/第 8 条/);
  assert.doesNotMatch(p.prompts[0].message,/abc123def456/);
  assert.deepEqual(p.calls[2],{op:"support_send",args:{report_id,sha256},confirmed:true});
  assert.match(p.root.textContent,/已确认收到/);
});

test("拒绝非重试内容、重复键与超长输入，失效和错配均不沿用旧预览", async()=>{
  const p=page(preview());
  await p.click("预览环境报告");
  for(const raw of ["private-input",retryInfo("panic-9"),retryInfo().padEnd(513," "),
      retryInfo().replace("{",'{"target":"probe",'),
      retryInfo().replace("{",'{"payload":"private-input",')]){
    const field=await paste(p,raw);
    await p.click("本机核对");
    assert.equal(field.value,"");
    assert.match(p.root.textContent,/本机核对失败.*未发送/);
    assert.doesNotMatch(p.root.textContent,/private-input/);
    noSend(p);
  }
  assert.equal(p.calls.length,1);
  for(const failed of [
    Object.assign(Error("private-input"),{code:"diagnostic_changed"}),
    Object.assign(Error("private-input"),{code:"invalid_diagnostic_request"}),
    {...preview(),sha256:"0".repeat(64)},preview("panic-1",panic),
    {...preview(),report_id:"0".repeat(32),payload:{...preview().payload,report_id:"0".repeat(32)}}
  ]){
    const q=page(failed);
    await paste(q,retryInfo());
    await q.click("本机核对");
    noSend(q);
    assert.match(q.root.textContent,/本机核对.*未发送/);
    assert.doesNotMatch(q.root.textContent,/private-input/);
  }
});

test("恢复环境报告后取消重发即清空，不自动读取、复制或发送", async()=>{
  const p=page(preview());
  await paste(p,retryInfo());
  await p.click("本机核对");
  assert.deepEqual(JSON.parse(cls(p.root,"support-json").textContent).data,probe);
  p.answers.push(false);
  await p.click("重新确认并发送");
  noSend(p);
  assert.match(p.root.textContent,/已取消重发/);
  assert.deepEqual(p.calls.map(c=>c.op),["support_resume"]);
  assert.deepEqual(p.copied,[]);
});

test("本机核对失败在粘贴框下提示并回焦，修正后恢复完整报告",async()=>{
  const p=page(Object.assign(Error("private-input"),{code:"invalid_diagnostic_request"}),preview());
  const input=await paste(p,"invalid"),error=cls(p.root,"support-retry-error");
  const panel=cls(p.root,"support-resume");
  assert.equal(panel.children[panel.children.indexOf(input)+1],error);
  assert.equal(error.attributes.get("role"),"alert");
  assert.equal(input.attributes.get("aria-describedby"),error.id);
  const actions=[];
  input.focus=()=>actions.push("focus");
  error.scrollIntoView=options=>actions.push(options.block);
  for(let attempt=0;attempt<2;attempt++){
    await p.click("本机核对");
    assert.equal(input.attributes.get("aria-invalid"),"true");
    assert.match(error.textContent,/本机核对失败.*未发送/);
    assert.deepEqual(actions.splice(0),["focus","center"]);
    noSend(p);
    await paste(p,retryInfo());
    assert.equal(error.textContent,"");
    assert.equal(input.attributes.get("aria-invalid"),"false");
  }
  await p.click("本机核对");
  assert.equal(panel.open,false);
  assert.equal(error.textContent,"");
  assert.deepEqual(JSON.parse(cls(p.root,"support-json").textContent).data,probe);
  assert.deepEqual(p.calls.map(c=>c.op),["support_resume","support_resume"]);
});

test("输入变化、收起、取消、切换目标和离开页面均废弃未完成的恢复",async()=>{
  for(const action of ["edit","close","cancel","probe","leave"]){
    const reply=deferred(),p=page(reply.promise,probe);
    const input=await paste(p,retryInfo());
    const request=p.click("本机核对");
    assert.equal(named(p.root,"本机核对").disabled,true);
    assert.equal(input.value,"");
    if(action==="edit") await paste(p,retryInfo("panic-2"));
    if(action==="close"){
      const restore=cls(p.root,"support-resume");
      restore.open=false;
      await restore.fire("toggle");
    }
    if(action==="cancel") await p.click("取消恢复");
    if(action==="probe") await p.click("查看本机环境");
    if(action==="leave") p.documentNode.replaceChildren();
    reply.resolve(preview());
    await request;
    noSend(p);
    assert.doesNotMatch(p.root.textContent,/abc123def456|本次未重发/);
    if(action==="probe") assert.match(p.root.textContent,/没有生成报告/);
  }
});

const draft={title:'查看面板时提示异常',actual:'操作失败',steps:'',expected:'',channel:'general',
  module:'other',client_version:'',related:''};
const defect=(form=draft)=>{
  const v=preview('defect',{...form,version:'1.2.3',revision:'unknown',arch:'x86_64',os:'windows'});
  v.payload.kind='defect';
  return v;
};
const inputOf=(p,label)=>{
  const found=findAll(p.root,n=>n.attributes.get('aria-label')===label);
  assert.equal(found.length,1,label);
  return found[0];
};
async function edit(p,label,value){
  const input=inputOf(p,label);
  input.value=value;
  await input.fire(input.localName==='select'?'change':'input');
}
async function describe(p,form=draft){
  await edit(p,'缺陷标题',form.title);
  await edit(p,'实际现象',form.actual);
}

test('缺陷报告无需探针，按原文确认，断网后手动重试只提交同一编号和摘要', async()=>{
  const failure=Object.assign(Error('private error'),{code:'report_unconfirmed'});
  const p=page(defect(),failure,ack);
  await describe(p);
  assert.equal(p.calls.length,0);
  await p.click('预览缺陷报告');
  assert.deepEqual(p.calls,[{op:'support_defect',args:draft,confirmed:false}]);
  assert.deepEqual(JSON.parse(cls(p.root,'support-json').textContent),defect().payload);
  p.answers.push(false,true,true);
  await p.click('发送这份报告');
  assert.equal(p.calls.length,1);
  assert.ok(p.prompts[0].message.includes(JSON.stringify(defect().payload,null,2)));
  await p.click('发送这份报告');
  assert.doesNotMatch(p.root.textContent,/复制重试信息|private error/);
  assert.match(p.root.textContent,/留在此页/);
  assert.equal(inputOf(p,'实际现象').value,draft.actual);
  await p.click('重新确认并发送');
  assert.deepEqual(p.calls[1],{op:'support_send',args:{report_id,sha256},confirmed:true});
  assert.deepEqual(p.calls[1],p.calls[2]);
  assert.deepEqual(p.copied,[]);
  await p.click('复制回执号');
  await p.click('复制反馈地址');
  assert.deepEqual(p.copied,[report_id,'https://exiaor.onexs.xyz/#defect']);
  assert.match(p.root.textContent,/遮挡隐私/);
});

test('缺陷输入有变即释放内存预览，迟到的预览和已打开的确认都不能发送',async()=>{
  const wait=deferred(),answer=deferred(),p=page(wait.promise,defect());
  await describe(p);
  const pending=p.click('预览缺陷报告');
  await edit(p,'涉及模块','console');
  wait.resolve(defect());
  await pending;
  noSend(p);
  assert.equal(p.calls[1].op,'support_discard');
  await edit(p,'涉及模块','other');
  await p.click('预览缺陷报告');
  p.answers.push(answer.promise);
  const sending=p.click('发送这份报告');
  inputOf(p,'缺陷标题').value='新内容';
  answer.resolve(true);
  await sending;
  noSend(p);
  assert.deepEqual(p.calls.map(c=>c.op),['support_defect','support_discard','support_defect','support_discard']);
});

test('缺陷文本按码点和 UTF-8 约束，版本和关联编号可留空，不显示错误原文',async()=>{
  const valid={...draft,title:'⚙'.repeat(79)+'😀',client_version:'3.2.0.0'};
  const p=page(defect(valid));
  await p.click('预览缺陷报告');
  assert.match(cls(p.root,'support-field-error').textContent,/标题/);
  await describe(p,valid);
  for(const [label,value,reset] of [['缺陷标题',valid.title+'x',valid.title],
      ['EDA 版本','4.01.12',valid.client_version],['关联回执号','123',''],
      ['实际现象','中'.repeat(480),draft.actual],['复现步骤','\u202e','']]){
    await edit(p,label,value);
    await p.click('预览缺陷报告');
    assert.ok(cls(p.root,'support-field-error').textContent);
    assert.equal(p.calls.length,0);
    await edit(p,label,reset);
  }
  await p.click('预览缺陷报告');
  assert.equal(p.calls.length,1);
  assert.deepEqual(p.calls[0].args,valid);
  p.dispose();
  assert.equal(inputOf(p,'实际现象').value,'');
  assert.equal(p.calls[1].op,'support_discard');
  noSend(p);
  for(const reply of [defect({...draft,title:'private error'}),
      Object.assign(Error('private error'),{code:'defect_sensitive'})]){
    const invalid=page(reply);
    await describe(invalid);await invalid.click('预览缺陷报告');
    noSend(invalid);
    assert.doesNotMatch(invalid.root.textContent,/private error/);
    assert.equal(inputOf(invalid,'实际现象').value,draft.actual);
  }
});

test('已确认的探针回执可手动关联，缺陷预览不附带探针内容',async()=>{
  const form={...draft,channel:'plugin',related:report_id,steps:'打开面板\n检索',expected:'显示资料'};
  const p=page(preview(),ack,defect(form));
  p.answers.push(true);
  await describe(p);
  await p.click('预览环境报告');await p.click('发送这份报告');
  assert.equal(inputOf(p,'关联回执号').value,'');
  await p.click('将回执号填入缺陷报告');
  await edit(p,'使用渠道','plugin');await edit(p,'复现步骤','  打开面板\r\n检索  ');await edit(p,'预期结果','显示资料');
  await p.click('预览缺陷报告');
  assert.deepEqual(p.calls[2],{op:'support_defect',args:form,confirmed:false});
  assert.deepEqual(JSON.parse(cls(p.root,'support-json').textContent),defect(form).payload);
});
