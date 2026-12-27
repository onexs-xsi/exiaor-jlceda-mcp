(() => {
  'use strict';
  const obj=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
  const exact=s=>typeof s==='string'&&!!s.trim()&&s===s.trim()&&
    !/[\x00-\x1f\x7f-\x9f]/.test(s)&&s.length<=512&&[...s].reduce((n,c)=>n+(c.codePointAt(0)>0xffff?4:c.codePointAt(0)>0x7ff?3:c.codePointAt(0)>127?2:1),0)<=512;
  const hash=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
  const pinAxis=x=>Number.isFinite(x)&&x>=-2147483648&&x<=2147483647&&Number.isInteger(x*2);
  const pinPoint=p=>Array.isArray(p)&&p.length===2&&pinAxis(p[0])&&pinAxis(p[1]);
  const bend=p=>pinPoint(p)&&p.every(Number.isInteger);
  const keys=(v,list)=>obj(v)&&Object.keys(v).every(k=>list.includes(k));
  const same=(a,b)=>Array.isArray(a)?Array.isArray(b)&&a.length===b.length&&a.every((x,i)=>same(x,b[i])):
    obj(a)?obj(b)&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])):a===b;
  const reasons={
    net_marker_present:'网络标记与网名或路径冲突，或无法核实标记的归属',
    net_already_observed:'已有同名线路，请先核对实际 ID',
    pin_or_path_unverified:'引脚、编号、禁连或折点无法核实',
    bound_wire_mismatch:'已填导线 ID 与实物不符',
    existing_wire_contact:'接触已有导线',
    source_path_unverified:'页面源未能核实这条路径',
    requested_paths_touch:'本清单内的路径接触、交叉或重叠'
  };
  const show=p=>'('+p.join(', ')+')';
  const terminal=t=>keys(t,['component_id','pin_id','number'])&&[t.component_id,t.pin_id,t.number].every(exact);
  const ref=t=>({component_id:t.component_id,pin_id:t.pin_id});
  const name=t=>t.component_id+' / '+t.pin_id+' · 脚号 '+t.number;

  // The source page is already checked by the host. Independently bind the
  // precise observed pins, projected wire and explicit bends to this read.
  const touched=(a,b)=>[0,1].every(i=>Math.max(Math.min(a[0][i],a[1][i]),
    Math.min(b[0][i],b[1][i]))<=Math.min(Math.max(a[0][i],a[1][i]),Math.max(b[0][i],b[1][i])));
  function path(step,before) {
    if(!obj(before)||!Array.isArray(before.terminals)||before.terminals.length!==2||!obj(before.wire))return null;
    const refs=[step.from,step.to];
    if(!before.terminals.every((t,i)=>obj(t)&&t.no_connect===false&&pinPoint(t.point)&&
      Object.entries(refs[i]).every(([k,v])=>t[k]===v)))return null;
    const [a,b]=before.terminals.map(t=>t.point);
    if(step.first_axis!=null&&(a[0]===b[0]||a[1]===b[1]))return null;
    const bends=step.first_axis?[step.first_axis==='x'?[b[0],a[1]]:[a[0],b[1]]]:step.via??[];
    const points=[a,...bends,b];
    if(!same(before.wire,{kind:'add_wire',points,net:step.net,pins:refs.map(ref)}))return null;
    const segments=[];
    let vertical;
    for(const [i,to] of points.slice(1).entries()){
      const from=points[i],s=[from,to],y=from[0]===to[0];
      if(y===(from[1]===to[1])||vertical===y||segments.slice(0,-1).some(t=>touched(s,t)))return null;
      segments.push(s);vertical=y;
    }
    return segments;
  }
  function read(a,v) {
    if(!keys(a,['project','project_id','window_id','page_id','connections','completed_ids'])||
      !obj(v)||v.workflow!=='connections'||v.error||v.issue||v.code||v.ok===false||v.saved!==false||
      v.applied!==false||v.position_unit!=='10 mil'||!hash(v.revision)||!exact(v.tab_id)||
      ![a.project,a.project_id,a.page_id].every(exact)||v.editor?.project!==a.project||
      a.project_id!==v.editor.project_id||!hash(v.editor.window_id)||a.window_id!=null&&a.window_id!==v.editor.window_id||
      v.page?.id!==a.page_id||!Array.isArray(a.connections)||a.connections.length<1||a.connections.length>16||
      !Array.isArray(v.steps)||v.steps.length!==a.connections.length)return null;
    const {project,project_id,page_id}=a, window_id=v.editor.window_id;
    const count=v.steps.length,done=a.completed_ids===undefined?[]:a.completed_ids, nets=new Set(),pins=new Set();
    if(!Array.isArray(done)||done.length>count||!done.every(exact)||new Set(done).size!==done.length)return null;
    const rows=[],areas=[],peers=[],anchors=new Set();
    let resolved=0,blocked=false;
    for(const [i,c] of a.connections.entries()){
      const r=v.steps[i],bound=done[i]??null;
      if(!keys(c,['from','to','net','first_axis','via'])||!terminal(c.from)||!terminal(c.to)||
          c.from.component_id===c.to.component_id||typeof c.net!=='string'||!/^[a-zA-Z0-9_.+-]{1,128}$/.test(c.net)||
          nets.has(c.net.toUpperCase())||c.first_axis!=null&&!['x','y'].includes(c.first_axis)||
          c.via!==undefined&&(!Array.isArray(c.via)||c.via.length>14||!c.via.every(bend)||c.first_axis!=null&&c.via.length)||
          !obj(r)||r.index!==i||r.net!==c.net||r.bound_id!==bound)return null;
      nets.add(c.net.toUpperCase());
      for(const t of [c.from,c.to]){
        const key=JSON.stringify([t.component_id,t.pin_id]),n=JSON.stringify([t.component_id,t.number]);
        if(pins.has(key)||anchors.has(n)||done.includes(t.component_id))return null;
        pins.add(key);anchors.add(n);
      }
      const route=Object.hasOwn(r,'before')?path(c,r.before):null;
      if(!route && Object.hasOwn(r,'before'))return null;
      if(route)resolved++;
      const conflicts=r.conflicts_with;
      if(r.status==='blocked'){
        if(typeof r.reason!=='string' || !Object.hasOwn(reasons,r.reason) || r.reason==='requested_paths_touch'&&!conflicts ||
            (!route)!==['net_marker_present','net_already_observed','pin_or_path_unverified'].includes(r.reason)||
            r.reason==='bound_wire_mismatch'&&bound===null)return null;
        if(Object.hasOwn(r,'conflicts_with')&&(!Array.isArray(conflicts)||!conflicts.length||
          conflicts.length>=count||new Set(conflicts).size!==conflicts.length||
          conflicts.some(j=>!Number.isSafeInteger(j)||j<0||j>=count||j===i)))return null;
        blocked=true;
      }else if(r.status!==(bound===null?'pending':'bound')||r.reason!==null||
              Object.hasOwn(r,'conflicts_with')||!route)return null;
      areas.push(route);peers.push([]);
      const detail=[];
      if(bound)detail.push('已声明 '+bound);
      if(r.reason)detail.push(reasons[r.reason]);
      if(conflicts)detail.push('与索引 '+conflicts.join('、')+' 接触');
      if(!detail.length)detail.push('等待单步预览');
      const status=r.status==='blocked'?'受阻':r.status==='bound'?'已绑定':'待处理';
      rows.push([[String(i)+' · '+c.net,status],[name(c.from),name(c.to)],
        route?[r.before.wire.points.map(show).join(' → ')]:['路径未解析'],detail]);
    }
    for(let i=0;i<count;i++)for(let j=i+1;j<count;j++){
      if(areas[i]?.some(s=>areas[j]?.some(t=>touched(s,t)))){
        peers[i].push(j);peers[j].push(i);
      }
    }
    if(peers.some((list,i)=>!same(v.steps[i].conflicts_with??[],list)))return null;
    const state=blocked?'blocked':count===done.length?'complete':'ready';
    const coverage={requested_connections:count,resolved_paths:resolved,unresolved_connections:count-resolved,
      evaluated_path_pairs:resolved*(resolved-1)/2,parent_schematic_pages:1};
    if(v.state!==state||!same(v.coverage,coverage))return null;
    const index=done.length;
    let next=null;
    if(state==='ready'){
      const c=a.connections[index];
      const edit={kind:'connect_pins',from:c.from,to:c.to,net:c.net,
        ...(c.first_axis?{first_axis:c.first_axis}:{}),...(c.via?.length?{via:c.via}:{})};
      const args={project,project_id,window_id,page_id,expected_revision:v.revision,
        save:false,change:{kind:'drawing',edit}};
      next={id:'schematic.preview',index,args};
    }
    if(!same(next,v.next))return null;
    const m={title:'接线清单 · '+({ready:'可核对索引 '+index,blocked:'存在阻碍',complete:'当前页符合清单'})[state],
      subject:project+' · '+page_id+' · 标签 '+v.tab_id,range:count+' 条 · 索引从 0 开始',
      facts:[['已声明前缀',done.length],['路径可解析',resolved],['未解析',count-resolved],
        ['已互查路径对',coverage.evaluated_path_pairs]],
      notes:['接点和折点单位为 10 mil。单页范围，仅读取，未执行或保存。核实原生网表和电气规则仍需另行完成。',
        '器件 ID / 局部引脚 ID · 原样脚号。图页修订 '+v.revision],
      warnings:[],headers:['索引 / 网名','起点 → 终点','路径（10 mil）','核对结果 / 冲突索引'],rows};
    if(blocked)m.warnings.push('核对受阻行的原因及互相接触的索引。整组需重检，当前不提供预览入口。');
    if(state==='complete')m.notes.push('仅证实当前页观察到这些绑定，不能据此推断执行来源或保存状态。');
    if(next)m.notes.push('可将首个待处理步骤带入预览表单。每完成一条，请核对回读的导线 ID，按原顺序追加到 completed_ids 后重新预检。');
    return {m,next};
  }
  // Keep the observed prefix local to this pane. A plan number alone does
  // not identify the other rows or authorize carrying an ID back to them.
  const drafts=new WeakMap(),plans=new WeakMap();
  const copy=value=>JSON.parse(JSON.stringify(value));
  function target(args,value,current,context) {
    if(!same(args,current)||!obj(context)||context.pcb_id)return null;
    const step=read(args,value)?.next;
    if(!step||['project','project_id','window_id','page_id'].some(k=>context[k]&&context[k]!==step.args[k]))return null;
    const draft=copy({...step,kind:'connect_pins',evidence:value.steps[step.index].before});
    drafts.set(draft,copy({list:{...args,window_id:step.args.window_id},step:draft}));
    return draft;
  }
  function matches(draft,request,before=null) {
    const step=drafts.get(draft)?.step;
    if(!step || !same(step.args,request)||request.save!==false)return false;
    return !before||same(before.wire,step.evidence.wire)&&same(before.terminals,step.evidence.terminals);
  }
  function original(draft) {
    const item=drafts.get(draft);
    return item?copy(item.list):null;
  }
  function bind(draft,preview) {
    const req=drafts.get(draft)?.step.args;
    if(!req||!preview?.before||!matches(draft,preview.request,preview.before)||
       preview.applied!==false||preview.error||preview.issue||preview.code||preview.ok===false||
       preview.revision!==req.expected_revision||preview.page?.id!==req.page_id||
       !['project','project_id','window_id'].every(k=>preview.editor?.[k]===req[k])||
       !Number.isSafeInteger(preview.expires_unix)||preview.expires_unix<=0||
       typeof preview.plan_id!=='string'||!preview.plan_id.startsWith(preview.expires_unix+'-')||
       !hash(preview.plan_id.split('-')[1])||preview.plan_id.split('-').length!==2)return null;
    const plan=Object.freeze({plan_id:preview.plan_id,request:copy(req)});
    plans.set(plan,draft);
    return plan;
  }
  function resume(plan,submitted,receipt) {
    const draft=plans.get(plan);
    if(!draft||!same(plan,submitted)||!matches(draft,plan.request)||
      !keys(receipt,['plan_id','page_id','state','verified','saved','phase','operation',
        'primitive_id','before_revision','after_revision']))return null;
    const {step,list}=drafts.get(draft);
    const wire=receipt.primitive_id, ids=list.completed_ids??[];
    if(receipt.plan_id!==plan.plan_id||receipt.page_id!==step.args.page_id||
       receipt.operation!==step.kind||receipt.state!=='verified'||receipt.verified!==true||
       receipt.saved!==false||receipt.phase!=='readback'||
       receipt.before_revision!==step.args.expected_revision||!hash(receipt.after_revision)||
       receipt.after_revision===receipt.before_revision||ids.length!==step.index||
       !exact(wire)||ids.includes(wire)||list.connections.some(c=>[c.from,c.to].some(t=>t.component_id===wire)))return null;
    return copy({...list,completed_ids:[...ids,wire]});
  }
  // Ephemeral, per tool pane. Choosing a start never runs a query. Two IDs
  // observed on different page revisions must not enter the same draft.
  function pick(args,v,row,context) {
    if(!obj(args)||!obj(v)||!obj(context)||context.pcb_id||v.error||v.issue||v.code||v.ok===false||
      !['pins','no_connect'].includes(v.view)||v.view!==args.view||args.include_revision!==true||
      !obj(row)||v.units?.xy!=='10 mil'||v.units.rotation!=='deg'||row.id!==row.pin_id||
      !terminal(refWithNumber(row))||row.no_connect!==false||!pinPoint([row.x,row.y])||
      !Array.isArray(v.items)||v.items.filter(r=>r?.component_id===row.component_id&&
        (r.id===row.id || r.number===row.number)).length!==1 || !v.items.includes(row) ||
      args.component_id!==row.component_id || args.id!=null&&args.id!==row.id ||
      args.marked!=null&&args.marked!==false||!hash(v.revision)||!hash(v.editor?.window_id)||
      !exact(v.page?.id)||args.page_id!=null&&args.page_id!==v.page.id||
      ![v.editor?.project,v.editor?.project_id].every(exact)||args.project!==v.editor.project)return null;
    const owner={project:v.editor.project,project_id:v.editor.project_id,window_id:v.editor.window_id,page_id:v.page.id};
    if(Object.keys(owner).some(k=>context[k]&&context[k]!==owner[k]||args[k]!=null&&args[k]!==owner[k]))return null;
    return {owner,revision:v.revision,pin:refWithNumber(row),point:[row.x,row.y]};
  }
  const refWithNumber=p=>({...ref(p),number:p.number});
  function attach(host,v,index,bridge){
    const state=bridge?.endpoints,row=v.items?.[index];
    if(!state||index===null||typeof bridge.current!=='function'||typeof bridge.open!=='function')return;
    const entry=pick(bridge.args,v,row,bridge.context);
    if(!entry)return;
    const from=state.start;
    const available=from&&same(entry.owner,from.owner)&&same(from.scope,bridge.context)&&entry.revision===from.revision;
    const node=document.createElement('div');
    node.className='rs-part-choices';
    const button=(text,on)=>{
      const b=document.createElement('button');
      b.type='button';b.className='btn tool-link';b.textContent=text;
      b.addEventListener('click',()=>{
        if(!b.isConnected||!host.contains(b))return;
        let live;
        try {live=bridge.current();}catch{live=null;}
        if(!same(live,bridge.context)||!same(entry,pick(bridge.args,v,row,live))){
          state.start=null;
          return bridge.notify?.('目标或读取参数已变化，已清除起点。请重新读取。','error');
        }
        on();
      });
      node.append(b);
      return b;
    };
    let choose;
    button('记作起点',()=>{
      const selected=state.start={...entry,scope:{...bridge.context}};
      choose?.remove();
      choose=button('选择终点器件',()=>{
        if(state.start!==selected)return bridge.notify?.('起点已变更，请重新选择。','error');
        bridge.open({id:'schematic.page',args:{...entry.owner,view:'components',include_revision:true}});
      });
      bridge.notify?.('已记录 '+name(entry.pin)+'。点击「选择终点器件」，手动读取同页的另一器件与引脚。');
    });
    if(available && entry.pin.component_id!==from.pin.component_id){
      const a=from.point,b=entry.point;
      const axis=a[0]!==b[0]&&a[1]!==b[1]?{first_axis:'x'}:{};
      button('接到此脚',()=>{
        if(state.start!==from || same(a,b))return bridge.notify?.('起点已改变或两点重合，请重新选择。','error');
        state.start=null;
        bridge.open({id:'schematic.connections',args:{...entry.owner,completed_ids:[],
          connections:[{from:from.pin,to:entry.pin,net:'',...axis}]},pin_revision:entry.revision});
      });
      const note=document.createElement('small');
      note.textContent='起点 '+name(from.pin)+(axis.first_axis?' · 草稿先横后竖':' · 直连草稿');
      node.append(note);
    }
    if(from)button('清除起点',()=>{
      state.start=null;
      bridge.notify?.('已清除接线起点。');
    });
    host.append(node);
  }
  const api={result:(submitted,value)=>read(submitted,value)?.m??null,target,matches,original,bind,resume,attach};
  if(typeof window==='undefined')module.exports=api;
  else window.connections=Object.freeze(api);
})();
