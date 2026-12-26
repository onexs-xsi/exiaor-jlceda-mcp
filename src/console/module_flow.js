(() => {
  'use strict';

  const model = typeof window === 'undefined' ? require('./module_results.js').moduleResult :
    (...args) => window.moduleResult?.(...args);
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const exact = v => typeof v === 'string' && !!v && v.trim() === v && !/[\x00-\x1f\x7f-\x9f]/.test(v);
  const hash = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const coord = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
  const point = p => Array.isArray(p) && p.length === 2 && p.every(coord);
  const known = (v, keys) => object(v) && Object.keys(v).every(k => keys.includes(k));
  const same = (a, b) => {
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
    if (!object(a)) return a === b;
    return object(b) && Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k]));
  };
  function freeze(value) {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.freeze(value);
      for (const child of Object.values(value)) freeze(child);
    }
    return value;
  }

  function absolute(origin, offset) {
    if (!point(offset)) return null;
    const p = [origin[0] + offset[0], origin[1] + offset[1]];
    return point(p) ? p : null;
  }

  // The service echoes aliases and endpoints, not the whole template. Rebuild
  // the expected prefix in input order. Only the current change is actionable.
  function matchesTemplate(t, v) {
    if (!known(t, ['project','project_id','window_id','page_id','origin','parts','repeat','wires','placements','wire_ids','save']) ||
        !point(t.origin) || !Array.isArray(t.parts) || !t.parts.length) return false;
    const { wires = [], placements = [], wire_ids = [], save = false } = t;
    let parts = t.parts;
    if (t.repeat != null) {
      const {count,step}=t.repeat;
      if (!known(t.repeat,['count','step']) || !Number.isInteger(count) || count<2 || count>16 ||
          !point(step) || !step.some(Boolean) || !Array.isArray(wires) || wires.length ||
          count*parts.length>64 || parts.some(p=>!exact(p?.alias) || p.alias.includes('@') || !point(p.at))) return false;
      const expansion=[];
      parts=Array.from({length:count},(_,index)=>parts.map(p=>{
        const alias=index?p.alias+'@'+(index+1):p.alias;
        const at=p.at.map((n,i)=>n+step[i]*index);
        const [x,y]=absolute(t.origin,at)??[];
        expansion.push({copy:index+1,alias,x,y,rotation:p.rotation??0,mirror:p.mirror??false});
        return {...p,alias,at};
      })).flat();
      if (!same(expansion,v.expanded_parts)) return false;
    } else if (v.expanded_parts!=null) return false;
    if (![wires, placements, wire_ids].every(Array.isArray) || typeof save !== 'boolean' ||
        placements.length > parts.length || wire_ids.length > wires.length ||
        (wire_ids.length && placements.length !== parts.length) ||
        v.confirmed.length !== placements.length + wire_ids.length ||
        v.remaining.length + v.confirmed.length !== parts.length + wires.length) return false;
    const steps = v.confirmed.concat(v.remaining);
    const centers = new Set(), bindings = new Map();
    let change;
    for (const [i, p] of parts.entries()) {
      if (!known(p, ['alias','device_id','expected_part','sub_part','at','rotation','mirror']) ||
          !exact(p.alias) || !exact(p.device_id) || typeof p.expected_part !== 'string' || !/^C[0-9]+$/.test(p.expected_part) ||
          (p.sub_part != null && !exact(p.sub_part))) return false;
      const at = absolute(t.origin, p.at), {rotation = 0, mirror = false} = p;
      if (!at || centers.has(at.join(',')) || ![0,90,180,270].includes(rotation) || typeof mirror !== 'boolean') return false;
      centers.add(at.join(','));
      const primitive_id = steps[i].primitive_id;
      if (!same(steps[i], {kind:'add_part', alias:p.alias, primitive_id})) return false;
      if (i < placements.length) {
        if (!same(placements[i], {alias:p.alias, primitive_id})) return false;
        bindings.set(p.alias, primitive_id);
      } else if (i === placements.length) {
        change = { kind:'add_part', device_id:p.device_id, expected_part:p.expected_part,
          sub_part:p.sub_part ?? null, x:at[0], y:at[1], rotation, mirror };
      }
    }
    for (const [i, w] of wires.entries()) {
      if (!known(w, ['net','from','to','via']) || ![w.from,w.to].every(p => known(p, ['alias','pin_number']))) return false;
      const {net, from, to, via = []} = w;
      if (!Array.isArray(via) || via.length > 14 ||
          !same(steps[parts.length + i], { kind:'add_wire', from, to, net, primitive_id:wire_ids[i] ?? null })) return false;
      const bends = via.map(p => absolute(t.origin, p));
      if (bends.includes(null)) return false;
      if (!change && i === wire_ids.length) {
        // The live library and pin lookup belongs to the server. Its response
        // binds document-local pin IDs to observed contacts, in template order.
        const edit = v.request.change.edit;
        if (edit?.kind !== 'add_wire' || !Array.isArray(edit.pins) || !Array.isArray(edit.points)) return false;
        const pins = [from, to].map((pin, k) => ({
          component_id:bindings.get(pin.alias), pin_id:edit.pins[k]?.pin_id
        }));
        if (same(pins[0], pins[1])) return false;
        const points = [edit.points[0], ...bends, edit.points.at(-1)];
        change = {kind:'drawing', edit:{kind:'add_wire', net, points, pins}};
      }
    }
    const {project, project_id, page_id} = t;
    return same(v.step, v.remaining[0]) && same(v.request, {project, project_id, ...(t.window_id?{window_id:t.window_id}:{}), page_id, save, change});
  }

  // Only an in-memory target produced here can continue. Never recover a
  // template by plan_id alone: a plan binds one action, not the alias list.
  const targets = new WeakSet();
  function moduleTarget(submitted, preview, current, now = Date.now() / 1000) {
    if (!Number.isFinite(now) || now < 0 || !object(preview) || preview.complete !== false ||
        Object.hasOwn(preview, 'code') || Object.hasOwn(preview, 'result') ||
        !Number.isSafeInteger(preview.expires_unix) || preview.expires_unix <= Math.floor(now) ||
        preview.expires_unix > Math.floor(now) + 600 || !same(submitted, current) ||
        !model('schematic.module', preview) || !matchesTemplate(submitted, preview)) return null;
    const snapshot = structuredClone({template:submitted, preview});
    const {request, plan_id, step} = snapshot.preview;
    const target = freeze({ id:'schematic.apply', kind:step.kind, args:{request, plan_id}, ...snapshot });
    targets.add(target);
    return target;
  }

  // A verified write may return after expiry. Check its original binding and
  // readback here, not the clock or an unrelated operation's current state.
  function moduleReceipt(target, submitted, result) {
    if (!targets.has(target) || !same(target.args, submitted) ||
        !known(result, ['plan_id','page_id','project_id','state','verified','saved','phase','operation',
          'primitive_id','before_revision','after_revision'])) return null;
    const {request, plan_id} = target.args;
    if (result.state !== 'verified' || result.verified !== true ||
        result.plan_id !== plan_id || result.page_id !== request.page_id || result.operation !== target.kind ||
        (Object.hasOwn(result, 'project_id') && result.project_id !== request.project_id) ||
        result.before_revision !== target.preview.revision || !hash(result.after_revision) ||
        result.after_revision === result.before_revision || result.saved !== request.save ||
        result.phase !== (request.save ? 'after_save' : 'readback') ||
        !exact(result.primitive_id) || target.preview.confirmed.some(s => s.primitive_id === result.primitive_id)) return null;
    return result.primitive_id;
  }

  // Return editable inputs for a new read only. Never carry an apply envelope,
  // a confirmation or the previous step's whole-page save permission.
  function moduleContinue(target, submitted, result) {
    const primitive_id = moduleReceipt(target, submitted, result);
    if (primitive_id === null) return null;
    const next = structuredClone(target.template);
    next.save = false;
    if (target.kind === 'add_part') {
      (next.placements ??= []).push({alias:target.preview.step.alias, primitive_id});
    } else {
      (next.wire_ids ??= []).push(primitive_id);
    }
    return next;
  }

  const api = { moduleTarget, moduleReceipt, moduleContinue };
  if (typeof window === 'undefined') module.exports = api;
  else window.moduleFlow = Object.freeze(api);
})();
