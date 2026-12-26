(() => {
  'use strict';

  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = s => typeof s === 'string' && s.trim().length > 0;
  const count = n => Number.isSafeInteger(n) && n >= 0;
  const states = { passed: '通过', failed: '未通过', notChecked: '尚未检查', checking: '检查中', incomplete: '不完整' };
  const issues = {
    incomplete_drc: '宿主未能执行全部规则。此次调用没有返回可核对的完整结论。',
    drc_result_changed: '刷新结果与紧接着读回的缓存不同，无法确认本次检查结论。',
    drc_source_changed: '检查期间板源内容发生变化，无法确认此次结果对应的板状态。',
    drc_batch_changed: '续页与上一批观察不一致。请从偏移量 0 重新读取缓存，再查看新批次的明细。',
    drc_source_unavailable: '未能核实当前板的源文档，无法确认检查结果。',
    drc_unavailable: '宿主未能返回板源或原生检查结果。',
    drc_too_large: '板源、检查明细或请求的页面超出读取上限。此次没有可展示的结论。',
    invalid_drc: '宿主返回的检查数据无法核实。',
    drc_digest_unavailable: '未能生成板源与检查结果的指纹，无法确认此次结果。',
    pcb_changed: '活动 PCB 或标签页与请求不符，无法确认此次结果。',
    cli_timeout: '宿主未在时限内返回结果，检查是否完成尚不明确。'
  };
  const short = value => {
    if (!text(value)) return '';
    if (/\bdata:/i.test(value)) return '数据内容已省略';
    const s = value.trim().replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, ' ');
    return s.length > 120 ? s.slice(0, 119) + '…' : s;
  };
  function interrupted(v) {
    // The desktop bridge rejects an Error. Its IPC response also has an explicit failure envelope.
    const error = v.ok === false ? v.error : v.name === 'Error' && text(v.message) ? v : null;
    if (!error || !text(error.code) || error.notSent === true || error.not_sent === true ||
        !Object.hasOwn(issues, error.code) || ['items', 'passed', 'state', 'batch_id'].some(k => Object.hasOwn(v, k))) return null;
    return { title: 'PCB 规则检查未取得结果', subject: '', range: '', headers: [], facts: [], notes: [],
      warnings: [issues[error.code]], rows: [] };
  }

  function violation(r) {
    if (!object(r) || !text(r.globalIndex)) return null;
    const rule = [short(r.ruleName) || '规则名称未提供'];
    if (text(r.errorType)) rule.push('类型 ' + short(r.errorType));
    const objects = [];
    for (const [id, kind] of [[r.obj1, r.obj1Type], [r.obj2, r.obj2Type]]) {
      if (text(id)) objects.push(short(id) + (text(kind) ? '（' + short(kind) + '）' : ''));
    }
    const location = [];
    if (Number.isFinite(r.position?.x) && Number.isFinite(r.position?.y))
      location.push('坐标 (' + r.position.x + ', ' + r.position.y + ')');
    if (Array.isArray(r.layerIds) && r.layerIds.length && r.layerIds.every(Number.isSafeInteger)) {
      location.push('层号 ' + r.layerIds.slice(0, 8).join('、') + (r.layerIds.length > 8 ? ' 等 ' + r.layerIds.length + ' 个' : ''));
    }
    if (Number.isFinite(r.clearance)) location.push('原生间距 ' + r.clearance);
    if (Number.isFinite(r.minDistance)) location.push('原生最小距离 ' + r.minDistance);
    return [[short(r.globalIndex)], rule, [short(r.explanation) || '说明未提供'],
      objects.length ? objects : ['对象未提供'], location.length ? location : ['位置与尺寸未知']];
  }

  function drcResult(action, v) {
    if (action !== 'pcb.drc' || !object(v)) return null;
    if (v.ok === false || v.name === 'Error') return interrupted(v);
    if (v.issue || v.error || !text(v.state) || !Object.hasOwn(states, v.state) || v.source_stable !== true ||
        !text(v.pcb?.id) || !text(v.editor?.project_id) || !text(v.editor.project) ||
        ![v.total, v.offset, v.reported_violations, v.failed_rules].every(count) ||
        !Array.isArray(v.items) || v.items.length > 100 || !(v.checked_at === null || count(v.checked_at))) return null;
    const fresh = v.mode === 'run';
    if ((!fresh && v.mode !== 'last') || (fresh && v.offset !== 0) ||
        v.result_scope !== (fresh ? 'fresh_run' : 'cached_unattributed')) return null;
    const timed = v.checked_at > 0;
    const end = v.offset + v.items.length;
    if (timed ? typeof v.batch_id !== 'string' || !/^[a-f0-9]{64}$/.test(v.batch_id) : v.batch_id !== null || v.offset !== 0) return null;
    if ((v.items.length ? end > v.total : v.offset < v.total) || v.next_offset !== (timed && end < v.total ? end : null) ||
        v.detail_count_matches !== (v.reported_violations === v.total)) return null;
    let expected = null;
    if (fresh && v.failed_rules === 0 && v.detail_count_matches) {
      if (v.state === 'passed' && v.total === 0) expected = true;
      if (v.state === 'failed' && v.total > 0) expected = false;
    }
    if (v.passed !== expected) return null;

    const m = { title: fresh ? '本次 PCB 规则检查' : 'PCB 原生检查缓存',
      subject: '读取时的工程与 PCB · ' + [v.editor.project, v.pcb.name, v.pcb.id].filter(text).map(short).join(' · '),
      range: v.items.length ? '明细 ' + (v.offset + 1) + '–' + end + ' / ' + v.total : '本页无明细',
      facts: [[fresh ? '本次检查结论' : '当前板检查结论', fresh ?
        (v.passed === true ? '通过' : v.passed === false ? '发现违规' : '无法判定') : '此次仅查看缓存'],
        [fresh ? '宿主原生状态' : '缓存记录的状态', states[v.state]], ['原生报告违规数', String(v.reported_violations)],
        ['可读取明细总数', String(v.total)], ['执行失败的规则数', String(v.failed_rules)],
        ['原生检查时间戳', timed ? String(v.checked_at) : '未知']],
      headers: ['违规 ID', '规则', '宿主说明', '关联对象', '原生位置与尺寸'], rows: [], notes: [], warnings: [] };
    if (!fresh) m.warnings.push('宿主未提供这份缓存最初对哪块板、哪个版本执行检查的证据。');
    if (v.state === 'incomplete' || v.failed_rules > 0) m.warnings.push('部分规则未完成，已返回的明细可能只覆盖部分违规。');
    else if (v.state === 'checking' || v.state === 'notChecked') m.notes.push('宿主尚未给出已完成的检查状态。');
    if (!v.detail_count_matches) m.warnings.push('原生报告违规数与可读取明细总数不同，翻页范围按可读取的明细计算。');
    if (fresh && v.passed === null && v.failed_rules === 0 && ['passed','failed'].includes(v.state) && v.detail_count_matches)
      m.warnings.push('原生状态与违规数不一致，本次检查结论待核实。');
    if (!timed) m.notes.push('宿主未提供可用的检查时间戳，本次仅能查看首页。');
    if (v.next_offset !== null) {
      m.notes.push('读取下一页请使用 mode=last、offset=' + v.next_offset + ' 和 batch_id=' + v.batch_id + '。');
    } else if (!v.items.length && v.total) m.notes.push('当前偏移量已超出可读取明细范围。');
    for (const item of v.items) {
      const row = violation(item);
      if (!row) return null;
      m.rows.push(row);
    }
    if (v.items.some(r => Number.isFinite(r.position?.x) && Number.isFinite(r.position?.y) ||
        Number.isFinite(r.clearance) || Number.isFinite(r.minDistance)))
      m.notes.push('坐标和距离按原生返回值显示，结果未注明其单位。');
    return m;
  }

  if (typeof window !== 'undefined') window.drcResult = drcResult;
  if (typeof module !== 'undefined' && module.exports) module.exports = { drcResult };
})();
