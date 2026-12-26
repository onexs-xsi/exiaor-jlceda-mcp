"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {createDom, cls, named, one, findAll, deferred, settle} = require("./test_dom.cjs");

const source = readFileSync(join(__dirname, "files.js"), "utf8");
const drive = "X:";
const path = drive + "\\样例\\新副本";
const expectedHash = "ab".repeat(32);
const handoff = {path, expectedHash};
const other = "35".repeat(32);
function report(sha256 = expectedHash, name = "新工程") {
  return {
    view: "documents", total: 1, offset: 0, next_offset: null,
    project: {name, sha256, entry: "示例.eprj3", files: 2, documents: 1, conflicts: 0,
      effective_records: 2, log_rows: 3, ignored_entries: 0},
    items: [{id: "p1", title: "图页", doc_type: "SCH_PAGE", deleted: false,
      files:["sch/S/P.esch2"], conflicts: 0, effective_records: 2}],
  };
}

function fixture(...responses) {
  const dom = createDom(source, "files.js");
  const calls = [], navigation = [], selections = [];
  const ui = {
    context: () => ({path: selections.at(-1)?.path || ""}),
    setFile(path, result) { selections.push({path, result}); },
    icon: () => "<svg/>",
    call(op, request) {
      calls.push(structuredClone({op, ...request}));
      return responses.shift();
    },
    go(id, initial) { navigation.push(structuredClone({id, initial})); },
  };
  return {...dom, calls, navigation, selections,
    render: initial => dom.window.renderFiles(dom.root, ui, initial),
    selected: () => selections.at(-1)?.path || "",
    message: () => cls(dom.root, "fs-message").textContent,
  };
}

test("多页器件示例只预填参数，两个引脚端点与 SIG 一致", async () => {
  const f = fixture();
  f.render();
  assert.match(f.root.textContent, /单页文字和导线.*两页.*三个实例/);
  assert.equal(f.navigation.length, 0);
  const sample = named(f.root, "多页器件示例");
  assert.match(sample.title, /SIG.*手动预览/);
  await sample.fire();
  assert.equal(f.navigation.length, 1);
  const {id, initial} = f.navigation[0];
  assert.equal(id, "tools");
  assert.equal(initial.channel, "file");
  assert.equal(initial.id, "file.design_preview");
  const a = initial.args;
  assert.deepEqual(a.project, {schematic:"接口板", pages:[
    {title:"接口页", wires:[{start:[320,180], end:[400,180], net:"SIG"}]},
    {title:"扩展页"},
  ]});
  const [second, third] = a.additional_instances;
  assert.deepEqual([a.name,a.page,a.designator,a.value,a.x,a.y],["信号对","接口页","J1","TEST-A",260,180]);
  assert.deepEqual(second,{page:"接口页",designator:"J2",value:"TEST-B",x:460,y:180});
  assert.deepEqual(third,{page:"扩展页",designator:"J3",value:"TEST-A",x:260,y:180});
  assert.deepEqual(a.terminals.map(t=>[t.number,t.name,t.side,t.pad_x,t.pad_y,t.pad_width,t.pad_height]),[
    ["01","IN","left",-50,0,32,45],["02","OUT","right",50,0,32,45],
  ]);
  const reach = a.body_width / 2 + a.pin_length, [wire] = a.project.pages[0].wires;
  assert.deepEqual(wire.start,[a.x + reach,a.y + a.terminals[1].pin_y]);
  assert.deepEqual(wire.end,[second.x - reach,second.y + a.terminals[0].pin_y]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.selections.length, 0);
});

