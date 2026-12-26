(() => {
  'use strict';

  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = s => typeof s === 'string' && !!s.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(s);
  const code = s => typeof s === 'string' && /^C[0-9]+$/.test(s);
  const scope = ['project','project_id','window_id','page_id','pcb_id'];

  // Search rows contain no active-page evidence. Pin the page selected when
  // the query was dispatched; never take a page ID from a different project.
  function partChoice(id, args, value, index, context) {
    const editor = value?.editor;
    if (!object(args) || !object(context) || !object(value) || value.ok === false || value.issue || value.error ||
        !text(args.project) || args.project !== editor?.project || !text(editor.project_id) ||
        (args.project_id != null && args.project_id !== editor.project_id) ||
        (args.window_id && args.window_id!==editor.window_id) ||
        (context.window_id && context.window_id!==editor.window_id) ||
        (context.project && context.project !== editor.project) ||
        (context.project_id && context.project_id !== editor.project_id) ||
        !Array.isArray(value.items) || !value.items.length) return null;

    let device_id, part, units = [];
    if (id === 'parts.search') {
      if (value.source !== 'system' || !Number.isSafeInteger(index) || index < 0 || index >= value.items.length) return null;
      const row = value.items[index];
      if (!object(row)) return null;
      const codes = args.codes === undefined ? [] : args.codes;
      if (!Array.isArray(codes) || codes.length > 20) return null;
      if (codes.length) {
        if (args.query != null || value.page !== null || value.may_have_more !== false || !code(row.part) ||
            !codes.some(c => text(c) && c.toUpperCase() === row.part)) return null;
      } else if (!text(args.query) || value.page !== (args.page === undefined ? 1 : args.page)) return null;
      ({device_id,part} = row);
    } else if (id === 'parts.inspect') {
      const d = value.device;
      if (index !== null || d?.source !== 'system' || d.id !== args.device_id ||
          value.view !== (args.view ?? 'summary') || value.offset !== (args.offset ?? 0) ||
          (args.expected_part != null && (!text(args.expected_part) || args.expected_part.toUpperCase() !== d.part)) ||
          !Array.isArray(d.sub_parts) || !d.sub_parts.every(text) || new Set(d.sub_parts).size !== d.sub_parts.length) return null;
      const selected = args.sub_part ?? (d.sub_parts.length === 1 ? d.sub_parts[0] : null);
      if (d.selected_sub_part !== selected || (selected !== null && !d.sub_parts.includes(selected))) return null;
      device_id = d.id;
      part = d.part;
      units = d.sub_parts.slice();
    } else return null;
    if (!text(device_id) || (context.page_id && context.pcb_id)) return null;
    const target = Object.fromEntries(scope.map(k => [k,context[k]]));
    return Object.freeze({id, project:editor.project, project_id:editor.project_id,...(editor.window_id?{window_id:editor.window_id}:{}),device_id,
      part:code(part) ? part : null, units:Object.freeze(units), target:Object.freeze(target)});
  }

  function placementAllowed({target,part,project,project_id}) {
    return !!part && text(target.page_id) && !target.pcb_id && target.project === project && target.project_id === project_id;
  }

  // Produce a new, editable read request only. Neither absolute location nor
  // permission to save is inherited from any earlier action.
  function partTarget(choice, tool, current, unit = '') {
    if (!object(choice?.target) || !Array.isArray(choice.units) || !object(current)
        || typeof unit !== 'string' || scope.some(k => current[k] !== choice.target[k])) return null;
    const {project,project_id,device_id,part,units,target} = choice;
    const args = {project,project_id,...(choice.window_id?{window_id:choice.window_id}:{})};
    if (tool === 'parts.inspect' && choice.id === 'parts.search') {
      return { id:tool, args:{ ...args, device_id, ...(part ? {expected_part:part} : {}), view:'summary' } };
    }
    if (tool==='parts.compare' && code(part) && (!unit || units.includes(unit))) {
      const sub_part=unit || (units.length===1 ? units[0] : null);
      return {id:tool,args:{...args,left:{device_id,expected_part:part,...(sub_part?{sub_part}:{})},view:'summary'}};
    }
    if (!placementAllowed(choice) || (units.length > 1 && !unit) || (unit && !units.includes(unit))) return null;
    const sub_part = unit || units[0];
    const device = { device_id, expected_part:part, ...(sub_part ? {sub_part} : {}) };
    args.page_id = target.page_id;
    args.save = false;
    if (tool === 'schematic.preview') {
      return { id:tool, kind:'add_part', args:{ ...args, change:{kind:'add_part',...device} } };
    }
    if (tool === 'schematic.module') {
      return { id:tool, args:{ ...args, parts:[{alias:'P1',...device,at:[0,0]}] } };
    }
    return null;
  }

  function attach(container, id, value, index, bridge) {
    if (typeof bridge?.current !== 'function' || typeof bridge.open !== 'function') return false;
    const choice = partChoice(id,bridge.args,value,index,bridge.context);
    if (!choice) return false;
    const group = document.createElement('div');
    group.className = 'rs-part-choices';
    const search = id === 'parts.search';
    let select;
    function link(label, tool, tip) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn tool-link';
      button.textContent = label;
      button.title = tip;
      button.addEventListener('click', () => {
        if (!button.isConnected || !container.contains(button)) return;
        let current;
        try { current = bridge.current(); } catch { current = null; }
        const next = partTarget(choice,tool,current,select?.value);
        if (!next) return bridge.notify?.('参数、工程或活动图页已变化。请核对目标后重新查询。');
        bridge.open(next);
        if (search && tool !== 'parts.inspect' && tool !== 'parts.compare') bridge.notify?.('已带入器件参数。多单元器件须先查看详情，选定后再预览。');
      });
      group.append(button);
      return button;
    }

    if (search) link('详情','parts.inspect','带入器件标识，手动查询单元和引脚。');
    const canPlace = placementAllowed(choice);
    if (!canPlace && !search) {
      group.className = 'rs-note';
      group.textContent = choice.part ? '请在桌面工程中核对活动原理图页后重新查询。' : '未取得完整的供应商料号，仅供查看。';
    }
    if (canPlace) {
      if (choice.units.length > 1) {
        select = document.createElement('select');
        select.className = 'select';
        select.setAttribute('aria-label','选择要放置的符号单元');
        for (const name of ['',...choice.units]) {
          const option = document.createElement('option');
          option.value = name;
          option.textContent = name || '请选择符号单元';
          select.append(option);
        }
        group.append(select);
      }
      const note = search ? '多单元器件请先查看详情并选择单元。' : '';
      const buttons = [link('单件预览','schematic.preview','带入参数后手动填写图页坐标。' + note),
        link('模块模板','schematic.module','带入单件模板后手动填写原点。' + note)];
      if (select) {
        const update = () => { for (const b of buttons) b.disabled = !choice.units.includes(select.value); };
        select.addEventListener('change',update);
        update();
      }
    }
    if (code(choice.part)) link('选作左侧候选','parts.compare','保留当前器件和选定的符号单元，核对另一侧参数后再比较。');
    container.append(group);
    return true;
  }

  const api = Object.freeze({partChoice,partTarget,attach});
  if (typeof window !== 'undefined') window.partChoices = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
