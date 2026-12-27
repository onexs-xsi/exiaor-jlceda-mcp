(()=>{
  'use strict';
  const text=x=>typeof x==='string'&&!!x.trim()&&!/[\x00-\x1f\x7f-\x9f]/.test(x);
  const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  const plan=x=>text(x)&&/^[1-9]\d{0,19}-[a-f0-9]{64}$/.test(x);
  const get=(table,x)=>typeof x==='string'&&Object.hasOwn(table,x)?table[x]:null;
  const checks={matches:'一致',differs:'不一致',unknown:'证据不足'};
  const instances={present:'已定位',missing:'未找到',other:'对象不符',unknown:'未核实',ambiguous:'标识重复'};
  const sources={present:'已定位',missing:'未找到',other:'类型不符',invalid:'无法解析'};
  const fields={matches:'一致',differs:'不同',ambiguous:'歧义',empty:'空值',absent:'缺项',unavailable:'未取得'};
  const owners={empty:'归属为空',project:'工程归属',absent:'缺少归属',other:'归属不符',inconsistent:'归属声明矛盾'};
  const units={name:'单元名一致',part_id:'原文单元标识一致',default:'默认单元',unknown:'未核实',conflict:'单元冲突'};
  const labels={assigned:'已分配',pending:'位号或唯一标识待分配',duplicate:'位号或唯一标识重复',unknown:'未核实',conflict:'标注冲突'};
  const quality={observed:'已读取',too_many:'超出核查上限',unavailable:'未取得',ambiguous:'编号、标识或坐标无法核实'};
  const phases={readback:'读回',place:'放置',complete:'最终复核',transport:'未收到完整结果'};
  const scope={matched:'已核实标识与关联',not_bound:'创建回执或备份未核实，未查工程库。',
    ambiguous:'工程库存在同名项，未采用其他对象。',id_or_name_changed:'原库标识未找到或名称已变化。',
    unavailable:'工程库清单或定义未能完整核实。'};
  const pose=p=>p===null?'未取得':p&&[p.x,p.y,p.rotation].every(Number.isFinite)&&typeof p.mirror==='boolean'?
    p.x+'，'+p.y+' · '+p.rotation+'°'+(p.mirror?' · 水平镜像':''):null;
  const point=(x,y)=>x===null&&y===null?'—':Number.isFinite(x)&&Number.isFinite(y)?x+'，'+y:null;
  function summary(v,a){
    const c=v?.checks,e=v?.editor;
    if(!a||!e||!c||v.issue||v.error||v.code||!text(e.project)||e.project!==a.project||
        !text(e.project_id)||e.project_id!==a.project_id||!hash(e.window_id)||a.window_id!=null&&a.window_id!==e.window_id||
        !text(v.page_id)||v.page_id!==a.page_id||!plan(v.plan_id)||v.plan_id!==a.plan_id||
        !plan(v.creation_plan_id)||v.creation_plan_id===v.plan_id||!text(v.primitive_id)||v.library_id!=='project'||
        !hash(v.revision)||!hash(v.expected_pins_sha256)||v.pins_sha256!==null&&!hash(v.pins_sha256)||
        v.record_updated!==false||v.replay_authorized!==false||v.observation_count!==2||
        !['verified','unknown'].includes(v.original_state)||!get(phases,v.original_phase)||
        ![v.creation_verified,v.backup_verified,v.library_observed].every(x=>typeof x==='boolean')||
        !get(scope,c.library_scope)||v.library_observed!==(c.library_scope==='matched')||v.creation_verified!==(c.library_scope!=='not_bound')||
        !get(checks,v.current)||!get(instances,c.instance)||!get(sources,c.source)||!get(units,c.unit)||
        !get(labels,c.annotation)||!get(quality,v.pin_quality)||!v.expected_pose||!pose(v.expected_pose)||
        !pose(v.observed_pose)||!pose(v.listed_pose)||!pose(v.source_pose)||v.units?.xy!=='10 mil'||v.units.rotation!=='deg'||
        ![c.pins,c.pose,c.flags,c.supplier,c.layout,c.definition,c.readback,c.post_library,c.library_content].every(k=>get(checks,k))||
        !Number.isInteger(v.terminal_count)||v.terminal_count<1||v.terminal_count>128||
        (v.pin_quality==='unavailable'?v.observed_count!==null:!Number.isSafeInteger(v.observed_count)||v.observed_count<0)||
        !Array.isArray(v.items)||v.items.length>256)return null;
    const warnings=[],rows=[],facts=[
      ['原放置回执',(v.original_state==='unknown'?'结果未知':'当时已读回')+' · '+phases[v.original_phase]],
      ['图页 / 实例',v.page_id+' · '+v.primitive_id],
      ['实例 / 原文',instances[c.instance]+' · '+sources[c.source]],
      ['预期位置',pose(v.expected_pose)],['实测位置',pose(v.observed_pose)+' · '+checks[c.pose]],
      ['单元与标注',units[c.unit]+' · '+labels[c.annotation]]
    ];
    const seen=new Set();
    let observed=0,exact=0;
    for(const p of v.items){
      if(!p||typeof p.number!=='string'||!/^[A-Za-z0-9_]{1,32}$/.test(p.number)||seen.has(p.number)||!get(checks,p.status))return null;
      const original=point(p.expected_x,p.expected_y),live=point(p.observed_x,p.observed_y);
      if(!original||!live||original==='—'&&live==='—'||p.status==='matches'&&original!==live||
          p.status==='differs'&&original===live)return null;
      seen.add(p.number);
      if(live!=='—')observed++;
      if(p.status==='matches')exact++;
      rows.push([[p.number],[original],[live],[checks[p.status]]]);
    }
    if(observed!==(v.pin_quality==='observed'?v.observed_count:0)||
        c.pins==='matches'&&(exact!==v.terminal_count||exact!==rows.length||v.pins_sha256!==v.expected_pins_sha256))return null;
    const kinds=['device','symbol','footprint'];
    const refs=kinds.map(k=>c.references?.[k]);
    for(const [i,r] of refs.entries()){
      if(!r||!get(owners,r.owner)||!get(fields,r.source)||!get(fields,r.attribute)||
          ![r.status,r.names,r.live].every(s=>get(checks,s)))return null;
      facts.push([['器件','符号','封装'][i]+'引用',checks[r.status]+' · '+owners[r.owner]+' · 原文'+fields[r.source]+' · 属性'+fields[r.attribute]]);
    }
    if(v.current==='matches'&&(!v.creation_verified||!v.library_observed||c.instance!=='present'||c.source!=='present'||
        !['assigned','pending'].includes(c.annotation)||!['part_id','name','default'].includes(c.unit)||
        ![c.pins,c.pose,c.flags,c.supplier].every(s=>s==='matches')||
        !refs.every(r=>r.status==='matches'&&r.live==='matches'&&r.names!=='differs'&&r.source!=='differs'&&r.attribute!=='differs')||
        !(refs.every(r=>r.owner==='project')||c.unit==='part_id'&&refs.every(r=>r.owner==='empty'&&r.names==='matches'&&r.attribute==='matches'))||
        ![v.observed_pose,v.listed_pose,v.source_pose].every(p=>pose(p)===pose(v.expected_pose))))return null;
    facts.push(['入 BOM、转 PCB / 料号',checks[c.flags]+' · '+checks[c.supplier]],
      ['引脚位置',checks[c.pins]+' · 预期 '+v.terminal_count+' · 当前 '+(v.observed_count??'未取得')],
      ['端子布局 / 定义',checks[c.layout]+' · '+checks[c.definition]],
      ['库摘要与创建时 / 放置后',checks[c.readback]+' · '+checks[c.post_library]],
      ['与放置后库内容对照',checks[c.library_content]]);
    if(v.original_state==='unknown')warnings.push('原放置结果仍未知。当前匹配不证明当时成功，切勿重复放置。');
    if(!v.backup_verified)warnings.push('未核实原图页备份。');
    if(!v.library_observed)warnings.push(scope[c.library_scope]);
    if([c.readback,c.layout,c.definition,c.post_library,c.library_content].includes('differs'))
      warnings.push('库摘要或定义有变化，请与实例证据分开核对。');
    if(v.pin_quality!=='observed')warnings.push('实例引脚'+quality[v.pin_quality]+'。');
    return {title:'放置核查 · 当前实例'+checks[v.current],subject:e.project,range:'原图页 · 两次观察',
      facts,warnings,notes:['坐标单位为 10 mil。归属为空时单独核对属性、原文和单元标识，无法据此补写归属。',
        '只读核查，不修改原回执，不证明连通、保存或允许重放。','放置计划 '+v.plan_id],
      targets:[],headers:['引脚编号','原计划 X，Y','当前 X，Y','坐标核对'],rows};
  }
  const api={summary};
  if(typeof window!=='undefined')window.placementCheck=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})();
