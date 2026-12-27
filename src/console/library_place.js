(() => {
  'use strict';
  const creation = typeof window==='undefined' ? require('./library_create.js') : window.libraryCreate;
  const obj = v => v && typeof v==='object' && !Array.isArray(v);
  const text = v => typeof v==='string' && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v);
  const hash = v => typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
  const plan = v => typeof v==='string' && /^[1-9]\d{0,19}-[0-9a-f]{64}$/.test(v);
  const grid = n => typeof n==='number' && Number.isInteger(2*n) && 2*n>=-2147483648 && 2*n<=2147483647;
  const count = n => Number.isInteger(n) && n>=1 && n<=128;
  const assetIds = row => {
    const ids=[row.device_id,row.symbol_id,row.footprint_id];
    return row.library_id==='project' && new Set(ids).size===3 &&
      ids.every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id));
  };
  const phases={prepare:'派发前核对',place:'调用放置',readback:'读回图页与工程库',complete:'最终复核',transport:'未取得可核对的回复'};
  const footprint={present:'直接标识一致',empty:'原文标识为空，按实例和工程库核对',absent:'原文无标识，按实例和工程库核对'};
  const fields=['project','project_id','window_id','page_id','creation_plan_id','previous_placement_plan_id',
    'x','y','rotation','mirror','expected_revision'];
  const valid = r => obj(r) && Object.keys(r).every(k=>fields.includes(k)) &&
    [r.project,r.project_id,r.page_id].every(text) && plan(r.creation_plan_id) &&
    (r.previous_placement_plan_id===undefined ||
      plan(r.previous_placement_plan_id)&&r.previous_placement_plan_id!==r.creation_plan_id) &&
    grid(r.x) && grid(r.y) && [0,90,180,270].includes(r.rotation) && typeof r.mirror==='boolean' &&
    (r.window_id===undefined || hash(r.window_id)) && (r.expected_revision===undefined || hash(r.expected_revision));
  const matches = (r,row,revision) => hash(row.window_id) && (!r.window_id || r.window_id===row.window_id) &&
    r.project_id===row.project_id && hash(revision) && (!r.expected_revision || r.expected_revision===revision);
  const pose = r => '('+r.x+', '+r.y+') · '+r.rotation+'°'+(r.mirror?' · 左右镜像':'');

  // This shortcut is tied to the observed creation page. Another page needs
  // a deliberate selection and a new preview, never a stale hand-off.
  function target(v,a,c){
    const r=a?.request;
    if(!obj(c) || !obj(r) || !text(r.project) || v?.state!=='verified')return null;
    const linked=v.operation==='link_project_device', repeat=v.operation==='place_project_device';
    const evidence=repeat?{receipt}:linked?(typeof window==='undefined'?require('./library_link.js'):window.libraryLink):creation;
    if(linked && (v.symbol_name!==r.symbol_name || v.footprint_name!==r.footprint_name))return null;
    if(evidence?.receipt(v,a)?.tone!=='good' || c.project!==r.project || c.project_id!==v.project_id ||
       c.window_id!==v.window_id || c.page_id!==v.page_id || c.pcb_id!=null && c.pcb_id!=='' ||
       c.document_id!=null && c.document_id!==c.page_id)return null;
    return {id:'parts.place_preview',args:{project:r.project,project_id:v.project_id,
      window_id:v.window_id,page_id:v.page_id,creation_plan_id:repeat?v.creation_plan_id:v.plan_id,
      ...(repeat?{previous_placement_plan_id:v.plan_id,expected_revision:v.after_revision}:{})}};
  }

  function preview(v,a){
    const r=v?.request,e=v?.editor,d=v?.device;
    const linked=d?.operation==='link_project_device';
    if(!obj(v)||!obj(a)||!obj(e)||!obj(d)||!valid(r)||v.applied!==false||v.error||v.code||v.issue||
       !plan(v.plan_id)||v.plan_id===r.creation_plan_id||!Number.isSafeInteger(v.expires_unix)||
       !v.plan_id.startsWith(v.expires_unix+'-')||e.project!==r.project||!matches(r,e,v.revision)||
       v.page_id!==r.page_id||d.window_id!==e.window_id||!assetIds(d)||!text(d.name)||
       !hash(d.readback_sha256)||(linked
         ? ![d.symbol_name,d.footprint_name].every(text)||![d.mapping_sha256,d.assets_sha256].every(hash)
         : d.operation!==undefined||![d.layout_sha256,d.definition_sha256].every(hash))||
       !text(v.designator_template)||!/^[A-Z]{1,8}\?$/.test(v.designator_template)||
       v.supplier_part!==null&&(!text(v.supplier_part)||!/^C[0-9]{1,31}$/.test(v.supplier_part))||
       v.units?.xy!=='10 mil'||v.units?.rotation!=='deg'||
       !count(d.terminal_count)||!Array.isArray(v.pins)||v.pins.length!==d.terminal_count)return null;
    const previous=r.previous_placement_plan_id;
    if(v.previous_placement_plan_id!==previous || v.plan_id===previous)return null;
    const proof=[d.previous_post_library_sha256,d.previous_library_content_sha256,d.previous_receipt_sha256];
    if(linked)proof.push(d.previous_post_assets_sha256);
    if(!linked&&d.previous_post_assets_sha256!==undefined)return null;
    if(previous?!proof.every(hash):proof.some(value=>value!==undefined))return null;
    const sent={rotation:0,mirror:false,...a};
    for(const k of ['window_id','expected_revision','previous_placement_plan_id'])if(sent[k]==null)delete sent[k];
    if(!valid(sent)||fields.some(k=>r[k]!==sent[k]))return null;
    const numbers=new Set(),sites=new Set(),rows=[];
    for(const p of v.pins){
      if(!text(p?.number)||!/^[A-Za-z0-9_]{1,32}$/.test(p.number)||numbers.has(p.number.toUpperCase())||
         !grid(p.x)||!grid(p.y)||sites.has([p.x,p.y].join(','))||
         !linked && (!Number.isInteger(p.x-r.x)||!Number.isInteger(p.y-r.y)||p.x===r.x&&p.y===r.y))return null;
      numbers.add(p.number.toUpperCase());
      sites.add([p.x,p.y].join(','));
      rows.push([[p.number],[String(p.x)],[String(p.y)]]);
    }
    const assets=linked?[['已有符号',d.symbol_name+' · '+d.symbol_id],['已有封装',d.footprint_name+' · '+d.footprint_id]]:[];
    return {title:linked?'放置已关联器件 · 等待确认':'放置自建器件 · 等待确认',subject:r.project+' · '+d.name,range:rows.length+' 个引脚',
      facts:[['目标图页',r.page_id],['器件标识',d.device_id],['原点与姿态 · 10 mil',pose(r)],
        ...assets,['位号模板',v.designator_template],['供应商料号',v.supplier_part??'未声明'],
        [linked?'关联计划':'创建计划',r.creation_plan_id],
        ...(previous?[['前次放置计划',previous],['本次放置','已核对前次库读回，另放一个实例']]:[])],
      warnings:['确认后只在当前活动页放置一个实例。写前备份该页，不接线、不调用保存。'],
      notes:['下表为图页绝对接点。请另行检查本体、文字避让及布线间距。'],
      targets:[],headers:['引脚编号','X · 10 mil','Y · 10 mil'],rows};
  }

  function receipt(v,a){
    const r=a?.request;
    if(!valid(r)||!obj(v)||v.error||v.code||v.issue||v.operation!=='place_project_device'||
       !plan(a.plan_id)||v.plan_id!==a.plan_id||v.creation_plan_id!==r.creation_plan_id||
       v.previous_placement_plan_id!==r.previous_placement_plan_id||v.plan_id===v.previous_placement_plan_id||
       v.plan_id===v.creation_plan_id||!matches(r,v,v.before_revision)||v.page_id!==r.page_id||
       !assetIds(v)||v.saved!==false||v.independent_persistence_verified!==false||
       !Object.hasOwn(phases,v.phase)||v.primitive_id!=null&&!text(v.primitive_id))return null;
    const rows=[['图页',v.page_id],['器件标识',v.device_id],['请求原点与姿态 · 10 mil',pose(r)]];
    if(r.previous_placement_plan_id)rows.push(['前次放置计划',r.previous_placement_plan_id]);
    if(v.primitive_id)rows.push(['图元标识',v.primitive_id]);
    if(v.state==='unknown'&&v.verified===false){
      rows.push(['最后报告阶段',phases[v.phase]]);
      return {title:'放置结果待核对',tone:'warn',rows,
        note:'可能已放置，缺少标识也不能证明未写入。先查操作记录与原图页，再按坐标和标识核对实例。勿重试或重建器件。'};
    }
    if(v.state!=='verified'||v.phase!=='complete'||v.verified!==true||!text(v.primitive_id)||
       ![v.after_revision,v.readback_sha256,v.pins_sha256].every(hash)||v.after_revision===v.before_revision||
       ![v.post_library_sha256,v.library_content_sha256].every(hash)||
       v.post_assets_sha256!==undefined&&!hash(v.post_assets_sha256)||
       (r.previous_placement_plan_id?![v.previous_receipt_sha256,v.creation_readback_sha256].every(hash):
          v.previous_receipt_sha256!==undefined||v.creation_readback_sha256!==undefined)||
       !['qualified_refs','project_attributes'].includes(v.reference_evidence)||
       !count(v.terminal_count)||!Object.hasOwn(footprint,v.footprint_source)||
       !text(v.designator)||!/^[A-Z]{1,8}(?:[0-9]+|\?)$/.test(v.designator)||
       v.designator_pending!==v.designator.endsWith('?')||v.uid_pending!==(v.unique_id==='')||
       !v.uid_pending&&!text(v.unique_id))return null;
    rows.push(['位号',v.designator+(v.designator_pending?' · 待编号':'')],
      ['Unique ID',v.uid_pending?'宿主尚未分配':v.unique_id],
      ['接点读回',v.terminal_count+' 个引脚编号和位置一致'],['图页封装',footprint[v.footprint_source]]);
    rows.push(['实例引用',v.reference_evidence==='qualified_refs'?'已核对库标识和三项引用':
      '库标识为空，按原生属性、同一单元和工程库清单交叉核对']);
    if(v.readback_sha256!==v.post_library_sha256)
      rows.push(['工程库读回','完整摘要变化，图形记录、几何和器件关联一致。再次放置前需复查。']);
    return {title:'已放置并读回 · 未调用保存',tone:'good',rows,
      note:'按图元标识定位实例。保存前先核对关联文档范围，未核实关闭重开后的持久化。'};
  }

  const api={target,preview,receipt};
  if(typeof window!=='undefined')window.libraryPlace=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})();
