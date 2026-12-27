(() => {
  'use strict';
  const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const text=v=>typeof v==='string'&&v.length>0&&v===v.trim()&&!/[\x00-\x1f\x7f-\x9f]/.test(v);
  const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  const code=v=>typeof v==='string'&&/^C[0-9]+$/.test(v);
  const count=v=>Number.isSafeInteger(v)&&v>=0&&v<=512;
  const same=(a,b)=>Array.isArray(a)?Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>same(v,b[i])):
    object(a)?object(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])):a===b;
  const labels={for_preview:'可预览',incompatible:'条件不符',unknown:'待核实'};
  const conflicts={
    target_missing_or_ambiguous:'目标缺失或不唯一',designator_changed:'位号变化',shared_designator_or_uid:'位号或唯一标识重复',
    same_supplier_code:'与原料号一致',same_device_id:'与原器件一致',candidate_multiple_units:'不支持原生多单元换件',
    device_changed:'候选器件已变化',no_connect_pin:'带有无连接标记',footprint_mismatch:'封装不符',
    pin_number_mismatch:'引脚编号不符',pin_position_mismatch:'引脚位置不符'
  };
  const missing={
    system_library_unavailable:'系统库不可用',device_missing:'候选器件未找到',unknown_sub_part:'未识别的分部',
    missing_symbol:'符号不可用',candidate_read_failed:'候选读取失败',candidate_name_unreported:'缺候选名称',
    candidate_footprint_unreported:'候选未声明封装',candidate_name_unverified:'候选名称未核实',
    candidate_symbol_unverified:'候选符号未核实',candidate_pins_unverified:'候选引脚未核实',address_unresolved:'目标无法定位',
    scene_unverified:'当前接线未核实',native_replace_unavailable:'原生换件接口不可用',
    instance_source_unverified:'实例源记录未核实',current_part_unverified:'未核实当前料号',current_footprint_unverified:'未核实当前封装',
    orientation_unverified:'朝向未核实',sibling_check_limit:'兄弟页数量超限',replacement_original_units:'原器件分部未核实',
    contact_or_lock_unverified:'接点或锁定状态未核实',replacement_sibling_scope:'关联页范围未核实',
    inspection_budget:'已达检查上限',observation_failed:'读取不完整',save_scope_unverified:'保存范围未能隔离'
  };
  function inspect(v,a) {
    if(!object(v)||!object(a)||v.issue||v.error||v.code||v.workflow!=='substitution_batch'||v.plan_created!==false||
       v.applied!==false||v.saved!==false||!hash(v.revision)||a.expected_revision!=null&&a.expected_revision!==v.revision||
       typeof v.save_scope_isolated!=='boolean'||![a.project,a.project_id,a.page_id,a.device_id].every(text)||
       !hash(v.editor?.window_id)||v.editor.project!==a.project||v.editor.project_id!==a.project_id||
       a.window_id!=null&&v.editor.window_id!==a.window_id||v.page?.id!==a.page_id||!Array.isArray(a.targets)||
       a.targets.length<2||a.targets.length>24||!Array.isArray(v.items)||v.items.length!==a.targets.length||
       !Array.isArray(v.groups)||!code(a.expected_part)||a.device_id!==v.candidate?.device_id||
       a.expected_part!==v.candidate.expected_part||(a.sub_part??null)!==v.candidate.sub_part)return null;
    const candidate=v.candidate;
    if(candidate.issue===null?(!count(candidate.pin_count)||!candidate.pin_count||
        a.sub_part!=null&&a.sub_part!==candidate.unit):
        !Object.hasOwn(missing,candidate.issue)&&!Object.hasOwn(conflicts,candidate.issue))return null;
    const totals={requested:a.targets.length,for_preview:0,incompatible:0,unknown:0};
    const ids=new Set(),refs=new Set(),rows=[],groups=[];
    for(const [i,r] of v.items.entries()){
      const t=a.targets[i];
      if(!object(t)||Object.keys(t).length!==2||!text(t.id)||!text(t.designator)||ids.has(t.id)||refs.has(t.designator)||
         r?.index!==i||r.id!==t.id||r.designator!==t.designator||!Object.hasOwn(labels,r.status)||
         r.current_part!==null&&!code(r.current_part)||[r.pin_count,r.contact_count,r.route_count].some(n=>n!==null&&!count(n)))return null;
      ids.add(t.id);
      refs.add(t.designator);
      const ok=r.status==='for_preview',dict=r.status==='incompatible'?conflicts:missing;
      if(ok?(r.reason!=='preconditions_observed'||!v.save_scope_isolated||candidate.issue!==null||!r.current_part||
          r.current_part===a.expected_part||r.pin_count!==candidate.pin_count||!count(r.contact_count)||!count(r.route_count)||
          r.route_count>r.contact_count):!Object.hasOwn(dict,r.reason))return null;
      totals[r.status]++;
      rows.push([[t.designator,t.id],[r.current_part??'未核实',a.expected_part],
        [r.pin_count==null?'引脚待核实':r.pin_count+' 引脚',r.contact_count==null?'接点待核实':r.contact_count+' 处接点'],
        [labels[r.status],ok?'前提已核对':dict[r.reason]]]);
    }
    if(!same(totals,v.summary))return null;
    const complete=totals.for_preview===totals.requested;
    let start=0;
    for(const g of v.groups){
      const n=g?.indices?.length;
      if(!complete||!object(g)||!Array.isArray(g.indices)||n<2||n>6||start+n>v.items.length||
          !g.indices.every((x,i)=>x===start+i))return null;
      const targets=v.items.slice(start,start+n).map(({id,designator,current_part})=>({id,designator,current_part}));
      const preview={id:'schematic.preview',args:{project:a.project,project_id:a.project_id,window_id:v.editor.window_id,
        page_id:a.page_id,expected_revision:v.revision,change:{kind:'replace_parts',targets,device_id:a.device_id,
          expected_part:a.expected_part},save:true}};
      if(!same(preview,g.preview))return null;
      groups.push({start,end:start+n-1,preview});
      start+=n;
    }
    if(complete&&start!==v.items.length)return null;
    return {groups,model:{title:'同页批量换件预检',subject:a.project,range:a.expected_part+' · '+totals.requested+' 个目标',
      facts:[['可预览',totals.for_preview],['条件不符',totals.incompatible],['待核实',totals.unknown],['可选分组',groups.length]],
      headers:['位号 / 标识','当前 / 候选料号','现场证据','预检结论'],rows,
      warnings:complete?['每组只可带入预览。执行换件会保存当前页，可能重置实例属性。更改图页后须重新预检。']:
        ['存在未通过项，整批不提供交接。请逐项核对，或另选明确的目标重新预检。'],
      notes:['本次没有生成写入计划或修改工程。请另查电气等效性和封装适用性。']}};
  }
  function choices(v,submitted,current,context) {
    if(!object(context)||context.pcb_id||!same(submitted,current))return [];
    const groups=inspect(v,submitted)?.groups;
    if(!groups?.length||['project','project_id','window_id','page_id'].some(k=>context[k]&&context[k]!==groups[0].preview.args[k]))return [];
    return structuredClone(groups);
  }
  const api=Object.freeze({model:(v,a)=>inspect(v,a)?.model??null,choices});
  if(typeof window==='undefined')module.exports=api;
  else window.batchSubstitution=api;
})();
