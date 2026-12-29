// JLCEDA extension entry. Loading the script or activating it performs no I/O.
var edaEsbuildExportName = (() => {
  'use strict';

  const title = 'JLCEDA MCP · 本机连接';
  const invalidTarget = '无法核对当前工程和活动图纸。请选择已打开的原理图页或 PCB。';
  const changed = '读取目标已变化。请重新核对工程和图纸。';
  const tooLarge = '图纸超过单张数据容量，已停止读取。';
  const unsupported = '未能完成本机读取。请检查当前图纸和扩展权限。';
  const pairFailed = '配对未通过。请检查中控台、配对码与扩展外部交互权限。';
  const uncertain = '未能确认本机读取结果。请先查看中控台状态，本次不会重试。';
  const renew = '如需重新读取，请在中控台结束本次配对并重新生成配对码。';
  let generation = 0;

  // Only show our own messages. A host exception may include a request body.
  class Notice extends Error {}
  function requireThat(condition, message) {
    if (!condition) throw new Notice(message);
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
  function report(error, paired = false) {
    const message = error instanceof Notice ? error.message : unsupported;
    tell(message + (paired && message !== uncertain ? renew : ''));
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

  async function current() {
    const doc = await hostRead('dmt_SelectControl', 'getCurrentDocumentInfo');
    const project = await hostRead('dmt_Project', 'getCurrentProjectInfo');
    const id = identifier(project?.uuid);
    requireThat(doc && (!doc.parentProjectUuid || doc.parentProjectUuid === id), invalidTarget);
    let item, kind;
    if (doc.documentType === 1) {
      kind = 'schematic';
      item = await hostRead('dmt_Schematic', 'getCurrentSchematicPageInfo');
      if (!doc.parentProjectUuid) {
        const sch = await hostRead('dmt_Schematic', 'getCurrentSchematicInfo');
        requireThat(sch?.parentProjectUuid === id && required(sch.uuid) === item?.parentSchematicUuid, invalidTarget);
      }
    } else {
      requireThat(doc.documentType === 3, invalidTarget);
      kind = 'pcb';
      item = await hostRead('dmt_Pcb', 'getCurrentPcbInfo');
      requireThat(item?.parentProjectUuid === id, invalidTarget);
    }
    requireThat(item && identifier(item.uuid) === doc.uuid, invalidTarget);
    return {
      tab: required(doc.tabId),
      project: { id, name: required(project.friendlyName || project.name) },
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
    requireThat(pins.length <= 100000, tooLarge);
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

  async function component(part, pcb, id) {
    const props = optional(() => part.getState_OtherProperty?.());
    const raw = optional(() => props?.Value ?? props?.value ?? props?.['值']);
    const value = Number.isFinite(raw) ? String(raw) : text(raw);
    const name = optional(() => text(part.getState_Name?.()));
    return {
      id,
      designator: optional(() => text(part.getState_Designator?.())),
      name: name === '={Value}' && value !== undefined ? value : name,
      value,
      footprint: footprintName(optional(() => part.getState_Footprint?.()),
        pcb ? optional(() => props?.Footprint) : undefined),
      pins: await available(() => terminals(part, pcb, id))
    };
  }

  function object(item, kind, id) {
    const net = optional(() => text(item.getState_Net?.()));
    const raw = ['line', 'arc', 'pour'].includes(kind) ? optional(() => item.getState_Layer?.()) : undefined;
    const layer = Number.isInteger(raw) && raw >= 0 && raw <= 65535 ? raw : undefined;
    return { kind, id, net, layer };
  }

  function identicalIds(before, after) {
    const seen = new Set(after);
    requireThat(after.length === before.length && seen.size === after.length
      && before.every(id => seen.has(id)), changed);
  }

  // Read the fixed collection only. Never pass a project, page or user-supplied filter.
  async function scan(api, filter, kind, pcb, limit, guard) {
    if (!api) return undefined;
    const parts = kind === 'part';
    const list = () => available(() => api.getAllPrimitiveId?.(...filter));
    const initial = await list();
    const expected = Array.isArray(initial) ? initial.slice() : undefined;
    if (expected) {
      requireThat(expected.length <= limit, tooLarge);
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
      requireThat(all.length <= limit, tooLarge);
    }
    const ids = expected || all.map(idOf);
    if (all) identicalIds(ids, all.map(idOf));
    const rows = [];
    let pins = 0, bytes = 0;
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
          requireThat(all.length <= limit, tooLarge);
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
      const values = parts
        ? await Promise.all(items.map(item => component(item, pcb, idOf(item))))
        : items.map(item => object(item, kind, idOf(item)));
      for (const row of values) pins += row.pins?.length || 0;
      bytes += new Blob([JSON.stringify(values)]).size - 2;
      requireThat(pins <= 100000 && bytes <= 4194304, tooLarge);
      rows.push(...values);
    }
    identicalIds(ids, rows.map(row => row.id));
    return {
      rows, bytes,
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

  async function capture(target, check) {
    const pcb = target.document.kind === 'pcb';
    async function guard() {
      check();
      const doc = await available(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
      requireThat(doc?.tabId === target.tab && doc.uuid === target.document.id
        && doc.documentType === (pcb ? 3 : 1)
        && (!doc.parentProjectUuid || doc.parentProjectUuid === target.project.id), changed);
    }
    await guard();
    const parts = await scan(pcb ? eda.pcb_PrimitiveComponent : eda.sch_PrimitiveComponent,
      pcb ? [] : ['part', false], 'part', pcb, 10000, guard);
    requireThat(parts, '无法读取当前' + (pcb ? ' PCB' : '原理图页') + '的器件列表。请检查器件读取接口。');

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
    const occupied = new Set(parts.rows.map(row => row.id));
    let remaining = 50000;
    let bytes = parts.bytes;
    for (const [kind, source, filter = []] of groups) {
      await guard();
      const group = await available(() => scan(source(), filter, kind, pcb, remaining, guard));
      if (!group || group.rows.some(row => occupied.has(row.id))) {
        unavailable.push(kind);
        continue;
      }
      bytes += group.bytes;
      requireThat(bytes <= 4194304, tooLarge);
      for (const row of group.rows) occupied.add(row.id);
      remaining -= group.rows.length;
      captured.push([kind, group]);
    }
    for (const [kind, group] of captured) {
      if (await group.recheck() === false) unavailable.push(kind);
      else for (const row of group.rows) objects.push(row);
    }
    const component_check = await parts.recheck() ? 'stable' : 'unverified';
    return {
      protocol: 1, project: target.project, document: target.document,
      components: parts.rows, component_check, objects, unavailable
    };
  }

  // @project-reader

  async function post(url, body, failure) {
    try {
      requireThat(typeof eda.sys_ClientUrl?.request === 'function',
        '无法连接本机中控台。请检查扩展的外部交互权限及 sys_ClientUrl.request 接口。');
      const response = await eda.sys_ClientUrl.request(url, 'POST', body, {
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        redirect: 'error',
        credentials: 'omit'
      });
      requireThat(response && !response.redirected && response.url === url,
        failure === uncertain ? uncertain : '配对响应地址缺失或发生跳转，请核对本机中控台。');
      if (failure === uncertain && response.status === 400) {
        throw new Notice('中控台拒绝了本次读取，请核对配对时效及扩展是否匹配。');
      }
      requireThat(response.status === 200, failure === uncertain ? uncertain :
        '中控台未接受配对请求，请重新生成一次性配对码。');
      const data = await response.text();
      requireThat(data.length <= 128, failure);
      return JSON.parse(data);
    } catch (error) {
      if (error instanceof Notice) throw error;
      throw new Notice(failure);
    }
  }

  async function prepare(input, serial) {
    if (!input || serial !== generation) return;
    const match = /^([1-9]\d{3,4})-([a-f0-9]{32})$/.exec(String(input).trim());
    requireThat(match && +match[1] >= 1024 && +match[1] <= 65535,
      '请粘贴本机中控台显示的完整一次性配对码。');
    const base = 'http://127.0.0.1:' + match[1];
    const code = match[2];
    const fallback = Date.now() + 300000;
    const result = await post(base + '/pair', JSON.stringify({ prefix: code.slice(0, 16) }), pairFailed);
    requireThat(result?.proof === code.slice(16), '配对回执不匹配，未读取工程，请核对本机中控台。');
    requireThat(result.scope === 'project', '此中控台不支持整工程读取，请更新中控台后重新配对。');
    // The code is consumed even if the user declines the next dialog.
    return review(serial, base, code, result.expires_at, fallback).catch(error => report(error, true));
  }

  async function review(serial, base, code, expiresAt, fallback) {
    requireThat(expiresAt === undefined || Number.isSafeInteger(expiresAt), pairFailed);
    const expires = expiresAt === undefined ? fallback : Math.min(expiresAt * 1000, fallback);
    function check() {
      requireThat(serial === generation, '本次请求已失效。');
      requireThat(Date.now() + 1000 < expires, '配对码已到期或即将到期，已停止读取。');
    }
    check();
    const target = await current();
    check();
    const plan = await planProject(target, check);
    const sheets = plan.documents.filter(d => d.kind === 'schematic').length;
    const prompt = [
      '工程 ' + label(target.project.name) + ' · ' + label(target.project.id),
      '从 ' + label(target.document.name) + ' · ' + label(target.document.id) + ' 开始。',
      '读取整个工程的 ' + sheets + ' 张原理图页、' + (plan.documents.length - sheets) + ' 张 PCB。',
      '包括器件、封装、引脚号、焊盘、导线、网络标识、端口和标签，以及直线、圆弧、过孔和铺铜的标识、可用网络和图层。',
      '将依次打开图纸，最后恢复原活动页，保留新打开的标签。期间请勿切换或修改图纸。',
      '结果仅传给本机中控台。允许后，本机客户端才能查询。扩展不修改或保存工程。'
    ].join('\n');
    let answered = false;
    async function readProject() {
      check();
      const snapshots = await captureProject(target, plan, check);
      requireThat(snapshots.length === plan.documents.length, changed);
      const body = JSON.stringify({ code, snapshots });
      requireThat(new Blob([body]).size <= 64 * 1024 * 1024, '读取结果超过 64 MiB，已停止本次操作。');
      await verifyActive(target, check);
      const receipt = await post(base + '/snapshot', body, uncertain);
      requireThat(receipt?.ok === true, uncertain);
      const notes = [];
      if (snapshots.some(s => s.component_check !== 'stable')) notes.push('部分器件集合未能复核');
      if (snapshots.some(s => s.components.some(row => !row.pins))) notes.push('部分引脚或焊盘信息未知');
      if (snapshots.some(s => s.unavailable.length)) notes.push('部分图元类别不可用');
      const total = key => snapshots.reduce((sum, s) => sum + s[key].length, 0);
      tell('本机已读取 ' + snapshots.length + ' 张图纸的 ' + total('components') + ' 个器件和 '
        + total('objects') + ' 个其他图元。' + (notes.length ? notes.join('，') + '。' : '')
        + '请在中控台核对图纸，并决定是否允许本机客户端查询。');
    }
    dialog('showConfirmationMessage', prompt, title, '在本机读取', '取消', ok => {
      if (answered) return;
      answered = true;
      if (ok === true) return readProject().catch(error => report(error, true));
      tell('已取消，未读取图纸内容。' + renew);
    });
  }

  function connectionSettings() {
    const serial = ++generation;
    try {
      let entered = false;
      dialog('showInputDialog',
        '输入本机中控台「桌面连接」中的配对码', '配对后先核对工程和图纸范围，确认后才读取图纸内容。',
        'JLCEDA MCP · 连接设置', 'password', '', {}, input => {
          if (entered) return;
          entered = true;
          return prepare(input, serial).catch(report);
        }
      );
    } catch (error) {
      report(error);
    }
  }

  return { activate() {}, connectionSettings };
})();
