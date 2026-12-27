return readPcb(async () => {
    const layer = q.layer ?? undefined;
    const net = q.net ?? undefined;
    const outlineLayer = 11;
    const copperLayer = id => id === 1 || id === 2 || (Number.isInteger(id) && id >= 15 && id <= 44);
    const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const result = data => ({view:q.view, geometry_unit:"mil", angle_unit:"degree", ...data});
    const selected = (values, key, show, tieBreak=false) => {
        values.sort((a, b) => order(key(a), key(b)) ||
            (tieBreak?order(JSON.stringify(show(a)),JSON.stringify(show(b))):0));
        const slice = page(values);
        return {...slice, items:slice.items.map(show)};
    };
    const id = p => p?.getState_PrimitiveId?.();
    const validId = s => typeof s==="string" && s.trim().length>0;
    const validLayer = n => Number.isSafeInteger(n) && n>=0;
    const invalid={issue:"invalid_data"};
    const idsValid=(items,allowDuplicates=false)=>Array.isArray(items) && items.every(p=>validId(id(p))) &&
        (allowDuplicates || new Set(items.map(id)).size===items.length);
    const matchId = p => q.id == null || id(p) === q.id;
    const basic = p => ({id:id(p), kind:p.getState_PrimitiveType(), locked:p.getState_PrimitiveLock()});
    const positioned = p => ({x:p.getState_X(), y:p.getState_Y(), rotation:p.getState_Rotation()});
    const primitives = (objects, show) => {
        const pads=q.view==="pads";
        if(!idsValid(objects,pads) || q.view!=="vias" && objects.some(p=>!validLayer(p.getState_Layer?.()))) return invalid;
        const matches = objects.filter(p => matchId(p) &&
            (layer == null || p.getState_Layer() === layer) &&
            (net == null || p.getState_Net() === net));
        const report=selected(matches,id,show,pads);
        for(const r of report.items) {
            if(["components","pads","texts"].includes(q.view) && ![r.x,r.y,r.rotation].every(Number.isFinite)) return invalid;
            if(["tracks","arcs"].includes(q.view) && (![r.start_x,r.start_y,r.end_x,r.end_y,r.width].every(Number.isFinite) ||
                r.width<0 || q.view==="arcs" && !Number.isFinite(r.arc_angle))) return invalid;
            if(q.view==="vias" && (![r.x,r.y,r.diameter,r.hole_diameter].every(Number.isFinite) ||
                r.diameter<=0 || r.hole_diameter<=0)) return invalid;
        }
        return result(report);
    };
    const baseLine = p => ({
        ...basic(p), layer:p.getState_Layer(), net:p.getState_Net(), width:p.getState_LineWidth()
    });
    const segment = p => ({
        ...baseLine(p), start_x:p.getState_StartX(), start_y:p.getState_StartY(),
        end_x:p.getState_EndX(), end_y:p.getState_EndY()
    });
    const arc = p => ({...segment(p), arc_angle:p.getState_ArcAngle()});
    const polyline = p => ({...baseLine(p), path:p.getState_Polygon().getSource()});
    switch (q.view) {
    case "summary": {
        const groups = await Promise.all([
            eda.pcb_Layer.getAllLayers(), eda.pcb_Net.getAllNetsName(),
            eda.pcb_PrimitiveComponent.getAllPrimitiveId(), eda.pcb_PrimitivePad.getAllPrimitiveId(),
            eda.pcb_PrimitiveLine.getAllPrimitiveId(), eda.pcb_PrimitiveArc.getAllPrimitiveId(),
            eda.pcb_PrimitivePolyline.getAllPrimitiveId(), eda.pcb_PrimitiveVia.getAllPrimitiveId(),
            eda.pcb_PrimitivePour.getAllPrimitiveId(), eda.pcb_PrimitiveString.getAllPrimitiveId()
        ]);
        const labels = ["layers", "nets", "components", "pads", "lines_all_layers",
            "arcs_all_layers", "polylines_all_layers", "vias", "pour_regions", "texts"];
        if (!groups.every(Array.isArray) || groups[0].some(l=>!validLayer(l?.id)) ||
            new Set(groups[0].map(l=>l.id)).size!==groups[0].length ||
            groups[1].some(n=>typeof n!=="string") || new Set(groups[1]).size!==groups[1].length ||
            groups.slice(2).some(ids=>ids.some(value=>!validId(value)))) return invalid;
        const counts = Object.fromEntries(groups.map((v, i) => [labels[i], v.length]));
        const origin = await eda.pcb_Document.getCanvasOrigin();
        if(!Number.isFinite(origin?.offsetX) || !Number.isFinite(origin.offsetY)) return invalid;
        return result(page([{...counts,named_nets:groups[1].filter(n=>n!=="").length,
            canvas_origin:{x:origin.offsetX,y:origin.offsetY}}]));
    }
    case "layers": {
        const layers = await eda.pcb_Layer.getAllLayers();
        if(!Array.isArray(layers) || layers.some(l=>!validLayer(l?.id)) || new Set(layers.map(l=>l.id)).size!==layers.length)
            return invalid;
        return result(selected(layers.filter(l => layer == null || l.id === layer), l => l.id,
            l => ({layer:l.id, name:l.name, type:l.type, locked:l.locked, status:l.layerStatus})));
    }
    // V4.1.140 can pair a layer-filtered Polyline's ID with another
    // layer's polygon. Keep native path lists intact and filter them here.
    case "outline": {
        const [lines, arcs, polylines] = await Promise.all([
            eda.pcb_PrimitiveLine.getAll(undefined, outlineLayer),
            eda.pcb_PrimitiveArc.getAll(undefined, outlineLayer),
            eda.pcb_PrimitivePolyline.getAll()
        ]);
        if(![lines,arcs,polylines].every(Array.isArray) || !idsValid([...lines,...arcs,...polylines]) ||
            [...lines,...arcs,...polylines].some(p=>!validLayer(p.getState_Layer?.()))) return invalid;
        const objects = [[lines, segment], [arcs, arc], [polylines, polyline]].flatMap(
            ([items, show]) => items.filter(p => p.getState_Layer() === outlineLayer).map(p => ({p, show}))
        );
        // Each native path retains its curve commands. Extents can include stroke width.
        let bounds = null;
        if (objects.length) {
            if (!(await sameTab())) return {issue:"pcb_changed"};
            bounds = await eda.pcb_Primitive.getPrimitivesBBox(objects.map(({p}) => id(p))) ?? null;
        }
        return result({...selected(objects.filter(({p}) => matchId(p)), e => id(e.p), e => e.show(e.p)),
            outline_layer:outlineLayer, all_outline_primitives_bbox:bounds, closure_checked:false});
    }
    case "drawing": {
        const [lines,arcs,polys]=await Promise.all([eda.pcb_PrimitiveLine.getAll(undefined,layer),
            eda.pcb_PrimitiveArc.getAll(undefined,layer),eda.pcb_PrimitivePolyline.getAll()]);
        if(![lines,arcs,polys].every(Array.isArray)) return invalid;
        const all=[];
        for(const [values,kind] of [[lines,"Line"],[arcs,"Arc"],[polys,"Polyline"]]) for(const p of values){
            const l=p.getState_Layer();
            if(!validLayer(l)) return invalid;
            if(![3,4,11].includes(l) || layer!=null && layer!==l || !matchId(p)) continue;
            if(!validId(id(p)) || p.getState_PrimitiveType()!==kind) return invalid;
            all.push({p,kind});
        }
        if(new Set(all.map(v=>id(v.p))).size!==all.length) return invalid;
        const data=selected(all,v=>id(v.p),({p,kind})=>kind==="Arc"?{...arc(p),interactive_mode:p.getState_InteractiveMode()}:
            kind==="Line"?segment(p):polyline(p));
        if(data.items.some(r=>!Number.isFinite(r.width)|| r.width<0 || (r.kind==="Polyline"?!Array.isArray(r.path):
            ![r.start_x,r.start_y,r.end_x,r.end_y].every(Number.isFinite)) || r.kind==="Arc"&&!Number.isFinite(r.arc_angle))) return invalid;
        if(JSON.stringify(data.items).length>512*1024) return {issue:"pcb_observation_size"};
        return result({...data,closure_checked:false,scope:"Native graphic lines, arcs and polylines on layers 3, 4 and 11; a drawing primitive does not establish a closed board boundary."});
    }
    case "components": {
        const parts = await eda.pcb_PrimitiveComponent.getAll(layer);
        const matches = parts.filter(p => q.designator == null || p.getState_Designator() === q.designator);
        return primitives(matches, p => ({
            ...basic(p), ...positioned(p), layer:p.getState_Layer(), designator:p.getState_Designator() ?? null,
            name:p.getState_Name() ?? null, footprint:p.getState_Footprint() ?? null
        }));
    }
    case "designators": {
        const attrs=await eda.pcb_PrimitiveAttribute.getAll(q.component_id??undefined,layer);
        if (!idsValid(attrs)) return invalid;
        const rows=[];
        for (const p of attrs) {
            if (p.getState_Key()!=="Designator" || ![3,4].includes(p.getState_Layer())) continue;
            const row={...basic(p),...positioned(p),layer:p.getState_Layer(),component_id:p.getState_ParentPrimitiveId(),
                designator:p.getState_Value(),value_visible:p.getState_ValueVisible()};
            if (!validId(row.component_id) || row.kind!=="Attribute" || typeof row.designator!=="string" ||
                typeof row.value_visible!=="boolean" || typeof row.locked!=="boolean" || !Number.isFinite(row.rotation) ||
                !([row.x,row.y].every(Number.isFinite) || row.x===null && row.y===null)) return invalid;
            if (matchId(p) && (q.component_id==null || row.component_id===q.component_id) &&
                (layer==null || row.layer===layer) && (q.designator==null || row.designator===q.designator)) rows.push(row);
        }
        return result({...selected(rows,r=>r.id,r=>r),evidence:"native_attribute_getters"});
    }
    case "pads": {
        let pads;
        const readSource=async()=>{
            try{return await eda.sys_FileManager.getDocumentSource();}catch{return null;}
        };
        const initial=q.component_id==null?await readSource():null;
        if(!(await sameTab())) return {issue:"pcb_changed"};
        if (q.component_id == null) {
            // An identically named component pad can sit on another layer or
            // page of results. Count identities before applying any filter.
            pads = await eda.pcb_PrimitivePad.getAll();
        } else {
            const part = await eda.pcb_PrimitiveComponent.get(q.component_id);
            if (!part || Array.isArray(part) || id(part) !== q.component_id) return {issue:"component_missing"};
            if (!(await sameTab())) return {issue:"pcb_changed"};
            pads = await part.getAllPins();
            if (!Array.isArray(pads) || pads.some(p => p?.getState_ParentComponentPrimitiveId?.() !== q.component_id))
                return {issue:"invalid_data"};
        }
        const resultPads=primitives(pads, p => ({
            ...basic(p), ...positioned(p), layer:p.getState_Layer(), number:p.getState_PadNumber(),
            net:p.getState_Net() ?? null, pad_type:p.getState_PadType(), shape:p.getState_Pad() ?? null,
            hole:p.getState_Hole(), plated:p.getState_Metallization()
        }));
        if(resultPads.issue) return resultPads;
        const counts=new Map();
        for(const p of pads) counts.set(id(p),(counts.get(id(p))??0)+1);
        const candidates=new Set(resultPads.items.map(row=>row.id));
        let before=null,after=null;
        if(q.component_id==null && candidates.size && typeof initial==="string"){
            if(!(await sameTab())) return {issue:"pcb_changed"};
            before=pcbSourcePads(initial,candidates);
            if(before) after=pcbSourcePads(await readSource(),candidates);
        }
        for (const row of resultPads.items) {
            let evidence;
            if(q.component_id!=null) evidence={status:"unavailable",reason:"component_pad"};
            else if(before && after && JSON.stringify(before.get(row.id))!==JSON.stringify(after.get(row.id)))
                evidence={status:"unavailable",reason:"source_changed"};
            else evidence=pcbInspectPadDimensions(row,before && after,counts.get(row.id)>1);
            const {dimensions,...status}=evidence;
            row.default_pad_mil=dimensions??null;
            row.default_pad_evidence=status;
            row.shape_units="raw_native_unverified";
        }
        return {...resultPads,scope:q.component_id==null?"native_all_pads":"component_pads",component_id:q.component_id};
    }
    case "tracks":
    case "arcs": {
        const isArc = q.view === "arcs";
        const api = isArc ? eda.pcb_PrimitiveArc : eda.pcb_PrimitiveLine;
        const segments = await api.getAll(net, layer);
        if(!idsValid(segments) || segments.some(p=>!validLayer(p.getState_Layer?.()))) return invalid;
        const rows=primitives(segments.filter(p => copperLayer(p.getState_Layer())), isArc ? arc : segment);
        if(!rows.issue) rows.layer_scope="Native primitives on layer IDs 1, 2 and 15–44; active signal-stack membership was not checked.";
        return rows;
    }
    case "nets": {
        const nets = await eda.pcb_Net.getAllNetsName();
        if(!Array.isArray(nets) || nets.some(n=>typeof n!=="string") || new Set(nets).size!==nets.length) return invalid;
        return result(selected(nets.filter(name => net == null || net === name),
            name => name, name => ({net:name})));
    }
    case "vias": {
        const vias = await eda.pcb_PrimitiveVia.getAll(net);
        return primitives(vias, p => ({
            ...basic(p), x:p.getState_X(), y:p.getState_Y(), diameter:p.getState_Diameter(),
            hole_diameter:p.getState_HoleDiameter(), net:p.getState_Net(), via_type:p.getState_ViaType()
        }));
    }
    case "copper": {
        const pours = await eda.pcb_PrimitivePour.getAll();
        return primitives(pours, p => ({
            ...basic(p), layer:p.getState_Layer(), net:p.getState_Net(), name:p.getState_PourName(),
            priority:p.getState_PourPriority(), native_line_width:p.getState_LineWidth(), fill:p.getState_PourFillMethod(),
              preserve_silos:p.getState_PreserveSilos(), boundary:p.getState_ComplexPolygon().getSource()
        }));
    }
    case "texts": {
        const texts = await eda.pcb_PrimitiveString.getAll(layer);
        return primitives(texts, p => ({
            ...basic(p), ...positioned(p), layer:p.getState_Layer(), text:p.getState_Text(),
            mirrored:p.getState_Mirror(), font_size:p.getState_FontSize()
        }));
    }
    default:
        return {issue:"invalid_data"};
    }
});
