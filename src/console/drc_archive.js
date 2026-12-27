(() => {
  'use strict';
  const obj=x=>!!x && typeof x==='object' && !Array.isArray(x);
  const text=x=>typeof x==='string' && x.trim().length>0;
  const count=n=>Number.isSafeInteger(n) && n>=0;
  const digest=x=>text(x) && /^[0-9a-f]{64}$/.test(x);
  const states={observed:'单次观察',appeared:'新出现',persisted:'仍有',disappeared:'本次未见',unknown:'证据不足'};
  const reasons={single_observation:'仅本次',same_rule_and_object_set:'同一规则和对象',
    only_in_current_observation:'仅见于本次',only_in_previous_observation:'仅见于上次',
    native_check_incomplete:'原生检查明细不完整',duplicate_identity:'身份重复',
    identity_unavailable:'无法确认对象身份',unresolved_matching_rule:'同类记录无法唯一对应'};
  const show=x=>typeof x==='string'?x.length>120?x.slice(0,119)+'…':x===''?'明确为空':x:'—';
  function meta(a) {
    if (!obj(a) || !text(a.project_id) || !text(a.editor_version) || !text(a.mode) ||
        !count(a.captured_at) || !a.captured_at || !digest(a.source_revision) || !digest(a.result_digest) ||
        !count(a.detail_count) || typeof a.comparison_complete!=='boolean') return false;
    const d=a.document;
    if (d?.kind==='schematic') return text(d.page_id) && text(d.schematic_id) &&
      a.native_scope==='current_schematic' && a.source_guard_scope==='active_page_only' &&
      a.native?.method==='schematic_strict_details_gate_details' && typeof a.native.gate_passed==='boolean';
    return d?.kind==='pcb' && text(d.pcb_id) && a.native_scope==='active_pcb' && a.source_guard_scope==='active_pcb' &&
      a.native?.method==='pcb_fresh_detailed_readback' && text(a.native.state);
  }
  function receipt(v,a) {
    const r=v?.archive,e=v?.editor;
    if (!obj(a) || !meta(r) || v.issue || v.error || v.code || v.ok===false || !digest(v.sha256) ||
        v.format!=='jlceda_drc_observation_v1' || !count(v.bytes) || !v.bytes ||
        v.file_verified!==true || v.design_saved!==false || v.design_modified!==false ||
        !text(a.output) || v.output!==a.output || !text(e?.project) || e.project!==a.project ||
        e.project_id!==a.project_id || e.project_id!==r.project_id || !digest(e.window_id) ||
        a.window_id!=null && a.window_id!==e.window_id || e.mode!==r.mode || e.editor_version!==r.editor_version ||
        (r.document.kind==='pcb' ? a.page_id!=null || a.pcb_id!==r.document.pcb_id :
          a.pcb_id!=null || a.page_id!==r.document.page_id)) return null;
    const pcb=r.document.kind==='pcb';
    const native=pcb?({passed:'通过',failed:'未通过'}[r.native.state]??'待复核'):r.native.gate_passed?'严格判定通过':'严格判定未通过';
    return {title:'DRC 观察已写出并读回',rows:[['原生范围',pcb?'活动 PCB':'当前原理图'],['原生判定',native],
      ['留档明细',r.detail_count],['文件',v.output],['SHA-256',v.sha256]],
      note:(r.comparison_complete?'':'检查明细不完整，差异按证据不足处理。')+
        (pcb?'PCB 检查缓存已刷新。':'仅复核活动页源码。')+'请另存摘要，核对时不需要重新运行 DRC。',
      tone:r.comparison_complete?'neutral':'warn'};
  }
  function compare(v,a) {
    if (!obj(a) || !obj(v) || v.code || v.issue || v.error || v.ok===false ||
        !meta(v.current) || !text(a.current?.path) || !digest(v.current_sha256) || a.current.sha256!==v.current_sha256 ||
        !digest(v.snapshot_id) || a.expected_snapshot!=null && a.expected_snapshot!==v.snapshot_id ||
        v.change_scope?.file_digest_verified!==true || v.change_scope.design_saved!==false || v.change_scope.design_modified!==false ||
        v.change_scope.native_check_rerun!==false || v.change_scope.fix_verified!==false ||
        !obj(v.summary) || !Object.keys(states).every(k=>count(v.summary[k]))) return null;
    const c=v.current,p=v.previous,paired=a.previous!=null;
    if (paired) {
      if(!meta(p) || !text(a.previous.path) || !digest(v.previous_sha256) || a.previous.sha256!==v.previous_sha256 ||
          !['mode','project_id','editor_version'].every(k=>c[k]===p[k]) ||
          !['kind','schematic_id','page_id','pcb_id'].every(k=>c.document[k]===p.document[k])) return null;
    } else if (p!=null || v.previous_sha256!=null) return null;
    const limit=a.limit??20, n=v.items?.length, end=v.offset+n, s=v.summary;
    if (!count(v.total) || !count(v.offset) || v.offset!==(a.offset??0) || v.offset>0 && !digest(a.expected_snapshot) ||
        !Array.isArray(v.items) || !count(limit) || limit<1 || limit>100 || n>limit ||
        (n?end>v.total:v.offset<v.total) || v.next_offset!==(end<v.total?end:null) ||
        (paired?s.observed>0:s.appeared+s.persisted+s.disappeared>0)) return null;
    const complete=c.comparison_complete && (!paired || p.comparison_complete);
    const m={title:paired?'DRC 前后对照':'DRC 留档明细',subject:(c.document.kind==='pcb'?'PCB · ':'原理图 · ')+
        show(c.document.pcb_id??c.document.schematic_id),range:'筛选后 '+v.total+' 项'+(n && n<v.total?' · '+(v.offset+1)+'–'+end:''),
      facts:[],warnings:[],notes:['统计包含筛选前的全部观察。未重新运行检查。'],headers:['状态与依据','规则 / 网络','对象标识','上次 / 本次'],rows:[]};
    for (const k of paired?['appeared','persisted','disappeared','unknown']:['observed','unknown'])m.facts.push([states[k],s[k]]);
    if (paired) {
      m.notes.push('本次未见只表示原生记录中没有相同的规则与对象，不能据此断定已修复。');
      if (p.captured_at>c.captured_at) m.warnings.push('上次文件的采集时间较晚，请核对两份留档的方向。');
      if (v.current_sha256===v.previous_sha256)m.warnings.push('两份文件摘要相同。');
    }
    if (!complete) m.warnings.push('检查结果缺少完整明细，不能据此判定新增或消失。');
    if (c.document.kind==='schematic')m.notes.push('原生检查针对当前原理图，源码核对只覆盖活动图页。');
    for (const r of v.items) {
      if (!obj(r) || !Object.hasOwn(states,r.status) || !s[r.status] || !Object.hasOwn(reasons,r.reason) ||
          a.status!=null && r.status!==a.status || !complete && r.status!=='unknown' ||
          ![r.previous_count,r.current_count].every(x=>x===null || count(x))) return null;
      const row=r.current??r.previous,objects=row?.objects??[];
      if (!Array.isArray(objects) || !objects.every(x=>text(x?.id))) return null;
      const ids=objects.slice(0,5).map(o=>(o.verified?'':'待核实 · ')+show(o.id)+(o.sheet?' · '+show(o.sheet):''));
      if(objects.length>5) ids.push('另有 '+(objects.length-5)+' 个对象');
      const nets=[...new Set([row?.net,...objects.map(o=>o.net)].filter(x=>typeof x==='string'))].slice(0,4);
      m.rows.push([[states[r.status],reasons[r.reason]],[show(row?.rule),...nets.map(show)],ids.length?ids:['—'],
        [(r.previous_count??'—')+' / '+(r.current_count??'—')]]);
    }
    return m;
  }
  function next(v,a) {
    if (!compare(v,a) || v.next_offset===null ||
        !Object.keys(a).every(k=>['current','previous','rule','net','object_id','status','limit','offset','expected_snapshot'].includes(k))) return null;
    return {...a,offset:v.next_offset,expected_snapshot:v.snapshot_id};
  }
  const api=Object.freeze({receipt,compare,next});
  if(typeof window==='undefined')module.exports=api;
  else window.drcArchive=api;
})();
