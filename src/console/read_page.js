(() => {
  'use strict';

  // Each entry lists the default view first. A missing view list means the
  // capability has no view argument. DRC has its own batch protocol.
  const queries = {
    'plugin.search':[null,'scope document_id query field exact'],
    'plugin.assess':[null,'scope document_id'],
    'plugin.bom':[null,'scope document_id query'],
    'plugin.nets':[null,'scope document_id query'],
    'plugin.compare':[null,'pcb_id query include_matches'],
    'editor.tabs': [null,'expected_revision'],
    'editor.map':['summary objects canvas','document_id tab_id family layer net query bounds expected_snapshot'],
    'editor.selection':[null,'document_id tab_id previous_ids wait_ms expected_selection'],
    'parts.instance':['summary pins symbol_pins pads numbers attributes','id'],
    'board.compare_netlist':['findings all components terminals changes','board_id pcb_id capture_id net designator expected_snapshot change_category change_status'],
    'parts.compare':['summary specs terminals','left right attributes'],
    'parts.binding':[null,'library_id symbol_id footprint_id sub_parts expected_mapping_sha256 scope'],
    'parts.asset':['summary pins pads','library_id asset_type id sub_part'],
    'parts.assets':[null,'library_id asset_type query properties page page_size'],
    'project.documents': [null, 'kind name id parent_id expected_snapshot'],
    'parts.inspect': ['summary pins pads attributes', 'device_id expected_part sub_part'],
    'schematic.page': ['summary components wires texts pins nets graphics selection no_connect annotations bbox placement net_markers', 'component_id id designator net properties parent_id key marked bounds margin include_revision'],
    'schematic.netlist': ['summary components pins nets bom findings', 'designator net'],
    'schematic.audit': [null, 'issue id net grid'],
    'schematic.index':['summary pages parts pins nets wires markers','schematic_id target_page_id designator component_id pin_number net expected_snapshot'],
    'schematic.interfaces': ['summary pages net_names markers designators aliases parts source source_pins source_properties', 'net id designator unique_id target_page repeated_only'],
    'schematic.substitution': ['summary fields pins terminals contacts units', 'id device_id expected_part sub_part pin_number'],
    'pcb.inspect': ['summary layers outline components pads tracks arcs nets vias copper texts pad_links designators netlist net_objects rules component_bounds drawing', 'id layer net designator component_id expected_snapshot rule_type rule_name include_revision'],
    'pcb.audit': ['summary contacts groups unmatched edge_distances hole_distances', 'id net relation'],
    'pcb.assembly_compare':['items summary','status designator bom_csv bom_xlsx placement_csv placement_xlsx expected_snapshot'],
    'operation.history': [null, 'project_id'],
    'file.inspect': ['documents profile files', 'doc_type document_id'],
    'file.verify': ['differences files', 'manifest_path manifest_sha256 expected_source_sha256'],
    'file.requirements': [null, 'checks expected_source_sha256'],
    'file.records': [null, 'document_id doc_type record_type record_id parent_id history include_large_data'],
    'file.review': ['components pages attributes materials nets duplicates references', 'document_id designator net'],
    'file.connections': ['nets pins segments contacts issues', 'document_id net designator'],
    'file.library': ['devices symbols footprints pins pads attributes models', 'document_id number'],
    'file.board': ['boards layers outlines components nets tracks pads vias mappings issues unknown', 'document_id net layer_id'],
    'file.diff': ['records revisions documents profile files conflicts', 'other_path document_id doc_type record_type expected_source_sha256 expected_other_sha256'],
    'file.compare_library': ['numbers pins pads attributes models issues', 'device_id other_path other_device_id number']
  };
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && v.trim().length > 0;
  const hash = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  const same = (value, observed) => text(value) && value === observed;
  const optional = (value, observed) => value == null || value === observed;
  const snapshot = s => hash(s?.sha256) && text(s.entry);

  // The snapshot binds the original file bytes, paths and filters on the host.
  // Retain the submitted paths locally and verify the evidence for each side.
  function assemblySources(args, source) {
    if(!object(source) || (args!=null && !object(args)))return false;
    return ['bom','placement'].every(key=>{
      const meta=source[key];
      if(!object(meta))return false;
      const xlsx=meta.origin==='user_selected_xlsx', native=meta.origin==='native_active_pcb';
      if(!xlsx && !native && meta.origin!=='user_selected_csv')return false;
      if(xlsx){
        if(meta.format!=='xlsx' || meta.encoding!==null || meta.delimiter!==null)return false;
      } else if(Object.hasOwn(meta,'format') && meta.format!=='csv')return false;
      if(Object.hasOwn(meta,'active_board_capture') && meta.active_board_capture!==native)return false;
      if(args==null)return true;
      const csv=args[key+'_csv'],book=args[key+'_xlsx'];
      if(csv!=null && book!=null || !hash(meta.sha256))return false;
      if(native)return csv==null && book==null;
      const chosen=xlsx?book:csv;
      return text(chosen) && /^(?:[a-z]:[\\/]|\/(?!\/))/i.test(chosen) &&
        chosen.toLowerCase().endsWith(xlsx?'.xlsx':'.csv');
    });
  }

  function fileMatches(id, a, v) {
    // Results identify file contents, but do not echo the absolute input path
    // so keep the submitted paths. A two-project diff also binds both digests.
    if (!text(a.path)) return false;
    if (id === 'file.diff') return text(a.other_path) && snapshot(v.before) && snapshot(v.after);
    if (id === 'file.compare_library') return text(a.other_path) &&
      same(a.device_id, v.before?.device_id) && same(a.other_device_id, v.after?.device_id) &&
      hash(v.before.sha256) && hash(v.after.sha256);
    return snapshot(v.project) && (id !== 'file.records' || v.history === (a.history ?? false));
  }

  function deviceMatches(id, a, v) {
    const placed = id === 'schematic.substitution';
    const device = placed ? v.candidate : v.device;
    if (!same(a.device_id, device?.id)) return false;
    if (placed ? !same(a.id, v.placed?.id) || !text(a.expected_part) : device.source !== 'system') return false;
    if (a.expected_part != null && (!text(a.expected_part) || device.part !== a.expected_part.toUpperCase())) return false;
    return optional(a.sub_part, placed ? device.unit : device.selected_sub_part);
  }

  // Check filters echoed directly on these rows. Preserve other filters
  // verbatim: counts such as summary.parts can describe the whole document.
  function rowMatches(id, a, v, r) {
    if (id === 'schematic.substitution' && v.view === 'units') return typeof r === 'string';
    if (id==='editor.selection') return text(r);
    if (!object(r)) return false;
    if (id==='editor.tabs') return text(r.id) && text(r.tab_id) && ['page','pcb'].includes(r.kind);
    if (id==='pcb.inspect' && v.view==='pad_links') return ['component_id','designator'].every(k=>optional(a[k],r[k])) &&
      (a.id==null || [r.id,r.source_local_id].includes(a.id)) && (a.net==null || [r.native_net,r.source_net].includes(a.net));
    if (id==='pcb.inspect' && v.view==='net_objects') return same(a.net,v.net) && optional(a.id,r.id) &&
      (a.layer==null || [r.native_layer,r.source_layer].includes(a.layer));
    if (id==='pcb.inspect' && v.view==='rules') return ['id','rule_type','rule_name','net'].every(k=>optional(a[k],r[k]));
    if (id==='pcb.inspect' && v.view==='designators' && !optional(a.component_id,r.component_id)) return false;
    if (id === 'project.documents') return ['kind','id','parent_id'].every(k => optional(a[k], r[k])) &&
      (a.name == null || text(a.name) && text(r.name) && r.name.toLowerCase().includes(a.name.toLowerCase()));
    if(id==='schematic.page' && v.view==='annotations')return same(a.parent_id,r.parent_id) && optional(a.key,r.key) && optional(a.id,r.id);
    if(id==='schematic.page' && v.view==='no_connect' && !optional(a.marked,r.no_connect))return false;
    if (id==='schematic.index') return optional(a.target_page_id,v.view==='pages'?r.id:r.page_id) &&
      ['designator','component_id','pin_number','net'].every(k=>optional(a[k],r[k]));
    if (id === 'schematic.page') return ['id','designator','net','component_id'].every(k => optional(a[k], r[k]));
    if (id === 'pcb.inspect') return ['id','designator','net','layer'].every(k => optional(a[k], r[k]));
    if (id==='pcb.assembly_compare') return optional(a.status,r.status) && optional(a.designator,r.designator);
    if (id === 'schematic.netlist') return optional(a.designator, r.designator) &&
      optional(a.net, v.view === 'pins' ? r.pin?.net : r.net);
    if (id === 'schematic.audit') {
      const objects = [r.first, r.second].filter(object);
      return optional(a.issue, r.issue) &&
        (a.id == null || objects.some(o => o.id === a.id || o.kind === 'pin' && o.component_id === a.id)) &&
        (a.net == null || objects.some(o => o.kind === 'wire' && o.net === a.net));
    }
    if (id === 'pcb.audit') return v.view === 'contacts' ?
      optional(a.relation, r.relation) && (a.id == null || [r.first,r.second].includes(a.id)) &&
        (a.net == null || [r.first_net,r.second_net].includes(a.net)) :
      optional(a.id, r.id) && optional(a.net, r.net);
    return true;
  }

  function assetMatches(a,v) {
    return same(a.library_id,v.library_id) && same(a.asset_type,v.asset_type) &&
      ['project','system'].includes(v.role) && ['device','symbol','footprint','model'].includes(a.asset_type);
  }

  function nextAssetPage(a,v) {
    const page=a.page??1,size=a.page_size??10,e=v.editor;
    if (!Object.keys(a).every(k=>['project','project_id','window_id','library_id','asset_type','query','properties','page','page_size'].includes(k))
        || !assetMatches(a,v) ||
        !(v.search_mode==='keyword' && text(a.query) && a.properties==null ||
          v.search_mode==='properties' && a.query==null && v.role==='system' && a.asset_type==='device' &&
          object(a.properties) && Object.values(a.properties).some(text)) || !same(a.project,e?.project) || !same(a.project_id,e?.project_id) ||
        !hash(e?.window_id) || !optional(a.window_id,e.window_id) || v.may_have_more!==true || v.page!==page ||
        !Number.isInteger(page) || page<1 || page>=0xffffffff || !Number.isInteger(size) || size<1 || size>50 ||
        v.page_size!==size || !Array.isArray(v.items) || v.items.length!==size || !v.items.every(r=>text(r?.id))) return null;
    return {...a,window_id:e.window_id,page:page+1};
  }

  // Live results are scoped by the connection and the actual request. An
  // earlier, optional directory lookup cannot prove what is active now.
  function pluginReadMatches(id, args, result) {
    const docs=result?.documents;
    if (!text(result?.session_id) || !optional(args.session_id,result.session_id) ||
        !text(result.project?.id) || !Array.isArray(docs) ||
        docs.some(d=>!text(d?.id) || !['schematic','pcb'].includes(d.kind))) return false;
    const ids=new Map(docs.map(d=>[d.id,d.kind]));
    if (ids.size!==docs.length) return false;
    if (id==='plugin.documents') return result.active_document_id==null || ids.has(result.active_document_id);
    if (!docs.length || !hash(result.revision) || !optional(args.revision,result.revision) ||
        args.offset>0 && !args.revision || id!=='plugin.overview' && !Array.isArray(result.items)) return false;
    if (id==='plugin.compare') {
      const boards=docs.filter(d=>d.kind==='pcb');
      return result.scope==='project' && docs.length>1 && boards.length===1 && optional(args.pcb_id,boards[0].id) &&
        result.items.every(row=>['schematic','pcb'].every(kind=>Array.isArray(row?.[kind]) &&
          row[kind].every(ref=>ids.get(ref?.document_id)===kind)));
    }
    const scope=args.document_id==null ? (args.scope??'active') : 'document';
    return result.scope===scope && ['active','document','project'].includes(scope) &&
      (scope!=='document' || args.scope==null && same(args.document_id,docs[0].id)) &&
      (scope==='project' || docs.length===1) &&
      (id==='plugin.overview' || result.items.every(row=>ids.has(row?.document_id)));
  }

  function boundReadPage(id, args, result) {
    if (id==='review.drc_compare') return globalThis.drcArchive?.next(result,args)??null;
    if (typeof id !== 'string' || !Object.hasOwn(queries, id) || !object(args) || !object(result) ||
        result.issue != null || result.error != null || result.code != null || result.ok === false) return null;
    if (id==='parts.assets') return nextAssetPage(args,result);
    const offset = args.offset === undefined ? 0 : args.offset;
    const limit = args.limit === undefined ? 20 : args.limit;
    const {total, items, next_offset:next} = result;
    if (!Number.isInteger(offset) || offset < 0 || offset > 0xffffffff || offset !== result.offset ||
        !Number.isInteger(limit) || limit < 1 || limit > 100 || !Array.isArray(items) ||
        items.length !== limit || !Number.isSafeInteger(total) || next !== offset + limit ||
        next > 0xffffffff || next >= total) return null;

    const [views, filters] = queries[id];
    const file = id.startsWith('file.'), local = id === 'operation.history';
    const page = id.startsWith('schematic.') || id==='parts.instance', pcb = id.startsWith('pcb.');
    const docKey = page ? 'page_id' : pcb ? 'pcb_id' : null;
    const keys = ['limit', 'offset', ...filters.split(' ')];
    if (id.startsWith('plugin.')) keys.push('session_id','revision');
    else if (file) keys.push('path');
    else if (!local) keys.push('project', 'project_id','window_id');
    if (docKey) keys.push(docKey);
    if (views) {
      keys.push('view');
      const choices = views.split(' ');
      const view = args.view === undefined ? choices[0] : args.view;
      if (!choices.includes(view) || result.view !== view || view === 'summary') return null;
    } else if (Object.hasOwn(result, 'view')) return null;
    if (!Object.keys(args).every(k => keys.includes(k)) || !items.every(r => rowMatches(id,args,result,r))) return null;

    const following = { ...args, offset:next };
    if (id.startsWith('plugin.')) return pluginReadMatches(id,args,result)
      ? {...following,session_id:result.session_id,revision:result.revision} : null;
    if (id==='file.verify') {
      if (!text(args.path) || !text(args.manifest_path) || !hash(args.manifest_sha256) ||
          args.manifest_sha256!==result.manifest_sha256 || !hash(result.actual_sha256) ||
          !optional(args.expected_source_sha256,result.actual_sha256)) return null;
      return {...following,expected_source_sha256:result.actual_sha256};
    }
    if (id==='file.requirements') {
      if (!fileMatches(id,args,result) || !optional(args.expected_source_sha256,result.project.sha256) ||
          !Array.isArray(args.checks) || args.checks.length!==total || !items.every((r,i)=>{
            const c=args.checks[i+offset], actual=r.check;
            return r.index===i+offset && object(c) && object(actual) && c.kind===actual.kind &&
              Object.keys(c).every(k=>Object.hasOwn(actual,k) && c[k]===actual[k]) &&
              Object.keys(actual).every(k=>Object.hasOwn(c,k) || k==='unconnected' && actual[k]===false);
          })) return null;
      return {...following,expected_source_sha256:result.project.sha256};
    }
    if (id==='file.diff') {
      if(!fileMatches(id,args,result)||!optional(args.expected_source_sha256,result.before.sha256)||
         !optional(args.expected_other_sha256,result.after.sha256))return null;
      return {...following,expected_source_sha256:result.before.sha256,expected_other_sha256:result.after.sha256};
    }
    if (file) return fileMatches(id, args, result) ? following : null;
    if (local) return same(args.project_id, result.project_id) && typeof result.incomplete === 'boolean' ? following : null;
    const editor = result.editor;
    if (!same(args.project, editor?.project) || !text(editor.project_id) || !optional(args.project_id, editor.project_id)) return null;
    following.project_id = editor.project_id;
    if (!optional(args.window_id,editor.window_id)) return null;
    if (editor.window_id!=null) {
      if (!hash(editor.window_id)) return null;
      following.window_id=editor.window_id;
    }
    if (id==='editor.tabs') {
      if (!hash(result.revision) || !optional(args.expected_revision,result.revision)) return null;
      following.expected_revision=result.revision;
    }
    if (id==='board.compare_netlist') {
      if (!same(args.board_id,result.board_id)||!same(args.pcb_id,result.pcb_id)||!same(args.capture_id,result.capture_id)||
          !hash(result.snapshot_id)||!optional(args.expected_snapshot,result.snapshot_id)||
          result.simultaneous!==false || result.electrical_verified!==false)return null;
      if (result.view==='changes' && (result.change_scope?.applied!==false || result.change_scope.executable!==false ||
          !items.every(r=>['candidate','ambiguous','unknown'].includes(r.category) &&
            optional(args.change_category,r.category) && optional(args.change_status,r.status)))) return null;
      if ((args.change_category!=null || args.change_status!=null) && result.view!=='changes' ||
          (args.change_status??null)!==(result.change_status??null))return null;
      following.expected_snapshot=result.snapshot_id;
    }
    if (id==='parts.binding') {
      const u=result.sub_parts;
      if (result.scope!==(args.scope??'project_assets') || !['project_assets','project_geometry'].includes(result.scope) ||
          result.association_verified!==false || result.observation_count!==(result.scope==='project_geometry'?2:1) ||
          result.scope==='project_geometry' && args.library_id!=='project' ||
          !same(args.project_id,editor.project_id) || !hash(editor.window_id) || result.source!=='project' ||
          !['library_id','symbol_id','footprint_id'].every(k=>same(args[k],result[k])) ||
          !Array.isArray(u) || !u.every(text) || u.length>32 || new Set(u).size!==u.length ||
          (args.sub_parts==null?u.length>1:!Array.isArray(args.sub_parts) || args.sub_parts.length!==u.length || !u.every(n=>args.sub_parts.includes(n))) ||
          !hash(result.mapping_sha256) || !optional(args.expected_mapping_sha256,result.mapping_sha256)) return null;
      following.expected_mapping_sha256=result.mapping_sha256;
    }
    if (id==='parts.compare') {
      if (result.source!=='system' || !['left','right'].every(k=>same(args[k]?.device_id,result[k]?.device_id) &&
          text(args[k].expected_part) && result[k].part===args[k].expected_part.toUpperCase() &&
          optional(args[k].sub_part,result[k].selected_sub_part)) ||
          JSON.stringify(args.attributes??[])!==JSON.stringify(result.attributes)) return null;
    }
    if (id==='editor.map') {
      if (result.view!=='objects' || result.source_stable!==true || !hash(result.snapshot_id) ||
          !optional(args.expected_snapshot,result.snapshot_id) || !same(args.document_id,result.document?.id) ||
          !text(result.document.tab_id) || !optional(args.tab_id,result.document.tab_id) ||
          !['query','family','bounds','layer','net'].every(k=>JSON.stringify(args[k]??null)===JSON.stringify(result.filters?.[k]??null))) return null;
      following.expected_snapshot=result.snapshot_id;following.tab_id=result.document.tab_id;
    }
    if (id==='editor.selection') {
      if (!hash(result.selection_id) || !optional(args.expected_selection,result.selection_id) ||
          !text(result.document?.id) || !text(result.document.tab_id) ||
          !optional(args.document_id,result.document.id) || !optional(args.tab_id,result.document.tab_id)) return null;
      following.tab_id=result.document.tab_id;following.document_id=result.document.id;
      following.expected_selection=result.selection_id;following.wait_ms=0;
      delete following.previous_ids;
    }
    if (id==='parts.instance' && !same(args.id,result.instance?.id)) return null;
    if (id==='parts.asset' && (!same(args.project_id,editor.project_id) || !assetMatches(args,result) ||
        !same(args.id,result.asset?.id) || !optional(args.sub_part,result.asset?.selected_sub_part))) return null;
    if (id==='schematic.index' && (!same(args.schematic_id,result.schematic?.id) ||
        !same(args.schematic_id,result.page?.schematic_id) || !text(args.page_id) || !text(args.project_id) ||
        !hash(editor.window_id) || result.scope?.electrical_connectivity_verified!==false)) return null;
    if (id==='pcb.assembly_compare' && (!text(args.pcb_id)||!text(args.project_id)||!hash(editor.window_id)||
        result.summary?.manufacturing_verified!==false||
        !assemblySources(args,result.source)))return null;
    if (id==='project.documents' || id==='schematic.index' || id==='pcb.assembly_compare' ||
        id==='pcb.inspect' && ['pad_links','netlist','net_objects','rules','component_bounds'].includes(result.view)) {
      if (!hash(result.snapshot_id) || !optional(args.expected_snapshot,result.snapshot_id)) return null;
      following.expected_snapshot=result.snapshot_id;
    }
    if (id==='schematic.page'||id==='pcb.inspect') {
      if((args.include_revision!=null && typeof args.include_revision!=='boolean') ||
          args.include_revision===true && !hash(result.revision))return null;
    }
    if (docKey) {
      const observed = (page ? result.page : result.pcb)?.id;
      if (!text(observed) || !optional(args[docKey], observed)) return null;
      following[docKey] = observed;
    }
    if (['schematic.substitution','schematic.interfaces'].includes(id) && (!text(args.page_id) || !text(args.project_id))) return null;
    if (id === 'schematic.interfaces' && !same(result.schematic?.id, result.page.schematic_id)) return null;
    if ((id === 'parts.inspect' || id === 'schematic.substitution') && !deviceMatches(id, args, result)) return null;
    if (id === 'pcb.inspect' && result.view === 'pads' &&
        ((args.component_id ?? null) !== (result.component_id ?? null) ||
         result.scope !== (args.component_id == null ? 'native_all_pads' : 'component_pads'))) return null;
    if (id === 'schematic.audit' && (result.units?.xy !== '10 mil' || result.units.grid !== (args.grid ?? null))) return null;
    return following;
  }

  if (typeof window === 'undefined') module.exports = { boundReadPage, assemblySources };
  else Object.assign(window,{boundReadPage,assemblySources,pluginReadMatches});
})();
