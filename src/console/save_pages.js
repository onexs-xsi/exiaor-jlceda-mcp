(() => {
  'use strict';
  const reviewId='editor.review_pages', saveId='editor.save_pages';
  const obj=v=>!!v && typeof v==='object' && !Array.isArray(v);
  const text=v=>typeof v==='string' && !!v.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(v);
  const hash=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
  const exact=(v,keys)=>obj(v) && Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
  const same=(a,b)=>a===b || (Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((x,i)=>same(x,b[i]))) ||
    (obj(a) && exact(b,Object.keys(a)) && Object.keys(a).every(k=>same(a[k],b[k])));
  const clean=v=>obj(v) && !v.code && !v.issue && !v.error && v.ok!==false;
  const ids=v=>Array.isArray(v) && v.length>=2 && v.length<=12 && v.every(text) && new Set(v).size===v.length;
  const keys=['project','project_id','window_id','document_id','scope_id','page_ids'];
  const request=(r,saving=false)=>exact(r,saving?[...keys,'pages_sha256']:keys) &&
    text(r.project) && text(r.project_id) && hash(r.window_id) && hash(r.scope_id) && ids(r.page_ids) &&
    r.document_id===r.page_ids[0] && (!saving || hash(r.pages_sha256));
  const project=(editor,r)=>['project','project_id','window_id'].every(k=>editor?.[k]===r[k]);
  const context=c=>Object.fromEntries(['project','project_id','window_id','document_id','page_id','pcb_id','schematic_id']
    .map(k=>[k,c?.[k]??'']));
  const matches=(c,r,schematic)=>!c.pcb_id && (!c.page_id || c.page_id===r.document_id) &&
    (!schematic || !c.schematic_id || c.schematic_id===schematic) &&
    ['project','project_id','window_id','document_id'].every(k=>!c[k] || c[k]===r[k]);
  const freeze=v=>{
    if(obj(v)||Array.isArray(v)) {Object.values(v).forEach(freeze);Object.freeze(v);}
    return v;
  };
  const snapshot=v=>freeze(JSON.parse(JSON.stringify(v)));
  const validPlan=(id,expires,now)=>Number.isSafeInteger(expires) && expires>now && expires<=Math.floor(now)+600 &&
    typeof id==='string' && id.startsWith(expires+'-') && hash(id.slice(String(expires).length+1));

  // The editor returns the native tab order. Only the dispatch list moves
  // the active page to the front. No sorting or name-based joins.
  function scope(v,args,c) {
    const r=v?.review_request, a=v?.active;
    if(!clean(v) || v.state!=null || !request(r) || !project(v.editor,r) || !matches(context(c),r,a?.schematic_id) ||
        args?.project!==r.project || args.document_id!==r.document_id ||
        args.project_id!==r.project_id || args.window_id!=null && args.window_id!==r.window_id ||
        v.after_save!==(args.after_save??'stay') || !['stay','close','reopen'].includes(v.after_save) ||
        v.applied!==false || v.can_save!==false || v.isolated!==false || v.request!==null ||
        v.plan_id!==null || v.expires_unix!==null || v.all_tabs_identified!==true ||
        v.same_document_multiple_tabs!==false || v.unresolved_page_tabs!==0 || v.unresolved_pcb_tabs!==0 ||
        v.other_sources_verified!==false || v.unsaved_changes_known!==false || v.can_confirm_export_scope!==true ||
        !hash(v.revision) || r.scope_id!==v.scope_id || a?.kind!=='page' || a.id!==r.document_id ||
        a.active!==true || !text(a.schematic_id) || !Array.isArray(v.open_documents)) return null;
    const docs=v.open_documents;
    if(!docs.every(d=>['page','pcb'].includes(d?.kind) && text(d.id) && text(d.name) && text(d.tab_id) &&
        typeof d.active==='boolean' && (d.kind!=='page'||text(d.schematic_id))) ||
        new Set(docs.map(d=>d.tab_id)).size!==docs.length || !same(docs.filter(d=>d.active),[a])) return null;
    const siblings=docs.filter(d=>d.kind==='page' && d.schematic_id===a.schematic_id);
    const ordered=[a,...siblings.filter(d=>!d.active)];
    if(!same(siblings,v.related_documents) || !same(ordered.map(d=>d.id),r.page_ids) ||
        docs.filter(d=>r.page_ids.includes(d.id)).length!==ordered.length) return null;
    const pages=ordered.map(({id,name,tab_id})=>({id,name,tab_id}));
    return snapshot({id:reviewId,args:r,context:context(c),pages,schematic:a.schematic_id,
      revision:v.revision,after:v.after_save,others:docs.length-pages.length});
  }

  // The host verifies pages_sha256 against all fresh sources when applying.
  // Keep that field opaque and require an unchanged request throughout the UI.
  function review(v,args,c,previous,now=Date.now()/1000) {
    const r=v?.request, pages=v?.pages;
    if(!clean(v) || v.state!=null || !request(args) || !request(r,true) || !same({...args,pages_sha256:r.pages_sha256},r) ||
        !matches(context(c),r,previous?.schematic) || !project(v.editor,r) || v.scope_id!==r.scope_id ||
        v.saved!==false || v.sequential!==true || v.active_restored!==true || v.applied!==false ||
        !validPlan(v.plan_id,v.expires_unix,now) || !Array.isArray(pages) || pages.length!==r.page_ids.length ||
        !pages.every((p,i)=>exact(p,['id','tab_id','revision']) && p.id===r.page_ids[i] && text(p.tab_id) && hash(p.revision)) ||
        new Set(pages.map(p=>p.tab_id)).size!==pages.length) return null;
    if(previous && (!canSend(previous,reviewId,args,c,now) || previous.revision!==pages[0].revision ||
        pages.some((p,i)=>p.tab_id!==previous.pages[i]?.tab_id))) return null;
    return snapshot({id:saveId,args:{request:r,plan_id:v.plan_id},context:context(c),
      pages:pages.map((p,i)=>({...p,name:previous?.pages[i].name})),expires:v.expires_unix,
      schematic:previous?.schematic,others:previous?.others});
  }

  function canSend(step,id,args,c,now=Date.now()/1000) {
    if(step && (step.id!==id || !same(step.args,args) || !same(step.context,context(c)))) return false;
    const saving=id===saveId, r=saving?args?.request:args;
    if(!request(r,saving) || !matches(context(c),r,step?.schematic)) return false;
    if(!saving) return id===reviewId;
    return exact(args,['request','plan_id']) && typeof args.plan_id==='string' &&
      validPlan(args.plan_id,step?.expires??Number(args.plan_id.split('-')[0]),now);
  }

  function receipt(v,args,step) {
    const r=args?.request;
    return clean(v) && request(r,true) && exact(args,['request','plan_id']) &&
      typeof args.plan_id==='string' && /^[1-9]\d{0,19}-[a-f0-9]{64}$/.test(args.plan_id) &&
      v.plan_id===args.plan_id && v.page_id===r.document_id && v.scope_id===r.scope_id &&
      (v.project_id==null || v.project_id===r.project_id) && (v.window_id==null || v.window_id===r.window_id) &&
      v.operation==='save_pages' && v.verified===true && v.state==='verified' && v.phase==='complete' &&
      v.dispatched===true && v.transport_error==null && v.transport_stage==null &&
      v.host_accepted===true && v.saved===true && v.active_restored===true &&
      v.independent_persistence_verified===false && v.verified_pages===r.page_ids.length &&
      hash(v.before_revision) && v.before_revision===v.after_revision &&
      (!step || step.id===saveId && same(step.args,args) && step.pages[0].revision===v.before_revision);
  }

  function summary(step) {
    const saving=step.id===saveId;
    const rows=step.pages.map((p,i)=>[i?'关联页 '+i:'原活动页',p.name,p.id].filter(Boolean).join(' · '));
    const note=saving?'这些标签中的待保存修改都可能随本次原理图保存生效。程序会逐页备份并回读，不关闭标签。':
      '核对时会临时切换标签，可能改变焦点和选区。本步不保存，保存前会再次请你确认。';
    const lines=[note,...rows];
    if(step.others) lines.push('另有 '+step.others+' 个已识别的图纸标签不在本次逐页核对清单中。');
    if(step.after && step.after!=='stay') lines.push('多页保存保持标签打开，不执行单页的关闭或重开选项。');
    if(saving) lines.push('本次计划到期时间 · '+new Date(step.expires*1000).toLocaleString('zh-CN'));
    return lines;
  }

  const api={context,scope,review,canSend,receipt,summary};
  if(typeof window==='undefined') module.exports=api;
  else window.savePages=api;
})();
