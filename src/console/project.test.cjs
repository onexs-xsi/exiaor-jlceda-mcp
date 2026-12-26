"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const vm = require("node:vm");
const source = readFileSync(join(__dirname, "project.js"), "utf8");

// Implement only the DOM operations used by the page. Each fixture owns its
// window, simulated clipboard, selected target and scheduled responses.
class Element {
  constructor(tag) {
    this.tagName = tag;
    this.className = "";
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.value = "";
    this.ownText = "";
  }
  get isConnected() { return this.tagName === "document" || Boolean(this.parentNode?.isConnected); }
  get textContent() { return this.ownText + this.children.map(c => c.textContent).join(""); }
  set textContent(value) { this.replaceChildren(); this.ownText = String(value); }
  contains(node) { return this === node || this.children.some(c => c.contains(node)); }
  append(...children) {
    for (const child of children) {
      child.parentNode = this;
      this.children.push(child);
      if (this.tagName === "select" && this.children.length === 1) this.value = child.value;
    }
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.ownText = "";
    this.append(...children);
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(fn);
  }
  async fire(event = "click") {
    assert.ok(this.isConnected, "event target must still be mounted");
    assert.ok(!this.disabled, "event target must be enabled");
    for (const fn of this.listeners.get(event) || []) await fn({preventDefault() {}});
    await settle();
  }
}
const settle = () => new Promise(resolve => setImmediate(resolve));
function findAll(root, predicate) {
  const matches = [];
  function visit(node) {
    if (predicate(node)) matches.push(node);
    node.children.forEach(visit);
  }
  visit(root);
  return matches;
}
function one(root, predicate, label) {
  const found = findAll(root, predicate);
  assert.equal(found.length, 1, label);
  return found[0];
}
const hasClass = cls => n => n.className.split(" ").includes(cls);
const cls = (root, name) => one(root, hasClass(name), name);
const named = (root, name) => one(root, n => n.tagName === "button" &&
  (n.attributes.get("aria-label") || n.textContent) === name, name);
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => {resolve = ok; reject = no;});
  return {promise, resolve, reject};
}
const board = {kind:"board", id:"board-1", name:"母板", parent_id:null};
const diagram = {kind:"schematic", id:"sch-1", name:"电源", parent_id:board.id};
const page = {kind:"page", id:"page-1", name:"同名", parent_id:diagram.id};
const pcb = {kind:"pcb", id:"pcb-1", name:"同名", parent_id:board.id};
function docs(overrides = {}) {
  return {
    editor:{project:"目录样板", project_id:"project-1", mode:"ONLINE", editor_version:"1.0"},
    active:page, counts:{boards:1, schematics:1, pages:1, pcbs:1},
    offset:0, next_offset:null, total:4, items:[pcb, page, board, diagram], ...overrides,
  };
}
function mount({cached = docs(), connected = true, onCall, onConnect, onCopy, copyFails = false} = {}) {
  const documentNode = new Element("document"), root = new Element("main");
  documentNode.append(root);
  const textNode = str => {const n = new Element("#text"); n.textContent = str; return n;};
  const clipboard = [], notifications = [], navigation = [], calls = [], connections = [], synced = [];
  const selection = {selected:null,removeAllRanges() {this.selected = null;},addRange(r) {this.selected = r.selected;}};
  const document = {
    createElement:t => new Element(t), createTextNode:textNode,
    createRange:() => ({selectNodeContents(n) {this.selected = n;}}),
    importNode:() => new Element("svg"),
  };
  const window = {getSelection:() => selection};
  const runtime = vm.createContext({
    window, document,
    DOMParser:class {parseFromString() {return {querySelector:() => new Element("svg")};}},
    navigator:{clipboard:{async writeText(text) {
      if (onCopy) await onCopy(text);
      if (copyFails) throw new Error("clipboard unavailable");
      clipboard.push(text);
    }}},
  });
  vm.runInContext(source, runtime, {filename:"project.js"});
  const context = connected ? {project:"目录样板",project_id:"project-1"} : {};
  const ui = {
    context:() => context, documents:() => cached, icon:() => "<svg></svg>",
    syncDirectory:(data, fullFirstPage) => synced.push({data, fullFirstPage}),
    go:(id, options) => navigation.push([id, structuredClone(options)]),
    notify:(...args) => notifications.push(args),
    async connect(name,id) {
      connections.push([name,id]);
      const result = await onConnect(name,id);
      Object.assign(context, {project:result.editor.project, project_id:result.editor.project_id});
      return result;
    },
    disconnect() { delete context.project; delete context.project_id; },
    async call(op, request) {
      calls.push([op,structuredClone(request)]);
      assert.equal(op, "read");
      assert.equal(request.id, "project.documents");
      return onCall(request.args);
    },
  };
  window.renderProject(root, ui);
  return {root, documentNode, context, navigation, calls, connections, notifications, clipboard, selection, synced};
}

