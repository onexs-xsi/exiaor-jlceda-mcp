return readPcb(async () => {
    const stamp = async () => {
        const source=await eda.sys_FileManager.getDocumentSource();
        return typeof source==="string" && source ? guardSource(source,pcb.uuid,"PCB") : null;
    };
    const before=await stamp();
    if (!before) return {issue:"no_source"};
    if (!(await sameTab())) return {issue:"pcb_changed"};
    const [layers,lines,vias,pads,paths,arcs,pours,outlineArcs,fills,components] = await Promise.all([
        eda.pcb_Layer.getAllLayers(), eda.pcb_PrimitiveLine.getAll(), eda.pcb_PrimitiveVia.getAll(),
        eda.pcb_PrimitivePad.getAll(), eda.pcb_PrimitivePolyline.getAll(),
        eda.pcb_PrimitiveArc.getAllPrimitiveId(), eda.pcb_PrimitivePour.getAllPrimitiveId(),
        eda.pcb_PrimitiveArc.getAllPrimitiveId(undefined,11),
        eda.pcb_PrimitiveFill.getAll(),eda.pcb_PrimitiveComponent.getAllPrimitiveId()
    ]);
    if (![layers,lines,vias,pads,paths,arcs,pours,outlineArcs,fills,components].every(Array.isArray)) return {issue:"invalid_data"};
    // Filter after retrieving complete instances. The editor can misalign
    // a filtered polygon getter and the primitive ID when layers are mixed.
    const layered=p=>Number.isInteger(p?.getState_Layer?.());
    if (!paths.every(layered) || !fills.every(layered)) return {issue:"invalid_data"};
    const polylines=paths.filter(p=>p.getState_Layer()===11),slots=fills.filter(p=>p.getState_Layer()===12);
    if (lines.length+vias.length+pads.length+polylines.length+slots.length > q.max_inputs) return {issue:"audit_size"};
    const copper = n => n === 1 || n === 2 || (n >= 15 && n <= 44);
    // A declared signal/plane outside the known layer IDs is useful coverage
    // evidence, but does not establish how that layer participates in this stack.
    const byLayer=new Map(), declaredCopper=new Set();
    for(const layer of layers){
        if(!Number.isInteger(layer?.id)) return {issue:"invalid_data"};
        if(!byLayer.has(layer.id)) byLayer.set(layer.id,[]);
        byLayer.get(layer.id).push(layer);
        if(copper(layer.id) || layer.type==="SIGNAL" || layer.type==="PLANE") declaredCopper.add(layer.id);
    }
    const activeLayers=[], excludedLayers=[], unknownEnabled=[], unknownStatus=[], ambiguous=[];
    for(const id of declaredCopper){
        const entries=byLayer.get(id), first=entries[0];
        if(entries.some(l=>l.type!==first.type || l.layerStatus!==first.layerStatus)){ambiguous.push(id);continue;}
        if(![0,1,2].includes(first.layerStatus)){unknownStatus.push(id);continue;}
        if(first.layerStatus===0) continue;
        if(!copper(id)) unknownEnabled.push(id);
        else if(first.type==="SIGNAL") activeLayers.push(id);
        else excludedLayers.push(id);
    }
    const activeSet = new Set(activeLayers);
    const hasOuter=activeSet.has(1)||activeSet.has(2);
    const items = [], drills = [], edges = [];
    const coverage = {native_lines:lines.length, native_vias:vias.length, native_pads:pads.length,
        native_arcs_all_layers:arcs.length, native_pour_regions:pours.length,
        tracks_on_unavailable_layers:0, unsupported_vias:0, excluded_pad_holes:0, skipped_outline_paths:0,
        invalid_geometry:0, native_outline_arcs:outlineArcs.length, lines_without_layer:0,
        excluded_plane_or_unknown_layers:excludedLayers, unrecognized_enabled_copper_layer_ids:unknownEnabled,
        unresolved_copper_layer_status_ids:unknownStatus, conflicting_copper_layer_ids:ambiguous,
        vias_without_modeled_outer_layer:0, unrecognized_round_pad_holes:0,
        native_slot_pad_holes:0,
        native_multilayer_fills:slots.length, excluded_slot_regions:0,
        footprint_instances:components.length, footprint_embedded_slot_inventory:components.length?"unknown":"no_instances"};
    const valid = (...values) => values.every(n => Number.isFinite(n) && Math.abs(n)<=1e9);
    const addEdge = (id,a,b) => {
        if (!valid(...a,...b) || (a[0]===b[0] && a[1]===b[1])) { coverage.invalid_geometry++; return; }
        edges.push({id,a,b});
    };
    for (const line of lines) {
        const id=line.getState_PrimitiveId(), layer=line.getState_Layer();
        if (!Number.isInteger(layer)) {coverage.lines_without_layer++;continue;}
        if (layer!==11 && !copper(layer) && !declaredCopper.has(layer)) continue;
        if (layer!==11 && !activeSet.has(layer)) {coverage.tracks_on_unavailable_layers++;continue;}
        const a=[line.getState_StartX(),line.getState_StartY()], b=[line.getState_EndX(),line.getState_EndY()];
        if (layer===11) {addEdge(id,a,b); continue;}
        const width=line.getState_LineWidth();
        if (!valid(...a,...b,width) || width<=0 || (a[0]===b[0] && a[1]===b[1])) {
            coverage.invalid_geometry++; continue;
        }
        items.push({id,kind:"track",layer,net:line.getState_Net() ?? "",a,b,width});
    }
    for (const via of vias) {
        if (via.getState_ViaType()!==0) {coverage.unsupported_vias++;continue;}
        const id=via.getState_PrimitiveId(), net=via.getState_Net() ?? "";
        const at=[via.getState_X(),via.getState_Y()], diameter=via.getState_Diameter(), hole=via.getState_HoleDiameter();
        if (!valid(...at,diameter,hole) || hole<=0 || diameter<=hole) {coverage.invalid_geometry++;continue;}
        if(hasOuter) items.push({id,net,kind:"via",at,diameter,hole});
        else coverage.vias_without_modeled_outer_layer++;
        drills.push({id,net,kind:"through_via",at,diameter:hole});
    }
    for (const pad of pads) {
        const hole=pad.getState_Hole();
        if (hole==null) continue;
        if(Array.isArray(hole) && hole[0]==="SLOT") coverage.native_slot_pad_holes++;
        if (pad.getState_Layer()!==12 || !Array.isArray(hole) || hole[0]!=="ROUND" ||
            pad.getState_HoleOffsetX()!==0 || pad.getState_HoleOffsetY()!==0) {coverage.excluded_pad_holes++;continue;}
        if(hole.length!==2 && !(hole.length===3 && hole[1]===hole[2])){
            coverage.unrecognized_round_pad_holes++;
            coverage.excluded_pad_holes++;
            continue;
        }
        const at=[pad.getState_X(),pad.getState_Y()];
        if (!valid(...at,hole[1]) || hole[1]<=0) {coverage.invalid_geometry++;continue;}
        drills.push({id:pad.getState_PrimitiveId(), net:pad.getState_Net() ?? "", kind:"round_pad_hole", at, diameter:hole[1]});
    }
    // A MULTI-layer FILL is a slot region. Only a single exact circle is a round cutout.
    for (const fill of slots) {
        if (fill.getState_Layer()!==12) return {issue:"invalid_data"};
        const raw=fill.getState_ComplexPolygon()?.getSource();
        const path=Array.isArray(raw) && raw.length===1 && Array.isArray(raw[0]) ? raw[0] : raw;
        if (!Array.isArray(path) || path.length!==4 || path[0]!=="CIRCLE" ||
            !valid(path[1],path[2],2*path[3]) || path[3]<=0) {coverage.excluded_slot_regions++;continue;}
        drills.push({id:fill.getState_PrimitiveId(),net:"",kind:"round_slot_region",at:[path[1],path[2]],diameter:2*path[3]});
    }
    for (const line of polylines) {
        if (line.getState_Layer()!==11) continue;
        const polygon=line.getState_Polygon(),path=polygon.getSource(), id=line.getState_PrimitiveId();
        if (Array.isArray(path) && path[0]==="R" && path.length===7 && valid(...path.slice(1)) &&
            path[3]>0 && path[4]>0 && path[5]%90===0 && path[6]===0) {
            // Use the native polygon center to avoid assuming which way rectangle height increases.
            let center;
            try {center=await polygon.getCenter();} catch {center=null;}
            if (!valid(center?.x,center?.y)) {coverage.skipped_outline_paths++;continue;}
            if (edges.length+4>q.max_inputs) return {issue:"audit_size"};
            const swapped=path[5]%180!==0,rx=path[swapped?4:3]/2,ry=path[swapped?3:4]/2;
            const corners=[[center.x-rx,center.y-ry],[center.x+rx,center.y-ry],
                [center.x+rx,center.y+ry],[center.x-rx,center.y+ry]];
            for (let i=0;i<4;i++) addEdge(id,corners[i],corners[(i+1)%4]);
            continue;
        }
        if (!Array.isArray(path) || path.length<5 || path[2]!=="L") {coverage.skipped_outline_paths++;continue;}
        if (path.length>q.max_inputs*3) return {issue:"audit_size"};
        const points=[];
        for (let i=0;i<path.length;) {
            if (i>0 && path[i]==="L") i++;
            const x=path[i++], y=path[i++];
            if (!valid(x,y)) {points.length=0;break;}
            points.push([x,y]);
        }
        if (!points.length) {coverage.skipped_outline_paths++;continue;}
        if (edges.length+points.length-1>q.max_inputs) return {issue:"audit_size"};
        for (let i=1;i<points.length;i++) addEdge(id,points[i-1],points[i]);
    }
    if (!(await sameTab())) return {issue:"pcb_changed"};
    if (await stamp()!==before) return {issue:"audit_changed"};
    return {items,drills,edges,active_layers:activeLayers,coverage};
});
