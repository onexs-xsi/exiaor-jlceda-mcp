(() => {
  'use strict';
  const tools=typeof window==='undefined'?require('./library_create.js'):window.libraryCreate;
  const patterns={dual_wrap:'双排环绕',dual_pairs:'双排左奇右偶',quad:'四边逆时针'};
  const units={input:'mm',symbol:'10 mil',footprint:'mil',pad_grid_mil:0.001};
  const fields=['pattern','pins_per_side','pitch_mm','gap_x_mm','gap_y_mm','pad_length_mm','pad_width_mm','ep_width_mm','ep_height_mm'];
  const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
  const same=(a,b)=>a===b || !!(a&&b&&typeof a==='object'&&typeof b==='object'&&
    Array.isArray(a)===Array.isArray(b)&&Object.keys(a).length===Object.keys(b).length&&
    Object.keys(a).every(k=>Object.hasOwn(b,k)&&same(a[k],b[k])));

  // Reconstruct the expected terminals from the submitted dimensions. Only this
  // explicit geometry is portable. The live page and new name are separate.
  function checked(v,a){
    if(!obj(v)||!obj(a)||v.code||v.issue||v.error||v.scope!=='local_geometry_only'||
        v.applied!==false||v.saved!==false||v.plan_id!=null||!same(v.units,units)||
        !Object.keys(a).every(k=>fields.includes(k))||v.pattern!==a.pattern||
        typeof a.pattern!=='string'||!Object.hasOwn(patterns,a.pattern)||!Number.isSafeInteger(a.pins_per_side))return null;
    const quad=a.pattern==='quad',ep=Object.hasOwn(a,'ep_width_mm');
    if(quad!==Object.hasOwn(a,'gap_y_mm')||ep!==Object.hasOwn(a,'ep_height_mm'))return null;
    const spec={count:String(a.pins_per_side),pitch:a.pitch_mm,ep:ep?'center':'none',
      epWidth:a.ep_width_mm,epHeight:a.ep_height_mm};
    try{
      const layout=quad?tools.quadRow({},{...spec,gapX:a.gap_x_mm,gapY:a.gap_y_mm,
        length:a.pad_length_mm,width:a.pad_width_mm}):tools.dualRow({},{...spec,gap:a.gap_x_mm,
        width:a.pad_length_mm,height:a.pad_width_mm,order:a.pattern==='dual_pairs'?'pairs':'wrap'});
      const {name,...design}=layout;
      if(design.terminals.length!==v.terminal_count||!same(design,v.design))return null;
      return design;
    }catch{return null;}
  }
  function model(v,a){
    const d=checked(v,a);
    if(!d)return null;
    const ep=a.ep_width_mm!=null;
    return {title:'本地端子表 · '+patterns[a.pattern],range:v.terminal_count+' 对端子',
      subject:'顶视图 · 左列最上端为 1 脚',
      facts:[['每边脚数',a.pins_per_side],['同边脚距',a.pitch_mm+' mm'],['中心焊盘',ep?'独立 EP':'无'],['位号模板',d.designator]],
      warnings:[],notes:['仅生成参数，未查询或修改工程库。请对照器件资料核对编号、方向、尺寸，补全引脚名称与电气类型。'],
      headers:['编号 / 名称','符号侧别 / Y（10 mil）','焊盘中心（mil）','焊盘宽 × 高（mil）'],
      rows:d.terminals.map(t=>[[t.number,t.name],[t.side==='left'?'左侧':'右侧',String(t.pin_y)],
        [t.pad_x+', '+t.pad_y],[t.pad_width+' × '+t.pad_height]])};
  }

  function target(v,a,ctx){
    const design=checked(v,a);
    if(!design||!obj(ctx)||ctx.pcb_id||typeof ctx.window_id!=='string'||!/^[a-f0-9]{64}$/.test(ctx.window_id)||
        ![ctx.project,ctx.project_id,ctx.page_id].every(s=>typeof s==='string'&&s.trim()&&!/[\x00-\x1f\x7f-\x9f]/.test(s)))return null;
    const {project,project_id,window_id,page_id}=ctx;
    return {id:'parts.create_preview',args:{...design,project,project_id,window_id,page_id}};
  }
  function attach(root,v,a,choices){
    const design=checked(v,a);
    if(!design||!root)return false;
    root.append(tools.designView(design));
    const hint=document.createElement('p');
    hint.className='rs-note';
    const next=target(v,a,choices?.context);
    if(!next||typeof choices.current!=='function'||typeof choices.open!=='function'||!same(a,choices.args)){
      hint.textContent='可使用原始结果的 design 字段。选择目标原理图页并重新读取后，可带入工程库预览表单。';
      root.append(hint);
      return true;
    }
    hint.textContent='带入后请填写新器件名称，核对目标工程和图页，再手动预览。';
    const b=document.createElement('button');
    b.className='btn';b.type='button';b.textContent='带入自建器件预览表单';
    const stamp=JSON.stringify([a,v,choices.context]);
    b.addEventListener('click',()=>{
      if(!b.isConnected||!root.contains(b))return;
      let now;
      try{now=choices.current();}catch{return;}
      if(!same(a,choices.args)||!same(now,choices.context)||JSON.stringify([a,v,now])!==stamp||
          !same(next,target(v,a,now))){
        choices.notify?.('布局参数或目标图页已改变，请重新读取并核对。','error');
        return;
      }
      choices.open(next);
    });
    root.append(hint,b);
    return true;
  }
  const api={model,target,attach};
  if(typeof window!=='undefined')window.libraryPattern=Object.freeze(api);
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})();
