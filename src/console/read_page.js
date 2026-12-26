(() => {
  'use strict';

  // Each entry lists the default view first. A missing view list means the
  // capability has no view argument. DRC has its own batch protocol.
  const queries = {
    'project.documents': [null, 'kind name id parent_id'],
    'parts.inspect': ['summary pins pads attributes', 'device_id expected_part sub_part'],
    'schematic.page': ['summary components wires texts pins nets graphics selection', 'component_id id designator net properties'],
    'schematic.netlist': ['summary components pins nets bom findings', 'designator net'],
    'schematic.audit': [null, 'issue id net grid'],
    'schematic.interfaces': ['summary pages net_names markers designators aliases parts source source_pins source_properties', 'net id designator unique_id target_page repeated_only'],
    'schematic.substitution': ['summary fields pins terminals contacts units', 'id device_id expected_part sub_part pin_number'],
    'pcb.inspect': ['summary layers outline components pads tracks arcs nets vias copper texts', 'id layer net designator component_id'],
    'pcb.audit': ['summary contacts groups unmatched edge_distances hole_distances', 'id net relation'],
    'operation.history': [null, 'project_id'],
    'file.inspect': ['documents profile files', 'doc_type document_id'],
    'file.records': [null, 'document_id doc_type record_type record_id parent_id history include_large_data'],
    'file.review': ['components pages attributes materials nets duplicates references', 'document_id designator net'],
    'file.connections': ['nets pins segments contacts issues', 'document_id net designator'],
    'file.library': ['devices symbols footprints pins pads attributes models', 'document_id number'],
    'file.board': ['boards layers outlines components nets tracks pads vias mappings issues unknown', 'document_id net layer_id'],
    'file.diff': ['records documents profile files conflicts', 'other_path document_id doc_type record_type'],
    'file.compare_library': ['numbers pins pads attributes models issues', 'device_id other_path other_device_id number']
  };
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const text = v => typeof v === 'string' && v.trim().length > 0;
  const hash = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  const same = (value, observed) => text(value) && value === observed;
  const optional = (value, observed) => value == null || value === observed;
  const snapshot = s => hash(s?.sha256) && text(s.entry);

  function fileMatches(id, a, v) {
    // Results identify file contents, but do not echo the absolute input path
    // or accept a required revision on the next call. Reuse the submitted paths.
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
    if (!object(r)) return false;
    if (id === 'project.documents') return ['kind','id','parent_id'].every(k => optional(a[k], r[k])) &&
      (a.name == null || text(a.name) && text(r.name) && r.name.toLowerCase().includes(a.name.toLowerCase()));
    if (id === 'schematic.page') return ['id','designator','net','component_id'].every(k => optional(a[k], r[k]));
    if (id === 'pcb.inspect') return ['id','designator','net','layer'].every(k => optional(a[k], r[k]));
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

  function boundReadPage(id, args, result) {
    if (typeof id !== 'string' || !Object.hasOwn(queries, id) || !object(args) || !object(result) ||
        result.issue != null || result.error != null || result.code != null || result.ok === false) return null;
    const offset = args.offset === undefined ? 0 : args.offset;
    const limit = args.limit === undefined ? 20 : args.limit;
    const {total, items, next_offset:next} = result;
    if (!Number.isInteger(offset) || offset < 0 || offset > 0xffffffff || offset !== result.offset ||
        !Number.isInteger(limit) || limit < 1 || limit > 100 || !Array.isArray(items) ||
        items.length !== limit || !Number.isSafeInteger(total) || next !== offset + limit ||
        next > 0xffffffff || next >= total) return null;

    const [views, filters] = queries[id];
    const file = id.startsWith('file.'), local = id === 'operation.history';
    const page = id.startsWith('schematic.'), pcb = id.startsWith('pcb.');
    const docKey = page ? 'page_id' : pcb ? 'pcb_id' : null;
    const keys = ['limit', 'offset', ...filters.split(' ')];
    if (file) keys.push('path');
    else if (!local) keys.push('project', 'project_id');
    if (docKey) keys.push(docKey);
    if (views) {
      keys.push('view');
      const choices = views.split(' ');
      const view = args.view === undefined ? choices[0] : args.view;
      if (!choices.includes(view) || result.view !== view || view === 'summary') return null;
    } else if (Object.hasOwn(result, 'view')) return null;
    if (!Object.keys(args).every(k => keys.includes(k)) || !items.every(r => rowMatches(id,args,result,r))) return null;

    const following = { ...args, offset:next };
    if (file) return fileMatches(id, args, result) ? following : null;
    if (local) return same(args.project_id, result.project_id) && typeof result.incomplete === 'boolean' ? following : null;
    const editor = result.editor;
    if (!same(args.project, editor?.project) || !text(editor.project_id) || !optional(args.project_id, editor.project_id)) return null;
    following.project_id = editor.project_id;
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

  if (typeof window === 'undefined') module.exports = { boundReadPage };
  else window.boundReadPage = boundReadPage;
})();
