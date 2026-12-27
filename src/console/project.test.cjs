"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createDom, settle, findAll, one, hasClass, cls, named, deferred } = require("./test_dom.cjs");
const source = readFileSync(join(__dirname, "project.js"), "utf8");

const board = {kind:"board", id:"board-1", name:"母板", parent_id:null};
const diagram = {kind:"schematic", id:"sch-1", name:"电源", parent_id:board.id};
const page = {kind:"page", id:"page-1", name:"同名", parent_id:diagram.id};
const pcb = {kind:"pcb", id:"pcb-1", name:"同名", parent_id:board.id};
function docs(overrides = {}) {
  return {
    editor:{project:"目录样板", project_id:"project-1", mode:"ONLINE", editor_version:"1.0"},
    snapshot_id:"a".repeat(64),
    active:page, counts:{boards:1, schematics:1, pages:1, pcbs:1},
    offset:0, next_offset:null, total:4, items:[pcb, page, board, diagram], ...overrides,
  };
}
function mount({cached = docs(), connected = true, onCall, onConnect, onWindows, onCopy, copyFails = false} = {}) {
  const {root, documentNode, window, selection, clipboard} = createDom(source,"project.js",{onCopy,copyFails});
  const notifications = [], navigation = [], calls = [], connections = [], synced = [];
  const context = connected ? {project:"目录样板",project_id:"project-1"} : {};
  const ui = {
    context:() => context, documents:() => cached, icon:() => "<svg></svg>",
    syncDirectory:(data, fullFirstPage) => synced.push({data, fullFirstPage}),
    go:(id, options) => navigation.push([id, structuredClone(options)]),
    notify:(...args) => notifications.push(args),
    async connect(name,id,window_id) {
      connections.push(window_id ? [name,id,window_id] : [name,id]);
      const result = await onConnect(name,id,window_id);
      Object.assign(context, {project:result.editor.project, project_id:result.editor.project_id, window_id:result.editor.window_id});
      return result;
    },
    disconnect() { delete context.project; delete context.project_id; },
    async call(op, request) {
      calls.push([op,structuredClone(request)]);
      assert.equal(op, "read");
      if (request.id==="editor.windows" && onWindows) return onWindows(request.args);
      assert.equal(request.id, "project.documents");
      return onCall(request.args);
    },
  };
  window.renderProject(root, ui);
  return {root, documentNode, context, navigation, calls, connections, notifications, clipboard, selection, synced};
}

function siblings(count=3) {
  const rows=Array.from({length:count},(_,i)=>({...page,id:"p-"+(i+1),page_number:i+1,schematic_page_count:count}));
  const active=rows.at(-1), editor={...docs().editor,window_id:"8".repeat(64)};
  const cached=docs({editor,active,counts:{boards:1,schematics:2,pages:count+2,pcbs:1},
    items:[diagram,active,pcb],total:3});
  const target={project:editor.project,project_id:editor.project_id,window_id:editor.window_id,
    page_id:active.id,schematic_id:diagram.id};
  const slice=({offset,limit})=>({...cached,offset,total:count,snapshot_id:"b".repeat(64),
    next_offset:offset+limit<count?offset+limit:null,items:rows.slice(offset,offset+limit)});
  const open=(onCall=slice)=>{
    const app=mount({cached,onCall});
    Object.assign(app.context,target,{document_id:active.id,path:"unused",plan_id:"unused"});
    return app;
  };
  return {rows,active,target,cached,slice,open};
}

test("图页入口仅准备已绑定的同级新页或当前页改名，不自动查询或预览",async()=>{
  const {open,target}=siblings();
  const app=open();
  assert.match(cls(app.root,"pr-list").textContent,/第 3 \/ 3 页/);
  for(const [title,kind] of [["新建同级图页","add_page"],["当前页改名","rename_page"]]){
    await named(app.root,title).fire();
    assert.deepEqual(app.navigation.pop(),["tools",{id:"project.page_preview",kind,args:{...target,kind}}]);
  }
  app.context.schematic_id="another";
  await named(app.root,"当前页改名").fire();
  assert.equal(app.navigation.length,0);
  assert.equal(app.calls.length,0);
  assert.match(app.notifications.at(-1)[0],/刷新目录/);
  for(const n of [1,257]){
    const blocked=siblings(n).open();
    assert.equal(findAll(blocked.root,n=>n.textContent==="调整页序").length,0);
  }
});

