(() => {
  'use strict';
  const object=v=>!!v && typeof v==='object' && !Array.isArray(v);
  const text=s=>typeof s==='string' && !!s.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(s);
  const hash=s=>typeof s==='string' && /^[0-9a-f]{64}$/.test(s);
  const position=(x,y)=>[x,y].every(Number.isFinite);
  const uint=n=>Number.isSafeInteger(n)&&n>=0;
  const code=s=>typeof s==='string' && /^C[0-9]+$/.test(s);
  const same=(context,next)=>!!next&&['project','project_id','window_id','page_id','pcb_id'].every(k=>context[k]===next[k]);

  const clean=s=>text(s)&&s===s.trim();
  const boardViews={tracks:'走线',vias:'过孔',components:'器件',texts:'文字',drawing:'图形',copper:'覆铜'};
  const pageViews={components:'器件',wires:'导线',texts:'文字',graphics:'图形'};
  const numericRef=/^([a-zA-Z]{1,16})(?:[1-9][0-9]{0,8}|\?)$/;
  const visiblePart=r=>r?.type==='part' && clean(r.id) && clean(r.designator) && numericRef.test(r.designator);
  const uniqueId=(items,r)=>clean(r?.id)&&items.filter(p=>p?.id===r.id).length===1;
  // Wire getters expose independent, reversible quadruples. Only carry a
  // single unbranched orthogonal path. Its endpoints remain editable by hand.
  function wirePoints(line){
    if(!Array.isArray(line)||line.length<4||line.length%4||line.length>1024||
        !line.every(n=>Number.isInteger(n)&&n>=-2147483648&&n<=2147483647))return null;
    const joints=new Map(),segments=[];
    const key=p=>JSON.stringify(p);
    for(let i=0;i<line.length;i+=4){
      const a=line.slice(i,i+2), b=line.slice(i+2,i+4);
      if((a[0]===b[0])===(a[1]===b[1]))return null;
      segments.push([a,b]);
      for(const end of [a,b]){
        const k=key(end);
        if(!joints.has(k))joints.set(k,[]);
        joints.get(k).push(i/4);
        if(joints.get(k).length>2)return null;
      }
    }
    const ends=[...joints].filter(([,es])=>es.length===1);
    if(ends.length!==2)return null;
    const points=[JSON.parse(ends[0][0])],used=new Set();
    while(used.size<segments.length){
      const at=points.at(-1),index=joints.get(key(at)).find(i=>!used.has(i));
      if(index===undefined)return null;
      const [a,b]=segments[index],to=key(a)===key(at)?b:a;
      const along=at[0]===to[0]?1:0;
      const prior=points.at(-2);
      if(prior && prior[1-along]===at[1-along]){
        if((at[along]>prior[along])!==(to[along]>at[along]))return null;
        points.pop();
      }
      used.add(index);points.push(to);
      if(points.length>16)return null;
    }
    // Nonadjacent orthogonal spans must not intersect, even at a lone point.
    for(let i=1;i<points.length;i++)for(let j=1;j<i-1;j++){
      const [a,b,u,v]=[points[i-1],points[i],points[j-1],points[j]];
      if([0,1].every(k=>Math.max(Math.min(a[k],b[k]),Math.min(u[k],v[k]))<=
          Math.min(Math.max(a[k],b[k]),Math.max(u[k],v[k]))))return null;
    }
    return points;
  }

  function graphic(view,row) {
    const integer=x=>Number.isInteger(x) && x>=-2147483648 && x<=2147483647;
    const pair=p=>Array.isArray(p)&&p.length===2&&p.every(integer);
    if(!clean(row.id)||row.locked===true||row.unlocked===false)return null;
    if(view==='texts' && [row.x,row.y].every(integer)&&[0,90,180,270].includes(row.rotation)&&
       text(row.text)&&[...row.text].length<=512){
      const item={shape:'text',x:row.x,y:row.y,rotation:row.rotation,text:row.text};
      if(row.font_size!=null){
        if(!integer(row.font_size)||row.font_size<1||row.font_size>1024)return null;
        item.font_size=row.font_size;
      }
      for(const k of ['bold','italic','underline']){
        if(row[k]==null)continue;
        if(typeof row[k]!=='boolean')return null;
        item[k]=row[k];
      }
      return item;
    }
    if(view==='graphics' && row.type==='arc' && [row.start,row.reference,row.end].every(pair)){
      const [a,b,c]=[row.start,row.reference,row.end].map(p=>p.map(n=>BigInt(n)));
      if((a[0]-b[0])*(c[1]-b[1])===(a[1]-b[1])*(c[0]-b[0]))return null;
      return {shape:'arc',start:[...row.start],reference:[...row.reference],end:[...row.end]};
    }
    return null;
  }

  // Bind a draft to the exact rows the operator filled on this result page.
  function numbering(rows,values) {
    if(!Array.isArray(rows)||!Array.isArray(values)||rows.length!==values.length)return null;
    const names=new Set(rows.filter(visiblePart).map(p=>p.designator.toUpperCase()));
    const items=[];
    for(const [i,r] of rows.entries()){
      const to=values[i];
      if(to==='')continue;
      if(!clean(to)||!visiblePart(r)||!uniqueId(rows,r)||to.endsWith('?')||items.length>=32||
          numericRef.exec(to)?.[1]!==numericRef.exec(r.designator)[1]||names.has(to.toUpperCase()))return null;
      items.push({id:r.id,from:r.designator,to});
      names.add(to.toUpperCase());
    }
    return items.length?items:null;
  }

  // Links only prepare an editable form. Match returned scope to the original
  // read and its UI context both when displaying it and when following it.
  function choices(id,args,v,index,context) {
    if (['parts.libraries','parts.assets','parts.asset','parts.instance','parts.compare','parts.select','parts.binding'].includes(id))
      return globalThis.assetChoices?.(id,args,v,index,context) ?? [];
    if (!object(v)||!object(args)||!object(context)||v.issue||v.code||v.error||v.ok===false||!text(args.project)) return [];
    const row=index===null?null:v.items?.[index];
    if(index!==null && (!uint(index)||row==null))return [];
    const items=[];
    const link=(title,id,args,kind)=>items.push({title,next:{id,args,...(kind?{kind}:{})}});
    if(id==='editor.windows'){
      if(v.project===args.project && v.project_verified===false && hash(row?.window_id) && text(row.mode))
        link('核对工程','editor.info',{project:args.project,window_id:row.window_id});
      return items;
    }
    const e=v.editor;
    if(!clean(e?.project_id)||e.project!==args.project || !hash(e.window_id) ||
       args.project_id!=null && e.project_id!==args.project_id || args.window_id!=null && e.window_id!==args.window_id ||
       context.project && e.project!==context.project || context.project_id && e.project_id!==context.project_id ||
       context.window_id && e.window_id!==context.window_id)return [];
    const target={project:e.project,project_id:e.project_id,window_id:e.window_id};
    if(id==='editor.tabs' && hash(v.revision) && text(row?.id) && text(row.tab_id) && ['pcb','page'].includes(row.kind)) {
      if(row.active===false)link('切换到此页','editor.navigate',{...target,document_id:row.id,expected_revision:v.revision,
        change:{kind:'activate_tab',tab_id:row.tab_id}},'activate_tab');
      if(row.active===true)link('查看选中','editor.selection',{...target,document_id:row.id,tab_id:row.tab_id});
      return items;
    }
    if(id==='editor.save_scope') {
      if(index===null && v.active?.kind==='page' && v.active.id===args.document_id && v.can_confirm_export_scope===true &&
          hash(v.scope_id) && v.applied===false && (!context.page_id || context.page_id===args.document_id) && !context.pcb_id) {
        const r=v.review_request;
        if(object(r) && r.project===e.project && r.project_id===e.project_id && r.window_id===e.window_id &&
           r.scope_id===v.scope_id && r.document_id===args.document_id && Array.isArray(r.page_ids) &&
           r.page_ids.length>=2 && r.page_ids.length<=12 && r.page_ids[0]===args.document_id &&
           r.page_ids.every(text) && new Set(r.page_ids).size===r.page_ids.length &&
           r.page_ids.length===v.related_documents?.length && v.related_documents.every(t=>t?.kind==='page' &&
               t.schematic_id===v.active.schematic_id && r.page_ids.includes(t.id)))
          link('逐页核对','editor.review_pages',r);
      }
      return items;
    }
    const page=id==='schematic.page';
    const pcb=id==='pcb.inspect';
    const doc=page?v.page?.id:pcb?v.pcb?.id:v.document?.id;
    const bound=page?args.page_id:pcb?args.pcb_id:args.document_id;
    if (!text(doc) || bound!=null && bound!==doc || (context.page_id||context.pcb_id) && doc!==(context.page_id||context.pcb_id) ||
        (page && context.pcb_id)||(pcb && context.page_id))return [];
    const locate=primitive=>link('定位','editor.view',{...target,document_id:doc,
        change:{kind:'set_selection',ids:[primitive],zoom:true}},'set_selection');
    if(id==='editor.selection'){
      // The selection API returns only primitive IDs. Never infer a type,
      // shape or revision from a selection hash or start an edit directly.
      const {kind}=v.document;
      if(!['page','pcb'].includes(kind) || (kind==='pcb'?context.page_id:context.pcb_id) ||
        args.expected_selection!=null && args.expected_selection!==v.selection_id)return [];
      if(!Array.isArray(v.items)||v.items.length>100||!hash(v.selection_id)||!text(v.document?.tab_id) || args.tab_id!=null && v.document.tab_id!==args.tab_id)return [];
      if(index===null && v.offset===0 && v.items.length===v.total && v.total>0 && v.items.every(text)) {
        const a={...target,document_id:doc,tab_id:v.document.tab_id,expected_ids:[...v.items]};
        link('定位当前选择','editor.view',{...a,change:{kind:'fit_selection'}},'fit_selection');
        link('清空当前选择','editor.view',{...a,change:{kind:'clear_selection'}},'clear_selection');
      }else if(index!==null && clean(row) && v.items.filter(s=>s===row).length===1 &&
          v.units===(kind==='page'?'10 mil':'mil') && !v.timed_out){
        for(const [view,label] of Object.entries(kind==='page'?pageViews:boardViews)){
          const a=kind==='page'?{page_id:doc}:{pcb_id:doc};
          link('按'+label+'核对',kind==='page'?'schematic.page':'pcb.inspect',
            {...target,...a,view,id:row,include_revision:true});
        }
      }
      return items;
    }
    if((!page&&!pcb) || v.view!==(args.view??'summary') || !Array.isArray(v.items) ||
        !uint(args.limit??20) || (args.limit??20)<1 || (args.limit??20)>100 || v.items.length>(args.limit??20) ||
        !uint(v.offset) || v.offset!==(args.offset??0) || !uint(v.total) ||
        v.offset+v.items.length>v.total || args.include_revision===true && !hash(v.revision) ||
        args.expected_snapshot!=null && args.expected_snapshot!==v.snapshot_id)return [];
    const scope={...target,...(page?{page_id:doc}:{pcb_id:doc})};
    const observed=args.include_revision===true && hash(v.revision);
    const boundRevision=observed?{expected_revision:v.revision}:null;
    if(index===null){
      if(v.view==='summary' && v.total===1 && v.offset===0 && v.items.length===1 && object(v.items[0])){
        // Summary contains no primitive identifiers. Bind a fresh typed read
        // only, without carrying a previous ID, range, network or offset.
        const views=page?{components:'器件与引脚',wires:'导线',nets:'网名',texts:'文字',graphics:'图形'}:
          {components:'器件',tracks:'走线',vias:'过孔',pads:'焊盘',nets:'网络'};
        for(const [view,title] of Object.entries(views))link(title+'清单',id,{...scope,view,include_revision:true});
        return items;
      }
      if(!observed && v.view!=='summary' && v.items.length)
        link('带修订重读',id,{...args,...scope,include_revision:true});
      if(page && v.view==='components' && observed && v.items.some(visiblePart) &&
        v.items.every(p=>object(p)&&uniqueId(v.items,p)&&
          (args.id==null||args.id===p.id)&&(args.designator==null||args.designator===p.designator)))
        items.push({title:'批量改位号',numbers:true,next:{id:'schematic.preview',kind:'renumber_parts',
          args:{...scope,...boundRevision,save:false,change:{kind:'drawing',edit:{kind:'renumber_parts',items:[]}}}}});
      return items;
    }
    if(!object(row) || ['id','designator','net','layer','component_id'].some(k=>args[k]!=null&&
        !(v.view==='net_objects'&&k==='net' ? v.net===args.net :
          v.view==='pads'&&k==='component_id'? v.component_id===args.component_id :
          v.view==='pad_links'&&k==='net'?[row.native_net,row.source_net].includes(args.net) :
          row[k]===args[k])))return [];
    if(page && v.view==='nets' && clean(row.net))
      link('按网查导线',id,{...scope,view:'wires',net:row.net,include_revision:true});
    if(page && v.view==='selection' && uniqueId(v.items,row)){
      for(const [view,label] of Object.entries(pageViews))
        link('按'+label+'核对',id,{...scope,view,id:row.id,include_revision:true});
    }
    if(pcb && v.view==='net_objects' && text(args.net)&&v.net===args.net&&clean(row.id)&&
         row.source_net===args.net && row.native_net===args.net){
      const view=({Line:'tracks',Via:'vias',Pour:'copper',Arc:'arcs'})[row.type];
      if(typeof view==='string')link('核对网络图元',id,{...scope,view,id:row.id,net:args.net,include_revision:true});
    }
    if(id==='schematic.page'){
      const a={...target,page_id:doc,include_revision:true};
      const preview=(title,change)=>{
        if(!boundRevision || (!['pins','no_connect'].includes(v.view) && !uniqueId(v.items,row)))return;
        const save=change.kind==='replace_part'?{}:{save:false};
        link(title,'schematic.preview',{...target,page_id:doc,...boundRevision,...save,change},
          change.kind==='drawing'?change.edit.kind:change.kind);
      };
      if (['components','wires','texts','graphics','placement','bbox','net_markers'].includes(v.view) && text(row.id))locate(row.id);
      const edit=(title,edit)=>preview(title,{kind:'drawing',edit});
      const item=graphic(v.view,row);
      if(item){
        const type=item.shape==='arc'?'圆弧':'文字';
        edit('调整'+type,{kind:'update_graphics',items:[{id:row.id,...item}]});
        edit('复制为新'+type,{kind:'add_graphics',items:[item]});
        if(item.shape==='arc')edit('预览删除圆弧',{kind:'remove_arc',id:row.id});
      }
      if (['components','wires','graphics','texts'].includes(v.view) && text(row.id))
        link('查范围','schematic.page',{...a,view:'bbox',id:row.id});
      if ((v.view==='components' && row.type==='part' || v.view==='wires') && text(row.id))
        link('查看标注','schematic.page',{...a,view:'annotations',parent_id:row.id});
      if (v.view==='annotations' && a.page_id===doc && args.parent_id===row.parent_id && text(row.parent_id) &&
          row.unique_key===true && row.source_matches===true && row.owner_value_matches===true && row.unlocked===true &&
          ['Designator','Name','NET'].includes(row.key)) {
        const item={parent_id:row.parent_id,key:row.key};
        if (position(row.x,row.y)) {item.x=row.x;item.y=row.y;}
        for (const key of ['value_visible','key_visible']) if (typeof row[key]==='boolean')item[key]=row[key];
        edit('调整标注',{kind:'adjust_annotations',items:[item]});
      }
      if (v.view==='net_markers' && row.wire_id && text(row.id) && text(row.net) && row.unlocked===true &&
          row.source_matches===true && position(row.x,row.y) && typeof row.mirror==='boolean' && [0,90,180,270].includes(row.rotation))
        edit('调整网络标记',{kind:'move_net_marker',id:row.id,net:row.net,wire_id:row.wire_id,
          x:row.x,y:row.y,rotation:row.rotation,mirror:row.mirror});
      if(v.view==='wires' && uniqueId(v.items,row) && clean(row.net)){
        const points=wirePoints(row.line);
        if(points)edit('调整路径',{kind:'reroute_wire',id:row.id,net:row.net,points});
        if(points)edit('引出分支',{kind:'branch_wire',id:row.id,net:row.net});
        edit('改此导线网名',{kind:'rename_wire',id:row.id});
        link('核对此网','schematic.page',{...a,view:'wires',net:row.net});
      }
      if(v.view==='components' && row.type==='part' && text(row.id)) {
        const part={...target,page_id:doc};
        link('核对实例','parts.instance',{...part,id:row.id,view:'summary'});
        if(uniqueId(v.items,row)){
          preview('编辑器件属性',{kind:'update_part',id:row.id});
          if(code(row.supplier_id))preview('填写替换候选',{kind:'replace_part',id:row.id,current_part:row.supplier_id});
        }
        link('查看引脚','schematic.page',{...a,view:'pins',component_id:row.id});
        if(code(row.supplier_id))link('对比替代','schematic.substitution',{...part,id:row.id});
      }
      if (['pins','no_connect'].includes(v.view) && text(row.component_id) && text(row.id) && text(row.number) && typeof row.no_connect==='boolean'){
        edit(row.no_connect?'预览取消禁连':'预览标记禁连',{kind:'set_no_connect',
          component_id:row.component_id,pin_id:row.id,number:row.number,marked:!row.no_connect});
      }
    } else if(pcb) {
      const a={...target,pcb_id:doc},read={...a,include_revision:true};
      if(text(row.id) && ['tracks','arcs','drawing','components','copper','vias','texts','outline','designators','component_bounds'].includes(v.view))locate(row.id);
      const plan=(title,change)=>{
        if(boundRevision && uniqueId(v.items,row))
          link(title,'pcb.preview',{...a,...boundRevision,save:false,change},change.kind);
      };
      if(text(row.id) && ['components','component_bounds'].includes(v.view))
        link('核对焊盘网络','pcb.inspect',{...read,view:'pad_links',component_id:row.id});
      if (['nets','tracks','vias','pads','netlist'].includes(v.view) && text(row.net)) {
        link('网络图元','pcb.inspect',{...read,view:'net_objects',net:row.net});
        if(v.view==='nets')link('规划指定路径','pcb.route',{...a,net:row.net});
      }
      if(v.view==='pad_links' && text(row.component_id))
        link('查封装焊盘','pcb.inspect',{...read,view:'pads',component_id:row.component_id});
      if(v.view==='components' && text(row.id) && text(row.designator) && row.locked===false && [1,2].includes(row.layer) &&
        position(row.x,row.y) && Number.isFinite(row.rotation)){
        const from={at:{x:row.x,y:row.y},layer:row.layer,rotation:row.rotation};
        link('加入摆件清单','pcb.placement',{...a,moves:[{id:row.id,designator:row.designator,from,to:{at:{...from.at},rotation:row.rotation}}]});
      }
      if(!text(row.id)||row.locked!==false)return items;
      if(v.view==='tracks' && uint(row.layer) && typeof row.net==='string'&&position(row.start_x,row.start_y)&&
          position(row.end_x,row.end_y)&&Number.isFinite(row.width))plan('修改走线',{kind:'modify_track',id:row.id,net:row.net,
          layer:row.layer,start:{x:row.start_x,y:row.start_y},end:{x:row.end_x,y:row.end_y},line_width:row.width});
      if(v.view==='vias' && row.via_type===0 && typeof row.net==='string' && position(row.x,row.y) &&
          Number.isFinite(row.diameter)&&Number.isFinite(row.hole_diameter))plan('修改过孔',{kind:'modify_via',
          id:row.id,net:row.net,at:{x:row.x,y:row.y},diameter:row.diameter,hole_diameter:row.hole_diameter});
      if(v.view==='copper' && text(row.net)&&uint(row.layer))plan('预览重铺',{kind:'rebuild_pour',id:row.id,net:row.net,layer:row.layer});
      if(v.view==='drawing' && ['Line','Arc'].includes(row.kind) && row.net==='' && [3,4,11].includes(row.layer))
        plan('预览删除图形',{kind:'remove',primitive:row.kind==='Line'?'graphic_line':'graphic_arc',id:row.id});
      if(v.view==='texts' && text(row.text))plan('修改丝印',{kind:'modify_text',id:row.id,text:row.text});
      if(v.view==='designators' && text(row.component_id)&&text(row.designator)&&row.value_visible===true&&position(row.x,row.y))
        plan('移动位号',{kind:'move_designator',id:row.id,component_id:row.component_id,designator:row.designator,at:{x:row.x,y:row.y}});
    }
    return items;
  }

  function attach(host,id,v,index,bridge) {
    if(typeof bridge?.current!=='function'||typeof bridge.open!=='function')return false;
    const links=choices(id,bridge.args,v,index,bridge.context);
    if(id==='schematic.page'&&links.length&&['pins','no_connect'].includes(v.view))
      window.connections?.attach(host,v,index,bridge);
    if (!links.length)return false;
    const node=(name,cls,label)=>{
      const el=document.createElement(name);el.className=cls;
      if(label)el.textContent=label;
      return el;
    };
    const group=node('div','rs-part-choices');
    const observed=JSON.stringify(links);
    for(const link of links) {
      const b=node('button','btn tool-link',link.title);
      b.type='button';
      b.title='打开参数表单，核对后再执行';
      let select=()=>link.next;
      if(link.numbers) {
        const section=node('details','rs-renumber');
        const summary=node('summary','',link.title+' · 仅此页结果');
        const label=node('p','muted','只填需要修改的位号，留空跳过。保留原前缀，最多 32 项。当前结果中的位号不能占用或互换。');
        const list=node('div','rs-numbers');
        const inputs=v.items.map(r=>{
          if(!visiblePart(r))return null;
          const input=node('input','input');
          input.placeholder='新位号';
          input.maxLength=25;
          input.setAttribute('aria-label',r.designator+' · '+r.id+' 的新位号');
          const pair=node('label','');
          const title=node('span','mono',r.designator+' · '+r.id);
          title.title=r.id;
          pair.append(title,input);list.append(pair);
          return input;
        });
        b.textContent='带入改位号表单';
        section.append(summary,label,list,b);
        group.append(section);
        const initial=JSON.stringify(v.items);
        select=()=>{
          const items=numbering(v.items,inputs.map(node=>node?.value??''));
          if(initial!==JSON.stringify(v.items)||!items)return null;
          const {args}=link.next;
          return {...link.next,args:{...args,change:{kind:'drawing',edit:{kind:'renumber_parts',items}}}};
        };
      }else group.append(b);
      b.addEventListener('click',()=>{
        if (!b.isConnected||!host.contains(b))return;
        let context;
        try {context=bridge.current();} catch {context=null;}
        if (!same(bridge.context,context) ||
            observed!==JSON.stringify(choices(id,bridge.args,v,index,context))) {
          bridge.notify?.('参数、结果或工程目标已改变，请重新读取。','error');return;
        }
        const next=select();
        if(!next)return bridge.notify?.('请填写 1～32 个未占用的同前缀位号，如 R12。数字从 1 开始，不填前导零。','error');
        bridge.open(next);
      });
    }
    host.append(group);return true;
  }
  if(typeof window==='undefined')module.exports={choices,numbering,wirePoints};
  else window.desktopChoices={attach};
})();
