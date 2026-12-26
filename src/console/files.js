(() => {
  "use strict";

  const types = {
    SCH_PAGE: "原理图页", PCB: "电路板", DEVICE: "器件", SYMBOL: "符号",
    FOOTPRINT: "封装", BLOB: "资源", PANEL: "拼板",
  };
  const errors = {
    unsafe_project_path: "请使用本机绝对路径，避开链接、重解析点、特殊文件和上级目录跳转。",
    project_io: "无法读取工程，或读取期间文件发生变化。请核对路径和访问权限后重试。",
    project_entry: "请选择工程唯一的 .eprj3 入口，或包含该入口的目录。",
    project_limit: "工程超过读取上限，最多 8192 个目录项、64 兆字节已识别文件、25 万条日志。",
    project_encoding: "工程入口或已识别的源文件并非有效的 UTF-8 文本。",
    invalid_project_index: "工程入口结构异常，请确认这是目录格式的工程。",
    invalid_project_record: "工程日志中的记录无效，请检查重名字段、记录头和分隔符。",
    invalid_project_document: "文档头缺失或同一文档编号对应了不同类型，请检查源文件。",
    project_read_failed: "读取过程意外结束，请核对文件后重新读取。",
    message_too_large: "路径或请求过长，请检查输入。",
    changed: "翻页期间工程内容已变化。请重新读取，从第一页开始核对。",
    output_changed: "工程指纹与写出时不一致，未设为当前工程。可再次核对写出指纹，或单独选择按普通工程读取。",
  };
  const validHash = value => typeof value === "string" && /^[a-f0-9]{64}$/i.test(value);
  // Use the exact UUID in both tools. Do not trim, normalize or shorten it.
  function pageId(id) {
    return typeof id === "string" && id.length > 0 && id.length <= 512 && id.trim() === id &&
      !/[\p{Cc}\p{Cs}]/u.test(id) && encodeURIComponent(id).replace(/%../g, "_").length <= 512;
  }
  // 仅接受本机绝对路径。目录存在性、重解析点等由文件读取器核对。
  function outputPath(value) {
    if (typeof value !== "string" || /\p{Cc}/u.test(value)) return false;
    const disk = value.startsWith("\\\\?\\") ? value.slice(4) : value;
    const windows = /^[a-z]:[\\/]/i.test(disk);
    if (disk !== value && (!windows || disk.includes("/"))) return false;
    if (!windows && (!/^\/[^/]/.test(disk) || disk.includes("\\"))) return false;
    const parts = (windows ? disk.slice(3) : disk.slice(1)).split(/[\\/]/);
    const device = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]) *(?:\.|$)/i;
    return parts.every(part => part && !/[. ]$|[:*?"<>|]/.test(part) && !(windows && device.test(part)));
  }
  const count = n => Number.isSafeInteger(n) ? n.toLocaleString("zh-CN") : "未提供";
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function row(cls, ...nodes) {
    const div = el("div", cls);
    div.append(...nodes);
    return div;
  }
  function option(label, value) {
    const item = el("option", "", label);
    item.value = value;
    return item;
  }

  // 仅在当前窗口保留一个工程的工作状态。
  let session;
  window.renderFiles = (root, ui, initial = {}) => {
    const current = ui.context().path || "";
    const handoff = initial != null && Object.hasOwn(initial, "expectedHash");
    if (handoff || !session || session.path !== current) {
      session = { path: current, draft: current, result: null, filter: "", limit: 10, expectedHash: "" };
    }
    const state = session;
    const frame = el("section", "filespace");
    const attached = root.isConnected;
    root.replaceChildren(frame);
    const live = () => session === state && frame.parentNode === root && (!attached || root.isConnected);
    let generation = 0, busy = false;

    function icon(name) {
      const svg = new DOMParser().parseFromString(ui.icon(name), "text/html").querySelector("svg");
      const span = el("span", "fs-icon");
      span.setAttribute("aria-hidden", "true");
      if (svg) span.append(document.importNode(svg, true));
      return span;
    }
    function button(text, handler, glyph, style = "") {
      const b = el("button", "btn " + style);
      b.type = "button";
      if (glyph) b.append(icon(glyph));
      if (text) b.append(document.createTextNode(text));
      b.addEventListener("click", handler);
      return b;
    }
    function copy(text, caption) {
      const b = button("", async () => {
        try {
          await navigator.clipboard.writeText(text.textContent);
          if (live()) ui.notify(caption + "已复制。");
        } catch {
          if (!live() || !text.isConnected || !frame.contains(text)) return;
          const selection = window.getSelection();
          if (!selection) return;
          const range = document.createRange();
          range.selectNodeContents(text);
          selection.removeAllRanges();
          selection.addRange(range);
          ui.notify("请按 Ctrl+C 复制已选内容。");
        }
      }, "copy", "icon fs-copy");
      b.title = "复制" + caption;
      b.setAttribute("aria-label", b.title);
      return b;
    }
    function tool(id, args) {
      if (busy || !live()) return;
      ui.go("tools", { id, channel: "file", args });
    }
    function open(id, args = {}) {
      tool(id, state.result ? { path: state.path, ...args } : args);
    }
    // 示例只预填图页及器件参数，不继承当前工程或写出目录。
    function example() {
      tool("file.create_preview", {
        schematic: "示例原理图",
        pages: [{
          title: "输入信号",
          texts: [{ x: 80, y: 200, value: "信号输入" }],
          wires: [{ start: [80, 180], end: [200, 180], net: "INPUT_SIG" }],
        }],
      });
    }
    function deviceExample() {
      tool("file.design_preview", {
        project: { schematic: "接口板", pages: [
          { title: "接口页", wires: [{ start: [320, 180], end: [400, 180], net: "SIG" }] },
          { title: "扩展页" },
        ] },
        page: "接口页", name: "信号对", designator: "J1", value: "TEST-A",
        x: 260, y: 180, body_width: 80, body_height: 40, pin_length: 20,
        additional_instances: [
          { page: "接口页", designator: "J2", value: "TEST-B", x: 460, y: 180 },
          { page: "扩展页", designator: "J3", value: "TEST-A", x: 260, y: 180 },
        ],
        terminals: [
          { number: "01", name: "IN", side: "left", pin_y: 0, pad_x: -50, pad_y: 0, pad_width: 32, pad_height: 45 },
          { number: "02", name: "OUT", side: "right", pin_y: 0, pad_x: 50, pad_y: 0, pad_width: 32, pad_height: 45 },
        ],
      });
    }

    const path = el("input", "input fs-path");
    path.type = "text";
    path.value = state.draft;
    path.spellcheck = false;
    path.autocomplete = "off";
    path.placeholder = "粘贴 .eprj3 入口文件或工程目录的绝对路径";
    path.setAttribute("aria-label", "工程路径");
    const clear = button("", () => { change(""); path.focus(); }, "close", "icon fs-clear");
    clear.title = "清除工程路径";
    clear.setAttribute("aria-label", clear.title);
    const browse = button("选择文件", pick, "folder");
    const read = button("读取工程", () => inspect(), "search", "primary");
    const message = el("div", "fs-message");
    message.setAttribute("role", "status");
    const details = el("div", "fs-details");
    const sample = button("构建示例", example, "play");
    const devices = button("多页器件示例", deviceExample, "chip");
    sample.title = "预填一页原理图的文字和导线参数，填写新目录后手动预览。";
    devices.title = "预填两页、三个器件实例和一条 SIG 导线，填写新目录后手动预览。";
    frame.append(
      row("fs-heading", row("fs-title", el("h1", "", "文件工程"),
        el("p", "", "直接读取本机目录工程，无需启动桌面编辑器。")),
        row("fs-summary-links", sample, devices)),
      row("panel fs-source", row("fs-form", row("fs-location", path, clear), browse, read), message),
      details
    );

    function controls(working) {
      busy = working;
      browse.disabled = working;
      read.disabled = working || !path.value.trim();
      clear.hidden = !path.value;
      sample.disabled = working;
      devices.disabled = working;
      details.inert = working;
      details.setAttribute("aria-busy", String(working));
    }
    function status(text, error = false, verified = false) {
      message.textContent = text;
      message.className = "fs-message" + (error ? " fs-error" : verified ? " fs-verified" : "");
    }
    function reset() {
      state.result = null;
      state.filter = "";
      if (state.path) {
        state.path = "";
        ui.setFile("", null);
      }
    }
    function change(value) {
      ++generation;
      if (value !== state.draft) state.expectedHash = "";
      state.draft = value;
      if (path.value !== value) path.value = value;
      if (value !== state.path) reset();
      status("");
      controls(false);
      render();
    }
    path.addEventListener("input", () => change(path.value));
    path.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing && !read.disabled) inspect();
    });

    async function pick() {
      const ticket = ++generation;
      controls(true);
      try {
        const value = await ui.pickFile();
        if (!live() || ticket !== generation || !value) return;
        change(value);
        await inspect();
      } catch {
        if (live() && ticket === generation) status("选择文件失败，请手动粘贴完整路径。", true);
      } finally {
        if (live() && ticket === generation) controls(false);
      }
    }
    async function inspect(offset = 0, filter = "", limit = state.limit) {
      if (busy || !path.value.trim()) return;
      const ticket = ++generation;
      const target = path.value;
      const expected = state.expectedHash;
      const args = { path: target, view: "documents", offset, limit };
      if (filter) args.doc_type = filter;
      controls(true);
      status(expected ? "正在读取新工程，核对写出时的指纹…" : "正在读取工程索引与文档…");
      try {
        const result = await ui.call("read", { id: "file.inspect", args });
        if (!live() || ticket !== generation) return;
        if (!validHash(result?.project?.sha256) || !Array.isArray(result.items) ||
            result.view !== "documents" || result.offset !== offset ||
            !Number.isSafeInteger(result.total) || result.total < 0 ||
            !result.items.every(item => typeof item?.id === "string" && typeof item.doc_type === "string")) throw new Error();
        if (expected && result.project.sha256.toLowerCase() !== expected) {
          throw { code: "output_changed" };
        }
        if (!expected && offset && state.result?.project.sha256 !== result.project.sha256) {
          throw { code: "changed" };
        }
        Object.assign(state, { path: target, result, filter, limit });
        ui.setFile(target, result);
        status(expected ? "已核对新工程，指纹与写出时一致。" : "", false, Boolean(expected));
      } catch (err) {
        if (!live() || ticket !== generation) return;
        reset();
        status(Object.hasOwn(errors, err?.code) ? errors[err.code] :
          "工程读取未完成，请核对路径与文件状态后重试。", true);
        if (expected && err?.code === "output_changed") {
          message.append(button("放弃写出指纹，按普通工程读取", () => {
            if (!live() || ticket !== generation || path.value !== target || state.expectedHash !== expected) return;
            state.expectedHash = "";
            inspect();
          }));
        } else if (expected) message.append(document.createTextNode(" 重试时将继续核对写出指纹。"));
      } finally {
        if (live() && ticket === generation) {
          controls(false);
          render();
        }
      }
    }

    function summary(project) {
      const digest = el("span", "mono fs-cut", project.sha256);
      const header = row("fs-heading", row("fs-title",
        el("h2", "", project.name), el("p", "", project.entry)),
        row("fs-hash", el("span", "", "工程指纹"), digest, copy(digest, "完整工程指纹")));
      const counts = el("dl", "fs-metrics");
      for (const [label, key] of [["已识别文件", "files"], ["文档总数", "documents"],
        ["有效记录", "effective_records"], ["冲突记录", "conflicts"]]) {
        counts.append(row(key === "conflicts" && project.conflicts ? "fs-alert" : "",
          el("dt", "", label), el("dd", "", count(project[key]))));
      }
      const note = "共读取 " + count(project.log_rows) + " 条日志，忽略 " +
        count(project.ignored_entries) + " 个目录项。";
      const footer = row("fs-summary-links", el("p", "fs-note", note),
        button("查看来源文件", () => open("file.inspect", { view: "files" }), null, "fs-link"),
        button("核对索引声明", () => open("file.inspect", { view: "profile" }), null, "fs-link"));
      return row("panel fs-summary", header, counts, footer);
    }
    function documentRow(doc, index, data, unique) {
      const tr = el("tr");
      const name = el("td");
      name.id = "fs-document-" + index;
      const key = doc.id, source = state.path;
      const id = el("span", "mono fs-cut", key);
      id.title = key;
      name.append(el("strong", "fs-cut", doc.title || "未命名文档"),
        row("fs-id", id, copy(id, "文档标识")));
      const kind = Object.hasOwn(types, doc.doc_type) ? types[doc.doc_type] : doc.doc_type;
      const stateText = doc.deleted === null ? "删除状态待核" : doc.deleted ? "已删除" : "未删除";
      const status = el("td");
      status.append(el("span", doc.deleted === false ? "fs-live" : "muted", stateText));
      if (doc.conflicts) status.append(el("span", "fs-alert", "冲突 " + count(doc.conflicts)));
      const links = row("fs-document-links");
      function action(label, target, args, title) {
        const buttonNode = button(label, () => {
          // Never pair a retained row callback with another page or project.
          if (busy || !live() || !details.contains(tr) || state.result !== data || doc.id !== key ||
              !source || state.path !== source || path.value !== source || ui.context().path !== source) return;
          tool(target, {path:source, document_id:key, ...args});
        }, null, "fs-link");
        buttonNode.setAttribute("aria-describedby", name.id);
        if (title) buttonNode.title = title;
        links.append(buttonNode);
      }
      const history = doc.deleted !== false || doc.conflicts > 0;
      action(history ? "查看历史" : "查看记录", "file.records", {history});
      if (unique && doc.doc_type === "SCH_PAGE" && doc.deleted === false && doc.conflicts === 0 && pageId(key)) {
        action("查看引脚", "file.connections", {view:"pins"}, "带入本页，手动查询引脚位置和接触证据。");
        // A readable sheet may still be outside the copy writer's supported scope.
        if (data.project.conflicts === 0 && data.project.ignored_entries === 0 &&
            Array.isArray(doc.files) && doc.files.length === 1 && typeof doc.files[0] === "string" &&
            /\.esch2$/i.test(doc.files[0])) {
          action("预览接线", "file.wiring_preview", {}, "仅带入本页。请选定导线操作，填写新目录和参数后手动预览。");
        }
      }
      const cell = el("td");
      cell.append(links);
      tr.append(name, el("td", "", kind), el("td", "fs-number", count(doc.effective_records)), status, cell);
      return tr;
    }
    function documents(data) {
      const filter = el("select", "select");
      filter.setAttribute("aria-label", "按文档类型筛选");
      for (const [key, label] of Object.entries({ "": "全部类型", ...types })) {
        filter.append(option(label, key));
      }
      filter.value = state.filter;
      filter.addEventListener("change", () => inspect(0, filter.value));
      const panel = row("panel fs-documents", row("fs-heading",
        el("h2", "", "工程文档"), filter));
      if (!data.items.length) {
        panel.append(el("div", "empty", state.filter ? "当前类型没有文档，请切换筛选条件。" :
          "已读取入口，未找到来源文档。"));
        return panel;
      }
      const table = el("table");
      const header = el("thead");
      const head = el("tr");
      header.append(head);
      for (const label of ["文档名称与标识", "类型", "有效记录", "状态", "操作"]) {
        const cell = el("th", "", label);
        cell.scope = "col";
        head.append(cell);
      }
      const body = el("tbody");
      table.append(header, body);
      const counts = new Map();
      for (const {id} of data.items) counts.set(id, (counts.get(id) || 0) + 1);
      for (const [i,item] of data.items.entries()) body.append(documentRow(item, i, data, counts.get(item.id) === 1));
      const previous = button("上一页", () => inspect(Math.max(data.offset - state.limit, 0), state.filter));
      const next = button("下一页", () => inspect(data.next_offset, state.filter));
      previous.disabled = data.offset === 0;
      next.disabled = data.next_offset == null;
      const range = count(data.offset + 1) + "–" + count(data.offset + data.items.length) +
        " 条，共 " + count(data.total) + " 条";
      const size = el("select", "select");
      size.setAttribute("aria-label", "每页显示条数");
      for (const n of [10, 20, 50]) size.append(option("每页 " + n + " 条", String(n)));
      size.value = String(state.limit);
      size.addEventListener("change", () => inspect(0, state.filter, Number(size.value)));
      panel.append(table, row("fs-pager", el("span", "muted", range), size, previous, next));
      return panel;
    }
    function actions() {
      const panel = row("panel fs-actions", el("h2", "", "常用工具"),
        el("p", "fs-note", "已填入当前路径，请在工具页核对参数。"));
      for (const [label, id, args] of [
        ["查看物料明细", "file.review", { view: "materials" }],
        ["检查引脚连接", "file.connections"],
        ["查看内嵌器件库", "file.library"],
        ["查看电路板", "file.board"],
        ["对比两份工程", "file.diff"],
        ["预览文字替换", "file.preview"],
      ]) {
        const b = button(label, () => open(id, args), null, "fs-action");
        b.append(icon("chevron"));
        panel.append(b);
      }
      panel.append(button("全部文件工具", () => ui.go("tools", { channel: "file" }), "tools", "fs-more"));
      return panel;
    }
    function render() {
      if (!state.result) {
        details.replaceChildren(row("panel fs-start",
          row("fs-intro", icon("folder"), row("fs-title", el("h2", "", "读取已有工程"),
            el("p", "", "选择本机 .eprj3 文件，或粘贴只含一个入口文件的工程目录路径后按回车。读取不会修改源工程。"))),
          row("fs-intro", icon("file"), row("fs-title", el("h2", "", "从示例开始"),
            el("p", "", "“构建示例”含单页文字和导线。“多页器件示例”在两页放置三个实例，SIG 连接 J1 与 J2。两者只填参数，填写新目录后可手动预览。")))));
        return;
      }
      details.replaceChildren(summary(state.result.project),
        row("fs-grid", documents(state.result), actions()));
    }
    if (handoff) {
      // 即使路径相同，也先解除旧选择。只有显式带入的写出目录和指纹可触发一次读取。
      reset();
      const target = Object.hasOwn(initial, "path") ? initial.path : "";
      const hash = initial.expectedHash;
      change(outputPath(target) ? target : "");
      if (!path.value || path.value !== target || !validHash(hash)) {
        status("新工程的输出路径或指纹无效，未读取工程。请核对写出结果。", true);
        return;
      }
      state.expectedHash = hash.toLowerCase();
      inspect();
    } else if (typeof initial?.path === "string" && initial.path !== state.draft) {
      change(initial.path);
    } else {
      controls(false);
      render();
      if (state.expectedHash && !state.result) status("待核对写出指纹，点击读取工程后继续。");
    }
  };
})();
