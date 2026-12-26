(() => {
  'use strict';

  // 文字只用于展示。执行入口、参数结构和操作类型以服务返回为准。
  const titles = {
    'server.info': '本机服务信息', 'editor.info': '编辑器与工程信息',
    'project.documents': '工程文档目录', 'project.page_preview': '预览图页变更',
    'project.page_apply': '应用图页变更', 'schematic.page': '读取原理图页',
    'schematic.netlist': '原理图网表与物料', 'schematic.drc': '原理图规则检查',
    'schematic.export': '导出原理图资料', 'schematic.preview': '预览原理图编辑',
    'schematic.apply': '应用原理图编辑', 'schematic.audit': '审查导线与引脚',
    'schematic.substitution': '核对器件替换', 'schematic.interfaces': '查看跨页接口',
    'operation.status': '查询计划状态', 'operation.history': '本机操作历史',
    'operation.cancel': '取消未执行计划', 'parts.search': '搜索系统器件',
    'parts.inspect': '查看系统器件详情', 'pcb.inspect': '读取当前 PCB',
    'pcb.drc': 'PCB 规则检查', 'pcb.audit': '审查 PCB 几何',
    'pcb.export': '导出 PCB 资料', 'pcb.preview': '预览 PCB 编辑',
    'pcb.apply': '应用 PCB 编辑', 'file.inspect': '查看文件工程',
    'file.records': '查询原语与历史', 'file.review': '审查原理图与物料',
    'file.diff': '比较工程差异', 'file.preview': '预览文字与属性替换',
    'file.apply': '写出替换副本', 'file.create_preview': '预览新建工程',
    'file.create': '新建文件工程', 'file.library': '查看内嵌器件库',
    'file.design_preview': '预览自定义器件工程', 'file.design': '生成自定义器件工程',
    'file.connections': '查看引脚与连接证据', 'file.wiring_preview': '预览导线编辑',
    'file.wiring': '写出导线编辑副本', 'file.board': '查看 PCB 记录',
    'file.export': '导出物料或连接证据', 'file.compare_library': '比较内嵌器件',
    'file.board_preview': '预览 PCB 局部修订', 'file.board_apply': '写出 PCB 修订副本'
  };
  const channels = { cli: '桌面 EDA', file: '文件工程', local: '本机服务' };
  const destinations = {
    'schematic.preview': 'schematic.apply', 'pcb.preview': 'pcb.apply',
    'project.page_preview': 'project.page_apply', 'file.preview': 'file.apply',
    'file.create_preview': 'file.create', 'file.design_preview': 'file.design',
    'file.wiring_preview': 'file.wiring', 'file.board_preview': 'file.board_apply'
  };
  const operations = {
    add_text: '添加文字', replace_text: '修改文字', remove_text: '移除文字',
    add_part: '放置器件', update_part: '调整器件', remove_part: '移除器件',
    replace_part: '替换器件', drawing: '图形操作', save_document: '保存文档',
    add_wire: '添加导线', rename_wire: '修改网络名', remove_wire: '移除导线',
    add_net_port: '添加网络端口', remove_net_port: '移除网络端口',
    add_rectangle: '添加矩形', add_circle: '添加圆', add_polygon: '添加多边形',
    remove_rectangle: '移除矩形', remove_circle: '移除圆', remove_polygon: '移除多边形',
    add_outline_rect: '添加矩形板框', add_npth_pad: '添加非金属化孔',
    move_component: '移动封装', add_track: '添加走线', add_via: '添加过孔',
    add_pour_rect: '添加矩形覆铜', remove: '移除原语', line_width: '修改线宽',
    via_size: '修改过孔尺寸', silk_text: '修改丝印', add_page: '新建图页',
    rename_page: '重命名图页'
  };
  const labels = {
    project: '工程名称', project_id: '工程标识', page_id: '图页标识', pcb_id: 'PCB 标识',
    schematic_id: '原理图标识', path: '工程路径', other_path: '比较工程路径',
    document_id: '文档标识', record_id: '记录标识', record_type: '记录类型',
    view: '视图', offset: '跳过条数', limit: '返回条数', query: '关键词', kind: '类型',
    request: '预览请求', plan_id: '计划标识', save: '同时保存文档', output: '输出文件',
    output_dir: '新输出目录', change: '变更内容', edit: '编辑内容', format: '格式',
    text: '文字', net: '网络名称', id: '标识', name: '名称', device_id: '器件标识',
    rotation: '旋转角度', mirror: '镜像', old_value: '原值', new_value: '新值',
    layer_id: '图层编号', designator: '位号', attribute_key: '属性名'
  };
  const pretty = value => JSON.stringify(value, null, 2);
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const kindLabel = k => Object.hasOwn(operations, k) ? operations[k] + ' · ' + k : k;
  const title = id => Object.hasOwn(titles, id) ? titles[id] : id;

  function el(tag, style, ...children) {
    const node = document.createElement(tag);
    if (style) node.className = style;
    node.append(...children);
    return node;
  }
  function button(text, fn, style = '') {
    const node = el('button', 'btn ' + style, text);
    node.type = 'button';
    node.addEventListener('click', fn);
    return node;
  }
  function select(name, entries, value) {
    const node = el('select', 'select');
    node.setAttribute('aria-label', name);
    for (const [key, label] of entries) node.add(new Option(label, key));
    node.value = value;
    return node;
  }
  function badge(tool) {
    return tool === 'eda_write' ? el('span', 'tag is-write', '写入') : el('span', 'tag is-read', '读取');
  }
  function effect(id, args) {
    if (id === 'pcb.drc') {
      return args?.mode === 'last' ? '只读取上次结果，可能早于当前设计。' :
        '默认运行检查并刷新编辑器结果。选择 last 可查看上一次检查。';
    }
    if (id === 'schematic.drc') return '运行原生检查，不保存原理图。';
    if (!['pcb.apply', 'schematic.apply'].includes(id)) return '';
    const request = args?.request;
    if (!request?.change) return '';
    const change = request.change;
    const note = [kindLabel(change.kind)];
    if (id === 'pcb.apply' && (change.kind === 'add_npth_pad' ||
        (['add_track', 'add_via'].includes(change.kind) && change.net === ''))) {
      note.push('编辑器可能同时创建默认未分配网络及其默认规则选择器。');
    }
    if (id === 'pcb.apply' && change.kind === 'remove' &&
        ['npth_pad', 'copper_line', 'through_via'].includes(change.primitive)) {
      note.push('若移除后空网络不再使用，编辑器可能一并移除未分配网络及其默认规则选择器。');
    }
    if (change.kind === 'replace_part') note.push('换件可能重置属性或影响连接。');
    note.push(request.save ? '将保存整份当前文档，包含其他待保存修改。' : '本次修改保留在编辑器中，不自动保存。');
    return note.join(' ');
  }
  function errorText(error) {
    return (error.code ? error.code + ' · ' : '') + error.message;
  }

  // 去掉纯书写差异，检查数字转为 JS 数值后能否按相同十进制值写回。
  function decimal(text) {
    const [base, exponent = 0] = text.toLowerCase().split('e');
    const [whole, fraction = ''] = base.replace('-', '').split('.');
    const digits = (whole + fraction).replace(/^0+/, '');
    let end = digits.length;
    while (digits[end - 1] === '0') end--;
    const sign = base.startsWith('-') ? '-' : '';
    return !digits ? sign + '0' : sign + digits.slice(0, end) + 'e' + (Number(exponent) - fraction.length + digits.length - end);
  }

  // JSON.parse 会静默覆盖重名字段。先检查合法 JSON，再在每层对象核对解码后的键。
  function parse(text) {
    const value = JSON.parse(text, (_, v) => {
      if (typeof v === 'number' && (!Number.isFinite(v) || (Number.isInteger(v) && !Number.isSafeInteger(v)))) {
        throw new Error('数字超出可精确处理的范围。');
      }
      return v;
    });
    const levels = [];
    for (const [token, key] of text.matchAll(/("(?:\\.|[^"\\])*")\s*:?|[{}]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)) {
      if (token === '{') levels.push(new Set());
      else if (token === '}') levels.pop();
      else if (!key && decimal(token) !== decimal(String(Number(token)))) {
        throw new Error('数字无法按原值写回。');
      } else if (token.endsWith(':')) {
        const name = JSON.parse(key);
        if (levels.at(-1).has(name)) throw new Error('参数名重复 · ' + name);
        levels.at(-1).add(name);
      }
    }
    return value;
  }

  // 仅处理本机生成的 JSON Schema。多选分支和复杂对象保留 JSON 输入。
  function describe(schema) {
    const resolve = (node, depth = 0) => {
      if (depth > 10 || !object(node)) return {};
      const link = node.$ref;
      if (link?.startsWith('#/$defs/')) {
        const key = link.slice(8).replaceAll('~1', '/').replaceAll('~0', '~');
        return { ...resolve(schema.$defs?.[key], depth + 1), ...node };
      }
      const choices = (node.oneOf || node.anyOf || []).filter(v => v.type !== 'null');
      if (choices.length === 1) return { ...node, ...resolve(choices[0], depth + 1) };
      // 带说明的字符串枚举会生成一组 const 分支，例如图页操作和文件视图。
      if (choices.length && choices.every(v => typeof v.const === 'string')) {
        return { ...node, type: 'string', enum: choices.map(v => v.const) };
      }
      return node;
    };
    const kinds = new Set();
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!object(node)) return;
      if (node.properties?.kind && node.required?.includes('kind')) {
        const spec = resolve(node.properties.kind);
        for (const k of spec.enum || [spec.const]) if (typeof k === 'string') kinds.add(k);
      }
      Object.values(node).forEach(visit);
    }
    visit(schema);
    const fields = [];
    function flatten(parent, path) {
      for (const [key, spec] of Object.entries(parent.properties || {})) {
        const info = resolve(spec);
        const required = parent.required?.includes(key) || false;
        const keys = [...path, key];
        if (required && info.properties && path.length < 5) flatten(info, keys);
        else {
          const type = Array.isArray(info.type) ? info.type.find(v => v !== 'null') : info.type;
          const fixed = key === 'kind' ? info.const ?? (info.enum?.length === 1 ? info.enum[0] : undefined) : undefined;
          fields.push({ key, keys, info, required, type, fixed });
        }
      }
    }
    flatten(schema, []);
    return { fields, kinds: [...kinds] };
  }
  function atPath(args, path) {
    return path.reduce((obj, key) => object(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined, args);
  }
  function setPath(args, path, value) {
    let parent = args;
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(parent, key)) {
        if (value === undefined) return;
        Object.defineProperty(parent, key, { value: {}, writable: true, enumerable: true, configurable: true });
      }
      parent = parent[key];
      if (!object(parent)) throw new Error('请在 JSON 中检查 ' + key + ' 的对象结构。');
    }
    if (value === undefined) delete parent[path.at(-1)];
    else Object.defineProperty(parent, path.at(-1), { value, writable: true, enumerable: true, configurable: true });
  }

  function fillTarget(args, keys, target, blanks = false) {
    // 不把一个工程的页面或板号拼进另一个工程的初值。
    if (['project', 'project_id', 'page_id', 'schematic_id', 'pcb_id'].some(
      k => keys.includes(k) && args[k] && target[k] !== args[k])) return 0;
    let count = 0;
    for (const k of keys) {
      if (target[k] && (!Object.hasOwn(args, k) || (blanks && (args[k] == null || args[k] === '')))) {
        args[k] = target[k];
        count++;
      }
    }
    return count;
  }

  function fileChoice(data, key, path, kind) {
    // File-local identifiers, paging, edit parameters and destinations cannot
    // silently move to another project. Retain the other side of a comparison.
    if (data[key] === path) return data;
    const keep = new Set(['path', 'other_path', 'view', 'limit']);
    const next = Object.fromEntries(Object.entries(data).filter(([k]) => keep.has(k)));
    next[key] = path;
    if (kind && data.change?.kind === kind) next.change = { kind };
    return next;
  }

  async function loadDefinition(ui, id, kind, base) {
    if (!kind) {
      const full = base || await ui.call('schema', { id });
      return { full, info: full };
    }
    // A direct link needs one operation. Defer other branches until explicitly selected.
    return { full: base, info: await ui.call('schema', { id, kind }) };
  }

  function prepare(id, kind, full, info, seed, target) {
    if (id !== info.id || (!kind && !full)
        || (full && (id !== full.id || info.tool !== full.tool || info.channel !== full.channel || full.kind))
        || (kind || '') !== (info.kind || '') || !['eda_read', 'eda_write'].includes(info.tool)
        || !Object.hasOwn(channels, info.channel) || !object(info.inputSchema)) {
      throw new Error('工具参数与请求不一致，无法执行。');
    }
    const writing = info.tool === 'eda_write';
    const { fields: active, kinds: available } = describe(info.inputSchema);
    const kinds = !kind ? available : full ? describe(full.inputSchema).kinds : [kind];
    if (id === 'schematic.preview') {
      const save = active.find(f => f.key === 'save' && f.keys.length === 1);
      if (save) {
        save.checkSave = true;
        if (['replace_part', 'save_document'].includes(kind)) save.required = true;
      }
    }
    const args = object(seed) ? parse(pretty(seed)) : {};
    const scopes = { cli: ['project', 'project_id', 'page_id', 'schematic_id', 'pcb_id'], local: ['project_id'], file: ['path'] };
    const contextKeys = scopes[info.channel].filter(k => active.some(f => f.keys.length === 1 && f.key === k));
    fillTarget(args, contextKeys, target);
    const planned = writing && object(args.request) && typeof args.plan_id === 'string';
    for (const f of active) {
      if (!planned && f.fixed !== undefined && f.required && atPath(args, f.keys) === undefined) {
        setPath(args, f.keys, f.fixed);
      }
    }
    return { writing, kinds, active, args, contextKeys, planned };
  }

  function validateArgs(fields, data) {
    for (const f of fields) {
      const value = atPath(data, f.keys);
      if (f.checkSave && ['replace_part', 'save_document'].includes(data.change?.kind) && value !== true) {
        throw new Error('此操作要求将 save 设为“是”。执行时将保存整个图页，包含其他待保存修改。');
      }
      if (f.required && value === undefined) throw new Error('请填写 ' + f.keys.join('.') + '。');
      if (f.fixed !== undefined && value !== undefined && value !== f.fixed) {
        throw new Error('参数 ' + f.keys.join('.') + ' 与聚焦操作不一致。');
      }
    }
  }

  function sameValues(a, b, allowDefaults = false) {
    if (object(a) && object(b)) {
      return (allowDefaults || Object.keys(a).length === Object.keys(b).length)
        && Object.keys(a).every(k => Object.hasOwn(b, k)
          ? sameValues(a[k], b[k], allowDefaults)
          : allowDefaults && a[k] === null);
    }
    if (Array.isArray(a) && Array.isArray(b)) {
      return a.length === b.length && a.every((v, i) => sameValues(v, b[i], allowDefaults));
    }
    return Object.is(a, b);
  }

  function previewTarget(id, writing, result, submitted, current, now) {
    if (writing || !Object.hasOwn(destinations, id) || result?.applied !== false
        || !object(result.request) || !Object.keys(result.request).length
        || typeof result.plan_id !== 'string' || !result.plan_id.trim()
        || !Number.isSafeInteger(result.expires_unix) || result.expires_unix <= now
        || !sameValues(submitted, current)) return null;
    // 预览可补入服务默认值，或省略空的可选项，但不能改动已指定的目标或操作。
    if (!sameValues(submitted, result.request, true)) return null;
    return { id: destinations[id], args: { request: result.request, plan_id: result.plan_id } };
  }

  function formValue(field, text) {
    if (text === '') return undefined;
    const { type, info } = field;
    if (type === 'string' && !info.enum?.length) return text;
    const value = parse(text);
    if (['integer', 'number'].includes(type) &&
        (typeof value !== 'number' || (type === 'integer' && !Number.isInteger(value)))) {
      throw new Error('请检查数值。');
    }
    return value;
  }

  // A receipt lookup uses the submitted plan, never a target from a different tab.
  function resultTarget(id, submitted, result, failed = false) {
    const plan = submitted?.plan_id;
    if (typeof plan !== 'string' || !/^(?:0|[1-9][0-9]{0,19})-[0-9a-f]{64}$/.test(plan) ||
        BigInt(plan.split('-')[0]) > 18446744073709551615n || !object(result)) return null;
    const request = submitted.request;
    const initial = { plan_id: plan };
    const desktop = ['project.page_apply', 'schematic.apply', 'pcb.apply'].includes(id);
    if (failed) {
      if ((!desktop && id !== 'operation.cancel') || result.notSent ||
          !['outcome_unknown', 'save_failed', 'page_partial', 'plan_consumed', 'replacement_rejected',
            'cli_timeout'].includes(result.code)) return null;
      return { view: 'records', initial };
    }
    if (result.plan_id !== plan || result.code) return null;
    if (id === 'operation.cancel') {
      return result.state === 'cancelled' && result.project_verified === false ?
        { view: 'records', initial } : null;
    }
    if (!object(request) || result.verified !== true) return null;
    if (desktop) {
      const key = id === 'pcb.apply' ? 'pcb_id' : 'page_id';
      if (result.state !== 'verified' || !request[key] || request[key] !== result[key] ||
          (result.project_id != null && result.project_id !== request.project_id)) return null;
      if (typeof request.project_id === 'string' && request.project_id.trim()) {
        initial.project_id = request.project_id;
      }
      return { view: 'records', initial };
    }
    if (!['file.create', 'file.design', 'file.apply', 'file.wiring', 'file.board_apply'].includes(id)) return null;
    const path = (id === 'file.design' ? request.project : request)?.output_dir;
    const expectedHash = result.output_sha256;
    if (result.applied !== true || typeof path !== 'string' || !path.trim() || path !== result.output_dir ||
        typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash)) return null;
    return { view: 'files', initial: { path, expectedHash } };
  }

  if (typeof window === 'undefined' && typeof module !== 'undefined') {
    module.exports = { parse, prepare, loadDefinition, fillTarget, fileChoice, effect, validateArgs, sameValues, previewTarget, resultTarget, formValue, setPath };
    return;
  }

  function fieldControl(field, value, id, kind) {
    const { info, type, key, keys, required, fixed } = field;
    const name = keys.join('.');
    const label = el('label', 'tool-field');
    const tip = window.describeField(id, keys, info, kind);
    const caption = el('span', 'label', tip?.label || labels[key] || key);
    if (required) caption.append(el('span', 'asterisk', ' *'));
    if (tip || labels[key] || keys.length > 1) caption.append(el('span', 'mono muted', name));
    label.append(caption);
    let input;
    const values = type === 'boolean' ? [true, false] : info.enum?.filter(v => v !== null);
    const initial = value ?? fixed;
    if (values?.length) {
      const items = values.map(v => [pretty(v), v === true ? '是' : v === false ? '否' : key === 'kind' ? kindLabel(v) : String(v)]);
      input = select(name, [['', required ? '请选择' : '使用默认值'], ...items], initial == null ? '' : pretty(initial));
    } else if (['integer', 'number', 'string'].includes(type)) {
      input = el('input', 'input');
      input.value = initial ?? '';
      input.placeholder = info.default != null ? '默认值 ' + info.default : (type === 'string' ? '请输入' : type === 'integer' ? '整数' : '数值');
    } else {
      input = el('textarea', 'input mono');
      input.rows = 4;
      input.placeholder = type === 'array' ? 'JSON 数组 […]' : 'JSON 值';
      input.value = initial == null ? '' : pretty(initial);
    }
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.disabled = fixed !== undefined;
    input.setAttribute('aria-required', String(required));
    label.append(input);
    const hint = tip?.hint || info.description;
    if (hint) label.append(el('span', 'muted tool-hint', hint));
    return { label, input, value: () => formValue(field, input.value) };
  }

  window.operationLabel = kindLabel;
  window.renderTools = (root, ui, initial = {}) => {
    const host = el('section', 'toolspace');
    const startedConnected = root.isConnected;
    root.replaceChildren(host);
    const live = () => host.parentNode === root && (!startedConnected || root.isConnected);
    const size = 8;
    let query = initial.query || '';
    let channel = Object.hasOwn(channels, initial.channel) ? initial.channel : '';
    let access = '', recent = false, offset = 0, generation = 0, timer;
    const current = rev => live() && generation === rev;
    function icon(name) {
      // 图标来自外壳中的固定白名单，用户内容全部使用文本节点。
      const item = new DOMParser().parseFromString(ui.icon(name), 'text/html').querySelector('svg');
      if (!item) return '';
      item.setAttribute('aria-hidden', 'true');
      return document.importNode(item, true);
    }
    function action(text, symbol, fn, style) {
      const b = button(text, fn, style);
      b.prepend(icon(symbol));
      return b;
    }
    async function copy(value, output, valid) {
      try {
        await navigator.clipboard.writeText(value);
        if (valid()) ui.notify('完整结果已复制到剪贴板。');
      } catch {
        // 切换工具、操作或结果后，不能在新视图中选中上一次请求的内容。
        if (!valid()) return;
        const area = el('textarea', 'input mono tool-clipboard');
        area.readOnly = true;
        area.value = value;
        area.spellcheck = false;
        area.setAttribute('aria-label', '手动复制完整结果');
        output.prepend(area);
        area.addEventListener('blur', () => area.remove(), { once: true });
        area.focus();
        area.select();
        ui.notify('剪贴板不可用，请在文本框中按 Ctrl+A、Ctrl+C 复制完整结果。');
      }
    }
    function list(focus = false) {
      const search = el('input', 'input');
      search.type = 'search';
      search.value = query;
      search.placeholder = '搜索工具、操作或标识，例如「添加导线」';
      search.setAttribute('aria-label', '搜索工具');
      const scope = select('渠道', [['', '全部渠道'], ...Object.entries(channels)], channel);
      const mode = select('读写权限', [['', '全部权限'], ['read', '仅读取'], ['write', '仅写入']], access);
      const filters = el('form', 'tool-filters',
        el('div', 'tool-query', icon('search'), search), scope, mode, el('button', 'btn primary', '搜索'));
      const all = action('全部工具', 'tools', () => setRecent(false));
      const used = action('最近使用', 'clock', () => setRecent(true));
      const totals = el('span', 'muted');
      totals.setAttribute('aria-live', 'polite');
      const body = el('div', 'tool-list');
      const tabs = el('div', 'tool-row', el('div', 'tool-tabs', all, used), totals);
      host.replaceChildren(el('h1', 'tool-title', '工具目录'),
        el('p', 'tool-intro', '按任务搜索或筛选渠道。选择工具查看参数，执行前请核对目标。'),
        filters, el('div', 'panel tool-directory', tabs, body));
      const setRecent = value => {
        recent = value;
        all.setAttribute('aria-pressed', String(!value));
        used.setAttribute('aria-pressed', String(value));
        update(0);
      };
      function update(start, delay = 0) {
        clearTimeout(timer);
        const rev = ++generation;
        query = search.value;
        channel = scope.value;
        access = mode.value;
        offset = start;
        totals.textContent = '正在查找…';
        body.inert = true;
        const load = async () => {
          if (!current(rev)) return;
          // 普通搜索要求非空。每个能力标识均含命名空间分隔符。
          const named = Object.keys(titles).find(id => titles[id] === query.trim());
          const request = { query: named || query.trim() || (recent ? '' : '.'), recent, offset, limit: size };
          if (channel) request.channel = channel;
          if (access) request.access = access;
          try {
            const page = await ui.call('find', request);
            if (!current(rev)) return;
            if (start && !page.items.length) return update(0);
            body.replaceChildren();
            totals.textContent = (recent ? '本次会话 · ' : '') + '共 ' + page.total + ' 项';
            if (recent && page.items.length) {
              body.append(el('p', 'muted tool-recent-note', '只保留工具标识和上次成功的操作类型。按当前选择填入目标，不会重放之前的请求。'));
            }
            if (!page.items.length) {
              const note = recent && !query && !channel && !access
                ? '本次会话还没有成功调用的工具。' : '没有匹配的工具，请更换关键词或筛选条件。';
              body.append(el('div', 'empty', note));
            }
            for (const cap of page.items) {
              const text = el('span', 'tool-name', el('strong', '', title(cap.id)), el('span', 'mono', cap.id));
              if (cap.kind) text.append(el('span', 'tag', kindLabel(cap.kind)));
              const item = button('', () => detail(cap.id, cap.kind), 'tool-item');
              item.append(el('span', 'tool-glyph', icon(cap.channel === 'cli' ? 'chip' : cap.channel === 'file' ? 'file' : 'tools')),
                text,
                el('span', 'muted tool-channel', channels[cap.channel]), badge(cap.tool), icon('chevron'));
              item.title = window.describeTool(cap.id) || cap.summary;
              body.append(item);
            }
            if (page.total > size) {
              const prev = button('上一页', () => update(Math.max(0, offset - size)));
              const next = button('下一页', () => update(page.next_offset));
              prev.disabled = offset === 0;
              next.disabled = page.next_offset == null;
              body.append(el('div', 'tool-pager', prev,
                el('span', 'muted', (1 + Math.floor(offset / size)) + ' / ' + Math.ceil(page.total / size)), next));
            }
          } catch (e) {
            if (!current(rev)) return;
            totals.textContent = '查找失败';
            body.replaceChildren(el('div', 'empty', errorText(e), button('重新查找', () => update(start))));
          } finally {
            if (current(rev)) body.inert = false;
          }
        };
        if (delay) timer = setTimeout(load, delay);
        else load();
      }
      filters.addEventListener('submit', e => { e.preventDefault(); update(0); });
      search.addEventListener('input', e => { if (!e.isComposing) update(0, 220); });
      search.addEventListener('compositionend', () => update(0, 220));
      for (const filter of [scope, mode]) filter.addEventListener('change', () => update(0));
      all.setAttribute('aria-pressed', String(!recent));
      used.setAttribute('aria-pressed', String(recent));
      update(offset);
      if (focus) search.focus();
    }

    async function detail(id, kind = '', seed, base) {
      clearTimeout(timer);
      const rev = ++generation;
      const back = action('工具列表', 'back', () => list(true), 'tool-link');
      const area = el('div', 'tool-detail', el('div', 'empty', '正在读取参数结构…'));
      host.replaceChildren(back, area);
      const valid = () => current(rev);
      try {
        const { full, info } = await loadDefinition(ui, id, kind, base);
        if (!valid()) return;
        const { writing, kinds, active, args, contextKeys, planned } = prepare(id, kind, full, info, seed, ui.context());
        const heading = el('div', 'tool-heading', el('h2', '', title(id)), badge(info.tool),
          el('span', 'muted', channels[info.channel]), el('span', 'mono', id));
        const source = el('details', 'tool-schema', el('summary', '', '参数结构与返回字段'),
          el('p', 'muted', info.description),
          el('div', 'tool-tags', ...(info.returns || []).map(v => el('span', 'tag mono', v))),
          el('pre', 'mono', pretty(info.inputSchema)));
        const explanation = window.describeTool(id) || info.description;
        area.replaceChildren(el('div', 'panel tool-about', heading, el('p', 'muted', explanation), source));

        const panel = el('div', 'panel tool-input');
        const result = el('div', 'panel tool-result');
        const output = el('div', 'tool-output', el('div', 'empty', '手动执行后，结果会显示在这里。'));
        output.setAttribute('aria-live', 'polite');
        const actions = el('div', 'tool-actions');
        function invalidate() {
          if (busy || (!actions.childElementCount && !output.querySelector('.tool-error'))) return;
          actions.replaceChildren();
          output.replaceChildren(el('div', 'empty', '参数已改变。请核对目标后重新执行。'));
        }
        result.append(el('div', 'tool-row', el('h3', '', '执行结果'), actions), output);
        area.append(el('div', 'tool-columns', panel, result));

        const raw = el('textarea', 'input mono tool-json');
        raw.setAttribute('aria-label', '参数 JSON 对象');
        raw.spellcheck = false;
        raw.value = pretty(args);
        const form = el('div', 'tool-form');
        const message = el('div', 'tool-message');
        message.setAttribute('role', 'alert');
        let structured = !planned, dirty = Boolean(seed), busy = false;
        const showForm = button('表单', () => switchMode(true));
        const showJson = button('JSON', () => switchMode(false));
        panel.append(el('div', 'tool-row', el('h3', '', '调用参数'), el('div', 'tool-tabs', showForm, showJson)));
        if (kinds.length) {
          const picker = select('操作类型', [['', '全部操作 · 完整结构'], ...kinds.map(k => [k, kindLabel(k)])], kind);
          panel.append(el('label', 'tool-field', el('span', 'label', '聚焦操作'), picker));
          picker.addEventListener('change', async () => {
            const next = picker.value;
            picker.value = kind;
            if (busy || next === kind) return;
            if (dirty && !await ui.confirm('切换操作', '切换将清空本页参数和结果。继续切换吗？')) return;
            if (valid() && !busy) detail(id, next, undefined, full);
          });
        }
        if (contextKeys.length) {
          panel.append(button('从当前目标填入空项', () => {
            const target = ui.context();
            try {
              const data = readArgs();
              const count = fillTarget(data, contextKeys, target, true);
              if (!count) return ui.notify('没有可填入的空项，请先核对当前目标。');
              replace(data, structured);
              invalidate();
              dirty = true;
              ui.notify('已填入 ' + count + ' 项，请核对目标。');
            } catch (e) { message.textContent = errorText(e); }
          }, 'tool-link'));
        }
        if (info.channel === 'file' && typeof ui.pickFile === 'function') {
          for (const k of ['path', 'other_path']) {
            if (!active.some(f => f.keys.length === 1 && f.key === k)) continue;
            panel.append(action(k === 'path' ? '选择工程文件' : '选择比较文件', 'file', async () => {
              if (busy) return;
              try {
                const original = pretty(readArgs());
                const path = await ui.pickFile();
                if (!valid() || busy || typeof path !== 'string' || !path) return;
                const data = readArgs();
                if (pretty(data) !== original) return ui.notify('参数已改变，请重新选择文件。');
                if (data[k] === path) return;
                const next = fileChoice(data, k, path, kind);
                if (!sameValues(next, { ...data, [k]:path })) {
                  const proceed = await ui.confirm('切换本次调用的工程文件',
                    '将清空文档标识、筛选、分页偏移和变更参数。文件工程页的选择保持不变。');
                  if (!proceed || !valid() || busy || pretty(readArgs()) !== original) return;
                }
                replace(next, structured);
                invalidate();
                dirty = true;
                ui.notify('已更新本次调用的文件路径。请核对后执行。');
              } catch (e) { if (valid()) message.textContent = errorText(e); }
            }, 'tool-link'));
          }
        }
        const drc = ['pcb.drc', 'schematic.drc'].includes(id);
        const run = action(writing ? '核对并写入' : drc ? '执行检查' : '执行读取', 'play', execute, writing ? 'tool-write' : 'primary');
        const runHint = el('span', 'muted', writing ? '写入前将展示完整参数并请求确认。' : '仅在点击执行时调用工具。');
        function updateHint() {
          if (!drc) return;
          let args;
          try { args = readArgs(); } catch { runHint.textContent = '请检查参数后执行。'; return; }
          runHint.textContent = effect(id, args);
          if (id === 'pcb.drc') run.lastChild.textContent = args.mode === 'last' ? '读取上次结果' : '运行并刷新';
        }
        panel.append(form, raw, message, el('div', 'tool-row',
          runHint, run));
        panel.addEventListener('input', e => {
          if (e.target !== raw && !form.contains(e.target)) return;
          invalidate();
          updateHint();
          dirty = true;
          message.textContent = '';
        });

        const edits = new Map();
        function readArgs() {
          const data = parse(raw.value);
          if (!object(data)) throw new Error('请提供 JSON 对象，仅填写 args 内的参数。');
          for (const [field, control] of edits) {
            try { setPath(data, field.keys, control.value()); }
            catch (e) {
              control.input.focus();
              throw new Error(field.keys.join('.') + ' · ' + errorText(e));
            }
          }
          return data;
        }
        function replace(data, useForm) {
          if (useForm) {
            const visible = {};
            const rows = [];
            for (const f of active) {
              const value = atPath(data, f.keys);
              const control = fieldControl(f, value, id, kind);
              if (value !== undefined) {
                if (f.fixed !== undefined && f.fixed !== value) throw new Error('操作类型与聚焦选项不符。');
                setPath(visible, f.keys, control.value());
              } else if (f.fixed !== undefined && f.required) {
                throw new Error('请在 JSON 中补全 ' + f.keys.join('.') + '。');
              }
              control.input.addEventListener('input', () => edits.set(f, control));
              rows.push([f, control.label]);
            }
            // 不把表单无法呈现的参数隐藏在后台。
            if (!sameValues(visible, data)) {
              throw new Error('部分参数无法在表单中呈现，请使用 JSON 模式核对。');
            }
            const required = rows.filter(([f]) => f.required);
            const optional = rows.filter(([f]) => !f.required);
            form.replaceChildren(...required.map(([, label]) => label));
            if (!rows.length) form.append(el('p', 'muted', '此工具无需参数。'));
            if (optional.length) {
              const group = el('details', 'tool-optional', el('summary', '', '可选参数（' + optional.length + '）'),
                ...optional.map(([, label]) => label));
              group.open = !required.length || optional.some(([f]) => atPath(data, f.keys) !== undefined);
              form.append(group);
            }
          }
          raw.value = pretty(data);
          structured = useForm;
          edits.clear();
          form.hidden = !useForm;
          raw.hidden = useForm;
          showForm.setAttribute('aria-pressed', String(useForm));
          showJson.setAttribute('aria-pressed', String(!useForm));
          message.textContent = '';
        }
        function switchMode(useForm) {
          if (structured === useForm) return;
          try { replace(readArgs(), useForm); }
          catch (e) { message.textContent = errorText(e); }
        }
        try { replace(args, structured); }
        catch (e) {
          replace(args, false);
          message.textContent = errorText(e);
        }
        if (planned) message.textContent = '已带入请求与计划标识，请核对后手动执行。';
        updateHint();

        async function execute() {
          if (busy || run.disabled || !valid()) return;
          let data;
          try {
            data = readArgs();
            validateArgs(active, data);
          } catch (e) {
            message.textContent = errorText(e);
            return;
          }
          const payload = { id, args: data };
          function summarize(node, value) {
            // A display failure must not hide the actual response or change its dispatch state.
            try {
              return writing ? window.renderOutcome(node, id, value, data) :
                window.renderResult(node, id, value, ui);
            } catch {
              return false;
            }
          }
          function offerLookup(value, failed = false) {
            const target = resultTarget(id, data, value, failed);
            if (!target) return;
            const files = target.view === 'files';
            const open = button(files ? '查看新工程' : '查看操作回执', () => {
              if (valid() && !busy && open.parentNode === actions) ui.go(target.view, target.initial);
            }, 'primary');
            open.title = files ? '读取输出目录并按写出指纹复核，不会打开桌面编辑器。' :
              '按此次计划编号只读查询本机状态，不会再次派发。';
            actions.append(open);
          }
          const problem = ui.preflight(writing ? 'write' : 'read', payload);
          if (problem) {
            message.textContent = problem + '请求未派发。';
            return;
          }
          busy = true;
          panel.inert = true;
          back.disabled = true;
          actions.inert = true;
          message.textContent = '';
          let sent = false;
          try {
            if (writing) {
              const description = [channels[info.channel] + ' · ' + id, effect(id, data), explanation].filter(Boolean).join('\n') +
                '\n\n请核对本次操作、目标与完整参数。确认后立即提交一次写入请求。\n\n' + pretty(payload);
              const confirmed = await ui.confirm('确认写入 · ' + title(id), description);
              if (confirmed !== true || !valid()) return;
              if (!sameValues(readArgs(), data)) {
                message.textContent = '确认期间参数已改变，未提交写入。';
                return;
              }
            }
            actions.replaceChildren();
            output.replaceChildren(el('div', 'empty', writing ? '已提交写入，正在等待结果…' : '正在读取…'));
            sent = true;
            const {value:response, exact} = await ui.call(writing ? 'write' : 'read', payload, writing, true);
            if (!valid()) return;
            const content = exact ?? pretty(response);
            const rawResult = el('pre', 'mono', content);
            const summary = el('div');
            if (exact !== undefined) {
              output.replaceChildren(el('p', 'muted', '结果包含超出界面精确表示范围的整数。保留原始 JSON，停用概览和自动填参。'), rawResult);
            } else if (summarize(summary, response)) {
              const original = el('details', 'tool-original', el('summary', '', '查看原始 JSON'), rawResult);
              output.replaceChildren(summary, original);
            } else {
              output.replaceChildren(rawResult);
            }
            const copyResult = action('复制完整结果', 'copy', () =>
              copy(content, output, () => valid() && !busy && copyResult.parentNode === actions));
            copyResult.title = '复制完整结果，可能包含本机路径、工程内容和计划标识。';
            actions.append(copyResult);
            if (exact !== undefined) return;
            if (writing) offerLookup(response);
            const transfer = current => previewTarget(id, writing, response, data, current, Date.now() / 1000);
            if (transfer(data)) {
              actions.append(button('带入写入参数', () => {
                try {
                  const next = transfer(readArgs());
                  if (!next) throw new Error('计划已过期或参数已变更，请重新预览。');
                  detail(next.id, kind, next.args);
                } catch (e) { message.textContent = errorText(e); }
              }));
            }
            if (!writing && Number.isSafeInteger(response?.next_offset) && response.next_offset >= 0
                && active.some(f => f.keys.length === 1 && f.key === 'offset')) {
              actions.append(button('带入下一页', () => {
                try {
                  const args = readArgs();
                  if (!sameValues(args, data)) throw new Error('参数已变更，请先重新读取。');
                  replace({ ...data, offset: response.next_offset }, structured);
                  invalidate();
                  dirty = true;
                  ui.notify('已更新偏移量，请手动读取下一页。');
                } catch (e) { message.textContent = errorText(e); }
              }));
            }
          } catch (e) {
            if (valid()) {
              if (e?.notSent) sent = false;
              output.replaceChildren(el('div', 'tool-error', errorText(e)));
              if (writing) {
                const details = el('div');
                if (summarize(details, e)) output.prepend(details);
              }
              if (e?.notSent) output.append(el('p', 'muted', '请求未派发。请检查后重试。'));
              if (writing && sent) {
                output.append(el('p', 'muted', '请先核对目标的实际状态。结果不明时不要重复写入。'));
                offerLookup(e, true);
              }
            }
          } finally {
            busy = false;
            panel.inert = false;
            actions.inert = false;
            back.disabled = false;
            // 每次提交后锁住该页写入口，避免重复提交或盲目重试。
            if (writing && sent) {
              if (id === 'project.page_apply' && ui.context().project_id === data.request?.project_id) {
                ui.disconnect();
                ui.notify('图页操作已提交，请重新读取工程目录核对当前活动页。');
              }
              run.disabled = true;
              for (const node of panel.querySelectorAll('input,select,textarea,button')) node.disabled = true;
              message.textContent = '本页已提交写入。请核对结果，如需新操作请从工具列表重新进入。';
            }
          }
        }
      } catch (e) {
        if (!valid()) return;
        area.replaceChildren(el('div', 'panel empty', errorText(e),
          button(kind ? '查看完整参数' : '重新获取参数', () => detail(id, '', seed))));
      }
    }

    if (initial.id) detail(initial.id, initial.kind, initial.args);
    else list();
  };
})();
