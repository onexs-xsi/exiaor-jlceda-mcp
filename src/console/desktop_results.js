(() => {
  'use strict';
  const text = x => typeof x==='string' && !!x.trim() && !/[\u0000-\u001f\u007f]/u.test(x);
  const hash = x => typeof x==='string' && /^[a-f0-9]{64}$/.test(x);
  const count = x => Number.isSafeInteger(x) && x>=0;
  const obj = v => !!v && typeof v==='object' && !Array.isArray(v);
  const own = (v,k) => obj(v) && Object.hasOwn(v,k);
  const show = v => v==null?'—':typeof v==='boolean'?(v?'是':'否'):
    typeof v==='number'&&Number.isFinite(v)?String(v):typeof v==='string'?
      (!v.length?'空值':(/^\s*data:/i.test(v)?'数据已省略':v.length>180?v.slice(0,179)+'…':v)):'—';
  const cell = (...values) => values.map(show);
  const doc = d => obj(d) && ['pcb','page'].includes(d.kind) && text(d.id) && text(d.tab_id);
  const position = (x,y) => [x,y].every(Number.isFinite)?'('+x+', '+y+')':null;
  const mode = v => v==='ONLINE'?'在线':v==='OFFLINE'?'离线':show(v);
  const kind = k => k==='page'?'原理图页':'PCB';
  const model = (subject='') => ({subject,range:'',facts:[],notes:[],warnings:[],rows:[],headers:[]});
  const table=(m,t,headers,data,fn)=>{
    m.title=t;m.headers=headers;m.rows=data.map(fn);return m;
  };
  function bound(v,args) {
    const ed=v?.editor;
    return obj(ed) && text(ed.project) && text(ed.project_id) && hash(ed.window_id) &&
      args?.project===ed.project && (args.project_id==null || args.project_id===ed.project_id) &&
      (args.window_id==null || args.window_id===ed.window_id);
  }
  function validPage(m,v,args) {
    if (!Array.isArray(v.items) || !count(v.total) || !count(v.offset) || v.offset!==(args.offset??0) ||
        v.items.length>100 || v.items.length>v.total || v.items.length>0 && v.items.length+v.offset>v.total ||
        v.next_offset!==(v.offset+v.items.length<v.total?v.offset+v.items.length:null)) return false;
    m.range='共 '+v.total+' 项'+(v.items.length&&v.items.length<v.total?' · 已取 '+(v.offset+1)+'–'+(v.offset+v.items.length):'');
    if (!v.items.length) m.notes.push(v.total?'已超出结果范围。':'当前没有条目。');
    return true;
  }
  function tabTable(m,v,t,rows) {
    if (!rows.every(r=>doc(r) && text(r.name) && typeof r.active==='boolean') ||
        new Set(rows.map(r=>r.tab_id)).size!==rows.length || rows.filter(r=>r.active).length>1 ||
        ![v.unresolved_page_tabs,v.unresolved_pcb_tabs].every(count)) return null;
    if (v.unresolved_page_tabs || v.unresolved_pcb_tabs) {
      m.warnings.push('还无法确定 '+v.unresolved_page_tabs+' 个图页标签、'+v.unresolved_pcb_tabs+' 个 PCB 标签的文档归属。');
    }
    return table(m,t,['文档 / 状态','文档标识','标签标识'],rows,r=>[
      cell(r.name,kind(r.kind)+(r.active?' · 活动':'')),cell(r.id),cell(r.tab_id)
    ]);
  }
  function saveScope(m,v,args) {
    if (!doc(v.active) || v.active.id!==args.document_id || !hash(v.scope_id) || !hash(v.revision) ||
        !Array.isArray(v.open_documents) || !Array.isArray(v.related_documents) ||
        !v.open_documents.some(r=>r?.active===true && r.tab_id===v.active.tab_id && r.id===v.active.id) ||
        v.applied!==false || v.unsaved_changes_known!==false || v.other_sources_verified!==false ||
        typeof v.can_save!=='boolean' || v.after_save!==(args.after_save??'stay') ||
        (v.can_save && (v.isolated!==true || !text(v.plan_id) || !obj(v.request))) ||
        (!v.can_save && (v.plan_id!==null || v.request!==null))) return null;
    const after=({stay:'保持打开',reopen:'关闭后重开复核',close:'关闭目标标签'})[v.after_save];
    m.subject+=' · '+show(v.active.name);
    m.facts=[['相关文档',String(v.related_documents.length)],['可保存',show(v.can_save)],
      ['保存后',after],['可确认导出范围',show(v.can_confirm_export_scope)]];
    m.notes.push('本次读取未保存。无法判断哪些图纸有未保存改动。已核对活动文档原文，其余标签只确认身份。');
    if (v.can_confirm_export_scope) m.notes.push('导出范围标识 · '+v.scope_id);
    if (v.review_request) m.notes.push('可选择“逐页核对”。会临时切换到每个关联页，随后回到原页，不会调用保存。');
    if(!v.can_save && v.related_documents.length>1) m.warnings.push('关联页 · '+v.related_documents.map(d=>show(d.name)+' ('+show(d.id)+')').join('、'));
    if (!v.can_save) m.warnings.push('当前无法确认单独保存范围。请核对其他打开的图页和文档。');
    else m.warnings.push('提交计划后会保存此文档的全部待保存修改。'+(v.after_save!=='stay'?'完成原文核对后还会关闭目标标签。':''));
    return tabTable(m,v,'保存前核对',v.open_documents);
  }
  function drawingPage(m,v,a) {
    if (!text(v.page?.id) || a.page_id!=null && a.page_id!==v.page.id || v.view!==a.view ||
        !v.items.every(obj) || v.units?.xy!=='10 mil' || v.units?.rotation!=='deg') return null;
    m.subject+=' · '+show(v.page.name);
    m.notes.push('原理图坐标单位为 10 mil，角度单位为度。');
    if(v.view==='annotations') {
      if(!text(a.parent_id) || v.parent_id!==a.parent_id || !v.items.every(r=>r.parent_id===a.parent_id &&
          text(r.id) && (a.id==null || a.id===r.id) && (a.key==null || a.key===r.key)))return null;
      m.notes.push('核对唯一标注、来源与显示状态后再调整。空白显示状态表示未知。');
      return table(m,'图页标注',['属性 / 值','位置 / 角度','键与值的可见性','标识 / 依据'],v.items,r=>[
        cell(r.key,r.value),cell(position(r.x,r.y),r.rotation),cell('键 '+show(r.key_visible),'值 '+show(r.value_visible)),
        cell(r.id,r.unique_key && r.source_matches && r.owner_value_matches?'值与来源一致':'待核对',r.unlocked?'已解锁':'锁定或未知')]);
    }
    if(v.view==='no_connect') {
      m.notes.push('引脚状态、禁连标记归属与导线接触分别列出。没有观察到接触不能证明电气悬空。');
      if(count(v.pins_checked))m.facts.push(['已查引脚',v.pins_checked]);
      if(count(v.unknown_flags)&&v.unknown_flags)m.warnings.push(v.unknown_flags+' 个引脚的禁连状态不明。');
      if(!v.items.every(r=>text(r.component_id) && text(r.pin_id) && r.id===r.pin_id &&
          (a.component_id==null||a.component_id===r.component_id) && (a.marked==null||a.marked===r.no_connect)))return null;
      return table(m,'引脚禁连与接触',['位号 / 引脚编号','禁连 / 标记归属','位置 / 导线接触','引脚 / 器件标识'],v.items,r=>[
        cell(r.designator,r.number),cell(show(r.no_connect),({identified:'已关联',ambiguous:'有歧义',not_observed:'未观察到'})[r.marker?.state]),
        cell(position(r.x,r.y),r.wire_contacts?.count??'未取得'),cell(r.pin_id,r.component_id)]);
    }
    if(v.view==='net_markers') {
      m.notes.push('列出网络端口或电源标志的观测连接。单点相交仍需核对网络与实际接线。');
      if(!v.items.every(r=>text(r.id) && (a.id==null||r.id===a.id) && (a.net==null||a.net===r.net)))return null;
      return table(m,'网络标记',['名称 / 类型','位置 / 角度','标记 / 关联导线','导线接触'],v.items,r=>[
        cell(r.net,r.type),cell(position(r.x,r.y),r.rotation),cell(r.id,r.wire_id),cell(r.wire_contacts?.count,r.source_matches?'来源一致':'待核对')]);
    }
    if(v.view==='placement'||v.view==='bbox') {
      const basis={native:'原生包围框',geometry:'图元范围',pins_and_anchor:'引脚与锚点',anchor:'仅锚点',unknown:'未取得'};
      if(!v.items.every(r=>text(r.id) && (r.bounds==null||Array.isArray(r.bounds) && r.bounds.length===4 && r.bounds.every(Number.isFinite))))return null;
      if(v.view==='placement')m.notes.push('仅列观测到的范围与候选物体。锚点、部分形状和范围缺失时不能据此确认可放置。');
      return table(m,v.view==='placement'?'区域内的对象与疑点':'图元范围',['类型 / 标识','最小与最大坐标','依据 / 原生反馈'],v.items,r=>[
        cell(r.type,r.id),r.bounds?cell(position(...r.bounds),position(...r.bounds.slice(2))):cell('未知'),
        cell(basis[r.basis]??r.basis,r.native)]);
    }
    return null;
  }
  function board(m,v,a) {
    if (!text(v.pcb?.id) || a.pcb_id!=null && a.pcb_id!==v.pcb.id || v.view!==a.view ||
        !v.items.every(obj) || !hash(v.snapshot_id) || !obj(v.coverage) || v.electrical_verified!==false ||
        (a.expected_snapshot!=null && a.expected_snapshot!==v.snapshot_id)) return null;
    m.subject+=' · '+show(v.pcb.name);
    m.notes.push('分页核对同一快照。此视图不验证电气连通性。');
    if(v.view==='pad_links'){
      if(!v.items.every(r=>text(r.kind)&&text(r.status)))return null;
      const labels={owner_id_number_net_agree:'焊盘归属、编号与网名一致',component_via_id_net_agree:'器件过孔归属与网名一致',
        no_native_instance_id_match:'缺少对应的原生实例',source_mapping_unresolved:'来源归属待核',
        no_source_match:'缺少完整标识匹配的源记录',number_ambiguous:'编号重复',number_conflict:'编号不符',
        net_unknown:'网名未知',net_conflict:'网名不符',unnumbered_native_pad:'未编号焊盘',
        source_instance_id_ambiguous:'多条源记录对应同一实例标识',native_id_missing_or_ambiguous:'原生实例标识缺失或重复',
        via_summary_unverified:'过孔空间摘要待核',native_parent_conflict:'父器件不符',direct_source_id_conflict:'与独立板级原语重号'};
      m.notes.push('焊盘按完整实例标识（器件标识加源局部标识）、父器件、编号及网名核对。器件过孔由原生 Via 摘要核对父器件，源编号重复局部标识。原生过孔没有焊盘编号。空网名表示未分配。');
      if(count(v.coverage.matched_component_pads)&&count(v.coverage.matched_component_vias))
        m.notes.push('全板一致的器件焊盘 '+v.coverage.matched_component_pads+' 个，器件过孔 '+v.coverage.matched_component_vias+' 个。');
      return table(m,'器件焊盘、过孔与源记录',['器件 / 状态','现场编号 / 网络','源编号 / 网络','实例标识 / 源局部标识'],v.items,r=>[
        cell(r.designator??r.kind,...(r.kind==='component_via'?['器件过孔']:[]),Object.hasOwn(labels,r.status)?labels[r.status]:r.status),cell(r.native_number,r.native_net),cell(r.source_number,r.source_net),
        cell(r.id,r.source_local_id,...(r.unplated_round_hole?['非金属化圆孔']:[]))]);
    }
    if(v.view==='component_bounds') {
      m.notes.push('原生轴对齐包围框，单位 mil。不能推定机械外形或装配间距。');
      return table(m,'封装包围框',['位号 / 封装','最小 / 最大坐标','来源 / 标识'],v.items,r=>[
        cell(r.designator,r.footprint_name),cell(position(r.bbox_mil?.min_x,r.bbox_mil?.min_y),position(r.bbox_mil?.max_x,r.bbox_mil?.max_y)),
        cell(r.bounds_status,r.id)]);
    }
    if(v.view==='netlist') {
      m.notes.push('PADS 逻辑网表可能含空网络或无法拆分的端子名称，原生数据未内嵌板标识。');
      return table(m,'板级逻辑网表',['网络 / 记录','位号 / 编号','原始端子'],v.items,r=>[
        cell(r.net,r.kind),cell(r.designator,r.pin_number),cell(r.terminal)]);
    }
    if(v.view==='net_objects') {
      m.notes.push('源记录和原生网络查询可能不一致，原生长度未指定单位。');
      return table(m,'指定网络图元',['类型 / 标识','原生网络 / 层','源网络 / 层','观察结果'],v.items,r=>[
        cell(r.type,r.id),cell(r.native_net,r.native_layer),cell(r.source_net,r.source_layer),cell(r.evidence)]);
    }
    if(v.view==='rules') {
      m.notes.push('原文中的定义与显式选择器，未计算最终生效规则。');
      return table(m,'板级规则与选择器',['来源 / 类型','名称 / 网络','状态 / 标识'],v.items,r=>[
        cell(r.kind,r.rule_type),cell(r.rule_name??r.name,r.net),cell(r.state??r.selector_status,r.id)]);
    }
    return null;
  }
  function removal(m,operation,r) {
    if(!['remove_part','remove_text'].includes(operation) || !obj(r)) return false;
    const origins={intent:'执行前记录',result:'回执候选标识',missing:'缺少标识',conflict:'标识冲突'};
    const labels={target_present:'目标标识仍在',residual:'仍有属性或关联引用',neighbors_changed:'目标未见，其他记录另有变化',
      removed_only:'仅缺少目标及直属属性',removed_with_ticket_compaction:'目标和直属属性未见，其他记录仅序号递减'};
    const reasons={missing:'缺少目标标识',conflict:'标识冲突',page_missing:'无法定位原图页',
      backup_ambiguous:'备份无法唯一解析',current_ambiguous:'当前页无法唯一解析',
      target_or_ownership_mismatch:'备份中的目标或属性归属不明确'};
    if(!own(origins,r.id_source))return false;
    m.facts.push(['目标来源',origins[r.id_source]]);
    if(r.relation==='unverified'){
      if(!own(reasons,r.reason))return false;
      m.warnings.push('删除结果暂不能核实 · '+reasons[r.reason]);
      return true;
    }
    const {target_present:present,direct_attributes_before:prior,direct_attributes_remaining:remaining,
      current_direct_attributes:direct,residual_references:refs,neighbors_unchanged:same,
      ticket_compaction_only:compact,renumbered_records:changed,before_records:before,current_records:now}=r;
    if(!own(labels,r.relation)||r.reason!==null||!['intent','result'].includes(r.id_source)||
       ![present,same,compact].every(x=>typeof x==='boolean')||![prior,remaining,direct,refs,before,now].every(count)||
       remaining>prior||prior>=before||direct>now||refs>now||remaining+refs+Number(present)>now||
       (same&&compact)||(same?changed!==0:compact?!count(changed)||!changed||changed>now:changed!==null))return false;
    const expected=present?'target_present':remaining||refs||direct?'residual':same?'removed_only':
      compact?'removed_with_ticket_compaction':'neighbors_changed';
    if(expected!==r.relation || compact&&(present||remaining||refs||direct) ||
        (same||compact)&&before-prior-1!==now-remaining-Number(present))return false;
    m.facts.push(['删除对照',labels[r.relation]],['目标标识仍在',show(present)],
      ['原直属属性仍在',remaining+' / '+prior],['当前直属属性',String(direct)],['其他关联引用',String(refs)],
      ['图页记录数',before+' → '+now],['其他记录仅变更序号',compact?changed+' 条':same?'无变化':'未核实']);
    if(r.id_source==='result')m.notes.push('目标标识来自回执，已与备份核对。');
    if(present||remaining||refs||direct||expected==='neighbors_changed')m.warnings.push('请核对当前图页和备份，避免重复删除。');
    return true;
  }
  function pcbEvidence(m,v) {
    const r=v.pcb_evidence;
    const operations=['add_graphic_line','add_graphic_arc','add_outline_rect','add_outline_polygon','resize_outline_rect',
      'add_text','modify_text','add_npth_pad','modify_npth_pad','move_component','move_designator','add_track',
      'modify_track','add_via','modify_via','add_pour_rect','add_pour_polygon','rebuild_pour','remove'];
    const types=['VIA','POUR','LINE','ARC','POLY','PAD','STRING','COMPONENT','ATTR'];
    const labels={added:'仅当前存在',removed:'仅备份中存在',changed:'内容有变化',unchanged:'内容一致',
      absent_both:'两边均未找到',unverified:'无法核实'};
    const reasons={missing_target_id:'缺少明确的目标标识',conflicting_target_id:'计划与回执的目标标识不同',
      ambiguous_record_type:'无法确定原语类型',invalid_manifest:'目标记录不完整',backup_source_unavailable:'无法解析板源备份',
      current_source_unavailable:'无法解析当前板源',ambiguous_target:'无法唯一定位板上目标',
      derived_scope_unverified:'无法确认填充与覆铜边界的对应关系',net_scope_unverified:'无法核实网络和默认规则的对应关系'};
    if(v.document?.kind!=='pcb'||!operations.includes(v.operation)||!obj(r)||
       [v.structure_evidence,v.removal_evidence,v.replacement_evidence,v.item_evidence,v.sheet_evidence].some(x=>x!=null)||
       (r.id_source!==null && !['intent','result'].includes(r.id_source))||
       (r.record_type!==null && !types.includes(r.record_type))||
       (r.target_id!==null && !text(r.target_id))||!own(labels,r.target_relation)||
       (r.derived_relation!==null && (r.record_type!=='POUR'||!own(labels,r.derived_relation)))||
       (r.net_relation!==null && !own(labels,r.net_relation))||
       ![r.target_layer_before,r.target_layer_current].every(n=>n==null||count(n))||
       ![r.before_records,r.current_records,r.other_renumbered].every(x=>x===null||count(x))||
       ![r.other_records_unchanged,r.ticket_renumbering_only].every(x=>x===null||typeof x==='boolean')||
       (r.reason!==null && !own(reasons,r.reason))) return false;
    if(r.target_relation!=='unverified' && (!r.id_source||!r.record_type||!text(r.target_id)))return false;
    if(r.ticket_renumbering_only===true && (!r.other_records_unchanged || !r.other_renumbered ||
        r.other_renumbered>r.before_records || r.other_renumbered>r.current_records)) return false;
    if(r.target_id)m.facts.push(['目标图元',show(r.target_id)],['标识来源',r.id_source==='intent'?'执行前记录':r.id_source==='result'?'回执':'未核实']);
    m.facts.push(['板源目标'+(r.record_type?' · '+r.record_type:''),labels[r.target_relation]]);
    if(r.target_layer_before!=null || r.target_layer_current!=null)
      m.facts.push(['板源层号',show(r.target_layer_before)+' → '+show(r.target_layer_current)]);
    if(r.derived_relation!==null)m.facts.push(['关联填充',labels[r.derived_relation]]);
    if(r.net_relation!==null)m.facts.push(['网络与默认规则',labels[r.net_relation]]);
    if(count(r.before_records)&&count(r.current_records))m.facts.push(['板源记录数',r.before_records+' → '+r.current_records]);
    if(r.other_records_unchanged!==null)m.facts.push(['其余记录',r.ticket_renumbering_only?r.other_renumbered+' 条仅序号变化':
        r.other_records_unchanged?'内容与顺序一致':'另有变化']);
    if(r.reason)m.warnings.push('PCB 复核 · '+reasons[r.reason]);
    m.notes.push('仅对比备份和当前板源。还需核对原生图元、变更参数及 DRC。');
    return true;
  }
  function structure(m,operation,r) {
    if(!['add_board','add_pcb','add_schematic','rename_board','rename_pcb','rename_schematic'].includes(operation)||!obj(r))return false;
    const origins={intent:'原计划目标',result:'回执中的目标',missing:'缺少标识',conflict:'标识冲突'};
    const inventory={matches_before:'与操作前相同',matches_recorded_after:'与回执目录相同',
      differs_from_before:'与操作前不同，无后态可比',differs_from_both:'与前后目录都不同'};
    const terms={target_missing:'当前目录未见目标',matches_before:'目标和原目录一致',
      matches_recorded_after:'与回执及所请求的目录变更一致',matches_requested_delta:'只观察到所请求的目录变更',
      links_changed:'目标归属有变化',name_differs:'名称与请求不同',inventory_changed:'目录另有变化'};
    const reasons={missing:'没有确切目标标识',conflict:'记录的标识或目录相互矛盾',type_changed:'目标类型不同',
      reuse:'涉及复用对象',anchor_moved:'锚点归属变化',receipt_conflict:'回执与现场归属不符',
      after_conflict:'现场和已记录的后态不符',id_existed_before:'新增对象标识在操作前已存在'};
    if(!own(origins,r.target_id_source)||!own(inventory,r.inventory_relation)||
       ![r.target_present,r.type_matches,r.reuse_detected,r.matches_requested_name,r.matches_previous_name,
         r.links_match_recorded,r.added_pages_match,r.anchor_parent_matches,r.isolated_delta]
         .every(x=>x===null||typeof x==='boolean'))return false;
    m.facts.push(['目录对照',inventory[r.inventory_relation]],['目标来源',origins[r.target_id_source]]);
    if(r.relation==='unverified'){
      if(!own(reasons,r.reason))return false;
      m.warnings.push('工程结构暂不能核实 · '+reasons[r.reason]);
    }else{
      if(!own(terms,r.relation)||r.reason!==null||r.target_id_source!==(operation.startsWith('add_')?'result':'intent')||
         r.target_present!==(r.relation!=='target_missing'))return false;
      if(r.target_present&&(r.type_matches!==true||r.reuse_detected!==false||r.anchor_parent_matches===false))return false;
      if(['matches_recorded_after','matches_requested_delta'].includes(r.relation)&&
          (r.matches_requested_name!==true||r.isolated_delta!==true||r.links_match_recorded===false||
          r.relation==='matches_recorded_after'&&(r.inventory_relation!=='matches_recorded_after'||
            r.links_match_recorded!==true||r.added_pages_match===false)))return false;
      if(r.relation==='matches_before'&&(r.matches_previous_name!==true||r.inventory_relation!=='matches_before'))return false;
      m.facts.push(['结构观察',terms[r.relation]]);
    }
    m.facts.push(['目标仍在',show(r.target_present)],['名称符合请求',show(r.matches_requested_name)],
      ['目标关联一致',show(r.links_match_recorded)],['锚点归属一致',show(r.anchor_parent_matches)],
      ['新增页数一致',show(r.added_pages_match)],['目录仅有所请求的变更',show(r.isolated_delta)]);
    m.notes.push('目录与下方的锚点图纸分别核对。目录不含图页排序，未切换图纸。');
    return true;
  }
  function desktopResult(id,v,args) {
    if (!obj(v) || !obj(args) || v.error || v.issue || v.code || v.ok===false) return null;
    const m=model();
    if (id==='editor.windows') {
      if (v.project!==args.project || !text(v.project) || v.project_verified!==false ||
          !Array.isArray(v.items) || v.items.length!==v.total || v.total>128 ||
          !v.items.every(r=>text(r.mode)&&hash(r.window_id))) return null;
      m.subject=v.project;m.range=v.total+' 个窗口';
      m.notes.push('窗口标题匹配后仍需核对实际工程标识。');
      return table(m,'同名窗口',['模式','窗口标识'],v.items,r=>[cell(mode(r.mode)),cell(r.window_id)]);
    }
    if(!bound(v,args))return null;
    m.subject=v.editor.project+' · '+mode(v.editor.mode);
    if (id==='editor.save_scope')return saveScope(m,v,args);
    if (id==='operation.recheck') {
      const labels={matches_both:'与前后记录相同',matches_before:'与操作前相同',matches_recorded_after:'与记录的后态相同',
        differs_from_before:'与操作前不同，无后态可比',differs_from_both:'与前后记录都不同'};
      if (!own(labels,v.source_relation) || !hash(v.live_revision) || !hash(v.before_revision) ||
          v.plan_id!==args.plan_id || v.document?.id!==args.document_id || v.backup_verified!==true ||
          v.automatic_retry!==false || v.restored!==false || v.receipt_modified!==false || v.persistence_verified!==false) return null;
      m.facts=[['记录状态',show(v.recorded_state)],['原窗口一致',show(v.window_matches)],['标签一致',show(v.tab_matches)]];
      m.subject+=' · '+show(v.document.name);
      m.warnings.push('内容比较无法判定操作是否执行或独立落盘。本次没有重试、恢复或改写回执。');
      if(v.pcb_evidence!=null && !pcbEvidence(m,v))return null;
      if(v.structure_evidence!=null && !structure(m,v.operation,v.structure_evidence))return null;
      if(v.removal_evidence!=null && !removal(m,v.operation,v.removal_evidence))return null;
      if(v.replacement_evidence!=null){
        const r=v.replacement_evidence;
        const terms={matches_target:'当前观察符合换件目标',matches_before:'当前观察与换件前一致',
          other:'现场另有差异',unknown:'证据不足'};
        const reason={identity_ambiguous:'有多个候选实例',identity_missing:'无法确定实例身份',
          designator_unresolved:'位号归属不唯一',id_conflict:'图元标识冲突',source_unavailable:'源记录不可用',
          observation_unavailable:'现场读取失败',observation_changed:'观察期间图页变化',instance_unavailable:'实例信息不足'};
        if(v.operation!=='replace_part'||!own(terms,r.relation))return null;
        if(r.reason!=null){
          if(r.relation!=='unknown'||!own(reason,r.reason))return null;
          m.warnings.push('换件暂无法核实 · '+reason[r.reason]);
        }else{
          const bool=x=>typeof x==='boolean',maybe=x=>x===null||bool(x);
          if(!text(r.primitive_id)||!own(terms,r.part_relation)||r.part_relation==='unknown'||
             ![r.original_device_matches,r.placement_matches,r.pins_match].every(bool)||
             ![r.recorded_id_matches,r.target_fields_match,r.contacts_match,r.routes_match].every(maybe)||
             !count(r.pin_count)||r.contact_count!==null&&!count(r.contact_count)||
             r.system_device_id_verified!==false)return null;
          if(['matches_target','matches_before'].includes(r.relation)&&
             (r.part_relation!==r.relation||![r.placement_matches,r.pins_match,r.contacts_match,r.routes_match].every(Boolean)||
              (r.relation==='matches_target'?(r.original_device_matches || r.target_fields_match!==true ||
                r.recorded_id_matches===false):!r.original_device_matches)))return null;
          m.facts.push(['换件对照',terms[r.relation]],['观察实例',show(r.primitive_id)],
            ['回执标识一致',show(r.recorded_id_matches)],['目标属性一致',show(r.target_fields_match)],
            ['位置、朝向、封装与参与标志一致',show(r.placement_matches)],['引脚一致',show(r.pins_match)+' · '+r.pin_count],
            ['接线一致',show(r.contacts_match)+' · '+show(r.contact_count)],['完整路径一致',show(r.routes_match)]);
          if(r.changed_placement_fields!=null){
            const keys={x:'X',y:'Y',rotation:'转角',mirror:'镜像',bom:'加入 BOM',pcb:'转 PCB',footprint:'封装'};
            const changed=r.changed_placement_fields;
            if(!Array.isArray(changed)||changed.length>7||new Set(changed).size!==changed.length||
              changed.some(k=>!own(keys,k))||r.placement_matches!==(changed.length===0))return null;
            if(changed.length)m.warnings.push('与换件前不同 · '+changed.map(k=>keys[k]).join('、'));
          }
          m.notes.push('现场料号 · '+terms[r.part_relation]+'。器件库身份未独立验证，请另查器件属性、网表及 PCB 关联。');
        }
      }
      if(v.item_evidence) {
        const group=v.item_evidence, terms={matches_target:'与目标一致',matches_before:'与操作前一致',other:'其他值',unknown:'无法确认'};
        if(!Array.isArray(group.items) || group.items.length>128 ||
            !group.items.every(r=>text(r?.id)&&text(r.kind)&&own(terms,r.relation)))return null;
        for(const [k,title] of Object.entries(terms)) {
          const n=group.items.filter(r=>r.relation===k).length;
          if(group.counts?.[k]!==n)return null;
          if(n)m.facts.push([title,String(n)]);
        }
        m.notes.push('仅比较记录中的目标字段，不能推断改动来源。');
        for(const r of group.items)m.notes.push(show(r.id)+' · '+show(r.kind)+' · '+terms[r.relation]);
      }
      if (v.operation==='save_pages') m.notes.push('本次仅复核当前活动页。其他图页需另行核实。');
      if (v.sheet_evidence?.order) m.notes.push('图页顺序 · '+show(v.sheet_evidence.order));
      if (args.save_schematic_id!=null) {
        const s=v.sheet_evidence;
        if(v.operation!=='save_pages'||s?.save_schematic_id!==args.save_schematic_id||
          s.compared_page_id!==args.document_id||!Array.isArray(s.current_page_order)||
          !s.current_page_order.includes(args.document_id)||!count(s.backed_up_pages))return null;
        m.notes.push('仅对照当前页 · 备份共 '+s.backed_up_pages+' 页 · 当前页序 '+(s.current_page_order.indexOf(args.document_id)+1));
        if(s.parent_recorded!==true)m.warnings.push('原回执未记录父原理图，仅核实了当前归属。');
      }
      return table(m,labels[v.source_relation],['时点','修订 SHA-256'],[
        ['执行前',v.before_revision],['回执读回',v.after_revision],['现场',v.live_revision]
      ],r=>r.map(x=>cell(x)));
    }
    if(!validPage(m,v,args))return null;
    if(id==='schematic.page')return drawingPage(m,v,args);
    if(id==='pcb.inspect')return board(m,v,args);
    if(id==='editor.tabs') {
      if (!hash(v.revision) || args.expected_revision!=null && args.expected_revision!==v.revision) return null;
      return tabTable(m,v,'已开编辑标签',v.items);
    }
    if(id==='editor.selection') {
      if (!doc(v.document)||!hash(v.selection_id)||!v.items.every(text) ||
          args.document_id!=null && args.document_id!==v.document.id ||
          args.tab_id!=null && args.tab_id!==v.document.tab_id ||
          args.expected_selection!=null && args.expected_selection!==v.selection_id ||
          v.units!==(v.document.kind==='page'?'10 mil':'mil')) return null;
      m.subject+=' · '+show(v.document.name);
      m.facts=[['当前选中',String(v.total)],['鼠标坐标',position(v.cursor?.x,v.cursor?.y)??'未获取'],['单位',v.units]];
      if(v.timed_out) m.notes.push('等待期间未观察到选中集合变化。');
      else if(v.changed===true) m.notes.push('观察到选中集合变化。');
      return table(m,'选择与鼠标',['顺序','原语标识'],v.items,(id,i)=>[cell(v.offset+i+1),cell(id)]);
    }
    return null;
  }
  if(typeof window==='undefined') module.exports={desktopResult};
  else window.desktopResult=desktopResult;
})();
