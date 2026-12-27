(() => {
  'use strict';
  const text=s=>typeof s==='string' && !!s.trim() && !/[\x00-\x1f\x7f-\x9f]/.test(s);
  const hash=s=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  const tabKeys=['id','kind','name','tab_id','active','schematic_id'];
  const sameTab=(a,b)=>!!a && !!b && tabKeys.every(k=>a[k]===b[k]);

  function binding(data,v,c) {
    const d=v?.active, ed=v?.editor, tabs=v?.open_documents;
    if(!d || !ed || !c || !data || v.code || v.issue || v.error || v.ok===false || v.state!=null || v.saved===true ||
        v.applied!==false || v.unsaved_changes_known!==false || v.other_sources_verified!==false ||
        v.scope_basis!=='visible_editing_tabs_and_active_source' || !hash(v.scope_id) || !hash(v.revision) ||
        ![ed.project,ed.project_id,d.id,d.tab_id,d.name].every(text) || !hash(ed.window_id) ||
        data.project!==ed.project || data.project_id!==ed.project_id || data.document_id!==d.id ||
        data.window_id!=null && data.window_id!==ed.window_id ||
        c.project!==ed.project || c.project_id!==ed.project_id || c.window_id!==ed.window_id ||
        c.document_id!==d.id || !['page','pcb'].includes(d.kind) || d.active!==true ||
        v.after_save!==(data.after_save??'stay') || !['stay','reopen','close'].includes(v.after_save) ||
        !Array.isArray(tabs) || !Array.isArray(v.related_documents) || v.same_document_multiple_tabs!==false ||
        !count(v.unresolved_page_tabs) || !count(v.unresolved_pcb_tabs))return null;
    const page=d.kind==='page';
    if(page ? !text(d.schematic_id) || d.id!==c.page_id || !!c.pcb_id || d.schematic_id!==c.schematic_id :
        d.schematic_id!==null || d.id!==c.pcb_id || !!c.page_id || !!c.schematic_id)return null;
    if(!tabs.every(r=>r && [r.id,r.name,r.tab_id].every(text) && typeof r.active==='boolean' &&
        (r.kind==='pcb'?r.schematic_id===null:r.kind==='page'&&text(r.schematic_id))) ||
        new Set(tabs.map(r=>r.tab_id)).size!==tabs.length || tabs.filter(r=>r.id===d.id).length!==1 ||
        tabs.filter(r=>r.active).length!==1 || !sameTab(d,tabs.find(r=>r.active)))return null;
    const related=tabs.filter(r=>page?r.kind==='page'&&r.schematic_id===d.schematic_id:r.id===d.id);
    const identified=v.unresolved_page_tabs===0 && v.unresolved_pcb_tabs===0;
    const isolated=related.length===1 && (page?v.unresolved_page_tabs:v.unresolved_pcb_tabs)===0;
    if(related.length!==v.related_documents.length || !related.every((r,i)=>sameTab(r,v.related_documents[i])) ||
        v.isolated!==isolated || typeof v.can_save!=='boolean' || v.can_save && !isolated ||
        v.all_tabs_identified!==identified || v.can_confirm_export_scope!==identified)return null;
    return {page,identified,related:related.length,total:tabs.length,unresolved:v.unresolved_page_tabs+v.unresolved_pcb_tabs,
      scope:v.scope_id,key:JSON.stringify([ed.project,ed.project_id,ed.window_id,v.revision,v.scope_id,
        tabs.map(r=>tabKeys.map(k=>r[k])),v.unresolved_page_tabs,v.unresolved_pcb_tabs]),
      args:{project:ed.project,project_id:ed.project_id,window_id:ed.window_id,
        ...(page?{page_id:d.id,schematic_id:d.schematic_id}:{pcb_id:d.id})}};
  }

  // Only guarded entries carry confirmed_scope. The output path is always left for the operator.
  const drawings=[
    ['PNG · 宿主默认范围','png'],['PNG · 当前页','png','page',true],['PNG · 整份原理图','png','schematic',true],
    ['SVG · 宿主默认范围','svg',null,true],['SVG · 当前页','svg','page',true],['SVG · 整份原理图','svg','schematic',true],
    ['PDF · 当前页','pdf','page',true],['PDF · 整份原理图','pdf','schematic',true],
    ['物料 CSV · 原理图','csv','schematic'],['物料 XLSX · 原理图','xlsx','schematic'],
    ['网表 JSON · 原理图','json','schematic',true]
  ];
  const reports=[['物料核查报告 HTML','html',null,true],['物料核查报告 JSON','json',null,true]];
  const board=[['当前视口 PNG','viewport_png'],['PCB 物料 CSV','bom_csv'],['PCB 物料 XLSX','bom_xlsx'],
    ['测试点 CSV','test_point_csv'],['测试点 XLSX','test_point_xlsx'],['贴片坐标 CSV','pick_place_csv'],
    ['贴片坐标 XLSX','pick_place_xlsx'],['Gerber ZIP','gerber_zip'],['装配 STEP','assembly_step'],['原生 PADS 网表 .asc（UTF-8）','pads_netlist_asc']];

  function extension(id,format) {
    if(typeof format!=='string') return '';
    if(id==='schematic.report' && reports.some(r=>r[1]===format) ||
       id==='schematic.export' && drawings.some(r=>r[1]===format)) return format;
    if(id==='file.export') return format==='materials_csv'?'csv':format==='connections_json'?'json':'';
    if(id==='pcb.export' && board.some(r=>r[1]===format)) return format.split('_').pop();
    return '';
  }

  function attach(container,ui,data,value,current,open) {
    if(!container || typeof current!=='function' || typeof open!=='function')return false;
    let initial;
    try{initial=binding(data,value,current()??ui?.context?.());}catch{return false;}
    if(!initial)return false;
    const node=(tag,cls,label)=>{
      const el=document.createElement(tag);if(cls)el.className=cls;if(label)el.textContent=label;return el;
    };
    const wrap=node('section','tool-field'), actions=node('div','tool-actions'), select=node('select','select');
    select.setAttribute('aria-label','选择导出格式和范围');
    const prompt=node('option','','选择导出格式和范围');prompt.value='';select.append(prompt);
    const options=new Map();
    for(const [id,title,rows] of initial.page?[['schematic.export','原理图资料',drawings],['schematic.report','核查报告',reports]]:
        [['pcb.export','PCB 资料',board]]){
      const group=node('optgroup');group.label=title;
      for(const [label,format,scope,guarded] of rows){
        const key=id+'/'+format+'/'+(scope??'default'), option=node('option','',label);
        option.value=key;option.disabled=!!guarded && !initial.identified;
        options.set(key,{id,format,scope,guarded});group.append(option);
      }
      select.append(group);
    }
    const button=node('button','btn','填写导出表单');button.type='button';
    const note=node('p','muted'), ack=node('label','export-ack'), check=node('input');
    note.setAttribute('aria-live','polite');check.type='checkbox';
    ack.append(check,node('span','','我已核对本次保存范围，将范围标识带入表单。'));
    function refresh(){
      const row=options.get(select.value);
      ack.hidden=!row?.guarded;
      button.disabled=!row || !!row.guarded && (!initial.identified || !check.checked);
      note.textContent=row?.guarded?
        '此原生导出可能保存编辑器中待处理的修改。请核对上方全部 '+initial.total+' 个已识别标签，其中同一原理图已打开 '+initial.related+' 页。其他图页的源内容和待保存状态尚未核实。':
        row?.format==='assembly_step'?'请指定新的 .step 文件。编辑器可能加载已关联的模型。未核查模型覆盖、三维位置及碰撞。':
        row?.format==='bom_xlsx'?'请指定新的 .xlsx 文件。可核对工作簿结构，物料和数量须另与板上器件核对。':
        row?.format==='test_point_csv'?'请指定新的 .csv 文件。测试点清单若只有表头，不能据此认定板上没有测试点。数据未与板上对象比对，请确认文件里的坐标单位和原点。':
        row?.format==='test_point_xlsx'?'请指定新的 .xlsx 文件。仅核对工作簿结构，测试点、单位和坐标原点均须另查。':
        row?.format==='pick_place_xlsx'?'请指定新的 .xlsx 文件。毫米仅为请求单位，文件中的坐标、单位、原点和器件覆盖需另行核对。':
        initial.page && !initial.identified?'仍有 '+initial.unresolved+' 个未识别标签。需要保存范围确认的格式暂不可选。':
        '打开表单后填写新的本机输出文件路径。';
    }
    select.addEventListener('change',()=>{check.checked=false;refresh();});
    check.addEventListener('change',refresh);
    button.addEventListener('click',()=>{
      if(!button.isConnected || !container.contains(button))return;
      let fresh;
      try{fresh=binding(data,value,current());}catch{fresh=null;}
      if(!fresh || fresh.key!==initial.key) {
        check.checked=false;refresh();
        ui?.notify?.('原查询参数、工程窗口或活动文档已变化，请重新检查保存范围。','error');return;
      }
      const row=options.get(select.value);
      if(!row || row.guarded && (!check.checked || !fresh.identified))return;
      open(row.id,{...fresh.args,format:row.format,...(row.scope?{scope:row.scope}:{}),
        ...(row.guarded?{confirmed_scope:fresh.scope}:{})});
    });
    actions.append(select,button);wrap.append(actions,note,ack);refresh();container.append(wrap);return true;
  }
  if(typeof window!=='undefined')window.exportChoices={attach,extension};
  if(typeof module!=='undefined')module.exports={attach,extension};
})();
