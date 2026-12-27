(() => {
  'use strict';
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const hash = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const shown = s => {
    if (Number.isSafeInteger(s)) return String(s);
    if (!text(s)) return '未提供';
    if (/^\s*data:/i.test(s)) return '数据内容已省略';
    return (s.length > 96 ? s.slice(0, 95) + '…' : s).replace(/[\x00-\x1f\x7f-\x9f]/g,' ');
  };
  const names = {
    present:'已读取', missing:'缺失', invalid:'格式无效', ambiguous:'存在歧义', oversized:'编号超长',
    unspecified:'未指定', deleted:'已删除', conflict:'有冲突', unavailable:'无法核对',
    wrong_type:'文档类型不符', missing_metadata:'缺少元数据', ambiguous_metadata:'元数据有歧义',
    unavailable_device:'器件信息不足', uncertain_numbers:'存在无法判定的编号',
    no_terminals:'未读取到端子', no_numbered_pads:'未读取到有编号的焊盘', unresolved_reference:'引用未解析',
    missing_attributes:'缺少器件属性', device_unavailable:'器件不可用', invalid_reference:'引用无效',
    missing_reference:'缺少引用', missing_document:'未找到文档', wrong_document_type:'文档类型不符',
    duplicate:'编号重复', uncertain:'无法确定', one_each:'各有一个', pin_only:'仅有引脚',
    pad_only:'仅有焊盘', absent:'此编号未出现', same_fields:'已比较字段相同', changed:'存在字段差异',
    before_only:'仅前项有此编号', after_only:'仅后项有此编号', unnumbered_pad:'焊盘未编号',
    unavailable_number:'编号不可用', duplicate_number:'编号重复', limited_terminal_evidence:'端子字段或几何证据不足',
    unsupported_key:'属性键不受支持', unsupported_value:'属性值不受支持', value_omitted:'属性值已省略',
    unsupported_matrix:'变换矩阵不受支持', invalid_transform:'变换值无效', unknown_format:'变换格式未识别'
  };
  const title = key => Object.hasOwn(names,key) ? names[key] : shown(key);
  const numberOf = n => count(n) ? String(n) : '未评估';
  const where = s => object(s) && text(s.file) && count(s.line) && s.line > 0
    ? shown(s.file) + ' · 第 ' + s.line + ' 行' : '来源未提供';
  const fields = { x:'X',y:'Y',rotation:'旋转',length:'长度',name:'名称',layer_id:'层 ID',shape:'形状',width:'宽',height:'高' };
  const fieldList = a => a.map(k => fields[k]).join('、');
  const numberFields = ['pins_without_pad','pads_without_pin','duplicate_pins','duplicate_pads'];
  const numberExamples = numbers => numbers.length ? '（' + numbers.slice(0,3).map(shown).join('、') +
    (numbers.length > 3 ? ' 等' : '') + '）' : '';

  function device(r) {
    const symbol = r.symbol, pad = r.footprint, cmp = r.number_comparison;
    if (!text(r.id) || !text(r.status) || typeof r.attributes_available !== 'boolean' || !text(symbol?.status) || !text(pad?.status)) return null;
    const status = r.comparison_status;
    const established = r.status !== 'present' || !r.attributes_available ? 'unavailable_device' :
      symbol.status !== 'present' || pad.status !== 'present' ? 'unresolved_reference' :
      symbol.terminals === 0 || pad.terminals === 0 ? 'no_terminals' : null;
    if (established !== null ? status !== established : !['compared','uncertain_numbers','no_numbered_pads'].includes(status)) return null;
    if ([symbol,pad].some(p => p.status === 'present' && !count(p.terminals)) ||
        pad.status === 'present' && (!count(pad.unnumbered) || pad.unnumbered > pad.terminals) ||
        status === 'no_numbered_pads' && pad.terminals !== pad.unnumbered) return null;
    const details = [];
    if (r.comparison_status === 'compared') {
      if (r.status !== 'present' || r.attributes_available !== true || symbol.status !== 'present' || pad.status !== 'present' ||
          !object(cmp) || !numberFields.every(k => Array.isArray(cmp[k])) ||
          !count(cmp.unnumbered_pins) || cmp.unnumbered_pads !== pad.unnumbered || !count(pad.unnumbered)) return null;
      details.push('引脚无对应焊盘 ' + cmp.pins_without_pad.length + ' 个编号' + numberExamples(cmp.pins_without_pad),
        '焊盘无对应引脚 ' + cmp.pads_without_pin.length + ' 个编号' + numberExamples(cmp.pads_without_pin),
        '重复编号 · 引脚 ' + cmp.duplicate_pins.length + ' / 焊盘 ' + cmp.duplicate_pads.length,
        '未编号 · 引脚 ' + cmp.unnumbered_pins + ' / 焊盘 ' + cmp.unnumbered_pads);
    } else {
      if (cmp !== null || !['uncertain_numbers','no_numbered_pads','no_terminals','unresolved_reference','unavailable_device'].includes(r.comparison_status)) return null;
      details.push('未完成编号对照',title(r.comparison_status));
      if (count(pad.unnumbered)) details.push('未编号焊盘 ' + pad.unnumbered);
    }
    return [[shown(r.title),shown(r.id),title(r.status)],
      ['符号 ' + shown(symbol.id) + ' · ' + title(symbol.status), '封装 ' + shown(pad.id) + ' · ' + title(pad.status)], details];
  }

  function terminal(r, pin) {
    const statuses = ['present','missing','ambiguous','invalid'];
    if (!text(r.document_id) || !text(r.document_status) || !statuses.includes(r.number_status) ||
        (r.number_status === 'present' ? !text(r.number) : r.number !== null) ||
        !statuses.includes(r.coordinate_status)) return null;
    const number = r.number_status === 'present' ? shown(r.number) :
      r.number_status === 'missing' ? '未编号' : '编号' + title(r.number_status);
    const position = r.coordinate_status === 'present';
    if (position ? ![r.x,r.y].every(Number.isFinite) : r.x != null || r.y != null) return null;
    return [[number, '原语 ' + shown(r.id)], [shown(r.document_id), title(r.document_status),where(r.source)],
      [position ? '(' + r.x + ', ' + r.y + ') ' + (pin ? '× 10 mil' : 'mil') : '坐标' + title(r.coordinate_status),
        pin ? '符号单元 ' + shown(r.part_id) : '层 ID ' + shown(r.layer_id)]];
  }

  function side(m, s, name) {
    if (!text(s?.device_id) || !hash(s.sha256) || !text(s.status) || !count(s.issues)) return false;
    m.facts.push([name + '器件', shown(s.device_id) + ' · ' + title(s.status)]);
    m.notes.push(name + '工程 SHA-256 · ' + s.sha256);
    for (const [key, label] of [['symbol','引脚'],['footprint','焊盘']]) {
      const p = s[key];
      if (!text(p?.status) || !['terminal_count','distinct_numbers','duplicate_numbers','uncertain_numbers'].every(k => count(p[k]) || p[k] === null)) return false;
      const available = p.status === 'present' && count(p.terminal_count) && p.terminal_count > 0;
      if ((p.status === 'present') !== count(p.terminal_count) ||
          !['distinct_numbers','duplicate_numbers','uncertain_numbers'].every(k => available ? count(p[k]) : p[k] === null)) return false;
      if (available && (p.distinct_numbers + p.uncertain_numbers > p.terminal_count || p.duplicate_numbers > p.distinct_numbers)) return false;
      let line = name + label + ' · ' + title(p.status) + ' · ' + shown(p.id) + ' · 端子数 ' + numberOf(p.terminal_count) +
        ' / 不确定编号 ' + numberOf(p.uncertain_numbers);
      if (key === 'footprint' && p.status === 'present') {
        if (!count(p.unnumbered) || p.unnumbered + (p.distinct_numbers ?? 0) + (p.uncertain_numbers ?? 0) > p.terminal_count) return false;
        line += ' / 未编号 ' + p.unnumbered;
      }
      m.notes.push(line);
    }
    if (s.issues) m.warnings.push(name + '有 ' + s.issues + ' 条待核对记录，可查看 issues。');
    return true;
  }

  const complete = s => s.distinct_numbers > 0 && s.uncertain_numbers === 0;
  function numberRow(r, v) {
    const cells = [];
    let known = true;
    for (const which of ['before','after']) {
      const s = v[which], n = r[which];
      if (!object(n) || ![n.pins,n.pads].every(x => x === null || count(x))) return null;
      const covered = complete(s.symbol) && complete(s.footprint);
      known &&= covered;
      const state = n.pins > 1 || n.pads > 1 ? 'duplicate' : !covered ? 'uncertain' :
        n.pins && n.pads ? 'one_each' : n.pins ? 'pin_only' : n.pads ? 'pad_only' : 'absent';
      if (state !== n.status || (n.pins === null) !== (s.symbol.distinct_numbers === null) ||
          (n.pads === null) !== (s.footprint.distinct_numbers === null)) return null;
      cells.push([title(n.status),'引脚 ' + numberOf(n.pins) + ' / 焊盘 ' + numberOf(n.pads)]);
    }
    const changed = r.before.pins !== r.after.pins || r.before.pads !== r.after.pads;
    if (!text(r.number) || r.counts_changed !== (known ? changed : null)) return null;
    return [[shown(r.number)], ...cells, [known ? (changed ? '计数有变化' : '计数相同') : '数量差异未确定']];
  }

  function pair(r, v) {
    const pin = v.view === 'pins', part = pin ? 'symbol' : 'footprint';
    const a = r.before_count, b = r.after_count, changes = r.changed_fields, unknown = r.unknown_fields;
    if (!text(r.number) || ![a,b].every(n => count(n) || n === null) ||
        ![changes,unknown].every(arr => Array.isArray(arr) && arr.length <= 7 && arr.every(k => Object.hasOwn(fields,k)))) return null;
    if ((a === 1 ? !object(r.before) : r.before !== null) || (b === 1 ? !object(r.after) : r.after !== null) ||
        (a === null) !== (v.before[part].distinct_numbers === null) || (b === null) !== (v.after[part].distinct_numbers === null) ||
        new Set([...changes,...unknown]).size !== changes.length + unknown.length) return null;
    const incomplete = !complete(v.before[part]) || !complete(v.after[part]);
    const more = [r.before,r.after].some(t => t?.part_resolved === false || t?.additional_geometry === true);
    const state = a > 1 || b > 1 ? 'duplicate' : incomplete ? 'uncertain' :
      a === 1 && b === 1 ? (changes.length ? 'changed' : unknown.length || more ? 'uncertain' : 'same_fields') :
      a === 1 ? 'before_only' : b === 1 ? 'after_only' : null;
    const relevant = pin ? ['x','y','rotation','length','name'] : ['x','y','rotation','layer_id','shape','width','height'];
    if (!state || state !== r.status || [...changes,...unknown].some(k => !relevant.includes(k)) ||
        (changes.length || unknown.length) && (incomplete || a !== 1 || b !== 1) ||
        changes.some(k => r.before?.[k] == null || r.after?.[k] == null || r.before[k] === r.after[k]) ||
        state === 'same_fields' && relevant.some(k => r.before[k] == null || r.before[k] !== r.after[k])) return null;
    const detail = [title(state)];
    if (changes.length) detail.push('有差异 · ' + fieldList(changes));
    if (unknown.length) detail.push('无法比较 · ' + fieldList(unknown));
    if (more) detail.push(pin ? '符号单元未解析' : '含未比较的附加几何');
    const evidence = (n,t) => {
      const lines = [numberOf(n)];
      if (t) {
        lines.push(where(t.source));
        for (const k of changes) {
          const raw = t[k], unit = k === 'rotation' ? '°' : ['x','y','width','height','length'].includes(k) ? (pin ? ' × 10 mil' : ' mil') : '';
          lines.push(fields[k] + ' · ' + (Number.isFinite(raw) ? String(raw) + unit : shown(raw)));
        }
      }
      return lines;
    };
    return [[shown(r.number)], evidence(a,r.before), evidence(b,r.after), detail];
  }

  function issue(r) {
    const kinds = {PIN:'引脚',PAD:'焊盘',attribute:'属性',symbol:'符号',device:'器件',footprint:'封装'};
    if (!['before','after'].includes(r.side) || !Object.hasOwn(kinds,r.kind) || !text(r.reason)) return null;
    if (r.reason === 'unnumbered_pad' && (r.kind !== 'PAD' || r.number_status !== 'missing') ||
        r.reason === 'unavailable_number' && !['missing','invalid','ambiguous','oversized'].includes(r.number_status)) return null;
    return [[r.side === 'before' ? '前项' : '后项',kinds[r.kind]], [title(r.reason),
      ...(text(r.number_status) ? ['编号状态 · ' + title(r.number_status)] : [])],
      [text(r.number) ? '编号 ' + shown(r.number) : '文档 ' + shown(r.document_id ?? r.source?.document_id),
        ...(r.source?.id != null ? ['原语 ' + shown(r.source.id)] : []), where(r.source)]];
  }

  const slots=v=>Array.isArray(v)&&v.length===9&&v.every(Number.isFinite);
  function declaration(r) {
    if(!text(r.id)||!text(r.model_status)||!text(r.transform_format)||r.geometry_checked!==false||
        r.rotation_order_verified!==false||r.assembly_verified!==false)return null;
    const values=r.raw_parameters, valid=r.transform_format==='nine_numbers';
    if(valid?!slots(values):values!==null)return null;
    const detail=valid?['尺寸字段 '+values.slice(0,3).join(' / '),'旋转字段 '+values.slice(3,6).join(' / '),
      '偏移字段 '+values.slice(6).join(' / ')]:[title(r.transform_format)];
    if(valid&&values.slice(0,3).some(n=>n<=0))detail.push('含非正尺寸字段，需核对原始模型');
    return [[shown(r.title),shown(r.id)],[shown(r.model_id),shown(r.model_title),title(r.model_status)],detail];
  }
  function modelDiff(r) {
    const keys={'3D Model':'模型引用','3D Model Title':'模型名称','3D Model Transform':'变换参数'};
    if(!Object.hasOwn(keys,r.key)||!text(r.status)||!text(r.before?.status)||!text(r.after?.status))return null;
    const transform=r.key==='3D Model Transform', detail=[title(r.status)];
    const show=v=>v.status!=='present'?[title(v.status)]:transform?
      [v.raw_parameters.join(' / ')]:[shown(v.value)];
    if(transform){
      for(const v of [r.before,r.after])if(v.status==='present'&&
        (!slots(v.raw_parameters)||v.rotation_order_verified!==false||v.assembly_verified!==false))return null;
      if(r.before.status==='present'&&r.after.status==='present'){
        const changed=r.before.raw_parameters.flatMap((a,i)=>a===r.after.raw_parameters[i]?[]:[i+1]);
        if((changed.length?'changed':'same_fields')!==r.status)return null;
        if(changed.length)detail.push('变化位置 '+changed.join('、'));
      }
    }
    return [[keys[r.key]],show(r.before),show(r.after),detail];
  }

  function libraryResult(id, v) {
    const local = id === 'file.library';
    if ((!local && id !== 'file.compare_library') || !object(v) || ['issue','error','code','state'].some(k=>Object.hasOwn(v,k)) ||
        v.ok === false || !count(v.offset) || !count(v.total) || !Array.isArray(v.items) || v.items.length > 100 ||
        !v.items.every(object) || v.units?.pins !== '10 mil' || v.units.pads !== 'mil') return null;
    const end = v.offset + v.items.length;
    if ((v.items.length ? end > v.total : v.offset < v.total) || v.next_offset !== (end < v.total ? end : null)) return null;
    const defs = local ? {
      models:['模型声明',['器件','引用 / 名称','文件原始参数'],declaration],
      devices:['内嵌器件编号对照',['器件 / 状态','符号 / 封装','编号对照'],device],
      pins:['符号引脚',['编号 / 原语','符号 / 来源','局部坐标 / 单元'],r=>terminal(r,true)],
      pads:['封装焊盘',['编号 / 原语','封装 / 来源','局部坐标 / 层'],r=>terminal(r,false)]
    } : {
      models:['模型字段对照',['字段','前项','后项','差异'],modelDiff],
      numbers:['两项器件的编号计数',['编号','前项','后项','计数差异'],numberRow],
      pins:['同编号引脚字段对照',['编号','前项数量 / 来源','后项数量 / 来源','比较结果'],pair],
      pads:['同编号焊盘字段对照',['编号','前项数量 / 来源','后项数量 / 来源','比较结果'],pair],
      issues:['内嵌器件待核对项',['归属','原因','对象 / 来源'],issue]
    };
    if (!Object.hasOwn(defs,v.view)) return null;
    const [caption,headers,format] = defs[v.view];
    const m = {title:caption,headers,rows:[],facts:[],notes:[],warnings:[],subject:'',
      range:v.items.length ? '第 ' + (v.offset+1) + '–' + end + ' 项 / 共 ' + v.total + ' 项' : '本次 0 项 / 共 ' + v.total + ' 项'};
    if (local) {
      if (!hash(v.project?.sha256) || !text(v.project.entry) || v.units.rotation !== 'deg') return null;
      m.subject = shown(v.project.name) + ' · ' + shown(v.project.entry);
      m.notes.push('文件快照 SHA-256 · ' + v.project.sha256);
    } else if (v.units.stored_rotation !== 'deg' || !side(m,v.before,'前项') || !side(m,v.after,'后项')) return null;
    if(v.view==='models')m.warnings.push('按文件原始顺序显示，参数位置从 1 开始。未加载模型，也未核实旋转轴顺序、单位、实际尺寸和装配。');
    else m.notes.push('编号保留前导零，符号统计含所有单元。未编号焊盘的用途未知。编号或已比较字段相同，仍需另行核实装配。');
    for (const row of v.items) {
      const cells = format(row,v);
      if (!cells) return null;
      m.rows.push(cells);
    }
    return m;
  }
  if (typeof module !== 'undefined') module.exports = { libraryResult };
  if (typeof window !== 'undefined') window.libraryResult = libraryResult;
})();
