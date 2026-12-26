(() => {
  'use strict';

  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clean = s => typeof s === 'string' && !!s && !/[\p{Cc}\p{Cs}]/u.test(s);
  const identifier = s => clean(s) && s.trim() === s && s.length <= 512 &&
    encodeURIComponent(s).replace(/%../g, '_').length <= 512;
  const coordinate = n => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647;
  const point = p => Array.isArray(p) && p.length === 2 && coordinate(p[0]) && coordinate(p[1]);
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const keys = ['path','view','document_id','net','designator','offset','limit'];

  // The snapshot identifies the bytes, while the submitted read supplies the absolute path.
  function target(action, args, result, i, context) {
    if (action !== 'file.connections' || !object(args) || !object(result) || !object(context) ||
        !Object.keys(args).every(k => keys.includes(k)) || typeof context.path !== 'string' ||
        !clean(args.path) || !/^(?:[a-z]:[\\/]|\\\\\?\\[a-z]:\\|\/(?!\/))/i.test(args.path) ||
        (context.path && context.path !== args.path) || result.ok === false || result.code || result.error || result.issue ||
        !['pins','segments'].includes(args.view) || result.view !== args.view ||
        result.units?.coordinates !== '10 mil' || typeof result.project?.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(result.project.sha256) || result.project.conflicts !== 0 || result.project.ignored_entries !== 0 ||
        !count(result.summary?.issues) || (result.summary.issues && (args.document_id != null || result.summary.pages === 1))) return null;

    const offset = args.offset ?? 0, limit = args.limit ?? 20;
    const {items, total, next_offset} = result;
    if (!count(offset) || result.offset !== offset || !count(limit) || limit < 1 || limit > 100 ||
        !Array.isArray(items) || !count(total) || !count(i) || i >= items.length ||
        items.length !== Math.min(limit,total-offset) ||
        next_offset !== (offset+items.length < total ? offset+items.length : null)) return null;
    const row = items[i];
    if (!object(row) || !identifier(row.document_id) ||
        (args.document_id != null && row.document_id !== args.document_id) ||
        (args.net != null && row.net !== args.net) ||
        (args.designator != null && (args.view !== 'pins' || row.designator !== args.designator))) return null;
    const base = {path:args.path, document_id:row.document_id, expected_source_sha256:result.project.sha256};
    if (args.view === 'pins') {
      if (!identifier(row.component_id) || !identifier(row.pin_id) ||
          !['wire_endpoint','no_wire_endpoint'].includes(row.contact) || !point(row.point)) return null;
      return {...base, change:{kind:'add_wire',start:[...row.point]}};
    }
    // A connected group may inherit its name from another WIRE.
    if (row.source_type !== 'LINE' || !identifier(row.wire_id) || !identifier(row.source_id) ||
        row.source_id === row.wire_id || !identifier(row.direct_net) || row.direct_net !== row.net ||
        row.wire_segment_count !== 1) return null;
    return {...base, change:{kind:'rename_wire',wire_id:row.wire_id,old_net:row.direct_net}};
  }

  function attach(container, action, value, index, bridge) {
    if (typeof bridge?.current !== 'function' || typeof bridge.open !== 'function') return false;
    const args = target(action, bridge.args, value, index, bridge.context);
    if (!args) return false;
    const submitted = {...bridge.args}, selectedPath = bridge.context.path;
    const group = document.createElement('div');
    group.className = 'rs-part-choices';
    function add(label, kind, tip) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn tool-link';
      button.textContent = label;
      button.title = tip;
      button.addEventListener('click', () => {
        if (!button.isConnected || !container.contains(button)) return;
        let current;
        try { current = bridge.current(); } catch { current = null; }
        if (!current || current.path !== selectedPath || !object(bridge.args) ||
            !keys.every(k => submitted[k] === bridge.args[k]) || value.project?.sha256 !== args.expected_source_sha256) {
          bridge.notify?.('源工程或读取参数已变化，请重新读取引脚与连接证据。');
          return;
        }
        const change = {...args.change,kind};
        if (change.start) change.start = [...change.start];
        bridge.open({id:'file.wiring_preview',kind,args:{...args,change}});
      });
      group.append(button);
    }
    if (args.change.kind === 'add_wire') {
      add('作为接线起点','add_wire','带入此引脚的图页坐标（10 mil），请填写终点、网名和新输出目录后手动预览。');
    } else {
      add('预览导线改名','rename_wire','带入这条导线的编号和直接 NET 属性，请填写新网名和新输出目录后手动预览。');
      add('预览移除导线','remove_wire','带入这条导线的编号和直接 NET 属性，请填写新输出目录后手动预览移除整条导线。');
    }
    container.append(group);
    return true;
  }

  const api = Object.freeze({attach});
  if (typeof window !== 'undefined') window.wiringChoices = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
