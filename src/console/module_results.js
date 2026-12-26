(() => {
  'use strict';

  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const exact = s => text(s) && s.trim() === s && !/[\x00-\x1f\x7f]/.test(s);
  const show = s => /^\s*data:/i.test(s) ? '数据内容已省略' : s.length > 120 ? s.slice(0, 119) + '…' : s;
  const coord = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
  const point = p => Array.isArray(p) && p.length === 2 && p.every(coord);
  const xy = p => '(' + p.join(', ') + ')';
  const pin = p => object(p) && exact(p.alias) && exact(p.pin_number);
  const pinName = p => show(p.alias) + ' · 引脚 ' + show(p.pin_number);
  const samePin = (a, b) => pin(a) && a.alias === b.alias && a.pin_number === b.pin_number;
  const hash = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);

  function progress(v) {
    const aliases = new Map(), ids = new Set(), terminals = new Set();
    let wiring = false;
    for (const [steps, bound] of [[v.confirmed, true], [v.remaining, false]]) {
      for (const s of steps) {
        if (!object(s) || (bound ? !exact(s.primitive_id) || ids.has(s.primitive_id) : s.primitive_id !== null)) return null;
        if (bound) ids.add(s.primitive_id);
        if (s.kind === 'add_part') {
          if (wiring || !exact(s.alias) || aliases.has(s.alias)) return null;
          aliases.set(s.alias, s.primitive_id);
        } else if (s.kind === 'add_wire' && exact(s.net)) {
          wiring = true;
          for (const p of [s.from, s.to]) {
            if (!pin(p) || !aliases.has(p.alias)) return null;
            const key = JSON.stringify([p.alias, p.pin_number]);
            if (terminals.has(key)) return null;
            terminals.add(key);
          }
        } else return null;
      }
    }
    return aliases.size ? aliases : null;
  }
  function sameStep(a, b) {
    if (!object(a) || a.kind !== b.kind || a.primitive_id !== null) return false;
    return b.kind === 'add_part' ? a.alias === b.alias :
      a.net === b.net && samePin(a.from, b.from) && samePin(a.to, b.to);
  }
  function placement(s, c, b) {
    if (c.kind !== 'add_part' || !exact(c.device_id) || !text(c.expected_part) || !/^C[0-9]+$/.test(c.expected_part)
        || c.device_id !== b.device_id || c.expected_part !== b.part || !text(b.library_id)
        || !text(b.symbol) || !(b.footprint === null || text(b.footprint))
        || !(b.unit === null || text(b.unit)) || !(c.sub_part === null || text(c.sub_part) && c.sub_part === b.unit)
        || !coord(c.x) || !coord(c.y) || ![0, 90, 180, 270].includes(c.rotation) || typeof c.mirror !== 'boolean') return null;
    return [['下一步 · 放置器件', show(s.alias)], [show(b.part), '系统器件 ' + show(c.device_id), '符号 ' + show(b.symbol),
      b.unit ? '单元 ' + show(b.unit) : '库未指定单元', b.footprint ? '封装 ' + show(b.footprint) : '库未指定封装'],
    ['放置坐标 ' + xy([c.x, c.y]), '逆时针 ' + c.rotation + '°', c.mirror ? '镜像' : '无镜像']];
  }
  function route(s, c, b, aliases) {
    const e = c.edit;
    if (c.kind !== 'drawing' || e?.kind !== 'add_wire' || e.net !== s.net
        || !Array.isArray(e.points) || e.points.length < 2 || e.points.length > 16 || !e.points.every(point)
        || !Array.isArray(e.pins) || e.pins.length !== 2 || b.id !== null || b.net !== null || b.endpoint !== null
        || !Array.isArray(b.contacts) || b.contacts.length !== 2 || !Array.isArray(b.segments)
        || b.segments.length !== e.points.length - 1) return null;
    for (let i = 0; i < b.segments.length; i++) {
      const expected = [...e.points[i], ...e.points[i + 1]], span = b.segments[i];
      if (!Array.isArray(span) || span.length !== 4 || !expected.every((n, j) => n === span[j])
          || (span[0] === span[2]) === (span[1] === span[3])) return null;
      if (i > 0 && (span[0] === span[2]) === (e.points[i - 1][0] === span[0])) return null;
      for (const old of b.segments.slice(0, Math.max(0, i - 1))) {
        if ([0, 1].every(axis => Math.max(span[axis], span[axis + 2]) >= Math.min(old[axis], old[axis + 2])
            && Math.max(old[axis], old[axis + 2]) >= Math.min(span[axis], span[axis + 2]))) return null;
      }
    }
    const ends = [s.from, s.to], locations = [e.points[0], e.points.at(-1)];
    const anchors = [];
    for (const [i, terminal] of ends.entries()) {
      const p = e.pins[i], [x, y] = locations[i];
      if (!exact(p?.component_id) || !exact(p.pin_id) || p.component_id !== aliases.get(terminal.alias)
          || !b.contacts.some(k => k?.component_id === p.component_id && k.pin_id === p.pin_id
            && k.x === x && k.y === y && k.no_connect === false)) return null;
      anchors.push(pinName(terminal) + ' · ' + show(p.component_id) + ' / ' + show(p.pin_id));
    }
    return [['下一步 · 新增导线', '网络 ' + show(e.net)], anchors,
      [e.points.length - 1 + ' 个线段', e.points.map(xy).join(' → ')]];
  }

  function moduleResult(id, v) {
    if (id !== 'schematic.module' || !object(v) || v.error || v.issue || v.ok === false
        || ['state','saved','verified'].some(key => Object.hasOwn(v, key))
        || typeof v.complete !== 'boolean' || v.applied !== false || v.prior_execution_verified !== false || v.persistence_verified !== false
        || v.confirmation_scope !== 'Current active page objects only. Prior execution and saved state were not checked.'
        || v.units?.xy !== '10 mil' || v.units.rotation !== 'deg' || !text(v.editor?.project) || !exact(v.editor.project_id)
        || !exact(v.page?.id) || !hash(v.revision) || !Array.isArray(v.confirmed) || !Array.isArray(v.remaining)
        || v.complete !== (v.remaining.length === 0)) return null;
    const aliases = progress(v);
    if (!aliases) return null;
    const seen = v.confirmed.length, left = v.remaining.length, rows = [], warnings = [];
    const facts = [['已绑定并观测', String(seen)], ['待核对步骤', String(left)]];
    if(v.expanded_parts!=null) {
      const all=v.confirmed.concat(v.remaining);
      const a=v.expanded_parts;
      if (!Array.isArray(a) || a.length!==all.length || !a.length || a.length>64 ||
          !a.every((p,i)=>object(p) && p.alias===all[i].alias && all[i].kind==='add_part' && coord(p.x) &&
            coord(p.y) && [0,90,180,270].includes(p.rotation) && typeof p.mirror==='boolean' &&
            Number.isInteger(p.copy) && p.copy>0 && p.copy<=16 && (i?p.copy-a[i-1].copy===0||p.copy-a[i-1].copy===1:p.copy===1))) return null;
      const copies=a.at(-1).copy,width=a.length/copies;
      if(copies<2 || !Number.isInteger(width) || a.some((p,i)=>p.copy!==1+Math.floor(i/width))) return null;
      facts.push(['重复组数',String(copies)],['每组件数',String(width)]);
      if (left) {
        const next=a[seen],change=v.request?.change;
        if (next.x!==change?.x || next.y!==change?.y || next.rotation!==change?.rotation || next.mirror!==change?.mirror) return null;
        facts.push(['待放置组',String(next.copy)]);
      }
    }
    const notes = ['绑定记录仅核对当前活动图页上的对象。此前是否执行过相应计划、图页是否已保存，均未核实。'];
    if (v.complete) {
      if (v.step !== null || v.request !== null || v.plan_id !== null || v.expires_unix !== null || Object.hasOwn(v, 'before')) return null;
    } else {
      const q = v.request, s = v.remaining[0];
      if (!sameStep(v.step, s) || !object(q) || !object(q.change) || !object(v.before)
          || q.project !== v.editor.project || q.project_id !== v.editor.project_id || (q.window_id!=null && q.window_id!==v.editor.window_id) || q.page_id !== v.page.id
          || typeof q.save !== 'boolean' || !Number.isSafeInteger(v.expires_unix) || v.expires_unix <= 0
          || v.expires_unix > 8640000000000 || typeof v.plan_id !== 'string'
          || !v.plan_id.startsWith(v.expires_unix + '-') || !hash(v.plan_id.slice(String(v.expires_unix).length + 1))) return null;
      const next = s.kind === 'add_part' ? placement(s, q.change, v.before) : route(s, q.change, v.before, aliases);
      if (!next) return null;
      rows.push(next);
      facts.push(['本步计划截止（UTC）', new Date(v.expires_unix * 1000).toISOString().replace('T', ' ').slice(0, 19)]);
      notes.push('本步计划号 ' + v.plan_id, '本轮只预览表中下一步，坐标单位为 10 mil。计划到期后须重新预览。写入回执核验成功后，可凭返回的原语 ID 重新核对模板。');
      if (q.save) warnings.push('本步请求保存整个活动图页，包含页上其他待保存改动。');
      else notes.push('本步请求未要求保存图页。');
      notes.push('若前一次写入结果不明，先按原计划号核对操作记录和图页对象，再决定绑定哪个 ID。');
    }
    // Keep the current action on the first visible table page even for long templates.
    for (const s of v.confirmed.slice(-6)) {
      const part = s.kind === 'add_part';
      rows.push([['已观测绑定', part ? '器件' : '导线'],
        part ? [show(s.alias)] : ['网络 ' + show(s.net), pinName(s.from) + ' → ' + pinName(s.to)],
        ['图页原语 ' + show(s.primitive_id)]]);
    }
    if (seen > 6) notes.push('表中列出绑定列表的末六项，完整绑定顺序见原始 JSON。');
    return { title: v.complete ? '当前图页已匹配全部模板步骤' : '模块下一步预览',
      subject: [v.editor.project, v.editor.project_id, v.page.name, v.page.id].filter(text).map(show).join(' · '),
      range: '已观测 ' + seen + ' / ' + (seen + left) + ' 项', facts, notes, warnings,
      headers: ['状态 / 操作', '对象与身份', '位置、路径或绑定 ID'], rows };
  }
  if (typeof window === 'undefined') module.exports = { moduleResult };
  else window.moduleResult = moduleResult;
})();