test("跨页按独立快照读取完整页序，只改草稿，提交给预览前复查同一快照",async()=>{
  const {open,rows,target,cached}=siblings(101);
  const app=open(), tree=cls(app.root,"pr-list").textContent;
  await named(app.root,"调整页序").fire();
  const base={project:target.project,project_id:target.project_id,window_id:target.window_id,
    kind:"page",parent_id:diagram.id,offset:0,limit:100};
  const expected_snapshot="b".repeat(64);
  assert.deepEqual(app.calls.map(c=>c[1].args),[base,{...base,offset:100,expected_snapshot}]);
  assert.equal(findAll(app.root,hasClass("pr-order-row")).length,101);
  const preview=named(app.root,"带入页序预览");
  assert.equal(preview.disabled,true);
  await named(app.root,"下移第 1 页 · 同名").fire();
  assert.equal(preview.disabled,false);
  await named(app.root,"恢复原顺序").fire();
  assert.equal(preview.disabled,true);
  await named(app.root,"上移第 101 页 · 同名").fire();
  assert.equal(cls(app.root,"pr-list").textContent,tree);
  assert.equal(cached.active.page_number,101);
  assert.equal(app.navigation.length,0);
  await preview.fire();
  assert.deepEqual(app.calls[2][1].args,{...base,limit:1,expected_snapshot});
  const page_ids=rows.map(p=>p.id);
  [page_ids[99],page_ids[100]]=[page_ids[100],page_ids[99]];
  const kind="reorder_pages";
  assert.deepEqual(app.navigation,[["tools",{id:"project.page_preview",kind,args:{...target,kind,page_ids}}]]);
  assert.equal(app.synced.length,0);
});

test("拒绝缺页、重号、错序、其他原理图、窗口变化及失效快照",async()=>{
  const {slice,open}=siblings();
  for(const change of [
    v=>v.items.pop(), v=>v.items[0]={...v.items[1],page_number:1},
    v=>v.items.reverse(), v=>v.items[1]={...v.items[1],parent_id:"other"},
    v=>v.editor={...v.editor,window_id:"f".repeat(64)},v=>v.active=v.items[0],
    v=>v.items[0]={...v.items[0],schematic_page_count:4},v=>v.snapshot_id=null
  ]){
    const app=open(args=>{const data=slice(args);change(data);return data;});
    await named(app.root,"调整页序").fire();
    assert.ok(cls(app.root,"pr-error"));
    assert.equal(findAll(app.root,hasClass("pr-order-row")).length,0);
    assert.equal(app.navigation.length,0);
  }
  const app=open(a=>a.expected_snapshot?{...slice(a),snapshot_id:"d".repeat(64)}:slice(a));
  await named(app.root,"调整页序").fire();
  await named(app.root,"下移第 2 页 · 同名").fire();
  await named(app.root,"带入页序预览").fire();
  assert.ok(cls(app.root,"pr-error"));
  assert.equal(app.navigation.length,0);
});

test("刷新目录后丢弃旧的页序加载，不继续读取后续切片",async()=>{
  const {cached,open,slice}=siblings(101),wait=deferred();
  const app=open(a=>a.kind?wait.promise:cached);
  const loading=named(app.root,"调整页序").fire();
  await settle();
  await named(app.root,"刷新目录").fire();
  wait.resolve(slice({offset:0,limit:100}));
  await loading;
  assert.equal(app.calls.length,2);
  assert.equal(findAll(app.root,hasClass("pr-order-row")).length,0);
  assert.equal(app.navigation.length,0);
});

test("目录新建和改名只带入当前工程、备份图纸及精确目标，不切换标签或执行预览",async()=>{
  const window_id="7".repeat(64);
  const data=docs();
  data.editor.window_id=window_id;
  const app=mount({cached:data});
  const anchor={project:data.editor.project,project_id:data.editor.project_id,window_id,document_id:page.id};
  Object.assign(app.context,anchor,{page_id:page.id,path:"unused",plan_id:"unused"});
  for(const [type,label,row] of [["board","逻辑板",board],["schematic","原理图",diagram],["pcb","PCB",pcb]]){
    const create="add_"+type, rename="rename_"+type;
    await named(app.root,"新建"+label).fire();
    assert.deepEqual(app.navigation.pop(),["tools",{id:"project.structure_preview",kind:create,args:{...anchor,kind:create}}]);
    await named(app.root,label+"改名 · "+row.name+" · "+row.id).fire();
    assert.deepEqual(app.navigation.pop(),["tools",{id:"project.structure_preview",kind:rename,args:{...anchor,kind:rename,target_id:row.id}}]);
  }
  assert.equal(findAll(app.root,n=>n.localName==="button" && n.textContent==="改名").length,3);
  app.context.document_id="stale";
  await named(app.root,"新建PCB").fire();
  assert.equal(app.navigation.length,0);
  assert.equal(app.calls.length,0);
  assert.match(app.notifications.at(-1)[0],/刷新目录/);
});

