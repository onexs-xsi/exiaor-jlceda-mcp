(() => {
  "use strict";

  const states = {
    verified: ["执行时已核实", "good", "需要确认现在的图纸时，请重新读取原文档。"],
    rejected: ["变更已拒绝", "plain", "回执记录这次变更被拒绝。仍需修改时，请重新预览。"],
    cancelled: ["已取消 · 未派发", "plain", "此编号已在本机被占用。取消记录不含已验证的工程身份。"],
    partial: ["部分完成", "warn", "请核对工程目录及返回的目标图页编号，再决定后续操作。"],
    save_failed: ["保存失败", "bad", "请在原窗口检查现有修改及保存状态；修改可能已在编辑器中生效。"],
    pending_or_unknown: ["已登记 · 结果待查", "warn", "本机尚无可确认的最终结果。请检查原窗口和目标文档。"],
    unknown: ["执行结果未知", "warn", "本次操作可能已经生效。请核对原文档，再决定下一步。"],
    corrupt: ["记录不一致", "bad", "请检查本机记录目录并回到原文档核对。"],
  };
  const operations = {
    add_page: "新增图页", rename_page: "重命名图页", add_text: "添加文字", replace_text: "替换文字",
    remove_text: "删除文字", save_document: "保存文档", add_outline_rect: "添加矩形板框",
    add_npth_pad: "添加非镀通孔焊盘", move_component: "移动器件", add_track: "添加走线",
    add_via: "添加过孔", add_pour_rect: "添加铺铜区域", remove: "删除图元",
    place_component: "放置器件", replace_component: "更换器件", drawing: "修改原理图图形",
  };
  const backups = {
    verified: "SHA-256 校验通过", missing: "备份文件缺失", mismatch: "SHA-256 不匹配",
    unconfirmed: "缺少可核对的摘要", not_applicable: "本次操作不涉及备份",
  };
  const phases = {
    precondition: "执行前检查", mutation: "修改", readback: "读回", document_delta: "文档差异核对",
    before_save: "保存前检查", save: "保存", saved_readback: "保存后读回", complete: "完成",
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
    inspector.append(inspectorHeading, lookupForm, detailStatus, details);
    lookupForm.addEventListener("submit", e => {e.preventDefault();lookup(plan.input.value);});
    plan.input.addEventListener("input", () => {
      ++detailVersion;
      currentPlan = "";highlight();
      details.replaceChildren();detailStatus.textContent = "";details.setAttribute("aria-busy", "false");
    });
    function receipt(reply) {
      const intent = reply.intent || {}, result = reply.result || {}, recovery = reply.recovery || {};
      const summary = element("div", "rec-result-head");
      summary.append(element("strong", "", reply.state === "cancelled" ? "取消桌面计划" : opName(intent.operation || result.operation)),badge(reply.state));
      const meta = element("dl", "rec-data");
      dataRow(meta, "计划号", reply.plan_id, true);
      dataRow(meta, reply.state === "cancelled" ? "取消时间" : "登记时间", when(intent.time_unix ?? result.time_unix));
      dataRow(meta, "工程 ID", intent.project_id, true);
      dataRow(meta, "PCB ID", intent.pcb_id, true);
      dataRow(meta, "图页 ID", intent.page_id, true);
      dataRow(meta, "目标图页 ID", result.target_page_id, true);
      dataRow(meta, "图元 ID", result.primitive_id, true);
      if (result.phase) dataRow(meta, "执行阶段", valueOf(phases, result.phase, result.phase));
      if (typeof intent.save === "boolean") dataRow(meta, "请求保存", boolText(intent.save));
      if (reply.state !== "cancelled" && reply.result) {
        for (const [key,name] of [["accepted","宿主已接受"],["applied","变更已应用"],["saved","已保存"]])
          if (Object.hasOwn(result,key)) dataRow(meta, name, boolText(result[key]));
      }
      if (intent.project_id && project && intent.project_id !== project)
        details.append(note("该计划的工程 ID 与左侧历史筛选不同。请核对下方工程信息。","warn"));
      details.append(summary,meta);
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
        pending = true;cancel.disabled = true;
        let dispatched = false;
        try {
          const yes = await ui.confirm("确认取消这个桌面计划？",
            "计划号\n" + id + "\n\n确认后，本机将阻止该编号开始执行。无法验证其工程归属，也无法解除本次占用。");
          if (yes !== true || !stillSelected() || !inTime()) return;
          dispatched = true;
          const out = await call("write","operation.cancel",{plan_id:id},true);
          if (!live() || ticket !== detailVersion) return;
          if (out?.plan_id === id && out?.state === "cancelled") ui.notify("计划号已取消，正在核对本机回执。");
          else ui.notify("取消结果尚未确认，正在查询本机回执。","info");
          await lookup(id);
        } catch (error) {
          if (!live() || ticket !== detailVersion) return;
          if (dispatched) {
            ++detailVersion;
            details.replaceChildren(alertBox(error),note("请重新查询这个编号核对状态。"));
            detailStatus.textContent = "取消结果需核对";
          } else ui.notify(errText(error),"error");
        } finally {
          pending = false;cancel.disabled = dispatched || !stillSelected() || Boolean(cancellationTimeIssue(id));
        }
      });
      return section;
    }
    async function lookup(id) {
      const ticket = ++detailVersion;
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
        details.replaceChildren();receipt(reply);
        detailStatus.textContent = stateOf(reply.state)[0];
      } catch (error) {
        if (!live() || ticket !== detailVersion) return;
        details.replaceChildren();
        if (error?.code === "no_record") {
          details.append(element("strong","rec-not-found","本机未查到回执"),
            note("预览不会生成回执。请核对计划号及本机状态目录，仅凭查询结果无法判断其他环境中的执行情况。"));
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
