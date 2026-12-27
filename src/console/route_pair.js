(() => {
  'use strict';
  const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const num=v=>Number.isFinite(v)&&v>=0;
  const uint=v=>Number.isSafeInteger(v)&&v>=0;
  const text=v=>typeof v==='string'&&v.trim()&&v.length<=512;
  const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
  const same=(a,b)=>Array.isArray(a)?Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>same(v,b[i])):
    obj(a)?obj(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])):a===b;
  const pt=p=>obj(p)&&Object.keys(p).length===2&&Number.isFinite(p.x)&&Number.isFinite(p.y);
  const layer=n=>[1,2].includes(n)||(Number.isInteger(n)&&n>=15&&n<=44);
  const distance=n=>Number(n.toFixed(4))+' mil';
  const states={ready:'可带入单线复核',complete:'两条给定轨迹均已现场绑定',
    board_preflight_not_ready:'板上单线预检未就绪',pair_limits_not_met:'配对条件未满足',tuning_unavailable:'指定区段无法补长'};
  function steps(args,l,i){
    if(args.template==null)return l.steps;
    const t=args.template,to=t.ends?.[i],a=l.start;
    if(!['direct','x','y'].includes(t.kind)||!Array.isArray(t.ends)||t.ends.length!==2||!pt(to)||!pt(a)||l.steps?.length)return null;
    const out=[];
    if(t.kind!=='direct'&&a.x!==to.x&&a.y!==to.y)out.push({kind:'track',to:t.kind==='x'?{x:to.x,y:a.y}:{x:a.x,y:to.y}});
    out.push({kind:'track',to});return out;
  }
  const tuneReasons={selected_lane_not_shorter:'所选线路较长',offset_limit:'给定偏移不足',
    offset_too_small_for_track_width:'可用偏移无法分隔线宽',length_grid_budget:'网格上的长度差超过预算',
    step_limit:'展开后超过 32 步',end_margin_or_leg_spacing:'两端余量或两条折返线之间空间不足',
    same_lane_contact_or_length_unverified:'折线与本线路其他铜接触或长度未能核实'};
  function tunedPaths(a,v,paths){
    const t=a.length_tuning,e=v.length_tuning;
    if(t==null)return e==null?{paths}:null;
    const grid=x=>Number.isFinite(x)&&Math.abs(x)<=1e9&&Math.round(1000*x)/1000===x;
    if(!obj(t)||!obj(e)||a.template!=null||!same(t,e.request)||e.method!=='rectangular_u'||
      ![0,1].includes(t.lane_index)||!uint(t.step_index)||!['left','right'].includes(t.side)||
      ![t.max_offset_mil,t.end_margin_mil].every(x=>grid(x)&&x>0&&x<=1e6)||
      !Array.isArray(e.before_planar_mil)||e.before_planar_mil.length!==2||!num(e.before_difference_mil)||
      !paths.every(p=>Array.isArray(p)&&p.length>0&&p.length<=32))return null;
    const lengths=[];
    for(const [i,path] of paths.entries()){
      let at=a.lanes[i].start,n=0;
      if(!pt(at))return null;
      for(const s of path){
        if(s?.kind==='via')continue;
        if(s?.kind!=='track'||!pt(s.to))return null;
        const dx=Math.round(s.to.x*1000)-Math.round(at.x*1000),dy=Math.round(s.to.y*1000)-Math.round(at.y*1000);
        if(![at.x,at.y,s.to.x,s.to.y].every(grid)||(!dx&&!dy)||(dx&&dy&&Math.abs(dx)!==Math.abs(dy)))return null;
        n+=Math.hypot(dx,dy)/1000;at=s.to;
      }
      lengths.push(n);
    }
    const tol=256*Number.EPSILON*Math.max(1,...lengths);
    if(!e.before_planar_mil.every((x,i)=>num(x)&&Math.abs(x-lengths[i])<=tol)||
      Math.abs(e.before_difference_mil-Math.abs(lengths[0]-lengths[1]))>tol)return null;
    const i=t.lane_index,j=t.step_index,path=paths[i],end=path[j]?.to;
    const start=path.slice(0,j).filter(s=>s.kind==='track').at(-1)?.to??a.lanes[i].start;
    if(!pt(end)||(start.x===end.x)===(start.y===end.y))return null;
    if(e.state==='unavailable'||e.state==='already_within_budget'){
      if(!same(e.replacement_steps,[])||e.offset_mil!==0||e.added_mil!==0||
        !Array.isArray(v.pair?.length?.planar_mil)||!v.pair.length.planar_mil.every((n,i)=>num(n)&&Math.abs(n-lengths[i])<=tol)||
        (e.state==='unavailable'?!Object.hasOwn(tuneReasons,e.reason):
          e.reason!==null||e.before_difference_mil>a.max_length_difference_mil+tol||v.pair?.length?.met!==true))return null;
      return {paths,note:e.state==='unavailable'?tuneReasons[e.reason]:'原路径长度差已在预算内'};
    }
    const offset=e.offset_mil,margin=t.end_margin_mil;
    if(e.state!=='candidate'||e.reason!==null||!grid(offset)||offset<=a.lanes[i].line_width||
      offset>t.max_offset_mil||e.added_mil!==2*offset||path.length>28||
      lengths[i]>=lengths[1-i]||e.before_difference_mil<a.max_length_difference_mil-tol||v.pair?.length?.met!==true||
      Math.abs(v.pair.length.planar_mil?.[i]-lengths[i]-e.added_mil)>tol||
      Math.abs(v.pair.length.planar_mil?.[1-i]-lengths[1-i])>tol)return null;
    const x=Math.round(start.x*1000),y=Math.round(start.y*1000),dx=Math.round(end.x*1000)-x,dy=Math.round(end.y*1000)-y;
    const last=Math.abs(dx)+Math.abs(dy),m=Math.round(margin*1000),h=Math.round(offset*1000),
      ux=Math.sign(dx),uy=Math.sign(dy),s=t.side==='left'?1:-1;
    if(last-2*m<=Math.round(a.lanes[i].line_width*1000))return null;
    const section=[[m,0],[m,h],[last-m,h],[last-m,0],[last,0]].map(([d,n])=>({kind:'track',
      to:{x:(x+ux*d-s*uy*n)/1000,y:(y+uy*d+s*ux*n)/1000}}));
    if(!same(section,e.replacement_steps))return null;
    paths[i]=[...path.slice(0,j),...section,...path.slice(j+1)];
    return {paths,note:'第 '+(i+1)+' 条第 '+(j+1)+' 步 · '+(s===1?'左侧':'右侧')+
      '偏移 '+distance(offset)+'，增加 '+distance(e.added_mil)+' 平面中心线'};
  }
  function checked(id,v,a){
    if(id!=='pcb.route_pair'||!obj(a)||v?.workflow!=='route_pair'||v.units!=='mil'||!Object.hasOwn(states,v.state)||
      ![a.project,a.project_id,a.pcb_id].every(text)||v.editor?.project!==a.project||v.editor.project_id!==a.project_id||
      v.pcb?.id!==a.pcb_id||!hash(v.editor.window_id)||a.window_id!=null&&a.window_id!==v.editor.window_id||
      !text(v.tab)||!hash(v.revision)||v.template!==(a.template?.kind??null)||
      ['drc_run','applied','saved','electrical_verified','impedance_verified','via_barrel_length_included'].some(k=>v[k]!==false)||
      !Array.isArray(a.lanes)||a.lanes.length!==2||!Array.isArray(v.lanes)||v.lanes.length!==2||
      ![a.min_pair_gap_mil,a.max_length_difference_mil,a.min_foreign_copper_gap_mil,a.min_outline_gap_mil].every(num))return null;
    const p=v.pair,len=p?.length,space=p?.spacing,parallel=p?.parallel,layers=p?.layers;
    if(!len||!space||!layers||!parallel||!Array.isArray(len.planar_mil)||len.planar_mil.length!==2||!len.planar_mil.every(num)||
      !num(len.difference_mil)||!Number.isFinite(len.margin_mil)||typeof len.met!=='boolean'||len.max_difference_mil!==a.max_length_difference_mil||
      space.requested_pair_gap_mil!==a.min_pair_gap_mil||space.required_foreign_gap_mil!==a.min_foreign_copper_gap_mil||
      space.effective_minimum_mil!==Math.max(a.min_pair_gap_mil,a.min_foreign_copper_gap_mil)||
      ![space.compared,space.violations,space.through_envelope_pairs,space.different_layer_exclusions].every(uint)||
      space.violations>space.compared||space.through_envelope_pairs>space.compared||space.met!==(space.compared>0&&space.violations===0)||
      (space.compared>0?!num(space.closest?.nominal_gap_mil)||!Number.isFinite(space.closest.margin_mil):space.closest!==null)||
      !Array.isArray(parallel.covered_mil)||parallel.covered_mil.length!==2||!parallel.covered_mil.every(num)||
      !uint(parallel.same_direction_pairs)||parallel.maximum_edge_gap_mil!==(a.parallel_gap_mil??null)||
      a.parallel_gap_mil!=null&&!num(a.parallel_gap_mil))return null;
    const tuned=tunedPaths(a,v,a.lanes.map((l,i)=>l&&steps(a,l,i)));
    if(!tuned)return null;
    const rows=[],nets=new Set(),pads=new Set(),ids=new Set(),sequence=[];
    let clear=true,next=null;
    for(const [i,l] of a.lanes.entries()){
      const r=v.lanes[i],prefix=l?.completed_ids??[],path=tuned.paths[i];
      if(!obj(l)||!obj(r)||r.index!==i||r.net!==l.net||!text(l.net)||nets.has(l.net)||!layer(l.layer)||
        !num(l.line_width)||l.line_width===0||!pt(l.start)||!Array.isArray(path)||!path.length||path.length>32||
        !Array.isArray(prefix)||prefix.length>path.length||
        r.steps!==path.length||r.bound_prefix!==prefix.length||
        !same(r.requested_path,{start:l.start,layer:l.layer,line_width:l.line_width,steps:path})||typeof r.all_steps_corroborated!=='boolean'||
        !['ready','complete','blocked','needs_binding'].includes(r.state)||!Array.isArray(r.issues)||r.issues.length>r.steps)return null;
      nets.add(l.net);
      for(const id of prefix){if(!text(id)||ids.has(id))return null;ids.add(id);}
      for(const k of ['start_pad','end_pad']){
        const pad=l[k];
        if(!obj(pad)||!text(pad.component_id)||!text(pad.pad_id)||pads.has(pad.pad_id)||!same(r[k],pad))return null;
        pads.add(pad.pad_id);
      }
      const transitions=[];
      let on=l.layer;
      for(const [j,s] of path.entries()){
        if(s?.kind==='track'&&pt(s.to))continue;
        if(s?.kind!=='via'||!j||path[j-1]?.kind!=='track'||path[j+1]?.kind!=='track'||!layer(s.to_layer)||
          on===s.to_layer||!num(s.hole_diameter)||s.hole_diameter===0||!num(s.diameter)||s.diameter<=s.hole_diameter)return null;
        transitions.push([on,s.to_layer]);on=s.to_layer;
      }
      sequence.push(transitions);
      const full=r.steps===r.bound_prefix;
      if(r.all_steps_corroborated&&(r.issues.length||r.state!==(full?'complete':'ready')))return null;
      const edgeNotes=r.issues.some(s=>s?.outline_reason==='single_outline_unverified'||s?.outline_detail!=null)?
        (typeof window==='undefined'?require('./pcb_steps.js'):window.pcbSteps)?.outlineIssueMessages(r.issues):[];
      if(!edgeNotes)return null;
      clear&&=r.all_steps_corroborated;
      if(!full&&!next){
        const args={project:a.project,project_id:a.project_id,pcb_id:a.pcb_id,window_id:v.editor.window_id,
          expected_revision:v.revision,net:l.net,layer:l.layer,line_width:l.line_width,start:l.start,start_pad:l.start_pad,end_pad:l.end_pad,
          steps:path,min_outline_gap_mil:a.min_outline_gap_mil,min_foreign_copper_gap_mil:a.min_foreign_copper_gap_mil};
        if(prefix.length)args.completed_ids=prefix;
        next={id:'pcb.route',lane_index:i,expected_revision:v.revision,args};
      }
      rows.push([[l.net,r.bound_prefix+' / '+r.steps+' 步已绑定'],[distance(len.planar_mil[i]),
        '平行覆盖 '+distance(parallel.covered_mil[i])],[l.layer+' 层起步',
        ...transitions.map(([a,b])=>'贯穿孔 '+a+' → '+b)],[
        r.all_steps_corroborated?'本次轨迹已核对':'仍需单线复核',
        ...r.issues.map(s=>uint(s?.index)&&s.index<r.steps?'第 '+(s.index+1)+' 步需复核':'未识别的步骤'),...edgeNotes]]);
    }
    const matched=a.lanes[0].layer===a.lanes[1].layer&&same(sequence[0],sequence[1]);
    const total=v.lanes[0].steps*v.lanes[1].steps;
    const indexes=x=>Array.isArray(x)&&x.length===2&&x.every((n,i)=>uint(n)&&n<v.lanes[i].steps);
    const scale=Math.max(1,...len.planar_mil,len.max_difference_mil,space.effective_minimum_mil);
    const tol=128*Number.EPSILON*scale;
    if(space.compared+space.different_layer_exclusions!==total||parallel.same_direction_pairs>space.compared||
      space.closest&&!indexes(space.closest.steps)||parallel.covered_mil.some((n,i)=>n>len.planar_mil[i]+tol)||
      Math.abs(len.difference_mil-Math.abs(len.planar_mil[0]-len.planar_mil[1]))>tol||
      Math.abs(len.margin_mil-(len.max_difference_mil-len.difference_mil))>tol||
      (len.met?len.margin_mil < -tol:len.margin_mil>tol)||
      space.closest&&Math.abs(space.closest.margin_mil-(space.closest.nominal_gap_mil-space.effective_minimum_mil))>tol)return null;
    if(!same(layers.start,a.lanes.map(l=>l.layer))||!same(sequence,layers.transitions)||layers.same_sequence!==matched||
      p.met!==(len.met&&space.met&&matched)||v.state!==(v.length_tuning?.state==='unavailable'?'tuning_unavailable':
      !clear?'board_preflight_not_ready':!p.met?'pair_limits_not_met':next?'ready':'complete')||
      !same(v.next,v.state==='ready'?next:null))return null;
    const facts=[['平面长度差',distance(len.difference_mil)],['长度差上限',distance(len.max_difference_mil)],
      ['长度余量',distance(len.margin_mil)],['配对所需净距',distance(space.effective_minimum_mil)],
      ['最近铜边',space.closest?distance(space.closest.nominal_gap_mil):'无可比对象'],
      ...(space.closest?[['最近步骤对',space.closest.steps.map(i=>'第 '+(i+1)+' 步').join(' / ')],
        ['最近净距余量',distance(space.closest.margin_mil)]]:[]),
      ['净距未满足',space.violations],['平行范围',a.parallel_gap_mil==null?'同向同层，未限定间距':'铜边距 ≤ '+distance(a.parallel_gap_mil)]];
    const warnings=[];
    if(tuned.note)facts.push(['局部补长',tuned.note],['补长前长度差',distance(v.length_tuning.before_difference_mil)]);
    if(!layers.same_sequence)warnings.push('两条轨迹的开始层或换层顺序不同。');
    if(space.violations)warnings.push('近距或接触的线段与贯穿孔外缘组合见原始结果。');
    if(!len.met)warnings.push('投影中心线长度差超过给定上限。');
    return {next:v.next,m:{title:'双线路径核对 · '+states[v.state],subject:a.project,range:a.lanes.map(l=>l.net).join(' / '),
      facts,headers:['网络 / 已绑定','平面中心线','走线层与换层','单线证据'],rows,warnings,
      notes:['平行覆盖按每条线路上的同向投影取并集。孔壁和层间传播距离未计入。此处未验证电气时延、阻抗、持久化或原生 DRC。',
        '逐条复核只读路径，并核对板面修订 '+v.revision+'。修改板面后请带实际图元 ID 重新核对双线。']}};
  }
  const result=(id,v,args)=>checked(id,v,args)?.m??null;
  function target(id,v,submitted,current,context){
    if(!same(submitted,current)||!context||context.page_id||context.project_id!==submitted?.project_id||context.pcb_id!==submitted?.pcb_id||
      context.project&&context.project!==submitted.project||context.window_id&&context.window_id!==v?.editor?.window_id)return null;
    const next=checked(id,v,submitted)?.next;
    return next?structuredClone(next):null;
  }
  const routeSources=new WeakSet();
  function freeze(v){
    if(obj(v)||Array.isArray(v)){Object.values(v).forEach(freeze);Object.freeze(v);}
    return v;
  }
  // Keep the original form and observation only for this open navigation
  // chain. A new read or typed JSON cannot manufacture an earlier handoff.
  function bind(source,v,submitted,current,context,index=null){
    if(!obj(context)||context.page_id||!same(submitted,current)||!hash(v?.revision)||!text(v.tab))return null;
    let route;
    if(source==='pcb.route_pair'||source==='pcb.route_bundle'){
      const resolver=source==='pcb.route_pair'?target:
        (typeof window==='undefined'?require('./route_bundle.js'):window.routeBundle)?.target;
      const next=resolver?.(source,v,submitted,current,context);
      if(!next||next.lane_index!==index||next.expected_revision!==v.revision)return null;
      route=next;
    }else{
      const steps=typeof window==='undefined'?require('./pcb_steps.js'):window.pcbSteps;
      if(source==='pcb.route_group'&&uint(index))route=steps?.groupRoutes(source,v,submitted,current,context).find(c=>c.index===index)?.route;
      else if(source==='pcb.route_pads'&&index===null)route=steps?.padRouteTarget(source,v,submitted,current,context);
      else return null;
    }
    if(route?.id!=='pcb.route'||route.args?.expected_revision!==v.revision||!hash(route.args.window_id)||route.args.window_id!==v.editor?.window_id||
      route.args.project!==v.editor.project||route.args.project_id!==v.editor.project_id||route.args.pcb_id!==v.pcb?.id||
      context.project_id!==route.args.project_id||context.pcb_id!==route.args.pcb_id||
      context.project&&context.project!==route.args.project||context.window_id&&context.window_id!==route.args.window_id)return null;
    const binding=freeze(structuredClone({source,index,revision:v.revision,tab:v.tab,scope:context,
      submitted,args:route.args}));
    routeSources.add(binding);
    return binding;
  }
  function matches(binding,context,args,observed){
    if(!routeSources.has(binding)||!same(context,binding.scope)||!same(args,binding.args))return false;
    if(arguments.length<4)return true;
    return observed?.workflow==='route'&&observed.revision===binding.revision&&observed.tab===binding.tab&&
      observed.editor?.project===args.project&&observed.editor.project_id===args.project_id&&
      observed.editor.window_id===args.window_id&&observed.pcb?.id===args.pcb_id&&
      observed.applied===false&&observed.saved===false&&observed.electrical_verified===false;
  }
  function appendedPrefix(binding,resumed){
    const prefix=binding.args.completed_ids??[],now=resumed?.completed_ids;
    return Array.isArray(now)&&now.length===prefix.length+1&&same(prefix,now.slice(0,-1))&&
      text(now.at(-1))&&new Set(now).size===now.length&&now.length<=binding.args.steps.length&&
      hash(resumed.expected_revision)&&resumed.expected_revision!==binding.revision&&
      same({...binding.args,completed_ids:now,expected_revision:resumed.expected_revision},resumed);
  }
  function sourceForm(binding,context,resumed){
    if(!routeSources.has(binding)||!same(context,binding.scope))return null;
    const args=structuredClone(binding.submitted);
    if(resumed!=null){
      if(!appendedPrefix(binding,resumed))return null;
      if(binding.source==='pcb.route_pair'||binding.source==='pcb.route_bundle'){
        const lane=args.lanes[binding.index];
        if(!lane||!same(lane.completed_ids??[],binding.args.completed_ids??[]))return null;
        lane.completed_ids=[...resumed.completed_ids];
      }
    }
    return {id:binding.source,args};
  }
  function continueRoute(binding,context,resumed){
    if(!routeSources.has(binding)||!same(context,binding.scope)||
      !['pcb.route_pads','pcb.route_group'].includes(binding.source)||!appendedPrefix(binding,resumed)||
      resumed.completed_ids.length===binding.args.steps.length)return null;
    const controls=typeof window==='undefined'?require('./pcb_steps.js'):window.pcbSteps;
    if(!controls?.verifiedRouteResume(resumed,binding.args,binding.tab))return null;
    const args=freeze(structuredClone(resumed));
    const next=Object.freeze({...binding,args,revision:args.expected_revision});
    routeSources.add(next);
    return {id:'pcb.route',args,routeSource:next};
  }
  function attach(root,value,submitted){
    let model;
    try{model=result('pcb.route_pair',value,submitted);}catch{return false;}
    if(!model||!root||typeof root.append!=='function')return false;
    const doc=root.ownerDocument??document;
    const element=(tag,content)=>{const n=doc.createElement(tag);if(content!=null)n.textContent=content;return n;};
    const svg=(tag,attrs={})=>{
      const n=doc.createElementNS('http://www.w3.org/2000/svg',tag);
      for(const [key,v] of Object.entries(attrs))n.setAttribute(key,String(v));
      return n;
    };
    const layerName=id=>id===1?'顶层 1':id===2?'底层 2':'内层 '+id;
    const coordinate=x=>Number.isFinite(x)&&Math.abs(x)<=1e9&&Math.round(x*1000)/1000===x;
    const points=[],layers=new Set(),lanes=[];
    for(const [i,row] of value.lanes.entries()){
      const path=row.requested_path,items=[];
      let at=path.start,on=path.layer;
      if(!coordinate(at.x)||!coordinate(at.y))return false;
      points.push(at);layers.add(on);
      for(const [j,s] of path.steps.entries()){
        if(s.kind==='via'){
          items.push({from:at,layer:on,toLayer:s.to_layer,index:j});on=s.to_layer;layers.add(on);continue;
        }
        const to=s.to;
        if(!coordinate(to.x)||!coordinate(to.y))return false;
        const dx=Math.round(1000*to.x)-Math.round(1000*at.x),dy=Math.round(1000*to.y)-Math.round(1000*at.y);
        if((dx===0&&dy===0)||(dx!==0&&dy!==0&&Math.abs(dx)!==Math.abs(dy)))return false;
        items.push({from:at,to,layer:on,index:j});points.push(to);at=to;
      }
      lanes.push({items,start:path.start,end:at,net:row.net,index:i});
    }
    const xs=points.map(p=>Math.round(1000*p.x)),ys=points.map(p=>Math.round(1000*p.y));
    const x0=Math.min(...xs),y0=Math.min(...ys),w=Math.max(...xs)-x0,h=Math.max(...ys)-y0;
    if(Math.max(w,h)>1e9||!(w||h))return false;
    const scale=Math.min(w?564/w:Infinity,h?196/h:Infinity);
    const screen=p=>[(640-w*scale)/2+(Math.round(1000*p.x)-x0)*scale,
      (252+h*scale)/2-(Math.round(1000*p.y)-y0)*scale];
    const figure=element('figure');figure.className='pairplot';
    const heading=element('figcaption','双线路径示意');
    const controls=element('div');controls.className='pairplot-controls';
    const graphic=svg('svg',{viewBox:'0 0 640 252',preserveAspectRatio:'xMidYMid meet',role:'img',
      'aria-label':'两条给定路径的等比中心线，+X 向右、+Y 向上。圆为起点，方形为终点，双环为贯穿孔。'});
    const legend=element('p','圆为起点，方形为终点，双环为贯穿孔，箭头指向终点。线宽为示意。');
    const visibility=element('p');visibility.setAttribute('aria-live','polite');
    const extent=element('p','X '+x0/1000+' ～ '+(x0+w)/1000+' mil　Y '+y0/1000+' ～ '+(y0+h)/1000+' mil　·　+Y 向上');
    const shown=[true,true],segments=[];
    const tip=(n,s)=>{const t=svg('title');t.textContent=s;n.append(t);return n;};
    const coord=p=>'('+p.x+', '+p.y+') mil';
    const tuning=value.length_tuning;
    for(const l of lanes){
      const g=svg('g',{'class':'pairplot-lane lane-'+l.index});
      const mark=(n,s)=>g.append(tip(n,l.net+' · '+s));
      for(const item of l.items){
        const [x,y]=screen(item.from);
        if(item.toLayer!=null)continue;
        const [u,v]=screen(item.to),len=Math.hypot(u-x,v-y);
        const adjusted=tuning?.state==='candidate'&&tuning.request.lane_index===l.index&&
          item.index>=tuning.request.step_index&&item.index<tuning.request.step_index+5;
        const seg=svg('g');segments.push([seg,item.layer]);
        if(adjusted)seg.append(svg('line',{x1:x,y1:y,x2:u,y2:v,class:'pairplot-tuned'}));
        seg.append(svg('line',{x1:x,y1:y,x2:u,y2:v,class:'pairplot-track'}));
        if(len>=24){
          const mx=(x+u)/2,my=(y+v)/2,dx=(u-x)/len,dy=(v-y)/len;
          seg.append(svg('polyline',{class:'pairplot-arrow',points:[
            [mx-5*dx-3*dy,my-5*dy+3*dx],[mx,my],[mx-5*dx+3*dy,my-5*dy-3*dx]].map(p=>p.join(',')).join(' ')}));
        }
        mark(seg,'第 '+(item.index+1)+' 步 · '+layerName(item.layer)+' · '+coord(item.from)+' → '+coord(item.to)+(adjusted?' · 补长段':''));
      }
      for(const item of l.items.filter(s=>s.toLayer!=null)){
        const [cx,cy]=screen(item.from),via=svg('g');
        via.append(svg('circle',{cx,cy,r:6,class:'pairplot-via'}),svg('circle',{cx,cy,r:2,class:'pairplot-via'}));
        mark(via,'贯穿孔 · '+layerName(item.layer)+' → '+layerName(item.toLayer)+' · '+coord(item.from));
      }
      const [sx,sy]=screen(l.start),[ex,ey]=screen(l.end);
      mark(svg('circle',{cx:sx,cy:sy,r:4,class:'pairplot-end'}),'起点 '+coord(l.start));
      mark(svg('rect',{x:ex-3.5,y:ey-3.5,width:7,height:7,class:'pairplot-end'}),'终点 '+coord(l.end));
      graphic.append(g);
      const toggle=element('button',(l.index===0?'A 实线 · ':'B 虚线 · ')+l.net);
      toggle.type='button';toggle.className='btn pairplot-toggle lane-'+l.index;toggle.setAttribute('aria-pressed','true');
      toggle.addEventListener('click',()=>{shown[l.index]=!shown[l.index];g.setAttribute('display',shown[l.index]?'inline':'none');
        toggle.setAttribute('aria-pressed',String(shown[l.index]));
        visibility.textContent=shown.some(Boolean)?'':'两条线路均已隐藏。';});
      controls.append(toggle);
    }
    const layerLabel=element('label','突出线段层 ');
    const select=element('select');select.className='select';select.setAttribute('aria-label','突出线段层');
    for(const [v,s] of [['','全部'],...Array.from(layers).sort((a,b)=>a-b).map(n=>[String(n),layerName(n)])]){
      const option=element('option',s);option.value=v;select.append(option);
    }
    select.addEventListener('change',()=>{const focus=select.value===''?null:Number(select.value);
      for(const [seg,id] of segments)seg.setAttribute('opacity',focus===null||focus===id?'1':'0.19');});
    layerLabel.append(select);controls.append(layerLabel);
    figure.append(heading,controls,graphic,visibility,legend,extent);
    if(tuning?.state==='candidate')figure.append(element('p','宽底纹标出第 '+(tuning.request.lane_index+1)+' 条线路的补长段。'));
    if(value.state!=='ready'&&value.state!=='complete'){
      const notes=[states[value.state]];
      if(!value.pair.length.met)notes.push('长度差 '+distance(value.pair.length.difference_mil)+'，上限 '+distance(value.pair.length.max_difference_mil));
      if(value.pair.spacing.violations&&value.pair.spacing.closest){
        const c=value.pair.spacing.closest;
        notes.push('最近组合 A 第 '+(c.steps[0]+1)+' 步 / B 第 '+(c.steps[1]+1)+' 步，名义铜边距 '+distance(c.nominal_gap_mil));
      }
      if(!value.pair.layers.same_sequence)notes.push('两线的层序不一致');
      if(tuning?.state==='unavailable')notes.push(tuneReasons[tuning.reason]);
      const msg=element('p',notes.join(' · '));
      msg.className='pairplot-warning';figure.append(msg);
    }
    figure.append(element('p','范围仅含本次两条轨迹。完整板面、板边及其他铜请在 PCB 内核对。'));
    root.append(figure);return true;
  }
  const api={result,target,bind,matches,sourceForm,continueRoute,attach};
  if(typeof window==='undefined')module.exports=api;else window.routePair=Object.freeze(api);
})();
