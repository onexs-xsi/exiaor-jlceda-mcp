return readPage(async () => {
    const text = v => typeof v === "string" && v.trim() ? v : null;
    const number = v => Number.isFinite(v) ? v : null;
    const cmp = (a,b) => a < b ? -1 : a > b ? 1 : 0;
    const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
    const group = (rows, key) => {
        const groups = new Map();
        for (const row of rows) {
            const k = row[key];
            if (k == null) continue;
            if (!groups.has(k)) groups.set(k,[]);
            groups.get(k).push(row);
        }
        return groups;
    };
    const stillHere = async () => {
        const doc = await active();
        return doc?.uuid === page.uuid && doc.parentProjectUuid === uuid &&
            doc.tabId === current.tabId && doc.documentType === 1;
    };
    const directory = async () => {
        const [parents,pages] = await Promise.all([
            eda.dmt_Schematic.getAllSchematicsInfo(), eda.dmt_Schematic.getAllSchematicPagesInfo()
        ]);
        if (!Array.isArray(parents) || !Array.isArray(pages) ||
            page.parentSchematicUuid !== query.schematic_id ||
            parents.some(s => s?.parentProjectUuid !== uuid) ||
            pages.some(p => !text(p?.uuid) || !text(p.parentSchematicUuid) ||
                p.parentProjectUuid != null && p.parentProjectUuid !== uuid)) return null;
        const matches = parents.filter(s => s.uuid === query.schematic_id);
        const s = matches[0];
        if (matches.length !== 1 || !text(s.name) ||
            parents.filter(p => p.name === s.name).length !== 1) return null;
        const ids = group(pages,"uuid");
        const siblings = pages.filter(p => p.parentSchematicUuid === s.uuid)
            .map((p,i) => ({id:p.uuid,name:text(p.name),page_number:i+1}));
        if (siblings.some(p => ids.get(p.id).length !== 1) ||
            !siblings.some(p => p.id === page.uuid && p.name === page.name)) return null;
        return {schematic:{id:s.uuid,name:s.name},siblings};
    };
    const initial = await directory();
    if (!initial) return {issue:"tree_changed"};
    const {schematic,siblings} = initial;
    const requested = p => query.target_page_id == null || query.target_page_id === p.id;
    if (!siblings.some(requested)) return {issue:"page_missing"};
    const names = group(siblings,"name");
    const unique = p => p.name && names.get(p.name).length === 1;
    const selected = siblings.filter(p => requested(p) && unique(p));
    if (selected.length > 256 || siblings.length > 4096) return {issue:"index_size"};
    const address = p => ({projectId:uuid,schematicName:schematic.name,pageName:p.name});
    const region = {minX:-1000000,minY:-1000000,maxX:1000000,maxY:1000000};
    const types = ["Component","Wire","NetFlag","NetLabel"];
    const pose = r => ({x:number(r.x),y:number(r.y),rotation:number(r.rotation),
        mirror:typeof r.mirror === "boolean" ? r.mirror : null});
    const agrees = (r,d) => r.x != null && r.y != null && r.x === d.x && r.y === d.y &&
        (r.rotation == null || d.rotation === r.rotation) && (r.mirror == null || d.mirror === r.mirror);
    // Only the active page's getter identifies individual port types by local ID.
    // getAll(undefined,true) would mix loaded pages without their page identities.
    const classify = async rows => {
        let local;
        try { local = await eda.sch_PrimitiveComponent.getAll(undefined,false); }
        catch { return; }
        if (!Array.isArray(local) || local.some(r => !r)) return;
        const byId = group(local,"primitiveId");
        for (const r of rows) {
            if (r.type !== "NetFlag") continue;
            const matches = byId.get(r.id);
            if (matches?.length !== 1) continue;
            const d = matches[0];
            if (["netport","netflag","offPageConnector"].includes(d.componentType) &&
                agrees(r,d) && text(d.net) === r.net) r.marker_type = d.componentType;
        }
    };
    const regionRead = async p => {
        let reply;
        try { reply = await eda.sch_Document.getElementsInRegion({...address(p),region,types}); }
        catch { return {reason:"region_unavailable"}; }
        if (reply?.ok !== true || !Array.isArray(reply.value)) return {reason:"region_unavailable"};
        const ids = new Set(), rows = [];
        if (reply.value.length > 50000) return {reason:"region_size"};
        for (const r of reply.value) {
            const id = text(r?.primitiveId);
            if (!id || ids.has(id) || !types.includes(r.type)) return {reason:"ambiguous_region"};
            ids.add(id);
            const base = {id,type:r.type};
            if (r.type === "Component") rows.push({...base,designator:text(r.designator),...pose(r)});
            else if (r.type === "Wire") {
                const line = Array.isArray(r.line) ? r.line.map(v => Array.isArray(v) ? [...v] : null) : null;
                rows.push({...base,net:text(r.net),line});
            }
            else if (r.type === "NetLabel") rows.push({...base,net:text(r.net),parent_id:text(r.parentId),...pose(r)});
            else rows.push({...base,net:text(r.net),marker_type:null,...pose(r)});
        }
        if (p.id === page.uuid && rows.some(r => r.type === "NetFlag")) await classify(rows);
        return {rows:rows.sort((a,b) => cmp(a.id,b.id))};
    };
    const detailRead = async ({p,r}) => {
        let reply;
        try { reply = await eda.sch_SourcePrimitiveComponent.get({...address(p),primitiveId:r.id}); }
        catch { return {status:"source_unavailable"}; }
        if (reply?.ok !== true) return {status:"source_unavailable"};
        const d = reply.value;
        if (d?.primitiveId !== r.id || text(d.designator) !== r.designator || !agrees(r,d))
            return {status:"source_mismatch"};
        const detail = {unit:text(d.subPartName),unique_id:text(d.properties?.["Unique ID"]),
            device_id:text(d.properties?.Device)};
        if (!Array.isArray(d.pins)) return {...detail,status:"pins_unavailable"};
        if (d.pins.length > 10000) return {...detail,status:"pins_size"};
        const ids = new Set(), pins = [];
        for (const pin of d.pins) {
            const pin_id = text(pin?.pinId);
            if (!pin_id || ids.has(pin_id)) return {...detail,status:"ambiguous_pins"};
            ids.add(pin_id);
            const pin_number = Number.isSafeInteger(pin.pinNumber) ? String(pin.pinNumber) : text(pin.pinNumber);
            pins.push({pin_id,pin_number,pin_name:text(pin.pinName),x:number(pin.x),y:number(pin.y)});
        }
        pins.sort((a,b) => cmp(a.pin_number ?? "",b.pin_number ?? "") || cmp(a.pin_id,b.pin_id));
        const incomplete = pins.some(pin => pin.pin_number == null || pin.x == null || pin.y == null);
        return {...detail,status:incomplete ? "pins_incomplete" : "observed",pins};
    };
    const collect = async (list,width,read) => {
        const result = new Map();
        let quantity = 0;
        for (let i=0; i<list.length; i+=width) {
            if (!await stillHere()) return null;
            const batch = list.slice(i,i+width);
            const rows = await Promise.all(batch.map(read));
            for (const row of rows) quantity += row.rows?.length ?? row.pins?.length ?? 0;
            if (quantity > 100000) return {issue:"index_size"};
            batch.forEach((key,j) => result.set(key,rows[j]));
        }
        return result;
    };
    const first = await collect(selected,4,regionRead);
    if (!first) return {issue:"page_changed"};
    if (first.issue) return first;
    const matchPart = r => (query.component_id == null || query.component_id === r.id) &&
        (query.designator == null || query.designator === r.designator);
    const detailed = ["parts","pins"].includes(query.view);
    const tasks = [];
    if (detailed) for (const p of selected) {
        for (const r of first.get(p).rows ?? []) {
            if (r.type === "Component" && matchPart(r)) tasks.push({p,r});
        }
    }
    // Bound source reads independent of requested result pagination. A missing
    // detail is reported on its page; it must never turn into a zero-pin part.
    const work = tasks.slice(0,256);
    const a = await collect(work,6,detailRead);
    if (!a) return {issue:"page_changed"};
    if (a.issue) return a;
    const b = await collect(work,6,detailRead);
    if (!b) return {issue:"page_changed"};
    if (b.issue) return b;
    const second = await collect(selected,4,regionRead);
    if (!second) return {issue:"page_changed"};
    if (second.issue) return second;
    if (!same(initial,await directory())) return {issue:"tree_changed"};
    const details = new Map(), changed = new Set();
    for (const task of work) {
        const before = a.get(task), after = b.get(task);
        if (same(before,after)) details.set(task.r,before);
        else if ([before,after].some(r => r.status === "source_unavailable"))
            details.set(task.r,{status:"source_unavailable"});
        else changed.add(task.p);
    }
    const parts = [], pins = [], markers = [], wires = [], nets = [];
    const pages = siblings.map(p => {
        const base = {...p,active:p.id === page.uuid};
        if (!requested(p)) return {...base,status:"not_requested"};
        if (!unique(p)) return {...base,status:"unavailable",reason:"ambiguous_page_name"};
        const left = first.get(p), right = second.get(p);
        if (!left.rows || !right.rows) return {...base,status:"unavailable",reason:left.reason ?? right.reason};
        if (!same(left,right)) return {...base,status:"changed",reason:"region_changed"};
        if (changed.has(p)) return {...base,status:"changed",reason:"source_changed"};
        const page_id = p.id, counts = {parts:0,wires:0,labels:0,symbols:0,untyped_symbols:0};
        const local = new Map(), issues = {};
        const byId = new Map(left.rows.map(r => [r.id,r]));
        for (const r of left.rows) {
            if (r.type === "Component") {
                counts.parts++;
                if (!detailed || !matchPart(r)) continue;
                const d = details.get(r) ?? {status:"source_budget"};
                if (d.status !== "observed") issues[d.status] = (issues[d.status] ?? 0) + 1;
                const identity = {page_id,component_id:r.id,designator:r.designator,
                    unit:d.unit ?? null,unique_id:d.unique_id ?? null};
                parts.push({...identity,...pose(r),device_id:d.device_id ?? null,designator_relation:"unnamed",
                    detail_status:d.status,pin_count:d.pins?.length ?? null});
                if (query.view === "pins") for (const pin of d.pins ?? []) {
                    if (query.pin_number == null || query.pin_number === pin.pin_number) pins.push({...identity,...pin});
                }
                continue;
            }
            const key = r.type === "Wire" ? "wires" : r.type === "NetLabel" ? "labels" : "symbols";
            counts[key]++;
            if (r.net != null) {
                if (!local.has(r.net)) local.set(r.net,{page_id,net:r.net,wires:0,labels:0,symbols:0});
                local.get(r.net)[key]++;
            }
            const item = {page_id,id:r.id,net:r.net};
            if (r.type === "Wire") {
                const points = r.line?.every(v => v?.length === 2 && v.every(Number.isFinite));
                wires.push({...item,point_count:points ? r.line.length : null});
            } else if (r.type === "NetLabel") {
                const wire = byId.get(r.parent_id);
                markers.push({...item,...pose(r),type:"NetLabel",parent_id:r.parent_id,
                    wire_found:wire?.type === "Wire",wire_net:wire?.type === "Wire" ? wire.net : null});
            } else {
                if (r.marker_type == null) counts.untyped_symbols++;
                markers.push({...item,...pose(r),type:"NetFlag",marker_type:r.marker_type});
            }
        }
        nets.push(...[...local.values()].sort((a,b) => cmp(a.net,b.net)));
        const partial = Object.keys(issues).length !== 0;
        return {...base,status:partial ? "partial" : "included",counts,...(partial ? {detail_issues:issues} : {})};
    });
    // Same-name observations are not electrical joins. Reused primitive IDs
    // are local to a page; each pin ID is local to its own component.
    for (const entries of group(nets,"net").values()) {
        for (const row of entries) row.same_name_pages = entries.length;
    }
    for (const entries of group(parts,"designator").values()) {
        const units = new Set(entries.map(r => r.unit).filter(Boolean));
        const devices = new Set(entries.map(r => r.device_id).filter(Boolean));
        const relation = entries.length === 1 ? "single_observation" : devices.size > 1 ? "different_devices" :
            units.size < entries.filter(r => r.unit).length ? "repeated_named_unit" :
            units.size === entries.length && entries.every(r => r.device_id != null) ?
                "possible_multi_unit" : "repeated_unresolved";
        for (const row of entries) row.designator_relation = relation;
    }
    const coverage = {parent_pages:pages.length,included:0,partial:0,changed:0,unavailable:0,not_requested:0,
        pages:pages.map(({id,name,page_number,status,reason,detail_issues}) =>
            ({page_id:id,name,page_number,status,reason,detail_issues}))};
    const counts = {parts:0,wires:0,labels:0,symbols:0,untyped_symbols:0,page_net_names:nets.length};
    for (const p of pages) {
        coverage[p.status]++;
        for (const [key,n] of Object.entries(p.counts ?? {})) counts[key] += n;
    }
    const scope = {region,types,units:{xy:"10 mil",rotation:"degree"},
        source_details_requested:detailed,source_limit:256,
        marker_subtypes:"active_page_only",electrical_connectivity_verified:false,save_state_verified:false};
    const objects = {summary:[],pages:pages.filter(requested),parts,pins,nets,wires,markers}[query.view];
    const items = query.net == null ? objects : objects.filter(r => r.net === query.net);
    const result = {schematic,view:query.view,scope,coverage,counts,items};
    if (items.length > 50000 || new TextEncoder().encode(JSON.stringify(result)).length > 10*1024*1024)
        return {issue:"index_size"};
    return result;
});
