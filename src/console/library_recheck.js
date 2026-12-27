(()=>{
  'use strict';
  const creation=typeof window==='undefined'?require('./library_create.js'):window.libraryCreate;
  const hash=x=>typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
  const key=x=>typeof x==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(x);
  const text=x=>typeof x==='string' && !!x.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(x);
  const count=x=>Number.isInteger(x) && x>=1 && x<=128;
  const lookup=(table,k)=>typeof k==='string' && Object.hasOwn(table,k)?table[k]:null;
  const jobs={create_project_device:'新建整套器件',link_project_device:'复用已有符号与封装'};
  const states={verified:'当时已读回',unknown:'结果未知',rejected:'已拒绝',pending_or_unknown:'未收到最终回执'};
  const phases={prepare:'准备',create_symbol:'新建符号',inspect_symbol:'检查符号模板',write_symbol:'写入符号',
    save_symbol:'保存符号',verify_symbol:'核对符号',create_footprint:'新建封装',inspect_footprint:'检查封装模板',
    write_footprint:'写入封装',save_footprint:'保存封装',verify_footprint:'核对封装',bind_device:'创建并绑定器件',
    create_device:'创建器件',device_id_missing:'未取得器件标识',device_id_conflict:'器件标识冲突',
    verify_device:'核对器件',verify_assets:'核对已有资产',verify_anchor:'核对活动页',complete:'最终复核',
    transport:'未收到可核对的回复',unreported:'无阶段记录'};
  const identity={matched:'原标识与名称一致',name_only:'仅同名候选',id_changed:'原标识缺失，另有同名项',
    name_reused:'原标识已改名，名称被复用',not_found:'清单未找到',renamed:'原标识名称不同',
    ambiguous:'重名或标识歧义',owner_mismatch:'归属或类型不符',id_only:'只有标识，缺原名称摘要',unavailable:'清单未核实'};
  const sources={unavailable:'未核实原文与几何',not_applicable:'查器件关联',read:'已读原文和几何',empty_template:'符合空模板结构'};
  const comparisons={matches:'摘要一致',differs:'不一致',unavailable:'证据不足',not_recorded:'无原始摘要'};
  const association={consistent:'两项关联一致',conflict:'关联冲突',unavailable:'未能核实'};
  const declarations={declared:'标识一致',outside_scope:'归属不符',conflict:'标识冲突',
    unqualified:'声明不完整',not_reported:'未报告',unavailable:'未核实'};
  const pairing={same_numbers:'两侧编号集合一致',different_numbers:'两侧编号不一致',repeated:'存在重号',unavailable:'编号未核实'};
  function summary(v,a){
    const e=v?.editor,job=lookup(jobs,v?.operation),state=lookup(states,v?.original_state),
      phase=lookup(phases,v?.original_phase),linked=v?.operation==='link_project_device';
    if(!job||!state||!phase||v.issue||v.error||v.code||!a||!e||!text(e.project)||e.project!==a.project||
        !text(e.project_id)||e.project_id!==a.project_id||!hash(e.window_id)||a.window_id!=null&&a.window_id!==e.window_id||
        !text(a.page_id)||a.page_id!==v.page_id||v.library_id!=='project'||v.plan_id!==a.plan_id||
        !text(v.plan_id)||!/^[1-9]\d{0,19}-[a-f0-9]{64}$/.test(v.plan_id)||!hash(v.revision)||
        !count(v.terminal_count)||v.observation_count!==2||v.record_updated!==false||v.placement_authorized!==false||
        typeof v.backup_verified!=='boolean'||typeof v.page_revision_matches!=='boolean'||
        !Array.isArray(v.items)||v.items.length!==3||!lookup(association,v.association)||!lookup(pairing,v.pairing)||
        ![v.symbol_link,v.footprint_link].every(k=>lookup(declarations,k))||
        ![v.definition,v.terminal_mapping,v.readback].every(k=>lookup(comparisons,k)))return null;
    const rows=[],warnings=[],types=['symbol','footprint','device'];
    let resolved=true;
    for(const [index,row] of v.items.entries()){
      const k=types[index],status=lookup(identity,row?.identity),source=lookup(sources,row?.source);
      if(!status||!source||row.asset_type!==k||row.id!==null&&!key(row.id)||
          row.recorded_id!==null&&!key(row.recorded_id)||row.name!==null&&(!text(row.name)||[...row.name].length>128)||
          row.name_matches!==null&&(!Number.isInteger(row.name_matches)||row.name_matches<0||row.name_matches>10000)||
          (row.source==='not_applicable')!==(k==='device')||
          (row.source==='read'?!count(row.terminals):row.terminals!==null))return null;
      const selected=['matched','name_only'].includes(row.identity);
      if(selected&&(!row.id||row.name_matches!==1)||
         row.identity==='matched'&&row.id!==row.recorded_id||
         row.identity==='name_only'&&row.recorded_id!==null||
         !selected&&['read','empty_template'].includes(row.source))return null;
      resolved&&=selected;
      const details=[status];
      if(row.name_matches>1)details.push('同名 '+row.name_matches+' 项');
      const current=['renamed','id_only'].includes(row.identity)?row.recorded_id:row.id;
      rows.push([[['符号','封装','器件'][index],row.name||'—'],details,
        ['原 '+(row.recorded_id||'未登记'),'现 '+(current||'未定位')],
        k==='device'?['符号 · '+declarations[v.symbol_link],'封装 · '+declarations[v.footprint_link]]:
        [source,...(row.terminals?[row.terminals+(k==='symbol'?' 个引脚':' 个焊盘')]:[])]]);
    }
    if(v.association==='consistent'&&(!resolved||v.symbol_link!=='declared'||v.footprint_link!=='declared')||
       v.terminal_mapping==='matches'&&v.pairing!=='same_numbers'||(v.association==='consistent'?
      !['get','project_search'].includes(v.device_evidence):v.device_evidence!==null))return null;
    const detail=!linked&&v.original_state!=='verified'?creation?.failure?.(v.original_failure_step):null;
    if(v.original_state!=='verified')warnings.push('原操作仍为「'+state+'」。'+
      (detail?.warning||'仅同名或当前内容一致都不能证明原调用已完成，切勿自动重试。'));
    if(!v.backup_verified)warnings.push('未核实原图页备份。');
    if(!v.page_revision_matches)warnings.push('原图页修订已变化，以下是当前工程库的观察。');
    if(v.association==='conflict'||[v.terminal_mapping,v.definition,v.readback].includes('differs'))
      warnings.push('当前证据存在冲突，请逐项核对原工程库。');
    const link=association[v.association]+(v.device_evidence==='project_search'?' · 仅清单，详情不可用':v.device_evidence==='get'?' · 清单和详情':'');
    return {title:'工程库创建核查 · 只读',subject:e.project+' · '+job,range:'两次观察',
      facts:[['原回执',state+' · '+phase],...(detail?[['原中断环节',detail.label]]:[]),['原图页',v.page_id],
        ['当前编号',pairing[v.pairing]], [linked?'端子映射':'端子布局',comparisons[v.terminal_mapping]+' · 预期 '+v.terminal_count+' 对'],
        [linked?'原文和几何':'位号模板、料号与本体尺寸',comparisons[v.definition]],
        ['当前关联',link],['原读回对照',comparisons[v.readback]]],
      warnings,notes:['只核对当前工程库。未修改原回执，不授权继续、重建或放置。','原计划 '+v.plan_id],
      targets:[],headers:['对象 / 名称','身份核对','原标识 / 当前标识','读取范围'],rows};
  }
  const api={summary};
  if(typeof window!=='undefined')window.libraryRecheck=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})();