test("没有活动文档或目录标识冲突时不提供结构变更入口",()=>{
  for(const changes of [{active:null},{items:[pcb,board,{...diagram,id:pcb.id}]}]){
    const data=docs(changes);
    data.editor.window_id="a".repeat(64);
    const app=mount({cached:data});
    assert.match(cls(app.root,"pr-structure").textContent,/激活|不明确/);
    assert.equal(findAll(app.root,n=>n.localName==="button" && /新建|改名/.test(n.textContent)).length,0);
  }
});

test("mounting an unconnected page does no I/O; only explicit exact connection shows an empty project", async () => {
  const empty = docs({items:[], active:null, total:0, counts:{boards:0,schematics:0,pages:0,pcbs:0}});
  const app = mount({connected:false, cached:null, onConnect:async () => empty});
  assert.equal(app.calls.length + app.connections.length, 0);
  const form = cls(app.root,"pr-connect-form");
  const [name,id] = findAll(form,n => n.localName === "input");
  name.value = empty.editor.project; id.value = empty.editor.project_id;
  await form.fire("submit");
  assert.deepEqual(app.connections, [["目录样板","project-1"]]);
  assert.match(cls(app.root,"pr-list").textContent,/没有文档/);
  assert.match(cls(app.root,"pr-active").textContent,/没有返回活动/);
  assert.equal(app.calls.length, 0);
  await named(app.root,"断开选择").fire();
  assert.match(app.root.textContent,/连接桌面工程/);
});

test("an exact choice of equal titles follows connection into the document form", async () => {
  const first="a".repeat(64), second="b".repeat(64);
  const result=docs();
  result.editor.window_id=second;
  const app=mount({
    connected:false, cached:null, onConnect:async () => result,
    onWindows:async ({project}) => ({
      project, project_verified:false, total:2,
      items:[{mode:"ONLINE",window_id:first},{mode:"ONLINE",window_id:second}],
    }),
  });
  const form=cls(app.root,"pr-connect-form");
  const [name]=findAll(form,n => n.localName === "input");
  name.value=result.editor.project;
  await named(app.root,"查找同名窗口").fire();
  const choices=findAll(app.root,hasClass("pr-window"));
  assert.equal(choices.length,2);
  await choices[1].fire();
  assert.equal(choices[1].attributes.get("aria-pressed"),"true");
  assert.equal(app.connections.length,0);
  await form.fire("submit");
  assert.deepEqual(app.connections,[[result.editor.project,undefined,second]]);
  await named(app.root,"读取图页").fire();
  assert.equal(app.navigation[0][1].args.window_id,second);
  assert.deepEqual(app.calls,[["read",{id:"editor.windows",args:{project:result.editor.project}}]]);
});

test("actual parent IDs determine nesting and a nonactive document links to its explicit open action", async () => {
  const app = mount();
  assert.equal(app.calls.length, 0);
  const rows = findAll(app.root,hasClass("pr-row"));
  assert.deepEqual(rows.map(r => cls(r,"pr-identifier").children[0].textContent),
    [board.id, pcb.id, diagram.id, page.id]);
  assert.deepEqual(rows.map(r => /pr-depth-(\d)/.exec(r.className)[1]), ["0","1","1","2"]);
  assert.equal(cls(rows[3],"pr-live").textContent, "活动");
  assert.equal(findAll(rows[1],n => n.localName === "button").length, 2);
  await named(rows[1],"打开图纸").fire();
  assert.deepEqual(app.navigation.pop(),["tools",{id:"editor.navigate",kind:"open_document",args:{
    project:"目录样板",project_id:"project-1",document_id:pcb.id,change:{kind:"open_document"},
  }}]);
  assert.equal(app.calls.length,0);
  await named(rows[1],"复制PCB ID").fire();
  assert.deepEqual(app.clipboard,[pcb.id]);
  await named(app.root,"读取图页").fire();
  assert.deepEqual(app.navigation,[["tools",{id:"schematic.page",args:{
    project:"目录样板",project_id:"project-1",page_id:page.id,view:"summary",
  }}]]);
  await named(app.root,"审查导线与引脚").fire();
  assert.deepEqual(app.navigation[1],["tools",{id:"schematic.audit",args:{
    project:"目录样板",project_id:"project-1",page_id:page.id,
  }}]);
  app.context.project_id = "another";
  await named(app.root,"审查导线与引脚").fire();
  assert.equal(app.navigation.length, 2);
  assert.match(app.notifications.at(-1)[0],/工程选择已变化/);
});