test("mounting an unconnected page does no I/O; only explicit exact connection shows an empty project", async () => {
  const empty = docs({items:[], active:null, total:0, counts:{boards:0,schematics:0,pages:0,pcbs:0}});
  const app = mount({connected:false, cached:null, onConnect:async () => empty});
  assert.equal(app.calls.length + app.connections.length, 0);
  const form = cls(app.root,"pr-connect-form");
  const [name,id] = findAll(form,n => n.tagName === "input");
  name.value = empty.editor.project; id.value = empty.editor.project_id;
  await form.fire("submit");
  assert.deepEqual(app.connections, [["目录样板","project-1"]]);
  assert.match(cls(app.root,"pr-list").textContent,/没有文档/);
  assert.match(cls(app.root,"pr-active").textContent,/没有返回活动/);
  assert.equal(app.calls.length, 0);
  await named(app.root,"断开选择").fire();
  assert.match(app.root.textContent,/连接桌面工程/);
});

test("actual parent IDs determine visible nesting and only the active document offers tools", async () => {
  const app = mount();
  assert.equal(app.calls.length, 0);
  const rows = findAll(app.root,hasClass("pr-row"));
  assert.deepEqual(rows.map(r => cls(r,"pr-identifier").children[0].textContent),
    [board.id, pcb.id, diagram.id, page.id]);
  assert.deepEqual(rows.map(r => /pr-depth-(\d)/.exec(r.className)[1]), ["0","1","1","2"]);
  assert.equal(cls(rows[3],"pr-live").textContent, "活动");
  assert.equal(cls(rows[1],"pr-inventory-only").textContent, "仅列出");
  assert.equal(findAll(rows[1],n => n.tagName === "button").length, 1);
  await named(rows[1],"复制PCB ID").fire();
  assert.deepEqual(app.clipboard,[pcb.id]);
  await named(app.root,"读取图页").fire();
  assert.deepEqual(app.navigation,[["tools",{id:"schematic.page",args:{
    project:"目录样板",project_id:"project-1",page_id:page.id,view:"summary",
  }}]]);
  app.context.project_id = "another";
  await named(app.root,"审查导线与引脚").fire();
  assert.equal(app.navigation.length, 1);
  assert.match(app.notifications.at(-1)[0],/工程选择已变化/);
});

test("a selected parent uses the real parent_id and pagination retains the query and full-project active PCB", async () => {
  const app = mount({cached:docs({items:[board],next_offset:1}),onCall:async args => {
    if (args.offset === 0) return docs({active:pcb,items:[diagram],total:2,next_offset:1});
    return docs({active:pcb,items:[pcb],total:2,offset:1});
  }});
  const boardRow = findAll(app.root,hasClass("pr-row")).find(r => r.textContent.includes(board.id) && hasClass("pr-depth-0")(r));
  await named(boardRow,"查看下级").fire();
  assert.deepEqual(app.calls[0],["read",{id:"project.documents",args:{
    project:"目录样板",project_id:"project-1",parent_id:board.id,offset:0,limit:1,
  }}]);
  assert.match(cls(app.root,"pr-crumbs").textContent,/全部文档.*母板/);
  assert.match(cls(app.root,"pr-parent").textContent,/母板/);
  await named(app.root,"下一页").fire();
  assert.equal(app.calls[1][1].args.offset, 1);
  assert.equal(app.calls[1][1].args.parent_id, board.id);
  assert.deepEqual(app.synced.map(r => r.fullFirstPage), [false,false]);
  await named(app.root,"审查 PCB 几何").fire();
  assert.equal(app.navigation[0][1].id, "pcb.audit");
  assert.equal(app.navigation[0][1].args.pcb_id, pcb.id);
});

