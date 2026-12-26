(() => {
  'use strict';

  // Only shape an existing reply for the result table. A missing or inconsistent
  // receipt falls back to the original JSON, never to an inferred success.
  const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const show = s => /^data:/i.test(s.trimStart()) ? '数据内容已省略' : s.length > 120 ? s.slice(0,119) + '…' : s;
  const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  const absolute = s => text(s) && /^(?:\/(?!\/)|(?:\\\\\?\\)?[A-Za-z]:[\\/])/.test(s);
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const integer = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
  // Existing LINE geometry can be fractional. New wires and placements use integer coordinates.
  const point = p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n)
    && n >= -2147483648 && n <= 2147483647 && Math.round(n * 1000) / 1000 === n);
  const xy = p => '(' + p.join(', ') + ')';
  const equalPoint = (a, b) => point(a) && point(b) && a[0] === b[0] && a[1] === b[1];
  const label = s => text(s) && s === s.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(s);
  const keys = (v, names) => obj(v) && Object.keys(v).every(k => names.includes(k));
  const basename = path => path.split(/[\\/]/).filter(Boolean).at(-1);
  function unique(set, s) {
    if (!text(s) || set.has(s)) return false;
    set.add(s);
    return true;
  }

  // The user may omit serde defaults. A server preview must echo them explicitly.
  function normalize(r) {
    if (!keys(r,['project','page','name','designator','value','x','y','rotation','mirror','body_width','body_height',
        'pin_length','terminals','additional_instances']) || !keys(r.project,['output_dir','schematic','pages'])
        || !Array.isArray(r.project.pages) || !r.project.pages.every(p => keys(p,['title','texts','wires']))) return null;
    const extra = Object.hasOwn(r,'additional_instances') ? r.additional_instances : [];
    if (!Array.isArray(extra) || !extra.every(a => keys(a,['page','designator','value','x','y','rotation','mirror']))) return null;
    const pages = r.project.pages.map(p => ({ texts: [], wires: [], ...p }));
    const defaults = { rotation: 0, mirror: false };
    return { ...defaults, ...r, additional_instances: extra.map(a => ({ ...defaults, ...a })),
      project: { ...r.project, pages } };
  }
  function same(a, b) {
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v,i) => same(v,b[i]));
    if (!obj(a)) return a === b;
    return obj(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(k => Object.hasOwn(b,k) && same(a[k],b[k]));
  }

  function firstPinMatches(r, t) {
    let x = t.pin_x, y = t.pin_y;
    switch (r.rotation) {
      case 90: [x,y] = [-y,x]; break;
      case 180: [x,y] = [-x,-y]; break;
      case 270: [x,y] = [y,-x]; break;
    }
    return t.page_x === r.x + (r.mirror ? -x : x) && t.page_y === r.y + y;
  }

  function placements(v, r) {
    if (!r || !label(r.name) || !text(r.project.schematic)
        || v.entry !== basename(r.project.output_dir) + '.eprj3' || !Array.isArray(r.additional_instances)
        || !Array.isArray(v.instances) || v.instances.length !== 1 + r.additional_instances.length
        || !Array.isArray(v.pages) || !v.pages.length || v.pages.length !== r.project.pages.length
        || v.units?.sheet !== '10 mil' || v.units.symbol !== '10 mil' || v.units.footprint !== 'mil'
        || v.units.rotation !== 'deg'
        || !Array.isArray(v.terminals) || !v.terminals.length || !Array.isArray(r.terminals)
        || v.terminals.length !== r.terminals.length || !integer(r.body_width) || r.body_width <= 0
        || r.body_width % 2 || !integer(r.body_height) || r.body_height <= 0 || r.body_height % 2
        || !integer(r.pin_length) || r.pin_length <= 0 || v.terminals.length > 1024) return null;
    const reach = r.body_width / 2 + r.pin_length, half = r.body_height / 2;
    if (!integer(reach)) return null;
    const ids = new Set(), sheets = new Map(), names = new Set(), centers = new Set(), rows = [];
    const fresh = s => unique(ids, s);
    if (![v.board_id, v.schematic_id, v.device_id, v.symbol_id, v.footprint_id].every(fresh)) return null;
    for (const [i,p] of v.pages.entries()) {
      const input = r.project.pages[i];
      if (!label(p?.title) || p.title !== input.title || sheets.has(p.title) || !fresh(p.document_id)
          || !Array.isArray(input.texts) || !Array.isArray(input.wires) || !Array.isArray(p.text_ids)
          || p.text_ids.length !== input.texts.length || !p.text_ids.every(fresh)
          || !Array.isArray(p.wires) || p.wires.length !== input.wires.length ||
          !p.wires.every(w => obj(w) && [w.wire_id, w.line_id, w.attribute_id].every(fresh))) return null;
      sheets.set(p.title, p.document_id);
    }
    for (const [i,p] of v.instances.entries()) {
      const a = i ? r.additional_instances[i-1] : r;
      if (!obj(a) || !keys(p,['document_id','component_id','value_attribute_id','designator','x','y','rotation','mirror'])
          || ![0,90,180,270].includes(a.rotation) || typeof a.mirror !== 'boolean'
          || p.rotation !== a.rotation || p.mirror !== a.mirror) return null;
      const vertical = a.rotation === 90 || a.rotation === 270;
      const dx = vertical ? half : reach, margin = (vertical ? reach : half) + 10;
      if (!label(a.value) || !/^[a-zA-Z]+[0-9]+$/.test(p.designator)
          || !sheets.has(a.page) || p.document_id !== sheets.get(a.page)
          || !unique(names,p.designator) || p.designator !== a.designator || !fresh(p.component_id)
          || !fresh(p.value_attribute_id) || !integer(p.x) || !integer(p.y) || p.x !== a.x || p.y !== a.y
          || ![p.x-dx,p.x+dx,p.y-margin,p.y+margin].every(integer)
          || !unique(centers, JSON.stringify([p.document_id,p.x,p.y]))
          || (!i && ['document_id','component_id','value_attribute_id'].some(k => v[k] !== p[k]))) return null;
      const pose = a.rotation + '° · ' + (a.mirror ? '左右镜像' : '未镜像');
      rows.push([[p.designator,show(a.value)], [a.page,'中心 ' + xy([p.x,p.y]) + ' × 10 mil · ' + pose,'图页 ' + p.document_id],
        ['实例 ' + p.component_id,'值属性 ' + p.value_attribute_id]]);
    }
    const numbers = new Set(), anchors = new Set();
    for (const [i,t] of v.terminals.entries()) {
      const a = r.terminals[i];
      if (!obj(t) || !keys(a,['number','name','side','pin_y','pad_x','pad_y','pad_width','pad_height'])
          || !unique(numbers,t.number) || t.number !== a.number || !fresh(t.pin_id) || !fresh(t.pad_id)
          || !label(a.name) || !label(a.number) || !unique(anchors,JSON.stringify([a.side,t.pin_y]))
          || Math.abs(t.pin_y) >= r.body_height / 2 || ![a.pad_width,a.pad_height].every(n => integer(n) && n > 0)
          || !['left','right'].includes(a.side) || t.pin_x !== (a.side === 'left' ? -reach : reach)
          || ![t.pin_x,t.pin_y,t.page_x,t.page_y,t.pad_x,t.pad_y].every(integer) || t.pin_y !== a.pin_y
          || !firstPinMatches(r,t) || t.pad_x !== a.pad_x || t.pad_y !== a.pad_y) return null;
      rows.push([['首件 ' + r.designator + ' · 引脚 ' + show(t.number), show(a.name)],
        [r.page,'图页落点 ' + xy([t.page_x,t.page_y]) + ' × 10 mil','图页 ' + v.document_id],
        ['符号局部 ' + xy([t.pin_x,t.pin_y]) + ' × 10 mil · 引脚 ' + t.pin_id,
         '封装局部 ' + xy([t.pad_x,t.pad_y]) + ' mil · 焊盘 ' + t.pad_id]]);
    }
    return { title: v.applied ? '新器件工程已创建并读回' : '器件放置预览', subject: '请求器件 · ' + show(r.name),
      facts: [['图页',v.pages.length],['实例',v.instances.length],['每件引脚',v.terminals.length]],
      notes: ['共享器件 ' + v.device_id + ' · 符号 ' + v.symbol_id + ' · 封装 ' + v.footprint_id,
        '图页与符号坐标单位为 10 mil，封装焊盘为 mil。引脚页内坐标仅对应首件 ' + r.designator + '。',
        '图页 Y 轴向上。符号局部引脚先逆时针旋转，再按需左右镜像，最后加上实例中心，得到图页落点。',
        '同一模板在不同图页可有相同中心坐标。接线前请按图页与位号查询引脚，逐项核对实例和引脚标识。创建工程不验证电气连通，也不放置 PCB 元件。'],
      warnings: [], headers: ['实例 / 首件引脚','图页 / 中心或引脚落点','标识 / 局部坐标'], rows };
  }

  const actions = {add_wire:'新增导线', rename_wire:'修改网名', remove_wire:'移除导线'};
  const sampleLimit = 20;
  function evidence(s, wire, net) {
    if (!obj(s) || ![s.groups,s.segments,s.pins,s.contacts,s.pins_without_endpoint].every(count)
        || s.groups > s.segments || s.pins_without_endpoint > s.pins
        || Boolean(s.groups) !== Boolean(s.segments) || (!s.segments && s.pins_without_endpoint !== s.pins)) return false;
    const g = s.target_group;
    if (net === null) return g === null;
    return obj(g) && g.net === net && s.groups > 0 && [g.segments,g.pins,g.wire_count].every(count)
      && g.pins <= s.pins - s.pins_without_endpoint && g.wire_count > 0 && g.wire_count <= g.segments
      && g.segments + s.groups - 1 <= s.segments
      && (s.groups !== 1 || (g.segments === s.segments && g.pins === s.pins - s.pins_without_endpoint))
      && Array.isArray(g.wire_sample) && g.wire_sample.every(text)
      && g.wire_sample.length === Math.min(sampleLimit,g.wire_count) && g.wire_sample_truncated === (g.wire_count > sampleLimit)
      && new Set(g.wire_sample).size === g.wire_sample.length && (g.wire_sample_truncated || g.wire_sample.includes(wire));
  }
  function pinState(p, group) {
    if (!obj(p) || !text(p.designator) || !text(p.number) || !point(p.point) || !count(p.wire_count)) return false;
    if (group && (p.wire_count !== group.wire_count || p.net !== group.net)) return false;
    if (!p.wire_count) return ['no_wire_endpoint','interior_only'].includes(p.contact) && p.net === null && p.wire_ids_sha256 === null;
    return p.contact === 'wire_endpoint' && (p.net === null || text(p.net)) && hash(p.wire_ids_sha256);
  }
  function contact(p) {
    if (!p.wire_count) return p.contact === 'interior_only' ? '仅在线段内部' : '无导线端点';
    return (p.net === null ? '未命名组' : '网络 ' + show(p.net)) + ' · 组内导线 ' + p.wire_count + ' 条';
  }

  function pinChange(a, b, old, next, c) {
    if (!pinState(a,old) || !pinState(b,next) || a.designator !== b.designator || a.number !== b.number
        || !equalPoint(a.point,b.point)) return false;
    if (old && next) return a.wire_count === b.wire_count && a.wire_ids_sha256 === b.wire_ids_sha256;
    const [less,more] = old ? [b,a] : [a,b];
    // The group can already contain other segments. Only a pin gaining or
    // losing its sole endpoint must lie on an end of this exact segment.
    if (!less.wire_count) return equalPoint(a.point,c.start) || equalPoint(a.point,c.end);
    return more.wire_count > less.wire_count && more.wire_ids_sha256 !== less.wire_ids_sha256
      && (less.net === null || less.net === more.net);
  }

  function wiring(v, r) {
    const c = v.change, q = r.change, impact = v.connections;
    if (!obj(c) || !obj(q) || !obj(impact) || !absolute(r.path) || !hash(v.source_sha256) || v.units !== '10 mil'
        || !keys(r,['path','output_dir','document_id','change','expected_source_sha256']) || !label(c.document_id)
        || (Object.hasOwn(r,'expected_source_sha256') && r.expected_source_sha256 !== v.source_sha256)
        || !count(c.first_ticket) || !c.first_ticket || !count(c.first_ticket + c.appended_records - 1)
        || !text(c.file) || !/^sch\/[^\\/]+\/[^\\/]+\.esch2$/i.test(c.file) || c.file.split('/').includes('..')
        || c.document_id !== r.document_id || c.kind !== q.kind || !Object.hasOwn(actions,c.kind)
        || ![c.wire_id,c.line_id,c.attribute_id].every(text) || new Set([c.wire_id,c.line_id,c.attribute_id]).size !== 3
        || !point(c.start) || !point(c.end) || equalPoint(c.start,c.end)) return null;
    const add = c.kind === 'add_wire', remove = c.kind === 'remove_wire';
    const fields = add ? ['kind','start','end','net'] : ['kind','wire_id','old_net'];
    if (!add && !remove) fields.push('new_net');
    if (!keys(q, fields) || c.appended_records !== (add || remove ? 3 : 1)
        || (add ? c.old_net !== null || !equalPoint(q.start,c.start) || !equalPoint(q.end,c.end)
          || ![...c.start,...c.end].every(integer) : c.wire_id !== q.wire_id || !label(c.old_net) || c.old_net !== q.old_net)
        || (remove ? c.new_net !== null : !label(c.new_net) || c.new_net !== (add ? q.net : q.new_net))
        || c.old_net === c.new_net) return null;
    const {before,after,changed_pin_count:n,pin_sample:sample,pin_sample_limit:limit,truncated} = impact;
    if (!evidence(before,c.wire_id,c.old_net) || !evidence(after,c.wire_id,c.new_net) || before.pins !== after.pins
        || after.segments !== before.segments + Number(add) - Number(remove)
        || !count(n) || limit !== sampleLimit || !Array.isArray(sample) || sample.length !== Math.min(n,limit)
        || truncated !== (n > limit)) return null;
    const old = before.target_group, next = after.target_group;
    // Every pin in the target group gains/loses the wire or changes net name.
    if ((old && old.pins !== n) || (next && next.pins !== n)) return null;
    if (old && next && (!same({ ...old,net:next.net },next) || before.groups !== after.groups
        || before.contacts !== after.contacts)) return null;
    const delta = before.pins_without_endpoint - after.pins_without_endpoint;
    const joined = Math.abs(delta);
    if (joined > Math.min(2,n) || (add && delta < 0) || (remove && delta > 0) || (old && next && delta)) return null;
    const designators = new Map(), components = new Map(), numbers = new Set(), membership = new Set();
    let endpoints = 0;
    const rows = [], seen = new Set(), touched = new Set(), warnings = [];
    for (const p of sample) {
      if (!obj(p) || p.document_id !== c.document_id || !text(p.component_id) || !text(p.pin_id)
          || !unique(seen,JSON.stringify([p.component_id,p.pin_id]))) return null;
      const a = p.before, b = p.after;
      if (!pinChange(a,b,old,next,c) || a.wire_count > before.segments || b.wire_count > after.segments
          || !unique(numbers, JSON.stringify([p.component_id,a.number]))
          || (designators.has(p.component_id) && designators.get(p.component_id) !== a.designator)
          || (components.has(a.designator) && components.get(a.designator) !== p.component_id)) return null;
      // Coincident pins on either target endpoint are rejected by the geometry check.
      if ((equalPoint(a.point,c.start) || equalPoint(a.point,c.end)) && !unique(touched,xy(a.point))) return null;
      designators.set(p.component_id,a.designator);
      components.set(a.designator,p.component_id);
      // All affected pins on the edited side belong to the same endpoint group.
      membership.add((old ? a : b).wire_ids_sha256);
      if (!a.wire_count || !b.wire_count) endpoints++;
      rows.push([[a.designator + ' · 引脚 ' + a.number,xy(a.point)], [contact(a), '→ ' + contact(b)],
        ['实例 ' + p.component_id, '引脚 ' + p.pin_id]]);
    }
    if (membership.size > 1 || endpoints > joined || (!truncated && endpoints !== joined)) return null;
    if (!n) warnings.push((remove ? '移除前' : '变更后') + '目标导线所在组没有引脚端点，不能据此确认器件已连线。');
    if (truncated) warnings.push('共有 ' + n + ' 个引脚受影响。回执仅列出前 ' + sample.length + ' 个，未显示 ' + (n - sample.length) + ' 个。请按本页查询引脚核对。');
    if (old?.wire_sample_truncated || next?.wire_sample_truncated) warnings.push('目标组的导线标识仅列出前 ' + sampleLimit + ' 条。');
    const network = add ? '网名 ' + c.new_net : remove ? '原网名 ' + c.old_net : '网名 ' + c.old_net + ' → ' + c.new_net;
    return { title: actions[c.kind] + (v.applied ? ' · 工程副本已写出并读回' : '预览'), subject:'图页 ' + c.document_id,
      facts:[['影响引脚',n],['图页线段',before.segments + ' → ' + after.segments],['追加源记录',c.appended_records]],
      notes:[network, '图页文件 · ' + c.file, '导线 ' + c.wire_id + ' · ' + xy(c.start) + ' → ' + xy(c.end) + '（10 mil）',
        '同页共享引脚模板时，请按图页、实例与引脚标识共同核对。跨页同坐标或同网名不合并。',
        '引脚变化包含网名、端点接触或组内导线变化。仅核对本页几何，未验证电气连通。',
        '请求源工程 · ' + r.path,'源快照 SHA-256 · ' + v.source_sha256],
      warnings, headers:['位号 / 引脚与坐标','变更前 → 变更后','实例与引脚标识'], rows };
  }

  function designEvidence(id, v, submitted) {
    const design = id === 'file.design_preview' || id === 'file.design';
    if (!design && id !== 'file.wiring_preview' && id !== 'file.wiring') return null;
    const preview = id.endsWith('_preview');
    if (!obj(v) || v.ok === false || v.success === false ||
        ['error','issue','code','state','status','partial'].some(k => Object.hasOwn(v,k))
        || v.applied !== !preview || !text(v.plan_id) || !/^[1-9]\d{0,19}-[a-f0-9]{64}$/.test(v.plan_id)) return null;
    if (BigInt(v.plan_id.split('-')[0]) > 18446744073709551615n) return null;
    const request = preview ? v.request : submitted?.request;
    if (!obj(request) || (!preview && !keys(submitted, ['plan_id','request']))) return null;
    const r = design ? normalize(request) : request;
    const output = design ? r?.project.output_dir : r.output_dir;
    if (!absolute(output) || (!design && r.path === output)) return null;
    if (preview) {
      if ((design && !same(request,r)) || !count(v.expires_unix) || !v.plan_id.startsWith(v.expires_unix + '-')
          || ['verified','output_dir','output_sha256'].some(k => Object.hasOwn(v,k)) || (!design && Object.hasOwn(v,'entry'))
          || (submitted !== undefined && !same(r,design ? normalize(submitted) : submitted))) return null;
    } else if (v.verified !== true || submitted.plan_id !== v.plan_id || !hash(v.output_sha256)
        || (!design && v.output_sha256 === v.source_sha256)
        || Object.hasOwn(v,'request') || Object.hasOwn(v,'expires_unix')
        || v.output_dir !== output || !text(v.entry) || !/^[^\\/]+\.eprj3$/i.test(v.entry)) return null;
    const m = design ? placements(v,r) : wiring(v,r);
    if (!m) return null;
    m.range = preview ? '尚未写入' : '已读回';
    m.notes.push((preview ? '拟写入目录 · ' : '输出目录 · ') + output);
    if (!preview) m.notes.push('工程入口 · ' + v.entry,'输出快照 SHA-256 · ' + v.output_sha256);
    return m;
  }
  if (typeof module !== 'undefined') module.exports = { designEvidence };
  if (typeof window !== 'undefined') window.designEvidence = designEvidence;
})();