test("两个示例均不继承草稿、当前工程或上一次写出目录，读取中不可触发", async () => {
  const pending = deferred(), f = fixture(pending.promise);
  async function examples() {
    const calls = f.calls.length, selections = f.selections.length;
    await named(f.root, "构建示例").fire();
    await named(f.root, "多页器件示例").fire();
    const [single, multi] = f.navigation.slice(-2);
    assert.equal(single.initial.id, "file.create_preview");
    assert.equal(single.initial.args.pages.length, 1);
    assert.equal(multi.initial.id, "file.design_preview");
    for (const {initial} of [single, multi]) {
      assert.doesNotMatch(JSON.stringify(initial), /"path"|"output_dir"|"expectedHash"|新副本/);
    }
    assert.equal(f.calls.length, calls);
    assert.equal(f.selections.length, selections);
  }
  f.render({path});
  await examples();
  f.render(handoff);
  assert.ok(named(f.root, "构建示例").disabled);
  assert.ok(named(f.root, "多页器件示例").disabled);
  pending.resolve(report());
  await settle();
  assert.equal(f.selected(), path);
  await examples();
  assert.deepEqual(f.navigation.slice(0,2),f.navigation.slice(2));
  assert.equal(f.selected(),path);
  assert.equal(f.calls.length,1);
});

test("显式交接只读一次文件索引，指纹一致才可将新目录带入工具", async () => {
  const pending = deferred();
  const f = fixture(pending.promise);
  f.render(handoff);
  assert.deepEqual(f.calls, [{op:"read",id:"file.inspect",args:{path,view:"documents",offset:0,limit:10}}]);
  assert.equal(f.selected(), "");
  assert.ok(named(f.root, "读取工程").disabled);
  assert.match(f.message(), /核对/);
  pending.resolve(report());
  await settle();
  assert.equal(f.selected(), path);
  assert.match(f.message(), /指纹与写出时一致/);
  assert.match(cls(f.root, "fs-summary").textContent, /新工程/);
  await named(f.root, "查看记录").fire();
  assert.deepEqual(f.navigation, [{id:"tools",initial:{id:"file.records",channel:"file",
    args:{path,document_id:"p1",history:false}}}]);
  f.render();
  assert.equal(f.calls.length, 1);
  assert.match(cls(f.root, "fs-summary").textContent, /新工程/);
});

test("普通导航与只预填路径均不自动读取，手动操作仍然可用", async () => {
  const f = fixture(report());
  f.render();
  f.render({path});
  assert.equal(cls(f.root, "fs-path").value, path);
  assert.equal(f.calls.length, 0);
  await named(f.root, "读取工程").fire();
  assert.equal(f.calls.length, 1);
  assert.equal(f.selected(), path);
  assert.equal(f.message(), "");
});

test("缺失、继承或无效的交接参数不能触发自动访问", async () => {
  const inherited = Object.create(handoff);
  for (const initial of [
    {expectedHash}, {path, expectedHash:null}, {path, expectedHash:expectedHash.slice(1)},
    {path, expectedHash:"z".repeat(64)}, {path, expectedHash:[expectedHash]},
    inherited, Object.assign(Object.create({path}), {expectedHash}),
    ...["", " ", "out", "../out", drive + "out", drive + "\\x\\..\\out", drive + "\\x\nout",
      "\\\\server\\share\\out", drive + "\\NUL.txt", "//server/share", "/", "/tmp/../out"].map(path => ({path, expectedHash})),
  ]) {
    const f = fixture();
    f.render(initial);
    await settle();
    assert.equal(f.calls.length, 0);
    assert.equal(f.selected(), "");
    if (Object.hasOwn(initial, "expectedHash")) assert.match(f.message(), /无效.*未读取/);
  }
});

test("重进同一路径也先清除旧选择，以实际 project.sha256 为准，失败不回退或重试", async () => {
  const pending = deferred();
  const f = fixture(report(other, "旧项目"), pending.promise);
  f.render({path});
  await named(f.root, "读取工程").fire();
  assert.equal(f.selected(), path);
  f.render(handoff);
  assert.deepEqual(f.selections.at(-1), {path:"", result:null});
  assert.doesNotMatch(f.root.textContent, /旧项目/);
  pending.resolve({...report(other, "不匹配项目"), source:{sha256:expectedHash}});
  await settle();
  assert.match(f.message(), /指纹.*不一致.*未设为当前工程/);
  assert.equal(f.selected(), "");
  assert.doesNotMatch(f.root.textContent, /旧项目|不匹配项目|查看记录/);
  f.render();
  await settle();
  assert.equal(f.calls.length, 2);
  assert.doesNotMatch(f.root.textContent, /旧项目|不匹配项目/);
});