test("a returning project without a full page reloads unfiltered data for the same identity", async () => {
  const renamed = {...page,name:"修改后的图页"};
  const result = docs({active:renamed,items:[renamed],total:1});
  const app = mount({cached:null,onCall:async () => result});
  await settle();
  assert.equal(app.calls.length,1);
  const expected = app.calls[0][1].args;
  assert.deepEqual(expected,{project:"目录样板",project_id:"project-1",offset:0,limit:expected.limit});
  assert.ok(expected.limit > 0 && expected.limit <= 100);
  assert.match(cls(app.root,"pr-active").textContent,/修改后的图页/);
  assert.match(cls(app.root,"pr-list").textContent,/修改后的图页/);
  assert.equal(app.synced[0].fullFirstPage,true);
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
  assert.equal(app.calls[1][1].args.expected_snapshot,docs().snapshot_id);
  assert.deepEqual(app.synced.map(r => r.fullFirstPage), [false,false]);
  await named(app.root,"审查 PCB 几何").fire();
  assert.equal(app.navigation[0][1].id, "pcb.audit");
  assert.equal(app.navigation[0][1].args.pcb_id, pcb.id);
  await named(app.root,"上一页").fire();
  assert.deepEqual(app.calls[2][1].args,{...app.calls[0][1].args,expected_snapshot:docs().snapshot_id});
});

test("targeted filters send exact IDs and stale results cannot replace the newest matching response", async () => {
  const slow = deferred(), fast = deferred();
  const app = mount({onCall:args => args.id === "earlier" ? slow.promise : fast.promise});
  const form = cls(app.root,"pr-filters"), [kind,mode] = findAll(form,n => n.localName === "select");
  const query = one(form,n => n.localName === "input","search");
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
  assert.equal(findAll(cls(app.root,"pr-active"),n => n.localName === "button").length,0);
  await named(app.root,"刷新目录").fire();
  assert.match(cls(app.root,"pr-error").textContent,/工程身份/);
  const pending = named(app.root,"刷新目录").fire();
  await settle();app.documentNode.replaceChildren();
  late.resolve(docs());await pending;
  assert.equal(findAll(app.root,hasClass("pr-row")).length,0);
  assert.deepEqual(app.navigation,[]);
  assert.deepEqual(app.synced,[]);
});

test("only the first unfiltered page replaces the shared directory; later pages bind the same active context", async () => {
  const app = mount({onCall:args => args.offset === 0
    ? docs({active:pcb,items:Array.from({length:20},(_,i)=>({...page,id:"p"+i})),total:21,next_offset:20})
    : docs({active:pcb,items:[pcb],total:21,offset:20})});
  await named(app.root,"刷新目录").fire();
  await named(app.root,"下一页").fire();
  assert.deepEqual(app.synced.map(r => [r.fullFirstPage,r.data.active.id]),[[true,pcb.id],[false,pcb.id]]);
});

test("a stale directory continuation cannot be displayed; manual refresh starts a fresh first page",async()=>{
  const cached=docs({items:[page],total:2,next_offset:1});
  const app=mount({cached,onCall:async args=>docs({items:[pcb],active:pcb,total:2,
    offset:args.offset,snapshot_id:"b".repeat(64)})});
  await named(app.root,"下一页").fire();
  assert.equal(app.calls[0][1].args.expected_snapshot,cached.snapshot_id);
  assert.equal(app.synced.length,0);
  assert.match(cls(app.root,"pr-error").textContent,/不一致/);
  await named(app.root,"刷新目录").fire();
  assert.equal(app.calls[1][1].args.offset,0);
  assert.equal(Object.hasOwn(app.calls[1][1].args,"expected_snapshot"),false);
  assert.equal(app.synced[0].data.active.id,pcb.id);
});

test("after a failed first-page filter request refresh retries its entire submitted query", async () => {
  let fail = true;
  const app = mount({cached:docs({items:[pcb],offset:20,total:21}),
    onCall:async () => {
      if (fail) throw new Error("temporary");
      return docs({items:[page],total:1});
    }});
  const form = cls(app.root,"pr-filters");
  const search = one(form,n=>n.localName==="input","search");
  const [kind] = findAll(form,n=>n.localName==="select");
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
