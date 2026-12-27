// A project-worker source and an editable document have different
// envelopes. Only the exact new project tab may receive a drawing.
const drawDefinition=async(kind,key,workerSource)=>{
    const type=assetTypes[kind],symbol=kind==="symbol",tab=key+"@"+uuid;
    const worker=readDefinition(workerSource,kind,key,true);
    ensure(assetId(uuid) && assetId(key) && q.tab!==tab && key===created[kind+"_id"]);
    const owned=d=>d?.documentType===type && d.uuid===key && d.tabId===tab &&
        (d.parentProjectUuid==null || d.parentProjectUuid===uuid) &&
        assetOwner(d.parentLibraryUuid,kind);
    const selected=async()=>await inProject() && owned(await currentDocument());
    const stable=async()=>Date.now()<q.expires*1000 &&
        await desk.getDocumentReadyState(tab)==="ready" && await selected();
    const pause=()=>new Promise(done=>setTimeout(done,100));
    const waitFor=async check=>{
        for(let i=0;i<30;i++){
            if(await check())return true;
            await pause();
        }
        return false;
    };
    const source=async()=>{
        ensure(await stable());
        const raw=await eda.sys_FileManager.getDocumentSource();
        ensure(await stable());
        return raw;
    };
    ensure(await sameAnchor(q.tab) && Date.now()<q.expires*1000);
    try{
        const split=await desk.getSplitScreenIdByTabId(q.tab);
        ensure(nonblank(split) && await sameAnchor(q.tab));
        const existing=await desk.getDocumentReadyState(tab)==="ready";
        ensure(await sameAnchor(q.tab) && Date.now()<q.expires*1000);
        const opened=existing?(await desk.activateDocument(tab)===true?tab:null):
            symbol?await desk.openLibraryDocument(library,String(type),key,split):
                await api.footprint.openInEditor(key,library,split);
        // The open result is not necessarily the editor's full tab ID.
        ensure(nonblank(opened) && await waitFor(stable));
        const first=await source(),template=readDefinition(first,kind,key,true,true);
        ensure(template.canvas && (!symbol || template.part && template.part.id===worker.part?.id));
        const {text,expected}=buildDefinition(first,kind,key,false,true);
        const hash=await libraryHash(template.proof);
        const lookup=async()=>readDefinition(await api[kind].getDocumentSource(key,library),kind,key,true);
        const again=await lookup();
        if(await libraryHash(again.proof)!==await libraryHash(worker.proof)){
            // Opening a brand new footprint can materialize the worker's
            // default layers. No previously drawn copper may be replaced.
            ensure(!symbol && !existing && worker.records.length===1 && worker.meta && again.meta &&
                again.canvas && again.records.some(r=>r.type==="LAYER") &&
                await libraryHash(worker.meta.data)===await libraryHash(again.meta.data));
            ensure(await libraryHash((await lookup()).proof)===await libraryHash(again.proof));
        }
        ensure(await libraryHash(readDefinition(await source(),kind,key,true,true).proof)===hash);
        ensure(await stable());
        phase="write_"+kind;
        const written=await eda.sys_FileManager.setDocumentSource(text);
        phase="verify_"+kind;
        const current=await source();
        checkSource(current,kind,key,expected,true);
        ensure(written===true);
        const confirmed=await source();
        ensure(sameNativeSource(current,confirmed,key,symbol?"SYMBOL":"PCB") && await stable());
        phase="save_"+kind;
        const saved=symbol?await eda.sch_Document.save():await eda.pcb_Document.save();
        phase="verify_"+kind;
        checkSource(await source(),kind,key,expected,true);
        ensure(saved===true);
        return expected;
    }finally{
        // Never close a customer's tab or steal focus back from another
        // document. If the native editor changed focus, leave it alone.
        if(await selected()){
            ensure(await desk.activateDocument(q.tab)===true);
            ensure(await waitFor(()=>sameAnchor(q.tab)));
        }
        ensure(await anchored(q.tab,q.guard));
    }
};
