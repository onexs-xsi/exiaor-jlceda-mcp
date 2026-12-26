(() => {
  'use strict';
  const names = {
    pin_without_wire:'引脚未碰到正交线段', pin_no_connect:'引脚已标禁连', no_connect_contact:'禁连引脚存在几何接触',
    pin_contact:'引脚落在线段上', coincident_pins:'引脚坐标重合', endpoint_contact:'线段端点重合',
    endpoint_on_interior:'端点落在另一段内部', crossing:'线段内部交叉', overlap:'共线区间重叠',
    zero_length:'零长度线段', non_orthogonal:'非正交线段', off_grid:'偏离指定栅格'
  };
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && v.trim().length > 0;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
  const xy = p => '(' + p.join(', ') + ')';
  const eq = (a,b) => a[0] === b[0] && a[1] === b[1];
  const has = (o,k) => Object.hasOwn(o,k);
  const show = s => /\bdata:/i.test(s) ? '数据内容已省略' : s.length > 120 ? s.slice(0,119) + '…' : s;
  const pin = o => o.kind === 'pin';
  const isEnd = (w,p) => eq(w.from,p) || eq(w.to,p);
  const axis = w => w.from[0] === w.to[0] ? 0 : w.from[1] === w.to[1] ? 1 : -1;
  const on = (w,p) => axis(w) >= 0 && !eq(w.from,w.to) &&
    p.every((v,i) => Math.min(w.from[i],w.to[i]) <= v && v <= Math.max(w.from[i],w.to[i]));

  function describe(o,s) {
    if (!object(o) || !text(o.id)) return null;
    if (pin(o)) {
      if (!s.pins || !text(o.component_id) || typeof o.number !== 'string' || !point([o.x,o.y]) ||
          ![true,false,null].includes(o.no_connect)) return null;
      return ['器件 ' + show(o.component_id), '引脚 ID ' + show(o.id), o.number ? '引脚编号 ' + show(o.number) : '编号为空',
        o.no_connect === null ? '禁连标志未知' : o.no_connect ? '已标禁连' : '未标禁连'];
    }
    if (o.kind !== 'wire' || !s.wires || typeof o.net !== 'string' || !count(o.segment) ||
        o.segment >= s.segments || !point(o.from) || !point(o.to)) return null;
    return ['导线 ' + show(o.id), '段索引 ' + o.segment, o.net ? '报告网名 ' + show(o.net) : '未报告网名',
      xy(o.from) + ' → ' + xy(o.to)];
  }

  function finding(r,s,grid) {
    if (!object(r) || !text(r.issue) || !has(names,r.issue) || !point(r.at)) return null;
    const a=r.first, b=r.second, p=r.at, first=describe(a,s), second=has(r,'second') ? describe(b,s) : [];
    if (!first || !second || (pin(a) && !eq([a.x,a.y],p)) || (b && pin(b) && !eq([b.x,b.y],p))) return null;
    const pair = b && !pin(a) && !pin(b);
    if (Boolean(pair) !== has(r,'relation') || has(r,'end') !== (r.issue === 'overlap')) return null;
    const detail=[names[r.issue]];
    if (pair) {
      if (a.id === b.id && (a.segment === b.segment || a.net !== b.net)) return null;
      const relation = !a.net || !b.net ? 'unnamed' : a.net === b.net ? 'same_net' : 'different_net';
      if (r.relation !== relation || !on(a,p) || !on(b,p)) return null;
      detail.push(a.id === b.id ? '同一导线的不同段' : '不同导线',
        {unnamed:'至少一侧未报告网名',same_net:'报告网名相同',different_net:'报告网名不同'}[relation]);
    }
    if (b && pin(a) && pin(b) && a.component_id === b.component_id && a.id === b.id) return null;
    switch (r.issue) {
      case 'pin_contact': if (!pin(a) || !b || pin(b) || !on(b,p)) return null; break;
      case 'pin_without_wire': if (!pin(a) || b || a.no_connect === true) return null; break;
      case 'pin_no_connect': if (!pin(a) || b || a.no_connect !== true) return null; break;
      case 'coincident_pins': if (!pin(a) || !b || !pin(b)) return null; break;
      case 'no_connect_contact':
        if (!pin(a) || !b || (!pin(b) && !on(b,p)) || (a.no_connect !== true && !(pin(b) && b.no_connect === true))) return null;
        break;
      case 'zero_length': if (pin(a) || b || !eq(a.from,a.to) || !eq(p,a.from)) return null; break;
      case 'non_orthogonal': if (pin(a) || b || axis(a) !== -1 || !eq(p,a.from)) return null; break;
      case 'off_grid':
        if (!grid || b || (!pin(a) && !isEnd(a,p)) || p.every(n=>n%grid === 0)) return null;
        break;
      case 'overlap': {
        if (!pair || axis(a) !== axis(b) || !point(r.end) || !on(a,r.end) || !on(b,r.end)) return null;
        const i=1-axis(a);
        if (p[i] !== Math.max(a.from[i],b.from[i]) || r.end[i] !== Math.min(a.to[i],b.to[i]) || p[i]>=r.end[i]) return null;
        break;
      }
      case 'crossing': if (!pair || axis(a) === axis(b) || isEnd(a,p) || isEnd(b,p)) return null; break;
      case 'endpoint_on_interior': if (!pair || axis(a) === axis(b) || isEnd(a,p) === isEnd(b,p)) return null; break;
      case 'endpoint_contact':
        if (!pair || !isEnd(a,p) || !isEnd(b,p) || (axis(a)===axis(b) && !eq(a.to,b.from) && !eq(b.to,a.from))) return null;
        break;
    }
    return [detail, [r.end ? xy(p)+' → '+xy(r.end) : xy(p)], first, b ? second : ['—']];
  }

  function schematicAuditResult(id,v) {
    if (id !== 'schematic.audit' || !object(v) || v.error || v.issue || has(v,'state') || v.ok === false ||
        !text(v.page?.id) || !text(v.editor?.project) || !text(v.source) || !Array.isArray(v.limitations) ||
        !v.limitations.length || !v.limitations.every(text) || v.units?.xy !== '10 mil') return null;
    const s=v.summary, grid=v.units.grid;
    if (!object(s) || !object(s.counts) || ![s.parts,s.pins,s.wires,s.segments,s.orthogonal,s.observations,v.offset,v.total].every(count) ||
        !(grid === null || count(grid) && grid > 0) || s.parts>s.pins || s.wires>s.segments ||
        (!s.parts && s.pins) || (!s.wires && s.segments) || !Array.isArray(v.items) || v.items.length>100) return null;
    const counts=Object.entries(s.counts);
    if (counts.some(([k,n])=>!has(names,k) || !count(n) || !n) || counts.reduce((n,[,k])=>n+k,0)!==s.observations ||
        s.orthogonal+(s.counts.zero_length||0)+(s.counts.non_orthogonal||0)!==s.segments ||
        (!grid && s.counts.off_grid) || v.total>s.observations) return null;
    const end=v.offset+v.items.length;
    if ((v.items.length ? end>v.total : v.offset<v.total) || v.next_offset!==(end<v.total?end:null)) return null;
    const m={title:'原理图几何审查', subject:[v.editor.project,v.page.name,v.page.id].filter(text).map(show).join(' · '),
      range:'匹配 '+v.total+' 条'+(v.items.length?' · 当前 '+(v.offset+1)+'–'+end:''),
      facts:[['全页器件',s.parts],['全页器件引脚',s.pins],['全页导线',s.wires],['全页原生线段',s.segments],
        ['参与接触检查的正交段',s.orthogonal],['全页观察条数',s.observations]],
      headers:['几何观察','坐标（10 mil）','第一对象','第二对象'], rows:[], notes:[], warnings:[]};
    if (counts.length) m.notes.push('全页分类计数（筛选前） · '+counts.map(([k,n])=>names[k]+' '+n).join('，')+'。');
    m.notes.push('汇总覆盖当前图页，筛选和分页只改变明细。同一接触可以产生多种观察。');
    m.notes.push(grid ? '坐标每单位为 10 mil。所选栅格步长 '+grid+'，以 (0, 0) 为原点。' : '坐标每单位为 10 mil，本次未检查栅格。');
    m.notes.push('仅非零正交线段参与接触检查。源中未核实连接结点，也未运行电气规则检查。导线名和器件引脚来自编辑器，引脚总数未经独立验证。');
    if (!v.items.length) m.notes.push(v.total?'当前偏移量已超出匹配范围。':'当前条件下没有匹配的几何观察。');
    const seen={};
    for (const r of v.items) {
      const cells=finding(r,s,grid);
      if (!cells || (seen[r.issue]=(seen[r.issue]||0)+1)>(s.counts[r.issue]||0)) return null;
      m.rows.push(cells);
    }
    return m;
  }
  if (typeof window !== 'undefined') window.schematicAuditResult=schematicAuditResult;
  if (typeof module !== 'undefined' && module.exports) module.exports={schematicAuditResult};
})();
