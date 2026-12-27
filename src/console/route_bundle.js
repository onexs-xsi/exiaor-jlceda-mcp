(() => {
  'use strict';
  const obj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
  const same=(a,b)=>a===b||Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>same(v,b[i]))||
    obj(a)&&obj(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
  const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
  const text=s=>typeof s==='string'&&s.trim().length>0&&s.length<=512&&!/[\x00-\x1f\x7f]/.test(s);
  const uint=n=>Number.isSafeInteger(n)&&n>=0;
  const grid=n=>Number.isFinite(n)&&Math.abs(n)<=1e9&&Math.round(n*1000)/1000===n;
  const width=n=>grid(n)&&n>=0&&n<=1e6;
  const point=p=>obj(p)&&Object.keys(p).length===2&&grid(p.x)&&grid(p.y);
  const layer=n=>n===1||n===2||uint(n)&&n>=15&&n<=44;
  const distance=n=>Number(n.toFixed(4))+' mil';
  const stations={middle:'中点',first_quarter:'前四分之一',last_quarter:'后四分之一'};
  const name={ready:'可复核下一条线路',complete:'所有给定步骤均已在当前板绑定',
    board_preflight_not_ready:'板面预检未就绪',bundle_spacing_not_met:'候选未满足线间距'};
  function checked(id,v,a){
    if(id!=='pcb.route_bundle'||!obj(a)||!obj(v)||v.workflow!=='route_bundle'||v.units!=='mil'||
      !Object.hasOwn(name,v.state)||v.issue||v.error||v.code||
      ![a.project,a.project_id,a.pcb_id,v.tab].every(text)||v.editor?.project!==a.project||v.editor.project_id!==a.project_id||
      !hash(v.editor.window_id)||a.window_id!=null&&a.window_id!==v.editor.window_id||v.pcb?.id!==a.pcb_id||!hash(v.revision)||
      !['x','y'].includes(a.axis)||!['diagonal45','orthogonal'].includes(a.bend)||a.axis!==v.axis||a.bend!==v.bend||
      !layer(a.layer)||a.layer!==v.layer||['drc_run','applied','saved','electrical_verified'].some(k=>v[k]!==false)||
      !['min_lane_gap_mil','min_foreign_copper_gap_mil','min_outline_gap_mil'].every(k=>width(a[k])&&a[k]===v[k])||
      !Array.isArray(a.lanes)||a.lanes.length<3||a.lanes.length>8||!Array.isArray(v.lanes)||v.lanes.length!==a.lanes.length)return null;
    const p=v.planning,s=v.spacing,n=a.lanes.length;
    const requested=a.station_choice??null;
    if(p?.method!=='ordered_staggered_bank_templates'||p.requested_station_choice!==requested||
      requested!==null&&(!Object.hasOwn(stations,requested)||p.station_choice!==requested)||
      p.candidate_limit!==(requested===null?21:7)||!uint(p.candidates_evaluated)||
      p.candidates_evaluated<1||p.candidates_evaluated>p.candidate_limit||!Array.isArray(p.stations_mil)||p.stations_mil.length!==n||
      ![1,-1].includes(p.primary_sign)||!Number.isFinite(p.stagger_mil)||!Object.hasOwn(stations,p.station_choice)||
      s?.required_mil!==Math.max(a.min_lane_gap_mil,a.min_foreign_copper_gap_mil)||!Array.isArray(s.pairs)||s.pairs.length!==n*(n-1)/2)return null;
    const rows=[],nets=new Set(),pads=new Set(),ids=new Set(),near=Array(n).fill(null),counts=[];
    let all=true,next=null,prior=null,order=0;
    const primary=a.axis,trans=primary==='x'?'y':'x';
    for(let i=0;i<n;i++){
      const l=a.lanes[i],r=v.lanes[i];
      if(!obj(l)||!obj(r)||r.index!==i||!text(l.net)||nets.has(l.net.toLowerCase())||r.net!==l.net||
        !width(l.line_width)||l.line_width===0||r.line_width!==l.line_width||!point(l.start)||!point(l.end)||
        Math.sign(l.end[primary]-l.start[primary])!==p.primary_sign)return null;
      nets.add(l.net.toLowerCase());
      if(prior){
        const d=Math.sign(l.start[trans]-prior.start[trans]);
        if(!d||d!==Math.sign(l.end[trans]-prior.end[trans])||order&&d!==order)return null;
        order=d;
      }
      prior=l;
      for(const k of ['start_pad','end_pad']){
        if(!text(l[k]?.component_id)||!text(l[k]?.pad_id)||pads.has(l[k].pad_id)||!same(l[k],r[k]))return null;
        pads.add(l[k].pad_id);
      }
      const pos=[l.start],station=p.stations_mil[i];
      if(l.start[trans]!==l.end[trans]){
        if(!grid(station))return null;
        const shift=a.bend==='diagonal45'?Math.abs(Math.round(l.start[trans]*1000)-Math.round(l.end[trans]*1000)):0;
        const exit=(Math.round(station*1000)+p.primary_sign*shift)/1000;
        if((station-l.start[primary])*p.primary_sign<0||(l.end[primary]-exit)*p.primary_sign<0)return null;
        pos.push({[primary]:station,[trans]:l.start[trans]},{[primary]:exit,[trans]:l.end[trans]});
      }else if(station!==null)return null;
      pos.push(l.end);
      const points=pos.filter((pt,j)=>!j||!same(pt,pos[j-1]));const count=points.length-1;counts.push(count);
      const len=points.slice(1).reduce((total,pt,j)=>total+Math.hypot(pt.x-points[j].x,pt.y-points[j].y),0);
      const prefix=l.completed_ids??[];
      if(!same(points,r.points)||!Number.isFinite(r.planar_length_mil)||Math.abs(r.planar_length_mil-len)>128*Number.EPSILON*Math.max(1,len)||
        !Array.isArray(prefix)||prefix.length>count||!same(prefix,r.completed_ids)||!uint(r.reported_board_relations)||
        !['ready','complete','blocked','needs_binding'].includes(r.board_state)||typeof r.corroborated!=='boolean'||
        !Array.isArray(r.issues)||r.issues.length>count||
        r.issues.some(x=>!uint(x?.step_index)||x.step_index>=count||!text(x.status)||!text(x.reason))||
        r.minimum_reported_outline_gap_mil!==null&&!Number.isFinite(r.minimum_reported_outline_gap_mil)||
        r.corroborated&&(r.issues.length||r.board_state!==(prefix.length===count?'complete':'ready')))return null;
      for(const id of prefix){if(!text(id)||ids.has(id))return null;ids.add(id);}
      const edgeNotes=r.issues.some(x=>x.outline_reason==='single_outline_unverified'||x.outline_detail!=null)?
        (typeof window==='undefined'?require('./pcb_steps.js'):window.pcbSteps)?.outlineIssueMessages(r.issues):[];
      if(!edgeNotes)return null;
      all&&=r.corroborated;
      if(!next&&prefix.length<count){
        const args={project:a.project,project_id:a.project_id,window_id:v.editor.window_id,pcb_id:a.pcb_id,
          expected_revision:v.revision,net:l.net,layer:a.layer,line_width:l.line_width,start:l.start,start_pad:l.start_pad,end_pad:l.end_pad,
          steps:points.slice(1).map(to=>({kind:'track',to})),min_outline_gap_mil:a.min_outline_gap_mil,
          min_foreign_copper_gap_mil:a.min_foreign_copper_gap_mil};
        if(prefix.length)args.completed_ids=prefix;
        next={id:'pcb.route',lane_index:i,expected_revision:v.revision,args};
      }
      rows.push([[l.net,'线宽 '+distance(l.line_width)],[distance(r.planar_length_mil),count+' 个线段'],
        [prefix.length+' / '+count+' 段已绑定',r.corroborated?'单线已核对':'需检查原生读回'],
        ['板边最小已报告值 '+(r.minimum_reported_outline_gap_mil===null?'未知':distance(r.minimum_reported_outline_gap_mil)),...edgeNotes]]);
    }
    // Reconstruct the selected shared bend window from the submitted banks;
    // a plausible but independently shifted lane is a different proposal.
    const pitch=Math.max(...a.lanes.map(l=>Math.round(1000*l.line_width)))+Math.round(1000*s.required_mil)+1;
    const shift=Math.round(1000*p.stagger_mil);
    if(shift/1000!==p.stagger_mil||![0,1,-1,2,-2,4,-4].some(m=>m*pitch===shift))return null;
    let lo=-Infinity,hi=Infinity;
    for(const [i,l] of a.lanes.entries()){
      if(l.start[trans]===l.end[trans])continue;
      const turn=a.bend==='diagonal45'?Math.abs(Math.round(l.start[trans]*1000)-Math.round(l.end[trans]*1000)):0;
      lo=Math.max(lo,p.primary_sign*Math.round(1000*l.start[primary])-i*shift);
      hi=Math.min(hi,p.primary_sign*Math.round(1000*l.end[primary])-turn-i*shift);
    }
    if(lo===-Infinity){
      if(p.stagger_mil!==0||p.station_choice!==(requested??'middle')||p.candidates_evaluated!==1)return null;
    }else{
      if(hi<lo)return null;
      const fraction={middle:2,first_quarter:1,last_quarter:3}[p.station_choice];
      const base=lo+Math.floor((hi-lo)*fraction/4);
      if(p.stations_mil.some((n,i)=>n!==null&&n!==p.primary_sign*(base+i*shift)/1000))return null;
    }
    let k=0,violations=0;
    for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
      const r=s.pairs[k++];
      if(!obj(r)||!same(r.lanes,[i,j])||r.compared!==counts[i]*counts[j]||!uint(r.violations)||r.violations>r.compared||
        r.met!==(r.violations===0)||!Array.isArray(r.closest_steps)||r.closest_steps.length!==2||
        r.closest_steps.some((v,p)=>!uint(v)||v>=counts[p?j:i])||!Number.isFinite(r.nominal_gap_mil)||r.nominal_gap_mil<0||
        r.met&&r.nominal_gap_mil+1e-8<s.required_mil)return null;
      violations+=r.violations;
      for(const [a,b] of [[i,j],[j,i]])if(near[a]===null||r.nominal_gap_mil<near[a].gap)near[a]={i:b,gap:r.nominal_gap_mil};
    }
    if(s.met!==(violations===0)||v.state!==(!s.met?'bundle_spacing_not_met':!all?'board_preflight_not_ready':next?'ready':'complete')||
      !same(v.next,v.state==='ready'?next:null))return null;
    for(let i=0;i<n;i++)rows[i][3].push('距第 '+(near[i].i+1)+' 条 '+distance(near[i].gap));
    return {next:v.next,m:{title:'总线扇出 · '+name[v.state],subject:a.project,range:n+' 网 · 信号层 '+a.layer,
      facts:[['主轴',a.axis.toUpperCase()],['折转',a.bend==='diagonal45'?'45°':'正交'],
        ['折转位置',lo===-Infinity?'全部直行':stations[p.station_choice]],['相邻阶梯轴向错位',distance(p.stagger_mil)],['已评估模板',p.candidates_evaluated],
        ['总线净距下限',distance(s.required_mil)],['净距未满足的段对',violations]],
      headers:['顺序 / 网络','平面中心线','活动板核对','名义净距'],rows,targets:[],
      warnings:v.state.endsWith('not_met')||!all?['整组尚未满足交接条件，请检查冲突对与各线路的 issues。',
        ...(!all&&lo!==-Infinity&&!ids.size?['可以更换 station_choice 后手动预检同一组线路。']:[])]:[],
      notes:['只把选中的候选逐条与同一板面修订比较。切换层、等长、电气连接和原生 DRC 均未核实。',
        '修改一段后请用该段已核实的图元 ID 重新读取整组。']}};
  }
  const result=(id,v,a)=>checked(id,v,a)?.m??null;
  function target(id,v,submitted,current,ctx){
    if(!same(submitted,current)||!ctx||ctx.page_id||ctx.project_id!==submitted?.project_id||ctx.pcb_id!==submitted?.pcb_id||
      ctx.project&&ctx.project!==submitted.project||ctx.window_id&&ctx.window_id!==v?.editor?.window_id)return null;
    const n=checked(id,v,submitted)?.next;return n?structuredClone(n):null;
  }
  const api={result,target};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(typeof window!=='undefined')window.routeBundle=Object.freeze(api);
})();
