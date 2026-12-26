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
