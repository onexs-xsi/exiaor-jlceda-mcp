// JLCEDA extension entry. Loading the script or activating it performs no I/O.
var edaEsbuildExportName = (() => {
  'use strict';

  const title = 'JLCEDA MCP · 本机连接';
  const invalidTarget = '无法核对当前工程或图纸。请确认工程已打开。';
  const changed = '读取目标已变化。';
  const maxReplyBytes = 64 * 1024 * 1024;
  const tooLarge = '本次查询的数据量过大。';
  const pairFailed = '连接失败。请检查本机中控台、配对码和扩展的外部交互权限。';
  const disconnected = '与本机中控台的连接已结束。';
  const unsupported = '当前编辑器不支持这项查询。';
  const tokenPattern = /^[a-f0-9]{32}$/;
  let generation = 0;
  let session;

  // Never display a host exception. It can include the request URL or body.
  class Notice extends Error {
    constructor(message, code = 'plugin_read_failed') {
      super(message);
      this.code = message === tooLarge ? 'plugin_too_large' : code;
    }
  }
  function requireThat(condition, message, code) {
    if (!condition) throw new Notice(message, code);
  }
  function tell(message) {
    const ui = eda.sys_Dialog?.showInformationMessage ? eda.sys_Dialog : eda.sys_MessageBox;
    if (ui?.showInformationMessage) ui.showInformationMessage(message, title);
    else eda.sys_Message?.showToastMessage?.(message);
  }
  function dialog(method, ...args) {
    const ui = eda.sys_Dialog?.[method] ? eda.sys_Dialog : eda.sys_MessageBox;
    requireThat(typeof ui?.[method] === 'function', '当前编辑器缺少对话框接口 ' + method + '。');
    return ui[method](...args);
  }
  function report(error, serial) {
    if (serial === generation) tell(error instanceof Notice ? error.message : pairFailed);
  }

  // The receiver limits UTF-8 bytes. Do not split or truncate a value, or let a
  // lone surrogate turn an otherwise valid page into an unreadable JSON body.
  function text(value, limit = 1024) {
    if (typeof value !== 'string' || value.length > limit) return undefined;
    let bytes = 0;
    for (const ch of value) {
      const cp = ch.codePointAt(0);
      if ((cp < 32 && cp !== 9 && cp !== 10 && cp !== 13)
        || (cp >= 127 && cp <= 159) || (cp >= 0xd800 && cp <= 0xdfff)) return undefined;
      bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
      if (bytes > limit) return undefined;
    }
    return value;
  }
  function identifier(value) {
    requireThat(text(value, 256) && value.trim() === value && !/[\t\n\r]/.test(value),
      '工程、图纸或图元的标识为空、超长或含无效字符，已停止读取。');
    return value;
  }
  function required(value) {
    requireThat(text(value)?.trim(), invalidTarget);
    return value;
  }
  function label(value) {
    const quoted = JSON.stringify(value).replace(/[<>&\u202a-\u202e\u2066-\u2069]/g,
      ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
    // The V3 confirmation dialog is narrow and does not wrap long IDs.
    // Wrap the displayed text only, leaving identity checks and payload untouched.
    return quoted.replace(/(.{28})(?=.)/gu, '$1\n');
  }

  // Pairing and a project-only query never touch document or canvas APIs.
  async function currentProject(expected) {
    const project = await hostRead('dmt_Project', 'getCurrentProjectInfo');
    if (expected) requireThat(project?.uuid === expected.id, changed, 'project_changed');
    return { id: identifier(project?.uuid), name: required(project.friendlyName || project.name) };
  }

  async function current(project, check, allowOther = false) {
    await currentProject(project);
    check();
    const doc = await hostRead('dmt_SelectControl', 'getCurrentDocumentInfo');
    requireThat(doc?.tabId, invalidTarget, 'unknown_document');
    const id = project.id;
    requireThat(!doc.parentProjectUuid || doc.parentProjectUuid === id, changed, 'project_changed');
    check();
    // A library or home tab may be the return point for an explicit target.
    if (allowOther && ![1, 3].includes(doc.documentType)) return { tab: required(doc.tabId), project };
    let item, kind;
    if (doc.documentType === 1) {
      kind = 'schematic';
      item = await hostRead('dmt_Schematic', 'getCurrentSchematicPageInfo');
      if (!doc.parentProjectUuid) {
        const sch = await hostRead('dmt_Schematic', 'getCurrentSchematicInfo');
        requireThat(sch?.parentProjectUuid === id && required(sch.uuid) === item?.parentSchematicUuid, invalidTarget);
      }
    } else {
      requireThat(doc.documentType === 3, invalidTarget, 'unknown_document');
      kind = 'pcb';
      item = await hostRead('dmt_Pcb', 'getCurrentPcbInfo');
      requireThat(item?.parentProjectUuid === id, invalidTarget);
    }
    requireThat(item && identifier(item.uuid) === doc.uuid, invalidTarget);
    return {
      tab: required(doc.tabId),
      project,
      document: { id: doc.uuid, name: required(item.name), kind }
    };
  }

  function footprintName(ref, property) {
    if (typeof ref === 'string') return text(ref);
    if (text(ref?.name)?.trim()) return ref.name;
    // V3.2.212 PCB references can contain only a UUID, with the actual
    // footprint text returned separately in the standard Footprint field.
    if (text(property)?.trim()) return property;
    if (text(ref?.uuid)?.trim()) return text('uuid:' + ref.uuid);
    return text(ref?.name);
  }

  // Unavailable properties are omitted. An observed blank string is still evidence.
  function optional(read) {
    try {
      return read();
    } catch (error) {
      if (error instanceof Notice) throw error;
      return undefined;
    }
  }
  async function available(read) {
    try {
      return await read();
    } catch (error) {
      if (error instanceof Notice) throw error;
      return undefined;
    }
  }

  async function terminals(part, pcb, id) {
    // The schematic pin API supplies numbers. Do not infer a net from a name.
    const api = pcb ? eda.pcb_PrimitiveComponent : eda.sch_PrimitiveComponent;
    let pins = pcb ? optional(() => part.getState_Pads?.()) : undefined;
    if (!Array.isArray(pins)) pins = await available(() => part.getAllPins?.());
    if (!Array.isArray(pins)) pins = await api.getAllPinsByPrimitiveId?.(id);
    if (!Array.isArray(pins)) return undefined;
    const result = [];
    for (const pin of pins) {
      if (pcb && typeof pin.getState_ParentComponentPrimitiveId === 'function'
        && pin.getState_ParentComponentPrimitiveId() !== id) return undefined;
      const raw = pcb ? pin.padNumber ?? pin.getState_PadNumber?.() : pin.getState_PinNumber?.();
      const number = Number.isSafeInteger(raw) ? String(raw) : text(raw);
      // An incomplete list cannot represent all pins of this component.
      if (!number?.trim()) return undefined;
      const net = pcb ? optional(() => text(pin.net ?? pin.getState_Net?.())) : undefined;
      result.push({ number, net });
    }
    return result;
  }

  // A field-specific search tries that field first. Only a matching row needs
  // the remaining display fields. Schematic pin numbers never stand for nets.
  function searchFilter(request) {
    const field = request.field ?? 'all';
    requireThat(['all','id','designator','name','value','footprint','pin','net','kind','layer'].includes(field)
      && text(request.query)?.trim() && (request.exact === undefined || typeof request.exact === 'boolean'),
      unsupported, 'plugin_unsupported');
    const needle = request.query.trim().toLowerCase();
    function matches(value, exact = request.exact) {
      if (value === undefined) return false;
      const actual = String(value).trim().toLowerCase();
      return exact ? actual === needle : actual.includes(needle);
    }
    return { field, matches };
  }

  async function component(part, pcb, id, op, search) {
    let props, attempted = false;
    function properties() {
      if (!attempted) {
        attempted = true;
        props = optional(() => part.getState_OtherProperty?.());
      }
      return props;
    }
    const row = { id };
    function read(field) {
      if (field in row) return row[field];
      switch (field) {
        case 'designator': return row.designator = optional(() => text(part.getState_Designator?.()));
        case 'name': {
          const name = optional(() => text(part.getState_Name?.()));
          return row.name = name === '={Value}' ? read('value') ?? name : name;
        }
        case 'value': {
          const p = properties();
          const raw = optional(() => p?.Value ?? p?.value ?? p?.['值']);
          return row.value = Number.isFinite(raw) ? String(raw) : text(raw);
        }
        case 'footprint': {
          const ref = optional(() => part.getState_Footprint?.());
          return row.footprint = footprintName(ref,
            pcb && typeof ref !== 'string' && !text(ref?.name)?.trim()
              ? optional(() => properties()?.Footprint) : undefined);
        }
      }
    }
    const fields = ['id','designator','name','value','footprint'];
    if (search) {
      const { field, matches } = search;
      const match = fields.some(key => (field === 'all' || field === key) && matches(read(key)));
      const byPin = field === 'all' || field === 'pin';
      const byNet = pcb && (field === 'all' || field === 'net');
      const withPins = (field === 'id' || field === 'designator') && matches(read(field), true);
      if (byPin || byNet || withPins) {
        row.pins = await available(() => terminals(part, pcb, id));
      }
      const hit = pin => (byPin && matches(pin.number)) || (byNet && matches(pin.net));
      if ((field === 'pin' || field === 'net') && row.pins) {
        const selected = row.pins.filter(hit);
        if (!selected.length) return undefined;
        if (selected.length < row.pins.length) row.pin_count = row.pins.length;
        row.pins = selected;
      } else if (!match && !row.pins?.some(hit)) {
        return undefined;
      }
    } else if (op === 'overview' || op === 'nets') {
      row.pins = await available(() => terminals(part, pcb, id));
    }
    read('designator');
    if (op !== 'nets') read('footprint');
    if (['overview','bom','search'].includes(op)) {
      read('name');
      read('value');
    }
    return row;
  }

  function object(item, kind, id, search) {
    const field = search?.field;
    if (field === 'id' && !search.matches(id)) return undefined;
    const raw = ['line', 'arc', 'pour'].includes(kind) ? optional(() => item.getState_Layer?.()) : undefined;
    const layer = Number.isInteger(raw) && raw >= 0 && raw <= 65535 ? raw : undefined;
    if (field === 'layer' && !search.matches(layer)) return undefined;
    const net = optional(() => text(item.getState_Net?.()));
    if (field === 'net' && !search.matches(net)) return undefined;
    if (field === 'all' && ![id, kind, net, layer].some(x => search.matches(x))) return undefined;
    return { kind, id, net, layer };
  }

  function identicalIds(before, after) {
    const seen = new Set(after);
    requireThat(after.length === before.length && seen.size === after.length
      && before.every(id => seen.has(id)), changed);
  }

  // Read the fixed collection only. Never pass a project, page or user-supplied filter.
  async function scan(api, filter, kind, pcb, guard, op, search) {
    if (!api) return undefined;
    const parts = kind === 'part';
    const list = () => available(() => api.getAllPrimitiveId?.(...filter));
    const initial = await list();
    const expected = Array.isArray(initial) ? initial.slice() : undefined;
    if (expected) {
      for (const id of expected) identifier(id);
      requireThat(new Set(expected).size === expected.length, changed);
    }
    const batchSize = parts ? 16 : 128;
    const idOf = item => identifier(item.getState_PrimitiveId());
    let all;
    let unconfirmedEmpty = false;
    if (expected?.length === 0) {
      // An empty ID list can be a placeholder. Cross-check with the very same
      // filters, never with all schematic pages or a generated netlist.
      await guard();
      const probe = await available(() => api.getAll?.(...filter));
      if (Array.isArray(probe)) requireThat(probe.length === 0, changed);
      else if (!parts) return undefined;
      else unconfirmedEmpty = true;
    } else if (!expected || typeof api.get !== 'function') {
      await guard();
      all = await api.getAll?.(...filter);
      if (!Array.isArray(all)) return undefined;
    }
    const ids = expected || all.map(idOf);
    if (all) identicalIds(ids, all.map(idOf));
    const rows = [], observed = [];
    let bytes = 0;
    for (let offset = 0; offset < ids.length; offset += batchSize) {
      await guard();
      const chunk = ids.slice(offset, offset + batchSize);
      let items;
      if (all) {
        items = all.slice(offset, offset + batchSize);
      } else {
        items = await available(() => api.get(chunk.slice()));
        // Some hosts expose only the single-object overload of get().
        if (!Array.isArray(items) && offset === 0) {
          await guard();
          all = await api.getAll?.(...filter);
          if (!Array.isArray(all)) return undefined;
          identicalIds(ids, all.map(idOf));
          items = all.slice(0, batchSize);
        } else {
          if (!Array.isArray(items)) return undefined;
          identicalIds(chunk, items.map(idOf));
        }
      }
      // A host that ignores a schematic symbol filter cannot establish its kind.
      if (filter.length && items.some(item => typeof item.getState_ComponentType === 'function'
        && item.getState_ComponentType() !== kind)) return undefined;
      observed.push(...items.map(idOf));
      const values = (parts
        ? await Promise.all(items.map(item => component(item, pcb, idOf(item), op, search)))
        : items.map(item => object(item, kind, idOf(item), search))).filter(Boolean);
      bytes += new Blob([JSON.stringify(values)]).size - 2;
      requireThat(bytes <= maxReplyBytes, tooLarge);
      rows.push(...values);
    }
    identicalIds(ids, observed);
    return {
      rows, bytes, ids,
      async recheck() {
        if (!expected) return undefined;
        await guard();
        const final = await list();
        if (!Array.isArray(final)) return false;
        identicalIds(expected, final);
        return !unconfirmedEmpty;
      }
    };
  }

  async function readPage(target, request, search, check) {
    const pcb = target.document.kind === 'pcb';
    const op = request.op;
    async function guard() {
      check();
      await currentProject(target.project);
      check();
      const doc = await available(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
      requireThat(doc?.tabId === target.tab && doc.uuid === target.document.id
        && doc.documentType === (pcb ? 3 : 1)
        && (!doc.parentProjectUuid || doc.parentProjectUuid === target.project.id), changed);
      check();
    }
    const field = search?.field;
    const allowParts = field !== 'kind' && field !== 'layer' && (field !== 'net' || pcb);
    const page = { project: target.project, document: target.document, components: [], component_check: 'unverified' };
    let parts;
    if (allowParts) {
      await guard();
      parts = await scan(pcb ? eda.pcb_PrimitiveComponent : eda.sch_PrimitiveComponent,
        pcb ? [] : ['part', false], 'part', pcb, guard, op, search);
      requireThat(parts, unsupported, 'plugin_unsupported');
      page.components = parts.rows;
    }

    if (op !== 'bom' && op !== 'compare'
      && (!search || ['all','id','net','kind','layer'].includes(field))) {
      await readObjects(page, parts, guard, search);
    }
    if (parts && await parts.recheck()) page.component_check = 'stable';
    return page;
  }

  async function readObjects(page, parts, guard, search) {
    const pcb = page.document.kind === 'pcb';
    const groups = pcb ? [
      ['line', () => eda.pcb_PrimitiveLine],
      ['arc', () => eda.pcb_PrimitiveArc],
      ['via', () => eda.pcb_PrimitiveVia],
      ['pour', () => eda.pcb_PrimitivePour]
    ] : [
      ['wire', () => eda.sch_PrimitiveWire],
      ...['netflag', 'netport', 'netlabel'].map(kind => [kind, () => eda.sch_PrimitiveComponent, [kind, false]])
    ];
    const objects = [], unavailable = [], captured = [];
    const occupied = new Set(parts?.ids);
    let bytes = parts?.bytes || 0;
    for (const [kind, source, filter = []] of groups) {
      if (search?.field === 'kind' && !search.matches(kind)) continue;
      if (search?.field === 'layer' && !['line','arc','pour'].includes(kind)) continue;
      await guard();
      const group = await available(() => scan(source(), filter, kind, pcb, guard, 'object', search));
      if (!group || group.ids.some(id => occupied.has(id))) {
        unavailable.push(kind);
        continue;
      }
      bytes += group.bytes;
      requireThat(bytes <= maxReplyBytes, tooLarge);
      for (const id of group.ids) occupied.add(id);
      captured.push([kind, group]);
    }
    for (const [kind, group] of captured) {
      if (await group.recheck() === false) unavailable.push(kind);
      else for (const row of group.rows) objects.push(row);
    }
    if (captured.length || unavailable.length) Object.assign(page, { objects, unavailable });
  }

  // @project-reader

  async function post(base, route, body, failure = disconnected) {
    try {
      requireThat(typeof eda.sys_ClientUrl?.request === 'function',
        '无法连接本机中控台。请检查扩展的外部交互权限及 sys_ClientUrl.request 接口。');
      const url = base + route;
      const response = await eda.sys_ClientUrl.request(url, 'POST', body, {
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        redirect: 'error',
        credentials: 'omit'
      });
      requireThat(response && !response.redirected && response.url === url, failure);
      if (route === '/pair' && response.status === 400) {
        throw new Notice('配对未通过。请核对配对码，并确认中控台和扩展来自同一发布包。');
      }
      requireThat(response.status === 200, failure);
      const data = await response.text();
      requireThat(data.length <= 16384, failure);
      return JSON.parse(data);
    } catch (error) {
      if (error instanceof Notice) throw error;
      throw new Notice(failure);
    }
  }

  async function answer(link, job) {
    requireThat(typeof job?.id === 'string' && tokenPattern.test(job.id), disconnected);
    const budget = job.timeout_ms ?? 120000;
    requireThat(Number.isSafeInteger(budget) && budget >= 0, disconnected);
    const deadline = Date.now() + budget;
    const check = () => {
      requireThat(link === session, disconnected);
      requireThat(Date.now() < deadline, '查询超时。', 'plugin_timeout');
    };
    const header = { token: link.token, id: job.id };
    // Check an in-flight query with the console before leaving a tab. A
    // locally cancelled connection must not disclose a result or switch again.
    async function beforeSwitch() {
      check();
      const grant = await post(link.base, '/continue', JSON.stringify(header));
      requireThat(grant?.ok === true, disconnected);
      check();
    }
    let body, error;
    try {
      check();
      const data = await query(link.project, job.request, check, beforeSwitch);
      check();
      body = JSON.stringify({ ...header, data });
      requireThat(new Blob([body]).size <= maxReplyBytes, tooLarge);
      check();
    } catch (reason) {
      if (reason instanceof Notice && reason.message === disconnected) throw reason;
      error = reason instanceof Notice ? reason.code : 'plugin_read_failed';
      body = JSON.stringify({ ...header, error });
    }
    if (link !== session) return;
    const receipt = await post(link.base, '/reply', body);
    requireThat(receipt?.ok === true, disconnected);
    requireThat(error !== 'project_changed', '当前工程已变化，本机连接已结束。');
  }

  async function listen(link) {
    const body = JSON.stringify({ token: link.token });
    try {
      while (session === link) {
        // The local console holds an idle poll briefly. No EDA call is made
        // until it returns a job, including while awaiting console approval.
        const message = await post(link.base, '/poll', body);
        if (session !== link) break;
        requireThat(message?.ok === true, disconnected);
        if (message.job !== null) await answer(link, message.job);
      }
    } catch (error) {
      if (session !== link) return;
      session = undefined;
      optional(() => link.menu?.cancel());
      tell(error instanceof Notice ? error.message : disconnected);
    }
  }

  function stop(link) {
    if (session === link) {
      session = undefined;
      optional(() => link.menu?.cancel());
      ++generation;
    }
    // Stop locally even if the console has already exited.
    return post(link.base, '/disconnect', JSON.stringify({ token: link.token })).catch(() => {});
  }

  async function prepare(input, serial) {
    if (!input || serial !== generation) return;
    const match = /^([1-9]\d{3,4})-([a-f0-9]{32})$/.exec(String(input).trim());
    requireThat(match && +match[1] >= 1024 && +match[1] <= 65535,
      '请粘贴本机中控台显示的完整一次性配对码。');
    const base = 'http://127.0.0.1:' + match[1];
    const code = match[2];
    const fallback = Date.now() + 300000;
    const result = await post(base, '/pair', JSON.stringify({ prefix: code.slice(0, 16), scope: 'live' }), pairFailed);
    requireThat(result?.proof === code.slice(16), '配对回执不匹配，未读取工程，请核对本机中控台。');
    requireThat(result.scope === 'live', '请更新本机中控台以支持按需查询，然后重新配对。');
    requireThat(result.expires_at === undefined || Number.isSafeInteger(result.expires_at), pairFailed);
    const expires = result.expires_at === undefined ? fallback : Math.min(result.expires_at * 1000, fallback);
    function check() {
      requireThat(serial === generation, '本次配对已取消。');
      requireThat(Date.now() < expires, '配对码已到期，请在本机中控台重新生成。');
    }
    check();
    const project = await currentProject();
    check();
    const prompt = [
      '工程 ' + label(project.name) + ' · ' + label(project.id),
      '允许本机中控台连接此工程？配对只核对工程身份，不读取图纸或切换页面。',
      '在中控台授权后，本机 MCP 客户端可按需查询此工程内任意原理图页和 PCB。跨图纸查询时可能临时切页。',
      '扩展只把查询结果交给本机中控台，不编辑或保存工程。'
    ].join('\n');
    async function connect() {
      check();
      const live = await currentProject(project);
      requireThat(live.name === project.name, '工程名称已变化，请重新核对工程并配对。');
      check();
      const receipt = await post(base, '/connect', JSON.stringify({ code, project }), pairFailed);
      requireThat(receipt?.ok === true && typeof receipt.token === 'string'
        && tokenPattern.test(receipt.token), pairFailed);
      const link = { base, token: receipt.token, project };
      if (serial !== generation) return stop(link);
      session = link;
      bindMenu(link);
      void listen(link);
      tell('已连接本机中控台。请在中控台确认是否允许本机客户端按需查询。可在中控台断开连接。');
    }
    let answered = false;
    dialog('showConfirmationMessage', prompt, title, '允许连接', '取消', ok => {
      if (answered || serial !== generation) return;
      answered = true;
      if (ok === true) return connect().catch(error => report(error, serial));
      tell('已取消连接。需要配对时请在中控台重新生成配对码。');
    });
  }

  // Some editors start a fresh script for each menu click. The private
  // extension bus can ask the original instance to display its own dialog.
  // Never transfer a project, a credential or a URL between instances.
  const menuTopic = 'jlceda_mcp_reader_connection';
  const manageInConsole = '配对不读取图纸或切换页面。已有连接可在中控台查看或断开。';

  function confirmDisconnect(link) {
    return dialog('showConfirmationMessage',
      '确认断开工程 ' + label(link.project.name) + ' · ' + label(link.project.id)
        + '？断开后，本机客户端将无法继续查询此工程。',
      title, '断开连接', '保持连接', ok => {
        if (ok === true && session === link) return stop(link);
      });
  }

  const replyTopic = menuTopic + '_active';

  function bindMenu(link) {
    link.menu = optional(() => eda.sys_MessageBus.subscribe(menuTopic, request => {
      if (session !== link) return;
      if (request === 'connected') eda.sys_MessageBus.publish(replyTopic, true);
      if (request === 'confirmDisconnect') confirmDisconnect(link);
    }));
  }

  // Separate status and action. A late reply to the probe cannot open a
  // second dialog or cancel a newer connection. Do not rely on RPC returns
  // being delivered while the original script is waiting in a long poll.
  async function ownerConnected(bus) {
    let task;
    try {
      return await new Promise(resolve => {
        task = bus.subscribe(replyTopic, active => resolve(active === true));
        setTimeout(() => resolve(false), 650);
        bus.publish(menuTopic, 'connected');
      });
    } catch {
      return false;
    } finally {
      optional(() => task?.cancel());
    }
  }

  async function connectionSettings() {
    const serial = session ? generation : ++generation;
    try {
      if (session) return confirmDisconnect(session);
      const bus = optional(() => eda.sys_MessageBus);
      if (bus?.subscribe && bus?.publish) {
        const active = await ownerConnected(bus);
        if (serial !== generation) return;
        if (active) {
          bus.publish(menuTopic, 'confirmDisconnect');
          return;
        }
      }
      let entered = false;
      dialog('showInputDialog',
        '输入本机中控台「桌面连接」中的配对码', manageInConsole,
        'JLCEDA MCP · 连接设置', 'password', '', {}, input => {
          if (entered) return;
          entered = true;
          return prepare(input, serial).catch(error => report(error, serial));
        }
      );
    } catch (error) {
      report(error, serial);
    }
  }

  function deactivate() {
    if (session) return stop(session);
    ++generation;
  }

  return { activate() {}, deactivate, connectionSettings };
})();