test("读取失败、响应不完整或视图不符时不会设置目标", async () => {
  for (const result of [null, {...report(), project:{}}, {...report(), view:"files"},
    {...report(), items:[null]}, {...report(), offset:1}, new Error("不可读")]) {
    const f = fixture(result instanceof Error ? Promise.reject(result) : result);
    f.render(handoff);
    await settle();
    assert.equal(f.calls.length, 1);
    assert.equal(f.selected(), "");
    assert.match(f.message(), /读取未完成/);
  }
});

test("交接读取失败后同路径重试与重进页面保留指纹，内容变更后仍能核回原版", async () => {
  const first = deferred(), f = fixture(first.promise, report(other), report());
  f.render(handoff);
  first.reject({code:"project_io"});
  await settle();
  assert.match(f.message(), /重试时将继续核对写出指纹/);
  f.render();
  assert.equal(f.calls.length, 1);
  assert.match(f.message(), /待核对写出指纹/);
  await named(f.root,"读取工程").fire();
  assert.equal(f.selected(), "");
  assert.match(f.message(), /指纹与写出时不一致/);
  const abandon = named(f.root,"放弃写出指纹，按普通工程读取");
  await named(f.root,"读取工程").fire();
  assert.equal(f.selected(),path);
  assert.match(f.message(), /指纹与写出时一致/);
  assert.equal(abandon.isConnected, false);
  assert.equal(f.calls.length, 3);
});

test("指纹不符后显式选择普通读取才可接受同路径的另一版本", async () => {
  const f = fixture(report(other), report(other));
  f.render(handoff);
  await settle();
  assert.equal(f.selected(), "");
  await named(f.root,"放弃写出指纹，按普通工程读取").fire();
  await settle();
  assert.equal(f.calls.length, 2);
  assert.equal(f.selections.at(-1).result.project.sha256, other);
  assert.equal(f.selected(), path);
  assert.doesNotMatch(f.message(), /与写出时一致/);
});

test("离开页面、编辑路径或切换输出目录后，迟到的响应不能覆盖当前选择", async () => {
  for (const event of ["leave", "edit", "switch"]) {
    const pending = deferred();
    const f = fixture(pending.promise, report(other, "后选工程"));
    f.render(handoff);
    if (event === "leave") f.documentNode.replaceChildren();
    if (event === "edit") {
      const input = cls(f.root, "fs-path");
      input.value = "/new/project";
      await input.fire("input");
    }
    if (event === "switch") {
      f.render({path:"/new/project", expectedHash:other});
      await settle();
    }
    pending.resolve(report(expectedHash, "迟到项目"));
    await settle();
    assert.equal(f.selected(), event === "switch" ? "/new/project" : "");
    assert.equal(f.calls.length, event === "switch" ? 2 : 1);
    assert.doesNotMatch(f.root.textContent, /迟到项目/);
  }
});

test("交接后的筛选即使仍是第一页也会复核指纹", async () => {
  const f = fixture(report(), report(other));
  f.render(handoff);
  await settle();
  const filter = one(f.root, n => n.attributes.get("aria-label") === "按文档类型筛选");
  filter.value = "SCH_PAGE";
  await filter.fire("change");
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].args.doc_type, "SCH_PAGE");
  assert.equal(f.calls[1].args.offset, 0);
  assert.equal(f.selected(), "");
  assert.match(f.message(), /指纹.*不一致/);
  assert.doesNotMatch(f.root.textContent, /查看记录/);
});

