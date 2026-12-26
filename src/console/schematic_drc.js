(() => {
  'use strict';

  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = s => typeof s === 'string' && !!s.trim();
  const integer = (n,max) => Number.isInteger(n) && n >= 0 && n <= max;
  const digest = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
  const short = s => {
    if (!text(s)) return '';
    if (/\bdata:/i.test(s)) return '数据内容已省略';
    const clean = s.trim().replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]+/g, ' ');
    return clean.length > 120 ? clean.slice(0,119) + '…' : clean;
  };

  // Keep the strict native boolean separate from the combined conclusion,
  // including pages past the end of a nonempty report.
  function valid(v) {
    if (!object(v) || v.ok === false || ['issue','error','code','state','pcb','result_scope'].some(k => Object.hasOwn(v,k))
        || !text(v.editor?.project) || !text(v.editor.project_id) || !text(v.page?.id) || !text(v.page.schematic_id)
        || v.native_scope !== 'current_schematic' || v.source_guard_scope !== 'active_page_only'
        || v.same_native_run !== false || v.details_rechecked !== true || v.pagination !== 'rerun_and_match_batch'
        || !digest(v.batch_id) || typeof v.gate_passed !== 'boolean'
        || !integer(v.total,32768) || !integer(v.offset,4294967295) || !Array.isArray(v.items)
        || v.items.length > 100 || !v.items.every(g => object(g) && Object.keys(g).length > 0)) return false;
    const end = v.offset + v.items.length;
    if ((v.items.length ? end > v.total : v.offset < v.total)
        || v.next_offset !== (end < v.total ? end : null)) return false;
    if (!v.gate_passed) return v.passed === false && v.passed_basis === 'native_gate_failed';
    return v.total === 0
      ? v.passed === true && v.passed_basis === 'native_gate_passed_and_details_empty'
      : v.passed === null && v.passed_basis === 'native_gate_passed_with_detail_groups';
  }

  // Only copy parameters understood by schematic.drc. Unlike PCB continuation,
  // this dispatch reruns the native checks; there is no cached-result mode.
  function nextSchematicDrc(args, v) {
    if (!object(args) || !valid(v) || v.next_offset === null ||
        Object.keys(args).some(k => !['project','project_id','window_id','page_id','batch_id','offset','limit'].includes(k)) ||
        args.project !== v.editor.project || (args.project_id != null && args.project_id !== v.editor.project_id) ||
        (args.window_id!=null && args.window_id!==v.editor.window_id) ||
        (v.editor.window_id!=null && !digest(v.editor.window_id)) ||
        (args.page_id != null && args.page_id !== v.page.id) || (args.batch_id != null && args.batch_id !== v.batch_id) ||
        (v.offset && args.batch_id == null) || (args.offset === undefined ? 0 : args.offset) !== v.offset ||
        (args.limit === undefined ? 20 : args.limit) !== v.items.length) return null;
    return { ...args, project_id:v.editor.project_id, ...(v.editor.window_id?{window_id:v.editor.window_id}:{}), page_id:v.page.id, batch_id:v.batch_id, offset:v.next_offset };
  }

  const issues = {
    drc_source_changed:'检查期间活动图页的源内容发生变化。请从偏移量 0 重新检查。',
    drc_source_unavailable:'无法核对活动图页的源内容，请核对图页和当前编辑器。',
    drc_result_changed:'严格检查前后两份明细不同，无法合并结论。请从偏移量 0 重新检查。',
    drc_batch_changed:'重新检查与原批次不匹配。请清空 batch_id，将偏移量设为 0 后重新检查。',
    drc_unavailable:'宿主未能完整返回原理图检查结果。',
    invalid_drc:'宿主的严格检查结果或明细格式无法核对。',
    drc_too_large:'活动图页源、完整报告或本页明细超出读取上限。可尝试减少每页分组数。',
    drc_digest_unavailable:'未能生成活动图页源或检查明细的内容指纹。',
    no_active_page:'请先在目标工程中打开需要检查的原理图页。',
    page_changed:'活动图页或标签页与请求不符。请重新核对目标。',
    cli_timeout:'等待桌面编辑器超时，本次检查是否完成尚不明确。'
  };
  function interrupted(v) {
    const err = v.ok === false ? v.error : v.name === 'Error' && text(v.message) ? v : null;
    if (!object(err) || !text(err.code) || !Object.hasOwn(issues,err.code) || err.notSent || err.not_sent ||
        ['passed','gate_passed','passed_basis','items','total','batch_id'].some(k => Object.hasOwn(v,k))) return null;
    return { title:'原理图规则检查未取得结果', subject:'', range:'', facts:[], notes:[],
      warnings:[issues[err.code]], headers:[], rows:[] };
  }

  // Native groups are opaque objects. Do not flatten their children or treat
  // unknown fields, group names or array sizes as a count of violations.
  function groupRow(g, index) {
    const labels = [], fields = Object.keys(g);
    for (const k of ['group','rule','ruleName','name','type','message']) {
      if (Object.hasOwn(g,k) && text(g[k])) labels.push(k + ' · ' + short(g[k]));
      if (labels.length === 2) break;
    }
    const arrays = fields.filter(k => Array.isArray(g[k]));
    const structure = ['顶层字段 ' + fields.length + ' 项'];
    if (arrays.length) structure.push('数组 ' + arrays.length + ' 个，合计 ' +
      arrays.reduce((sum,k) => sum + g[k].length, 0) + ' 项');
    return [[String(index)], labels.length ? labels : ['见原始 JSON'], structure];
  }

  function schematicDrcResult(id, v) {
    if (id !== 'schematic.drc' || !object(v)) return null;
    if (v.ok === false || v.name === 'Error') return interrupted(v);
    if (!valid(v)) return null;

    const conclusion = v.passed === null ? '待核实' : v.passed ? '通过' : '未通过';
    const page = [v.page.name,v.page.id].filter(text).map(short).join(' · ');
    const range = v.items.length ? '明细分组 ' + (v.offset + 1) + '–' + (v.offset + v.items.length) + ' / ' + v.total :
      v.total ? '偏移量超出分组范围' : '无明细分组';
    const m = { title:'原理图原生规则检查', range,
      subject:'工程 ' + short(v.editor.project) + ' · 原理图 ' + short(v.page.schematic_id) + ' · 活动图页 ' + page,
      facts:[['综合结论',conclusion],['原生严格检查',v.gate_passed ? '通过' : '未通过'],['顶层明细分组',String(v.total)]],
      warnings:[], notes:[
        '原生规则检查覆盖当前原理图。源内容核对仅限活动图页，其他图页的源内容未核对。',
        '严格判定前后各读取一次完整明细，分组内容与顺序一致。无法证明这些观察来自同一次原生检查。'
      ],
      headers:['分组序号','宿主字段摘录','分组结构'], rows:v.items.map((g,i) => groupRow(g,v.offset+i+1)) };
    if (v.passed === null) m.warnings.push('严格检查通过，仍有明细分组。综合结论待核实（passed=null），请查看原始明细。');
    if (!v.gate_passed && !v.total) m.warnings.push('严格检查未通过，宿主未返回明细分组。');
    if (v.total) m.notes.push('按原生顶层分组分页。分组数和数组项数均不能当作违规条数，完整内容见原始 JSON。');
    if (v.next_offset !== null) {
      m.notes.push('翻页将重新运行检查，仅在窗口、活动图页、页源、严格判定和完整有序明细与上一批次一致时返回下一页。' +
        '请沿用 batch_id=' + v.batch_id + ' 和 offset=' + v.next_offset + '。');
    }
    return m;
  }

  if (typeof window !== 'undefined') Object.assign(window, { schematicDrcResult, nextSchematicDrc });
  if (typeof module !== 'undefined' && module.exports) module.exports = { schematicDrcResult, nextSchematicDrc };
})();
