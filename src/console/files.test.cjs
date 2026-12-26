"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {createDom, cls, named, one, deferred, settle} = require("./test_dom.cjs");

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
      conflicts: 0, effective_records: 2}],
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