test("同名图页按完整标识进入引脚与接线工具，只带入定位参数", async () => {
  const data = report();
  const long = "页".repeat(170) + "02";
  data.items.push({...data.items[0], id:long, files:["sch/S/second.ESCH2"]});
  data.project.documents = data.total = 2;
  const f = fixture(data);
  f.render({...handoff, output_dir:"ignored", plan_id:"old", confirmed:true, change:{kind:"add_wire"}});
  await settle();
  const target = one(f.root,n=>n.localName==="tr" && n.textContent.includes(long));
  const pins = named(target,"查看引脚"), wiring = named(target,"预览接线");
  for (const btn of [pins,wiring]) {
    assert.equal(btn.type,"button");
    assert.equal(btn.attributes.get("aria-describedby"),target.children[0].id);
    assert.match(btn.title,/手动/);
  }
  assert.equal(one(target,n=>n.localName==="span" && n.textContent===long).title,long);
  await pins.fire();
  await wiring.fire();
  assert.deepEqual(f.navigation,[
    {id:"tools",initial:{id:"file.connections",channel:"file",args:{path,document_id:long,view:"pins"}}},
    {id:"tools",initial:{id:"file.wiring_preview",channel:"file",args:{path,document_id:long}}},
  ]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].id,"file.inspect");
});

test("非图页、删除、冲突、不明状态和含混标识不显示页级快捷操作", async () => {
  for (const patch of [
    {doc_type:"PCB"}, {doc_type:"SYMBOL"}, {deleted:true}, {deleted:null}, {conflicts:1}, {conflicts:null},
    {id:""}, {id:" P"}, {id:"P\n0"}, {id:"a\0b"}, {id:"页".repeat(171)}, {id:"\ud800"}
  ]) {
    const data = report();
    Object.assign(data.items[0],patch);
    const f = fixture(data);
    f.render(handoff);
    await settle();
    assert.match(f.root.textContent,/查看记录|查看历史/);
    assert.doesNotMatch(f.root.textContent,/查看引脚|预览接线/);
  }
  const data = report();
  data.items.push({...data.items[0],title:"相同标识"});
  data.project.documents = data.total = 2;
  const f = fixture(data);
  f.render(handoff);
  await settle();
  assert.doesNotMatch(f.root.textContent,/查看引脚|预览接线/);
});

test("已知无法写出副本时仍可检查单页引脚", async () => {
  for (const patch of [
    {files:["sch/S/P.esch2","sch/S/other.esch2"]}, {files:["sch/S/S.ecfg"]},
    {ignored_entries:1}, {conflicts:1}
  ]) {
    const data = report();
    Object.assign(patch.files ? data.items[0] : data.project,patch);
    const f = fixture(data);
    f.render(handoff);
    await settle();
    assert.doesNotMatch(f.root.textContent,/预览接线/);
    await named(f.root,"查看引脚").fire();
    assert.equal(f.navigation[0].initial.args.document_id,"p1");
  }
});

test("翻页、重新读取同一位置和切换工程后旧行不能带出文档标识", async () => {
  const first = report(), second = report(), pending = deferred();
  first.total = first.project.documents = second.total = second.project.documents = 320;
  first.items = Array.from({length:10},(_,i)=>({...first.items[0],id:"p"+i}));
  first.next_offset = second.offset = 10;
  second.items = Array.from({length:10},(_,i)=>({...second.items[0],id:"p"+(10+i)}));
  second.next_offset = 20;
  const f = fixture(first,pending.promise,report(),report(other));
  f.render(handoff);
  await settle();
  const callbacks = () => findAll(f.root,n=>n.localName==="button" &&
    /^(查看记录|查看引脚|预览接线)$/.test(n.textContent)).map(b=>b.listeners.get("click")[0]);
  const stale = callbacks();
  assert.equal(stale.length,30);
  const transition = named(f.root,"下一页").fire();
  for (const cb of stale) cb();
  pending.resolve(second);
  await transition;
  for (const cb of stale) cb();
  stale.push(...callbacks());
  await named(f.root,"读取工程").fire();
  for (const cb of stale) cb();
  stale.push(...callbacks());
  const input = cls(f.root,"fs-path");
  input.value = "/another/project";
  await input.fire("input");
  for (const cb of stale) cb();
  await named(f.root,"读取工程").fire();
  for (const cb of stale) cb();
  assert.deepEqual(f.navigation,[]);
  await named(f.root,"预览接线").fire();
  assert.deepEqual(f.navigation[0].initial.args,{path:"/another/project",document_id:"p1"});
  assert.deepEqual(f.calls.map(c=>c.args.offset),[0,10,0,0]);
});
