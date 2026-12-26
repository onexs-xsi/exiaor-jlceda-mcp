return readPage(async () => {
    const parts = (await eda.sch_PrimitiveComponent.getAll(undefined,false))
        .filter(c=>c.componentType==="part");
    const wires = (await eda.sch_PrimitiveWire.getAll())
        .map(w=>({id:w.primitiveId, net:w.net, line:w.line}));
    if (parts.length>2000 || wires.length>50000) return {issue:"audit_size"};
    const pins = [];
    for (let start=0; start<parts.length; start+=8) {
        const batch = parts.slice(start,start+8);
        const groups = await Promise.all(batch.map(c=>
            eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(c.primitiveId)));
        for (const [i,group] of groups.entries()) {
            if (!Array.isArray(group)) return {issue:"no_pin_data"};
            for (const p of group) {
                pins.push({component_id:batch[i].primitiveId, id:p.primitiveId,
                    number:p.pinNumber, x:p.x, y:p.y, no_connect:p.noConnected});
            }
            if (pins.length>50000) return {issue:"audit_size"};
        }
    }
    return {parts:parts.length,wires,pins};
});
