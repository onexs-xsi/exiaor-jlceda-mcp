// JLCEDA extension entry. Loading the script or activating it performs no I/O.
var edaEsbuildExportName = (() => {
  'use strict';

  const title = 'JLCEDA MCP · 单页只读采集';
  const invalidTarget = '无法核对当前工程和活动图纸。请选择已打开的原理图页或 PCB。';
  const changed = '采集目标已变化。本次未提交，请重新核对工程和图纸。';
  const tooLarge = '当前页超过单次快照范围，未提交截断数据。';
  const unsupported = '此客户端缺少必要的只读接口，请核对 V3 桌面版本和扩展权限。';
  const pairFailed = '配对未通过。请检查中控台、配对码与扩展外部交互权限。';
  const uncertain = '没有收到本机中控台的有效回执。请先核对接收状态，本次不会重试。';
  let generation = 0;

  // Only show our own messages. A host exception may include a request body.
  class Notice extends Error {}
  function requireThat(condition, message) {
    if (!condition) throw new Notice(message);
  }
  function tell(message) {
    const ui = eda.sys_Dialog?.showInformationMessage ? eda.sys_Dialog : eda.sys_MessageBox;
    ui.showInformationMessage(message, title);
  }
  function report(error) {
    tell(error instanceof Notice ? error.message : unsupported);
  }
  function text(value) {
    return typeof value === 'string' ? value : undefined;
  }
  function required(value) {
    requireThat(text(value)?.trim(), invalidTarget);
    return value;
  }
  function label(value) {
    return JSON.stringify(value).replace(/[<>&\u202a-\u202e\u2066-\u2069]/g,
      ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  }

  async function current() {
    const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    const project = await eda.dmt_Project.getCurrentProjectInfo();
    const id = required(project?.uuid);
    requireThat(doc && (!doc.parentProjectUuid || doc.parentProjectUuid === id), invalidTarget);
    let item, kind;
    if (doc.documentType === 1) {
      kind = 'schematic';
      item = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
      if (!doc.parentProjectUuid) {
        const sch = await eda.dmt_Schematic.getCurrentSchematicInfo();
        requireThat(sch?.parentProjectUuid === id && required(sch.uuid) === item?.parentSchematicUuid, invalidTarget);
      }
    } else {
      requireThat(doc.documentType === 3, invalidTarget);
      kind = 'pcb';
      item = await eda.dmt_Pcb.getCurrentPcbInfo();
      requireThat(item?.parentProjectUuid === id, invalidTarget);
    }
    requireThat(item && required(item.uuid) === doc.uuid, invalidTarget);
    return {
      tab: required(doc.tabId),
      project: { id, name: required(project.friendlyName || project.name) },
      document: { id: doc.uuid, name: required(item.name), kind }
    };
  }

  function footprintName(ref) {
    if (typeof ref === 'string') return ref;
    if (text(ref?.name)?.trim()) return ref.name;
    if (text(ref?.uuid)?.trim()) return 'uuid:' + ref.uuid;
    return text(ref?.name);
  }

  async function terminals(part, pcb, id) {
    // The schematic pin API supplies numbers. Do not infer a net from a name.
    const pads = pcb ? part.getState_Pads?.() : undefined;
    let pins;
    if (Array.isArray(pads)) pins = pads;
    else if (typeof part.getAllPins === 'function') pins = await part.getAllPins();
    else if (!pcb) pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId?.(id);
    if (!Array.isArray(pins)) return undefined;
    requireThat(pins.length <= 100000, tooLarge);
    const result = [];
    for (const pin of pins) {
      const raw = pcb ? pin.padNumber ?? pin.getState_PadNumber?.() : pin.getState_PinNumber?.();
      const number = Number.isSafeInteger(raw) ? String(raw) : text(raw);
      // An incomplete list cannot represent all pins of this component.
      if (!number?.trim()) return undefined;
      const net = pcb ? text(pin.net ?? pin.getState_Net?.()) : undefined;
      result.push({ number, net });
    }
    return result;
  }

  async function component(part, pcb) {
    const id = required(part.getState_PrimitiveId());
    const props = part.getState_OtherProperty?.();
    const value = props?.Value ?? props?.value ?? props?.['值'];
    return {
      id,
      designator: text(part.getState_Designator?.()),
      name: text(part.getState_Name?.()),
      value: Number.isFinite(value) ? String(value) : text(value),
      footprint: footprintName(part.getState_Footprint?.()),
      pins: await terminals(part, pcb, id)
    };
  }

  async function capture(target, check) {
    const pcb = target.document.kind === 'pcb';
    const parts = pcb ? await eda.pcb_PrimitiveComponent.getAll()
      : await eda.sch_PrimitiveComponent.getAll('part', false);
    requireThat(Array.isArray(parts), unsupported);
    requireThat(parts.length <= 10000, tooLarge);
    const rows = [], ids = new Set();
    let pins = 0, bytes = 0;
    // Keep only a bounded batch of asynchronous pin reads in flight.
    for (let offset = 0; offset < parts.length; offset += 16) {
      if (offset % 128 === 0) {
        check();
        const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
        requireThat(doc?.tabId === target.tab && doc.uuid === target.document.id, changed);
      }
      const batch = await Promise.all(parts.slice(offset, offset + 16).map(part => component(part, pcb)));
      for (const row of batch) {
        requireThat(!ids.has(row.id), invalidTarget);
        ids.add(row.id);
        pins += row.pins?.length || 0;
        bytes += new Blob([JSON.stringify(row)]).size;
        requireThat(pins <= 100000 && bytes <= 4194304, tooLarge);
        rows.push(row);
      }
    }
    return { protocol: 1, project: target.project, document: target.document, components: rows };
  }

  async function post(url, body, failure) {
    try {
      const response = await eda.sys_ClientUrl.request(url, 'POST', body, {
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        redirect: 'error',
        credentials: 'omit'
      });
      requireThat(response.status === 200 && !response.redirected && response.url === url, failure);
      const data = await response.text();
      requireThat(data.length <= 128, failure);
      return JSON.parse(data);
    } catch {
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
    const expires = Date.now() + 300000;
    function check() {
      requireThat(serial === generation && Date.now() < expires, '本次请求已失效，请重新配对。');
    }
    const result = await post(base + '/pair', JSON.stringify({ prefix: code.slice(0, 16) }), pairFailed);
    requireThat(result?.proof === code.slice(16), pairFailed);
    check();
    const target = await current();
    check();
    const { project, document } = target;
    const scope = document.kind === 'pcb' ? 'PCB' : '原理图页';
    const prompt = [
      '工程 ' + label(project.name) + ' · ' + label(project.id),
      scope + ' ' + label(document.name) + ' · ' + label(document.id),
      '仅读取此页的器件、封装及可用引脚和焊盘网络。提交到本机中控台供检索与评估。',
      '采集期间请勿切换或修改图纸。'
    ].join('\n');
    let answered = false;
    async function submit() {
      check();
      requireThat(JSON.stringify(await current()) === JSON.stringify(target), changed);
      const snapshot = await capture(target, check);
      const body = JSON.stringify({ code, snapshot });
      requireThat(new Blob([body]).size <= 4194304, tooLarge);
      requireThat(JSON.stringify(await current()) === JSON.stringify(target), changed);
      check();
      const receipt = await post(base + '/snapshot', body, uncertain);
      requireThat(receipt?.ok === true, uncertain);
      tell('已提交当前页的 ' + snapshot.components.length + ' 个器件。请前往中控台核对。');
    }
    eda.sys_Dialog.showConfirmationMessage(prompt, title, '读取并提交一次', '取消', ok => {
      if (answered) return;
      answered = true;
      if (ok === true) return submit().catch(report);
    });
  }

  function capturePage() {
    const serial = ++generation;
    try {
      const env = eda.sys_Environment;
      requireThat(env.isClient() && env.isJLCEDAProEdition() && /^v?3\./i.test(env.getEditorCurrentVersion()),
        '请在嘉立创 EDA 专业版 V3 桌面客户端使用此扩展。');
      let entered = false;
      eda.sys_Dialog.showInputDialog(
        '粘贴「桌面连接」中刚生成的配对码', '仅使用你自己的本机中控台显示的配对码。',
        title, 'password', '', {}, input => {
          if (entered) return;
          entered = true;
          return prepare(input, serial).catch(report);
        }
      );
    } catch (error) {
      report(error);
    }
  }

  return { activate() {}, capturePage };
})();
