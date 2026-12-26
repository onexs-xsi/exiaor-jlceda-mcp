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
    ambiguous_window:"发现多个同名可见窗口，无法唯一确定工程。请保留一个匹配窗口后再连接。",
    target_mismatch:"窗口、工程身份或工作模式发生变化。请重新核对工程。",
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
  function validate(result,name,id) {
    if (!result || result.editor?.project !== name || !result.editor.project_id ||
        (id && result.editor.project_id !== id) || !Array.isArray(result.items) || !result.items.every(validRow) ||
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
      form.append(name.wrap,id.wrap,send);
      form.addEventListener("submit",async e => {
        e.preventDefault();
        if (send.disabled) return;
        const target = name.control.value;
        const exact = id.control.value;
        if (!target.trim() || (exact && !exact.trim())) {feedback.replaceChildren(errorBox(new Error("请提供完整的工程名称和有效的工程 ID。")));return;}
        const ticket = ++requestVersion;
        send.disabled = name.control.disabled = id.control.disabled = true;
        feedback.textContent = "正在核对指定窗口及工程身份…";
        try {
          const data = await ui.connect(target,exact || undefined);
          if (!alive() || ticket !== requestVersion) return;
          validate(data,target,exact);
          connected(data.editor.project,data.editor.project_id,data);
        } catch (error) {
          if (alive() && ticket === requestVersion) feedback.replaceChildren(errorBox(error));
        } finally {
          if (alive() && ticket === requestVersion) send.disabled = name.control.disabled = id.control.disabled = false;
        }
      });
      card.append(lead,form,feedback);frame.append(card);
    }
    function connected(name,id,cache) {
      ++requestVersion;
      frame.replaceChildren();
      const bound = () => {
        const c = ui.context();
        return c?.project === name && c?.project_id === id;
      };
      const projectArgs = {project:name,project_id:id};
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
      actions.append(records,disconnect);summaryTop.append(titleBox,actions);summary.append(summaryTop,meta);
      const countStrip = el("div","pr-counts");
      summary.append(countStrip);
      const activeBox = el("section","panel pr-active");
      const directory = el("section","panel pr-directory");
      const directoryHead = el("div","pr-directory-head");
      const refresh = button("刷新目录","",() => lastQuery ? readDirectory(lastQuery) : query(offset),"refresh");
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
      const prev = iconButton("上一页",() => query(Math.max(0,offset-Number(size.control.value))),"back");
      const next = iconButton("下一页",() => {if (nextOffset !== null) query(nextOffset);},"arrow");
      footer.append(size.wrap,range,prev,next);
      directory.append(directoryHead,breadcrumbs,form,feedback,listing,footer);
      frame.append(summary,activeBox,directory);
      let filters = {}, trail = [], offset = 0, nextOffset = null, lastQuery = null;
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
        if (tool !== "schematic.audit") args.view = "summary";
        ui.go("tools",{id:tool,args});
      }
      function activeDisplay(active) {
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
        activeBox.append(text,tools);
      }
      function list(rows,active) {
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
          if (isActive) top.append(el("span","pr-live","活动"));
          body.append(top,identifier(row.id,kinds[row.kind].title+" ID"));
          const pk = kinds[row.kind].parent;
          if (pk && depth === 0) {
            const fromTrail = trail.find(p=>p.kind === pk && p.id === row.parent_id);
            body.append(el("span","pr-parent",row.parent_id ? "所属"+kinds[pk].title+" · "+(fromTrail?.name || row.parent_id) : "所属"+kinds[pk].title+"尚未确认"));
          }
          item.append(glyph,body);
          if (row.kind === "board" || row.kind === "schematic") {
            item.append(button("查看下级","pr-quiet",() => {
              trail.push({kind:row.kind,id:row.id,name:row.name});scope(trail.length);
            },"chevron"));
          } else if (!isActive) item.append(el("span","pr-inventory-only","仅列出"));
          listing.append(item);
          for (const child of children.get(row) || []) add(child,depth+1);
        };
        roots.forEach(row=>add(row,0));
      }
      function render(data) {
        offset = data.offset;nextOffset = data.next_offset;
        meta.textContent = [data.editor.mode === "ONLINE" ? "在线工程" : data.editor.mode === "OFFLINE" ? "离线工程" : data.editor.mode,
          data.editor.editor_version && "EDA "+data.editor.editor_version].filter(Boolean).join(" · ");
        countStrip.replaceChildren();
        for (const desc of Object.values(kinds)) {
          const cell = el("div","pr-count");cell.append(icon(desc.icon),el("span","",desc.title),el("strong","",String(data.counts[desc.count])));
          countStrip.append(cell);
        }
        activeDisplay(data.active);crumbs();list(data.items,data.active);
        range.textContent = data.items.length ? (offset+1)+"–"+(offset+data.items.length)+" / "+data.total : "0 / "+data.total;
        prev.disabled = offset === 0;next.disabled = nextOffset === null;footer.hidden = false;
        feedback.textContent = "";
      }
      function query(start) {
        const args = {...projectArgs,...filters,offset:start,limit:Number(size.control.value)};
        if (trail.length) args.parent_id = trail[trail.length-1].id;
        return readDirectory(args);
      }
      async function readDirectory(args) {
        if (!bound()) {feedback.replaceChildren(errorBox(new Error("工程选择已变化，请重新核对工程。")));return;}
        const ticket = ++requestVersion;
        lastQuery = args;
        crumbs();listing.replaceChildren();activeBox.replaceChildren();countStrip.replaceChildren();meta.textContent = "";
        feedback.textContent = "正在读取指定工程的文档目录…";listing.setAttribute("aria-busy","true");
        prev.disabled = next.disabled = true;refresh.disabled = true;footer.hidden = true;
        try {
          const data = await ui.call("read",{id:"project.documents",args});
          if (!alive() || ticket !== requestVersion) return;
          if (!bound() || data?.offset !== args.offset) throw new Error("工程选择或目录分页已变化，请重新查询。");
          validate(data,name,id);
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
          validate(cache,name,id);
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
