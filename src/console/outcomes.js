(() => {
  'use strict';
  const editors = ['project.page_apply', 'schematic.apply', 'pcb.apply'];
  const projects = ['file.create', 'file.design', 'file.apply', 'file.wiring', 'file.board_apply'];
  const exports = ['file.export', 'schematic.export', 'pcb.export'];
  const supported = [...editors, ...projects, ...exports];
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
    png:'原理图 PNG', svg:'原理图 SVG', csv:'原生物料 CSV', json:'原生网表 JSON',
    viewport_png:'PCB 可视区域 PNG', bom_csv:'PCB 原生物料 CSV', pick_place_csv:'贴装坐标 CSV',
    gerber_zip:'Gerber ZIP', materials_csv:'器件明细 CSV', connections_json:'图页接线证据 JSON'
  };

  function desktop(id, v, submitted) {
    const r = submitted.request;
    const pcb = id === 'pcb.apply', field = pcb ? 'pcb_id' : 'page_id';
    if (!plan(submitted.plan_id) || v.plan_id !== submitted.plan_id || !obj(r) ||
        !text(r.project) || !text(r.project_id) || !matching(v[field],r[field]) ||
        v.state !== 'verified' || v.verified !== true || !hash(v.before_revision)) return null;
    const rows = [['工程',r.project], [pcb ? 'PCB 标识' : '原图页标识',v[field]]];
    if (id === 'project.page_apply') {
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
    const known=pcb ? ['add_outline_rect','add_text','add_npth_pad','move_component','add_track','add_via','add_pour_rect','remove'] :
      r.change?.kind==='drawing' ? ['add_wire','rename_wire','remove_wire','add_net_port','remove_net_port','add_rectangle','add_circle','add_polygon','remove_rectangle','remove_circle','remove_polygon'] :
        ['add_text','replace_text','remove_text','add_part','replace_part','update_part','remove_part','save_document'];
    if (!known.includes(op) || !matching(v.operation,op) || typeof v.saved !== 'boolean' || v.saved !== (r.save ?? false)) return null;
    const saveOnly = op === 'save_document' && !pcb;
    if (!saveOnly && !text(v.primitive_id)) return null;
    if (pcb) {
      const d = v.source_delta;
      const init = op === 'add_npth_pad' || (['add_track','add_via'].includes(op) && r.change.net === '');
      const clear = op === 'remove' && ['npth_pad','copper_line','through_via'].includes(r.change.primitive);
      if (v.accepted !== true || v.applied !== true || v.phase !== 'complete' || !obj(d) ||
          Object.keys(d).length !== 3 || [d.initialized_unassigned_net,d.removed_unused_unassigned_net,d.sequential_tickets].some(x=>typeof x !== 'boolean') ||
          (d.initialized_unassigned_net && !init) || (d.removed_unused_unassigned_net && !clear) ||
          ((d.initialized_unassigned_net || d.removed_unused_unassigned_net) && !d.sequential_tickets)) return null;
      rows.push(['文档差异','已核对目标及其他源记录']);
      if (d.initialized_unassigned_net) rows.push(['空网记录','新增默认网络及规则选择器']);
      if (d.removed_unused_unassigned_net) rows.push(['空网记录','移除未使用的默认网络及规则选择器']);
    } else {
      if (!hash(v.after_revision) || v.phase !== (v.saved ? 'after_save' : 'readback') ||
          (saveOnly && (!v.saved || v.after_revision !== v.before_revision))) return null;
      rows.push(['读回修订 SHA-256',v.after_revision]);
    }
    if (op==='replace_part') {
      if (!matching(v.previous_primitive_id,r.change.id) || v.source_accepted!==true || !v.saved) return null;
      rows.push(['原器件原语',v.previous_primitive_id]);
    } else {
      const oldId=r.change.kind==='drawing'?r.change.edit?.id:r.change.id;
      if (oldId!==undefined && !matching(v.primitive_id,oldId)) return null;
    }
    if (text(v.primitive_id)) rows.push(['原语标识',v.primitive_id]);
    rows.push(['计划标识',v.plan_id]);
    return answer(saveOnly ? '图页保存已核实' : (v.saved ? '编辑已核实并保存' : '编辑已核实，尚未保存'), rows,
      op==='replace_part' ? '源接口已接受换件。请核对器件属性、网表及对应的 PCB。' :
      v.saved ? '已从当前文档读回。' : '变更已在当前文档中读回，本次请求未保存文档。');
  }

  function fileProject(id,v,s) {
    const r=s.request, design=id==='file.design', creating=design || id==='file.create';
    const project=design ? r?.project : r;
    if (!obj(r) || !obj(project) || !plan(s.plan_id) || v.plan_id!==s.plan_id ||
        !localPath(project.output_dir) || !matching(v.output_dir,project.output_dir) || v.applied!==true || v.verified!==true ||
        !hash(v.output_sha256) || !text(v.entry) || !/^[^/\\]+\.eprj3$/i.test(v.entry)) return null;
    const rows=[['输出目录',v.output_dir],['工程入口',v.entry]];
    if (creating) {
      if (!Array.isArray(project.pages) || !Array.isArray(v.pages) || !v.pages.length ||
          v.pages.length!==project.pages.length || !v.pages.every((p,i)=>obj(p) && text(p.document_id) &&
            matching(p.title,project.pages[i]?.title)) || !text(v.board_id) || !text(v.schematic_id)) return null;
      rows.push(['图页数',v.pages.length]);
      if (design) {
        if (!text(v.component_id) || !text(v.device_id) || !text(v.footprint_id) || !text(v.symbol_id) ||
            !v.pages.some(p=>p.document_id===v.document_id && p.title===r.page) ||
            !Array.isArray(v.terminals) || !Array.isArray(r.terminals) || !v.terminals.length ||
            v.terminals.length!==r.terminals.length) return null;
        rows.push(['器件标识',v.device_id],['实例标识',v.component_id],['端子数',v.terminals.length]);
      }
    } else {
      const c=v.change;
      if (!localPath(r.path) || !text(r.document_id) || !hash(v.source_sha256) || !obj(c)) return null;
      if (id==='file.wiring') {
        if (!obj(r.change) || !text(c.wire_id) || !count(c.appended_records) || c.appended_records===0 ||
            !obj(v.connections?.before) || !obj(v.connections?.after)) return null;
        const k=r.change.kind;
        if (k==='add_wire' ? (c.old_net!==null || !matching(c.new_net,r.change.net)) :
          (!['rename_wire','remove_wire'].includes(k) || !matching(c.wire_id,r.change.wire_id) ||
           !matching(c.old_net,r.change.old_net) || (k==='remove_wire' ? c.new_net!==null : !matching(c.new_net,r.change.new_net)))) return null;
        rows.push(['导线标识',c.wire_id],['追加源记录',c.appended_records]);
        if (text(c.old_net)) rows.push(['原网名',c.old_net]);
        if (text(c.new_net)) rows.push(['新网名',c.new_net]);
      } else {
        if (!text(c.file) || !count(c.old_ticket) || !count(c.new_ticket) || c.new_ticket<=c.old_ticket) return null;
        if (id==='file.board_apply') {
          if (!matching(c.document_id,r.document_id) || !matching(c.record_id,r.record_id) ||
              !matching(c.kind,r.change?.kind) || !obj(c.before) || !obj(c.after) || v.units!=='mil') return null;
          const defs={
            line_width:[['线宽（mil）','width','old_width_mil','new_width_mil']],
            via_size:[['过孔外径（mil）','viaDiameter','old_diameter_mil','new_diameter_mil'],
                      ['孔径（mil）','holeDiameter','old_hole_mil','new_hole_mil']],
            silk_text:[['丝印文字','text','old_text','new_text']]
          };
          if (!Object.hasOwn(defs,c.kind)) return null;
          const modified=defs[c.kind].filter(([,key])=>Object.hasOwn(c.after,key));
          if (!modified.length || Object.keys(c.after).length!==modified.length || Object.keys(c.before).length!==modified.length) return null;
          rows.push(['板级原语',c.record_id]);
          for (const [label,key,oldField,newField] of defs[c.kind]) {
            const a=r.change[oldField],b=r.change[newField];
            if (c.kind==='silk_text' ? (!text(a)||!text(b)) : (!Number.isFinite(a)||!Number.isFinite(b))) return null;
            if (a===b && !Object.hasOwn(c.after,key)) continue;
            if (a===b || c.before[key]!==a || c.after[key]!==b) return null;
            rows.push([label,a+' → '+b]);
          }
        } else {
          if (!text(r.record_id) || typeof r.old_value!=='string' || typeof r.new_value!=='string' ||
              c.before!==r.old_value || c.after!==r.new_value) return null;
          rows.push(['请求记录标识',r.record_id]);
        }
        rows.push(['变更文件',c.file],['修订票号',c.old_ticket+' → '+c.new_ticket]);
      }
      rows.push(['源快照 SHA-256',v.source_sha256]);
    }
    rows.push(['输出快照 SHA-256',v.output_sha256]);
    return answer(creating ? '新工程已创建并读回' : '工程副本已写出并读回',rows,
      id==='file.board_apply' ? '仅核对目标板级记录。电气连接、铜皮重算及制造规则需另行检查。' :
      id==='file.wiring' ? '接线核对限于所选图页的端点与局部几何。' : '验证来自输出目录中的工程文件。');
  }

  function pcbFormat(format, c) {
    if (!obj(c)) return null;
    if (format==='viewport_png' && c.chunk_crcs_verified===true && c.scanline_filters_verified===true &&
        count(c.width_px) && c.width_px>0 && count(c.height_px) && c.height_px>0)
      return [['当前视口',c.width_px+' × '+c.height_px+' 像素']];
    if (['bom_csv','pick_place_csv'].includes(format)) {
      const placement=format==='pick_place_csv';
      if (c.all_records_parsed!==true || !count(c.data_rows) || !text(c.encoding) ||
          c.check!==(placement?'placement_headers_and_numeric_coordinates':'bom_headers_and_record_widths')) return null;
      const rows=[['数据行',c.data_rows],['编码',c.encoding]];
      if (placement) {
        const labels={file_confirms_mm:'文件确认毫米',partial_file_labels_plus_api_request:'部分坐标有毫米标记，其余依据导出请求',
          api_request_only:'请求单位为毫米，文件中缺少单位证据'};
        if (c.coordinate_unit_requested!=='mm' || !Object.hasOwn(labels,c.coordinate_units_evidence)) return null;
        rows.push(['坐标单位',labels[c.coordinate_units_evidence]]);
      }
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

  function exported(id,v,s) {
    if (!matching(v.format,s.format) || !Object.hasOwn(formatNames,v.format) ||
        !localPath(s.output) || !sameOutput(v.output,s.output) || !hash(v.sha256) || !count(v.bytes) || v.bytes===0) return null;
    const rows=[['输出文件',v.output],['格式',formatNames[v.format]],['文件字节数',v.bytes]];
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
          !matching(target?.id,pcb?s.pcb_id:s.page_id)) return null;
      rows.push(['工程',v.editor.project],[pcb?'PCB 标识':'图页标识',target.id]);
      if (pcb) {
        const checked=pcbFormat(v.format,v.format_check);
        if (!checked || v.readback_verified!==true || v.source_stability?.body_equal!==true ||
            v.source_stability.canonical_header_equal!==true || !count(v.source_stability.body_utf16_units)) return null;
        rows.push(...checked);
        if (v.format==='gerber_zip') {
          if (!v.format_check.recognized_drill_files) {
            tone='warn';
            note='未识别到钻孔文件。';
          }
          note+='金属化及非金属化钻孔覆盖、钻孔坐标格式与孔位、图形几何及层叠完整性均未核查。';
        } else note=v.format==='viewport_png'?'仅导出当前可视区域。请在图像中复核缩放范围和绘图内容。':'已解析文件记录。物料或贴装数据仍需与板上器件清单核对。';
      } else {
        if (!['png','svg','csv','json'].includes(v.format) || v.verified!==true) return null;
        note=['csv','json'].includes(v.format)?'原生物料表或网表可能包含同一原理图的其他图页，请核对导出范围。':'文件已通过基本格式检查及磁盘读回，请核对图面范围。';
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
    if (native && (!obj(r) || !plan(s.plan_id) || !text(r.project_id) || !text(r.project) || !text(id==='pcb.apply'?r.pcb_id:r.page_id))) return null;
    if (file && (!obj(r) || !plan(s.plan_id))) return null;
    if ((file||exporting) && !localPath(output)) return null;
    if (exporting && (id==='file.export' ? !localPath(s.path) || !['materials_csv','connections_json'].includes(s.format) :
        !text(s.project) || !text(s.project_id) || (id==='pcb.export' ?
          !text(s.pcb_id) || !['viewport_png','bom_csv','pick_place_csv','gerber_zip'].includes(s.format) :
          !text(s.page_id) || !['png','svg','csv','json'].includes(s.format)))) return null;
    const rows=[['返回代码',e.code]];
    if (native || file) rows.push(['请求计划',s.plan_id]);
    if (file || exporting) rows.push(['请求输出位置',output]);
    if (e.code==='page_partial' && id==='project.page_apply' && r.kind==='add_page')
      return answer('新建图页部分完成',rows,'编辑器返回了新页标识，后续步骤未核实。请在该计划的操作记录中查找标识，再核对页名、标签页及工程目录。','warn');
    if (e.code==='save_failed' && ['pcb.apply','schematic.apply'].includes(id) && r.save===true)
      return answer(id==='pcb.apply'?'PCB 变更已读回，保存失败':'图页保存失败',rows,
        '请核对当前文档与该计划的操作记录，保留已经发生的改动。','warn');
    if (e.code==='outcome_unknown' && native)
      return answer('写入结果不明确',rows,'请核对当前目标和原计划的操作记录，避免重复写入。','warn');
    if (id==='file.export' && e.code==='page_unavailable')
      return answer('导出文件未发布',rows,'没有可用于本次导出的图页。请核对文档、冲突状态及图页坐标轴。','warn');
    if (id==='file.export' && e.code==='unsafe_csv_identity' && s.format==='materials_csv')
      return answer('物料明细未发布',rows,'无法原样保留图页、组件或源文件标识，请核对原始记录。','warn');
    if (e.code==='no_file' && exporting && id!=='file.export')
      return answer('桌面编辑器未生成导出文件',rows,'本次调用未收到可发布的文件。','neutral');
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
  window.renderOutcome=(root,id,value,submitted)=>{
    if (!supported.includes(id) || !obj(submitted) || !obj(value)) return false;
    const card=text(value.code) ? failure(id,value,submitted) : editors.includes(id) ? desktop(id,value,submitted) :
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
