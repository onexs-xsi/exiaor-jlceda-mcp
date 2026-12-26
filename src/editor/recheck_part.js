// The caller located one ID in a guarded live source. Reuse only the
// observation side of replacement, without a library search or dispatch.
const parts=eda.sch_PrimitiveComponent;
return readPage(async()=>{
    const changed={issue:"page_changed"}, missing={issue:"instance_unavailable"};
    const id=query.id;
    if(current.tabId!==query.tab_id || !connectionText(id)) return changed;
    const address=await replacementAddress();
    if(!address || !await sameActive(current)) return changed;
    const instance=await instanceAt(id,address);
    if(!instance) return missing;
    const p=await parts.get(id);
    if(p?.primitiveId!==id || p.componentType!=="part" || p.component?.uuid!==instance.device_id ||
        p.designator!==instance.designator || p.uniqueId!==instance.unique_id ||
        p.supplierId!==instance.part || p.subPartName!==instance.unit ||
        p.footprint?.name!==instance.footprint ||
        ["x","y","rotation","mirror"].some(k=>p[k]!==instance[k]) ||
        p.addIntoBom!==instance.bom || p.addIntoPcb!==instance.pcb) return missing;
    const label=v=>connectionText(v) && v.length<=512?v:null;
    const catalog={library_id:label(p.component.libraryUuid),name:label(p.component.name),
        symbol:label(p.symbol?.name),model:label(p.manufacturerId),
        manufacturer:label(p.manufacturer),unit:label(p.subPartName)};
    if(!await sameActive(current)) return changed;
    const evidence=await replacementEvidence(instance);
    if(!await sameActive(current) || !drawingEqual(address,await replacementAddress())) return changed;
    // Never transport the rest of the scene, unrelated records or raw
    // properties. The server consumes these private fields for comparison.
    return {tab_id:current.tabId,instance,catalog,
        contacts:evidence?.contacts??null,routes:evidence?.routes??null};
});
