(() => {
  'use strict';
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const text=s=>typeof s==='string' && !!s.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(s);
  const hash=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
  const lines=(...xs)=>xs.map(x=>x==null?'—':typeof x==='string'&&x.length>120?x.slice(0,119)+'…':String(x));
  const desc={
    unnumbered_component_hole:'无编号安装孔',terminal_owner_unpaired:'所属器件未配对',unnumbered_terminal:'无编号端子',
    terminal_number_unknown:'编号不明',terminal_number_ambiguous:'同号端子有歧义',terminal_inventory_incomplete:'端子资料不完整',
    number_not_observed_on_schematic:'原理图未见此编号',no_placed_pad_observed:'未见已放置焊盘',net_unknown:'网络不明',
    no_named_net_observed:'未见具名网络',no_pcb_declaration_observed:'未见板上声明',pcb_net_evidence_conflict:'板上声明与焊盘不符',
    declared_net_differs:'两侧网络名不同',number_and_net_agree:'编号和网名一致',schematic_identity_conflict:'原理图标识冲突',
    identity_ambiguous:'器件身份有歧义',identity_conflict:'器件身份冲突',uid_matches_reference_differs:'标识相同，位号不同',
    uid_matches_reference_unknown:'标识相同，位号不明',uid_and_reference_agree:'标识与位号一致',
    reference_match_uid_unverified:'仅核实位号对应',component_identity_unknown:'器件身份不明',
    component_not_observed_on_pcb:'板上未见此器件',pcb_component_unpaired:'板上器件未配对',
    component_outside_captured_subset_or_absent:'采集范围外或未见器件',unnumbered_board_hole:'独立安装孔',
    empty_signal:'没有端子的信号',pads_part_ref_repeated:'声明中位号重复',pads_part_without_placement:'声明未匹配放置实例',
    placement_not_listed_in_part_table:'放置实例不在声明表中'
  };
  function evidence(data) {
    if(!data)return lines('未配对');
    if(!count(data.count)||!count(data.unknown_nets)||!Array.isArray(data.nets)||!data.nets.every(s=>typeof s==='string') ||
       data.nets.length>8||!count(data.omitted_net_names))return lines('无法核实');
    return lines(data.count+' 项',...data.nets.map(n=>n||'空网络'),...(data.unknown_nets?['未知 '+data.unknown_nets]:[]),
      ...(data.omitted_net_names?['另有 '+data.omitted_net_names+' 个网名']:[]));
  }
  const categories={candidate:'变更候选',ambiguous:'有歧义',unknown:'证据不足'};
  const changes={
    component_add_candidate:'原理图独有器件',component_extra_candidate:'板上独有器件',
    reference_change_candidate:'位号差异',footprint_reference_change_candidate:'封装引用差异',
    pin_net_change_candidate:'引脚网络差异',part_scope_incomplete:'器件范围不完整',
    component_identity_ambiguous:'器件身份有歧义',reference_matches_different_uids:'同一位号对应不同标识',
    uid_pair_unverified:'身份配对未核实',component_absence_unverified:'缺件证据不足',reference_unverified:'位号未核实',
    footprint_namespace_differs:'跨库引用待核实',footprint_owner_unverified:'封装库归属未核实',footprint_unobserved:'未读到封装',
    pcb_pad_assignment_conflict:'板源与焊盘报告矛盾',pcb_pad_assignment_unverified:'板源焊盘映射未核实',
    pin_inventory_incomplete:'端子清单不完整',pin_number_ambiguous:'端子重号',pin_change_unverified:'缺少完整的端子依据',
    pin_or_placed_pad_unobserved:'未观察到引脚或板上焊盘',pin_net_unknown:'引脚网络未知',
    pcb_declaration_unverified:'板上网络声明未核实',pcb_net_evidence_conflict:'板上声明与实物焊盘不符',
    unassociated_pcb_evidence:'板上记录无法唯一归属'
  };
  function changeValue(value) {
    if (typeof value==='string') return lines(value||'明确无网名');
    if (text(value?.id) && text(value.library_id)) return lines(value.id,'库 '+value.library_id);
    if (count(value?.count) && Array.isArray(value.examples)) return lines(value.count+' 项',
      ...value.examples.slice(0,4).map(x=>x?.designator??x?.unique_id??'标识未知'));
    return lines(null);
  }
  function validTerminals(t) {
    return ['number_groups','paired_terminals','net_agree','net_differ','unverified','both_empty',
      'unknown_number_observations','incomplete_inventories'].every(k=>count(t?.[k])) &&
      t.net_agree+t.net_differ+t.unverified===t.number_groups && t.both_empty<=t.net_agree &&
      t.net_agree+t.net_differ<=t.paired_terminals && t.paired_terminals<=t.number_groups;
  }
  const marker={schematic:'原理图标记 project',pcb:'PCB 标记 project',neither:'两侧均未标记 project'};
  const states={matches_other_reference:'工程库元数据两次匹配另一侧引用',
    owner_differs:'工程库元数据两次报告不同的所属库',
    unverified:'缺少两次一致的工程库元数据',not_applicable:'不满足工程别名核对条件'};
  const groupCount=(b,names,n)=>Object.keys(names).every(k=>count(b?.[k])) &&
    Object.keys(names).reduce((sum,k)=>sum+b[k],0)===n;
  const definitions={matches:'两侧 UUID 引用同一份工程库定义',differs:'警告 · 工程库定义不同',not_compared:'工程库定义未对照'};
  function validDefinitionCoverage(c){
    const requested=c.project_definitions_requested,n=c.project_definitions;
    return requested===undefined && n===undefined ||
      typeof requested==='boolean' && count(n) && n<=c.parts && (requested||n===0);
  }
  function definitionCoverage(m,sch,pcb){
    if(sch.project_definitions_requested)
      m.facts.push(['原理图 · 定义已核实的器件',sch.project_definitions]);
    if(pcb?.project_definitions_requested)
      m.facts.push(['PCB · 定义已核实的器件',pcb.project_definitions]);
    if(sch.project_definitions_requested || pcb?.project_definitions_requested)
      m.notes.push('按器件计数，同一封装可被多件引用。仅核对工程库选择器、文档头、团队归属和原文摘要，未比较几何。');
    else if(sch.project_definitions_requested===false)
      m.notes.push('本次采集未请求工程库封装定义核对。');
  }
  function aliasScope(m,scope,cross) {
    const a=scope.footprint_alias;
    if(a===undefined)return true;
    if(!count(a?.pairs)||a.pairs!==(cross??0)||!count(scope.paired_components)||a.pairs>scope.paired_components||
        !count(a.same_asset_id)||a.same_asset_id>a.pairs||
        !groupCount(a.project_marker_side,marker,a.pairs)||!groupCount(a.metadata_state,states,a.pairs))return false;
    const s=a.metadata_state, checked=a.pairs-s.not_applicable;
    if(checked>a.same_asset_id||checked>a.pairs-a.project_marker_side.neither||
        a.same_asset_id-checked>a.project_marker_side.neither)return false;
    const d=a.project_definition_state;
    if(d!==undefined){
      if(!groupCount(d,definitions,a.pairs) || Object.keys(d).length!==3 || d.matches+d.differs>a.same_asset_id)return false;
      if(a.pairs){
        m.facts.push(['跨库 · 同一工程库定义',d.matches],['定义不同',d.differs],['定义未对照',d.not_compared]);
        m.notes.push('同一工程库定义指两侧封装 UUID 相同且指向同一份已核实的工程库定义。库标识仍不同，器件关联与封装几何仍须另行核对。');
        if(d.differs)m.warnings.push('有 '+d.differs+' 对同编号封装的工程库定义不同，请逐件核对引用。');
      }
    }
    if(a.pairs){
      m.facts.push(['跨库 · 同封装编号',a.same_asset_id],['元数据吻合',s.matches_other_reference]);
      m.notes.push('跨库核对按器件对计数。工程库元数据与另一侧引用吻合 '+s.matches_other_reference+
        ' 对，所属库不同 '+s.owner_differs+' 对，缺少证据 '+s.unverified+' 对，不满足条件 '+s.not_applicable+
        ' 对。元数据吻合不能证明封装的几何或版本相同。');
    }
    return true;
  }
  function aliasLine(row,scope) {
    const e=row.evidence, a=e?.footprint_alias, sch=row.schematic_value, pcb=row.pcb_value;
    if(![sch?.library_id,sch?.id,pcb?.library_id,pcb?.id].every(text)||sch.library_id===pcb.library_id||
        e?.matched_by!=='unique_id'||e.geometry_compared!==false||row.category!=='unknown'||a?.association_verified!==false||
        a.same_asset_id!==(sch.id===pcb.id)||!Object.hasOwn(states,a.metadata_state))return null;
    const side=sch.library_id==='project'?'schematic':pcb.library_id==='project'?'pcb':'neither';
    const state=a.metadata_state, applicable=side!=='neither'&&a.same_asset_id;
    if(a.project_marker_side!==side||!scope.project_marker_side[side]||!scope.metadata_state[state]||
        (state==='not_applicable')===applicable||
        a.metadata_observations!==(applicable&&state!=='unverified'?2:null))return null;
    const detail=[a.same_asset_id?'封装编号相同':'封装编号不同',marker[side],states[state]];
    if(scope.project_definition_state!==undefined){
      const value=a.project_definition_state;
      if(!Object.hasOwn(definitions,value)||!scope.project_definition_state[value]||
          value!=='not_compared'&&!a.same_asset_id)return null;
      detail.push(definitions[value]);
    }else if(a.project_definition_state!==undefined)return null;
    return detail;
  }
  function appendCoverage(m,scope,statuses) {
    if(scope.terminal_evidence!=null){
      const t=scope.terminal_evidence;
      if(!validTerminals(t)||!['paired_components','unpaired_schematic_components','unpaired_pcb_components',
          'schematic_omitted','opaque_pads_part_entries'].every(k=>count(scope[k])) ||
          typeof scope.schematic_subset!=='boolean'||![true,false,null].includes(scope.pads_part_table_present)||
          scope.subset_only!==(scope.schematic_subset && scope.schematic_omitted===0 &&
            scope.pads_part_table_present===true && scope.opaque_pads_part_entries===0))return false;
      m.facts.push(['器件配对',scope.paired_components],['编号组',t.number_groups],['一针一焊盘',t.paired_terminals],
        ['网名一致',t.net_agree],['网名不同',t.net_differ],['端子待核实',t.unverified]);
      m.notes.push('未配对的器件 · 原理图 '+scope.unpaired_schematic_components+' 个，PCB '+scope.unpaired_pcb_components+
        ' 个。两侧明确空网 '+t.both_empty+' 组已计入一致数。未核实实际走线。');
      const table=scope.pads_part_table_present===true?'已读到':scope.pads_part_table_present===false?'未读到':'未确认';
      m.notes.push((scope.schematic_subset?'采集范围限已加载父图中按位号与 UID 唯一核实的子集。':'')+
        '原理图网表未纳入 '+scope.schematic_omitted+' 项，PCB 器件表'+table+'，未识别 '+scope.opaque_pads_part_entries+' 项。'+
        (scope.subset_only?'范围提示本身不代表漏件，也不能证明整板覆盖。':''));
      if(t.unknown_number_observations||t.incomplete_inventories)m.warnings.push('有 '+t.unknown_number_observations+
        ' 项编号未知，'+t.incomplete_inventories+' 份端子清单不完整。');
    }
    const cross=statuses?.footprint_namespace_differs;
    if(!aliasScope(m,scope,cross))return false;
    if(count(cross) && cross)m.notes.push('全部记录中有 '+cross+' 项封装报告的库标识不同。尚不能据此判断需要换封装。');
    return true;
  }
  function changeList(m,v,a,previous) {
    const c=v.unfiltered_category_counts, scope=v.change_scope;
    if (!c || typeof c!=='object' || Array.isArray(c) || !Object.entries(c).every(([k,n])=>Object.hasOwn(categories,k) && count(n)) ||
        a.change_category!=null && !Object.hasOwn(categories,a.change_category) ||
        a.change_status!=null && (!text(a.change_status) || !Object.hasOwn(changes,a.change_status)) ||
        scope?.direction!=='schematic_to_pcb' || scope.applied!==false || scope.saved!==false || scope.executable!==false ||
        scope.routed_copper_compared!==false || scope.footprint_geometry_compared!==false || !count(scope.unnumbered_mounting_holes_excluded)) return null;
    m.title='原理图到 PCB 的变更清单';
    m.range=(a.change_status?changes[a.change_status]:'当前筛选')+' '+v.total+' 项';
    for(const [k,name] of Object.entries(categories))m.facts.push(['全部 · '+name,c[k]??0]);
    m.notes.push('仅供复核，未执行或保存变更。请核对装配意图和封装几何。安装孔单列排除 '+scope.unnumbered_mounting_holes_excluded+' 个。');
    if(!appendCoverage(m,scope,v.unfiltered_status_counts))return null;
    const alias=scope.footprint_alias, totals=alias?.project_definition_state;
    const sc=v.schematic_coverage,pcb=v.pcb_coverage;
    if(totals!==undefined){
      // Historical PCB coverage is absent from a changed baseline. The
      // schematic is the same capture, so its bound always applies.
      const checked=totals.matches+totals.differs;
      if(checked>(sc.project_definitions??0) || !previous && checked>(pcb.project_definitions??0) ||
          alias.pairs>(c.unknown??0))return null;
    }else if(sc.project_definitions_requested && v.unfiltered_status_counts?.footprint_namespace_differs)return null;
    const used={matches:0,differs:0,not_compared:0};
    m.headers=['位号 / 端子','分类与依据','原理图','PCB','网络与封装依据'];
    for (const r of v.items) {
      if (!text(r?.status) || !Object.hasOwn(changes,r.status) || !Object.hasOwn(categories,r.category) ||
          !c[r.category] || a.change_category!=null && a.change_category!==r.category ||
          a.change_status!=null && a.change_status!==r.status ||
          (r.category==='candidate')!==r.status.endsWith('_candidate')) return null;
      const state=r.evidence?.footprint_alias?.project_definition_state;
      if(state!==undefined && (r.status!=='footprint_namespace_differs' || !text(state) || !Object.hasOwn(definitions,state) ||
          !totals || ++used[state]>totals[state]))return null;
      const declaration=r.evidence?.pcb_declarations;
      const nets=Array.isArray(declaration?.nets)?declaration.nets.slice(0,4).map(n=>n||'明确无网名'):[];
      if (r.status==='footprint_namespace_differs' && scope.terminal_evidence){
        const t=r.evidence?.terminal_evidence;
        if(!validTerminals(t)||t.number_groups>scope.terminal_evidence.number_groups)return null;
        nets.push('网名一致 '+t.net_agree+' · 不同 '+t.net_differ,'待核实 '+t.unverified+' · 含双空网 '+t.both_empty);
      }
      if(r.status==='footprint_namespace_differs' && scope.footprint_alias){
        const detail=aliasLine(r,scope.footprint_alias);
        if(!detail)return null;
        nets.push(...detail);
      }
      const assignment=r.evidence?.pad_assignment;
      if(['reference_change_candidate','pin_net_change_candidate'].includes(r.status) && r.evidence?.eco){
        const step=r.evidence.eco,eco=typeof window==='undefined'?require('./board_eco.js'):window.boardEco;
        const why=eco?.reasons && Object.hasOwn(eco.reasons,step.reason)?eco.reasons[step.reason]:'证据不足';
        const selected=eco?.candidate?.(r);
        if(!selected)nets.push('不能直接带入 · '+why);
        else if(selected.kind==='reassign_pad_net'){
          nets.push('可预检单焊盘改网 · 需另行确认','PCB 原网 '+selected.from+' → 原理图目标网 '+selected.to,
            '接触与锁定须在预检核对，不布线。');
        }else nets.push('可逐件预检位号 · 需另行确认');
      }
      if(assignment)nets.push('板源 · '+(assignment.net==null?'未取得':assignment.net||'明确无网名'));
      if(r.status==='part_scope_incomplete'){
        const e=r.evidence;
        if(!e)return null;
        m.rows.push([lines('范围提示'),lines(categories[r.category],e.subset_only?'仅限当前父图':changes[r.status]),
          lines(e.schematic_subset?'仅核对父图子集':'父图观察','未纳入 '+e.schematic_omitted+' 项'),
          lines(e.pads_part_table_present?'有器件表':'未确认器件表','不明条目 '+e.opaque_pads_part_entries),lines(null)]);
        continue;
      }
      m.rows.push([lines(r.schematic_designator??r.pcb_designator,
        ...(r.schematic_designator && r.pcb_designator && r.schematic_designator!==r.pcb_designator?['板上 '+r.pcb_designator]:[]),
        ...(r.number!=null?['端子 '+r.number]:[])),lines(categories[r.category],changes[r.status]),
        changeValue(r.schematic_value),changeValue(r.pcb_value),nets.length?lines(...nets):lines(null)]);
    }
    return m;
  }
  function captureFootprints(model,coverage,d){
    if(d==null)return true;
    const labels={uid_missing:'网表未提供唯一标识',identity_conflict:'位号或唯一标识冲突',
      identity_ambiguous:'实例身份不唯一',loaded_instance_not_found:'在已加载的实例中未找到',
      reference_unavailable:'已定位实例，封装引用不完整'};
    if(d.included!==coverage.parts||d.omitted!==coverage.omitted_unscoped_parts||
        !count(d.counts?.observed)||!d.examples)return false;
    let total=d.counts.observed;
    const warnings=[];
    for(const [key,label] of Object.entries(labels)){
      const n=d.counts[key],refs=d.examples[key];
      if(!count(n)||!Array.isArray(refs)||refs.length>Math.min(4,n)||new Set(refs).size!==refs.length||
          refs.some(r=>typeof r!=='string'||!/^[A-Za-z]{1,16}[0-9]{1,12}$/.test(r)))return false;
      total+=n;
      if(n)warnings.push(label+' '+n+' 项'+(refs.length?'，例如 '+refs.join('、'):'')+'。');
    }
    if(total!==d.included)return false;
    model.facts.push(['已读到封装引用',d.counts.observed+' / '+total]);
    model.warnings.push(...warnings);
    if(d.counts.loaded_instance_not_found)
      model.notes.push('请检查相关图页是否已加载，并确认位号与唯一标识，再重新采集。未命中实例不能证明缺少封装。');
    if(d.counts.observed)model.notes.push('读到封装引用仅代表取得库和封装标识。是否存在对应定义还需单独核对。');
    return true;
  }
  function result(id,v,a,previous=false) {
    const capture=id==='board.capture_schematic',e=v?.editor;
    if (!capture && id!=='board.compare_netlist' || !a || v?.code || v?.error || v?.issue ||
        ![e?.project,e?.project_id,v?.board_id,v?.page_id,v?.schematic_id].every(text) || !hash(e.window_id) ||
        a.project!==e.project || a.project_id!==e.project_id || a.window_id!=null && a.window_id!==e.window_id ||
        v.board_id!==a.board_id || !count(v.captured_at)||!count(v.expires_at)||v.expires_at-v.captured_at!==900 ||
        !text(v.capture_id) || !v.capture_id.startsWith('net-'+v.captured_at+'-') ||
        !hash(v.capture_id.slice(('net-'+v.captured_at+'-').length)))return null;
    const m={subject:e.project+' · 逻辑板 '+v.board_id,range:'',facts:[],rows:[],headers:[],notes:[],warnings:[]};
    const sc=capture?v.coverage:v.schematic_coverage;
    if(![sc?.parts,sc?.terminal_observations,sc?.omitted_unscoped_parts].every(count) ||
        !validDefinitionCoverage(sc))return null;
    m.facts.push(['原理图器件',sc.parts],['原理图端子',sc.terminal_observations]);
    if(sc.scope==='single_page_parent_inventory_verified'){
      m.facts.push(['当前父图','单页器件已逐件核对']);
      m.notes.push('当前父图只有一页，原文、原生实例和网表的器件与脚号一致。网表未独立证明跨原理图的电气范围，不能据此请求整板导入。');
    }
    if(sc.omitted_unscoped_parts)m.warnings.push('未纳入 '+sc.omitted_unscoped_parts+' 个父级范围无法核实的原理图器件。');
    if(capture) {
      if(a.page_id!==v.page_id || a.schematic_id!==v.schematic_id || !hash(v.revision) ||
          a.check_project_footprints!==undefined && typeof a.check_project_footprints!=='boolean' ||
          (a.check_project_footprints===true)!==(sc.project_definitions_requested===true))return null;
      if(!captureFootprints(m,sc,v.footprint_diagnostics))return null;
      definitionCoverage(m,sc);
      m.title='已在本机保留原理图网表摘要';
      m.range='有效期 15 分钟';
      m.notes.push('请在同一窗口中手动切到此逻辑板的 PCB，再刷新桌面工程目录，选择“对照原理图网表”。',
        '本机标识 '+v.capture_id,'到期后不可再用。后续访问会清理过期记录。');
      return m;
    }
    const pcb=v.pcb_coverage;
    if (!text(a.pcb_id) || v.pcb_id!==a.pcb_id || v.capture_id!==a.capture_id ||
        v.view!==(a.view??'findings') || !['findings','components','terminals','all','changes'].includes(v.view) ||
        !hash(v.snapshot_id) || a.expected_snapshot!=null && a.expected_snapshot!==v.snapshot_id ||
        !hash(v.schematic_revision) || !hash(v.pcb_revision) || v.simultaneous!==false || v.electrical_verified!==false ||
        ![pcb?.parts,pcb?.terminal_observations,v.total,v.offset].every(count) || v.offset!==(a.offset??0) ||
        !Array.isArray(v.items) || v.items.length!==Math.max(0,Math.min(a.limit??20,v.total-v.offset)) ||
        v.next_offset!==(v.items.length+v.offset<v.total?v.items.length+v.offset:null) ||
        !validDefinitionCoverage(pcb) || (pcb.project_definitions_requested===true)!==
          (v.view==='changes' && sc.project_definitions_requested===true))return null;
    m.title='原理图与 PCB 网络对照';m.range=v.total+' 项 · '+v.view;
    m.facts.push(['板上器件',pcb.parts],['板上端子记录',pcb.terminal_observations]);
    definitionCoverage(m,sc,pcb);
    m.notes.push('比较早先采集的原理图和当前板的网络声明与焊盘。两个文档的读取时间不同，未检查实际走线或制造条件。');
    if(v.total===0)m.notes.push('当前筛选未返回明细，不代表连接已全部验证。');
    if((v.change_status??null)!==(a.change_status??null))return null;
    if(v.view==='changes')return changeList(m,v,a,previous);
    if(a.change_category!=null || a.change_status!=null)return null;
    m.headers=['两侧位号 / 端子','观察结果','原理图','板上声明','已放焊盘'];
    for(const r of v.items) {
      if(!text(r?.status) || typeof r.finding!=='boolean' ||
          !['terminal','component','pcb_observation'].includes(r.kind) || v.view==='findings'&&!r.finding)return null;
      const title=lines(r.schematic_designator,r.pcb_designator,...(r.number!=null?['#'+r.number]:[]));
      const status=lines(Object.hasOwn(desc,r.status)?desc[r.status]:r.status,...(r.finding?['待复核']:[]));
      if(r.kind==='component')m.rows.push([title,status,lines(r.schematic_unique_id),lines(r.pcb_unique_id),
        lines(r.terminal_pairing?'按编号对照':'未配对')]);
      else if(r.schematic)m.rows.push([title,status,evidence(r.schematic),evidence(r.pcb_declarations),evidence(r.placed_pads)]);
      else m.rows.push([title,status,lines('来源',r.origin??r.kind),lines('已观察网名',r.net),lines('未配对')]);
    }
    return m;
  }

  // A capture is a short-lived local record. Retain only its public handle
  // and exact binding in this console window while the user changes tabs.
  const handles=new Map();
  const key=(a,board)=>JSON.stringify([a.project,a.project_id,a.window_id,board]);
  function remember(v,a,now=Date.now()/1000) {
    if(!result('board.capture_schematic',v,a) || now<v.captured_at || now>=v.expires_at)return false;
    for(const [k,h] of handles)if(h.expires<=now)handles.delete(k);
    if(handles.size>=32)handles.delete(handles.keys().next().value);
    handles.set(key(v.editor,v.board_id),{id:v.capture_id,issued:v.captured_at,expires:v.expires_at});
    return true;
  }
  function lookup(target,board,now=Date.now()/1000) {
    const h=handles.get(key(target,board));
    return h && now>=h.issued && now<h.expires?h.id:null;
  }
  const api={result,remember,lookup,appendCoverage,definitionCoverage};
  if(typeof window==='undefined')module.exports=api;
  else window.boardCompare=Object.freeze(api);
})();
