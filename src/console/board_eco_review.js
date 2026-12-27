(() => {
  'use strict';
  const list=()=>typeof window==='undefined'?require('./board_compare.js'):window.boardCompare;
  const count=n=>Number.isSafeInteger(n) && n>=0;
  const hash=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
  const object=v=>!!v && typeof v==='object' && !Array.isArray(v);
  const equal=(a,b)=>a===b || object(a) && object(b) && Object.keys(a).length===Object.keys(b).length &&
    Object.keys(a).every(k=>Object.hasOwn(b,k) && equal(a[k],b[k]));
  const title={remaining:'仍见',added:'新增观察',disappeared:'本次未见'};
  const targetLabels={matches:'与目标一致',unchanged:'仍为原值',differs:'其他结果',unverified:'原目标待核'};
  const reasons={
    target_value:'目标值',baseline_value:'原值',other_value:'当前值',
    component_still_absent:'仍未观察到新增器件',component_still_present:'额外器件仍在',
    component_unobserved:'未定位到器件，不能推断已删除',identity_unverified:'身份或位号证据不足',
    footprint_unverified:'封装引用或归属未核实',footprint_differs:'同库封装编号不同',
    terminals_unverified:'端子或网名证据不完整',terminals_differ:'端子与目标不符',
    component_matches:'新增器件的身份、封装和端子相符'
  };
  function targetLines(row,counts,seen){
    const x=row.target_observation;
    if(!counts||row.transition==='added'||row.category!=='candidate')return x===undefined?[]:null;
    if(!object(x)||!Object.hasOwn(targetLabels,x.status)||++seen[x.status]>counts[x.status]||
       !Object.hasOwn(reasons,x.reason))return null;
    const allowed={matches:['target_value','component_matches'],
      unchanged:['baseline_value','component_still_absent','component_still_present'],
      differs:['other_value','footprint_differs','terminals_differ'],
      unverified:['component_unobserved','identity_unverified','footprint_unverified','terminals_unverified']};
    if(!allowed[x.status].includes(x.reason))return null;
    const value=x.observed_value;
    const current=value===null?'':typeof value==='string'?(value||'明确空网'):
      object(value)&&typeof value.library_id==='string'&&typeof value.id==='string'?
        value.library_id+' / '+value.id:null;
    if(current===null)return null;
    const lines=[targetLabels[x.status]+' · '+reasons[x.reason]+(current?' '+current:'')];
    if(x.terminals!=null){
      const t=x.terminals;
      if(row.status!=='component_add_candidate'||!object(t)||
          ![t.expected,t.matches,t.differs,t.unverified,t.extra].every(count)||
          t.expected!==t.matches+t.differs+t.unverified||
          x.status==='matches'&&(!t.expected||t.differs||t.unverified||t.extra))return null;
      lines.push('端子相符 '+t.matches+'/'+t.expected+'，不同 '+t.differs+'，待核 '+t.unverified+'，额外 '+t.extra);
    } else if(row.status==='component_add_candidate' && x.status==='matches')return null;
    return lines;
  }
  const gaps={
    multiple_parent_schematics:'此板有多份原理图',schematic_subset:'原理图仅采集父图子集',
    schematic_inventory_only:'单页器件清单已核对，跨原理图电气范围仍待核实',
    schematic_omitted:'原理图有未纳入项',pads_part_table_unavailable:'板上器件表未确认',
    opaque_pads_entries:'器件表有不明记录',ambiguous_rows:'存在歧义',unknown_rows:'存在未核实项',
    terminal_inventory_missing:'端子清单不完整',footprint_reference_missing:'缺少封装引用',
    new_component_terminals_unverified:'新增器件端子未核实',schematic_inventory_empty:'原理图器件清单为空',
    part_identity_unverified:'器件身份或位号待核实'
  };
  const sum=c=>object(c) && Object.values(c).every(count)?Object.values(c).reduce((a,b)=>a+b,0):null;
  const totals=s=>count(s?.total) && s.total===sum(s.categories) && s.total===sum(s.statuses);
  // The counts describe all candidates, independently of this page.
  function validAdditions(s){
    const inventory=s.schematic_coverage,n=s.new_component_terminals,c=s.statuses.component_add_candidate??0;
    const unresolved=s.gaps.includes('new_component_terminals_unverified');
    if(!count(inventory?.parts) || !count(inventory.terminal_observations) ||
        s.gaps.includes('schematic_inventory_empty')!==(inventory.parts===0))return false;
    if(n===undefined)return c===0 && !unresolved;
    if(!object(n) || !['candidates','unverified_components','missing_inventories','empty_inventories',
        'pin_observations','invalid_numbers','duplicate_number_rows','unknown_nets','explicit_unassigned']
        .every(k=>count(n[k])))return false;
    const absent=n.missing_inventories+n.empty_inventories, bad=n.invalid_numbers+n.duplicate_number_rows;
    return c===n.candidates && c<=(s.categories.candidate??0) && c<=inventory.parts &&
      absent<=n.unverified_components && n.unverified_components<=c &&
      unresolved===(n.unverified_components>0) && n.pin_observations<=inventory.terminal_observations &&
      c-absent<=n.pin_observations && (c>absent || n.pin_observations===0) &&
      bad<=n.pin_observations && n.unknown_nets+n.explicit_unassigned<=n.pin_observations &&
      (n.unverified_components>absent)===(bad>0 || n.unknown_nets>0);
  }
  function canPreview(v){
    const s=v.summary,scope=s.change_scope;
    return !v.observation_changed && s.parent_count===1 && s.gaps.length===0 && s.categories.candidate>0 &&
      !s.categories.unknown && !s.categories.ambiguous && scope.schematic_subset===false &&
      scope.schematic_omitted===0 && scope.pads_part_table_present===true && scope.opaque_pads_part_entries===0 &&
      scope.terminal_evidence?.unverified===0 && scope.terminal_evidence.incomplete_inventories===0 &&
      scope.terminal_evidence.unknown_number_observations===0;
  }
  // Use the same row, coverage and namespace checks as board.compare_netlist.
  // Removed evidence belongs to the baseline even if its category is absent now.
  function side(v,a,s,items) {
    const offset=items.length?0:s.total,limit=items.length||1;
    const data={...v,items,view:'changes',offset,total:s.total,
      next_offset:offset+items.length<s.total?offset+items.length:null,
      schematic_coverage:v.summary.schematic_coverage,pcb_coverage:v.summary.pcb_coverage,
      unfiltered_status_counts:s.statuses,unfiltered_category_counts:s.categories,change_scope:s.change_scope,
      electrical_verified:false};
    return list()?.result('board.compare_netlist',data,{...a,view:'changes',offset,limit},
      s===v.baseline_summary && v.observation_changed);
  }
  function result(id,v,a){
    if(id!=='board.eco_review'||!object(a)||a.change_status!=null||a.change_category!=null||
        !object(v)||v.applied!==false||v.saved!==false||
        v.resolution_verified!==false||v.schematic_live_verified!==false||v.simultaneous!==false)return null;
    const s=v.summary,b=v.baseline_summary,t=v.transitions,n=a.limit??20;
    if(!object(t)||!totals(s)||!totals(b)||!count(t.remaining)||!count(t.added)||!count(t.disappeared)||
        ![v.total,v.offset,v.baseline_at,v.observed_at,s.parent_count].every(count)||s.parent_count<1||
        s.schematic_live_verified!==false||s.electrical_verified!==false||s.simultaneous!==false||
        s.routed_copper_compared!==false||s.native_change_set_verified!==false||
        !Array.isArray(s.gaps)||s.gaps.some(k=>!Object.hasOwn(gaps,k))||
        !validAdditions(s)||
        t.remaining+t.added!==s.total||t.remaining+t.disappeared!==b.total||
        v.total!==s.total+t.disappeared||!Array.isArray(v.items)||v.offset!==(a.offset??0)||
        !count(n)||!n||n>100||v.items.length!==Math.max(0,Math.min(n,v.total-v.offset))||
        v.next_offset!==(v.offset+v.items.length<v.total?v.offset+v.items.length:null)||
        !(v.captured_at<=v.baseline_at && v.baseline_at<=v.observed_at && v.observed_at<v.expires_at)||
        typeof v.baseline_id!=='string'||!v.baseline_id.startsWith('eco-'+v.expires_at+'-')||
        !hash(v.baseline_id.slice(('eco-'+v.expires_at+'-').length))||
        !hash(v.baseline_snapshot_id)||!hash(v.baseline_pcb_revision)||
        v.baseline_created!==(a.baseline_id==null)||!v.baseline_created&&a.baseline_id!==v.baseline_id||
        v.baseline_created&&(v.baseline_at!==v.observed_at || v.offset || a.expected_snapshot!=null)||
        v.observation_changed!==(v.baseline_snapshot_id!==v.snapshot_id)||
        v.pcb_source_changed!==(v.baseline_pcb_revision!==v.pcb_revision)||
        !v.observation_changed&&(t.added||t.disappeared||v.pcb_source_changed||!equal(b,brief(s)))||
        v.baseline_created&&v.observation_changed || v.offset>0 && !hash(a.expected_snapshot))return null;
    // A remaining row belongs to both counts. Check page counts against
    // each scope separately, including repeated aliases on the same page.
    const now=side(v,a,s,v.items.filter(r=>r?.transition!=='disappeared'));
    const old=side(v,a,b,v.items.filter(r=>r?.transition!=='added'));
    if(!now||!old)return null;
    const setup=v.baseline_created;
    const m={title:setup?'已建立 PCB 复核基线':'整板变更前后复核',subject:now.subject,range:v.total+' 项对照',
      facts:[['基线',b.total],['当前',s.total],['仍见',t.remaining],['新增观察',t.added],['本次未见',t.disappeared],
        ['当前候选',s.categories.candidate??0],['有歧义',s.categories.ambiguous??0],['证据不足',s.categories.unknown??0],
        ['同板父图',s.parent_count]],
      headers:['相对基线',...now.headers],rows:[],notes:[
        '两次对照共用较早的原理图采集。证据或身份改变时，旧行可能消失并出现新行。未见一行不能证明该项已解决。',
        '只读清单，未导入或保存。需另核实际布线、封装几何与电气正确性。',
        '基线编号 '+v.baseline_id,'原理图采集与基线有效至 '+new Date(v.expires_at*1000).toLocaleTimeString('zh-CN',{hour12:false})+'。'
      ],warnings:[]};
    const added=s.new_component_terminals;
    if(added?.candidates){
      m.facts.push(['新增器件候选',added.candidates],['端子待核器件',added.unverified_components],
        ['新增器件脚数',added.pin_observations]);
      m.notes.push('全部新增器件候选中，缺引脚清单 '+added.missing_inventories+' 件，清单为空 '+added.empty_inventories+
        ' 件。按脚统计：脚号无效 '+added.invalid_numbers+' 条，同件重号的后续记录 '+added.duplicate_number_rows+
        ' 条，网名不明 '+added.unknown_nets+' 条，明确空网 '+added.explicit_unassigned+' 条。明确空网不计入网名不明。');
      if(added.unverified_components)m.warnings.push('请先核对新增器件的引脚清单、原始脚号和网络。候选仍列出，整板导入预检已阻断。');
    }
    if(s.gaps.includes('schematic_inventory_empty'))m.warnings.push('请核对目标原理图、活动页和采集范围。清单为空时请勿按缺件处理现有 PCB。');
    list().definitionCoverage(m,s.schematic_coverage,s.pcb_coverage);
    if(!list().appendCoverage(m,s.change_scope,s.statuses))return null;
    const before=b.change_scope.footprint_alias?.project_definition_state;
    if(v.observation_changed && before)
      m.notes.push('基线跨库封装 · 同一工程库定义 '+before.matches+' 对，定义不同 '+before.differs+' 对，未对照 '+before.not_compared+' 对。本次未见的行沿用基线证据。');
    if(s.gaps.includes('schematic_inventory_only'))m.facts.push(['原图核对','单页器件与脚号已核对']);
    if(s.change_scope.schematic_subset)
      m.notes.push('同板父图只统计本逻辑板下的原理图。工程内还有其他原理图时，即使同板父图只有一份，也不能凭此子集导入整板。');
    if(setup)m.notes.unshift('首次读取以当前板为基线。处理后用同一基线复核，请保持原窗口和 PCB 标签。');
    if(v.observation_changed)m.notes.push(v.pcb_source_changed?'PCB 源修订已有变化。':'板源修订相同，其他观察证据有变化。');
    if(s.gaps.length)m.warnings.push('证据缺口 · '+s.gaps.map(k=>gaps[k]).join('、'));
    if(canPreview(v))
      m.notes.push('整板预检前请回到原理图同页独立采集，再切回原 PCB。预检需单独填写新的采集编号。');
    if(Date.now()/1000>=v.expires_at)m.warnings.push('这份基线已过期，需重新采集并建立基线。');
    const goals=v.target_observations,seen={matches:0,unchanged:0,differs:0,unverified:0};
    if(goals!=null){
      if(setup||!object(goals)||!count(goals.total)||goals.total!==(b.categories.candidate??0)||
        !Object.keys(seen).every(key=>count(goals[key]))||
        Object.keys(seen).reduce((n,key)=>n+goals[key],0)!==goals.total)return null;
      if(goals.total){
        m.facts.push(['基线候选',goals.total],...Object.keys(seen).map(key=>[targetLabels[key],goals[key]]));
        m.notes.unshift('按基线候选逐项核对当前 PCB，统计包含全部分页。相符只表示对应字段有据可查，不能判断由谁修改或是否保存。');
      }
    }
    const used={remaining:0,added:0,disappeared:0};
    let currentIndex=0,priorIndex=0;
    for(const row of v.items){
      const step=row?.transition, report=step==='disappeared'?b:s;
      if(!Object.hasOwn(title,step)||++used[step]>t[step]||!report.statuses[row.status]||
          step==='remaining'&&(!b.statuses[row.status]||!b.categories[row.category]))return null;
      const detail=step==='disappeared'?old.rows[priorIndex]:now.rows[currentIndex++];
      if(step!=='added')priorIndex++;
      const lines=targetLines(row,goals,seen);
      if(!lines)return null;
      m.rows.push([[setup?'基线':title[step],...lines],...detail]);
    }
    return m;
  }
  function brief(s){return {total:s.total,categories:s.categories,statuses:s.statuses,change_scope:s.change_scope};}
  function choicesFor(v,a,ctx){
    const resultModel=result('board.eco_review',v,a);
    const now=Date.now()/1000,e=v?.editor;
    if(!resultModel||!object(ctx)||now<v.observed_at||now>=v.expires_at||ctx.page_id||ctx.pcb_id!==v.pcb_id||
        ctx.project!==e.project||ctx.project_id!==e.project_id||ctx.window_id!==e.window_id||
        ctx.board_id && ctx.board_id!==v.board_id || ctx.document_id && ctx.document_id!==v.pcb_id||
        ctx.tab_id && ctx.tab_id!==v.tab_id)return [];
    const recent=list().lookup?.(e,v.board_id,now);
    const mode=typeof window!=='undefined'?window.ecoWorkflow?.reviewAccess?.(v,a,ctx):null;
    if(mode==='blocked' || recent && recent!==v.capture_id && mode!=='readonly')return [];
    const binding={project:e.project,project_id:e.project_id,window_id:e.window_id,board_id:v.board_id,
      pcb_id:v.pcb_id,capture_id:v.capture_id};
    const base={...binding,baseline_id:v.baseline_id};
    const next=[['按原基线重新复核',{id:'board.eco_review',args:{...base}}]];
    if(v.next_offset!==null)next.push(['复核下一页',{id:'board.eco_review',args:{...base,
      offset:v.next_offset,limit:a.limit??20,expected_snapshot:v.snapshot_id}}]);
    if(mode==='readonly')return next;
    // Compare reads a new PCB observation. It cannot consume the review cursor or baseline.
    const lookup=(label,filters)=>next.push([label,{id:'board.compare_netlist',
      args:{...binding,view:'changes',...filters}}]);
    const s=v.summary;
    if(s.statuses.reference_change_candidate)
      lookup('重查位号候选',{change_category:'candidate',change_status:'reference_change_candidate'});
    if(s.statuses.pin_net_change_candidate)
      lookup('重查单焊盘改网候选',{change_category:'candidate',change_status:'pin_net_change_candidate'});
    if(s.categories.ambiguous)lookup('重查歧义项',{change_category:'ambiguous'});
    if(s.statuses.footprint_namespace_differs)
      lookup('重查跨库封装',{change_category:'unknown',change_status:'footprint_namespace_differs'});
    if(canPreview(v))
      next.push(['带入整板导入预检',{id:'board.import_preview',args:{...base,expected_snapshot:v.snapshot_id}}]);
    return next;
  }
  function attach(root,v,a,choices){
    if(!root||typeof choices?.current!=='function'||typeof choices.open!=='function'||
        choices.args!=null && !equal(choices.args,a))return false;
    const options=choicesFor(v,a,choices.context);
    if(!options.length)return false;
    const stamp=JSON.stringify([v,a,choices.context]),group=document.createElement('div');
    group.className='tool-row';
    for(const [label,next] of options){
      const button=document.createElement('button');
      button.type='button';button.className='btn';button.textContent=label;
      button.addEventListener('click',()=>{
        if(!button.isConnected||!root.contains(button))return;
        let ctx;
        try{ctx=choices.current();}catch{ctx=null;}
        if(!ctx || stamp!==JSON.stringify([v,a,ctx]) || choices.args!=null && !equal(choices.args,a) ||
            !choicesFor(v,a,ctx).some(([k,d])=>k===label && equal(next,d))){
          choices.notify?.('基线已过期，或采集、参数及活动板已变化。请重新核对。','error');
          return;
        }
        choices.open(next);
      });
      group.append(button);
    }
    const note=document.createElement('p');
    note.className='rs-note';note.textContent='仅带入只读表单，需手动读取。重新复核从第一页开始。'+
      (options.some(([,item])=>item.id==='board.compare_netlist')?'重查沿用原理图采集，重新读取当前板，不改变基线。':'');
    root.append(note,group);
    return true;
  }
  const api={result,attach,choicesFor};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(typeof window!=='undefined')window.boardEcoReview=Object.freeze(api);
})();
