(() => {
  'use strict';
  const object = v=>!!v && typeof v==='object' && !Array.isArray(v);
  const text = v=>typeof v==='string' && !!v.trim() && v.length<=512 &&
    !/[\x00-\x1f\x7f-\x9f]/.test(v) && !/^data:/i.test(v);
  const digest=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
  const same=(a,b)=>Object.is(a,b) || object(a) && object(b) && Object.keys(a).length===Object.keys(b).length &&
    Object.keys(a).every(k=>Object.hasOwn(b,k) && same(a[k],b[k]));
  const capture=(token,at)=>Number.isSafeInteger(at) && at>0 && typeof token==='string' &&
    token.startsWith('net-'+at+'-') && digest(token.slice(('net-'+at+'-').length));
  const plan=(s,n)=>typeof s==='string' && /^[1-9]\d{0,19}-[a-f0-9]{64}$/.test(s) &&
    (n==null || Number.isSafeInteger(n) && s.startsWith(n+'-'));
  // Count UTF-8 bytes without normalizing exact wire names or pad numbers.
  function exact(s,max=512){
    if(!text(s) || s.trim()!==s || /[\uD800-\uDFFF]/u.test(s))return false;
    let n=0;
    for(const ch of s){
      const point=ch.codePointAt(0);
      n+=point<128?1:point<2048?2:point<65536?3:4;
      if(n>max)return false;
    }
    return true;
  }
  const terminal=s=>exact(s,128) && !/[\s"\\]/u.test(s);
  const pad=c=>c?.kind==='reassign_pad_net';
  const ownedPad=(id,owner)=>exact(owner) && exact(id) && id.startsWith(owner) && exact(id.slice(owner.length));
  const operation=c=>pad(c)?'eco_pad_net':'eco_designator';
  function change(c){
    if(!object(c) || !exact(c.unique_id))return false;
    if(pad(c))return Object.keys(c).length===6 && exact(c.designator) &&
      [c.number,c.from,c.to].every(terminal) && c.from.toUpperCase()!==c.to.toUpperCase();
    return c.kind==='rename_designator' && Object.keys(c).length===4 &&
      [c.from,c.to].every(s=>typeof s==='string' && /^[a-z]{1,16}[0-9]{1,12}$/i.test(s)) &&
      c.from.toUpperCase()!==c.to.toUpperCase();
  }
  const request=r=>object(r) && [r.project,r.project_id,r.board_id,r.pcb_id].every(text) &&
    (r.window_id==null || digest(r.window_id)) && (r.save===undefined || r.save===false) &&
    (r.expected_pcb_revision==null && !pad(r.change) || digest(r.expected_pcb_revision)) &&
    typeof r.capture_id==='string' && /^net-[1-9]\d{0,19}-[a-f0-9]{64}$/.test(r.capture_id) &&
    change(r.change) && Object.keys(r).every(k=>['project','project_id','board_id','pcb_id','window_id',
      'capture_id','change','save','expected_pcb_revision'].includes(k));
  function preview(v,a) {
    const r=v?.request, b=v?.before, e=v?.editor;
    if(!request(a) || !request(r) || r.save!==false || !object(b) || v.operation!==operation(r.change) ||
        v.error || v.code || v.issue || v.applied!==false || v.saved!==false || v.save_scope!=='none' ||
        !plan(v.plan_id,v.expires_unix) || !capture(r.capture_id,v.captured_at) ||
        v.capture_expires_at!==v.captured_at+900 || v.expires_unix>v.capture_expires_at ||
        !['project_or_parent_netlist','loaded_parent_uid_subset','single_page_parent_inventory_verified'].includes(v.schematic_scope) ||
        v.schematic_live_verified!==false || v.simultaneous!==false || v.pcb?.id!==r.pcb_id ||
        ![v.schematic_id,v.page_id,b.component_id,b.attribute_id].every(text) || b.component_id===b.attribute_id ||
        ![v.revision,v.pcb_revision,v.schematic_revision,b.other_evidence,e?.window_id].every(digest) ||
        r.expected_pcb_revision!=null && v.pcb_revision!==r.expected_pcb_revision ||
        r.project!==e.project || r.project_id!==e.project_id || r.window_id!=null && r.window_id!==e.window_id ||
        b.component_locked!==false || b.attribute_locked!==false || !Number.isSafeInteger(b.pads) || b.pads<0 ||
        b.designator!==(pad(r.change)?r.change.designator:r.change.from) || b.unique_id!==r.change.unique_id) return null;
    const sent={save:false,...a},returned={...r};
    for(const obj of [sent,returned]) for(const k of ['window_id','expected_pcb_revision'])if(obj[k]==null)delete obj[k];
    const now=Date.now()/1000;
    if(!same(sent,returned) || now<v.captured_at || now>=v.expires_unix ||
        !Number.isSafeInteger(v.expires_unix))return null;
    if(pad(r.change)){
      const c=r.change;
      if(!ownedPad(b.pad_id,b.component_id) || b.attribute_id===b.pad_id || b.pads<1 || b.pads>30000 ||
          b.number!==c.number || b.net!==c.from || b.pad_locked!==false || b.contacts!==0)return null;
      return {title:'PCB 单焊盘改网 · 待确认',subject:r.project+' · '+r.pcb_id,
        range:c.designator+' · 焊盘 '+c.number+' · '+c.from+' → '+c.to,
        facts:[['修改焊盘',1],['已观察接触',0],['自动保存','否']],
        warnings:['目标网络来自先前采集的原理图。请核对原图有无后续修改，确认本次只变更一个焊盘的网络分配。',
          '本步不布线。接触检查不能替代电气核对，修改后请检查飞线、覆铜并手动运行 DRC。'],
        notes:['请在活动 PCB 上逐项核对位号、原始脚号、原网和目标网，再手动确认。两个网络都须已存在。',
          '计划有效至 '+new Date(v.expires_unix*1000).toLocaleTimeString('zh-CN',{hour12:false})+'。'],
        headers:['位号 / 器件唯一标识','脚号 / 焊盘图元','板上原网','原理图目标网'],targets:[],
        rows:[[[c.designator,c.unique_id],[c.number,b.pad_id],[c.from],[c.to]]]};
    }
    return {title:'PCB 单件位号变更 · 待确认',subject:r.project+' · '+r.pcb_id,
      range:r.change.from+' → '+r.change.to,facts:[['变更器件',1],['已读焊盘',b.pads],['保存','否']],
      warnings:['目标位号来自先前采集的原理图。若期间有新修改，请重新采集。改号后仍需检查丝印间距。'],
      notes:['本步只修改 PCB 编辑器中的一个位号。请核对活动板、器件唯一标识和目标位号，再手动确认。',
        '计划有效至 '+new Date(v.expires_unix*1000).toLocaleTimeString('zh-CN',{hour12:false})+'。'],
      headers:['器件唯一标识 / 板上对象','当前 PCB','原理图捕获值'],targets:[],
      rows:[[[b.unique_id,b.component_id],[r.change.from],[r.change.to]]]};
  }
  function receipt(v,a) {
    const r=a?.request;
    if(!request(r) || !object(v) || v.code || v.error || v.issue || v.operation!==operation(r.change) ||
        !plan(a.plan_id) || v.plan_id!==a.plan_id || !same(v.change,r.change) ||
        v.project_id!==r.project_id || !digest(v.window_id) || r.window_id!=null && r.window_id!==v.window_id ||
        v.pcb_id!==r.pcb_id || !text(v.primitive_id) || v.saved!==false || v.verified!==true ||
        v.state!=='verified' || v.phase!=='complete' || v.accepted!==true || v.applied!==true ||
        v.other_records_unchanged!==true || v.transport_stage!==null ||
        v.schematic_live_verified!==false || v.independent_persistence_verified!==false ||
        !digest(v.before_revision) || !digest(v.after_revision) || v.before_revision===v.after_revision) return null;
    if(pad(r.change)){
      const c=r.change;
      if(!ownedPad(v.pad_id,v.primitive_id) || v.number!==c.number || v.net!==c.to ||
          v.contacts!==0 || v.pad_net_verified!==true || Object.hasOwn(v,'designator_verified'))return null;
      return {title:'PCB 单焊盘网络已读回 · 未保存',tone:'good',
        rows:[['工程',r.project],['PCB',v.pcb_id],['位号',c.designator],['器件唯一标识',c.unique_id],['器件图元',v.primitive_id],
          ['焊盘图元',v.pad_id],['原始脚号',c.number],['网络',c.from+' → '+v.net],['已观察接触',0],
          ['板源对照','仅目标焊盘网络分配变化']],
        note:'已在当前 PCB 编辑器中读回，未保存、未布线。请复核焊盘归属、飞线和覆铜，运行 DRC，再按原基线复核并单独决定是否保存。'};
    }
    if(v.designator_verified!==true || v.pad_net_verified!=null)return null;
    return {title:'PCB 位号已读回 · 未保存',tone:'good',
      rows:[['工程',r.project],['PCB',v.pcb_id],['器件唯一标识',r.change.unique_id],['器件图元',v.primitive_id],
        ['位号',r.change.from+' → '+r.change.to],['板源对照','仅目标位号值变化']],
      note:'仅验证了本次编辑器读回。请复查位号文字间距并重新读取变更清单，再单独决定是否保存。'};
  }

  const reasons={
    designator_format:'位号格式或大小写不符合要求',
    schematic_scope_incomplete:'原理图采集范围不足',
    netlist_uid_required:'网表未明示唯一标识',
    schematic_identity_or_reference_collision:'原理图身份或位号冲突',
    pcb_identity_or_reference_collision:'PCB 身份或位号冲突',
    designator_source_unverified:'板源位号未核实', footprint_id_conflict:'封装编号不同或无法核实',
    designator_change_pending:'请先核对位号候选。改号读回后，重新读取变更清单，再检查该焊盘能否改网',
    pads_reference_unverified:'器件表或端子归属未核实',pad_assignment_unverified:'焊盘分配未核实',
    pad_net_format:'器件身份、脚号或网名格式不合规，或新旧网名仅大小写不同',
    identity_unverified:'未取得一致的器件身份',footprint_unobserved:'未取得封装引用',
    footprint_definition_unverified:'工程库封装定义缺失或不同',
    pin_inventory_incomplete:'引脚或焊盘清单不全，或脚号有歧义',
    schematic_pin_net_unverified:'原理图脚号和目标网未核实',
    net_name_ambiguous:'存在大小写或空白相近的网名',
    source_net_anchor_missing:'原网缺少另一明确端子',target_net_anchor_missing:'目标网缺少独立明确端子'
  };
  const compare=()=>typeof window==='undefined'?require('./board_compare.js'):window.boardCompare;
  function reviewTarget(v,a,ctx) {
    if(!object(ctx) || !object(v) || !object(a) || !compare()?.result('board.compare_netlist',v,a))return null;
    const e=v.editor, now=Date.now()/1000;
    if(now<v.captured_at || now>=v.expires_at || ctx.page_id || ctx.pcb_id!==v.pcb_id ||
        ctx.project!==e.project || ctx.project_id!==e.project_id || ctx.window_id!==e.window_id ||
        ctx.board_id && ctx.board_id!==v.board_id || ctx.document_id && ctx.document_id!==v.pcb_id)return null;
    const latest=compare().lookup?.(e,v.board_id,now);
    if(latest && latest!==v.capture_id)return null;
    return {id:'board.eco_review',args:{project:e.project,project_id:e.project_id,window_id:e.window_id,
      board_id:v.board_id,pcb_id:v.pcb_id,capture_id:v.capture_id}};
  }
  const soleNet=(sample,net)=>sample?.count===1 && sample.null_or_unknown_nets===0 &&
    sample.other_net_names===0 && Array.isArray(sample.nets) && sample.nets.length===1 && sample.nets[0]===net;
  // Rebuild the action from the displayed row, then compare the server's
  // exact eligibility handoff. Form parameters never originate in a label.
  function candidate(row){
    const e=row?.evidence,eco=e?.eco;
    if(row?.category!=='candidate' || eco?.eligible!==true || eco.reason!==null || eco.requires_preview!==true ||
       row.schematic_unique_id!==row.pcb_unique_id)return null;
    const identity={unique_id:row.pcb_unique_id,from:row.pcb_value,to:row.schematic_value};
    let next;
    if(row.kind==='component' && row.status==='reference_change_candidate'){
      if(row.schematic_designator!==identity.to || row.pcb_designator!==identity.from ||
          e.matched_by!=='unique_id' || e.pcb_source_reference_agrees!==true)return null;
      next={kind:'rename_designator',...identity};
    }else if(row.kind==='terminal' && row.status==='pin_net_change_candidate'){
      const assign=e.pad_assignment;
      if(row.schematic_designator!==row.pcb_designator || e.matched_by!=='unique_id_and_exact_pin_number' ||
          assign?.status!=='agrees' || assign.net!==identity.from || assign.number!==row.number ||
          !soleNet(e.schematic_pins,identity.to) || !soleNet(e.placed_pads,identity.from) ||
          !soleNet(e.pcb_declarations,identity.from))return null;
      next={kind:'reassign_pad_net',...identity,designator:row.pcb_designator,number:row.number};
    }else return null;
    return change(next)&&same(next,eco.change)?next:null;
  }
  function target(v,a,ctx,index) {
    if(!Number.isSafeInteger(index) || index<0 || v?.view!=='changes' || a?.view!=='changes' ||
        !reviewTarget(v,a,ctx) || v.schematic_coverage.omitted_unscoped_parts!==0 ||
        v.change_scope.schematic_omitted!==0 || v.change_scope.opaque_pads_part_entries!==0 ||
        v.change_scope.pads_part_table_present!==true)return null;
    const e=v.editor, next=candidate(v.items[index]);
    if(!next || v.items.some((r,i)=>{
      if(i===index)return false;
      const owns=r.pcb_unique_id===next.unique_id || r.schematic_unique_id===next.unique_id;
      if(pad(next)){
        const ref=r.pcb_designator===next.designator || r.schematic_designator===next.designator;
        return (owns || ref) && (r.status==='reference_change_candidate' ||
          r.kind==='terminal' && r.number===next.number);
      }
      return r.status==='reference_change_candidate' &&
        (owns || r.pcb_designator===next.to || r.schematic_designator===next.to);
    }))return null;
    const args={project:e.project,project_id:e.project_id,window_id:e.window_id,board_id:v.board_id,
      pcb_id:v.pcb_id,capture_id:v.capture_id,expected_pcb_revision:v.pcb_revision,change:next,save:false};
    return request(args)?{id:'board.eco_preview',kind:next.kind,args}:null;
  }
  // A pending pin can only lead to a fresh read. Its original net filter,
  // pagination, snapshot and proposed pad assignment cannot be reused.
  function pendingReference(row){
    const e=row?.evidence,step=e?.eco;
    if(row?.kind!=='terminal' || row.status!=='pin_net_change_candidate' || row.category!=='candidate' ||
        step?.eligible!==false || step.change!==null || step.requires_preview!==true ||
        step.reason!=='designator_change_pending' || row.schematic_unique_id!==row.pcb_unique_id ||
        e.matched_by!=='unique_id_and_exact_pin_number' || !exact(row.number))return null;
    return change({kind:'rename_designator',unique_id:row.pcb_unique_id,from:row.pcb_designator,to:row.schematic_designator})
      ?row.pcb_designator:null;
  }
  function attach(host,v,a,choices) {
    if(!host || typeof choices?.current!=='function' || typeof choices.open!=='function' ||
        !Array.isArray(v?.items))return false;
    const group=document.createElement('div');
    group.className='tool-row';
    if(choices.args!=null && !same(choices.args,a))return false;
    const observed=JSON.stringify([v,a,choices.context]);
    const add=(get,label,title)=>{
      const next=get(choices.context);
      if(!next)return;
      const button=document.createElement('button');
      button.type='button';button.className='btn';
      button.textContent=label;
      button.title=title;
      button.addEventListener('click',()=>{
        if(!button.isConnected || !host.contains(button))return;
        let current;
        try{current=choices.current();}catch{current=null;}
        if(!current || !same(current,choices.context) || observed!==JSON.stringify([v,a,current]) ||
            choices.args!=null && !same(choices.args,a) || !same(next,get(current))){
          choices.notify?.('采集已过期，或工程、板与清单已变化。请重新采集并核对。','error');
          return;
        }
        choices.open(next);
      });
      group.append(button);
    };
    add(ctx=>reviewTarget(v,a,ctx),'建立整板复核基线','另读当前 PCB 的完整变更清单，清除筛选和页码。需手动读取。');
    const pending=new Set();
    v.items.forEach((row,i)=>{
      const ref=pendingReference(row);
      if(ref && !pending.has(ref) && v.view==='changes' && a.view==='changes'){
        pending.add(ref);
        add(ctx=>{
          const review=reviewTarget(v,a,ctx);
          return review && pendingReference(v.items[i])===ref ? {id:'board.compare_netlist',
            args:{...review.args,view:'changes',designator:ref,change_category:'candidate',change_status:'reference_change_candidate'}}:null;
        },'重查位号 '+ref,'只带入位号筛选，需重新读取当前 PCB。不会提交位号或网络变更。');
      }
      const c=candidate(row);
      if(!c)return;
      const label=pad(c)?'预检改网 '+c.designator+' · 焊盘 '+c.number:'预检位号 '+c.from+' → '+c.to;
      const detail=pad(c)?'原网 '+c.from+' → 目标网 '+c.to+'。不布线。':'';
      add(ctx=>target(v,a,ctx,i),label,'器件 '+c.unique_id+' · '+detail+'只带入预览表单，请重新核对并手动读取。');
    });
    if(!group.children.length)return false;
    const note=document.createElement('p');
    note.className='rs-note';
    note.textContent='仅带入只读表单，需手动读取。整板复核会重新读取此板，覆盖当前筛选以外的记录。';
    host.append(note,group);
    return true;
  }
  const api={preview,receipt,attach,target,candidate,reasons,reviewTarget};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(typeof window!=='undefined')window.boardEco=Object.freeze(api);
})();
