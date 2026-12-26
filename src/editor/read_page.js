return readPage(async () => {
    const components = () => eda.sch_PrimitiveComponent.getAll(undefined,false);
    const wires = () => eda.sch_PrimitiveWire.getAll();
    const texts = () => eda.sch_PrimitiveText.getAll();
    const selected = () => eda.sch_SelectControl.getAllSelectedPrimitives_PrimitiveId();
    let rows;
    switch(query.view) {
    case "summary": {
        const [cs,ws,ts,ids] = await Promise.all([components(),wires(),texts(),selected()]);
        rows = [{
            components:cs.length, parts:cs.filter(c=>c.componentType==="part").length,
            flags:cs.filter(c=>c.componentType==="netflag").length,
            wires:ws.length, distinct_wire_nets:new Set(ws.map(w=>w.net).filter(Boolean)).size,
            texts:ts.length, selected:ids.length
        }];
        break;
    }
    case "components":
        rows = (await components()).map(c=>({
            id:c.primitiveId, type:c.componentType, designator:c.designator,
            x:c.x, y:c.y, rotation:c.rotation, mirror:c.mirror, name:c.name,
            device:c.component?.name, placed_device_id:c.component?.uuid, sub_part:c.subPartName,
            footprint:c.footprint?.name, symbol:c.symbol?.name,
            net:c.net, supplier_id:c.supplierId, manufacturer:c.manufacturer,
            manufacturer_id:c.manufacturerId, bom:c.addIntoBom, pcb:c.addIntoPcb,
            ...(query.properties ? {properties:c.otherProperty??{}} : {})
        }));
        break;
    case "wires":
        rows = (await wires()).map(w=>({id:w.primitiveId, net:w.net, line:w.line}));
        break;
    case "texts":
        rows = (await texts()).map(t=>({id:t.primitiveId, x:t.x, y:t.y, rotation:t.rotation, text:t.content,
            font_size:t.fontSize??null,bold:t.bold??null,italic:t.italic??null,underline:t.underLine??null}));
        break;
    case "pins": {
        const part = (await components()).find(c=>c.primitiveId===query.component_id);
        if (!part) return {issue:"component_missing"};
        const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(part.primitiveId);
        if (!Array.isArray(pins)) return {issue:"no_pin_data"};
        rows = pins.map(p=>({id:p.primitiveId,pin_id:p.primitiveId,component_id:part.primitiveId,designator:part.designator,
            name:p.pinName, number:p.pinNumber, x:p.x, y:p.y, rotation:p.rotation,
            type:p.pinType, no_connect:p.noConnected}));
        break;
    }
    case "nets": {
        const counts = new Map();
        for (const wire of await wires()) {
            if (wire.net) counts.set(wire.net,(counts.get(wire.net)??0)+1);
        }
        rows = Array.from(counts, ([net,wires])=>({net,wires}));
        break;
    }
    case "graphics": {
        const [rects,circles,polys,arcs]=await Promise.all([
            eda.sch_PrimitiveRectangle.getAll(),
            eda.sch_PrimitiveCircle.getAll(),
            eda.sch_PrimitivePolygon.getAll(),
            eda.sch_PrimitiveArc.getAll()
        ]);
        rows=[
            ...rects.map(r=>({id:r.primitiveId,type:"rectangle",x:r.topLeftX,y:r.topLeftY,
                width:r.width,height:r.height,radius:r.cornerRadius,rotation:r.rotation,
                bound_page_id:r.bindSchematicPageUuid})),
            ...circles.map(r=>({id:r.primitiveId,type:"circle",x:r.centerX,y:r.centerY,radius:r.radius})),
            ...polys.map(r=>({id:r.primitiveId,type:"polygon",line:r.line})),
            ...arcs.map(r=>({id:r.primitiveId,type:"arc",start:[r.startX,r.startY],
                reference:[r.referenceX,r.referenceY],end:[r.endX,r.endY]}))
        ];
        break;
    }
    case "selection":
        rows = (await selected()).map(id=>({id}));
        break;
    default: return {issue:"invalid_view"};
    }
    const found = rows.filter(row=>
        (query.id==null || row.id===query.id) &&
        (query.designator==null || row.designator===query.designator) &&
        (query.net==null || row.net===query.net));
    return {view:query.view, units:{xy:"10 mil",rotation:"deg"}, ...slice(found)};
});
