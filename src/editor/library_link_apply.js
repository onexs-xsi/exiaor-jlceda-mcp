let phase="prepare";
try{
    ensure(version===q.version && await linkReady());
    const prior=await observeLink();
    ensure(linkMatches(prior,q));
    const props={designator:q.designator,addIntoBom:true,addIntoPcb:true};
    if(q.supplier_part)props.supplierId=q.supplier_part;
    // Both exact UUIDs belong to the same verified target library. There is
    // no lookup by name or default library, and no symbolType allocation.
    const links={symbolUuid:q.symbol_id,footprintUuid:q.footprint_id};
    ensure(await linkReady());
    phase="create_device";
    const key=await api.device.create(library,q.name,[],links,undefined,props);
    if(!assetId(key) || prior.ids.has(key)){
        phase=key==null?"device_id_missing":"device_id_conflict";
        return {...created,state:"unknown",phase,verified:false};
    }
    created.device_id=key;
    phase="verify_device";
    const found=await linkInventory();
    const row=found.device;
    ensure(found.inventory_sha256===q.inventory_sha256 && row?.libraryUuid===uuid &&
        row.symbol?.libraryUuid===uuid && row.footprint?.libraryUuid===uuid);
    const device_evidence=await checkDevice(row,q.designator,q.supplier_part);
    phase="verify_assets";
    const after=await observeLink();
    ensure(linkMatches(after,q));
    ensure(await checkDevice(after.device,q.designator,q.supplier_part)===device_evidence);
    const readback_sha256=await readbackHash(row,after.sym,after.fp);
    ensure(await readbackHash(after.device,after.sym,after.fp)===readback_sha256);
    phase="verify_anchor";
    ensure(await sameAnchor(q.tab));
    const after_source=await eda.sys_FileManager.getDocumentSource();
    ensure(guardSource(after_source,q.page_id,"SCH_PAGE")===q.guard && await sameAnchor(q.tab));
    return {...created,state:"verified",verified:true,phase:"complete",name:row.name,library_id:library,
        device_evidence,after_source,readback_sha256,inventory_sha256:after.inventory_sha256,
        assets_sha256:after.assets_sha256,mapping:after.mapping};
}catch{
    return {...created,state:phase==="prepare"?"rejected":"unknown",phase,verified:false};
}
