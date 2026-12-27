(() => {
  'use strict';
  const obj = v => v && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && !!v.trim();
  const integer = (v,min,max) => Number.isSafeInteger(v) && v>=min && v<=max;
  const padLimits={pad_x:[-100000,100000],pad_y:[-100000,100000],pad_width:[1,10000],pad_height:[1,10000]};
  const ticks=v=>Math.round(v*1000);
  const validPad=(key,v)=>{
    const [min,max]=padLimits[key];
    return Number.isFinite(v) && v>=min && v<=max && ticks(v)/1000===v;
  };
  const hash = v => typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
  const plan = v => typeof v==='string' && /^[1-9]\d{0,19}-[a-f0-9]{64}$/.test(v);
  const asset = v => typeof v==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
  const same = (a,b) => Object.is(a,b) || !!(a && b && typeof a==='object' && typeof b==='object'
    && Array.isArray(a)===Array.isArray(b) && Object.keys(a).length===Object.keys(b).length
    && Object.keys(a).every(k=>Object.hasOwn(b,k) && same(a[k],b[k])));
  const names = {undefined:'未定义',input:'输入',output:'输出',bidirectional:'双向',passive:'无源',power:'电源',ground:'地'};
  const codes = {undefined:'Undefined',input:'IN',output:'OUT',bidirectional:'BI',passive:'Passive',power:'Power',ground:'Ground'};
  const sides = {left:'左侧',right:'右侧'};
  const phases = {prepare:'写入前检查',create_symbol:'创建符号',inspect_symbol:'核对新符号及空模板',
    write_symbol:'写入符号原文',verify_symbol:'复核引脚和符号几何',create_footprint:'创建封装',
    inspect_footprint:'核对新封装和顶层铜层',write_footprint:'写入封装原文',verify_footprint:'复核焊盘和封装几何',
    save_symbol:'保存新符号',save_footprint:'保存新封装',
    bind_device:'新建器件并绑定',verify_device:'复核器件属性和绑定',verify_anchor:'复核活动页',
    transport:'未收到可核对的宿主回复',complete:'宿主返回后复核'};
  const failures = {
    preflight:'未通过编辑器版本、工程库或接口检查',
    inventory:'未能核实工程库清单及本次新增对象',
    continuation:'未能核实续建记录与现有对象',
    create_response:'未取得可核实的新对象标识',
    blank_template:'未能确认工程库中的空白模板',
    open_canvas:'未能打开或确认目标库画布已就绪',
    canvas_template:'未能确认活动画布的空白模板',
    write_response:'未取得画布原文写入成功的答复',
    canvas_source:'写入后未能核实活动画布原文',
    save_response:'未取得编辑器明确的保存成功答复',
    saved_canvas_source:'保存后未能核实活动画布原文',
    restore_page:'未能确认已返回原图页且内容未变',
    project_metadata:'未能核实工程库对象的身份、归属或类型',
    project_source:'未能从工程库核实图形原文',
    project_geometry:'未能从工程库核实端子编号和几何',
    device_association:'未能核实器件属性及符号、封装关联',
    readback_digest:'未能生成工程库读回摘要',
    page_anchor:'未通过原图页身份、内容或计划时限检查'
  };
  function failure(step) {
    if(step==null)return null;
    const label=typeof step==='string'&&Object.hasOwn(failures,step)?failures[step]:'未识别的中断环节';
    const warning=step==='save_response'?
      '工程库修改可能已生效。请先按原计划号复查操作记录和工程库现状，不要重放保存或创建操作。':'';
    return {label,warning};
  }
  const templates = {pair:'双端无源',four:'四端模块',eight:'八端双列'};
  function template(base,kind) {
    if (!obj(base) || !Object.hasOwn(templates,kind)) throw Error('请选择一种设计模板。');
    if (base.library_id!=null && base.library_id!=='' && base.library_id!=='project')
      throw Error('仅可选择当前工程库。请先核对 library_id。');
    const size = {pair:2,four:4,eight:8}[kind],half=size/2;
    const out={...base,library_id:'project',designator:size===2?'R?':'U?',body_width:60,
      body_height:half*20+20,pin_length:20,name:templates[kind]+'_示例',
      terminals:Array.from({length:size},(_,i)=>{
        const left=i<half,level=half-1-2*(left?i:size-1-i);
        return {number:String(i+1),name:size===2?(left?'A':'B'):'P'+(i+1),side:left?'left':'right',
          direction:size===2?'passive':'undefined',pin_y:level*10,
          pad_x:(left?-1:1)*(size===2?40:100),pad_y:level*25,pad_width:40,pad_height:26};
      })};
    delete out.supplier_part;
    delete out.continue_plan_id;
    return out;
  }

  function geometry(r) {
    if (!obj(r) || !integer(r.body_width,2,10000) || r.body_width%2 ||
        !integer(r.body_height,2,10000) || r.body_height%2 || !integer(r.pin_length,1,10000))
      throw Error('请填写符号本体的偶数宽高（2–10000）和引脚长度（1–10000）。');
    if (!Array.isArray(r.terminals) || !integer(r.terminals.length,1,128))
      throw Error('请添加 1 到 128 个端子。');
    const seen=new Set(), pins=new Set(), pads=[], reach=r.body_width/2+r.pin_length;
    return r.terminals.map((t,i)=>{
      const message='端子 '+(i+1)+' · ';
      if (!obj(t) || !asset(t.number) || !/^[A-Za-z0-9_]{1,32}$/.test(t.number) ||
          seen.has(t.number.toUpperCase()) || !text(t.name) || t.name!==t.name.trim() ||
          [...t.name].length>64 || /[\x00-\x1f\x7f-\x9f|]/.test(t.name)) throw Error(message+'请核对编号、重号与名称。');
      seen.add(t.number.toUpperCase());
      if (!Object.hasOwn(sides,t.side) || !Object.hasOwn(names,t.direction??'undefined') ||
          !integer(t.pin_y,-4999,4999) || Math.abs(t.pin_y)>=r.body_height/2 || pins.has(t.side+t.pin_y))
        throw Error(message+'引脚须在对应一侧内，不能重合或位于四角。');
      pins.add(t.side+t.pin_y);
      if(!Object.keys(padLimits).every(k=>validPad(k,t[k])))
        throw Error(message+'焊盘中心须在 ±100000 mil 内，宽高为 1–10000 mil，均须落在 0.001 mil 网格上。');
      // Twice the centre distance keeps half-grid edges exact, including
      // touches where subtracting the original floating values would drift.
      const x=ticks(t.pad_x),y=ticks(t.pad_y),w=ticks(t.pad_width),h=ticks(t.pad_height);
      const other=pads.findIndex(v=>2*Math.abs(x-v.x)<=w+v.w && 2*Math.abs(y-v.y)<=h+v.h);
      if(other>=0)throw Error(message+'焊盘与端子 '+(other+1)+' 接触或重叠，请核对宽高和间距。');
      pads.push({x,y,w,h});
      const left=t.side==='left';
      return {number:t.number,name:t.name,direction:codes[t.direction??'undefined'],pin_x:left?-reach:reach,
        pin_y:t.pin_y,pin_rotation:left?180:0,length:r.pin_length,pad_x:t.pad_x,pad_y:t.pad_y,
        pad_width:t.pad_width,pad_height:t.pad_height};
    });
  }

  // Parse mm as whole nanometres. One mil is 25,400 nm, so each signed
  // half-step is rounded just once, relative to the footprint centre.
  function millimetres(raw,caption){
    if(typeof raw!=='string'||!/^(?:\d{1,4}(?:\.\d{1,6})?|\.\d{1,6})$/.test(raw))
      throw Error(caption+' 请填写正数，单位 mm，最多六位小数。');
    const [whole,fraction='']=raw.split('.');
    const nm=Number(whole)*1000000+Number(fraction.padEnd(6,'0'));
    if(!nm)throw Error(caption+' 须大于零。');
    return nm;
  }
  const toMil=(nm,halfSteps=2)=>Math.sign(halfSteps)*Math.round(Math.abs(halfSteps)*nm*5/254)/1000;

  function rowCount(base,spec,edges){
    if(!obj(base) || base.library_id!=null && base.library_id!=='' && base.library_id!=='project')throw Error('请先选择当前工程库。');
    if(base.continue_plan_id!=null)throw Error('续建须沿用原设计，不能生成新布局。');
    if(!obj(spec)||!['none','center'].includes(spec.ep))throw Error('请核对中心焊盘选项。');
    const n=Number(spec.count),limit=Math.floor((spec.ep==='center'?127:128)/edges);
    if(!/^[1-9]\d?$/.test(spec.count)||!integer(n,1,limit))
      throw Error('每侧请填 1–'+limit+' 个端子。连同中心焊盘最多 128 个。');
    return n;
  }

  function dualRow(base,spec){
    const n=rowCount(base,spec,2);
    if(!['wrap','pairs'].includes(spec.order))throw Error('请核对双排编号。');
    const gap=millimetres(spec.gap,'两列中心距'), pitch=millimetres(spec.pitch,'同列脚距');
    const width=toMil(millimetres(spec.width,'焊盘宽')),height=toMil(millimetres(spec.height,'焊盘高'));
    const pins=[];
    for(let i=0;i<2*n;i++){
      const left=spec.order==='wrap'?i<n:i%2===0;
      const row=spec.order==='wrap'?(left?i:2*n-1-i):Math.floor(i/2);
      const level=n-1-2*row;
      pins.push({number:String(i+1),name:'P'+(i+1),side:left?'left':'right',direction:'undefined',
        pin_y:level*10,pad_x:toMil(gap,left?-1:1),pad_y:toMil(pitch,level),pad_width:width,pad_height:height});
    }
    return finishLayout(base,spec,pins,'双排',spec.order==='wrap'?'U?':'J?');
  }

  function quadRow(base,spec){
    const n=rowCount(base,spec,4),pitch=millimetres(spec.pitch,'同边脚距');
    const x=toMil(millimetres(spec.gapX,'左右中心距'),1),y=toMil(millimetres(spec.gapY,'上下中心距'),1);
    const length=toMil(millimetres(spec.length,'焊盘长')),width=toMil(millimetres(spec.width,'焊盘宽'));
    const pins=[];
    // Top view: down the left side, right along the bottom, up the right
    // side, then left along the top. Swap dimensions instead of a rotation.
    for(let i=0;i<4*n;i++){
      const edge=Math.floor(i/n),level=n-1-2*(i%n),d=toMil(pitch,level);
      const back=d===0?0:-d;
      const [pad_x,pad_y]=[[-x,d],[back,-y],[x,back],[d,y]][edge];
      const horizontal=edge%2===0,left=i<2*n;
      const pinRow=left?i:4*n-1-i;
      pins.push({number:String(i+1),name:'P'+(i+1),side:left?'left':'right',direction:'undefined',
        pin_y:(2*n-1-2*pinRow)*10,pad_x,pad_y,
        pad_width:horizontal?length:width,pad_height:horizontal?width:length});
    }
    const span=toMil(pitch,n-1);
    if(x<=span||y<=span)
      throw Error('四边焊盘中心须落在对应外侧。请增大左右或上下中心距，核对角部接触或重叠。');
    return finishLayout(base,spec,pins,'四边','U?');
  }

  function finishLayout(base,spec,pins,label,designator){
    const exposed=spec.ep==='center',n=pins.length/2;
    if(exposed)pins.push({number:'EP',name:'EP',side:'right',direction:'undefined',pin_y:-(n+1)*10,
      pad_x:0,pad_y:0,pad_width:toMil(millimetres(spec.epWidth,'EP 宽')),pad_height:toMil(millimetres(spec.epHeight,'EP 高'))});

    // Keep the exact user-entered identities. A leading zero is significant.
    const existing=base.terminals??[],available=new Map(pins.map(t=>[t.number,t]));
    if(!Array.isArray(existing))throw Error('请在 JSON 模式核对已有端子。');
    for(const t of existing){
      const next=available.get(t?.number);
      if(!next || Object.keys(t).some(k=>!fields.some(([key])=>key===k)))
        throw Error('有未编号、重复或无法保留的端子，请先手动核对编号和行。');
      available.delete(t.number);
      if(t.name!=null)next.name=t.name;
      if(t.direction!=null)next.direction=t.direction;
    }
    const pinExtent=(n-1+(exposed?2:0))*10,minHeight=2*(pinExtent+1);
    if(base.body_height!=null && base.body_height<minHeight)
      throw Error('现有符号高度不足。请先把本体高度调到至少 '+minHeight+'（10 mil，偶数）。');
    const out={...base,library_id:'project',terminals:pins,
      designator:base.designator??designator,name:base.name??(label+pins.length+'端_示例'),
      body_width:base.body_width??60,body_height:base.body_height??2*(pinExtent+20),pin_length:base.pin_length??20};
    geometry(out);
    return out;
  }

  const pitches={'0.5':500,'0.65':650,'1.27':1270};
  function columns(base,pitch) {
    if(!obj(base) || !Object.hasOwn(pitches,pitch) || !Array.isArray(base.terminals) ||
        !integer(base.terminals.length,4,128))throw Error('请选择脚距并填写左右两列，每列至少两个端子。');
    if(base.continue_plan_id!=null)throw Error('续建须沿用原设计，不能重排焊盘。');
    const terminals=base.terminals.map(t=>({...t}));
    const left=terminals.filter(t=>t.side==='left'),right=terminals.filter(t=>t.side==='right');
    if(left.length+right.length!==terminals.length || left.length<2 || right.length<2 ||
        left[0].pad_x>=right[0].pad_x || [left,right].some(col=>col.some(t=>
          !validPad('pad_x',t.pad_x) || t.pad_x!==col[0].pad_x)))
      throw Error('请核对左右位置。每列需至少两个端子、列内焊盘 X 相同，左列 X 小于右列。');
    for (const col of [left,right]){
      col.sort((a,b)=>b.pin_y-a.pin_y);
      col.forEach((t,i)=>{
        t.pad_y=toMil(pitches[pitch]*1000,col.length-1-2*i);
      });
    }
    const next={...base,terminals};
    geometry(next);
    return next;
  }

  const assetKeys=['symbol_id','footprint_id','device_id'];
  // A verification phase may recur after additional IDs have been bound.
  // The server also compares the prior intent and consumes a checkpoint once.
  function stage(phase,n) {
    if(n===1)return phase==='inspect_symbol'?1:phase==='verify_symbol'?2:0;
    if(n===2)return phase==='inspect_footprint'?3:['verify_symbol','verify_footprint'].includes(phase)?4:0;
    return n===3&&['verify_symbol','verify_footprint','verify_device'].includes(phase)?5:0;
  }
  function preview(v,a) {
    const r=v?.request, e=v?.editor;
    if (!obj(a)||!obj(r)||!obj(e)||v.applied!==false||v.issue||v.error||v.code||
        !plan(v.plan_id)||!Number.isSafeInteger(v.expires_unix)||!v.plan_id.startsWith(v.expires_unix+'-')||
        !hash(v.inventory_sha256)||!hash(v.revision)||!text(r.name)||!text(r.project)||!text(r.project_id)||
        !text(r.page_id)||r.page_id!==v.page_id||r.library_id!=='project'||v.library_id!=='project'||
        e.project!==r.project||e.project_id!==r.project_id||!hash(e.window_id)||
        r.window_id!=null&&r.window_id!==e.window_id||v.symbol_unit!=='10 mil'||v.footprint_unit!=='mil'||
        !Array.isArray(a.terminals))return null;
    const sent={...a,terminals:a.terminals.map(t=>({direction:'undefined',...t}))};
    for(const k of ['window_id','supplier_part'])if(sent[k]==null)delete sent[k];
    if(!same(r,sent))return null;
    let layout;
    try { layout=geometry(r); } catch { return null; }
    if(!same(layout,v.layout))return null;
    const c=v.continuation, existing=[];
    if(Object.hasOwn(r,'continue_plan_id')) {
      if(!plan(r.continue_plan_id)||r.continue_plan_id===v.plan_id||!obj(c?.created)||!hash(v.continuation_sha256))return null;
      const n=Object.keys(c.created).length;
      if(!stage(c.phase,n)||c.pending_source!==(c.phase==='inspect_symbol'?'symbol':c.phase==='inspect_footprint'?'footprint':null))return null;
      const keys=assetKeys.slice(0,n);
      if(!keys.every(k=>asset(c.created[k]))||new Set(Object.values(c.created)).size!==n)return null;
      existing.push(['原计划',r.continue_plan_id],['前次停在',phases[c.phase]]);
      keys.forEach((k,i)=>existing.push([['已有符号','已有封装','已有器件'][i],c.created[k]]));
    } else if(c!=null||v.continuation_sha256!=null)return null;
    return {title:c?'继续创建器件 · 等待确认':'新器件设计 · 等待确认',subject:r.project+' · '+r.name,range:layout.length+' 个端子',
      facts:[['工程库',r.library_id],['备份图页',r.page_id],['位号模板',r.designator],
        ['符号本体',r.body_width+' × '+r.body_height+'（10 mil）'],['供应商料号',r.supplier_part??'未声明'],...existing],
      warnings:['将打开并保存新建的工程库图形，核对后返回原图页，保留库标签。各步可能立即生效。只备份活动图页，不能撤销库修改。',
        ...(c?['将复用已核实的标识，只继续尚未发出的步骤。确认后本次续建依据只能使用一次。']:[])],
      notes:['一套单分部符号、顶层矩形贴片封装和器件。焊盘中心及宽高按 0.001 mil 网格核对。未放置到图页，未进行生产或装配检查。'],
      targets:[], headers:['编号 / 名称','引脚 · 10 mil','焊盘中心 · mil','宽 × 高 · mil'],
      rows:layout.map((t,i)=>[[t.number,t.name],['('+t.pin_x+', '+t.pin_y+')',t.pin_rotation+'° · '+names[r.terminals[i].direction]],
        ['('+t.pad_x+', '+t.pad_y+')'],[t.pad_width+' × '+t.pad_height]])};
  }

  function receipt(v,a) {
    const r=a?.request;
    if (!obj(r)||!obj(v)||v.code||v.error||v.issue||v.operation!=='create_project_device'||
        !plan(a.plan_id)||v.plan_id!==a.plan_id||!text(r.project_id)||r.project_id!==v.project_id||
        !hash(v.window_id)||r.window_id!=null&&r.window_id!==v.window_id||
        !text(r.page_id)||r.page_id!==v.page_id||r.library_id!=='project'||v.library_id!=='project'||
        !hash(v.before_revision)||v.saved!==false||v.independent_persistence_verified!==false||
        !Object.hasOwn(phases,v.phase)||!text(r.name))return null;
    const rows=[['名称',r.name],['备份图页',r.page_id],['工程库',v.library_id]];
    if(Object.hasOwn(r,'continue_plan_id')){
      if(!plan(r.continue_plan_id)||r.continue_plan_id===v.plan_id||r.continue_plan_id!==v.continue_plan_id||
          !['inspect_symbol','verify_symbol','inspect_footprint','verify_footprint','verify_device'].includes(v.continued_from_phase))return null;
      rows.push(['原计划',r.continue_plan_id],['续建起点',phases[v.continued_from_phase]]);
    }else if(v.continue_plan_id!=null||v.continued_from_phase!=null)return null;
    const ids=new Set();
    for(const [label,k] of [['符号','symbol_id'],['封装','footprint_id'],['器件','device_id']]){
      if(v[k]==null)continue;
      if(!asset(v[k])||ids.has(v[k]))return null;
      ids.add(v[k]);
      rows.push([label+'标识',v[k]]);
    }
    if(v.verified===false&&(v.state==='unknown'||v.state==='rejected'&&v.phase==='prepare')) {
      const detail=failure(v.failure_step);
      rows.push(['最后报告阶段',phases[v.phase]]);
      if(detail)rows.push(['中断环节',detail.label]);
      if(v.state==='rejected')return {title:'创建未通过预检',rows,tone:'warn',
        note:'请核对原图页和工程库现状。续建前已有的对象可能仍在工程库中。'};
      return {title:'创建结果待核对',rows,tone:'warn',
        note:detail?.warning||'部分对象可能已保存。请在原工程库按名称、标识和操作记录逐项核实，勿自动重试或清理。若已确认中断位置，可用原始参数和本计划号预览续建。'};
    }
    if(v.state!=='verified'||v.phase!=='complete'||v.verified!==true||v.name!==r.name||
        ids.size!==3||![v.layout_sha256,v.definition_sha256,v.readback_sha256].every(hash)||v.after_revision!==v.before_revision||
        !integer(v.terminal_count,1,128)||v.terminal_count!==r.terminals?.length||
        !['project_search','get'].includes(v.device_evidence))return null;
    rows.push(['几何读回',v.terminal_count+' 对引脚与顶层焊盘'],['器件绑定',v.device_evidence==='get'?'器件详情已核对':'工程清单已核对，未取得详情']);
    return {title:'工程库新器件已读回',tone:'good',rows,
      note:'活动页内容未变。没有放置实例或显式保存图页，未核实关闭重开后的持久化、装配或制造条件。'};
  }

  const el=(tag,cls='',value)=>{
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(value!=null)node.textContent=value;
    return node;
  };
  const button=(label,fn)=>{
    const b=el('button','btn',label);
    b.type='button';
    b.addEventListener('click',fn);
    return b;
  };
  const fields=[['number','编号'],['name','引脚名'],['side','位置',sides],['direction','电气类型',names],
    ['pin_y','引脚 Y',true],['pad_x','焊盘 X',true],['pad_y','焊盘 Y',true],
    ['pad_width','焊盘宽',true],['pad_height','焊盘高',true]];
  const designKeys=['project','project_id','window_id','page_id','library_id','name','designator',
    'supplier_part','body_width','body_height','pin_length','terminals','continue_plan_id'];
  function resume(v,a,c){
    const r=a?.request;
    if(!obj(c)||!obj(r)||v?.state!=='unknown'||v.verified!==false||receipt(v,a)?.tone!=='warn'||
       ['after_revision','readback_sha256','device_evidence','layout_sha256','definition_sha256'].some(k=>Object.hasOwn(v,k))||
       v.name!=null&&v.name!==r.name||v.terminal_count!=null&&v.terminal_count!==r.terminals?.length||
       !text(r.project)||c.project!==r.project||
       c.project_id!==v.project_id||c.window_id!==v.window_id||c.page_id!==v.page_id||
       c.pcb_id||c.document_id!=null&&c.document_id!==v.page_id||
       Object.keys(a).some(k=>!['request','plan_id'].includes(k))||
       Object.keys(r).some(k=>!designKeys.includes(k))||
       Object.hasOwn(r,'window_id')&&!hash(r.window_id)||
       [...r.name].length>64||r.name!==r.name.trim()||r.name.endsWith('.')||/[\\/:*?"<>|\x00-\x1f\x7f-\x9f]/.test(r.name)||
       !text(r.designator)||!/^[A-Z]{1,8}\?$/.test(r.designator)||
       Object.hasOwn(r,'supplier_part')&&(!text(r.supplier_part)||!/^C[0-9]{1,31}$/.test(r.supplier_part))||
       !Array.isArray(r.terminals)||r.terminals.some(t=>!obj(t)||Object.hasOwn(t,'direction')&&t.direction==null||
         Object.keys(t).some(k=>!fields.some(([name])=>name===k))))return null;
    const n=assetKeys.filter(k=>Object.hasOwn(v,k)).length,step=stage(v.phase,n);
    if(!step||!assetKeys.slice(0,n).every(k=>asset(v[k])))return null;
    // The interruption reply does not include the predecessor's ID count.
    // Reject impossible progress here; the server checks the exact count.
    if(r.continue_plan_id && ![1,2,3].some(count=>{
      const previous=stage(v.continued_from_phase,count);
      return previous>0&&previous<step;
    }))return null;
    try{geometry(r);}catch{return null;}
    return {id:'parts.create_preview',args:{...r,terminals:r.terminals.map(t=>({...t})),continue_plan_id:v.plan_id}};
  }
  function attachResume(root,v,a,c,current,open,notify){
    const next=resume(v,a,c);
    if(!next)return;
    const sent=JSON.parse(JSON.stringify(a)),original=JSON.parse(JSON.stringify(v)),tab=c.tab_id;
    const take=button('带原设计预览续建',()=>{
      if(take.disabled||take.parentNode!==root)return;
      take.disabled=true;
      let now;
      try{now=current();}catch{ /* Keep the original receipt on screen. */ }
      if(!now||!same(sent,now.args)||!same(original,v)||tab!==now.context?.tab_id||
          !same(next,resume(v,now.args,now.context))){
        notify('创建参数、回执或活动图页已变化，请先核对原操作和工程库。','error');
        return;
      }
      open(next);
    });
    take.className='btn tool-link';
    take.title='仅将原设计和本次中断的计划号带入新表单。请先核实已创建的对象，手动预览后再确认。';
    root.append(take);
  }
  function terminals(value) {
    if (value!==undefined && (!Array.isArray(value) || value.length>128 || value.some(t=>!obj(t)||
        Object.keys(t).some(key=>!fields.some(([k])=>k===key))))) throw Error('端子结构无法在这里呈现，请在 JSON 模式核对。');
    const label=el('section','libmake tool-field'),input=el('div','lm-pins'),list=el('div','lm-list');
    input.tabIndex=-1;
    const caption=el('strong','label');
    const items=[];
    const read=()=>items.map(({controls},i)=>{
      const data={};
      for (const [key,title,kind] of fields) {
        const raw=controls[key].value;
        if(raw==='')continue;
        if(Object.hasOwn(padLimits,key)){
          const value=Number(raw);
          if(!/^-?(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(raw) || !validPad(key,value))
            throw Error('端子 '+(i+1)+' 的'+title+' 须在 '+padLimits[key].join(' 至 ')+' mil 内，最多三位小数。');
          data[key]=value;
        } else if(kind===true) {
          if(!/^-?(?:0|[1-9]\d*)$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw Error('端子 '+(i+1)+' 的'+title+' 需要整数。');
          data[key]=Number(raw);
        } else data[key]=raw;
      }
      return data;
    });
    function refresh() {
      caption.textContent='引脚与焊盘 · '+items.length+' / 128';
      add.disabled=items.length>=128;
      for(const [i,row] of items.entries()){
        const v=row.controls;
        row.summary.textContent=(i+1)+' · '+(v.number.value||'待填编号')+'　'+(v.name.value||'待填名称')+
          (v.side.value?' · '+sides[v.side.value]:'');
        row.remove.setAttribute('aria-label','移除端子 '+(i+1));
      }
    }
    function changed(){
      refresh();
      input.dispatchEvent(new Event('input',{bubbles:true}));
    }
    function insert(t,focus) {
      const controls={},node=el('details'),summary=el('summary'),grid=el('div','lm-grid');
      node.open=focus;
      const remove=button('移除这一行',()=>{
        const i=items.findIndex(v=>v.node===node);
        if(i<0)return;
        items.splice(i,1);
        list.replaceChildren(...items.map(x=>x.node));
        changed();
        (items[i]?.summary||add).focus();
      });
      for(const [key,title,kind] of fields) {
        const l=el('label'),pick=obj(kind);
        const c=el(pick?'select':'input',pick?'select':'input');
        if(pick){
          for(const [v,label] of [['',key==='direction'?'默认 · 未定义':'请选择'],...Object.entries(kind)]){
            const option=el('option','',label);
            option.value=v;c.append(option);
          }
        }
        if(Object.hasOwn(padLimits,key))c.inputMode='decimal';
        c.value=String(t[key]??'');
        c.autocomplete='off';
        c.spellcheck=false;
        c.addEventListener('input',refresh);
        controls[key]=c;
        l.append(el('span','muted',title+(Object.hasOwn(padLimits,key)?' · mil':'')),c);
        grid.append(l);
      }
      node.append(summary,grid,remove);
      items.push({node,summary,controls,remove});
      list.append(node);
      if(focus)controls.number.focus();
    }
    const add=button('添加端子',()=>{
      if(items.length>=128)return;
      insert({},true);
      changed();
    });
    label.append(caption,el('span','muted tool-hint','引脚与焊盘按编号对应。引脚 Y 为整数，单位为 10 mil。焊盘中心和宽高可填到 0.001 mil。'));
    input.append(list,add);
    label.append(input);
    for(const t of value??[])insert(t,false);
    refresh();
    return {input,label,value:read};
  }

  function diagram(r,rows,pad,choose) {
    const node=el('figure');
    const svg=(name,attributes,label)=>{
      const e=document.createElementNS('http://www.w3.org/2000/svg',name);
      for(const [k,v] of Object.entries(attributes))e.setAttribute(k,String(v));
      if(label!=null)e.textContent=label;
      return e;
    };
    const title=pad?'顶层焊盘 · mil':'符号 · 10 mil';
    const scene=svg('svg',{viewBox:'0 0 320 220',role:'img','aria-label':title});
    const w=r.body_width/2,h=r.body_height/2;
    let ex=w+r.pin_length,ey=h;
    if(pad){
      ex=Math.max(...rows.map(t=>Math.abs(t.pad_x)+t.pad_width/2));
      ey=Math.max(...rows.map(t=>Math.abs(t.pad_y)+t.pad_height/2));
    }
    const scale=Math.min(124/ex,86/ey),x=v=>160+v*scale,y=v=>110-v*scale;
    const line=(x1,y1,x2,y2,cls)=>scene.append(svg('line',{x1,y1,x2,y2,class:cls}));
    line(6,110,314,110,'lm-axis');
    line(160,6,160,214,'lm-axis');
    if(!pad)scene.append(svg('rect',{x:x(-w),y:y(h),width:2*w*scale,height:2*h*scale,class:'lm-body'}));
    const labels=[],marks=new Map();
    const caption=el('figcaption','',title),badge=el('span','lm-badge');
    caption.append(badge);
    for(const t of rows){
      const px=x(pad?t.pad_x:t.pin_x),py=y(pad?t.pad_y:t.pin_y);
      const width=scale*t.pad_width,height=scale*t.pad_height;
      const group=svg('g',{class:'lm-terminal','data-terminal':t.number});
      group.addEventListener('click',()=>choose(t.number));
      const gap=pad?0:Math.min(10,...rows.filter(other=>other!==t && other.pin_x===t.pin_x)
        .map(other=>scale*Math.abs(t.pin_y-other.pin_y)));
      const mark=pad?svg('rect',{x:px-width/2,y:py-height/2,width,height,class:'lm-pad'}):
        svg('circle',{cx:px,cy:py,r:Math.max(.55,Math.min(3,gap*.32)),class:'lm-end'});
      const placement=pad?' · 中心 ('+t.pad_x+', '+t.pad_y+') · '+t.pad_width+' × '+t.pad_height+' mil':
        ' · 接点 ('+t.pin_x+', '+t.pin_y+') · 10 mil';
      group.append(svg('title',{},t.number+' · '+t.name+placement));
      if(!pad)group.append(svg('line',{x1:px,y1:py,x2:x(t.pin_x<0?-w:w),y2:py,class:'lm-wire'}));
      group.append(mark);
      scene.append(group);
      marks.set(t.number,{group,px,py,width,height});
      const room=t.number.length*7+5;
      const tx=pad?px:px+(t.pin_x<0?-1:1)*(room/2+10);
      if(tx-room/2<1||tx+room/2>319||pad&&(width<room||height<14)||
        labels.some(p=>Math.abs(py-p.y)<14&&Math.abs(tx-p.x)<(p.room+room)/2))continue;
      labels.push({x:tx,y:py,room});
      group.append(svg('text',{x:tx,y:py+4,'text-anchor':'middle'},t.number));
    }
    const focus=svg('g',{class:'lm-focus','pointer-events':'none'});
    scene.append(svg('circle',{cx:160,cy:110,r:2,class:'lm-origin','pointer-events':'none'}),focus);
    node.append(caption,scene);
    let selected;
    function locate(number){
      const {group,px,py,width,height}=marks.get(number);
      selected?.setAttribute('data-active','false');
      selected=group;
      group.setAttribute('data-active','true');
      badge.textContent=number;
      // Keep a visible locator above adjacent terminals, even when the
      // drawing is too dense to fit a label or the pad is very small.
      const w=Math.max(12,width+6),h=Math.max(12,height+6);
      const ring=cls=>pad?svg('rect',{x:px-w/2,y:py-h/2,width:w,height:h,rx:3,class:cls}):
        svg('circle',{cx:px,cy:py,r:7,class:cls});
      focus.replaceChildren(ring('lm-halo'),ring('lm-outline'));
    }
    return {node,locate};
  }

  // Independent read-only view. The original form and the tool session
  // never participate in selection, and no identity is parsed as a number.
  function designView(design) {
    const rows=geometry(design),byNumber=new Map(rows.map(t=>[t.number,t]));
    const root=el('section','libmake lm-view'),selector=el('label','lm-finder'),
      pick=el('select','select'),detail=el('div','lm-readout'),scenes=el('div','lm-scenes');
    root.setAttribute('aria-label','符号和焊盘对应关系');
    pick.setAttribute('aria-label','按编号定位端子');
    for(const t of rows){
      const option=el('option','',t.number+' · '+t.name);
      option.value=t.number;
      pick.append(option);
    }
    selector.append(el('span','label','定位端子'),pick);
    detail.setAttribute('role','status');
    detail.setAttribute('aria-live','polite');
    detail.setAttribute('aria-atomic','true');
    const views=[diagram(design,rows,false,choose),diagram(design,rows,true,choose)];
    function choose(number){
      const t=byNumber.get(number);
      if(!t)return;
      pick.value=number;
      for(const view of views)view.locate(number);
      detail.replaceChildren(el('strong','',t.number+' · '+t.name),
        el('span','','符号接点 ('+t.pin_x+', '+t.pin_y+') · 单位 10 mil'),
        el('span','','焊盘中心 ('+t.pad_x+', '+t.pad_y+') mil · 宽 × 高 '+t.pad_width+' × '+t.pad_height+' mil'));
    }
    pick.addEventListener('input',e=>e.stopPropagation?.());
    pick.addEventListener('change',e=>{
      e.stopPropagation?.();
      choose(pick.value);
    });
    scenes.append(...views.map(view=>view.node));
    root.append(selector,detail,scenes,el('p','muted lm-view-note',
      rows.length+' 对端子 · 可点选引脚或焊盘。两图独立缩放，虚线交点为原点，密集编号可能省略。'));
    choose(byNumber.has('1')?'1':rows[0].number);
    return root;
  }

  function layoutGuide({read,active,commit,confirm,show,fail},quad=false){
    const shape=quad?'四边':'双排',generateLayout=quad?quadRow:dualRow;
    const box=el('details'),grid=el('div','lm-grid'),controls={};
    function field(key,title,value,options){
      const label=el('label'),c=el(options?'select':'input',options?'select':'input');
      if(options){
        for(const [id,name] of Object.entries(options)){
          const option=el('option','',name);option.value=id;c.append(option);
        }
      }else{
        c.inputMode=key==='count'?'numeric':'decimal';
        c.autocomplete='off';c.spellcheck=false;
      }
      c.value=value;c.setAttribute('aria-label',quad && key.startsWith('ep')?'四边 · '+title:title);
      label.append(el('span','muted',title),c);
      controls[key]=c;
      grid.append(label);
    }
    if(quad){
      field('count','每边脚数','4');
      field('pitch','同边脚距 · mm','0.5');
      field('gapX','左右中心距 X · mm','4');
      field('gapY','上下中心距 Y · mm','4.5');
      field('length','焊盘长 · 径向 mm','0.8');
      field('width','焊盘宽 · 沿边 mm','0.25');
    }else{
      field('count','每侧脚数','4');
      field('gap','两列中心距 · mm','5.4');
      field('pitch','同列脚距 · mm','1.27');
      field('width','焊盘宽 X · mm','1.6');
      field('height','焊盘高 Y · mm','0.6');
      field('order','双排编号','wrap',{wrap:'环绕',pairs:'左奇右偶'});
    }
    field('ep','中心散热焊盘','none',{none:'无',center:'独立 EP'});
    field('epWidth','EP 宽 X · mm','2.4');
    field('epHeight','EP 高 Y · mm','2.4');
    const sync=()=>{controls.epWidth.disabled=controls.epHeight.disabled=controls.ep.value!=='center';};
    controls.ep.addEventListener('change',sync);
    sync();
    const readSpec=()=>Object.fromEntries(Object.entries(controls).map(([k,c])=>[k,c.value]));
    const generate=button('生成'+shape+'参数',async()=>{
      if(generate.disabled || !active())return;
      generate.disabled=true;
      try{
        const base=read(),original=JSON.stringify(base),spec=readSpec(),next=generateLayout(base,spec);
        const first=next.terminals[0],ep=spec.ep==='center'?next.terminals[next.terminals.length-1]:null;
        const dimensions=quad?[
          '顶视图从左列最上端 1 脚开始，逆时针沿左、下、右、上编号。',
          '左右中心距 '+spec.gapX+' mm · 上下中心距 '+spec.gapY+' mm · 脚距 '+spec.pitch+' mm',
          '左右焊盘 X × Y 为 '+first.pad_width+' × '+first.pad_height+' mil，上下焊盘交换宽高。'
        ]:[
          '顶视图 1 脚在左上。'+(spec.order==='wrap'?'左列向下，右列向上。':'左奇右偶，两列向下。'),
          '列距 '+spec.gap+' mm · 脚距 '+spec.pitch+' mm',
          '单焊盘 '+first.pad_width+' × '+first.pad_height+' mil'
        ];
        const detail=['每侧 '+spec.count+' 脚 · '+(ep?'另加独立 EP，符号引脚在右下':'无中心焊盘'),
          ...dimensions,
          ...(ep?['EP '+ep.pad_width+' × '+ep.pad_height+' mil，中心 (0, 0)']:[]),
          '将按编号重排全部端子，替换引脚位置和焊盘坐标、尺寸。保留已填的同号引脚名和电气类型。',
          '只更新本地参数。请按器件资料核对后再手动预览。'];
        if(!await confirm('带入'+shape+'参数',detail.join('\n')))return;
        if(!box.isConnected||!active())return;
        if(original!==JSON.stringify(read())||!same(spec,readSpec()))throw Error('表单或布局参数已改变，请重新核对。');
        commit(next);
        show(next);
      }catch(e){if(box.isConnected)fail(e);}
      finally{generate.disabled=false;}
    });
    box.append(el('summary','label',quad?'四边贴片 IC · QFN / QFP 类':'双排 IC / 贴片连接器'),
      el('p','muted',quad?'顶视图左列最上端为 1 脚，逆时针沿左列向下、下行向右、右列向上、上行向左。每边 1–32 脚，含 EP 时最多 31。':
        '顶视图从左上 1 脚开始。环绕沿左列向下再从右下向上，奇偶按左奇右偶逐行向下。每侧 1–64 脚，含 EP 时最多 63。'),
      grid,el('p','muted','毫米最多六位小数，各点按绝对位置取至 0.001 mil。可选 EP 在封装中心，符号右下同号脚默认未定义。'+
        (quad?'焊盘长沿本体内外方向，宽沿同边脚距。尺寸仅作示例。':'')+
        '只生成顶层矩形焊盘。确认带入后可在下方逐项编辑，请按规格核对方向和尺寸。'),generate);
    return box;
  }

  function designer({read,active,commit,confirm}) {
    const root=el('section','libmake lm-design'),buttons=el('div','lm-actions'),
      drawings=el('div'),status=el('p','muted'),picker=el('select','select');
    status.setAttribute('role','status');
    picker.setAttribute('aria-label','器件设计模板');
    for(const [key,name] of Object.entries(templates)){
      const option=el('option','',name);option.value=key;picker.append(option);
    }
    function clear(){
      drawings.replaceChildren();status.textContent='';
    }
    function show(data) {
      drawings.replaceChildren(designView(data));
      status.textContent='当前仅展示本地参数。请手动预览以核对工程库。';
    }
    function fail(error){
      drawings.replaceChildren();
      status.textContent=error.message||'请检查输入参数。';
    }
    const load=button('带入模板',async()=>{
      if(!active())return;
      try{
        const base=read(),kind=picker.value,next=template(base,kind);
        if(['name','designator','body_width','body_height','pin_length','terminals','supplier_part','continue_plan_id']
          .some(k=>base[k]!=null)&&!await confirm('使用设计模板','将替换名称、位号模板、符号尺寸和全部端子，清除供应商料号和续建计划号。工程和图页保持不变，尚未写入。'))return;
        if(!active()||!root.isConnected)return;
        if(!same(base,read())||picker.value!==kind)throw Error('当前参数已改变，请重新核对模板。');
        commit(next);
        show(next);
      }catch(e){if(root.isConnected)fail(e);}
    });
    const draw=button('查看几何',()=>{
      if(!active())return;
      try{ show(read()); }catch(e){fail(e);}
    });
    const guide=el('details'),spacing=el('select','select'),actions=el('div','lm-actions');
    spacing.setAttribute('aria-label','同列焊盘脚距');
    for(const value of Object.keys(pitches)){
      const option=el('option','',value+' mm');option.value=value;spacing.append(option);
    }
    const arrange=button('带入焊盘 Y',async()=>{
      if(arrange.disabled || !active())return;
      arrange.disabled=true;
      try{
        const base=read(),original=JSON.stringify(base),pitch=spacing.value,next=columns(base,pitch);
        if(!await confirm('重排双列焊盘中心','将按 '+pitch+' mm 脚距重算本表全部焊盘 Y，逐点量化到 0.001 mil。'+
          '保留各列 X、宽高和符号参数。应用后可继续修改，尚未写入工程库。'))return;
        if(!active() || !root.isConnected)return;
        if(original!==JSON.stringify(read()) || spacing.value!==pitch)throw Error('参数或脚距已改变，请重新核对。');
        commit(next);
        show(next);
        status.textContent='已带入 '+pitch+' mm 标称脚距。请逐项核对焊盘坐标并手动预览。';
      }catch(e){if(root.isConnected)fail(e);}
      finally{arrange.disabled=false;}
    });
    actions.append(spacing,arrange);
    guide.append(el('summary','label','双列焊盘脚距'),el('p','muted',
      '左右各至少两个端子，同列焊盘 X 相同。按各侧引脚 Y 从大到小排布，焊盘以 Y=0 居中。'+
      '每个坐标独立取到 0.001 mil，相邻间距可能略有差异。细脚距请先按实物规格核对焊盘高度。'),actions);
    buttons.append(picker,load,draw);
    const local={read,active,commit,confirm,show,fail};
    root.append(el('strong','label','本地设计示意'),el('p','muted','模板仅填入下方参数。请按实际规格修改名称、引脚与焊盘。'),
      buttons,layoutGuide(local),layoutGuide(local,true),guide,drawings,status);
    // The surrounding tool owns the form, so its input invalidates either sketch.
    const watch=()=>{
      if(!root.parentNode)return;
      root.parentNode.addEventListener('input',event=>{
        if(!root.contains(event.target))clear();
      });
    };
    Promise.resolve().then(watch);
    return root;
  }

  const api={designer,designView,terminals,template,dualRow,quadRow,geometry,preview,receipt,failure,resume,attachResume};
  if(typeof window!=='undefined')window.libraryCreate=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})();