test("targeted filters send exact IDs and stale results cannot replace the newest matching response", async () => {
  const slow = deferred(), fast = deferred();
  const app = mount({onCall:args => args.id === "earlier" ? slow.promise : fast.promise});
  const form = cls(app.root,"pr-filters"), [kind,mode] = findAll(form,n => n.tagName === "select");
  const query = one(form,n => n.tagName === "input","search");
  kind.value = "page"; mode.value = "id"; query.value = "earlier"; await form.fire("submit");
  query.value = page.id; await form.fire("submit");
  assert.equal(app.calls[1][1].args.kind,"page");
  assert.equal(app.calls[1][1].args.id,page.id);
  fast.resolve(docs({items:[page],total:1})); await settle();
  assert.equal(cls(app.root,"pr-row").textContent.includes(page.id),true);
  assert.match(cls(app.root,"pr-parent").textContent,/sch-1/);
  slow.resolve(docs({items:[board],total:1})); await settle();
  assert.equal(cls(app.root,"pr-row").textContent.includes(page.id),true);
  assert.deepEqual(app.synced.map(r => [r.fullFirstPage,r.data.items[0].id]), [[false,page.id]]);
});

test("a failed query or mismatched identity removes old document action buttons; unmounted replies stay silent", async () => {
  const late = deferred();
  let n = 0;
  const app = mount({onCall:() => {
    if (++n === 1) throw Object.assign(new Error("native"),{code:"no_matching_window"});
    if (n === 2) return docs({editor:{project:"other",project_id:"other"}});
    return late.promise;
  }});
  await named(app.root,"刷新目录").fire();
  assert.match(cls(app.root,"pr-error").textContent,/no_matching_window/);
  assert.equal(findAll(cls(app.root,"pr-active"),n => n.tagName === "button").length,0);
  await named(app.root,"刷新目录").fire();
  assert.match(cls(app.root,"pr-error").textContent,/工程身份/);
  const pending = named(app.root,"刷新目录").fire();
  await settle();app.documentNode.replaceChildren();
  late.resolve(docs());await pending;
  assert.equal(findAll(app.root,hasClass("pr-row")).length,0);
  assert.deepEqual(app.navigation,[]);
  assert.deepEqual(app.synced,[]);
});

test("only the first unfiltered page replaces the shared directory; later pages still update active context", async () => {
  const app = mount({onCall:args => args.offset === 0
    ? docs({active:pcb,items:Array.from({length:20},(_,i)=>({...page,id:"p"+i})),total:21,next_offset:20})
    : docs({active:page,items:[pcb],total:21,offset:20})});
  await named(app.root,"刷新目录").fire();
  await named(app.root,"下一页").fire();
  assert.deepEqual(app.synced.map(r => [r.fullFirstPage,r.data.active.id]),[[true,pcb.id],[false,page.id]]);
});

test("after a failed first-page filter request refresh retries its entire submitted query", async () => {
  let fail = true;
  const app = mount({cached:docs({items:[pcb],offset:20,total:21}),
    onCall:async () => {
      if (fail) throw new Error("temporary");
      return docs({items:[page],total:1});
    }});
  const form = cls(app.root,"pr-filters");
  const search = one(form,n=>n.tagName==="input","search");
  const [kind] = findAll(form,n=>n.tagName==="select");
  kind.value="page";search.value=page.name;
  await form.fire("submit");
  assert.equal(app.synced.length,0);
  assert.equal(app.calls[0][1].args.offset,0);
  assert.equal(app.calls[0][1].args.name,page.name);
  search.value="未提交的新条件";fail=false;
  await named(app.root,"刷新目录").fire();
  assert.deepEqual(app.calls[1],app.calls[0]);
  assert.equal(app.synced[0].fullFirstPage,false);
  assert.match(cls(app.root,"pr-list").textContent,/page-1/);
});

test("a clipboard denial selects the complete ID for manual copying", async () => {
  const app = mount({copyFails:true});
  await named(app.root,"复制工程 ID").fire();
  assert.equal(app.selection.selected.textContent, "project-1");
  assert.match(app.notifications.at(-1)[0],/Ctrl\+C/);
});

test("clipboard rejection after refreshing the row never selects a detached ID", async () => {
  const permission = deferred();
  const app = mount({onCopy:() => permission.promise, onCall:async () => docs()});
  const oldRow = findAll(app.root,hasClass("pr-row")).find(r => hasClass("pr-depth-0")(r));
  const copying = named(oldRow,"复制逻辑板 ID").fire();
  await named(app.root,"刷新目录").fire();
  assert.equal(oldRow.isConnected,false);
  permission.reject(new Error("clipboard unavailable")); await copying;
  assert.equal(app.selection.selected,null);
  assert.deepEqual(app.notifications,[]);
});
