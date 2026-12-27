(() => {
  "use strict";

  const states = {
    verified: ["执行时已核实", "good", "需要确认现在的图纸时，请重新读取原文档。"],
    rejected: ["变更已拒绝", "plain", "回执记录这次变更被拒绝。仍需修改时，请重新预览。"],
    cancelled: ["已取消 · 未派发", "plain", "此编号已在本机被占用。取消记录不含已验证的工程身份。"],
    partial: ["部分完成", "warn", "请核对工程目录及返回的目标标识，再决定后续操作。"],
    save_failed: ["保存失败", "bad", "请在原窗口检查现有修改及保存状态；修改可能已在编辑器中生效。"],
    pending_or_unknown: ["已登记 · 结果待查", "warn", "本机尚无可确认的最终结果。请检查原窗口和目标文档。"],
    unknown: ["执行结果未知", "warn", "本次操作可能已经生效。请核对原文档，再决定下一步。"],
    corrupt: ["记录不一致", "bad", "请检查本机记录目录并回到原文档核对。"],
  };
  const structureNames = {
    add_board:"新建逻辑板",add_schematic:"新建原理图",add_pcb:"新建 PCB",
    rename_board:"重命名逻辑板",rename_schematic:"重命名原理图",rename_pcb:"重命名 PCB"
  };
  const operations = {
    ...structureNames,
    create_project_device:"新建工程库器件",
    native_eco_import:"整板 ECO 导入请求",
    eco_designator:"PCB 单件改号",
    eco_pad_net:"PCB 单焊盘改网",
    place_project_device:"放置工程库器件",
    link_project_device:"关联工程库器件",
    connect_pins:"按脚号接线",add_graphics:"批量添加图形",save_pages:"核对并保存多个图页",
    save_active:"保存当前文档",save_reopen:"保存并重开核对",save_close:"保存并关闭",
    branch_wire:'引出导线分支',move_net_marker:"移动网络标记",extend_wire:"延伸导线",add_graphic_line:"添加板面直线",add_graphic_arc:"添加板面圆弧",
    add_wire:"添加导线",rename_wire:"修改网名",remove_wire:"删除导线",add_part:"放置器件",update_part:"调整器件",remove_part:"移除器件",
    add_net_flag:"添加电源标志",remove_net_flag:"移除电源标志",add_net_port:"添加网络端口",remove_net_port:"移除网络端口",add_circle:"添加圆",add_rectangle:"添加矩形",add_polygon:"添加多边形",
    remove_circle:"删除圆",remove_arc:"删除圆弧",remove_rectangle:"删除矩形",remove_polygon:"删除多边形",
    reroute_wire: "重走导线",
    set_no_connect: "设置禁连",
    renumber_parts: "批量修改位号",
    modify_text: "修改丝印文字",
    resize_outline_rect: "调整矩形板框",
    activate_tab: "激活标签",
    open_document: "打开文档",
    set_selection: "选中图元",
    clear_selection: "清空选择",
    fit_selection: "缩放到选中对象",
    fit_all: "缩放到全部",
    fit_region: "缩放到区域",
    move_connected_part: "带线移动器件",
    rename_net: "整网改名",
    adjust_annotations: "调整标注",
    update_graphics: "批量修改图形",
    modify_track: "修改走线",
    modify_via: "修改过孔",
    add_pour_polygon: "添加多边形覆铜",
    move_designator: "移动位号",
    rebuild_pour: "重铺覆铜",
    reorder_pages:"调整图页顺序",add_page: "新增图页", rename_page: "重命名图页", add_text: "添加文字", replace_text: "替换文字",
    remove_text: "删除文字", save_document: "保存文档", add_outline_rect: "添加矩形板框",
    add_outline_polygon: "添加多边形板框", modify_npth_pad: "修改非金属化孔",
    add_npth_pad: "添加非镀通孔焊盘", move_component: "移动器件", add_track: "添加走线",
    add_via: "添加过孔", add_pour_rect: "添加铺铜区域", remove: "删除图元",
    replace_part: "更换器件",
    replace_parts: "批量换料",
    place_component: "放置器件", replace_component: "更换器件", drawing: "修改原理图图形",
  };
  const backups = {
    verified: "SHA-256 校验通过", missing: "备份文件缺失", mismatch: "SHA-256 不匹配",
    unconfirmed: "缺少可核对的摘要", not_applicable: "本次操作不涉及备份",
  };
  const phases = {
    reply_limit:"派发前回执容量检查",readback_limit:"保存后读回容量检查",review:"关联页核对",
    precondition_deadline:'调用前时间检查',readback_deadline:'调用后读回超时',
    before_close:"关闭前核对",close:"关闭",closed_readback:"关闭后核对",reopen:"重开",wait_reopen:"等待就绪",reopen_readback:"重开读回",
    precondition: "执行前检查", mutation: "修改", readback: "读回", document_delta: "文档差异核对",
    before_save: "保存前检查", save: "保存", after_save: "保存后读回", saved_readback: "保存后读回", complete: "完成",
  };
  const localErrors = {
    invalid_plan: "请输入预览返回的完整计划号。",
    no_record: "当前本机状态目录没有这个计划号的回执。",
    plan_consumed: "计划号已被占用。请重新查询回执，核对当前状态。",
    invalid_record: "回执字段缺失或互相矛盾。请核对本机记录目录和原文档。",
    stale_plan: "计划已失效。请重新查询当前回执。",
    expired_plan: "计划已到期或编号中的时间无效。请重新查询当前回执。",
    outcome_unknown: "没有确认本次操作的最终结果。请重新查询原计划号。",
  };
  const valueOf = (map, key, fallback) => Object.hasOwn(map, key) ? map[key] : fallback;
  const stateOf = key => valueOf(states, key, [key || "状态未提供", "plain", "请核对原始回执和目标文档。"]);
  const opName = key => valueOf(operations, key, key || "操作未记录");
  const errText = e => valueOf(localErrors, e?.code, e?.message || "请求未完成，请重新查询。");
  const validPlan = id => /^(?:0|[1-9][0-9]{0,19})-[0-9a-f]{64}$/.test(id) &&
    BigInt(id.slice(0,id.indexOf("-"))) <= 18446744073709551615n;
  // Match the desktop's check_expiry window using whole Unix seconds.
  function cancellationTimeIssue(id) {
    const expires = BigInt(id.slice(0,id.indexOf("-")));
    const now = BigInt(Math.floor(Date.now()/1000));
    if (expires <= now) return "编号中的有效期已过。";
    if (expires > now+600n) return "编号的到期时间超出桌面计划的十分钟有效窗口。请核对计划号。";
    return "";
  }
  const boolText = v => v === true ? "是" : v === false ? "否" : "未记录";
  const when = seconds => {
    if (!Number.isSafeInteger(seconds) || seconds < 0) return "时间未记录";
    const date = new Date(seconds * 1000);
    return Number.isFinite(date.getTime()) ? date.toLocaleString("zh-CN", { hour12: false }) : "时间不可显示";
  };
  function element(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function field(name, placeholder) {
    const label = element("label", "rec-field");
    const input = element("input", "input mono");
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = placeholder;
    label.append(element("span", "label", name), input);
    return { label, input };
  }
  function badge(state) {
    const [label, tone] = stateOf(state);
    return element("span", "rec-status rec-" + tone, label);
  }

  window.renderRecords = (root, ui, initial = {}) => {
    const context = ui.context() || {};
    const frame = element("section", "recordspace");
    root.replaceChildren(frame);
    const live = () => frame.isConnected && root.contains(frame);
    const call = (op, id, args, confirmed = false) => ui.call(op, { id, args }, confirmed);
    function icon(name) {
      const span = element("span", "rec-icon");
      span.setAttribute("aria-hidden", "true");
      const svg = new DOMParser().parseFromString(ui.icon(name), "text/html").querySelector("svg");
      if (svg) span.append(document.importNode(svg, true));
      return span;
    }
    function button(text, cls = "", glyph, handler) {
      const b = element("button", "btn " + cls);
      b.type = "button";
      if (glyph) b.append(icon(glyph));
      b.append(document.createTextNode(text));
      if (handler) b.addEventListener("click", handler);
      return b;
    }
    function symbolButton(label, glyph, handler) {
      const b = button("", "icon", glyph, handler);
      b.title = label;
      b.setAttribute("aria-label", label);
      return b;
    }
    function copyButton(source, label) {
      return symbolButton("复制" + label, "copy", async () => {
        const text = source.textContent;
        try {
          await navigator.clipboard.writeText(text);
          if (live()) ui.notify(label + "已复制。");
        } catch {
          if (!live()) return;
          const range = document.createRange();
          range.selectNodeContents(source);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          ui.notify("请按 Ctrl+C 复制选中的" + label + "。");
        }
      });
    }
    function dataRow(dl, label, value, copy = false) {
      if (value == null || value === "") return;
      const row = element("div", "rec-data-row");
      const dd = element("dd");
      const span = element("span", copy ? "mono" : "", String(value));
      dd.append(span);
      if (copy) dd.append(copyButton(span, label));
      row.append(element("dt", "", label), dd);
      dl.append(row);
    }
    function note(text, tone = "") {
      return element("p", "rec-note " + (tone ? "rec-note-" + tone : ""), text);
    }
    function alertBox(error) {
      const box = note(errText(error), "bad");
      if (error?.code) box.append(element("code", "rec-error-code", String(error.code)));
      return box;
    }

    frame.append(element("h1", "rec-title", "操作记录"),
      element("p", "rec-intro", "按工程浏览本机桌面操作回执，或用完整计划号核对执行与备份状态。"));
    const columns = element("div", "rec-columns");
    frame.append(columns);
    const history = element("section", "panel rec-panel");
    const inspector = element("section", "panel rec-panel");
    columns.append(history, inspector);

    // A plan alone may come from a different project than the active window.
    const initialPlan = typeof initial.plan_id === "string" ? initial.plan_id : "";
    let project = typeof initial.project_id === "string" ? initial.project_id :
      initialPlan ? "" : context.project_id || "";
    let historyVersion = 0, detailVersion = 0;
    let offset = 0, nextOffset = null, currentPlan = "";
    let historyBusy = false;
    const historyHead = element("div", "rec-head");
    const refresh = symbolButton("刷新工程历史", "refresh", () => loadHistory(project, offset));
    historyHead.append(element("h2", "", "工程历史"), refresh);
    const projectLine = element("div", "rec-project");
    const projectInfo = element("div", "rec-project-info");
    const projectName = element("strong");
    const projectId = element("span", "mono");
    projectInfo.append(projectName, projectId);
    const projectEdit = button("输入工程 ID", "rec-text-btn", undefined, () => {
      projectForm.hidden = !projectForm.hidden;
      projectEdit.setAttribute("aria-expanded", String(!projectForm.hidden));
      if (!projectForm.hidden) projectField.input.focus();
    });
    projectLine.append(icon("chip"), projectInfo, projectEdit);
    const projectForm = element("form", "rec-form");
    const projectField = field("工程 ID", "输入完整工程 ID");
    projectField.input.value = project;
    projectField.input.required = true;
    const loadButton = button("查询历史");
    loadButton.type = "submit";
    projectForm.append(projectField.label, loadButton);
    const projectHelp = button("前往选择工程", "rec-text-btn", "arrow", () => ui.go("home"));
    projectForm.addEventListener("submit", e => {
      e.preventDefault();
      const id = projectField.input.value.trim();
      if (!id) {projectField.input.focus();return;}
      loadHistory(id, 0);
    });
    projectForm.hidden = Boolean(project);
    projectEdit.setAttribute("aria-expanded", String(!projectForm.hidden));
    const indexStatus = element("div", "rec-index-status");
    indexStatus.setAttribute("role", "status");
    const indexNotice = element("div");
    const rows = element("div", "rec-list");
    const footer = element("div", "rec-pagination");
    const pageSize = element("select", "select");
    pageSize.setAttribute("aria-label", "每页回执数");
    for (const size of [10, 20, 50]) {
      const opt = element("option", "", size + " 条 / 页");
      opt.value = String(size);
      pageSize.append(opt);
    }
    pageSize.addEventListener("change", () => loadHistory(project, 0));
    const prev = symbolButton("上一页", "back", () => loadHistory(project, Math.max(0, offset - Number(pageSize.value))));
    const next = symbolButton("下一页", "arrow", () => { if (nextOffset !== null) loadHistory(project, nextOffset); });
    const pageText = element("span", "rec-page-count");
    footer.append(pageSize, pageText, prev, next);
    history.append(historyHead, projectLine, projectForm, projectHelp, indexStatus, indexNotice, rows, footer);
    function projectDisplay() {
      projectName.textContent = project ? (project === context.project_id && context.project || "查询工程") : "尚未指定工程";
      projectId.textContent = project;
      projectHelp.hidden = Boolean(project);
      refresh.disabled = !project || historyBusy;
    }
    function highlight() {
      for (const row of rows.children) {
        if (row.tagName === "BUTTON") row.setAttribute("aria-pressed", String(row.dataset.plan === currentPlan));
      }
    }
    function historyRow(item) {
      const b = element("button", "rec-item");
      b.type = "button";
      const id = typeof item.plan_id === "string" ? item.plan_id : "";
      b.dataset.plan = id;
      const glyph = element("span", "rec-item-glyph");
      glyph.append(icon(item.pcb_id ? "chip" : item.page_id ? "file" : "clock"));
      const text = element("span", "rec-item-text");
      text.append(element("strong", "", opName(item.operation)), element("small", "", when(item.time_unix)));
      const meta = element("span", "rec-item-meta");
      meta.append(badge(item.state), element("small", "", item.backup_present === true ? "备份存在 · 待校验" :
        item.backup_present === false ? "未发现备份" : "备份状态未知"));
      b.append(glyph, text, meta, icon("chevron"));
      b.disabled = !validPlan(id);
      b.addEventListener("click", () => {
        plan.input.value = id;
        lookup(id);
        inspectorHeading.focus({preventScroll:true});
        inspector.scrollIntoView({block:"nearest"});
      });
      return b;
    }
    async function loadHistory(id, start) {
      if (!id) return;
      if (id !== project) {
        ++detailVersion;
        currentPlan = "";plan.input.value = "";
        details.setAttribute("aria-busy","false");
        details.replaceChildren(note("已切换查询工程。请选择一条记录，或输入计划号。"));
        detailStatus.textContent = "已清除上一工程的计划详情";
      }
      const ticket = ++historyVersion;
      project = id;offset = start;nextOffset = null;historyBusy = true;
      const limit = Number(pageSize.value);
      projectDisplay();
      projectField.input.value = id;
      prev.disabled = next.disabled = true;
      pageText.textContent = "";
      indexStatus.textContent = "正在读取本机回执…";
      rows.replaceChildren();indexNotice.replaceChildren();footer.hidden = false;
      rows.setAttribute("aria-busy", "true");
      try {
        const reply = await call("read", "operation.history", {project_id:id,offset:start,limit});
        if (!live() || ticket !== historyVersion) return;
        if (reply?.project_id !== id || !Array.isArray(reply.items) || reply.offset !== start ||
          !Number.isSafeInteger(reply.total) || reply.total < 0) throw new Error("历史响应与本次查询不一致。");
        rows.replaceChildren(...reply.items.map(historyRow));highlight();
        nextOffset = Number.isSafeInteger(reply.next_offset) && reply.next_offset > start ? reply.next_offset : null;
        indexStatus.textContent = reply.incomplete ? "当前可列出 " + reply.total + " 条回执" : "共 " + reply.total + " 条回执";
        if (reply.incomplete) indexNotice.append(note("本机索引不完整，可能有记录或备份缺失。请按计划号核对单笔状态。","warn"));
        if (!reply.items.length) rows.append(note(start ? "本页没有记录，请查看上一页。" : "当前工程暂无可列出的本机回执。未提交的预览和仅凭编号取消的计划不会出现在工程历史中。"));
        pageText.textContent = reply.items.length ? (start + 1) + "–" + (start + reply.items.length) + " / " + reply.total : "";
        prev.disabled = start === 0;
        next.disabled = nextOffset === null;
      } catch (e) {
        if (!live() || ticket !== historyVersion) return;
        indexStatus.textContent = "工程历史读取失败";
        indexNotice.replaceChildren(alertBox(e));prev.disabled = start === 0;
      } finally {
        if (live() && ticket === historyVersion) {historyBusy = false;rows.setAttribute("aria-busy","false");projectDisplay();}
      }
    }

    const inspectorHeading = element("h2", "", "计划详情");
    inspectorHeading.tabIndex = -1;
    const plan = field("计划号", "粘贴预览返回的完整计划号");
    plan.input.required = true;
    const lookupForm = element("form", "rec-form rec-lookup");
    const search = button("查询", "primary", "search");
    search.type = "submit";
    lookupForm.append(plan.label, search);
    const details = element("div", "rec-details");
    const detailStatus = element("span", "rec-sr");
    detailStatus.setAttribute("role", "status");
    const cancelNotice = element("div", "rec-cancel-notice");
    cancelNotice.setAttribute("role", "status");
    cancelNotice.hidden = true;
    let cancelling = false;
    function showCancellation(id, message, canLookup = true) {
      cancelNotice.hidden = false;
      const summary = note(message);
      summary.append(document.createTextNode(" "),element("code","mono",id));
      cancelNotice.replaceChildren(summary);
      if (canLookup) cancelNotice.append(button("核对此次取消的计划号","rec-text-btn","search",() => {
        plan.input.value = id;
        return lookup(id);
      }));
    }
    inspector.append(inspectorHeading, lookupForm, cancelNotice, detailStatus, details);
    lookupForm.addEventListener("submit", e => {e.preventDefault();lookup(plan.input.value);});
    plan.input.addEventListener("input", () => {
      ++detailVersion;
      currentPlan = "";highlight();
      details.replaceChildren();detailStatus.textContent = "";details.setAttribute("aria-busy", "false");
    });
    // Only the current user selection can identify a page after reconnecting.
    // Never infer that the companion sheets are also active, saved or restored.
    function pageChoice() {
      const {project,project_id,window_id,document_id,page_id,schematic_id,pcb_id}=ui.context()||{};
      return {project,project_id,window_id,document_id,page_id,schematic_id,pcb_id};
    }
    function currentChoice(check,reply,snapshot) {
      if(!live() || !details.contains(check))return null;
      const {scope,detail,history,directory}=snapshot;
      const now=pageChoice();
      if(plan.input.value!==reply.plan_id || detail!==detailVersion || history!==historyVersion ||
          directory!==ui.documents?.() || Object.keys(scope).some(k=>scope[k]!==now[k])){
        ui.notify('目标、工程历史或计划已变化，请重新选择活动文档并重新查询计划。','error');
        return null;
      }
      return now;
    }
    function repeatCheck(reply,snapshot) {
      const intent=reply.intent;
      const pages=[intent.page_id,...(intent.related_pages??[]).map(p=>p.id)];
      const {scope}=snapshot;
      const eligible=validPlan(reply.plan_id) && pages.length>=2 && pages.length<=12 &&
        new Set(pages).size===pages.length && scope.project && scope.project_id===intent.project_id &&
        /^[a-f0-9]{64}$/.test(scope.window_id) && scope.schematic_id && !scope.pcb_id &&
        (!intent.save_schematic_id || scope.schematic_id===intent.save_schematic_id) &&
        scope.page_id && scope.page_id===scope.document_id && pages.includes(scope.page_id) &&
        (!project || project===scope.project_id);
      details.append(note('请在桌面工程页核实当前窗口、父原理图与活动页。每次仅读取选中的一页，其他页须分别对照。'));
      if(!intent.save_schematic_id)details.append(note('这份早期记录缺少父原理图 ID。只能核对当前各页的归属，原归属缺少证据。','warn'));
      if(!eligible){
        details.append(note('请在编辑器中选中清单内的图页，在中控台刷新目标后重新查询计划号。','warn'));
        return;
      }
      const chosen=scope.page_id===intent.page_id?'原活动页':'关联页 '+pages.indexOf(scope.page_id);
      details.append(note(chosen+' · '+scope.page_id+' · '+
        (intent.window_id===scope.window_id?'原窗口':'重连窗口')+' · 只预填核对参数。'));
      const check=button('带入本页只读对照','rec-text-btn','search',()=>{
        const now=currentChoice(check,reply,snapshot);
        if(!now)return;
        const {project,project_id,window_id,schematic_id,page_id}=now;
        ui.go('tools',{id:'operation.recheck',args:{project,project_id,window_id,
          document_id:page_id,plan_id:reply.plan_id,save_schematic_id:schematic_id}});
      });
      details.append(check);
    }

    // A missing page backup blocks source comparison, not the two independent
    // read-only library checks. The server validates the full record again.
    function libraryCheck(reply,scope){
      const {intent:i,result:r,state,plan_id}=reply;
      const placement=i.operation==='place_project_device';
      const text=(s,max=128)=>typeof s==='string' && !!s.trim() && [...s].length<=max && !/[\x00-\x1f\x7f-\x9f]/.test(s);
      const hash=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
      if(!placement && !['create_project_device','link_project_device'].includes(i.operation))return null;
      if(typeof plan_id!=='string'||!validPlan(plan_id)||i.library_id!=='project'||i.save!==false||!hash(i.revision)||!hash(i.window_id)||
          !text(i.project_id)||!text(i.page_id)||i.pcb_id||!text(scope.project,256)||
          scope.window_id!==i.window_id||scope.project_id!==i.project_id||scope.page_id!==i.page_id||
          scope.document_id!==i.page_id||scope.pcb_id||(project && project!==i.project_id))return null;
      if(state==='pending_or_unknown' && !placement && r===null)return 'parts.creation_status';
      if(!r || !['verified','unknown','rejected'].includes(state)||r.state!==state||r.plan_id!==plan_id||
          r.verified!==(state==='verified')||r.saved!==false||r.before_revision!==i.revision||
          ['operation','project_id','window_id','page_id','library_id'].some(k=>i[k]!==r[k]))return null;
      if(!placement)return 'parts.creation_status';
      if(state==='rejected'||typeof i.creation_plan_id!=='string'||!validPlan(i.creation_plan_id)||
          i.creation_plan_id===plan_id||!text(i.tab_id,512)||
          state==='unknown'&&!['place','readback','complete','transport'].includes(r.phase)||
          !text(r.primitive_id,256)||r.primitive_id.trim()!==r.primitive_id||
          ['creation_plan_id','device_id','symbol_id','footprint_id'].some(k=>!text(i[k])||i[k]!==r[k]))
        return null;
      return 'parts.placement_status';
    }
    function checkDocument(reply,snapshot,structure,documentReady,libraryId) {
      const {intent}=reply, {scope}=snapshot;
      const matches=intent.page_id
        ? !intent.pcb_id && !scope.pcb_id && scope.page_id===intent.page_id
        : !scope.page_id && scope.pcb_id===intent.pcb_id;
      if(!scope.project || scope.project_id!==intent.project_id || !/^[a-f0-9]{64}$/.test(scope.window_id) ||
          (intent.window_id && intent.window_id!==scope.window_id) || !matches ||
          scope.document_id!==(intent.page_id||intent.pcb_id)){
        details.append(note('请在原工程窗口手动激活上方备份对应的图页或 PCB，在桌面工程页刷新目录后重新查询计划号。','warn'));
        return;
      }
      if(documentReady){
        const check=button(structure?'对照备份锚点':'对照当前文档','rec-text-btn','search',()=>{
          const now=currentChoice(check,reply,snapshot);
          if(!now)return;
          const {project,project_id,window_id,document_id}=now;
          ui.go('tools',{id:'operation.recheck',args:{project,project_id,window_id,document_id,plan_id:reply.plan_id}});
        });
        details.append(check);
      }
      if(!libraryId)return;
      if(!documentReady)details.append(note('图页备份与原修订未能同时核实。仅可带入只读复查参数，原回执状态保持不变。','warn'));
      const placing=libraryId==='parts.placement_status';
      const inspect=button(placing?'复查放置实例':'复查自建器件','rec-text-btn','search',()=>{
        const now=currentChoice(inspect,reply,snapshot);
        if(!now||libraryCheck(reply,now)!==libraryId)return;
        const {project,project_id,window_id,page_id}=now;
        ui.go('tools',{id:libraryId,args:{project,project_id,window_id,page_id,plan_id:reply.plan_id}});
      });
      details.append(inspect,note(placing?'只检查原回执登记的实例和引脚，不会再放置一次。':
        '只读核对工程库当前定义和器件关联。不会继续创建或重新写入。'));
    }

    function receipt(reply,snapshot) {
      const intent = reply.intent || {}, result = reply.result || {}, recovery = reply.recovery || {};
      const summary = element("div", "rec-result-head");
      summary.append(element("strong", "", reply.state === "cancelled" ? "取消桌面计划" : opName(intent.operation || result.operation)),badge(reply.state));
      const meta = element("dl", "rec-data");
      dataRow(meta, "计划号", reply.plan_id, true);
      dataRow(meta, reply.state === "cancelled" ? "取消时间" : "登记时间", when(intent.time_unix ?? result.time_unix));
      dataRow(meta, "工程 ID", intent.project_id, true);
      const structure=Object.hasOwn(structureNames,intent.operation);
      dataRow(meta, structure?"备份锚点 · PCB ID":"PCB ID", intent.pcb_id, true);
      dataRow(meta, structure?"备份锚点 · 图页 ID":"图页 ID", intent.page_id, true);
      if(structure && reply.state!=="corrupt"){
        dataRow(meta,"改名前名称",intent.previous_name);
        dataRow(meta,"请求名称",intent.name);
        dataRow(meta,"改名目标 ID",intent.target_id,true);
        if(result.operation===intent.operation && result.state===reply.state) {
          if(!intent.target_id) dataRow(meta,reply.state==="verified"?"新增对象 ID":"待核实对象 ID",result.target_id,true);
          if(reply.state==="verified" && result.verified===true){
            dataRow(meta,"回读名称",result.name);
            dataRow(meta,"操作后活动文档 ID",result.active_document_id,true);
            dataRow(meta,"活动标签已切换",boolText(result.active_tab_changed));
            if(!intent.target_id) dataRow(meta,"新增图页数",result.added_pages);
          }
        }
      }
      dataRow(meta, "目标图页 ID", result.target_page_id, true);
      const replacement = reply.state !== "cancelled" && intent.operation === "replace_part" &&
        result.operation === intent.operation && result.state === reply.state &&
        typeof intent.page_id === "string" && intent.page_id && result.page_id === intent.page_id &&
        !intent.pcb_id && !result.pcb_id;
      if (replacement) {
        dataRow(meta, "换件前图元 ID", result.previous_primitive_id, true);
        dataRow(meta, "源接口返回的图元 ID", result.primitive_id, true);
        dataRow(meta, "源接口已接受换件", boolText(result.source_accepted));
      } else if (intent.operation==="replace_parts" && result.operation===intent.operation &&
          !["cancelled","corrupt"].includes(reply.state) && reply.state===result.state &&
          result.page_id===intent.page_id && result.before_revision===intent.revision &&
          Array.isArray(result.replacement_steps) && result.replacement_steps.length===result.planned_steps) {
        const states={confirmed:"已逐件读回",unknown:"结果未知",rejected:"未通过",not_attempted:"未执行"};
        for(const step of result.replacement_steps){
          const status=Object.hasOwn(states,step.state)?states[step.state]:"待核实";
          dataRow(meta,step.designator+' · '+status,step.previous_primitive_id+' → '+(step.primitive_id??'未确认'),true);
        }
        dataRow(meta,"逐件读回",result.confirmed_steps+" / "+result.planned_steps+"，保存状态请单独核对");
      } else if (reply.state !== "cancelled" && !["replace_part","replace_parts"].includes(result.operation)) {
        dataRow(meta, "图元 ID", result.primitive_id, true);
      }
      if (result.phase) dataRow(meta, "执行阶段", valueOf(phases, result.phase, result.phase));
      if(intent.operation==="place_project_device" && reply.state!=="corrupt"){
        dataRow(meta,"原创建或关联计划",intent.creation_plan_id,true);
        if(intent.previous_placement_plan_id)
          dataRow(meta,"前次放置计划",intent.previous_placement_plan_id,true);
      }
      if(intent.operation==="create_project_device" && result.operation===intent.operation &&
          ["unknown","rejected"].includes(reply.state) && result.state===reply.state){
        const failure=window.libraryCreate?.failure?.(result.failure_step);
        if(failure)dataRow(meta,"中断环节",failure.label);
        if(failure?.warning)dataRow(meta,"核查提示",failure.warning);
      }
      if (typeof intent.save === "boolean") dataRow(meta, "请求保存", boolText(intent.save));
      const grouped=intent.operation==='save_pages';
      const nativeSave=grouped||['save_active','save_close','save_reopen'].includes(intent.operation);
      if (nativeSave) {
        const accepted=result.saved===true && result.host_accepted===true &&
          (!grouped || result.dispatched===true && result.transport_error==null && result.transport_stage==null) &&
          result.operation===intent.operation && result.state===reply.state && result.before_revision===intent.revision &&
          result.scope_id && result.scope_id===intent.scope_id && (intent.page_id||intent.pcb_id)===(result.page_id||result.pcb_id);
        if(grouped) {
          dataRow(meta,'原理图 ID',intent.save_schematic_id,true);
          dataRow(meta,'原窗口标识',intent.window_id,true);
          for(const [i,row] of (intent.related_pages??[]).entries())
            dataRow(meta,'关联页 '+(i+1)+' ID',row.id,true);
          dataRow(meta,'已进入原生保存调用',boolText(result.dispatched));
          dataRow(meta,'原活动页已恢复',boolText(result.active_restored));
        }
        dataRow(meta,'宿主确认保存',accepted?'是':result.saved===false&&result.host_accepted===false?'否':'未核实');
        if (result.phase==='reply_limit' && result.dispatched===false)
          details.append(note('关联页和活动页的预计回执过大，执行前已停止。请在桌面编辑器内核实保存。','warn'));
        if (result.phase==='readback_limit' && result.dispatched===true)
          details.append(note('保存调用后的完整读回超出容量，未能核实全部图页。请逐页检查，勿自动重试。','warn'));
        if (result.phase==='precondition_deadline' && result.dispatched===false)
          details.append(note('核对已用尽本次调用时限，尚未进入保存。请核对图页和活动标签。','warn'));
        if (result.phase==='readback_deadline' && result.dispatched===true)
          details.append(note('原生调用结束后，剩余时间不足以完成逐页读回。请分别核对目标，勿自动重试。','warn'));
        if (result.transport_error) {
          const evidence={
            not_attempted:'本次调用的 CLI 进程未能启动。请核实客户端和目标，原计划号已占用。',
            no_confirmed_reply:'CLI 调用进程已启动，未取得可核对的完整答复。无法判断保存调用是否执行。',
            reply_unbound:'收到调用答复，但随后未能核实窗口或工程身份。答复内容已弃用，保存结果未知。'
          };
          details.append(note(valueOf(evidence,result.transport_stage,
            '桌面链路未完成核验，保存结果未知。')+' 请逐页核对现场，勿自动重试。','warn'));
        }
        if (recovery.missing_save_field)
          details.append(note('回执缺少核验字段 '+recovery.missing_save_field+'，无法确认保存和读回。请保留原记录。','warn'));
        details.append(note('宿主确认与当时的内容读回不能证明磁盘已持久化或云端已同步。'));
      } else if (reply.state !== "cancelled" && reply.result) {
        for (const [key,name] of [["accepted","宿主已接受"],["applied","变更已应用"],["saved",replacement ? "宿主报告保存成功" : "已保存"]])
          if (Object.hasOwn(result,key)) dataRow(meta, name, boolText(result[key]));
      }
      if (intent.project_id && project && intent.project_id !== project)
        details.append(note("该计划的工程 ID 与左侧历史筛选不同。请核对下方工程信息。","warn"));
      if (Array.isArray(result.primitive_ids)) dataRow(meta,"已读回图元",result.primitive_ids.join("、"),true);
      if (reply.state==="verified" && result.verified===true && Number.isSafeInteger(result.verified_pages)) dataRow(meta,"已核对图页数",String(result.verified_pages));
      if (Number.isSafeInteger(result.planned_steps)) dataRow(meta,"已核实步骤",
        (Number.isSafeInteger(result.confirmed_steps)?result.confirmed_steps:"待查")+" / "+result.planned_steps);
      if (typeof result.closed==="boolean") dataRow(meta,"已关闭目标标签",boolText(result.closed));
      if (typeof result.reopened==="boolean") dataRow(meta,"已重新打开",boolText(result.reopened));
      if (typeof result.independent_persistence_verified==="boolean")
        dataRow(meta,"独立持久化证据",boolText(result.independent_persistence_verified));
      if(Array.isArray(intent.previous_order))dataRow(meta,"原图页次序",intent.previous_order.join(" → "),true);
      details.append(summary,meta);
      const targetDoc=intent.page_id||intent.pcb_id;
      const documentReady=reply.backup_verified===true && recovery.revision_matches===true;
      if(intent.project_id && targetDoc && reply.state!=="corrupt"){
        if(grouped){
          if(documentReady)repeatCheck(reply,snapshot);
        }else{
          const libraryId=libraryCheck(reply,snapshot.scope);
          if(documentReady||libraryId)checkDocument(reply,snapshot,structure,documentReady,libraryId);
        }
      }
      if(structure) details.append(note("备份和文档对照只涉及操作前的活动图纸。请另在工程目录核对目标标识、名称与归属。结果不明时不要重复执行。"));
      if (replacement && reply.state === "unknown" && result.source_accepted === true)
        details.append(note("源接口已接受换件请求，最终结果仍未核实。请核对原图页、器件属性和保存状态，勿重复换件。","warn"));
      const backup = element("section", "rec-backup");
      backup.append(element("h3", "", "备份核验"));
      const hashes = element("dl", "rec-data");
      dataRow(hashes, "备份完整性", valueOf(backups,recovery.backup,"未提供核验结果"));
      if (recovery.backup !== "not_applicable") {
        let revision = "无法确认";
        if (recovery.backup === "mismatch") revision = "未核验（备份摘要不匹配）";
        else if (recovery.backup === "verified" && typeof recovery.revision_matches === "boolean")
          revision = recovery.revision_matches ? "匹配" : "不匹配";
        dataRow(hashes,"备份与原修订",revision);
        dataRow(hashes,"登记的 SHA-256",intent.backup_sha256,true);
        dataRow(hashes,"操作前修订号",intent.revision,true);
      }
      backup.append(hashes);
      const caution = recovery.backup === "mismatch" || recovery.backup === "missing" || recovery.revision_matches === false;
      if (caution) backup.append(note("请先核对记录目录与原文档，再使用这份备份。", "warn"));
      details.append(backup,element("h3","rec-advice-title","核对建议"),note(stateOf(reply.state)[2],stateOf(reply.state)[1] === "bad" ? "warn" : ""));
      if (reply.record) {
        const location = element("details", "rec-more");
        location.append(element("summary", "", "本机记录目录"),element("code", "mono", String(reply.record)));
        details.append(location);
      }
    }
    function cancelForm(id, ticket) {
      const section = element("details", "rec-cancel");
      section.append(element("summary","","取消尚未开始的桌面计划"),
        note("取消会在本机永久占用这个编号。预览未登记，无法验证编号归属；已开始的操作不会被撤销。","warn"));
      const form = element("form", "rec-form");
      const verify = field("再次输入完整计划号","需与上方查询的计划号完全一致");
      const cancel = button("取消此计划", "rec-danger-button");
      cancel.type = "submit";cancel.disabled = true;
      let pending = false;
      const stillSelected = () => live() && ticket === detailVersion && plan.input.value === id && verify.input.value === id;
      const inTime = () => {
        const reason = cancellationTimeIssue(id);
        if (reason) {
          cancel.disabled = true;
          section.hidden = true;
          details.append(note(reason,"warn"));
          detailStatus.textContent = reason;
        }
        return !reason;
      };
      verify.input.addEventListener("input", () => {cancel.disabled = pending || !stillSelected() || !inTime();});
      form.append(verify.label,cancel);section.append(form);
      form.addEventListener("submit", async e => {
        e.preventDefault();
        if (pending || !stillSelected() || !inTime()) return;
        if (cancelling) {ui.notify("上一笔取消请求仍在处理中。");return;}
        pending = true;cancel.disabled = true;
        let dispatched = false;
        try {
          const yes = await ui.confirm("确认取消这个桌面计划？",
            "计划号\n" + id + "\n\n确认后，本机将阻止该编号开始执行。无法验证其工程归属，也无法解除本次占用。");
          if (yes !== true || !stillSelected() || !inTime()) return;
          dispatched = true;
          cancelling = true;
          showCancellation(id,"正在等待取消请求的回执。",false);
          const out = await call("write","operation.cancel",{plan_id:id},true);
          if (!live()) return;
          const cancelled = out?.plan_id === id && out.state === "cancelled" &&
            out.scope === "local_desktop_plan_id" && out.project_verified === false;
          showCancellation(id,cancelled ? "本机已确认取消以下计划号。" : "取消结果尚未确认，请核对以下计划号。");
          if (ticket === detailVersion) await lookup(id);
        } catch (error) {
          if (!live()) return;
          if (dispatched) {
            if (error?.notSent === true) {
              showCancellation(id,"此次取消请求未派发。" + errText(error));
              return;
            }
            showCancellation(id,"请核对此次取消请求的本机回执。" + errText(error));
            if (ticket !== detailVersion) return;
            ++detailVersion;
            details.replaceChildren(alertBox(error),note("请重新查询这个编号核对状态。"));
            detailStatus.textContent = "取消结果需核对";
          } else if (ticket === detailVersion) ui.notify(errText(error),"error");
        } finally {
          if (dispatched) cancelling = false;
          pending = false;cancel.disabled = !stillSelected() || Boolean(cancellationTimeIssue(id));
        }
      });
      return section;
    }
    async function lookup(id) {
      const ticket = ++detailVersion;
      const snapshot={detail:ticket,history:historyVersion,scope:pageChoice(),directory:ui.documents?.()};
      currentPlan = validPlan(id) ? id : "";highlight();
      details.replaceChildren();details.setAttribute("aria-busy","false");
      if (!validPlan(id)) {
        detailStatus.textContent = "计划号格式有误";
        details.append(note("请输入完整计划号，保留原有大小写，不要添加空格。","warn"));
        return;
      }
      detailStatus.textContent = "正在查询计划详情";
      details.setAttribute("aria-busy","true");details.append(note("正在核对本机回执及备份…"));
      try {
        const reply = await call("read","operation.status",{plan_id:id});
        if (!live() || ticket !== detailVersion) return;
        if (reply?.plan_id !== id || (reply.result != null && reply.result.plan_id !== id) ||
            typeof reply.state !== "string") throw new Error("回执与查询的计划号不一致。");
        details.replaceChildren();receipt(reply,snapshot);
        detailStatus.textContent = stateOf(reply.state)[0];
      } catch (error) {
        if (!live() || ticket !== detailVersion) return;
        details.replaceChildren();
        if (error?.code === "no_record") {
          details.append(element("strong","rec-not-found","本机未查到回执"),
            note("预览或登记前失效的计划不会生成回执。未查到记录不能证明写入未执行。请核对计划号、本机状态目录和原目标，勿自动重试。"));
          const timeIssue = cancellationTimeIssue(id);
          details.append(timeIssue ? note(timeIssue) : cancelForm(id,ticket));
        } else details.append(alertBox(error));
        detailStatus.textContent = errText(error);
      } finally {
        if (live() && ticket === detailVersion) details.setAttribute("aria-busy","false");
      }
    }
    projectDisplay();
    footer.hidden = !project;
    if (project) loadHistory(project,0);
    else indexStatus.textContent = "选择工程或输入工程 ID，即可读取本机历史。";
    if (initialPlan) {
      plan.input.value = initialPlan;lookup(initialPlan);
    } else details.append(note("选择一条历史记录，或直接输入计划号。"));
  };
})();
