let phase="prepare";
const ready=async()=>ensure(await anchored(q.tab,q.guard) && Date.now()<q.expires*1000);
const checkInventory=async()=>{
    const list=await collect(q.tab,created);
    ensure(!list.issue && list.digest===q.inventory_sha256);
    return list;
};
const register=(kind,key,list)=>{
    ensure(assetId(key) && !list.ids.has(key) && !Object.values(created).includes(key));
    created[kind+"_id"]=key;
};
const createAsset=async(kind,list,previous)=>{
    if(previous?.expected[kind])return previous.expected[kind];
    let token=created[kind+"_id"];
    const continuing=!!token;
    await ready();
    if(continuing){
        ensure(q.continuation?.pending_source===kind && previous.blank);
    }else{
        phase="create_"+kind;
        token=kind==="symbol"?await api.symbol.create(library,q.name,[],2):
            await api.footprint.create(library,q.name,[]);
        register(kind,token,list);
        phase="inspect_"+kind;
        await checkInventory();
    }
    const {raw}=await readAsset(kind);
    const {proof}=buildDefinition(raw,kind,token);
    // A returned ID alone cannot authorize an overwrite. Repeat the lookup
    // and require the same blank document, allowing only volatile header stamps.
    const before=await libraryHash(proof);
    ensure(!continuing || before===previous.blank);
    await ready();
    const latest=await readAsset(kind);
    ensure(await libraryHash(readDefinition(latest.raw,kind,token,true).proof)===before);
    ensure(await sameAnchor(q.tab) && Date.now()<q.expires*1000);
    const expected=await drawDefinition(kind,token,latest.raw);
    phase="verify_"+kind;
    // A successful canvas save can be visible before the worker returns its
    // geometry. Poll only the same new definition, never repeat save or draw.
    // A successful read still has to match every reviewed source and pin.
    let synchronized=false;
    for(const delay of [0,150,350,700]){
        if(delay)await new Promise(done=>setTimeout(done,delay));
        await ready();
        try{await verifyAsset(kind,expected);}
        catch{continue;}
        synchronized=true;
        break;
    }
    ensure(synchronized);
    await ready();
    return expected;
};


try{
    ensure(supported() && version===q.version && q.library_id===library);
    const before=await checkInventory();
    let previous;
    if(q.continuation || q.continue_plan_id){
        previous=await checkpoint(before);
        ensure(previous.digest===q.continuation_sha256);
    }
    const symbol=await createAsset("symbol",before,previous);
    const footprint=await createAsset("footprint",await checkInventory(),previous);
    const current=await checkInventory();
    phase="verify_symbol";
    await verifyAsset("symbol",symbol);
    phase="verify_footprint";
    await verifyAsset("footprint",footprint);
    const links={symbolUuid:created.symbol_id,footprintUuid:created.footprint_id};
    const props={designator:q.designator,addIntoBom:true,addIntoPcb:true};
    if(q.supplier_part)props.supplierId=q.supplier_part;
    await ready();
    if(!created.device_id){
        phase="bind_device";
        // Passing symbolType here would create another symbol.
        register("device",await api.device.create(library,q.name,[],links,undefined,props),current);
    }
    phase="verify_device";
    const inventory=await checkInventory();
    const row=inventory.added.device;
    const evidence=await checkDevice(row,q.designator,q.supplier_part);
    phase="verify_symbol";
    const sym=await snapshotAsset("symbol");
    const pins=await verifyAsset("symbol",symbol,sym);
    phase="verify_footprint";
    const fp=await snapshotAsset("footprint");
    const pads=await verifyAsset("footprint",footprint,fp);
    const readback_sha256=await readbackHash(row,sym,fp);
    phase="verify_anchor";
    ensure(await sameAnchor(q.tab));
    const after_source=await eda.sys_FileManager.getDocumentSource();
    ensure(guardSource(after_source,q.page_id,"SCH_PAGE")===q.guard && await sameAnchor(q.tab));
    return {...created,state:"verified",verified:true,phase:"complete",library_id:library,
        name:q.name,device_evidence:evidence,after_source,readback_sha256,layout:pins.map((p,i)=>({...p,...pads[i]}))};
}catch{
    return {...created,state:phase==="prepare"?"rejected":"unknown",phase,verified:false};
}
