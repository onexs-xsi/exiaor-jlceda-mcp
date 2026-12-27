(() => {
  'use strict';
  const model=typeof window==='undefined'?require('./asset_results.js').assetResult:
    (...args)=>globalThis.assetResult?.(...args);
  const types={device:'器件',symbol:'符号',footprint:'封装',model:'模型'};

  const key=s=>typeof s==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
  // Prepare a new read or preview form only. Never forward previous inputs,
  // guessed library identities, placement details or permission to save.
  function assetChoices(id,args,v,index,context) {
    if(!context || typeof context!=='object' || Array.isArray(context) ||
       (index!==null && (!Number.isSafeInteger(index) || index<0))) return [];
    if(index!==null && (id==='parts.compare' || ['parts.asset','parts.instance'].includes(id) && v?.view!=='summary')) return [];
    const m=model(id,v,args);
    if(!m || (index!==null && index>=m.rows.length)) return [];
    const {project,project_id,window_id}=v.editor;
    const target={project,project_id,window_id};
    if(Object.keys(target).some(k=>context[k] && context[k]!==target[k]) ||
        context.page_id && context.pcb_id) return [];
    const out=[];
    const link=(title,id,fields)=>out.push({title,next:{id,args:{...target,...fields}}});
    const activePage=key(context.page_id) && !context.pcb_id &&
      (context.document_id==null || context.document_id===context.page_id) &&
      Object.keys(target).every(k=>!!target[k] && context[k]===target[k]);
    if(id==='parts.libraries'){
      const row=index===null?null:v.items[index];
      if(row?.status==='available' && row.role==='project' && row.library_id==='project' && activePage)
        link('预览自建器件','parts.create_preview',{library_id:row.library_id,page_id:context.page_id});
      if(row?.status==='available') for(const [asset_type,label] of Object.entries(types))
        link('查'+label,'parts.assets',{library_id:row.library_id,asset_type});
    } else if(id==='parts.assets'){
      if(index!==null) link('核对'+types[v.asset_type],'parts.asset',{
        library_id:v.library_id,asset_type:v.asset_type,id:v.items[index].id,view:'summary'
      });
    } else if(id==='parts.select'){
      const r=index===null?null:v.items[index];
      if(r?.identity_verified===true) link('核对候选器件','parts.asset',{
        library_id:v.library_id,asset_type:'device',id:r.device_id,view:'summary'
      });
    } else if(id==='parts.binding'){
      if(index===null) {
        link('查看符号单元','parts.asset',{asset_type:'symbol',library_id:v.library_id,id:v.symbol_id,view:'summary'});
        link('查看封装焊盘','parts.asset',{asset_type:'footprint',library_id:v.library_id,id:v.footprint_id,view:'pads'});
      }
    } else if(id==='parts.compare'){
      const side=d=>({device_id:d.device_id,expected_part:d.part,...(d.selected_sub_part?{sub_part:d.selected_sub_part}:{})});
      if(v.left.device_id!==v.right.device_id)
        link('填写选型条件','parts.select',{candidates:[side(v.left),side(v.right)]});
      for(const [view,title] of [['summary','对照摘要'],['specs','规格对照'],['terminals','引脚与焊盘对照']]){
        if(view!==v.view) link(title,id,{left:side(v.left),right:side(v.right),attributes:[...v.attributes],view});
      }
      for(const [d,name] of [[v.left,'左侧'],[v.right,'右侧']]){
        link(name+'器件详情','parts.asset',{asset_type:'device',library_id:v.library_id,id:d.device_id,view:'summary'});
      }
    } else {
      if(id==='parts.instance' && (context.pcb_id || context.page_id && context.page_id!==v.page.id)) return [];
      if(index!==null){
        const row=m.targets[index];
        if(row) link(row.view==='pins'?'查看引脚':row.view==='pads'?'查看焊盘':
          (id==='parts.instance'?'工程库':'核对')+types[row.asset_type],'parts.asset',row);
      } else if(id==='parts.asset' && v.view!=='summary'){
        link('返回对象摘要','parts.asset',{library_id:v.library_id,asset_type:v.asset_type,id:v.asset.id,view:'summary'});
      } else if(id==='parts.asset' && v.role==='project' && v.asset_type==='device' &&
          v.items[0]?.symbol?.status==='declared' && v.items[0]?.footprint?.status==='declared') {
        const row=v.items[0],pair={library_id:v.library_id,symbol_id:row.symbol.id,footprint_id:row.footprint.id};
        if(v.library_id==='project')
          link('推荐 · 两次读取工程几何核对编号','parts.binding',{...pair,scope:'project_geometry'});
        link('严格核对库归属与端子编号','parts.binding',pair);
        if(activePage && key(v.library_id) && key(row.id) && row.id===v.asset.id &&
            typeof row.part==='string' && /^C[0-9]+$/.test(row.part)){
          out.push({title:'预览工程库放置',next:{id:'schematic.preview',kind:'add_part',
            args:{...target,page_id:context.page_id,save:false,change:{kind:'add_part',library_id:v.library_id,
              device_id:row.id,expected_part:row.part}}}});
        }
      } else if(id==='parts.asset' && activePage && v.role==='project' && v.library_id==='project' &&
          v.identity_evidence==='project_search_and_get' && v.items.length===1){
        const type=v.asset_type,row=v.items[0],name=row.name;
        const symbol=type==='symbol' && row.symbol_type===2 && v.asset.symbol_type===2 &&
          (row.sub_part_count===0 || row.sub_part_count===1 && m.targets[0]?.view==='pins');
        const footprint=type==='footprint' && row.model_3d?.status==='not_reported';
        if((symbol||footprint) && typeof name==='string' && name.trim()===name && name &&
            [...name].length<=128 && !/[\x00-\x1f\x7f-\x9f]/.test(name)){
          link('复用此'+types[type]+' · 填写关联器件','parts.link_preview',{
            library_id:'project',page_id:context.page_id,[type+'_id']:row.id,[type+'_name']:name
          });
        }
      } else if(id==='parts.asset' && v.role==='system' && v.asset_type==='device' &&
          typeof v.items[0]?.part==='string' && /^C\d+$/.test(v.items[0].part)){
        link('选作左侧候选','parts.compare',{left:{device_id:v.asset.id,expected_part:v.items[0].part},view:'summary'});
      } else if(id==='parts.instance'){
        const s=v.summary;
        const symbol=m.targets.find(x=>x?.asset_type==='symbol'),fp=m.targets.find(x=>x?.asset_type==='footprint');
        if(symbol && fp && symbol.library_id===fp.library_id && v.references?.footprint?.project_item?.id===fp.id &&
            v.references.footprint.project_item.library_id===fp.library_id)
          link('核对工程库编号','parts.binding',{library_id:symbol.library_id,symbol_id:symbol.id,footprint_id:fp.id});
        else if(v.view==='summary' && v.project_library_id==='project'){
          const refs=v.references;
          const ids=['symbol','footprint'].map(k=>{
            const r=refs?.[k],value=r?.lookup_id,x=r?.page_attribute;
            if(typeof value!=='string'||!value.trim()||value!==value.trim()||r.id_agreement===false||
                r.reported?.id!=null&&r.reported.id!==value||r.association_basis==='conflicting')return null;
            if(x?.status==='present'&&x.id===value)return value;
            return ['empty','absent'].includes(x?.status)&&r.reported?.id===value?value:null;
          });
          if(ids.every(Boolean))link('仅核对工程几何编号','parts.binding',{library_id:'project',
            scope:'project_geometry',symbol_id:ids[0],footprint_id:ids[1]});
        }
        const options=[
          ['summary','实例摘要',true],['numbers','核对编号',s.pins || s.symbol_pins || s.pads],
          ['pins','图页引脚',s.pins],['symbol_pins','符号引脚',s.symbol_pins],
          ['pads','封装焊盘',s.pads],['attributes','图页属性',true]
        ];
        for(const [view,title,available] of options)
          if(available && v.view!==view) link(title,'parts.instance',{page_id:v.page.id,id:v.instance.id,view});
      }
    }
    return out;
  }
  // One half of a pair belongs only to this open toolbox. Carry no query
  // text, submitted permissions or host responses across the two searches.
  assetChoices.pairing=function pairing(doc=globalThis.document) {
    let held=null, generation=0;
    const scope=c=>c && key(c.page_id) && !c.pcb_id && (c.document_id==null||c.document_id===c.page_id)?
      JSON.stringify([c.project,c.project_id,c.window_id,c.page_id,c.tab_id??null]):null;
    function sync(id,c,a) {
      generation++;
      if(!held)return;
      if(!['parts.assets','parts.asset'].includes(id)||held.scope!==scope(c)||
          a && (a.library_id!=null&&a.library_id!=='project'||a.asset_type!=null&&!['symbol','footprint'].includes(a.asset_type)||
          ['project','project_id','window_id'].some(k=>a[k]!=null&&a[k]!==c[k])))held=null;
    }
    const selected=(v,a,c)=>{
      const next=assetChoices('parts.asset',a,v,null,c).find(x=>x.next.id==='parts.link_preview')?.next;
      if(!next)return null;
      const type=v.asset_type;
      return {type,id:next.args[type+'_id'],name:next.args[type+'_name'],scope:scope(c)};
    };
    function attach(root,v,a,c,current,open,notify) {
      sync('parts.asset',c,a);
      const pick=selected(v,a,c);
      if(!pick)return;
      const token=generation, prior=held, sent={...a};
      const joining=prior && prior.type!==pick.type;
      const other=pick.type==='symbol'?'footprint':'symbol';
      const buttons=[];
      const add=(title,take)=>{
        const b=doc.createElement('button');
        b.type='button';
        b.className='btn tool-link';
        b.textContent=title;
        b.addEventListener('click',()=>{
          if(b.disabled||token!==generation||b.parentNode!==root)return;
          for(const control of buttons)control.disabled=true;
          let now;
          try{now=current();}catch{ /* An invalid form cannot be handed off. */ }
          if(!now?.args || Object.keys(sent).length!==Object.keys(now.args).length ||
             !Object.keys(sent).every(k=>Object.hasOwn(now.args,k)&&now.args[k]===sent[k]) ||
             JSON.stringify(selected(v,now.args,now.context))!==JSON.stringify(pick)){
            sync(null);
            notify('参数、工程窗口或图页已变化，暂选已清空，请重新核对详情。','error');
            return;
          }
          generation++;
          held=null;
          take(now.context);
        });
        buttons.push(b);
        root.append(b);
      };
      if(prior){
        const label=doc.createElement('span');
        label.className='muted';
        label.textContent='已暂选'+types[prior.type]+' · '+prior.id;
        root.append(label);
        add('清空暂选',()=>{label.textContent='已清空暂选，请重新读取详情后再配对。';});
      }
      if(joining && prior.id===pick.id)return;
      add(joining?'带入符号和封装 · 填写关联器件':'暂选此'+types[pick.type]+' · 查'+types[other],ctx=>{
        const {project,project_id,window_id}=ctx;
        const target={project,project_id,window_id,library_id:'project'};
        if(!joining){
          held=pick;
          open({id:'parts.assets',args:{...target,asset_type:other}});
          return;
        }
        open({id:'parts.link_preview',args:{...target,page_id:ctx.page_id,
          [prior.type+'_id']:prior.id,[prior.type+'_name']:prior.name,
          [pick.type+'_id']:pick.id,[pick.type+'_name']:pick.name}});
      });
    }
    return {sync,attach};
  };
  if(typeof window==='undefined') module.exports={assetChoices};
  else globalThis.assetChoices=assetChoices;
})();
