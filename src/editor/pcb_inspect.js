return readPcb(async () => {
    const layer = q.layer ?? undefined;
    const net = q.net ?? undefined;
    const outlineLayer = 11;
    const copperLayer = id => id === 1 || id === 2 || (id >= 15 && id <= 44);
    const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const result = data => ({view:q.view, geometry_unit:"mil", angle_unit:"degree", ...data});
    const selected = (values, key, show) => {
        values.sort((a, b) => order(key(a), key(b)));
        const slice = page(values);
        return {...slice, items:slice.items.map(show)};
    };
    const id = p => p.getState_PrimitiveId();
    const matchId = p => q.id == null || id(p) === q.id;
    const basic = p => ({id:id(p), kind:p.getState_PrimitiveType(), locked:p.getState_PrimitiveLock()});
    const positioned = p => ({x:p.getState_X(), y:p.getState_Y(), rotation:p.getState_Rotation()});
    const primitives = (objects, show) => {
        const matches = objects.filter(p => matchId(p) &&
            (layer == null || p.getState_Layer() === layer) &&
            (net == null || p.getState_Net() === net));
        return result(selected(matches, id, show));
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
        if (!groups.every(Array.isArray)) return {issue:"invalid_data"};
        const counts = Object.fromEntries(groups.map((v, i) => [labels[i], v.length]));
        const origin = await eda.pcb_Document.getCanvasOrigin();
        return result(page([{...counts,canvas_origin:{x:origin.offsetX,y:origin.offsetY}}]));
    }
    case "layers": {
        const layers = await eda.pcb_Layer.getAllLayers();
        return result(selected(layers.filter(l => layer == null || l.id === layer), l => l.id,
            l => ({layer:l.id, name:l.name, type:l.type, locked:l.locked, status:l.layerStatus})));
    }
    case "outline": {
        const [lines, arcs, polylines] = await Promise.all([
            eda.pcb_PrimitiveLine.getAll(undefined, outlineLayer),
            eda.pcb_PrimitiveArc.getAll(undefined, outlineLayer),
            eda.pcb_PrimitivePolyline.getAll(undefined, outlineLayer)
        ]);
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
    case "components": {
        const parts = await eda.pcb_PrimitiveComponent.getAll(layer);
        const matches = parts.filter(p => q.designator == null || p.getState_Designator() === q.designator);
        return primitives(matches, p => ({
            ...basic(p), ...positioned(p), layer:p.getState_Layer(), designator:p.getState_Designator() ?? null,
            name:p.getState_Name() ?? null, footprint:p.getState_Footprint() ?? null
        }));
    }
    case "pads": {
        let pads;
        if (q.component_id == null) {
            pads = await eda.pcb_PrimitivePad.getAll(layer, net);
        } else {
            const part = await eda.pcb_PrimitiveComponent.get(q.component_id);
            if (!part || Array.isArray(part) || id(part) !== q.component_id) return {issue:"component_missing"};
            if (!(await sameTab())) return {issue:"pcb_changed"};
            pads = await part.getAllPins();
            if (pads.some(p => p.getState_ParentComponentPrimitiveId() !== q.component_id))
                return {issue:"invalid_data"};
        }
        const resultPads=primitives(pads, p => ({
            ...basic(p), ...positioned(p), layer:p.getState_Layer(), number:p.getState_PadNumber(),
            net:p.getState_Net() ?? null, pad_type:p.getState_PadType(), shape:p.getState_Pad() ?? null,
            hole:p.getState_Hole(), plated:p.getState_Metallization()
        }));
        let dims=null;
        if (q.component_id==null && resultPads.items.length && await sameTab()) {
            try {
                const source=await eda.sys_FileManager.getDocumentSource();
                dims=pcbPadDimensions(source,new Map(resultPads.items.map(row=>[row.id,row])));
            } catch { /* No source dimensions can be confirmed. */ }
        }
        for (const row of resultPads.items) {
            row.default_pad_mil=dims?.get(row.id)??null;
            row.shape_units="raw_native_unverified";
        }
        return {...resultPads,scope:q.component_id==null?"native_all_pads":"component_pads",component_id:q.component_id};
    }
    case "tracks":
    case "arcs": {
        const isArc = q.view === "arcs";
        const api = isArc ? eda.pcb_PrimitiveArc : eda.pcb_PrimitiveLine;
        const segments = await api.getAll(net, layer);
        return primitives(segments.filter(p => copperLayer(p.getState_Layer())), isArc ? arc : segment);
    }
    case "nets": {
        const nets = await eda.pcb_Net.getAllNetsName();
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
        const pours = await eda.pcb_PrimitivePour.getAll(net, layer);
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
