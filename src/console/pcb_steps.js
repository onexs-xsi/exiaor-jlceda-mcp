(() => {
  'use strict';

  // A workflow reads observations. Its next item must be reconstructible from
  // user input before we offer to carry that single object to the preview.
  const obj=v=>v!==null && typeof v==='object' && !Array.isArray(v);
  const precise=v=>typeof v==='string' && !!v.trim() && v===v.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(v);
  const hash=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
  const pos=p=>obj(p) && Number.isFinite(p.x) && Number.isFinite(p.y);
  const xy=p=>pos(p)&&Object.keys(p).length===2;
  const uint=n=>Number.isSafeInteger(n) && n>=0;
  const positive=n=>Number.isFinite(n) && n>0;
  const copper=n=>[1,2].includes(n) || Number.isInteger(n) && n>=15 && n<=44;
  const show=s=>s.length>104 ? s.slice(0,102)+'…' : s;
  const point=p=>p.x+', '+p.y;
  const pose=p=>point(p.at)+' · '+p.rotation+'°';
  const same=(a,b)=>Array.isArray(a)?Array.isArray(b) && a.length===b.length && a.every((x,i)=>same(x,b[i])):
    obj(a)?obj(b) && Object.keys(a).length===Object.keys(b).length && Object.keys(a).every(k=>Object.hasOwn(b,k) && same(a[k],b[k])):a===b;
  const deepFreeze=v=>{
    if ((obj(v)||Array.isArray(v)) && !Object.isFrozen(v)) {
      Object.values(v).forEach(deepFreeze);
      Object.freeze(v);
    }
    return v;
  };
  const labels={pending:'待处理',bound:'已绑定',at_target:'已在目标位置',blocked:'需复核',needs_binding:'待核实标识'};
  const title={ready:'可预览下一步',complete:'本次清单已与现场一致',blocked:'清单含冲突或证据不足',needs_binding:'已有重合对象，需先核实'};
  const reasons={
    requested_route_constraint_not_met:'焊盘或板边条件不满足',
    single_outline_unverified:'无法确认唯一闭合直边板框',outside_supported_grid:'超出支持的坐标精度',
    center_outside_or_on_outline:'端点在板外或板边',centerline_touches_or_crosses_outline:'线路接触或穿过板边',
    copper_edge_below_requested_gap:'铜边距不足',missing_or_ambiguous_owner_pad:'焊盘归属不明',
    pad_center_or_membership_unverified:'缺少可靠焊盘中心或归属',net_mismatch:'网络不一致',
    layer_mismatch_or_unverified:'铜层不符或未知',coordinate_mismatch:'焊盘中心不符',
    route_layer_unavailable:'所在铜层不可用',
    bound_id_missing_or_geometry_mismatch:'指定图元缺失或形状不符',
    existing_contact_or_unresolved_geometry:'碰到已有对象或无法核实附近图形',
    planned_step_overlap_crossing_or_nonadjacent_contact:'路径重叠、交叉或非相邻步骤接触'
  };

  const copperGap='min_foreign_copper_gap_mil';
  const validGap=x=>Number.isFinite(x)&&x>=0;
  function foreignGap(gap,requested,detail) {
    const count=n=>uint(n)&&n<=30001;
    if(!obj(gap)||gap.requested_gap_mil!==requested||gap.basis!=='current_copper_outer_envelopes'||
      ![gap.below_minimum,gap.unverified_candidates,gap.modeled_pairs,gap.envelope_exclusions,
        gap.examples_omitted].every(count)||!Array.isArray(gap.examples))return false;
    const below=gap.below_minimum,unknown=gap.unverified_candidates,total=below+unknown;
    const state=below?'blocked':unknown?'unverified':'met';
    const reason=below?'foreign_copper_below_minimum':unknown?'foreign_copper_gap_unverified':null;
    if(gap.modeled_pairs<below||total>30001||gap.state!==state||gap.reason!==reason||gap.examples.length!==Math.min(total,8)||
        gap.examples_omitted!==total-gap.examples.length)return false;
    let failed=0;
    for(const r of gap.examples){
      if(!obj(r)||![r.id,r.type,r.net].every(s=>s===null||typeof s==='string')||
        r.layer!==null&&!Number.isSafeInteger(r.layer)||
        r.nominal_gap_mil!==null&&!validGap(r.nominal_gap_mil))return false;
      // The host compares exact squared distances. A nominal zero can
      // represent an overlap, even with a requested minimum of zero.
      if(r.reason==='foreign_copper_below_minimum'){
        if(r.nominal_gap_mil===null)return false;
        failed++;
      }
      else if(r.nominal_gap_mil!==null||!['unverified_net_or_source','unsupported_geometry_or_grid',
        'possible_copper_in_envelope','layer_span_unverified'].includes(r.reason))return false;
    }
    if(failed>below||gap.examples.length-failed>unknown)return false;
    detail.push('异网净距 '+requested+' mil · '+(total?'不足 '+below+' · 未核实 '+unknown:'本步通过'));
    for(const r of gap.examples.slice(0,2)) {
      const label=r.id?show(r.id):'对象待核对';
      detail.push(label+' · '+(r.reason==='foreign_copper_below_minimum'?'净距不足':'无法核实')+
        (r.nominal_gap_mil===null?'':' · '+Number(r.nominal_gap_mil.toFixed(4))+' mil'));
    }
    if(total>2)detail.push('其余 '+(total-2)+' 项请查原始结果');
    return true;
  }

  function path(a,v) {
    const ids=a.completed_ids??[];
    if (!precise(a.net) || !pos(a.start) || !copper(a.layer) || !positive(a.line_width) ||
        !Array.isArray(a.steps) || a.steps.length!==v.steps.length || a.steps.length>32 ||
        !Array.isArray(ids) || ids.length>a.steps.length || !ids.every(precise) || new Set(ids).size!==ids.length ||
        v.coverage?.explicit_prefix!==ids.length || v.coverage.manufacturing_clearance_checked!==false) return null;
    let start=a.start,layer=a.layer;
    const changes=[],rows=[];
    for (const [i,step] of a.steps.entries()) {
      const row=v.steps[i],via=step?.kind==='via';
      if (!obj(step) || !obj(row) || row.index!==i || row.from_layer!==layer || row.net!==a.net ||
          row.bound_id!==(ids[i]??null) || !['pending','needs_binding','blocked','bound'].includes(row.status) ||
          !Array.isArray(row.matching_ids) || !row.matching_ids.every(precise) || !uint(row.relation_count) ||
          !Array.isArray(row.relations) || row.relations.length>row.relation_count ||
          row.status==='bound' && !ids[i] || row.status==='needs_binding' && row.matching_ids.length!==1) return null;
      let change,geometry,info;
      if (via) {
        if (!copper(step.to_layer) || layer===step.to_layer || !positive(step.hole_diameter) ||
            !positive(step.diameter) || step.diameter<=step.hole_diameter) return null;
        geometry={at:start,hole_diameter:step.hole_diameter,diameter:step.diameter};
        change={kind:'add_via',net:a.net,...geometry,route_guard:true,route_transition:{from_layer:layer,to_layer:step.to_layer}};
        info=['贯穿过孔 · '+layer+' → '+step.to_layer,point(start),'孔 '+step.hole_diameter+' · 外径 '+step.diameter];
        layer=step.to_layer;
      } else {
        if(step.kind!=='track' || !pos(step.to) || same(step.to,start)) return null;
        geometry={start,end:step.to,line_width:a.line_width};
        change={kind:'add_track',layer,net:a.net,...geometry,route_guard:true};
        info=['走线 · 层 '+layer,point(start)+' → '+point(step.to),'宽 '+a.line_width];
        start=step.to;
      }
      if (row.kind!==change.kind || row.to_layer!==layer || !same(row.geometry,geometry)) return null;
      const detail=['邻近关系 '+row.relation_count];
      if(row.bound_id) detail.push('已绑定 '+show(row.bound_id));
      if(row.status==='needs_binding') detail.push('待核实 '+show(row.matching_ids[0]));
      if(row.reason) detail.push(reasons[row.reason]??show(String(row.reason)));
      changes.push(change);
      rows.push([[String(i+1),labels[row.status]],info,detail]);
    }
    const restrictions={};
    if(a.min_outline_gap_mil!=null) {
      if(!Number.isFinite(a.min_outline_gap_mil) || a.min_outline_gap_mil<0)return null;
      restrictions.min_outline_gap_mil=a.min_outline_gap_mil;
    }
    if(a[copperGap]!=null){
      if(!validGap(a[copperGap]))return null;
      restrictions[copperGap]=a[copperGap];
    }
    for(const name of ['start_pad','end_pad']) {
      const ref=a[name];
      if(ref==null)continue;
      if(!precise(ref.pad_id) || (ref.component_id!=null && !precise(ref.component_id)))return null;
      const target=name==='start_pad'?{at:a.start,layer:a.layer}:{at:start,layer};
      restrictions[name]={pad_id:ref.pad_id,...(ref.component_id?{component_id:ref.component_id}:{}),...target};
    }
    for(const [i,c] of changes.entries()) {
      const step=v.steps[i],e=step.route_constraints,detail=rows[i][2];
      if(!Object.keys(restrictions).length) {
        if(e!=null)return null;
        continue;
      }
      if(!same(restrictions,e?.requested))return null;
      c.route_constraints=restrictions;
      let met=true;
      for(const [key,tag] of [['start_pad','起点'],['end_pad','终点']]) {
        const ref=restrictions[key],pad=e[key];
        if(!ref){if(pad!=null)return null;continue;}
        if(!obj(pad) || pad.pad_id!==ref.pad_id || pad.component_id!==(ref.component_id??null) ||
          !same(pad.requested_at,ref.at) || pad.requested_layer!==ref.layer || pad.requested_net!==a.net)return null;
        if(pad.state==='met') {
          if(pad.candidate_count!==1 || pad.observed_net!==a.net || pad.observed_layer!==ref.layer ||
              !same(pad.observed_at,ref.at))return null;
        } else met=false;
        if(i===(key==='start_pad'?0:changes.length-1) || pad.state!=='met')
          detail.push(tag+'焊盘 '+show(ref.pad_id)+(pad.state==='met'?' 已核对':' · '+(reasons[pad.reason]??'未核实')));
      }
      const edge=e.outline;
      if(restrictions.min_outline_gap_mil!=null){
        if(!obj(edge) || edge.requested_gap_mil!==restrictions.min_outline_gap_mil)return null;
        if(edge.state==='met') {
          if(!precise(edge.outline_id) || !Number.isFinite(edge.nominal_gap_mil) ||
             edge.nominal_gap_mil+1e-8<edge.requested_gap_mil)return null;
        }else met=false;
        const cause=edge.reason==='single_outline_unverified'?outlineMessage(edge.detail):reasons[edge.reason];
        if(edge.reason==='single_outline_unverified'?edge.state!=='unverified'||!cause:edge.detail!=null)return null;
        const dist=Number.isFinite(edge.nominal_gap_mil)?Number(edge.nominal_gap_mil.toFixed(4))+' mil':'未核实';
        detail.push('板边净距 '+dist+(edge.state==='met'?'':' · '+(cause??'未通过')));
      }else if(edge!=null)return null;
      if(restrictions[copperGap]!=null){
        if(!foreignGap(e.foreign_copper,restrictions[copperGap],detail))return null;
        if(e.foreign_copper.state!=='met')met=false;
      }else if(Object.hasOwn(e,'foreign_copper'))return null;
      if(e.met!==met || !met && step.status!=='blocked')return null;
    }
    return {changes,rows};
  }

  function placementExtras(a,ids){
    const fixed=a.fixed_components??[],rects=a.forbidden_rects??[];
    if(!Array.isArray(rects)||rects.length>32||!rects.every(r=>obj(r)&&Object.keys(r).length===2&&
        xy(r.min)&&xy(r.max)&&r.min.x<r.max.x&&r.min.y<r.max.y)||
        !Array.isArray(fixed)||fixed.length>32||!fixed.every(f=>obj(f)&&Object.keys(f).length===4&&
        precise(f.id)&&xy(f.at)&&[1,2].includes(f.layer)&&Number.isFinite(f.rotation))||
        new Set([...ids,...fixed.map(f=>f.id)]).size!==ids.length+fixed.length)return null;
    return {...(fixed.length?{fixed_components:fixed}:{}),...(rects.length?{forbidden_rects:rects}:{})};
  }
  function positions(a,v) {
    const limits={};
    for (const k of ['min_component_gap_mil','min_outline_gap_mil']) {
      if(a[k]!=null) {
        if(!Number.isFinite(a[k]) || a[k]<0) return null;
        limits[k]=a[k];
      }
    }
    if(!Array.isArray(a.moves) || a.moves.length!==v.steps.length || a.moves.length>64 ||
       new Set(a.moves.map(x=>x?.id)).size!==a.moves.length) return null;
    const extras=placementExtras(a,a.moves.map(m=>m?.id));
    if(!extras)return null;
    Object.assign(limits,extras);
    const changes=[],rows=[];
    for (const [i,m] of a.moves.entries()) {
      const row=v.steps[i];
      if (!precise(m?.id) || !precise(m.designator) || !pos(m.from?.at) || !pos(m.to?.at) ||
          ![1,2].includes(m.from.layer) || !Number.isFinite(m.from.rotation) || !Number.isFinite(m.to.rotation) ||
          !obj(row) || row.index!==i || row.id!==m.id || row.designator!==m.designator ||
          !['at_target','blocked','pending'].includes(row.status)) return null;
      const expected_pose={...m.from,designator:m.designator};
      if(!same(expected_pose,row.from) || !same(m.to,row.to))return null;
      const c={kind:'move_component',id:m.id,at:m.to.at,rotation:m.to.rotation,expected_pose};
      if (Object.keys(limits).length) c.placement_limits=limits;
      const detail=[];
      if (row.observed && pos(row.observed.at) && Number.isFinite(row.observed.rotation)) detail.push('现场 '+pose(row.observed));
      if (row.reason) detail.push(show(String(row.reason)));
      if(row.status==='pending' && (limits.forbidden_rects||limits.fixed_components)){
        const zone=row.clearance?.forbidden_rects,fixed=row.clearance?.fixed_components;
        if(limits.forbidden_rects){
          if(zone?.result!=='outside_all'||zone.count!==limits.forbidden_rects.length||zone.intersections!==0||
            !positive(zone.minimum_gap_mil))return null;
          detail.push('已避开 '+zone.count+' 个禁放区');
        }
        if(limits.fixed_components){
          if(fixed?.result!=='fixed_poses_agree'||fixed.matched!==limits.fixed_components.length||
              fixed.matched!==fixed.count||row.clearance.inventory_complete!==true)return null;
          detail.push('固定件姿态一致 '+fixed.count+' 个');
        }
      }
      if (row.clearance) {
        const gap=row.clearance;
        if(row.status==='pending' && gap.blocks_preview!==false)return null;
        const gapText=n=>Number.isFinite(n)?String(Number(n.toFixed(4)))+' mil':'未核实';
        if(gap.target_basis==='rotation_envelope_unverified')detail.push('旋转后外框未核实');
        if(!gap.inventory_complete) detail.push('器件清单证据不完整');
        for(const phase of gap.phases??[]) {
          const tag=phase.phase==='final'?'最终':'本步';
          detail.push(tag+'已知最小间距 '+gapText(phase.minimum_known_gap_mil));
          if(phase.overlaps || phase.unverified)detail.push(tag+'重叠 '+phase.overlaps+' · 未核实 '+phase.unverified);
          if(phase.result==='violated')detail.push(tag+'违反指定限值');
        }
        detail.push('矩形板边 '+gapText(gap.outline?.signed_margin_mil));
      }
      changes.push(c);
      rows.push([[String(i+1),labels[row.status]],[show(m.designator)+' · '+show(m.id),'从 '+pose(m.from),'至 '+pose(m.to)],detail]);
    }
    return {changes,rows};
  }

  function read(id,v,a,padDraft=false) {
    const route=id==='pcb.route';
    if (!route && id!=='pcb.placement' || !obj(v) || !obj(a) || v.issue || v.error || v.code ||
        ![a.project,a.project_id,a.pcb_id].every(precise) || a.project!==v.editor?.project ||
        a.project_id!==v.editor.project_id || a.pcb_id!==v.pcb?.id || !hash(v.editor.window_id) ||
        a.window_id!=null && v.editor.window_id!==a.window_id || v.workflow!==(route?'route':'placement') ||
        !hash(v.revision) || route&&a.expected_revision!=null&&a.expected_revision!==v.revision ||
        !precise(v.tab) || v.applied!==false || v.saved!==false || v.electrical_verified!==false ||
        !Array.isArray(v.steps) || !v.steps.length || !Object.hasOwn(title,v.state) ||
        (padDraft?v.position_unit!=='mil':v.units?.position!=='mil' || v.units.rotation!=='degree')) return null;
    const facts=route?path(a,v):positions(a,v);
    if (!facts) return null;
    const done=route?'bound':'at_target';
    const first=v.steps.findIndex(x=>x.status!==done);
    const state=v.steps.some(x=>x.status==='blocked')?'blocked':first<0?'complete':
      v.steps[first].status==='needs_binding'?'needs_binding':'ready';
    if(state!==v.state) return null;
    let args=null;
    if (state==='ready') {
      if(route && first!==(a.completed_ids?.length??0))return null;
      const {project,project_id,pcb_id}=a;
      const proposed={project,project_id,pcb_id,window_id:v.editor.window_id,
        save:false,expected_revision:v.revision,change:facts.changes[first]};
      if(!same(v.next,{id:'pcb.preview',index:first,args:proposed}))return null;
      args={...proposed,window_id:v.editor.window_id};
    } else if(v.next!==null) return null;
    const matched=v.steps.filter(x=>x.status===done).length;
    const m={title:(route?'手动路径':'摆件清单')+' · '+title[state],
      range:matched+' / '+v.steps.length+' 项与现场一致',subject:[a.project,v.pcb.name||a.pcb_id,route?a.net:null].filter(Boolean).map(show).join(' · '),
      facts:[['总步骤',v.steps.length],['已核对',matched],['需复核',v.steps.filter(x=>x.status==='blocked'||x.status==='needs_binding').length]],
      notes:['本次只读取活动板，未写入或保存。坐标和距离单位为 mil，角度单位为度。','现场状态不能证明历史执行或保存结果。走线连通性和制造间距请另做原生检查。'],
      warnings:[],headers:['步骤 / 状态',route?'路径和尺寸':'位号和位姿','现场依据'],rows:facts.rows};
    if(route && a.min_outline_gap_mil!=null)m.notes.push('要求铜边至板框中心线最少 '+a.min_outline_gap_mil+' mil。净距不含加工公差。');
    if(route && a[copperGap]!=null) {
      m.notes.push('异网铜净距下限 '+a[copperGap]+' mil。线段核对所在层，贯穿过孔核对跨层铜。曲线、焊盘和覆铜使用保守包围范围，仍需原生 DRC。');
      if(v.steps.some(s=>s.route_constraints.foreign_copper.state!=='met'))
        m.warnings.push('存在净距不足或无法核实的步骤，已停止交接。请核对异网铜和未识别图形。');
    }
    if(!route) {
      m.notes.push('按平面投影比较同面及异面器件框，矩形板边按中心线计算。框间距不包含三维机械干涉。');
      if(v.steps.some(x=>x.clearance?.phases?.some(p=>p.overlaps>0)))
        m.warnings.push('发现器件外接框重叠。请核对中间移动过程与最终摆放。');
      if(v.steps.some(x=>x.clearance?.outline?.signed_margin_mil<0))
        m.warnings.push('有外接框超出矩形板框层中心线。');
    }
    if(args) m.facts.push(['下一步',first+1]);
    if(state==='needs_binding') m.warnings.push('请先核实重合的原语和历史记录。只有确认归属后，才可把对应标识加入已完成清单。');
    if(state==='blocked') m.warnings.push('清单中存在冲突或无法核实的步骤，未提供下一步预览。');
    if(state==='complete') m.notes.push('如需保存，请另行核对当前板的保存范围。');
    return {m,args,first};
  }
  const created=new WeakSet(),reviewed=new WeakSet(),verifiedRoutes=new WeakMap();
  function check(target,context,args) {
    return created.has(target) && obj(context) && !context.page_id &&
      ['project','project_id','window_id','pcb_id'].every(k=>!context[k]||context[k]===target.template[k]) && same(target.args,args);
  }
  function target(id,v,submitted,current,context) {
    if(!same(submitted,current))return null;
    const r=read(id,v,submitted);
    if(!r?.args)return null;
    const model=deepFreeze(structuredClone({id,tab:v.tab,template:{...submitted,window_id:v.editor.window_id},
       index:r.first,args:r.args,kind:r.args.change.kind,description:v.steps[r.first]}));
    created.add(model);
    return check(model,context,r.args)?model:null;
  }
  function copperReadback(request,evidence) {
    if(request?.[copperGap]==null)return evidence?.foreign_copper==null;
    return validGap(request[copperGap]) && evidence?.met===true && same(evidence.requested,request) &&
      foreignGap(evidence.foreign_copper,request[copperGap],[]) && evidence.foreign_copper.state==='met';
  }
  function apply(target,context,preview,next,now) {
    if(!check(target,context,preview?.request) || next?.id!=='pcb.apply' ||
        !copperReadback(target.args.change.route_constraints,preview.route_constraints) ||
        !same(next.args,{request:target.args,plan_id:preview.plan_id}) || preview.revision!==target.args.expected_revision ||
        preview.editor?.window_id!==target.args.window_id || preview.applied!==false || !Number.isSafeInteger(preview.expires_unix) ||
        preview.expires_unix<=Math.floor(now) || preview.expires_unix>Math.floor(now)+600 ||
        !preview.plan_id?.startsWith(preview.expires_unix+'-') || !hash(preview.plan_id.split('-')[1])) return null;
    const step=deepFreeze({workflow:target,kind:target.kind,template:target.template,id:next.id,
      args:structuredClone(next.args),preview:{step:target.description,expires_unix:preview.expires_unix}});
    reviewed.add(step);
    return step;
  }
  function valid(step,context,data,now=Date.now()/1000) {
    return reviewed.has(step) && same(step.args,data) && Number.isFinite(now) && now<step.preview.expires_unix &&
      check(step.workflow,context,data.request);
  }
  function resume(step,submitted,v) {
    if (!reviewed.has(step) || !same(step.args,submitted) || v?.state!=='verified' || v.verified!==true ||
        v.accepted!==true || v.applied!==true || v.saved!==false || v.phase!=='complete' ||
        v.plan_id!==step.args.plan_id || v.pcb_id!==step.template.pcb_id || !precise(v.primitive_id) ||
        v.operation!==step.kind || v.before_revision!==step.args.request.expected_revision ||
        !hash(v.after_revision) || v.after_revision===v.before_revision ||
        !same(v.source_delta,{initialized_unassigned_net:false,removed_unused_unassigned_net:false,sequential_tickets:true}) &&
        !same(v.source_delta,{initialized_unassigned_net:false,removed_unused_unassigned_net:false,sequential_tickets:false})) return null;
    const a=structuredClone(step.template);
    if (step.workflow.id==='pcb.route') {
      const prefix=a.completed_ids??[];
      if(prefix.length!==step.workflow.index || prefix.includes(v.primitive_id))return null;
      a.completed_ids=[...prefix,v.primitive_id];
      if(a.expected_revision!=null){
        a.expected_revision=v.after_revision;
        verifiedRoutes.set(a,{template:step.template,tab:step.workflow.tab,id:v.primitive_id,revision:v.after_revision});
      }
    } else if(v.primitive_id!==a.moves[step.workflow.index].id)return null;
    return a;
  }
  function verifiedRouteResume(args,previous,tab){
    const receipt=verifiedRoutes.get(args);
    return !!receipt && receipt.tab===tab && same(receipt.template,previous) &&
      args.expected_revision===receipt.revision && args.completed_ids?.at(-1)===receipt.id;
  }
  const outlineReasons={
    outline_missing:'未找到板框。请用 pcb.inspect 的 outline 视图核对当前 PCB 的第 11 层。',
    outline_unsupported:'第 11 层含不支持的板框图元或路径。请在 outline 视图核对线、弧和多段线类型。',
    outline_structure_unverified:'无法核实单一闭合板框。请核对轮廓数量、闭合处、重复点和自交。',
    outline_source_mismatch:'板源与原生图元的板框证据不一致。请重读同一活动 PCB 的 outline 视图，核对数量与图元 ID。',
    outline_read_failed:'未能完整读取板框。请确认活动窗口与 PCB 后重读 pcb.inspect 的 outline 视图。'
  };
  function outlineMessage(detail){
    return typeof detail==='string'&&Object.hasOwn(outlineReasons,detail)?outlineReasons[detail]:null;
  }
  function outlineIssueMessages(issues){
    const notes=new Set();
    for(const row of issues){
      if(row?.outline_reason==='single_outline_unverified'){
        const message=outlineMessage(row.outline_detail);
        if(!message||row.outline_state!=='unverified')return null;
        notes.add(message);
      }else if(row?.outline_detail!=null)return null;
    }
    return [...notes];
  }
  function planReason(row){
    return row.reason==='single_outline_unverified'?outlineMessage(row.detail):planReasons[row.reason];
  }
  const planStates={planning_unverified:'资料不足',no_candidate:'未找到通道',search_limit:'已达搜索上限'};
  const planReasons={inventory_or_layer_unverified:'铜层或图元清单未核实',single_outline_unverified:'无法核对单一板框',
    endpoint_not_corroborated:'焊盘端点未核实',unsupported_coordinate_grid:'坐标超出支持的精度',
    unlocalized_obstacle:'存在位置不明的障碍',coincident_endpoints:'两个端点重合',
    candidate_preflight_blocked:'候选路径未通过检查',no_corridor_in_conservative_envelopes:'保守包围范围内未发现通道',
    final_route_preflight_not_ready:'再次核对路径时仍有未满足的条件',outline_budget:'板框边检查达到上限',
    chamfer_unavailable:'原折线无法在 0.001 mil 网格和 32 段上限内完成 45° 削角。可单独选择同层正交避障重新查询',
    state_budget:'搜索状态达到上限',review_budget:'候选检查达到上限',candidate_axes_or_step_limit:'候选坐标或线段数达到上限',
    inventory_unverified:'铜图元清单未核实',net_not_unique_or_missing:'未找到唯一网络',signal_layer_unverified:'信号层未核实',
    through_span_unverified:'贯穿孔经过的层叠未核实',
    combined_obstacle_budget:'障碍数已达上限',segment_check_unverified:'逐段复查未通过'};
  function orthogonal(points){
    return Array.isArray(points)&&points.length>=2&&points.length<=33&&points.every((p,i)=>
      xy(p)&&(!i||((p.x===points[i-1].x)!==(p.y===points[i-1].y)))&&!points.slice(0,i).some(prev=>same(prev,p)));
  }
  // Compare the actual reviewed path against a fresh integer-grid construction.
  // Neither the source corners nor their shortened counterparts are editable here.
  function chamferSteps(d,width){
    const points=d?.orthogonal_points;
    const grid=v=>Number.isFinite(v)&&Math.abs(v)<=1e9&&Math.round(v*1000)/1000===v;
    if(d?.vertices!=null || !orthogonal(points) || points.length>17 ||
        !positive(width) || !grid(width) || !points.every(p=>grid(p.x)&&grid(p.y)))return null;
    const ints=points.map(p=>[Math.round(p.x*1000),Math.round(p.y*1000)]);
    const expected=[points[0]];
    for(let i=1;i<ints.length-1;i++){
      const [x,y]=ints[i],a=ints[i-1],b=ints[i+1];
      if((x===a[0])===(x===b[0]))return null;
      const length=p=>Math.abs(p[0]-x)+Math.abs(p[1]-y);
      const trim=Math.min(2*Math.round(width*1000),Math.floor(Math.min(length(a),length(b))/3));
      if(trim<1)return null;
      for(const p of [a,b])expected.push({x:(x+Math.sign(p[0]-x)*trim)/1000,y:(y+Math.sign(p[1]-y)*trim)/1000});
    }
    expected.push(points.at(-1));
    if(!same(d.points,expected)||expected.some((p,i)=>expected.slice(0,i).some(q=>same(p,q))))return null;
    return expected.slice(1).map(to=>({kind:'track',to}));
  }
  function validLayers(c,start){
    return obj(c)&&Object.keys(c).length===5&&Array.isArray(c.signal_layers)&&
      c.signal_layers.length>=2&&c.signal_layers.length<=4&&c.signal_layers.every(copper)&&
      new Set(c.signal_layers).size===c.signal_layers.length&&c.signal_layers.includes(start)&&
      c.signal_layers.includes(c.end_layer)&&positive(c.via_hole_diameter_mil)&&
      positive(c.via_diameter_mil)&&c.via_diameter_mil>c.via_hole_diameter_mil&&
      uint(c.max_vias)&&c.max_vias>=1&&c.max_vias<=4;
  }
  function layerPlan(plan,c,success){
    return plan?.method==='bounded_multilayer_orthogonal'&&plan.drc_run===false&&
      plan.state_limit===20000&&plan.outline_edge_test_limit===500000&&plan.round_limit===3&&
      [[plan.rounds,3],[plan.states_examined,20000],[plan.outline_edge_tests,500000],[plan.obstacles,30000],
        [plan.unknown_envelopes,plan.obstacles]].every(([n,max])=>uint(n)&&n<=max)&&
      (success?plan.rounds>0&&plan.states_examined>0&&uint(plan.vias_used)&&plan.vias_used<=c.max_vias:plan.vias_used===null);
  }
  // Reconstruct each step from the observed vertices and the submitted drill
  // dimensions. A change of layer must keep XY and use one through via.
  function candidateSteps(d,startLayer,c,plan){
    const points=d?.points;
    if(!c)return d?.vertices==null&&orthogonal(points)?points.slice(1).map(to=>({kind:'track',to})):null;
    const vs=d?.vertices;
    if(!Array.isArray(vs)||vs.length<2||vs.length>33||!Array.isArray(points)||vs.length!==points.length||
      vs[0]?.layer!==startLayer||vs.at(-1)?.layer!==c.end_layer)return null;
    const steps=[],drills=new Set(),visited=new Set();
    for(const [i,v] of vs.entries()){
      if(!pos(v)||Object.keys(v).length!==3||!c.signal_layers.includes(v.layer)||
        !same(points[i],{x:v.x,y:v.y}))return null;
      const key=JSON.stringify([v.layer,v.x,v.y]);
      if(visited.has(key))return null;
      visited.add(key);
      if(!i)continue;
      const prev=vs[i-1];
      if(prev.layer===v.layer){
        if((prev.x===v.x)===(prev.y===v.y))return null;
        const earlier=vs[i-2];
        if(earlier?.layer===v.layer&&(earlier.x===v.x&&prev.x===v.x||earlier.y===v.y&&prev.y===v.y))return null;
        steps.push({kind:'track',to:points[i]});
      }else{
        const center=JSON.stringify([v.x,v.y]);
        if(!same(points[i-1],points[i])||same(points[i],points[0])||same(points[i],points.at(-1))||drills.has(center))return null;
        drills.add(center);
        steps.push({kind:'via',to_layer:v.layer,diameter:c.via_diameter_mil,hole_diameter:c.via_hole_diameter_mil});
      }
    }
    return drills.size===plan.vias_used?steps:null;
  }
  function groupCandidate(a,pair,row,window_id,revision,prior) {
    const d=row.draft,points=d?.points,plan=row.planning;
    const c=pair.multilayer;
    if((c?!layerPlan(plan,c,true):plan?.method!=='bounded_orthogonal_envelopes')||plan.state!=='candidate'||row.reason!==null||
       plan.reason!==null||plan.drc_run!==false||!uint(plan.states_examined)||!plan.states_examined||
       !Array.isArray(d?.steps))return null;
    const steps=candidateSteps(d,pair.layer,c,plan);
    if(!steps||d.steps.length!==steps.length)return null;
    for(const [k,i] of [['start_pad',0],['end_pad',-1]]){
      const end=d[k];
      if(!obj(end)||!precise(end.number)||!same(end.at,points.at(i))||
         end.component_id!==pair[k].component_id||end.pad_id!==pair[k].pad_id)return null;
    }
    let layer=pair.layer;
    for(const [i,step] of d.steps.entries()){
      const action=steps[i],via=action.kind==='via',to=via?action.to_layer:layer;
      const priorCount=prior.filter(s=>via||s.layer===12||s.layer===layer).length;
      const edge=step?.outline,gap=step?.foreign_copper;
      if(step?.contact_clear!==true||edge?.state!=='met'||gap?.state!=='met'||
         c&&(step.kind!==action.kind||step.from_layer!==layer||step.to_layer!==to)||
         edge.requested_gap_mil!==a.min_outline_gap_mil||!Number.isFinite(edge.nominal_gap_mil)||
         gap.requested_gap_mil!==a[copperGap]||gap.below_minimum!==0||gap.unverified_candidates!==0||
         !uint(gap.modeled_pairs)||!uint(gap.envelope_exclusions)||
         gap.modeled_pairs+gap.envelope_exclusions<priorCount||gap.modeled_pairs+gap.envelope_exclusions>30000)return null;
      layer=to;
    }
    const route={id:'pcb.route',args:{project:a.project,project_id:a.project_id,pcb_id:a.pcb_id,window_id,expected_revision:revision,
      net:pair.net,layer:pair.layer,line_width:pair.width_mil,start_pad:pair.start_pad,end_pad:pair.end_pad,
      start:points[0],steps,
      min_outline_gap_mil:a.min_outline_gap_mil,[copperGap]:a[copperGap]}};
    return same(route,row.route)?route:null;
  }
  const observedState='existing_path_observed';
  const observedWarning='已有路径只观察到同层同网线段按端点相接。未验证净距、电气连通或原生 DRC，无法判定整网是否布通。';
  function evidenceId(value){
    if(typeof value!=='string'||!value.trim()||value.length>512||/[\x00-\x1f\x7f-\x9f]/.test(value))return false;
    let bytes=0;
    for(const ch of value){
      const cp=ch.codePointAt(0);
      if(cp>=0xd800&&cp<=0xdfff)return false;
      bytes+=cp<128?1:cp<2048?2:cp<65536?3:4;
    }
    return bytes<=512;
  }
  function observedPath(pair,row){
    const path=row.existing_path,p=row.planning,c=pair.multilayer;
    if(row.state!==observedState || p?.state!==observedState || p.reason!==null || p.rounds!==0 ||
       p.states_examined!==0 || !uint(p.outline_edge_tests) || !p.outline_edge_tests ||
       p.drc_run!==false || row.draft!==null || row.route!==null ||
       row.next!=null || row.reason!=null || row.detail!=null || row.endpoint!=null ||
       (c?c.end_layer!==pair.layer || !layerPlan(p,c,false):p.method!=='bounded_orthogonal_envelopes') ||
       !obj(path) || path.net!==pair.net || path.layer!==pair.layer || !evidenceId(path.outline_id) ||
       path.clearance_verified!==false || path.electrical_verified!==false)return null;
    const {segment_ids:ids,vertices:points,segment_count:n}=path;
    if(!uint(n)||n<1||n>64||!Array.isArray(ids)||ids.length!==n||
       !Array.isArray(points)||points.length!==n+1 || p.outline_edge_tests%n!==0 ||
       p.outline_edge_tests/n<3 || p.outline_edge_tests/n>128 ||
       pair.start_pad?.pad_id===pair.end_pad?.pad_id)return null;
    // Existing host lines need not follow a proposed orthogonal path. Preserve
    // native coordinates and order; never synthesize track steps from evidence.
    const seen=new Set(),segments=new Set([path.outline_id,pair.start_pad?.component_id,
      pair.start_pad?.pad_id,pair.end_pad?.component_id,pair.end_pad?.pad_id]);
    const onGrid=v=>Number.isFinite(v)&&Math.abs(v)<=1e9&&Math.round(v*1000)/1000===v;
    for(const [i,q] of points.entries()){
      if(!xy(q)||!onGrid(q.x)||!onGrid(q.y))return null;
      const key=JSON.stringify([q.x,q.y]);
      if(seen.has(key))return null;
      seen.add(key);
      if(i===0)continue;
      const id=ids[i-1];
      if(!evidenceId(id)||segments.has(id))return null;
      segments.add(id);
    }
    for(const [key,i] of [['start_pad',0],['end_pad',n]]){
      const ref=pair[key],pad=path[key];
      if(!obj(ref)||Object.keys(ref).length!==2||!precise(ref.component_id)||!precise(ref.pad_id)||
          !ref.pad_id.startsWith(ref.component_id)||!evidenceId(ref.pad_id.slice(ref.component_id.length))||
          !evidenceId(pad?.number)||!same(pad,{...ref,number:pad.number,at:points[i]}))return null;
    }
    return path;
  }
  const observedPad=p=>p.component_id+' / '+p.pad_id+' · 脚号 '+p.number;
  const observedRows=p=>p.segment_ids.map((id,i)=>[[String(i+1)+' · '+id],[point(p.vertices[i])],[point(p.vertices[i+1])]]);

  function groupDraft(v,a){
    if(!obj(a)||!obj(v)||v.issue||v.error||v.code||v.workflow!=='route_group'||v.position_unit!=='mil'||
       v.shared_observation!==true||v.drc_run!==false||v.applied!==false||v.saved!==false||v.next!==null||
       v.electrical_verified!==false||!hash(v.revision)||!precise(v.tab)||!hash(v.editor?.window_id)||
       ![a.project,a.project_id,a.pcb_id].every(precise)||a.project!==v.editor.project||
       a.project_id!==v.editor.project_id||a.window_id!=null&&a.window_id!==v.editor.window_id||a.pcb_id!==v.pcb?.id||
       [copperGap,'min_outline_gap_mil'].some(k=>!validGap(a[k])||v[k]!==a[k])||
       !Array.isArray(a.pairs)||a.pairs.length<2||a.pairs.length>8||!Array.isArray(v.items)||
       v.items.length!==a.pairs.length||v.summary?.requested!==a.pairs.length)return null;
    const rows=[],candidates=[],reservations=[],nets=new Set(),pads=new Set();
    const observedIds=new Set();
    let observed=0,outline;
    for(const [i,p] of a.pairs.entries()){
      const r=v.items[i];
      if(!obj(p)||!obj(r)||!precise(p.net)||!copper(p.layer)||!positive(p.width_mil)||nets.has(p.net)||
         r.index!==i||['net','layer','width_mil','start_pad','end_pad'].some(k=>!same(p[k],r[k]))||
         !same(p.multilayer??null,r.multilayer??null)||p.multilayer!=null&&!validLayers(p.multilayer,p.layer))return null;
      nets.add(p.net);
      for(const ref of [p.start_pad,p.end_pad]){
        if(!obj(ref)||Object.keys(ref).length!==2||!precise(ref.component_id)||!precise(ref.pad_id))return null;
        const key=JSON.stringify([ref.component_id,ref.pad_id]);
        if(pads.has(key))return null;
        pads.add(key);
      }
      const prior=reservations.filter(s=>p.multilayer||s.layer===p.layer||s.layer===12);
      const priorIndices=[...new Set(prior.map(s=>s.index))],priorVias=prior.filter(s=>s.layer===12).length;
      if(!same(r.prior_indices,priorIndices)||r.prior_segments!==prior.length-priorVias||r.prior_vias!==priorVias)return null;
      const included=[priorIndices.length+' 条 · '+r.prior_segments+' 段'+
          (priorVias?' · '+priorVias+' 个贯穿孔':''),...(priorIndices.length?['来自第 '+priorIndices.map(n=>n+1).join('、')+' 条']:[])];
      let status;
      if(r.state!==observedState && Object.hasOwn(r,'existing_path'))return null;
      if(r.state===observedState){
        const path=observedPath(p,r);
        if(!path || r.reason!==null || outline!=null&&path.outline_id!==outline)return null;
        outline=path.outline_id;
        for(const id of path.segment_ids){
          if(observedIds.has(id))return null;
          observedIds.add(id);
        }
        observed++;
        const ends=[observedPad(path.start_pad),observedPad(path.end_pad)];
        const pieces=observedRows(path).map(([id,start,end])=>id[0]+' · '+start[0]+' → '+end[0]+' mil');
        rows.push([[String(i+1)+' · '+p.net,'同层 '+p.layer,'板框 '+path.outline_id],ends,
          [...included,'本行无新增预留'],['仅观察到已有路径 · '+path.segment_count+' 段',...pieces]]);
        continue;
      }
      if(r.state==='candidate'){
        const route=groupCandidate(a,p,r,v.editor.window_id,v.revision,prior);
        if(!route)return null;
        candidates.push({index:i,route});
        const viaDetails=[];
        let layer=p.layer;
        for(const [j,step] of route.args.steps.entries()){
          const via=step.kind==='via';
          reservations.push({index:i,layer:via?12:layer});
          if(via){
            viaDetails.push('步骤 '+(j+1)+' · '+point(r.draft.points[j])+' mil · '+layer+' → '+step.to_layer);
            layer=step.to_layer;
          }
        }
        status=['可复核 · '+(route.args.steps.length-viaDetails.length)+' 段走线'+
          (p.multilayer?' · '+viaDetails.length+' 个贯穿孔':''),
          '两端焊盘 '+[r.draft.start_pad.number,r.draft.end_pad.number].map(show).join(' → '),...viaDetails];
      }else{
        if(!Object.hasOwn(planStates,r.state)||!Object.hasOwn(planReasons,r.reason)||!planReason(r)||r.route!==null||r.draft!==null||
           r.planning!=null&&(r.planning.state!==r.state||r.planning.reason!==r.reason||r.planning.drc_run!==false||
             (p.multilayer?!layerPlan(r.planning,p.multilayer,false):r.planning.method!=='bounded_orthogonal_envelopes')))return null;
        status=[planStates[r.state],planReason(r)];
      }
      const layerInfo=p.multilayer?'起 '+p.layer+' 层 → 终 '+p.multilayer.end_layer+' 层':p.layer+' 层';
      rows.push([[String(i+1)+' · '+show(p.net),layerInfo+' · '+p.width_mil+' mil',
        ...(p.multilayer?['可用层 '+p.multilayer.signal_layers.join('、')+' · 过孔上限 '+p.multilayer.max_vias,
          '孔径 '+p.multilayer.via_hole_diameter_mil+' / 外径 '+p.multilayer.via_diameter_mil+' mil']:[])],
        [show(p.start_pad.pad_id),show(p.end_pad.pad_id)],included,status]);
    }
    const n=candidates.length,missing=rows.length-n-observed;
    const state=n===rows.length?'candidates':observed===rows.length?'existing_paths_observed':
      missing===rows.length?'unavailable':'partial';
    if(v.summary.candidates!==n||v.summary.existing_paths!==observed||v.summary.unresolved!==missing||v.state!==state)return null;
    return {candidates,m:{title:observed===rows.length?'多网络 · 全部仅观察到已有路径':'多网络路径试排',range:rows.length+' 个网络 · 同一板源',subject:show(a.project),
      facts:[['可复核候选',n],['观察到已有路径',observed],['待核实',missing],
        ['请求异网铜净距',a[copperGap]+' mil'],['请求板边净距',a.min_outline_gap_mil+' mil'],
        ...(a.pairs.some(p=>p.multilayer)?[['候选贯穿孔总数',reservations.filter(s=>s.layer===12).length]]:[]),['板面修订',v.revision]],
      headers:['顺序 / 网络','起点 / 终点焊盘','纳入的前序占用','试排结果'],rows,warnings:observed?[observedWarning]:[],
      notes:[...(observed?['已有路径按板上真实线段顺序列出。仅候选可带入复核，观察行不增加试排预留。']:[]),
          '前序候选线段占用各自所在层，贯穿孔占用所有层。每条须重新读板并与本组修订核对，改板后请重新试排。','本次未写板、未保存，也未运行原生 DRC。']}};
  }
  function groupRoutes(id,v,submitted,current,context){
    if(id!=='pcb.route_group'||!same(submitted,current)||!obj(context)||context.page_id)return [];
    const candidates=groupDraft(v,submitted)?.candidates;
    if(!candidates?.length||['project','project_id','window_id','pcb_id'].some(k=>context[k]&&context[k]!==candidates[0].route.args[k]))return [];
    return deepFreeze(structuredClone(candidates));
  }
  function padDraft(v,a) {
    const directions={direct:'直线',x:'先横后竖',y:'先竖后横',diagonal_first:'先走 45° 再沿长轴',diagonal_last:'先沿长轴再走 45°',avoid:'同层正交避障',avoid_45:'同层避障 · 45° 削角',avoid_layers:'多层正交避障'};
    if(!obj(a)||!obj(v)||v.issue||v.error||v.code||v.workflow!=='route_pads'||v.position_unit!=='mil'||
      v.applied!==false||v.saved!==false||v.electrical_verified!==false||!hash(v.revision)||!precise(v.tab)||
      ![a.project,a.project_id,a.pcb_id,a.net].every(precise)||v.editor?.project!==a.project||
      v.editor.project_id!==a.project_id||v.pcb?.id!==a.pcb_id||!hash(v.editor.window_id)||
      a.window_id!=null&&a.window_id!==v.editor.window_id||a.net!==v.net||a.layer!==v.layer||!copper(v.layer)||
      v.width_mil!==a.width_mil||!positive(a.width_mil)||v.path!==a.path||!Object.hasOwn(directions,a.path)||
      a[copperGap]!=null&&!validGap(a[copperGap])||
      a.min_outline_gap_mil!=null&&(!Number.isFinite(a.min_outline_gap_mil)||a.min_outline_gap_mil<0))return null;
    const c=a.multilayer,layered=a.path==='avoid_layers',chamfer=a.path==='avoid_45',
      search=a.path==='avoid'||chamfer||layered,plan=v.planning;
    if(!chamfer && v.draft && Object.hasOwn(v.draft,'orthogonal_points'))return null;
    if(layered?!validLayers(c,a.layer)||!same(c,v.multilayer):c!=null||v.multilayer!=null)return null;
    const layerRange=layered?'起 '+a.layer+' 层 → 终 '+c.end_layer+' 层':'同层 '+a.layer;
    const layerFacts=layered?[['可走信号层',c.signal_layers.join('、')],['过孔上限',c.max_vias],
      ['孔径 / 外径',c.via_hole_diameter_mil+' / '+c.via_diameter_mil+' mil']]:[];
    if(v.state!==observedState && Object.hasOwn(v,'existing_path'))return null;
    if(search) {
      if(!validGap(a[copperGap])||(layered?!layerPlan(plan,c,v.state==='ready'):plan?.method!=='bounded_orthogonal_envelopes')||plan.state!==v.state||
          !uint(plan.states_examined)||!uint(plan.rounds)||!uint(plan.obstacles)||plan.drc_run!==false)return null;
      if(v.state===observedState){
        const path=observedPath(a,v);
        if(!path||v.next!==null||v.coverage!==null||v.drc_run!=null&&v.drc_run!==false||
          !same(v.endpoints,{start_pad:path.start_pad,end_pad:path.end_pad}))return null;
        return {handoff:null,m:{title:'焊盘避障 · 仅观察到已有路径',range:'同层 '+path.layer+' · '+path.net,
          subject:show(a.project),facts:[['实际线段',path.segment_count],['板框',path.outline_id],
            ['起点焊盘',observedPad(path.start_pad)],['终点焊盘',observedPad(path.end_pad)],['板面修订',v.revision]],
          headers:['顺序 / 线段 ID','起点 X, Y（mil）','终点 X, Y（mil）'],rows:observedRows(path),
          warnings:[observedWarning],notes:['本次没有生成候选或写入。按板上原始坐标从起点列至终点，未按请求线宽或间距做合规判定。']}};
      }
      if(v.state!=='ready'){
        const labels=planStates,why=planReasons;
        if(!Object.hasOwn(labels,v.state)||!Object.hasOwn(why,plan.reason)||!planReason(plan)||v.route!==null||v.next!==null||v.draft!==null)return null;
        return {m:{title:'焊盘避障 · '+labels[v.state],range:layerRange+' · '+show(a.net),
          subject:show(a.project),facts:[...layerFacts,['异网净距',a[copperGap]+' mil'],['障碍范围',plan.obstacles],['已查状态',plan.states_examined]],
          headers:[],rows:[],warnings:[planReason(plan)],notes:['本次没有写入。未运行原生 DRC。']},handoff:null};
      }
      if(plan.reason!=null||!plan.rounds||!plan.states_examined)return null;
    }
    if(!obj(v.coverage)||v.coverage.manufacturing_clearance_checked!==false||v.coverage.explicit_prefix!==0)return null;
    const ends=[],details=[];
    for(const [key,label] of [['start_pad','起点'],['end_pad','终点']]) {
      const ref=a[key],r=v.endpoints?.[key];
      const wanted=layered&&key==='end_pad'?c.end_layer:a.layer;
      if(!obj(ref)||Object.keys(ref).length!==2||!precise(ref.pad_id)||!precise(ref.component_id)||!obj(r)||ref.component_id!==r.component_id||
        ref.pad_id!==r.pad_id||r.requested_net!==a.net||r.requested_layer!==wanted||!xy(r.requested_at)||
        !uint(r.candidate_count))return null;
      if(r.state==='met'){
        if(r.reason!==null||r.candidate_count!==1||r.observed_layer!==wanted||r.observed_net!==a.net||
          !same(r.observed_at,r.requested_at)||!precise(r.source_local_id)||r.component_id+r.source_local_id!==r.pad_id||
          !precise(r.pad_number))return null;
      }else if(!['blocked','unverified'].includes(r.state)||!precise(r.reason))return null;
      ends.push(r);
      details.push([[label,show(ref.component_id)],[show(ref.pad_id),point(r.requested_at)],
        [r.state==='met'?'已核对 · 焊盘 '+show(r.pad_number):reasons[r.reason]??show(r.reason)]]);
    }
    const [start,end]=ends.map(r=>r.requested_at);
    if(a.start_pad.pad_id===a.end_pad.pad_id||same(start,end))return null;
    if(ends.some(r=>r.state!=='met')){
      if(v.state!=='endpoints_unverified'||v.route!==null||v.draft!==null||v.next!==null)return null;
      return {m:{title:'双焊盘路径 · 端点未核实',range:'同层 '+a.layer+' · '+show(a.net),subject:show(a.project),
        facts:[['方向',directions[a.path]],['线宽',a.width_mil+' mil']],headers:['端点 / 器件','实例标识 / 请求中心（mil）','核对结果'],
        rows:details,notes:['本次只读。端点证据不足，无法带入路径表单。'],warnings:[]},handoff:null};
    }
    const points=search?v.draft?.points:templatePoints(start,end,a.path);
    if(!Array.isArray(points))return null;
    const steps=chamfer?chamferSteps(v.draft,a.width_mil):
      search?candidateSteps(v.draft,a.layer,c,plan):points.slice(1).map(to=>({kind:'track',to}));
    if(!steps||!same(points[0],start)||!same(points.at(-1),end))return null;
    const args={project:a.project,project_id:a.project_id,pcb_id:a.pcb_id,window_id:v.editor.window_id,
      expected_revision:v.revision,layer:a.layer,line_width:a.width_mil,start,net:a.net,start_pad:a.start_pad,end_pad:a.end_pad,
      steps};
    if(search||a.min_outline_gap_mil!=null)args.min_outline_gap_mil=a.min_outline_gap_mil??0;
    const handoff={id:'pcb.route',args};
    if(a[copperGap]!=null)args[copperGap]=a[copperGap];
    if(!same(v.draft?.points,points)||!Array.isArray(v.draft.steps)||
      !['ready','blocked','needs_binding'].includes(v.state)||!v.draft.steps.every(s=>obj(s)&&
        ends.every((r,i)=>same(r,s.route_constraints?.[i?'end_pad':'start_pad']))))return null;
    const check=read('pcb.route',{...v,workflow:'route',steps:v.draft.steps},args,true);
    if(!check)return null;
    const blocked=a[copperGap]!=null&&v.draft.steps.some(s=>s.route_constraints.foreign_copper.state!=='met');
    if(blocked?v.route!==null:!same(v.route,handoff))return null;
    const m=check.m;
    m.title='双焊盘路径 · '+(v.state==='ready'?'草稿可复核':title[v.state]);
    if(search){
      m.facts.push(...(layered?[...layerFacts,['采用贯穿孔',plan.vias_used],['走线段',steps.length-plan.vias_used]]:
        [['折点',points.length-2]]),['已查状态',plan.states_examined],['障碍范围',plan.obstacles]);
      if(layered)m.notes.push(layerRange+'。贯穿孔按整个已观察层叠核对，每个换层位置见步骤表。');
      if(chamfer){
        const count=v.draft.orthogonal_points.length-2;
        m.facts.push(['45° 削角',count+' 处']);
        m.notes.push(count?'已按原始直角和线宽重新计算每处削角。步骤表按实际复核的线段顺序列出。':'原路径为一条直线，无需削角。');
      }
      m.notes.push('已核对当前板上的候选折线。未运行原生 DRC，不能保证全局最短或制造合规。');
    }
    m.facts.unshift(['方向',directions[a.path]],['线宽',a.width_mil+' mil']);
    if(blocked)return {m,handoff:null};
    m.notes.push('可将这些端点和拐点带入手动路径表单重新读取。打开表单不会派发预览或写入。');
    return {m,handoff};
  }
  function padRouteTarget(id,v,submitted,current,context){
    if(id!=='pcb.route_pads'||!same(submitted,current)||!obj(context)||context.page_id)return null;
    const target=padDraft(v,submitted)?.handoff;
    if(!target||['project','project_id','window_id','pcb_id'].some(k=>context[k]&&context[k]!==target.args[k]))return null;
    return deepFreeze(structuredClone(target));
  }
  function templatePoints(start,end,direction){
    if(!xy(start)||!xy(end)||same(start,end))return null;
    if(!['x','y','direct','diagonal_first','diagonal_last'].includes(direction))return null;
    if(start.x===end.x||start.y===end.y||direction==='direct')return [start,end];
    if(direction==='x')return [start,{x:end.x,y:start.y},end];
    if(direction==='y')return [start,{x:start.x,y:end.y},end];
    const grid=v=>Math.abs(v)<=1e9&&Math.round(v*1000)/1000===v;
    if(![start.x,start.y,end.x,end.y].every(grid)){
      // Mirror the Rust TwoDiff check for an already straight off-grid diagonal.
      const span=(a,b)=>{
        const hi=Math.max(a,b),lo=Math.min(a,b),d=hi-lo,t=hi-d;
        return [d,(hi-(d+t))+(t-lo)];
      };
      return same(span(start.x,end.x),span(start.y,end.y))?[start,end]:null;
    }
    const [x,y,u,v]=[start.x,start.y,end.x,end.y].map(n=>Math.round(n*1000));
    const dx=u-x,dy=v-y,n=Math.min(Math.abs(dx),Math.abs(dy));
    if(Math.abs(dx)===Math.abs(dy))return [start,end];
    const sx=Math.sign(dx)*n,sy=Math.sign(dy)*n,first=direction==='diagonal_first';
    return [start,{x:(first?x+sx:u-sx)/1000,y:(first?y+sy:v-sy)/1000},end];
  }
  // Use only a route already constructed by mapLinks.prepare from its selected
  // canvas rows. Standalone pads remain supported by the ordinary route form.
  function padRouteFromMap(next,direction){
    if(next?.id!=='pcb.route')return null;
    const a=next.args;
    if(!obj(a)||![a.project,a.project_id,a.pcb_id,a.net].every(precise)||!hash(a.window_id)||
      a[copperGap]!==undefined&&!validGap(a[copperGap])||
      !copper(a.layer)||!positive(a.line_width)||!xy(a.start)||!Array.isArray(a.steps)||
      a.steps.length<1||a.steps.length>2||!a.steps.every(s=>s?.kind==='track'&&xy(s.to))||
      ![a.start_pad,a.end_pad].every(p=>obj(p)&&Object.keys(p).length===2&&precise(p.component_id)&&precise(p.pad_id))||
      a.start_pad.pad_id===a.end_pad.pad_id||Object.keys(a).some(k=>!['project','project_id','pcb_id','window_id','net','layer','line_width','start','steps','start_pad','end_pad',copperGap].includes(k)))return null;
    const end=a.steps.at(-1).to;
    if(same(a.start,end))return null;
    if(!direction&&(a.start.x===end.x||a.start.y===end.y))direction='direct';
    const points=templatePoints(a.start,end,direction);
    if(!points||!same(points.slice(1),a.steps.map(s=>s.to)))return null;
    const {project,project_id,pcb_id,window_id,net,layer,start_pad,end_pad}=a;
    return {id:'pcb.route_pads',args:{project,project_id,pcb_id,window_id,net,layer,start_pad:{...start_pad},
      end_pad:{...end_pad},width_mil:a.line_width,path:direction,
      ...(a[copperGap]!==undefined?{[copperGap]:a[copperGap]}:{})}};
  }
  function arrangement(v,a){
    const names={align:'对齐',distribute:'等距分布',grid:'矩阵摆件'};
    const states={ready:'可转入清单',already_at_targets:'已在目标位置',no_candidate:'没有可行位置',
      search_limit:'达到搜索上限',unverified:'无法核实'};
    const reasons={rectangular_outline_unverified:'矩形板框未核实',component_inventory_incomplete:'器件清单不完整',
      component_envelope_unverified:'器件包络未核实',fixed_instance_unverified:'指定的固定器件未核实',
      coordinate_unrepresentable:'坐标超出支持范围',translation_unverified:'位置变换未核实',
      no_grid_slot:'剩余格点不足',outline_margin:'板边净距不足',forbidden_rectangle:'接触禁放区域',
      component_gap:'器件间距不满足要求',comparison_budget:'达到包络比较上限',
      final_placement_preflight_not_ready:'再次读取时未能通过逐项摆件核对'};
    if(!obj(a)||!obj(v)||v.workflow!=='arrange'||v.electrical_verified!==false||v.three_dimensional_clearance_verified!==false||
        v.applied!==false||v.saved!==false||!hash(v.revision)||!precise(v.tab)||!hash(v.editor?.window_id)||
        ![a.project,a.project_id,a.pcb_id].every(precise)||a.project!==v.editor.project||a.project_id!==v.editor.project_id||
        a.pcb_id!==v.pcb?.id||a.window_id!=null&&a.window_id!==v.editor.window_id||v.units?.position!=='mil'||v.units.rotation!=='degree'||
        !Object.hasOwn(states,v.state)||!Object.hasOwn(names,a.layout?.kind)||!same(a.layout,v.layout)||
        !Array.isArray(a.component_ids)||!a.component_ids.length||a.component_ids.length>64||!a.component_ids.every(precise)||
        !same(a.component_ids,v.component_ids)||!Array.isArray(v.fixed_ids)||!same(v.fixed_ids,a.fixed_ids??[])||
        !Array.isArray(v.forbidden_rects)||!same(v.forbidden_rects,a.forbidden_rects??[])||
        v.stats?.selected_instances!==a.component_ids.length||
        !['min_component_gap_mil','min_outline_gap_mil'].every(k=>validGap(v[k])&&v[k]===(a[k]??0)))return null;
    const m={title:names[a.layout.kind]+' · '+states[v.state],subject:show(a.project),range:'单位 mil',
      facts:[['选中器件',a.component_ids.length],['固定器件',v.fixed_ids.length],['禁放矩形',v.forbidden_rects.length],
        ['器件净距',v.min_component_gap_mil+' mil'],['板边净距',v.min_outline_gap_mil+' mil']],
      headers:[],rows:[],warnings:[],notes:['本次只读。移动后仍需检查走线、电气连接和立体干涉。']};
    if(v.state!=='ready'&&(v.placement!==null||v.next!==null))return null;
    if(!['ready','already_at_targets'].includes(v.state)){
      if(v.moves!==null||!Object.hasOwn(reasons,v.reason))return null;
      m.warnings.push((uint(v.at_index)?'第 '+(v.at_index+1)+' 个器件 · ':'')+reasons[v.reason]);
      return {m,handoff:null};
    }
    if(!Array.isArray(v.moves)||v.moves.length!==a.component_ids.length||v.reason!==null)return null;
    m.headers=['位号 / 标识','原位置','目标位置'];
    let slot=0;
    for(const [i,p] of v.moves.entries()){
      if(p?.id!==a.component_ids[i]||!precise(p.designator)||![1,2].includes(p.from?.layer)||!xy(p.from.at)||
          !xy(p.to?.at)||!Number.isFinite(p.from.rotation)||p.from.rotation!==p.to.rotation)return null;
      const l=a.layout,t=p.to.at;
      if(l.kind==='grid'){
        if(!xy(l.origin)||![l.rows,l.columns].every(n=>uint(n)&&n>0)||l.rows*l.columns>4096||
            !positive(l.pitch_x_mil)||!positive(l.pitch_y_mil))return null;
        let found=false;
        while(slot<l.rows*l.columns){
          const n=slot++;
          if(t.x===l.origin.x+(n%l.columns)*l.pitch_x_mil&&t.y===l.origin.y+Math.floor(n/l.columns)*l.pitch_y_mil){
            found=true;break;
          }
        }
        if(!found)return null;
      }else{
        if(!['x','y'].includes(l.axis))return null;
        const last=v.moves.length-1;
        const n=l.kind==='align'?l.coordinate_mil:i===last?l.end_mil:l.start_mil+(l.end_mil-l.start_mil)*(i/last);
        if(!same(t,{...p.from.at,[l.axis]:n}))return null;
      }
      m.rows.push([[show(p.designator),show(p.id)],[pose(p.from)],[pose(p.to)]]);
    }
    if(v.state==='already_at_targets'){
      return v.moves.every(p=>same(p.from.at,p.to.at))?{m,handoff:null}:null;
    }
    const fixed=v.placement?.args?.fixed_components??[];
    if(!Array.isArray(fixed)||!same(fixed.map(f=>f?.id),v.fixed_ids))return null;
    const extras=placementExtras({fixed_components:fixed,forbidden_rects:v.forbidden_rects},a.component_ids);
    if(!extras||v.next?.id!=='pcb.preview'||v.next.args?.expected_revision!==v.revision)return null;
    const handoff={id:'pcb.placement',args:{project:a.project,project_id:a.project_id,pcb_id:a.pcb_id,window_id:v.editor.window_id,
      moves:v.moves,min_component_gap_mil:v.min_component_gap_mil,min_outline_gap_mil:v.min_outline_gap_mil,...extras}};
    return same(v.placement,handoff)?{m,handoff}:null;
  }
  function arrangementTarget(id,v,submitted,current,context){
    if(id!=='pcb.arrange'||!same(submitted,current)||!obj(context)||context.page_id)return null;
    const result=arrangement(v,submitted)?.handoff;
    if(!result||['project','project_id','window_id','pcb_id'].some(k=>context[k]&&context[k]!==result.args[k]))return null;
    return deepFreeze(structuredClone(result));
  }
  const workflowResult=(id,v,args)=>(id==='pcb.route_group'?groupDraft(v,args):id==='pcb.arrange'?arrangement(v,args):id==='pcb.route_pads'?padDraft(v,args):read(id,v,args))?.m??null;
  const api={workflowResult,groupRoutes,padRouteTarget,arrangementTarget,padRouteFromMap,templatePoints,target,check,apply,valid,resume,verifiedRouteResume,copperReadback,outlineIssueMessages};
  if(typeof window==='undefined')module.exports=api;
  else window.pcbSteps=Object.freeze(api);
})();
