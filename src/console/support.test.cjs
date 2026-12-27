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
  dom.window.renderSupport(dom.root, {
    async call(op, args={}, confirmed=false) {
      calls.push(structuredClone({op,args,confirmed}));
      const reply = results.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    },
    async confirm(title,message) {prompts.push({title,message});return answers.shift();},
    copyText(text) {copied.push(text);}
  });
  return {...dom,calls,prompts,answers,copied,click:label=>named(dom.root,label).fire()};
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
