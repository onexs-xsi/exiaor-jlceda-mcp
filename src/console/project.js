(() => {
  "use strict";
  const kinds = {
    board: {title:"逻辑板", icon:"board", count:"boards"},
    schematic: {title:"原理图", icon:"diagram", count:"schematics", parent:"board"},
    page: {title:"原理图页", icon:"file", count:"pages", parent:"schematic"},
    pcb: {title:"PCB", icon:"chip", count:"pcbs", parent:"board"},
  };
  const errors = {
    no_matching_window:"未找到名称完全匹配的可见工程窗口。请核对名称及桌面窗口。",
    ambiguous_window:"发现多个同名可见窗口，请查找并选择一个窗口。",
    target_mismatch:"窗口、工程身份或工作模式发生变化。请重新核对工程。",
    directory_changed:"工程目录、活动文档或筛选条件已变化。请刷新目录，从第一页重新查看。",
    cli_unavailable:"无法启动桌面客户端的命令行入口。",
    cli_failed:"桌面客户端未完成本次查询。请检查工程窗口。",
    invalid_reply:"桌面客户端未返回完整的工程目录。",
  };
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function input(label, placeholder, value = "", mono = false) {
    const wrap = el("label","pr-field");
    const control = el("input",mono ? "input mono" : "input");
    control.type = "text";control.value = value;control.placeholder = placeholder;
    control.autocomplete = "off";control.spellcheck = false;
    wrap.append(el("span","label",label),control);
    return {wrap,control};
  }
  function select(label, options) {
    const wrap = el("label","pr-field");
    const control = el("select","select");
    for (const [v,t] of options) {const option = el("option","",t);option.value = v;control.append(option);}
    wrap.append(el("span","label",label),control);
    return {wrap,control};
  }
  function errorBox(error) {
    const b = el("div","pr-error");
    b.setAttribute("role","alert");
    b.append(el("span","",Object.hasOwn(errors,error?.code) ? errors[error.code] : error?.message || "请求未完成。"));
    if (error?.code) b.append(el("code","mono",String(error.code)));
    return b;
  }
  function validRow(row) {
    return row && Object.hasOwn(kinds,row.kind) && typeof row.id === "string" && row.id.length > 0 &&
      typeof row.name === "string" && (row.parent_id == null || typeof row.parent_id === "string");
  }
  const numbered = p => validRow(p) && p.kind==="page" && p.id.trim() && p.name.trim() &&
    p.parent_id?.trim() && p.parent_id!==p.id && Number.isSafeInteger(p.page_number) && p.page_number>0 &&
    Number.isSafeInteger(p.schematic_page_count) && p.page_number<=p.schematic_page_count;
  const samePage = (a,b) => numbered(a) && numbered(b) && a.id===b.id && a.name===b.name &&
    a.parent_id===b.parent_id && a.page_number===b.page_number && a.schematic_page_count===b.schematic_page_count;
  const pagePosition = p => "第 "+p.page_number+" / "+p.schematic_page_count+" 页";
  function validate(result,name,id,windowId,expected) {
    if (!result || result.editor?.project !== name || !result.editor.project_id ||
        (windowId && result.editor.window_id !== windowId) || (id && result.editor.project_id !== id) || !Array.isArray(result.items) || !result.items.every(validRow) ||
        typeof result.snapshot_id !== "string" || !/^[a-f0-9]{64}$/.test(result.snapshot_id) ||
        (expected && result.snapshot_id !== expected) ||
        (result.active !== null && (!validRow(result.active) || !["page","pcb"].includes(result.active.kind))) ||
        !Number.isSafeInteger(result.total) || result.total < 0 || !Number.isSafeInteger(result.offset) ||
        result.offset < 0 || !Object.values(kinds).every(k => Number.isSafeInteger(result.counts?.[k.count]) && result.counts[k.count] >= 0) ||
        !(result.next_offset === null || Number.isSafeInteger(result.next_offset) && result.next_offset > result.offset)) {
      throw new Error("返回的工程身份或目录内容与本次查询不一致。");
    }
  }

  window.renderProject = (root, ui, initial = {}) => {
    const frame = el("section","projectspace");
    root.replaceChildren(frame);
    const alive = () => frame.isConnected && root.contains(frame);
    const icon = name => {
      const span = el("span","pr-icon");
      span.setAttribute("aria-hidden","true");
      const svg = new DOMParser().parseFromString(ui.icon(name),"text/html").querySelector("svg");
      if (svg) span.append(document.importNode(svg,true));
      return span;
    };
    function button(text,style,action,glyph) {
      const b = el("button","btn " + (style || ""));
      b.type = "button";
      if (glyph) b.append(icon(glyph));
      if (text) b.append(document.createTextNode(text));
      if (action) b.addEventListener("click",action);
      return b;
    }
    function iconButton(title,action,glyph) {
      const b = button("","icon",action,glyph);
      b.setAttribute("aria-label",title);b.title = title;return b;
    }
    function identifier(value,title) {
      const wrap = el("span","pr-identifier");
      const text = el("code","mono",value);
      wrap.append(text,iconButton("复制"+title,async () => {
        try {
          await navigator.clipboard.writeText(value);
          if (alive()) ui.notify(title+"已复制。");
        } catch {
          if (!alive() || !text.isConnected || !frame.contains(text)) return;
          const selection = window.getSelection();
          if (!selection) return;
          const range = document.createRange();range.selectNodeContents(text);
          selection.removeAllRanges();selection.addRange(range);
          ui.notify("请按 Ctrl+C 复制选中的"+title+"。");
        }
      },"copy"));
      return wrap;
    }
    let requestVersion = 0;
    function disconnected() {
      ++requestVersion;
      frame.replaceChildren();
      const card = el("section","panel pr-connect");
      const lead = el("div","pr-connect-lead");
      const mark = el("span","pr-big-icon");mark.append(icon("folder"));
      const copy = el("div");
      copy.append(el("h2","","连接桌面工程"),
        el("p","muted","在嘉立创 EDA 专业版中打开目标工程，再输入可见窗口中的完整工程名称。"));
      lead.append(mark,copy);
      const form = el("form","pr-connect-form");
      const name = input("工程名称","输入已打开的工程名称",typeof initial.project === "string" ? initial.project : "");
      const id = input("工程 ID（可选）","已知时填写，连接时一并核对",typeof initial.project_id === "string" ? initial.project_id : "",true);
      name.control.required = true;
      const send = button("连接工程","primary",null,"arrow");send.type = "submit";
      const feedback = el("div","pr-feedback");feedback.setAttribute("aria-live","polite");
      const choose = button("查找同名窗口","pr-quiet",() => listWindows(),"search");
      const chooser = el("div","pr-chooser");
      let windowId;
      const resetChoice=()=>{++requestVersion;windowId=undefined;chooser.replaceChildren();feedback.textContent="";};
      name.control.addEventListener("input",resetChoice);
      id.control.addEventListener("input",()=>{ feedback.textContent=""; });
      const lock = value => {
        send.disabled=name.control.disabled=id.control.disabled=choose.disabled=value;
        for (const node of chooser.children) node.disabled=value;
      };
      async function listWindows() {
        const target=name.control.value;
        if (!target.trim()) {feedback.textContent="请先填写工程的完整名称。";return;}
        const ticket=++requestVersion;
        chooser.replaceChildren();windowId=undefined;
        lock(true);
        feedback.textContent="正在查找名称完全匹配的可见窗口…";
        try {
          const found=await ui.call("read",{id:"editor.windows",args:{project:target}});
          if (!alive() || ticket!==requestVersion) return;
          if (found?.project!==target || found.project_verified!==false || !Array.isArray(found.items) ||
              found.total!==found.items.length ||
              !found.items.every(w=>typeof w.mode==="string" && /^[a-f0-9]{64}$/.test(w.window_id)) ||
              new Set(found.items.map(w=>w.window_id)).size!==found.total)
            throw new Error("窗口列表不完整，请重新查找。");
          feedback.textContent=found.total ? "找到 "+found.total+" 个匹配窗口。选择后点击连接工程，再核对工程标识和当前文档。" : "没有完全匹配的可见窗口。";
          for (const w of found.items) {
            const mode=w.mode==="ONLINE"?"在线":w.mode==="OFFLINE"?"离线":w.mode;
            const row=button(mode+" · "+w.window_id.slice(0,14),"pr-window",()=>{
              if (ticket!==requestVersion || name.control.value!==target) return;
              windowId=w.window_id;
              for (const other of chooser.children) other.setAttribute("aria-pressed",String(row===other));
              feedback.textContent="已选择 "+mode+"窗口 · "+windowId.slice(0,14)+"。连接后请核对工程身份。";
            });
            row.title=w.window_id;
            row.setAttribute("aria-pressed","false");
            chooser.append(row);
          }
        } catch (e) {
          if (alive() && ticket===requestVersion) feedback.replaceChildren(errorBox(e));
        } finally { if (alive() && ticket===requestVersion) lock(false); }
      }
      form.append(name.wrap,id.wrap,send);
      form.addEventListener("submit",async e => {
        e.preventDefault();
        if (send.disabled) return;
        const target = name.control.value;
        const exact = id.control.value;
        if (!target.trim() || (exact && !exact.trim())) {feedback.replaceChildren(errorBox(new Error("请提供完整的工程名称和有效的工程 ID。")));return;}
        const ticket = ++requestVersion;
        lock(true);
        feedback.textContent = "正在核对指定窗口及工程身份…";
        try {
          const data = await ui.connect(target,exact || undefined,windowId);
          if (!alive() || ticket !== requestVersion) return;
          validate(data,target,exact,windowId);
          connected(data.editor.project,data.editor.project_id,data);
        } catch (error) {
          if (alive() && ticket === requestVersion) {
            if (error?.code==="ambiguous_window") await listWindows();
            else {windowId=undefined;chooser.replaceChildren();feedback.replaceChildren(errorBox(error));}
          }
        } finally {
          if (alive() && ticket === requestVersion) lock(false);
        }
      });
      card.append(lead,form,choose,chooser,feedback);frame.append(card);
      if (initial.choose && name.control.value.trim()) listWindows();
    }
    function connected(name,id,cache) {
      ++requestVersion;
      frame.replaceChildren();
      const selectedWindow=cache?.editor?.window_id || ui.context()?.window_id;
      const bound = () => {
        const c = ui.context();
        return c?.project === name && c?.project_id === id && (!selectedWindow || c?.window_id===selectedWindow);
      };
      const projectArgs = {project:name,project_id:id,...(selectedWindow?{window_id:selectedWindow}:{})};
      const summary = el("section","panel pr-summary");
      const summaryTop = el("div","pr-summary-top"), titleBox = el("div","pr-project-name");
      const mark = el("span","pr-big-icon");mark.append(icon("folder"));
      const identity = el("div");
      identity.append(el("h2","",name),identifier(id,"工程 ID"));
      titleBox.append(mark,identity);
      const actions = el("div","pr-actions"), meta = el("p","pr-meta");
      const records = button("操作记录","",() => ui.go("records",{project_id:id}),"clock");
      const disconnect = button("断开选择","pr-quiet",async () => {
        const ticket = ++requestVersion;disconnect.disabled = true;
        try {
          await ui.disconnect();
          if (alive() && ticket === requestVersion) disconnected();
        } catch (error) {
          if (alive() && ticket === requestVersion) {
            disconnect.disabled = false;refresh.disabled = false;listing.setAttribute("aria-busy","false");
            ui.notify(error.message || "无法清除工程选择。","error");
          }
        }
      });
      disconnect.title = "清除中控台的工程选择，保留 EDA 窗口";
      actions.append(button("已开标签","",()=>ui.go("tools",{id:"editor.tabs",args:projectArgs}),"file"),records,disconnect);summaryTop.append(titleBox,actions);summary.append(summaryTop,meta);
      const countStrip = el("div","pr-counts");
      summary.append(countStrip);
      const activeBox = el("section","panel pr-active");
      const directory = el("section","panel pr-directory");
      const directoryHead = el("div","pr-directory-head");
      const structure = el("section","pr-structure");
      const refresh = button("刷新目录","",() => query(0),"refresh");
      directoryHead.append(el("h2","","文档目录"),refresh);
      const breadcrumbs = el("nav","pr-crumbs");breadcrumbs.setAttribute("aria-label","目录范围");
      const form = el("form","pr-filters");
      const type = select("文档类型",[["","全部类型"],...Object.entries(kinds).map(([k,v])=>[k,v.title])]);
      const match = select("匹配方式",[["name","名称包含"],["id","完整 ID"]]);
      const search = input("查找文档","输入名称或 ID");
      const filter = button("查询","",null,"search");filter.type = "submit";
      const reset = button("重置","pr-quiet",() => {
        type.control.value = "";match.control.value = "name";search.control.value = "";
        filters = {};trail = [];query(0);
      });
      form.append(type.wrap,match.wrap,search.wrap,filter,reset);
      const feedback = el("div","pr-feedback");feedback.setAttribute("aria-live","polite");
      const listing = el("div","pr-list");
      const footer = el("div","pr-pager");
      const size = select("每页",[["10","10 条"],["20","20 条"],["50","50 条"],["100","100 条"]]);size.control.value = "20";
      const range = el("span","pr-range");
      const prev = iconButton("上一页",() => query(Math.max(0,offset-Number(size.control.value)),true),"back");
      const next = iconButton("下一页",() => {if (nextOffset !== null) query(nextOffset,true);},"arrow");
      footer.append(size.wrap,range,prev,next);
      directory.append(directoryHead,structure,breadcrumbs,form,feedback,listing,footer);
      frame.append(summary,activeBox,directory);
      let filters = {}, trail = [], offset = 0, nextOffset = null, snapshot = null;
      form.addEventListener("submit",e => {
        e.preventDefault();filters = {};
        if (type.control.value) filters.kind = type.control.value;
        if (search.control.value.trim()) filters[match.control.value] = search.control.value;
        query(0);
      });
      size.control.addEventListener("change",() => query(0));
      function scope(depth) {
        trail = trail.slice(0,depth);
        type.control.value = "";match.control.value = "name";search.control.value = "";filters = {};
        query(0);
      }
      function crumbs() {
        breadcrumbs.replaceChildren();
        const parts = [{name:"全部文档"},...trail];
        parts.forEach((part,i) => {
          if (i) breadcrumbs.append(icon("chevron"));
          if (i === parts.length-1) {
            const text = el("span","pr-crumb-current",part.name);
            text.setAttribute("aria-current","location");breadcrumbs.append(text);
          } else breadcrumbs.append(button(part.name,"pr-quiet",() => scope(i)));
        });
      }
      function openTool(tool,doc) {
        if (!bound()) {ui.notify("工程选择已变化，请重新核对目录。","error");return;}
        const args = {...projectArgs,[doc.kind === "pcb" ? "pcb_id" : "page_id"]:doc.id};
        if (!["schematic.audit","review.drc_capture"].includes(tool)) args.view = "summary";
        ui.go("tools",{id:tool,args});
      }
      function activeDisplay(active,rows) {
        activeBox.replaceChildren();
        const text = el("div","pr-active-info");
        text.append(el("h3","","读取目录时的活动文档"));
        if (!active) {
          text.append(el("p","muted","当前工程没有返回活动图页或 PCB。请在 EDA 中选择文档，再刷新目录。"));
          activeBox.append(text);return;
        }
        const line = el("div","pr-active-name");
        line.append(icon(kinds[active.kind].icon),el("strong","",active.name),el("span","tag",kinds[active.kind].title));
        text.append(line,identifier(active.id,"活动文档 ID"));
        const tools = el("div","pr-actions");
        const pcb = active.kind === "pcb";
        tools.append(button(pcb ? "读取 PCB" : "读取图页","primary",() => openTool(pcb ? "pcb.inspect" : "schematic.page",active),"arrow"),
          button(pcb ? "审查 PCB 几何" : "审查导线与引脚","",() => openTool(pcb ? "pcb.audit" : "schematic.audit",active),"tools"));
        tools.append(button("保存 DRC 观察","",()=>openTool("review.drc_capture",active),"file"));
        if (pcb) {
          const capture=window.boardCompare?.lookup(projectArgs,active.parent_id);
          tools.append(button("对照原理图网表","",()=>ui.go("tools",{id:"board.compare_netlist",
            args:{...projectArgs,board_id:active.parent_id,pcb_id:active.id,...(capture?{capture_id:capture}:{})}}),"layers"));
          if (capture) tools.append(button("查看变更清单","",()=>ui.go("tools",{id:"board.compare_netlist",
            args:{...projectArgs,board_id:active.parent_id,pcb_id:active.id,capture_id:capture,view:"changes"}}),"layers"));
        } else {
          const board=ui.context()?.board_id||rows.find(x=>x.kind==="schematic"&&x.id===active.parent_id)?.parent_id;
          tools.append(button("采集网表摘要","",()=>ui.go("tools",{id:"board.capture_schematic",
            args:{...projectArgs,...(board?{board_id:board}:{}),schematic_id:active.parent_id,page_id:active.id}}),"layers"));
        }
        tools.append(button("查看图面","",()=>ui.go("map",{read:true}),"diagram"));
        tools.append(button("选中对象","",()=>ui.go("tools",{id:"editor.selection",args:{...projectArgs,document_id:active.id}}),"search"));
        tools.append(button("保存与导出","",()=>ui.go("tools",{id:"editor.save_scope",args:{...projectArgs,document_id:active.id}}),"file"));
        activeBox.append(text,tools);
        const ticket=requestVersion;
        window.ecoWorkflow?.render(activeBox,{id:'project.documents',context:ui.context,
          current:()=>alive() && ticket===requestVersion && bound() && frame.contains(activeBox) &&
            ui.context()?.document_id===active.id ? ui.context():null,
          open:next=>ui.go("tools",next),notify:ui.notify});
      }
      function pageActions({active,items,editor,counts}) {
        if (!numbered(active) || !selectedWindow || !/^[a-f0-9]{64}$/.test(selectedWindow) ||
            editor.window_id!==selectedWindow || counts.pages<active.schematic_page_count ||
            new Set(items.map(r=>r.id)).size!==items.length ||
            items.some(r=>r.id===active.id && !samePage(r,active))) return;
        const count=active.schematic_page_count, ticket=requestVersion;
        const base={...projectArgs,schematic_id:active.parent_id,page_id:active.id};
        const group=el("div","pr-pages"), header=el("div","pr-actions"), draft=el("div","pr-draft");
        let open=false, cycle=0;
        const attached=()=>alive() && requestVersion===ticket && frame.contains(group);
        const current=()=>{
          const c=ui.context();
          return attached() && bound() && c.document_id===active.id && c.page_id===active.id &&
            c.schematic_id===active.parent_id && !c.pcb_id;
        };
        const stale="工程、活动图页或页序已变化，请刷新目录后重新核对。";
        function prepare(kind,extra={}) {
          if (!current()) { if(attached()) ui.notify(stale,"error");return; }
          ui.go("tools",{id:"project.page_preview",kind,args:{...base,kind,...extra}});
        }
        header.append(el("strong","",pagePosition(active)),
          button("新建同级图页","",()=>prepare("add_page")),
          button("当前页改名","",()=>prepare("rename_page")));
        const toggle=button("调整页序","",toggleOrder);
        if (count>=2 && count<=256) {
          toggle.setAttribute("aria-expanded","false");
          header.append(toggle);
        } else if(count>256) header.append(el("span","muted","调整页序最多支持 256 页。"));
        header.append(el("span","muted","仅准备预览，操作范围为当前原理图。"));
        group.append(header,draft);activeBox.append(group);

        async function toggleOrder() {
          const turn=++cycle;
          open=!open;toggle.setAttribute("aria-expanded",String(open));
          toggle.textContent=open?"收起页序":"调整页序";
          draft.replaceChildren();
          if (!open) return;
          const live=()=>attached() && turn===cycle;
          const fail=error=>{if(live())draft.replaceChildren(errorBox(error));};
          const status=el("p","muted","正在核对当前原理图的全部 "+count+" 页…");
          status.setAttribute("role","status");draft.append(status);
          // The visible directory can be a filtered slice. A different filter
          // needs its own snapshot, also reused when checking the final handoff.
          let key=null;
          async function read(start,limit) {
            if (!live() || !current()) throw new Error(stale);
            const args={...projectArgs,kind:"page",parent_id:active.parent_id,offset:start,limit};
            if(key)args.expected_snapshot=key;
            const data=await ui.call("read",{id:"project.documents",args});
            if (!live() || !current()) throw new Error(stale);
            validate(data,name,id,selectedWindow,key);
            const end=Math.min(start+limit,count);
            if (!samePage(data.active,active) || data.counts.pages!==counts.pages ||
                data.offset!==start || data.total!==count || data.items.length!==end-start ||
                data.next_offset!==(end<count?end:null) ||
                !data.items.every((p,i)=>numbered(p) && p.parent_id===active.parent_id &&
                  /^[a-zA-Z0-9_-]{1,96}$/.test(p.id) && p.page_number===start+i+1 &&
                  p.schematic_page_count===count)) throw new Error(stale);
            key=data.snapshot_id;
            return data.items;
          }
          const original=[];
          try {
            while(original.length<count) original.push(...await read(original.length,100));
            if (new Set(original.map(p=>p.id)).size!==count || !samePage(original[active.page_number-1],active) ||
                items.some(r=>r.kind==="page" && r.parent_id===active.parent_id &&
                  !samePage(r,original[r.page_number-1]))) throw new Error(stale);
          } catch(error) { fail(error);return; }
          if (!live()) return;
          const order=original.slice(), list=el("ol","pr-order"), controls=el("div","pr-actions");
          const reset=button("恢复原顺序","",()=>{ order.splice(0,count,...original);draw(); });
          const preview=button("带入页序预览","primary",async()=>{
            if(!live() || preview.disabled) return;
            preview.disabled=reset.disabled=true;list.inert=true;
            status.textContent="正在复核目录快照…";
            try {
              const [first]=await read(0,1);
              if (!samePage(original[0],first)) throw new Error(stale);
              if (live()) prepare("reorder_pages",{page_ids:order.map(p=>p.id)});
            } catch(error) { fail(error); }
          },"arrow");
          const parent=items.find(p=>p.kind==="schematic" && p.id===active.parent_id);
          const identity=el("p","pr-order-parent","原理图 · "+(parent?parent.name+" · ":"")+active.parent_id);
          controls.append(reset,preview);
          draft.replaceChildren(identity,status,controls,list);
          // Rows keep fixed positions, so a swap only updates two rows and
          // keyboard focus follows the moved page. Never mutate the tree.
          const positions=order.map((_,i)=>{
            const row=el("li","pr-order-row"), info=el("div"), title=el("strong"), code=el("code","mono");
            const up=button("上移","pr-quiet",()=>move(i,i-1)),down=button("下移","pr-quiet",()=>move(i,i+1));
            up.disabled=i===0;down.disabled=i===count-1;
            info.append(title,code);row.append(el("span","pr-index",String(i+1)),info,up,down);
            list.append(row);
            return {up,down,show(p){
              title.textContent=p.name+(p.id===active.id?" · 活动页":"");
              code.textContent="原第 "+p.page_number+" 页 · "+p.id;
              row.className="pr-order-row"+(p===original[i]?"":" pr-moved");
              up.setAttribute("aria-label","上移第 "+(i+1)+" 页 · "+p.name);
              down.setAttribute("aria-label","下移第 "+(i+1)+" 页 · "+p.name);
            }};
          });
          function draw(from,to) {
            if(from===undefined) positions.forEach((p,i)=>p.show(order[i]));
            else {positions[from].show(order[from]);positions[to].show(order[to]);}
            const changed=order.filter((p,i)=>p!==original[i]).length;
            reset.disabled=preview.disabled=!changed;
            status.textContent="已核对 "+count+" 页。"+(changed?changed+" 页位置有变化，尚未修改工程。":"用上移、下移调整草稿，目录保留原顺序。");
          }
          function move(from,to) {
            if(!live() || list.inert || to<0 || to>=count) return;
            if(!current()) return fail(new Error(stale));
            [order[from],order[to]]=[order[to],order[from]];
            draw(from,to);
            const {up,down}=positions[to];
            (to===0 || to>from && !down.disabled ? down : up).focus();
          }
          draw();
        }
      }
      function structureActions({active,items,editor}) {
        structure.replaceChildren();
        if (!active || !active.id.trim() || !active.name.trim()) {
          structure.append(el("p","muted","新建和改名需要备份活动图纸。请在 EDA 中激活有可读内容的图页或 PCB，再刷新目录。"));
          return null;
        }
        if (!selectedWindow || !/^[0-9a-f]{64}$/.test(selectedWindow) || selectedWindow!==editor.window_id ||
            new Set(items.map(r=>r.id)).size!==items.length ||
            items.some(r=>r.id===active.id && (r.kind!==active.kind || r.name!==active.name || r.parent_id!==active.parent_id))) {
          structure.append(el("p","muted","窗口或目录标识不明确，暂不能新建和改名。请重新核对工程。"));
          return null;
        }
        const ticket=requestVersion;
        const action=(type,row)=>{
          const kind=(row?"rename_":"add_")+type;
          const label=(row?"改名":"新建"+kinds[type].title);
          const control=button(label,row?"pr-quiet":"",()=>{
            const context=ui.context();
            if(!alive() || !bound() || ticket!==requestVersion || !frame.contains(control) ||
                context.document_id!==active.id || context[active.kind+"_id"]!==active.id) {
              ui.notify("工程或活动图纸已变化，请刷新目录再操作。","error");return;
            }
            const args={...projectArgs,document_id:active.id,kind};
            if(row) args.target_id=row.id;
            ui.go("tools",{id:"project.structure_preview",kind,args});
          });
          if(row) control.setAttribute("aria-label",kinds[type].title+"改名 · "+row.name+" · "+row.id);
          control.title=row?"预览改名 · "+row.id:"在工程中"+label+"，不指定已有逻辑板";
          return control;
        };
        const group=el("div","pr-actions");
        for(const type of ["board","schematic","pcb"]) group.append(action(type));
        structure.append(group,el("p","muted","以活动图纸为备份锚点。新建不挂到现有板，改名请选下方目标。点击后先填写预览。"));
        return action;
      }
      function list(rows,active,structureAction) {
        listing.replaceChildren();
        if (!rows.length) {listing.append(el("p","pr-empty","当前目录范围与筛选条件下没有文档。"));return;}
        // Nest only relationships present in this exact reply. Across pages
        // retain the native parent ID instead of matching repeated names.
        const key = (kind,id) => JSON.stringify([kind,id]);
        const byKey = new Map(rows.map(row=>[key(row.kind,row.id),row]));
        const children = new Map(), roots = [];
        for (const row of rows) {
          const parent = byKey.get(key(kinds[row.kind].parent,row.parent_id));
          if (!parent) roots.push(row);
          else {if (!children.has(parent)) children.set(parent,[]);children.get(parent).push(row);}
        }
        const add = (row,depth) => {
          const item = el("div","pr-row pr-depth-"+depth);
          const glyph = el("span","pr-doc-icon");glyph.append(icon(kinds[row.kind].icon));
          const body = el("div","pr-row-body"), top = el("div","pr-row-title");
          const isActive = active?.kind === row.kind && active.id === row.id;
          top.append(el("strong","",row.name),el("span","pr-kind",kinds[row.kind].title));
          if (numbered(row)) top.append(el("span","pr-kind",pagePosition(row)));
          if (isActive) top.append(el("span","pr-live","活动"));
          body.append(top,identifier(row.id,kinds[row.kind].title+" ID"));
          const pk = kinds[row.kind].parent;
          if (pk && depth === 0) {
            const fromTrail = trail.find(p=>p.kind === pk && p.id === row.parent_id);
            body.append(el("span","pr-parent",row.parent_id ? "所属"+kinds[pk].title+" · "+(fromTrail?.name || row.parent_id) : "所属"+kinds[pk].title+"尚未确认"));
          }
          item.append(glyph,body);
          const controls=el("div","pr-row-controls");
          if (row.kind === "board" || row.kind === "schematic") {
            controls.append(button("查看下级","pr-quiet",() => {
              trail.push({kind:row.kind,id:row.id,name:row.name});scope(trail.length);
            },"chevron"));
          } else if (!isActive) controls.append(button("打开图纸","pr-quiet",()=>{
            if(!bound()) {ui.notify("工程选择已变化，请重新核对。","error");return;}
            ui.go("tools",{id:"editor.navigate",kind:"open_document",args:{...projectArgs,document_id:row.id,change:{kind:"open_document"}}});
          },"arrow"));
          if (structureAction && row.kind!=="page" && row.id.trim() && row.name.trim())
            controls.append(structureAction(row.kind,row));
          if (controls.children.length) item.append(controls);
          listing.append(item);
          for (const child of children.get(row) || []) add(child,depth+1);
        };
        roots.forEach(row=>add(row,0));
      }
      function render(data) {
        offset = data.offset;nextOffset = data.next_offset;snapshot = data.snapshot_id;
        meta.textContent = [data.editor.mode === "ONLINE" ? "在线工程" : data.editor.mode === "OFFLINE" ? "离线工程" : data.editor.mode,
          data.editor.editor_version && "EDA "+data.editor.editor_version,selectedWindow && "窗口 "+selectedWindow.slice(0,12)].filter(Boolean).join(" · ");
        countStrip.replaceChildren();
        for (const desc of Object.values(kinds)) {
          const cell = el("div","pr-count");cell.append(icon(desc.icon),el("span","",desc.title),el("strong","",String(data.counts[desc.count])));
          countStrip.append(cell);
        }
        activeDisplay(data.active,data.items);pageActions(data);crumbs();list(data.items,data.active,structureActions(data));
        range.textContent = data.items.length ? (offset+1)+"–"+(offset+data.items.length)+" / "+data.total : "0 / "+data.total;
        prev.disabled = offset === 0;next.disabled = nextOffset === null;footer.hidden = false;
        feedback.textContent = "";
      }
      function query(start,continuation = false) {
        const args = {...projectArgs,...filters,offset:start,limit:Number(size.control.value)};
        if (continuation) {
          if (!snapshot) return;
          args.expected_snapshot = snapshot;
        }
        if (trail.length) args.parent_id = trail[trail.length-1].id;
        return readDirectory(args);
      }
      async function readDirectory(args) {
        if (!bound()) {feedback.replaceChildren(errorBox(new Error("工程选择已变化，请重新核对工程。")));return;}
        const ticket = ++requestVersion;
        snapshot = null;
        crumbs();listing.replaceChildren();structure.replaceChildren();activeBox.replaceChildren();countStrip.replaceChildren();meta.textContent = "";
        feedback.textContent = "正在读取指定工程的文档目录…";listing.setAttribute("aria-busy","true");
        prev.disabled = next.disabled = true;refresh.disabled = true;footer.hidden = true;
        try {
          const data = await ui.call("read",{id:"project.documents",args});
          if (!alive() || ticket !== requestVersion) return;
          if (!bound() || data?.offset !== args.offset) throw new Error("工程选择或目录分页已变化，请重新查询。");
          validate(data,name,id,selectedWindow,args.expected_snapshot);
          const fullFirstPage = args.offset === 0 && !args.kind && !args.name && !args.id && !args.parent_id;
          ui.syncDirectory(data,fullFirstPage);
          render(data);
        } catch (error) {
          if (alive() && ticket === requestVersion) {feedback.replaceChildren(errorBox(error));range.textContent = "";}
        } finally {
          if (alive() && ticket === requestVersion) {refresh.disabled = false;listing.setAttribute("aria-busy","false");}
        }
      }
      crumbs();footer.hidden = true;
      if (cache) {
        try {
          validate(cache,name,id,selectedWindow);
          if (cache.next_offset !== null) {
            const n = cache.next_offset-cache.offset;
            if (n > 0 && n <= 100) {
              if (![10,20,50,100].includes(n)) {const o=el("option","",n+" 条");o.value=String(n);size.control.append(o);}
              size.control.value = String(n);
            }
          }
          render(cache);
        } catch (error) {feedback.replaceChildren(errorBox(error));}
      } else query(0);
    }
    const context = ui.context() || {};
    if (context.project && context.project_id) connected(context.project,context.project_id,ui.documents());
    else disconnected();
  };
})();
