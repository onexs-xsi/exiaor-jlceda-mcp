(() => {
  'use strict';
  const object=v=>v && typeof v==='object' && !Array.isArray(v);
  const text=v=>typeof v==='string' && !!v.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(v);
  const id=v=>typeof v==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(v);
  const hash=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
  const plan=v=>typeof v==='string' && /^[1-9]\d{0,19}-[0-9a-f]{64}$/.test(v);
  const count=n=>Number.isInteger(n) && n>=1 && n<=128;
  const proof=v=>count(v.terminal_count) && [v.inventory_sha256,v.assets_sha256,v.mapping_sha256].every(hash);
  const fields=['project','project_id','page_id','window_id','library_id','symbol_id','symbol_name',
    'footprint_id','footprint_name','name','designator','supplier_part'];
  const valid=r=>object(r) && Object.keys(r).every(k=>fields.includes(k)) && r.library_id==='project' &&
    [r.project,r.project_id,r.page_id,r.symbol_name,r.footprint_name,r.name,r.designator].every(text) &&
    (r.window_id===undefined||hash(r.window_id)) && id(r.symbol_id) && id(r.footprint_id) &&
    r.symbol_id!==r.footprint_id && /^[A-Z]{1,8}\?$/.test(r.designator) &&
    (r.supplier_part===undefined||text(r.supplier_part)&&/^C[0-9]{1,31}$/.test(r.supplier_part));
  const phase={prepare:'派发前核对',create_device:'调用器件创建',verify_device:'核对器件与关联',
    device_id_missing:'宿主没有返回器件标识',device_id_conflict:'返回的器件标识无效或与已有对象冲突',
    verify_assets:'复核原符号、封装和端子',verify_anchor:'复核活动页',complete:'完成后的核对',transport:'未收到可核对的回复'};
  const matched=(v,r,e)=>object(e) && !v.code && !v.issue && !v.error && v.library_id===r.library_id &&
    v.page_id===r.page_id && e.project_id===r.project_id && hash(e.window_id) && (!r.window_id||e.window_id===r.window_id);
  const items=r=>[['已有符号',r.symbol_name+' · '+r.symbol_id],['已有封装',r.footprint_name+' · '+r.footprint_id]];

  function preview(v,submitted){
    const r=v?.request;
    if(!valid(r)||!object(submitted)||!matched(v,r,v.editor)||v.editor.project!==r.project||
       !plan(v.plan_id)||!Number.isSafeInteger(v.expires_unix)||!v.plan_id.startsWith(v.expires_unix+'-')||
       !hash(v.revision)||v.applied!==false||v.symbol_unit!=='10 mil'||v.footprint_unit!=='mil'||
       !proof(v)||!Array.isArray(v.mapping)||v.mapping.length!==v.terminal_count)return null;
    const sent={...submitted};
    for(const key of ['window_id','supplier_part'])if(sent[key]==null)delete sent[key];
    if(!valid(sent)||fields.some(k=>sent[k]!==r[k]))return null;
    const rows=[],numbers=new Set();
    for(const t of v.mapping){
      if(!object(t)||!text(t.number)||!/^[A-Za-z0-9_]{1,32}$/.test(t.number)||numbers.has(t.number.toUpperCase())||
          ![t.pin_x,t.pin_y,t.pad_x,t.pad_y].every(Number.isFinite))return null;
      numbers.add(t.number.toUpperCase());
      rows.push([[t.number],['('+t.pin_x+', '+t.pin_y+')'],['('+t.pad_x+', '+t.pad_y+')']]);
    }
    return {title:'复用已有符号和封装 · 等待确认',subject:r.project+' · '+r.name,range:rows.length+' 对端子',
      facts:[['备份图页',r.page_id],...items(r),['位号模板',r.designator],['供应商料号',r.supplier_part??'未声明']],
      warnings:['仅新建一个工程库器件，可能立即生效。活动页备份不能撤销库修改。'],
      notes:['仅核对同号关系。两列为不同原点和单位的局部坐标，不证明功能、装配或制造适用性。'],
      targets:[],headers:['共用编号','引脚 · 10 mil','焊盘 · mil'],rows};
  }

  function receipt(v,submitted){
    const r=submitted?.request;
    if(!valid(r)||!object(v)||!matched(v,r,v)||v.operation!=='link_project_device'||
       !plan(submitted.plan_id)||submitted.plan_id!==v.plan_id||!hash(v.before_revision)||
       v.symbol_id!==r.symbol_id||v.footprint_id!==r.footprint_id||v.saved!==false||
       v.independent_persistence_verified!==false||!text(v.phase)||!Object.hasOwn(phase,v.phase)||
       v.device_id!=null&&(!id(v.device_id)||[v.symbol_id,v.footprint_id].includes(v.device_id)))return null;
    const rows=[['请求名称',r.name],['备份图页',r.page_id],...items(r)];
    if(v.device_id)rows.push(['器件标识',v.device_id]);
    if(v.state==='unknown'&&v.verified===false){
      rows.push(['最后报告阶段',phase[v.phase]]);
      return {title:'器件关联结果待核对',rows,tone:'warn',
        note:'新器件可能已创建。先查本机操作记录，再到原工程库按名称、标识和两项关联核对。不要重试或自动清理。'};
    }
    if(v.state!=='verified'||v.verified!==true||v.phase!=='complete'||!id(v.device_id)||v.name!==r.name||
       !proof(v)||!hash(v.readback_sha256)||v.before_revision!==v.after_revision||
       !['get','project_search'].includes(v.device_evidence))return null;
    rows.push(['端子对应',v.terminal_count+' 对编号一致'],['关联证据',v.device_evidence==='get'?
      '器件详情与工程清单':'工程清单，未取得器件详情']);
    return {title:'新器件及现有关联已读回',rows,tone:'good',
      note:'原符号、封装与活动页的复核摘要一致。未放置或显式保存图页，未验证重开后持久化或装配条件。'};
  }
  const api={preview,receipt};
  if(typeof window!=='undefined')window.libraryLink=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})();
