(() => {
  'use strict';
  const editors = ['editor.save','editor.save_pages','project.page_apply','project.structure_apply', 'schematic.apply', 'pcb.apply','parts.create_apply','board.import_apply','board.eco_apply','parts.place_apply','parts.link_apply'];
  const projects = ['file.create', 'file.design', 'file.apply', 'file.wiring', 'file.board_apply','file.batch_apply','file.board_batch_apply'];
  const exports = ['schematic.report','file.export', 'schematic.export', 'pcb.export'];
  const supported = ['review.drc_capture','file.manifest','editor.review_pages','editor.navigate','editor.view',...editors, ...projects, ...exports];
  const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const text = x => typeof x === 'string' && x.trim().length > 0;
  const count = x => Number.isSafeInteger(x) && x >= 0;
  const hash = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
  const plan = x => typeof x === 'string' && /^(?:0|[1-9][0-9]{0,19})-[0-9a-f]{64}$/.test(x);
  const answer = (title, rows, note='', tone='good') => ({title, rows, note, tone});
  const matching = (a,b) => text(a) && a === b;
  const localPath = p => text(p) && (/^\/(?!\/)/.test(p) || /^(?:\\\\\?\\)?[A-Za-z]:[\\/]/.test(p));
  const sameOutput = (a,b) => {
    if (matching(a,b)) return true;
    if (!text(a) || !text(b)) return false;
    // Windows canonicalizes the existing parent before joining the new filename.
    const drivePath=p=>p.replace(/^\\\\\?\\(?=[A-Za-z]:\\)/,'').replaceAll('/','\\');
    return /^[A-Za-z]:\\/.test(drivePath(a)) && drivePath(a)===drivePath(b);
  };
  const formatNames = {
    png:'原理图 PNG', svg:'原理图 SVG', pdf:'原理图 PDF', xlsx:'原生物料 XLSX', csv:'原生物料 CSV', json:'原生网表 JSON',
    viewport_png:'PCB 可视区域 PNG', bom_csv:'PCB 原生物料 CSV', pick_place_csv:'贴装坐标 CSV',
    bom_xlsx:'PCB 原生物料表 XLSX', test_point_csv:'PCB 原生测试点清单 CSV', test_point_xlsx:'PCB 原生测试点清单 XLSX',
    pick_place_xlsx:'PCB 原生贴片坐标 XLSX',
    assembly_step:'PCB 装配 STEP', gerber_zip:'Gerber ZIP', pads_netlist_asc:'PCB 原生 PADS 网表 (.asc)', materials_csv:'器件明细 CSV', connections_json:'图页接线证据 JSON'
  };

  const boardReports={bom_xlsx:'xlsx',test_point_csv:'csv',test_point_xlsx:'xlsx'};
  const itemTypes={board:'逻辑板',schematic:'原理图',pcb:'PCB',page:'图页'};
  function structureRequest(r) {
    if(!obj(r) || ![r.project,r.project_id,r.document_id,r.name,r.kind].every(text) ||
        r.window_id!=null && !hash(r.window_id) ||
        !Object.keys(r).every(k=>['project','project_id','window_id','document_id','target_id','name','kind'].includes(k))) return null;
    const op=/^(add|rename)_(board|schematic|pcb)$/.exec(r.kind);
    if(!op) return null;
    const adding=op[1]==='add', type=op[2];
    if(adding ? r.target_id!=null : !text(r.target_id) || type!=='pcb' && r.target_id===r.document_id) return null;
    return {adding,type,label:(adding?'新建':'重命名')+itemTypes[type]};
  }
  function structurePreview(v,args) {
    const r=v?.request, action=structureRequest(r), doc=v?.active, target=v?.target;
    if(!action || !structureRequest(args) || !Object.keys(r).every(k=>r[k]===args[k]) ||
        !Object.keys(args).every(k=>args[k]===r[k] || args[k]===null && !Object.hasOwn(r,k)) ||
        v.applied!==false || v.state!=null || v.code || v.error || v.issue || v.ok===false ||
        !hash(v.revision) || !hash(v.inventory_sha256) || !plan(v.plan_id) ||
        !count(v.expires_unix) || !v.plan_id.startsWith(v.expires_unix+'-') ||
        v.editor?.project!==r.project || v.editor.project_id!==r.project_id ||
        !hash(v.editor.window_id) || r.window_id!=null && r.window_id!==v.editor.window_id ||
        !['page','pcb'].includes(doc?.kind) || doc.id!==r.document_id || !text(doc.name) ||
        (doc.kind==='page' ? !text(doc.parent_id) : doc.parent_id!==null && !text(doc.parent_id))) return null;
    const rows=[['工程',r.project],['备份锚点',itemTypes[doc.kind]+' · '+doc.name],['活动图纸标识',doc.id]];
    if(action.adding) {
      if(target!==null) return null;
    } else {
      if(target?.kind!==action.type || target.id!==r.target_id || !text(target.name) || target.name===r.name ||
          (target.id===doc.id && (doc.kind!==target.kind || doc.name!==target.name || doc.parent_id!==target.parent_id))) return null;
      rows.push(['原名称',target.name],['改名目标标识',target.id]);
    }
    rows.push(['新名称',r.name],['计划标识',v.plan_id]);
    return answer(action.label+' · 仅预览',rows,action.adding?
      '未写入。提交时可能增加默认文档或切换活动标签，命名失败时可能留下新对象。':
      '未写入。请核对目标原名和标识。提交前只备份活动图纸。','neutral');
  }
  function structureReceipt(v,s,preview) {
    const r=s?.request, action=structureRequest(r);
    if(!action || !obj(v) || v.operation!==r.kind || !plan(s.plan_id) || s.plan_id!==v.plan_id ||
        v.state!=='verified' || v.verified!==true || v.saved===true || v.code || v.issue || v.error ||
        !hash(v.before_revision) || !hash(v.inventory_sha256) || !hash(v.after_inventory_sha256) ||
        v.inventory_sha256===v.after_inventory_sha256 || !matching(v.name,r.name) || !text(v.target_id) ||
        v.project_id!=null && v.project_id!==r.project_id ||
        !((v.page_id===r.document_id && v.pcb_id===null) || (v.pcb_id===r.document_id && v.page_id===null)) ||
        !text(v.active_document_id) || v.active_tab_changed!==(v.active_document_id!==r.document_id) || !count(v.added_pages)) return null;
    if(preview && (!structurePreview(preview,r) || preview.plan_id!==s.plan_id ||
        preview.revision!==v.before_revision || preview.inventory_sha256!==v.inventory_sha256 ||
        preview.active.id!==v[preview.active.kind+'_id'])) return null;
    const links={board:v.board_id,schematic:v.target_schematic_id,pcb:v.target_pcb_id};
    const ids=Object.values(links).filter(x=>x!==null);
    if(!ids.every(text) || new Set(ids).size!==ids.length || links[action.type]!==v.target_id ||
        !links.board && links.schematic && links.pcb || v.added_pages>0 && !links.schematic ||
        (action.adding ? ids.includes(r.document_id) || action.type==='board' && ids.length!==3 ||
          v.active_tab_changed && v.active_document_id!==links.pcb && (!v.added_pages || ids.includes(v.active_document_id))
          : r.target_id!==v.target_id || v.added_pages!==0 || v.active_tab_changed || v.target_id===v.page_id)) return null;
    const rows=[['工程',r.project],[v.pcb_id?'备份锚点 · PCB':'备份锚点 · 图页',r.document_id],
      ['核实名称',v.name],[itemTypes[action.type]+'标识',v.target_id]];
    if(action.adding) {
      if(!links.board) rows.push(['所属逻辑板','读回时无关联']);
      for(const [type,id] of Object.entries(links)) if(id && type!==action.type) rows.push(['同时新增的'+itemTypes[type],id]);
      rows.push(['新增图页数',v.added_pages]);
    }
    rows.push([v.active_tab_changed?'切换后活动文档':'活动文档未切换',v.active_document_id],['计划标识',v.plan_id]);
    return answer(action.label+'已核实',rows,'已核对工程目录中的标识、名称和归属。未主动保存图纸，未验证重开后的结果。');
  }
  function interruptedReplacements(v,s) {
    const r=s?.request, t=r?.change?.targets, steps=v?.replacement_steps, n=v?.confirmed_steps;
    if (!obj(v) || v.code || v.error || !plan(s?.plan_id) || v.plan_id!==s.plan_id || !hash(v.before_revision) ||
        v.operation!=='replace_parts' || r?.change?.kind!=='replace_parts' || r.save!==true || v.verified!==false ||
        !text(r.project) || !text(r.project_id) || !matching(v.page_id,r.page_id) ||
        v.project_id!=null && v.project_id!==r.project_id || !Array.isArray(t) || t.length<2 || t.length>6 ||
        !count(n) || n>t.length || !Array.isArray(steps) || steps.length!==t.length || v.planned_steps!==t.length ||
        (n?steps[0]?.primitive_id:null)!==v.primitive_id || new Set(t.map(x=>x?.id)).size!==t.length ||
        new Set(t.map(x=>x?.designator)).size!==t.length) return null;
    const lost=v.phase==='transport',saved=v.saved,full=n===t.length;
    if (v.state==='unknown') {
      if (!(lost && !n && saved===null || full && (v.phase==='save' && saved===null || v.phase==='after_save' && saved===true) ||
          ['before_step','dispatch','readback','before_save'].includes(v.phase) && saved===false))return null;
    } else if (v.state==='save_failed') {
      if (!full || v.phase!=='save' || saved!==false) return null;
    } else if (v.state!=='rejected' || n!==0 || saved!==false || !['rejected','not_attempted'].includes(steps[0]?.state)) return null;
    const rows=[['工程',r.project],['图页标识',r.page_id],['已逐件核实',n+' / '+t.length],
      ['保存状态',saved===null?'未确认':saved?'已报告保存，最终结果待核对':v.state==='save_failed'?'保存失败':'未确认保存成功']];
    const ids=new Set();
    for(const [i,x] of steps.entries()){
      if (!matching(x?.previous_primitive_id,t[i]?.id) || !matching(x.designator,t[i]?.designator))return null;
      const empty=x.primitive_id===null && x.source_accepted===null;
      if (i<n) {
        if (x.state!=='confirmed' || x.source_accepted!==true || !text(x.primitive_id) || ids.has(x.primitive_id) ||
            t.some((old,j)=>j!==i && old?.id===x.primitive_id))return null;
        ids.add(x.primitive_id);
        rows.push([x.designator,'已核实 · '+x.previous_primitive_id+' → '+x.primitive_id]);
      } else if (x.state==='unknown' && (lost && empty || i===n && (empty || x.source_accepted===true &&
          (x.primitive_id===null || text(x.primitive_id) && !ids.has(x.primitive_id))))) {
        rows.push([x.designator,'结果未知']);
      } else if (!lost && i===n && x.state==='rejected' && x.primitive_id===null && x.source_accepted===false) {
        rows.push([x.designator,'原生接口拒绝']);
      } else if (!lost && x.state==='not_attempted' && empty)rows.push([x.designator,'尚未尝试']);
      else return null;
    }
    rows.push(['计划标识',s.plan_id]);
    return answer('批量换料未全部核实',rows,'请先查看原计划的操作回执，核对图页、器件属性和连接。不要重放整批。','warn');
  }
  const structureEvidence={preview:structurePreview,receipt:structureReceipt};
  if(typeof window==='undefined' && typeof module!=='undefined'){module.exports={structureEvidence,interruptedReplacements};return;}
  window.structureEvidence=structureEvidence;
  window.interruptedReplacements=interruptedReplacements;

  function workspace(id,v,s) {
    const nav=id==='editor.navigate',change=s.change,doc=nav?v.requested:v.document;
    if (!matching(v.editor?.project,s.project) || !matching(v.editor?.project_id,s.project_id) ||
        (s.window_id!=null && v.editor.window_id!==s.window_id) || !matching(v.kind,change?.kind) ||
        !matching(doc?.id,s.document_id) || !['page','pcb'].includes(doc.kind) ||
        v.edited!==false || v.saved!==false || typeof v.dispatched!=='boolean') return null;
    const rows=[['工程',s.project],['目标文档',doc.name || doc.id],['文档标识',doc.id]];
    if (v.state==='unknown' && v.verified===false) return answer('未能核实编辑器的最终状态',rows,
      '请重新读取当前标签与所选对象。本次请求没有编辑或保存文档。','warn');
    if (v.state!=='verified' || v.verified!==true || v.phase!=='complete') return null;
    if (nav) {
      if (!['open_document','activate_tab'].includes(v.kind) || !matching(v.active?.id,doc.id) ||
          v.active.kind!==doc.kind || !matching(v.tab_id,v.active.tab_id) || !v.active.active || v.ready!==true ||
          v.kind==='activate_tab' && v.tab_id!==change.tab_id) return null;
      rows.push(['活动标签',v.tab_id]);
      return answer(v.dispatched?'已切换并核实活动文档':'文档已处于活动状态',rows,'该文档已就绪。未编辑或保存内容。');
    }
    const labels={set_selection:'选择已核实',clear_selection:'已清空选择',fit_all:'编辑器已接受全图缩放',
      fit_selection:'编辑器已接受选择区域缩放',fit_region:'编辑器已接受指定区域缩放'};
    const zoom=['fit_all','fit_selection','fit_region'].includes(v.kind) || change.zoom===true;
    if (!Object.hasOwn(labels,v.kind) || !text(doc.tab_id) || (s.tab_id!=null && s.tab_id!==doc.tab_id) ||
        !count(v.previous_count) || !count(v.selected_count) || v.selection_matches!==true ||
        (zoom?v.zoom_accepted!==true:v.zoom_accepted!==null) ||
        (v.kind==='set_selection'?v.selected_count!==change.ids?.length:
         v.kind==='clear_selection'?v.selected_count!==0:v.selected_count!==v.previous_count)) return null;
    rows.push(['选中对象数',v.previous_count+' → '+v.selected_count]);
    if (zoom) rows.push(['缩放','编辑器已接受请求']);
    return answer(labels[v.kind],rows,'已核对活动标签和选择。未编辑或保存内容。');
  }

  function saveDocument(v,s) {
    const r=s.request;
    const actions={stay:['save_active','宿主已确认保存，当前内容读回一致'],close:['save_close','宿主已确认保存并关闭目标标签'],
      reopen:['save_reopen','已重开文档，读回内容一致']};
    if (!obj(r) || !Object.hasOwn(actions,r.after_save) || !text(r.project_id) || !text(r.project) ||
        !plan(s.plan_id) || v.plan_id!==s.plan_id || !hash(v.scope_id) || !hash(v.before_revision) ||
        v.before_revision!==v.after_revision || v.state!=='verified' || v.verified!==true || v.phase!=='complete' ||
        !matching(r.document_id,v.pcb_id??v.page_id) || (text(v.page_id)===text(v.pcb_id)) ||
        v.operation!==actions[r.after_save][0] || v.saved!==true || v.host_accepted!==true ||
        v.source_verified_before_close!==true || v.independent_persistence_verified!==false ||
        v.closed!==(r.after_save!=='stay') || v.reopened!==(r.after_save==='reopen') ||
        (r.after_save==='close'?v.active_tab_after!==null:!text(v.active_tab_after))) return null;
    const rows=[['工程',r.project],[text(v.pcb_id)?'PCB 标识':'图页标识',r.document_id],['保存范围',v.scope_id],
      ['读回修订 SHA-256',v.after_revision],['计划标识',v.plan_id]];
    return answer(actions[r.after_save][1],rows,
      '编辑器已接受保存。'+(v.reopened?'同一工程内重开后核对了源内容。':'在目标标签内复核了源内容。')+
      '未独立核验磁盘或云端持久化。');
  }

  function groupBinding(edit) {
    switch (edit?.kind) {
      case 'move_connected_part':return [edit.id,edit.wires?.length+1];
      case 'rename_net':return [edit.wire_ids?.[0],edit.wire_ids?.length];
      case 'move_net_marker':case 'extend_wire':case 'branch_wire':case 'reroute_wire':return [edit.id,1];
      case 'set_no_connect':return [edit.component_id,1];
      case 'adjust_annotations':return [edit.items?.[0]?.parent_id,edit.items?.length];
      case 'renumber_parts':case 'update_graphics':return [edit.items?.[0]?.id,edit.items?.length];
      default:return null;
    }
  }

  function groupReview(v,args) {
    if(v.applied!==false || v.saved!==false || v.sequential!==true || v.active_restored!==true ||
        !plan(v.plan_id) || !hash(args.scope_id) || args.scope_id!==v.scope_id ||
        !matching(v.editor?.project,args.project) || !matching(v.editor?.project_id,args.project_id) ||
        v.editor?.window_id!==args.window_id || !hash(args.window_id) ||
        !Array.isArray(v.pages) || v.pages.length<2 || v.pages.length>12 || !Array.isArray(args.page_ids) ||
        args.page_ids.length!==v.pages.length || new Set(args.page_ids).size!==args.page_ids.length ||
        args.page_ids[0]!==args.document_id || !v.pages.every((p,i)=>matching(p?.id,args.page_ids[i]) &&
          text(p.tab_id) && hash(p.revision)))return null;
    const rows=[['原理图窗口',args.project],['图页数',v.pages.length],['原活动页',v.pages[0].id],
      ...v.pages.map((p,i)=>['图页 '+(i+1),p.id+' · '+p.revision]),['计划标识',v.plan_id]];
    return answer('关联图页已逐页核对，尚未保存',rows,
      '已切回原页。核对范围与所有待保存内容后，再带入计划手动确认。','neutral');
  }

  function groupSave(v,s) {
    const req=s.request;
    if(!req || !plan(s.plan_id)||s.plan_id!==v.plan_id || v.operation!=='save_pages' ||
       !matching(req.document_id,v.page_id) || !hash(req.scope_id) || v.scope_id!==req.scope_id ||
       v.state!=='verified'||v.verified!==true||v.saved!==true ||v.host_accepted!==true ||
       v.dispatched!==true||v.transport_error!=null||v.transport_stage!=null||
       v.phase!=='complete'||v.active_restored!==true||v.independent_persistence_verified!==false ||
       !Array.isArray(req.page_ids) || req.page_ids[0]!==v.page_id || req.page_ids.length!==v.verified_pages ||
       req.page_ids.length<2 || req.page_ids.length>12 || !req.page_ids.every(text) ||
       new Set(req.page_ids).size!==req.page_ids.length || !hash(v.before_revision) || v.after_revision!==v.before_revision)return null;
    return answer('编辑器已应答，关联图页读回一致',[['工程',req.project],['图页数',v.verified_pages],
      ['活动页',v.page_id],['计划标识',s.plan_id]],'只核对已列图页的当前内容。磁盘持久化和同步需单独确认。');
  }

  function desktop(id, v, submitted) {
    if (id==='schematic.apply' && v.operation==='replace_parts' && v.verified===false)return interruptedReplacements(v,submitted);
    if (id==='editor.save_pages') return groupSave(v,submitted);
    if (id==='editor.save') return saveDocument(v,submitted);
    const r = submitted.request;
    const pcb = id === 'pcb.apply', field = pcb ? 'pcb_id' : 'page_id';
    if (!plan(submitted.plan_id) || v.plan_id !== submitted.plan_id || !obj(r) ||
        !text(r.project) || !text(r.project_id) || !matching(v[field],r[field]) ||
        v.state !== 'verified' || v.verified !== true || !hash(v.before_revision)) return null;
    const rows = [['工程',r.project], [pcb ? 'PCB 标识' : '原图页标识',v[field]]];
    if (id === 'project.page_apply') {
      if (r.kind==='reorder_pages') {
        const order=r.page_ids;
        if (v.operation!==r.kind || !matching(v.schematic_id,r.schematic_id) || !matching(v.target_page_id,r.page_id) ||
            !Array.isArray(order) || order.length<2 || order.length>256 || !order.every(text) || !order.includes(r.page_id) ||
            new Set(order).size!==order.length || v.ordered_pages!==order.length || !hash(v.order_sha256) ||
            v.opened_new_tab!==false) return null;
        rows.push(['原理图标识',v.schematic_id],['图页数',v.ordered_pages],['原图页的新顺序',order.indexOf(r.page_id)+1],
          ['顺序 SHA-256',v.order_sha256],['计划标识',v.plan_id]);
        return answer('图页顺序已读回核实',rows,'已在原理图内按完整标识列表复核顺序。');
      }
      const adding = r.kind === 'add_page';
      if ((!adding && r.kind !== 'rename_page') || v.operation !== r.kind ||
          !matching(v.schematic_id,r.schematic_id) || !matching(v.name,r.name) ||
          !text(v.target_page_id) || (v.target_page_id !== v.page_id) !== adding ||
          v.opened_new_tab !== adding) return null;
      rows.push(['原理图标识',v.schematic_id], ['目标页名',v.name], ['目标图页标识',v.target_page_id]);
      return answer(adding ? '新图页已创建并核实' : '图页改名已核实', rows,
        adding ? '编辑器已打开新图页。按目标图页标识可在工程目录中复核。' : '工程目录已按原图页标识读回新名称。');
    }
    const op = r.change?.kind === 'drawing' ? r.change.edit?.kind : r.change?.kind;
    const known=pcb ? ['add_graphic_line','add_graphic_arc','add_outline_rect','add_outline_polygon','add_text','add_npth_pad','modify_npth_pad','move_component','add_track','add_via','add_pour_rect','add_pour_polygon','rebuild_pour','modify_track','modify_via','modify_text','move_designator','resize_outline_rect','remove'] :
      r.change?.kind==='drawing' ? ['add_wire','connect_pins','add_graphics','rename_wire','remove_wire','add_net_port','remove_net_port','add_net_flag','remove_net_flag','add_rectangle','add_circle','add_polygon','remove_rectangle','remove_circle','remove_arc','remove_polygon',
        'move_connected_part','rename_net','adjust_annotations','update_graphics','move_net_marker','extend_wire','branch_wire','reroute_wire','set_no_connect','renumber_parts'] :
        ['add_text','replace_text','remove_text','add_part','replace_part','replace_parts','update_part','remove_part','save_document'];
    if (!known.includes(op) || !matching(v.operation,op) || typeof v.saved !== 'boolean' || v.saved !== (r.save ?? false)) return null;
    const saveOnly = op === 'save_document' && !pcb;
    if (!saveOnly && !text(v.primitive_id)) return null;
    if (pcb) {
      const d = v.source_delta;
      const init = op === 'add_npth_pad' || (['add_track','add_via'].includes(op) && r.change.net === '');
      const clear = op === 'remove' && ['npth_pad','copper_line','through_via'].includes(r.change.primitive);
      const named = op==='add_via' && r.change.create_named_net===true;
      const graphic = op==='add_graphic_line' || op==='add_graphic_arc';
      const dropNamed = obj(d) && Object.hasOwn(d,'removed_unused_named_net');
      if (v.accepted !== true || v.applied !== true || v.phase !== 'complete' || !obj(d) ||
          Object.keys(d).length !== (op==='rebuild_pour'||named||dropNamed||graphic?4:3) || [d.initialized_unassigned_net,d.removed_unused_unassigned_net,d.sequential_tickets].some(x=>typeof x !== 'boolean') ||
          (d.initialized_unassigned_net && !init) || (d.removed_unused_unassigned_net && !clear) ||
          ((d.initialized_unassigned_net || d.removed_unused_unassigned_net) && !d.sequential_tickets)) return null;
      if (graphic) {
        if(d.graphic_primitive!=='graphic_polyline')return null;
        rows.push(['原生图形','单段 Polyline，删除类型为 graphic_polyline']);
      } else if(Object.hasOwn(d,'graphic_primitive'))return null;
      if (named) {
        if (!text(r.change.net) || d.created_named_net!==r.change.net || !d.sequential_tickets ||
            d.initialized_unassigned_net || d.removed_unused_unassigned_net || r.change.route_guard ||
            r.change.route_constraints!=null)return null;
        rows.push(['已新增网络',d.created_named_net]);
      } else if (Object.hasOwn(d,'created_named_net'))return null;
      if(dropNamed){
        if(op!=='remove'||r.change.primitive!=='through_via'||r.change.id!==v.primitive_id||
           !text(d.removed_unused_named_net)||d.initialized_unassigned_net||d.removed_unused_unassigned_net||
           !d.sequential_tickets)return null;
        rows.push(['已随过孔清除的网络',d.removed_unused_named_net]);
      }
      if (op==='rebuild_pour') {
        const p=d.rebuilt_fill;
        if (!obj(p) || !text(p.id) || p.id===r.change.id || !(p.previous_id===null || text(p.previous_id)) ||
            typeof p.derived_record_changed!=='boolean' || p.previous_id!==p.id && !p.derived_record_changed ||
            ![0,1].includes(p.native_fill_count) || p.source_path_nonempty!==(p.native_fill_count===1)) return null;
        rows.push(['生成区源记录标识',p.id],['填充路径',p.source_path_nonempty?'非空':'为空'],
          ['派生记录',p.derived_record_changed?'已更新':'内容保持一致']);
      }
      rows.push(['文档差异','已核对目标及其他源记录']);
      if (d.initialized_unassigned_net) rows.push(['空网记录','新增默认网络及规则选择器']);
      if (d.removed_unused_unassigned_net) rows.push(['空网记录','移除未使用的默认网络及规则选择器']);
    } else {
      if (!hash(v.after_revision) || v.phase !== (v.saved ? 'after_save' : 'readback') ||
          (saveOnly && (!v.saved || v.after_revision !== v.before_revision))) return null;
      rows.push(['读回修订 SHA-256',v.after_revision]);
    }
    if(!pcb && op==='add_part' && Object.hasOwn(r.change,'library_id')){
      const status={present:'原文有封装标识',empty:'原文封装属性为空',absent:'原文缺少封装属性'};
      if(!text(r.change.library_id)||!text(r.change.device_id)||!Object.hasOwn(status,v.project_footprint_source))return null;
      rows.push(['工程库',r.change.library_id],['请求器件',r.change.device_id],
        ['封装读回',status[v.project_footprint_source]+'，已核对实例和同库定义']);
    }else if(Object.hasOwn(v,'project_footprint_source'))return null;
    if (op==='add_graphics') {
      const n=r.change.edit.items?.length;
      if(!count(n) || !n || v.planned_steps!==n || v.confirmed_steps!==n ||
         !Array.isArray(v.primitive_ids) || v.primitive_ids.length!==n ||
         v.primitive_ids[0]!==v.primitive_id || !v.primitive_ids.every(text) || new Set(v.primitive_ids).size!==n) return null;
      rows.push(['新增图形',n],['已核实标识',v.primitive_ids.join('、')]);
    }
    const group=r.change.kind==='drawing'?groupBinding(r.change.edit):null;
    if(group) {
      if (!matching(v.primitive_id,group[0]) || !count(group[1]) || !group[1] ||
          v.planned_steps!==group[1] || v.confirmed_steps!==group[1]) return null;
      rows.push(['已核实步骤',v.confirmed_steps+' / '+v.planned_steps]);
    }
    if (op==='replace_part') {
      if (!matching(v.previous_primitive_id,r.change.id) || v.source_accepted!==true || !v.saved) return null;
      rows.push(['原器件原语',v.previous_primitive_id]);
    } else if (op==='replace_parts') {
      const targets=r.change.targets,steps=v.replacement_steps;
      if(!v.saved || !Array.isArray(targets) || !Array.isArray(steps) || targets.length<2 || targets.length>6 ||
          steps.length!==targets.length || steps.length!==v.planned_steps || steps.length!==v.confirmed_steps ||
          steps[0]?.primitive_id!==v.primitive_id || new Set(steps.map(item=>item?.primitive_id)).size!==steps.length) return null;
      for(const [i,item] of steps.entries()){
        if(item?.state!=='confirmed' || item.source_accepted!==true || !text(item.primitive_id) ||
            !matching(item.previous_primitive_id,targets[i]?.id) || !matching(item.designator,targets[i]?.designator)) return null;
        rows.push([item.designator,item.previous_primitive_id+' → '+item.primitive_id]);
      }
      rows.push(['已核实换件',steps.length]);
    } else {
      const oldId=r.change.kind==='drawing'?r.change.edit?.id:r.change.id;
      if (oldId!==undefined && !matching(v.primitive_id,oldId)) return null;
    }
    if (text(v.primitive_id)) rows.push([group?'核对起点标识':'原语标识',v.primitive_id]);
    rows.push(['计划标识',v.plan_id]);
    return answer(saveOnly ? '图页保存已核实' : (v.saved ? '编辑已核实并保存' : '编辑已核实，尚未保存'), rows,
      ['replace_part','replace_parts'].includes(op) ? '源接口已接受换件。请核对器件属性、网表及对应的 PCB。' :
      op==='rebuild_pour' ? '已核实当前覆铜派生记录，填充面积和电气连接需另行检查。' :
      v.saved ? '已从当前文档读回。' : '变更已在当前文档中读回，本次请求未保存文档。');
  }

  function boardRevision(rows,c,r,units) {
    if(!obj(c) || !obj(r) || !text(c.file) || !count(c.old_ticket) || !count(c.new_ticket) || c.new_ticket<=c.old_ticket) return null;
    if (!matching(c.document_id,r.document_id) || !matching(c.record_id,r.record_id) ||
        !matching(c.kind,r.change?.kind) || !obj(c.before) || !obj(c.after) || units!=='mil') return null;
    const defs={
      line_width:[['线宽（mil）','width','old_width_mil','new_width_mil']],
      via_size:[['过孔外径（mil）','viaDiameter','old_diameter_mil','new_diameter_mil'],
                ['孔径（mil）','holeDiameter','old_hole_mil','new_hole_mil']],
      silk_text:[['丝印文字','text','old_text','new_text']]
    };
    if (!Object.hasOwn(defs,c.kind)) return null;
    const modified=defs[c.kind].filter(([,key])=>Object.hasOwn(c.after,key));
    if (!modified.length || Object.keys(c.after).length!==modified.length || Object.keys(c.before).length!==modified.length) return null;
    rows.push(['板级原语',c.document_id+' · '+c.record_id]);
    for (const [label,key,oldField,newField] of defs[c.kind]) {
      const a=r.change[oldField],b=r.change[newField];
      if (c.kind==='silk_text' ? (!text(a)||!text(b)) : (!Number.isFinite(a)||!Number.isFinite(b))) return null;
      if (a===b && !Object.hasOwn(c.after,key)) continue;
      if (a===b || c.before[key]!==a || c.after[key]!==b) return null;
      rows.push([label,a+' → '+b]);
    }
    return true;
  }
  function fileProject(id,v,s) {
    // Detailed placement and wiring successes require the full evidence model.
    if (id==='file.design' || id==='file.wiring') return null;
    const r=s.request, creating=id==='file.create';
    if (!obj(r) || !plan(s.plan_id) || v.plan_id!==s.plan_id ||
        !localPath(r.output_dir) || !matching(v.output_dir,r.output_dir) || v.applied!==true || v.verified!==true ||
        !hash(v.output_sha256) || !text(v.entry) || !/^[^/\\]+\.eprj3$/i.test(v.entry)) return null;
    const rows=[['输出目录',v.output_dir],['工程入口',v.entry]];
    if(id==='file.board_batch_apply'){
      if(!localPath(r.path) || !hash(v.source_sha256) || v.output_sha256!==v.expected_output_sha256 ||
          r.expected_source_sha256!=null && r.expected_source_sha256!==v.source_sha256 ||
          !Array.isArray(r.changes) || !Array.isArray(v.changes) || v.changes.length!==v.change_count ||
          !v.change_count || v.change_count>32 || v.change_count!==r.changes.length) return null;
      if(!v.changes.every((c,i)=>boardRevision(rows,c,r.changes[i],v.units)))return null;
      rows.push(['源快照 SHA-256',v.source_sha256],['输出快照 SHA-256',v.output_sha256]);
      return answer('板级批量副本已写出并读回',rows,'已核对整批记录和输出摘要。间距、覆铜和生产规则需要另外检查。');
    }
    if(id==='file.batch_apply'){
      if(!localPath(r.path)||!hash(v.source_sha256)||v.output_sha256!==v.expected_output_sha256||
          r.expected_source_sha256!=null&&r.expected_source_sha256!==v.source_sha256||
          !Array.isArray(r.changes)||!Array.isArray(v.changes)||v.changes.length!==v.change_count||
          !v.change_count||v.change_count>32||v.change_count!==r.changes.length||!Array.isArray(v.connections))return null;
      for(const [i,c] of v.changes.entries()){
        const q=r.changes[i];
        if(!obj(c)||!matching(q?.kind,c.kind))return null;
        if(c.kind==='reorder_pages'){
          if(!matching(c.schematic_id,q.schematic_id)||!['old_order','new_order'].every(k=>
            Array.isArray(q[k])&&JSON.stringify(c[k])===JSON.stringify(q[k])))return null;
          rows.push(['图页排序',q.new_order.length+' 页']);
        }else if(c.kind==='rename_page'){
          if(!matching(c.document_id,q.document_id)||!text(c.schematic_id)||c.old_title===c.new_title||
              !['old','new'].every(k=>matching(c[k+'_title'],q[k+'_title'])&&text(c[k+'_file'])&&
                c[k+'_file'].endsWith('/'+c[k+'_title']+'.esch2')))return null;
          const folder=c.old_file.split('/');
          if(folder.length!==3||folder[0]!=='sch'||!text(folder[1])||['.','..'].includes(folder[1])||
             c.new_file!=='sch/'+folder[1]+'/'+c.new_title+'.esch2'||/[\\/]/.test(c.new_title)||
             [c.old_file,c.new_file].some(p=>p.includes('\\')))return null;
          rows.push(['图页改名',q.old_title+' → '+q.new_title],['副本图页',c.new_file]);
        }else{
          if(!matching(c.document_id,q.document_id)||!obj(c.revision))return null;
          if(c.kind==='edit'){
            if(!matching(c.record_id,q.record_id)||c.record_type!==q.record_type||
               c.revision.before!==q.old_value||c.revision.after!==q.new_value)return null;
            rows.push([c.record_type+' 修订',c.document_id+' · '+c.record_id]);
          }else if(c.kind==='wiring'&&matching(c.operation,q.change?.kind)){
            rows.push(['接线修订',c.document_id+' · '+c.operation]);
          }else return null;
        }
      }
      rows.push(['源快照 SHA-256',v.source_sha256],['输出快照 SHA-256',v.output_sha256]);
      return answer('整批副本已写出并读回',rows,'已对照预期副本摘要。图页端点观察无法代替电气检查。');
    }
    if (creating) {
      if (!Array.isArray(r.pages) || !Array.isArray(v.pages) || !v.pages.length ||
          v.pages.length!==r.pages.length || !v.pages.every((p,i)=>obj(p) && text(p.document_id) &&
            matching(p.title,r.pages[i]?.title)) || !text(v.board_id) || !text(v.schematic_id)) return null;
      rows.push(['图页数',v.pages.length]);
    } else {
      const c=v.change;
      if (!localPath(r.path) || !text(r.document_id) || !hash(v.source_sha256) || !obj(c)) return null;
      if (!text(c.file) || !count(c.old_ticket) || !count(c.new_ticket) || c.new_ticket<=c.old_ticket) return null;
      if (id==='file.board_apply') {
        if (!boardRevision(rows,c,r,v.units)) return null;
      } else {
        if (!text(r.record_id) || typeof r.old_value!=='string' || typeof r.new_value!=='string' ||
            c.before!==r.old_value || c.after!==r.new_value) return null;
        rows.push(['请求记录标识',r.record_id]);
      }
      rows.push(['变更文件',c.file],['修订票号',c.old_ticket+' → '+c.new_ticket]);
      rows.push(['源快照 SHA-256',v.source_sha256]);
    }
    rows.push(['输出快照 SHA-256',v.output_sha256]);
    return answer(creating ? '新工程已创建并读回' : '工程副本已写出并读回',rows,
      id==='file.board_apply' ? '仅核对目标板级记录。电气连接、铜皮重算及制造规则需另行检查。' :
      '验证来自输出目录中的工程文件。');
  }

  function placementRows(c,rows) {
    const n=c.data_rows, evidence=c.coordinate_units_evidence;
    const labels={file_confirms_mm:n?'文件确认毫米':'表头标注毫米，无数据行',
      partial_file_labels_plus_api_request:'部分轴值有毫米标记，其余仅依据请求',
      api_request_only:'请求单位为毫米，中心坐标未见单位标记'};
    if (c.coordinate_unit_requested!=='mm' || !text(evidence) || !Object.hasOwn(labels,evidence) ||
        (Object.hasOwn(c,'component_inventory_compared') && c.component_inventory_compared!==false)) return false;
    rows.push(['中心坐标单位',labels[evidence]]);
    if (!Object.hasOwn(c,'placement_summary')) return true;
    const p=c.placement_summary;
    if (!obj(p) || p.coordinate_origin_checked!==false || p.component_inventory_compared!==false ||
        !obj(p.designators) || !obj(p.coordinate_pairs)) return false;
    const totals=(expected,...parts)=>parts.every(count) && parts.reduce((a,b)=>a+b,0)===expected;
    const d=p.designators;
    if (d.complete===true && totals(n,d.distinct,d.duplicate_rows) && (!n || d.distinct))
      rows.push(['位号','不同位号 '+d.distinct+' · 重复行 '+d.duplicate_rows]);
    else if (d.complete===false && n && d.distinct===null && d.duplicate_rows===null)
      rows.push(['位号','超出统计上限，未核实不同位号数和重复行数']);
    else return false;

    const columns={missing:'缺列',ambiguous:'列有歧义',partial:'仅有一轴'};
    for (const [label,data,buckets] of [
      ['板面',p.side,{top:'顶面',bottom:'底面'}],
      ['贴片标记',p.mount,{smd:'贴片',non_smd:'非贴片'}],
      ['旋转角度',p.rotation,{deg_0:'0°',deg_90:'90°',deg_180:'180°',deg_270:'270°',other:'其他'}]
    ]) {
      if (!obj(data) || !['present','missing','ambiguous'].includes(data.column) ||
          !totals(n,data.unknown,...Object.keys(buckets).map(key=>data[key])) ||
          (data.column!=='present' && data.unknown!==n)) return false;
      const parts=Object.entries(buckets).map(([key,name])=>name+' '+data[key]);
      if (data.unknown) parts.push('未知 '+data.unknown);
      rows.push([label,data.column==='present'?parts.join(' · '):columns[data.column]]);
    }
    for (const [key,label] of [['mid','中心'],['reference','参考点'],['pad','焊盘']]) {
      const pair=p.coordinate_pairs[key];
      if (!obj(pair) || !['both','partial','missing','ambiguous'].includes(pair.columns)) return false;
      const {numeric_pairs:numeric,unreadable_pairs:bad,explicit_mm_pairs:mm,
        non_mm_or_conflicting_pairs:other,unit_unconfirmed_pairs:unknown}=pair;
      if (!totals(n,numeric,bad) || !totals(numeric,mm,other,unknown) ||
          (pair.columns!=='both' && numeric)) return false;
      if (key==='mid') {
        // The legacy evidence counts labeled X and Y values, not complete pairs.
        const explicit=c.explicit_mm_values;
        if (pair.columns!=='both' || bad || other || (evidence==='file_confirms_mm' && mm!==n) ||
            (evidence==='api_request_only' && mm) ||
            (evidence==='partial_file_labels_plus_api_request' && !unknown)) return false;
        if (Object.hasOwn(c,'explicit_mm_values') && (!count(explicit) || explicit<2*mm ||
            explicit>2*mm+unknown || (evidence==='api_request_only' && explicit) ||
            (evidence==='partial_file_labels_plus_api_request' && !explicit))) return false;
      }
      const parts=['数值 '+numeric,'明确毫米 '+mm];
      if (unknown) parts.push('单位待核 '+unknown);
      if (other) parts.push('非毫米或冲突 '+other);
      if (bad) parts.push('不可读 '+bad);
      rows.push([label+'坐标对',pair.columns==='both'?parts.join(' · '):columns[pair.columns]]);
    }
    return true;
  }

  function pcbFormat(format, c) {
    if (!obj(c)) return null;
    if (format==='viewport_png' && c.chunk_crcs_verified===true && c.scanline_filters_verified===true &&
        count(c.width_px) && c.width_px>0 && count(c.height_px) && c.height_px>0)
      return [['当前视口',c.width_px+' × '+c.height_px+' 像素']];
    if (format==='assembly_step') {
      if (c.kind!=='step_part21' || c.mode_requested!=='Outfit' || !Array.isArray(c.elements_requested) ||
          c.elements_requested.length!==1 || c.elements_requested[0]!=='Component Model' ||
          c.auto_generate_models_requested!==false || c.header_sections_checked!==true ||
          !count(c.entity_records) || !c.entity_records || c.entity_references_resolved!==true ||
          c.component_coverage_verified!==false || c.model_transforms_verified!==false) return null;
      return [['STEP 结构','Part 21 文件头、数据段和实体引用已核对'],['实体记录数',c.entity_records],
        ['模型请求','已关联的器件模型，不按高度生成替代模型']];
    }
    if (format==='test_point_csv') {
      if (c.check!=='test_point_csv_records' || c.report_kind!=='test_points' || c.all_records_parsed!==true ||
          !['utf-8','utf-16le','utf-16be'].includes(c.encoding) || !['comma','tab'].includes(c.delimiter) ||
          !count(c.header_columns) || c.header_columns<6 || c.header_columns>1024 ||
          !count(c.data_rows) || c.data_rows>100000 || c.header_only!==(c.data_rows===0) ||
          c.numeric_coordinate_rows!==c.data_rows || c.test_point_inventory_compared!==false ||
          c.coordinate_units_checked!==false || c.coordinate_origin_checked!==false ||
          ['coordinate_unit_requested','coordinate_units_evidence','placement_summary','workbook_sheet_links_checked',
            'report_cells_checked','component_inventory_compared'].some(k=>Object.hasOwn(c,k))) return null;
      return [['清单类型','PCB 测试点'],['文件编码',c.encoding],['分隔符',c.delimiter==='tab'?'制表符':'逗号'],
        ['表头列数',c.header_columns],['数据行',c.data_rows],['坐标为数值的记录',c.numeric_coordinate_rows]];
    }
    if (format==='pick_place_xlsx' || boardReports[format]==='xlsx') {
      if (c.check!=='xlsx_package_and_sheet_links' || c.member_checksums_verified!==true ||
          c.workbook_sheet_links_checked!==true || !count(c.zip_entries) || c.zip_entries<5 || c.zip_entries>512 ||
          !count(c.worksheets) || c.worksheets<1 || c.worksheets>c.zip_entries-4 ||
          !count(c.uncompressed_bytes) || !c.uncompressed_bytes || c.uncompressed_bytes>96*1024*1024 ||
          c.component_inventory_compared!==false) return null;
      const rows=[
        ['工作表数',c.worksheets],['压缩包成员数',c.zip_entries],['解压后字节数',c.uncompressed_bytes],
        ['文件结构','已核对成员校验和及工作簿与工作表的关联']];
      if(format==='pick_place_xlsx'){
        if(c.coordinate_unit_requested!=='mm' || c.coordinate_units_evidence!=='api_request_only' ||
            c.coordinate_cells_checked!==false || c.coordinate_origin_checked!==false || Object.hasOwn(c,'report_kind')) return null;
        rows.unshift(['坐标单位','请求值为毫米（mm），未核实文件中的实际单位']);
      }else{
        const points=format==='test_point_xlsx';
        if(c.report_kind!==(points?'test_points':'bom') || c.report_cells_checked!==false ||
            ['coordinate_unit_requested','coordinate_units_evidence','coordinate_cells_checked','coordinate_units_checked',
              'placement_summary','all_records_parsed','header_only','data_rows'].some(k=>Object.hasOwn(c,k)) ||
            (points ? c.test_point_inventory_compared!==false || c.coordinate_origin_checked!==false :
              Object.hasOwn(c,'test_point_inventory_compared') || Object.hasOwn(c,'coordinate_origin_checked'))) return null;
        rows.unshift(['清单类型',points?'PCB 测试点':'PCB 物料表']);
      }
      return rows;
    }
    if (['bom_csv','pick_place_csv'].includes(format)) {
      const placement=format==='pick_place_csv';
      if (c.all_records_parsed!==true || !count(c.data_rows) || !text(c.encoding) ||
          c.check!==(placement?'placement_headers_and_numeric_coordinates':'bom_headers_and_record_widths')) return null;
      const rows=[['数据行',c.data_rows],['编码',c.encoding]];
      if (placement && !placementRows(c,rows)) return null;
      return rows;
    }
    if (format==='gerber_zip') {
      const artwork=c.recognized_gerber_files, drills=c.recognized_drill_files;
      const tally=(map,key,n)=>obj(map) && (n===0 ? !Object.keys(map).length :
        Object.keys(map).length===1 && map[key]===n);
      if (c.all_member_crcs_verified!==true || c.recognized_artwork_settings_match_request!==true ||
          c.requested?.unit!=='mm' || c.requested.artwork_coordinate_format!=='X45Y45' ||
          c.requested.metallic_drilling_information!==true || c.requested.non_metallic_drilling_information!==true ||
          !count(artwork) || !artwork || !count(drills) || !count(c.auxiliary_files_or_directories) ||
          !count(c.zip_entries) || c.zip_entries!==artwork+drills+c.auxiliary_files_or_directories ||
          !tally(c.artwork_coordinate_format_counts,'X45Y45',artwork) ||
          !tally(c.recognized_member_unit_counts,'mm',artwork+drills) || !tally(c.drill_unit_counts,'mm',drills) ||
          c.drill_coordinate_format_checked!==false || c.requested_drill_coverage_checked!==false ||
          c.artwork_geometry_or_drill_positions_compared!==false || c.layer_stack_completeness_checked!==false) return null;
      const rows=[['已识别 Gerber 图形文件',artwork],['图形坐标声明','毫米，X/Y 各 4 位整数、5 位小数'],
        ['已识别钻孔文件',drills]];
      if (drills) rows.push(['钻孔单位声明','毫米']);
      return rows;
    }
    return null;
  }

  function fileCoverage(v,rows) {
    const c=v.coverage, reasons=c.omitted_pages_by_reason;
    const labels={deleted:'已删除',conflict_skipped:'记录冲突',profile_only:'仅在索引中',wrong_type:'类型不符',
      unknown_document_state:'文档状态未知',unsupported_sheet_axis:'不支持的坐标轴'};
    if (!obj(reasons) || !Object.entries(reasons).every(([k,n])=>Object.hasOwn(labels,k) && count(n)) ||
        Object.values(reasons).reduce((sum,n)=>sum+n,0)!==v.omitted_pages ||
        (v.scope==='page' && (v.selected_pages!==1 || v.omitted_pages!==0))) return null;
    const omitted=Object.entries(reasons).filter(([,n])=>n).map(([k,n])=>labels[k]+' '+n);
    if (omitted.length) rows.push(['省略原因',omitted.join('，')]);
    if (v.format==='connections_json') {
      if (![c.groups,c.segments,c.pins,c.issues,c.contacts].every(count)) return null;
      rows.push(['线段',c.segments],['引脚',c.pins],['接触观察',c.contacts],['连接疑点',c.issues]);
      return {warn:Boolean(v.omitted_pages || c.issues),
        note:'连接组依据同一图页的导线端点。跨页连接及电气网表需另行核对。'};
    }
    if (reasons.unsupported_sheet_axis || ![c.component_rows,c.unsupported_component_ids_omitted,c.missing_or_unknown_designators,
        c.ambiguous_component_ids,c.formula_protected_cells,c.escaped_apostrophe_cells].every(count) ||
        c.missing_or_unknown_designators>c.component_rows || c.ambiguous_component_ids>c.component_rows) return null;
    rows.push(['省略的器件记录',c.unsupported_component_ids_omitted],['位号缺失或待核',c.missing_or_unknown_designators],
      ['器件标识有歧义',c.ambiguous_component_ids]);
    let note='明细按已选图页的器件记录生成，装配变体和采购数量需另行核对。';
    if (c.formula_protected_cells || c.escaped_apostrophe_cells) {
      rows.push(['公式样式防护',c.formula_protected_cells],['前导单引号转义',c.escaped_apostrophe_cells]);
      note+='使用 CSV 解析器读为文本后，若单元格以单引号开头，去掉一个即可还原。';
    }
    return {warn:Boolean(v.omitted_pages || c.unsupported_component_ids_omitted || c.missing_or_unknown_designators ||
      c.ambiguous_component_ids),note};
  }

  function drawingExport(v,s,rows,report=false) {
    const formats={csv:'text_encoding_only',json:'jlceda_project_and_components',pdf:'pdf_header_xref_eof',
      xlsx:'xlsx_package_and_sheet_links',png:'png_structure_and_chunk_checksums',svg:'svg_tags'};
    const f=report?'json':v.format,c=v.format_check,stable=v.source_stability,e=v.save_effect;
    if (!Object.hasOwn(formats,f) || v.verified!==true || (!report && c?.check!==formats[f]) ||
        !text(v.schematic_id) || (s.schematic_id!=null && v.schematic_id!==s.schematic_id) ||
        stable?.body_equal!==true || stable.canonical_header_equal!==true || stable.inventory_equal!==true ||
        v.coverage_verified!==false || e?.explicit_save_requested!==false || e.other_sources_verified!==false ||
        e.host_saved!==null) return null;
    const parent=['csv','xlsx','json'].includes(f);
    const basis=parent?'schematic_context':s.scope!=null||f==='pdf'?'explicit':'host_default';
    const scope=parent?'schematic':basis==='explicit'?s.scope??'page':'native';
    const guarded=['svg','json','pdf'].includes(f) || f==='png' && basis==='explicit';
    if (v.scope_basis!==basis || scope!==v.scope || (parent && s.scope==='page') ||
        (scope==='native'?v.page_ids!==null:!Array.isArray(v.page_ids) || !v.page_ids.every(text) ||
          !v.page_ids.includes(s.page_id) || new Set(v.page_ids).size!==v.page_ids.length ||
          (scope==='page' && v.page_ids.length!==1)) ||
        e.confirmation_required!==guarded ||
        (guarded?!hash(s.confirmed_scope) || s.confirmed_scope!==v.save_scope?.scope_id ||
         s.page_id!==v.save_scope?.active?.id : s.confirmed_scope!=null || v.save_scope!==null)) return null;
    if(report)return true;
    rows.push(['接口请求范围',scope==='page'?'指定图页':scope==='schematic'?'原理图上下文，目录共 '+v.page_ids.length+' 页':'编辑器默认范围'],
      ['原理图标识',v.schematic_id],['导出前后','活动图页源内容与目录一致']);
    if (f==='pdf') rows.push(['PDF 结构','文件头、交叉引用及结束标记']);
    if (f==='xlsx') rows.push(['工作表',c.worksheets],['完整性检查','工作簿、工作表关联及包内校验']);
    if (f==='csv') rows.push(['文本编码',c.encoding]);
    if (f==='json') rows.push(['网表器件数',c.components]);
    if (guarded) rows.push(['原生保存','已确认范围，是否触发保存未知']);
    return (parent?'原生物料表或网表可能包含同一原理图的其他图页。':'请核对图面范围。')+
      '文件已读回，未核验全部图页及器件的覆盖情况。'+(guarded?'编辑器可能同时保存待处理改动。':'宿主是否另行保存未知。');
  }

  function exportTransfer(rows,t,bytes,limit,label='传输校验'){
    if(!count(bytes)||!bytes||bytes>limit*1024*1024)return false;
    const large=bytes>5*1024*1024;
    if(!large&&t===undefined)return true;
    if(!obj(t)||!count(t.payload_bytes)||!t.payload_bytes||t.blob_crc32_verified!==large)return false;
    if(!large)return t.method==='inline_base64'&&t.payload_bytes===bytes;
    if(t.method!=='zlib_base64'||t.payload_bytes>6225920)return false;
    rows.push([label,'无损压缩后 '+t.payload_bytes+' 字节，原文长度和 CRC32 一致']);
    return true;
  }

  function reportOutcome(v,s) {
    if (!['html','json'].includes(s.format) || v.format!==s.format || !localPath(s.output) || !sameOutput(v.output,s.output) ||
        !matching(v.editor?.project_id,s.project_id) || !matching(v.editor.project,s.project) ||
        s.window_id!=null && v.editor.window_id!==s.window_id || !matching(v.page?.id,s.page_id) || !hash(v.netlist_sha256) ||
        !hash(v.sha256) || !count(v.bytes) || !v.bytes || !obj(v.summary) ||
        !drawingExport(v,s,[],true))return null;
    const summary=v.summary;
    const fields={components:'网表器件',bom_parts:'明确加入 BOM',bom_groups:'物料组',supplier_part_conflicts:'料号冲突',
      missing_designators:'缺失位号',repeated_designators:'重复位号',expected:'核对的预期项',
      expected_differences:'数量或规格差异',expected_not_observed:'未观察到',expected_unresolved:'无法判定',review_items:'观察项'};
    if(!Object.keys(fields).every(k=>count(summary[k])) || summary.expected!==(s.expected?.length??0))return null;
    const rows=[['报告文件',v.output],['格式',s.format.toUpperCase()],['工程',s.project],
      ...Object.entries(fields).map(([key,label])=>[label,summary[key]]),['网表 SHA-256',v.netlist_sha256],['报告 SHA-256',v.sha256]];
    if(v.netlist_bytes!==undefined||v.netlist_transfer!==undefined){
      if(!exportTransfer(rows,v.netlist_transfer,v.netlist_bytes,10,'网表传输校验'))return null;
      rows.push(['网表原文字节数',v.netlist_bytes]);
    }
    return answer('核查报告已写出并读回',rows,
      '用量来自原生网表中明确加入物料表的记录。未独立验证图页覆盖、采购库存或装配情况。编辑器可能同时保存待处理修改。','warn');
  }

  function padsExport(v,s,rows) {
    const c=v.format_check, source=v.source_stability, captured=v.captured_at_unix_ms;
    if (!obj(c) || !obj(source) || !/\.asc$/i.test(v.output) || v.bytes>10*1024*1024 ||
        !matching(v.editor?.project_id,s.project_id) || !matching(v.editor.project,s.project) ||
        !matching(v.pcb?.id,s.pcb_id) || !hash(v.editor.window_id) ||
        (s.window_id!=null && s.window_id!==v.editor.window_id) ||
        !text(source.active_tab_id) || source.body_equal!==true || source.canonical_header_equal!==true ||
        !count(source.body_utf16_units) || v.readback_verified!==true || v.saved!==false ||
        !count(captured) || captured<1 || captured>8640000000000000 || captured!==c.captured_at_unix_ms ||
        !text(source.started_at) || !text(source.finished_at) ||
        !(Date.parse(source.started_at)<=captured && captured<=Date.parse(source.finished_at))) return null;
    const power=c.dialect==='PADS-POWERPCB-V9.0';
    if (!(power || ['PADS-PCB','PADS2000'].includes(c.dialect)) || c.header_declared_encoding!==(power?'CP936':null) ||
        c.host_return_type!=='string' || c.file_encoding!=='UTF-8' || typeof c.utf8_bom!=='boolean' ||
        c.original_byte_encoding_known!==false || c.original_text_preserved!==true || c.declarations_repeat_equal!==true ||
        c.embedded_pcb_id!==null || c.electrical_connectivity_checked!==false || c.persisted_board_state_checked!==false ||
        typeof c.part_section_present!=='boolean' ||
        ![c.signals,c.declared_terminals,c.empty_signals,c.opaque_terminals,c.recognized_part_rows,c.opaque_part_rows].every(count) ||
        c.signals+c.declared_terminals>60000 || c.recognized_part_rows+c.opaque_part_rows>60000 ||
        c.empty_signals>c.signals || c.opaque_terminals>c.declared_terminals ||
        c.declared_terminals<c.signals-c.empty_signals || (c.signals===c.empty_signals && c.declared_terminals>0) ||
        (!c.part_section_present && c.recognized_part_rows+c.opaque_part_rows!==0)) return null;
    rows.push(['工程',v.editor.project],['工程标识',v.editor.project_id],['PCB 标识',v.pcb.id],
      ['窗口标识',v.editor.window_id],['活动标签',source.active_tab_id],['首次采集时间（UTC）',new Date(captured).toISOString()],
      ['PADS 格式',c.dialect],['文件编码','UTF-8（'+(c.utf8_bom?'含 BOM':'无 BOM')+'）'],
      ['标头编码声明',power?'CP936':'未声明'],['信号数',c.signals],['零端子信号',c.empty_signals],
      ['声明端子',c.declared_terminals],['归属未拆分的端子',c.opaque_terminals],['器件段',c.part_section_present?'有':'未提供']);
    if (c.part_section_present) rows.push(['已识别器件行',c.recognized_part_rows],['未解析器件行',c.opaque_part_rows]);
    rows.push(['文件 SHA-256',v.sha256]);
    return answer('PADS 网表已写出并读回',rows,(power?'读取此文件时请选择 UTF-8，按标头 CP936 解码可能使中文失真。':'')+
      '文件保留首次读取的原生文本，宿主未提供原始字节编码。两次读取的逻辑声明一致，活动 PCB 身份由编辑器核对。导出未调用保存，此前的板保存状态与实际电气连通仍需另行核对。',
      power || c.opaque_terminals || c.opaque_part_rows?'warn':'good');
  }

  function exported(id,v,s) {
    if (id==='review.drc_capture') return window.drcArchive?.receipt(v,s)??null;
    if (id==='file.manifest') {
      if (v.issue || v.error || v.ok===false || !localPath(s.path) || !localPath(s.output) || !sameOutput(v.output,s.output) ||
          !hash(v.manifest_sha256) || !hash(v.source_sha256) || v.readback_verified!==true || !text(v.entry) ||
          !count(v.bytes) || !v.bytes || !count(v.file_count) || !v.file_count || !count(v.ignored_entries) ||
          v.coverage_complete!==(v.ignored_entries===0) ||
          s.expected_source_sha256!=null && s.expected_source_sha256!==v.source_sha256) return null;
      return answer('交付清单已写出并读回',[['输出文件',v.output],['已识别文件',v.file_count],['未识别项',v.ignored_entries],
        ['工程摘要',v.source_sha256],['清单摘要',v.manifest_sha256]],
        (v.coverage_complete?'':'清单未覆盖所有条目。')+'请独立保存清单摘要，搬移后用它核对文件。',v.coverage_complete?'good':'warn');
    }
    if (id==='schematic.report')return reportOutcome(v,s);
    if (!matching(v.format,s.format) || !Object.hasOwn(formatNames,v.format) ||
        !localPath(s.output) || !sameOutput(v.output,s.output) || !hash(v.sha256) || !count(v.bytes) || v.bytes===0) return null;
    const rows=[['输出文件',v.output],['格式',formatNames[v.format]],['文件字节数',v.bytes]];
    if((id==='pcb.export'||id==='schematic.export') &&
        !exportTransfer(rows,v.transfer,v.bytes,id==='pcb.export'&&v.format==='assembly_step'?32:10))return null;
    if (v.format==='pads_netlist_asc') return id==='pcb.export'?padsExport(v,s,rows):null;
    let note='', tone='good';
    if (id==='file.export') {
      if (!['connections_json','materials_csv'].includes(v.format) || !['project','page'].includes(s.scope) ||
          !localPath(s.path) || s.scope!==v.scope || v.document_id!==(s.document_id??null) ||
          (s.scope==='page' ? !text(s.document_id) : v.document_id!==null) ||
          !text(v.project?.entry) || !hash(v.project.sha256) || v.source_snapshot_rechecked!==true ||
          v.readback_verified!==true || !count(v.selected_pages) || !v.selected_pages || !count(v.omitted_pages) || !obj(v.coverage)) return null;
      const materials=v.format==='materials_csv', field=materials?'component_rows':'groups';
      if (!count(v.coverage[field])) return null;
      rows.push(['源工程入口',v.project.entry],['纳入图页',v.selected_pages],['省略图页',v.omitted_pages],
        [materials?'器件记录数':'图页内连接组',v.coverage[field]],['源快照 SHA-256',v.project.sha256]);
      const coverage=fileCoverage(v,rows);
      if (!coverage) return null;
      if (coverage.warn) tone='warn';
      note=(coverage.warn?'有省略项或待核实内容，请查看覆盖范围。':'')+coverage.note;
    } else {
      const pcb=id==='pcb.export', target=pcb?v.pcb:v.page;
      if (!matching(v.editor?.project_id,s.project_id) || !matching(v.editor.project,s.project) ||
          (s.window_id!=null && v.editor.window_id!==s.window_id) || !matching(target?.id,pcb?s.pcb_id:s.page_id)) return null;
      rows.push(['工程',v.editor.project],[pcb?'PCB 标识':'图页标识',target.id]);
      if (pcb) {
        const checked=pcbFormat(v.format,v.format_check);
        if (!checked || v.readback_verified!==true || v.source_stability?.body_equal!==true ||
            v.source_stability.canonical_header_equal!==true || !count(v.source_stability.body_utf16_units)) return null;
        rows.push(...checked);
        if (['gerber_zip','pick_place_csv','pick_place_xlsx'].includes(v.format) &&
            Object.hasOwn(v.source_stability,'canvas_origin')) {
          const offset=v.source_stability.canvas_origin;
          if (offset===null) rows.push(['画布原点','两次均未取得完整偏移']);
          else {
            if (!obj(offset) || !Number.isFinite(offset.offset_x_mil) || !Number.isFinite(offset.offset_y_mil) ||
                offset.manufacturing_origin_verified!==false) return null;
            rows.push(['画布相对数据原点的偏移','X '+offset.offset_x_mil+' mil · Y '+offset.offset_y_mil+' mil（导出前后一致）']);
          }
          rows.push(['制造原点','未核实。请对照实际导出资料。']);
        }
        if (v.format==='assembly_step') {
          if (!/\.step$/i.test(v.output) || v.bytes>32*1024*1024 || !hash(v.editor.window_id) ||
              v.saved!==false || v.error || v.issue || v.ok===false || v.state!=null) return null;
          rows.push(['导出前后','活动 PCB 源正文及规范化文件头一致']);
          note='实体记录数不能用于统计器件。请在机械 CAD 中另查模型覆盖、装配位置、轴向和碰撞。';
          tone='warn';
        } else if (Object.hasOwn(boardReports,v.format)) {
          if (!v.output.toLowerCase().endsWith('.'+boardReports[v.format]) || !hash(v.editor.window_id) ||
              Object.hasOwn(v.source_stability,'canvas_origin') || v.saved===true || v.error || v.issue || v.ok===false || v.state!=null) return null;
          rows.push(['导出前后','活动 PCB 源正文及规范化文件头一致']);
          note=v.format==='bom_xlsx'?'未核对物料单元格或板上器件覆盖。请逐项确认位号、料号及数量。':
            (v.format==='test_point_csv' ? (v.format_check.header_only?
              '本次清单只有表头，未返回数据行。无法据此判断板上是否设置了测试点。':'数据行数仅统计文件记录。') :
              '未核对测试点单元格。')+
              '未与板上测试点逐项比对，也未核实坐标单位和原点。请按测试设备要求复核。';
          tone='warn';
        } else if (v.format==='pick_place_xlsx') {
          if (!/\.xlsx$/i.test(v.output) || v.bytes>10*1024*1024 || !hash(v.editor.window_id) ||
              v.saved===true || v.error || v.issue || v.ok===false || v.state!=null) return null;
          rows.push(['导出前后','活动 PCB 源正文及规范化文件头一致']);
          note='未核查坐标单元格、坐标原点或器件覆盖。使用前请对照板上器件清单并确认实际单位和原点。';
          tone='warn';
        } else if (v.format==='pick_place_csv') {
          note='仅统计导出表中的记录。未核对板上器件覆盖和坐标原点，使用前请另行复核。';
          tone='warn';
        } else if (v.format==='gerber_zip') {
          if (!v.format_check.recognized_drill_files) {
            tone='warn';
            note='未识别到钻孔文件。';
          }
          note+='金属化及非金属化钻孔覆盖、钻孔坐标格式与孔位、图形几何及层叠完整性均未核查。';
        } else note=v.format==='viewport_png'?'仅导出当前可视区域。请在图像中复核缩放范围和绘图内容。':'已解析文件记录。物料或贴装数据仍需与板上器件清单核对。';
      } else {
        note=drawingExport(v,s,rows);
        if (!note) return null;
        if (v.save_effect.confirmation_required) tone='warn';
      }
    }
    rows.push(['文件 SHA-256',v.sha256]);
    return answer('导出文件已写出并读回',rows,note,tone);
  }

  function failure(id,e,s) {
    if (!text(e.code) || !text(e.message) || ['state','verified','applied','readback_verified','output_sha256','sha256'].some(k=>Object.hasOwn(e,k))) return null;
    const file=projects.includes(id), native=editors.includes(id), exporting=exports.includes(id);
    const r=s.request, output=exporting?s.output:(id==='file.design'?r?.project?.output_dir:r?.output_dir);
    if (e.notSent===true && ['no_host','busy','message_too_large','bridge_unavailable'].includes(e.code))
      return answer('请求未派发',[['返回代码',e.code]],'中控台未将本次操作交给执行工具。','neutral');
    if (e.notSent!==undefined) return null;
    if (native && (!obj(r) || !plan(s.plan_id) || !text(r.project_id) || !text(r.project) || !text(['editor.save','editor.save_pages','project.structure_apply'].includes(id)?r.document_id:id==='pcb.apply'?r.pcb_id:r.page_id))) return null;
    if (file && (!obj(r) || !plan(s.plan_id))) return null;
    if ((file||exporting) && !localPath(output)) return null;
    if (exporting && (id==='file.export' ? !localPath(s.path) || !['materials_csv','connections_json'].includes(s.format) :
        !text(s.project) || !text(s.project_id) || (id==='pcb.export' ?
          !text(s.pcb_id) || !['viewport_png','bom_csv',...Object.keys(boardReports),'pick_place_csv','pick_place_xlsx','gerber_zip','assembly_step','pads_netlist_asc'].includes(s.format) :
          !text(s.page_id) || !(id==='schematic.report'?['html','json']:['png','svg','csv','xlsx','pdf','json']).includes(s.format)))) return null;
    const rows=[['返回代码',e.code]];
    if (native || file) rows.push(['请求计划',s.plan_id]);
    if (file || exporting) rows.push(['请求输出位置',output]);
    if(['pcb.export','schematic.export','schematic.report'].includes(id) && ['transfer_too_large','transfer_unavailable','transfer_mismatch'].includes(e.code)){
      if(s.window_id!=null&&!hash(s.window_id)||['editor','pcb','page','format','output','saved','format_check','transfer','netlist_transfer','save_effect'].some(k=>Object.hasOwn(e,k)))return null;
      if (id==='pcb.export' && Object.hasOwn(boardReports,s.format)) {
        if(!output.toLowerCase().endsWith('.'+boardReports[s.format]))return null;
        rows.push(['请求格式',formatNames[s.format]],['请求 PCB 标识',s.pcb_id]);
      }
      const why={transfer_too_large:'压缩后仍超过桌面 CLI 的回包限额。可在 EDA 中手动导出。',
        transfer_unavailable:'桌面无法压缩这份导出物。可在 EDA 中手动导出。',
        transfer_mismatch:'无法验证压缩数据、原文长度或校验和。请先核对桌面状态。'};
      if(id!=='pcb.export')return answer('原理图文件未发布',rows,why[e.code]+'原生接口可能已保存待处理修改。请先核对编辑器状态。','warn');
      return answer('PCB 导出文件未发布',rows,why[e.code],'warn');
    }
    if(id==='pcb.export' && s.format==='assembly_step' && ['too_large','step_entity_limit','unexpected_format'].includes(e.code)){
      if(!/\.step$/i.test(output)||s.window_id!=null&&!hash(s.window_id)||
         ['editor','pcb','format','output','saved','format_check'].some(k=>Object.hasOwn(e,k)))return null;
      const notes={too_large:'装配 STEP 原文超过 32 MiB。',step_entity_limit:'实体定义或被引用的不同编号超过 50 万个。',
        unexpected_format:'未能核实 STEP 文件结构和实体引用。'};
      return answer('装配 STEP 未发布',rows,notes[e.code],'warn');
    }
    if (id==='pcb.export' && Object.hasOwn(boardReports,s.format)) {
      const ext=boardReports[s.format];
      if (s.window_id!=null&&!hash(s.window_id) ||
          ['editor','pcb','format','output','saved','format_check','transfer'].some(k=>Object.hasOwn(e,k))) return null;
      rows.push(['请求格式',formatNames[s.format]],['请求 PCB 标识',s.pcb_id]);
      if(e.code==='invalid_output') return answer('未完成文件发布',rows,'请指定已有目录中的新 .'+ext+' 文件，使用本机绝对路径。','warn');
      if(!output.toLowerCase().endsWith('.'+ext))return null;
      const why={too_large:'原生文件超过 10 MiB。',no_file:'编辑器未返回非空文件。',
        unexpected_format:ext==='xlsx'?'未能核实 XLSX 包结构或工作表关联。':'未能核实测试点 CSV 的编码或记录结构。',
        export_revision_changed:'导出期间检测到源文档变化。',pcb_changed:'请先重新核对活动 PCB 和标签页。',
        write_failed:'请检查目标目录权限和剩余空间。'};
      if (Object.hasOwn(why,e.code)) return answer(formatNames[s.format]+' 未发布',rows,why[e.code],'warn');
      if (!['verify_failed','output_exists'].includes(e.code))return null;
    }
    if (id==='pcb.export' && s.format==='pick_place_xlsx') {
      if (s.window_id!=null && !hash(s.window_id) || e.code.startsWith('gerber_') ||
          ['editor','pcb','format','output','saved','format_check'].some(k=>Object.hasOwn(e,k))) return null;
      rows.push(['请求格式',formatNames[s.format]],['请求 PCB 标识',s.pcb_id]);
      if (e.code==='invalid_output') return answer('未完成文件发布',rows,'请指定已有目录中的新 .xlsx 文件，使用本机绝对路径。','warn');
      if (!/\.xlsx$/i.test(output)) return null;
      if (e.code==='too_large') return answer('贴片坐标文件未发布',rows,'原生文件超过 10 MiB。','warn');
      if (e.code==='unexpected_format') return answer('贴片坐标文件未发布',rows,'未能核实原生 XLSX 文件结构或内容。','warn');
    }
    if (id==='pcb.export' && s.format==='pads_netlist_asc') {
      if ((s.window_id!=null && !hash(s.window_id)) || (e.code!=='invalid_output' && !/\.asc$/i.test(output))) return null;
      if (['editor','pcb','format','output','saved','captured_at_unix_ms','format_check'].some(k=>Object.hasOwn(e,k))) return null;
      rows.push(['请求工程',s.project],['请求工程标识',s.project_id],['请求 PCB 标识',s.pcb_id]);
      if (s.window_id!=null) rows.push(['请求窗口',s.window_id]);
      if (e.code==='verify_failed') return answer('PADS 文件已发布，读回未通过',rows,'请先在请求位置核对已有文件。','warn');
      if (e.code==='output_exists') return answer('输出位置已存在',rows,'请为 .asc 选择新文件名。','neutral');
      const reasons={
        invalid_output:'请选择已有目录中的新 .asc 文件，使用本机绝对路径。',write_failed:'本机文件发布失败，请检查输出目录权限和剩余空间。',
        no_file:'编辑器未返回 PADS 网表正文。',unexpected_format:'输出字节与 PADS 声明或格式不符。',
        pcb_netlist_format:'原生 PADS 文本格式不受支持或内容不完整。',pads_export_changed:'两次原生读取的声明不一致。',
        pads_export_unavailable:'无法读取或核对编辑器返回的 PADS 文本。',
        pads_export_size:'原生文本、声明数量或文件大小超过导出上限。',too_large:'网表超过导出容量。',
        export_revision_changed:'导出期间活动 PCB 源内容发生变化。',pcb_changed:'读取期间无法持续核对活动 PCB。',
        no_active_pcb:'请求的 PCB 未处于活动状态。',target_mismatch:'无法持续核对指定窗口或工程身份。',
        ambiguous_window:'同名窗口有多个，请指定窗口标识。',no_matching_window:'没有找到请求工程的可见窗口。'
      };
      return Object.hasOwn(reasons,e.code)?answer('PADS 网表未发布',rows,reasons[e.code],'warn'):null;
    }
    if (e.code==='structure_partial' && id==='project.structure_apply' && structureRequest(r)?.adding)
      return answer('新建结果尚未完整核实',rows,'已观察到新对象标识，请先查操作回执和工程目录。名称、归属或活动图纸可能与预期不同，不要再次创建。','warn');
    if (e.code==='page_partial' && id==='project.page_apply' && r.kind==='add_page')
      return answer('新建图页部分完成',rows,'编辑器返回了新页标识，后续步骤未核实。请在该计划的操作记录中查找标识，再核对页名、标签页及工程目录。','warn');
    if(e.code==='page_review_interrupted' && ['editor.review_pages','editor.save_pages'].includes(id))
      return answer('关联页核对未完成',rows,'核对期间没有请求保存。请查看活动文档、标签列表和现场状态。','warn');
    if (e.code==='save_failed' && ['editor.save','editor.save_pages'].includes(id))return answer('编辑器未完成保存',rows,'未请求关闭标签。请先核对活动文档和本步回执。','warn');
    if (e.code==='save_failed' && ['pcb.apply','schematic.apply'].includes(id) && r.save===true)
      return answer(id==='pcb.apply'?'PCB 变更已读回，保存失败':'图页保存失败',rows,
        '请核对当前文档与该计划的操作记录，保留已经发生的改动。','warn');
    if (e.code==='outcome_unknown' && native)
      return answer('写入结果不明确',rows,'请核对当前目标和原计划的操作记录，避免重复写入。','warn');
    if (id==='file.export' && e.code==='page_unavailable')
      return answer('导出文件未发布',rows,'没有可用于本次导出的图页。请核对文档、冲突状态及图页坐标轴。','warn');
    if (id==='file.export' && e.code==='unsafe_csv_identity' && s.format==='materials_csv')
      return answer('物料明细未发布',rows,'无法原样保留图页、组件或源文件标识，请核对原始记录。','warn');
    if (['schematic.export','schematic.report'].includes(id)) {
      const warning='原生接口可能已保存待处理修改。文件校验不能证明宿主保存结果，请先核对编辑器再决定是否重试。';
      if (['save_scope_required','save_scope_changed'].includes(e.code))
        return answer('请重新核对原生保存范围',rows,'先读取目标图页的保存范围，核对关联标签后带入范围标识。','neutral');
      if (e.code==='verify_failed')
        return answer('文件已发布，读回未通过',rows,'请先在请求位置检查文件内容。'+warning,'warn');
      if (e.code==='output_exists')
        return answer('输出位置已存在',rows,'本次未覆盖目标。若导出过程中出现同名文件，请核对编辑器中的修改及保存状态。','warn');
      if (['write_failed','invalid_output'].includes(e.code))
        return answer('未完成文件发布',rows,'检查目标目录、扩展名及权限。若已调用原生导出，请另查宿主的保存状态。','warn');
      if (['cli_failed','cli_timeout','target_mismatch','invalid_reply'].includes(e.code))
        return answer('未取得可核实的导出结果',rows,'未发布本次文件。请核对目标窗口和编辑器状态。若原生调用已开始，保存结果仍待核实。','warn');
      if (['export_context_unavailable','export_unsupported'].includes(e.code))
        return answer('未调用原生导出接口',rows,'请核对当前图页、父原理图和宿主支持的导出接口。','neutral');
      if (['unexpected_format','export_revision_changed','drawing_archive','invalid_netlist',
          'report_too_large','export_failed','no_file','too_large'].includes(e.code))
        return answer('原理图文件未发布',rows,({
          export_revision_changed:'导出时身份、图页清单、源内容或确认范围发生变化。',
          no_file:'未取得可用的原生文件。',too_large:'原生文件超过 10 MiB。',report_too_large:'报告超出大小限制。',
          drawing_archive:'收到压缩包，不能作为单张图纸发布。',export_failed:'原生导出接口未能完成生成。',
          unexpected_format:'文件字节不符合所选格式。',invalid_netlist:'未能核实原生网表记录。'
        })[e.code]+warning,'warn');
    }
    if (e.code==='no_file' && exporting && id!=='file.export')
      return answer('桌面编辑器未生成导出文件',rows,'本次调用未收到可发布的文件。','neutral');
    if (id==='pcb.export' && e.code==='pcb_origin_changed')
      return answer('PCB 导出文件未发布',rows,'画布原点偏移变化或仅一次可读。请核对当前 PCB 和原点。','warn');
    if (id==='pcb.export' && ['unexpected_format','export_revision_changed','gerber_settings_mismatch','gerber_unit_mismatch',
        'gerber_precision_mismatch','gerber_declarations_conflict','gerber_declaration_invalid','gerber_declarations_unknown'].includes(e.code))
      return answer('PCB 导出文件未发布',rows,e.code==='export_revision_changed'?'导出期间检测到源文档变化。':
        '原生文件的内容或格式声明未通过导出检查。','warn');
    if (id==='file.export' && e.code==='source_changed')
      return answer('导出文件未发布',rows,'生成过程中识别到源工程快照变化。','warn');
    if (e.code==='verify_failed' && exporting)
      return answer('文件已发布，读回未通过',rows,'请检查输出文件的实际内容，再决定后续操作。','warn');
    if (e.code==='output_unverified' && file)
      return answer('输出工程未核实',rows,'目录可能已创建或包含部分文件。请先检查请求的输出位置。','warn');
    if (e.code==='output_exists' && (file||exporting))
      return answer('输出位置已存在',rows,'本次发布被拒绝。','neutral');
    if (e.code==='expired_plan' && native)
      return answer('本次执行因计划过期被拒绝',rows,'如需继续，先查看原计划记录并重新核对目标。','neutral');
    return null;
  }

  function element(tag, value, cls) {
    const node=document.createElement(tag);
    if (value!==null) node.textContent=String(value);
    if (cls) node.className=cls;
    return node;
  }
  window.renderOutcome=(root,id,value,submitted,preview)=>{
    if ((!supported.includes(id) && id!=='project.structure_preview') || !obj(submitted) || !obj(value)) return false;
    const card=id==='project.structure_preview'?structurePreview(value,submitted):
      text(value.code) ? failure(id,value,submitted) : id==='project.structure_apply'?structureReceipt(value,submitted,preview):
      id==='parts.create_apply'? window.libraryCreate?.receipt(value,submitted):
      id==='board.import_apply'? window.nativeEco?.receipt(value,submitted):
      id==='board.eco_apply'? window.boardEco?.receipt(value,submitted):
      id==='parts.place_apply'? window.libraryPlace?.receipt(value,submitted):
      id==='parts.link_apply'? window.libraryLink?.receipt(value,submitted):
      id==='editor.review_pages' ? groupReview(value,submitted) : ['editor.navigate','editor.view'].includes(id) ?
      workspace(id,value,submitted) : editors.includes(id) ? desktop(id,value,submitted) :
      projects.includes(id) ? fileProject(id,value,submitted) : exported(id,value,submitted);
    if (!card) return false;
    const section=element('section',null,'outcomespace is-'+card.tone);
    section.append(element('h3',card.title));
    const fields=element('dl',null);
    for (const [label,value] of card.rows) fields.append(element('dt',label),element('dd',value));
    section.append(fields);
    if (card.note) section.append(element('p',card.note));
    root.append(section);
    return true;
  };
})();
