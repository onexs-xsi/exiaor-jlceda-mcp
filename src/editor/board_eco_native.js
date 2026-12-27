// A capability check and a separate, explicitly confirmed dispatch. The public
// API supplies a boolean, not an applied change set or a native dialog state.
const nativeImportReply=(phase,dispatched,native_returned=null,observed_pcb_revision=null)=>({
    pcb_id:pcb.uuid,tab_id:first.tabId,parent_id:q.schematic_id,phase,dispatched,
    native_returned,observed_pcb_revision
});
const rejectNative=()=>nativeImportReply("precondition",false);
let nativeDispatched=false,nativeReturned=null;
try {
    const matches=async()=>{
        const project=await eda.dmt_Project.getCurrentProjectInfo();
        return project?.uuid===uuid && project.friendlyName===friendlyName && await sameTab();
    };
    // A page may join the parent without changing the PCB source or active tab.
    // Compare the whole sorted ownership witness used by board_eco_review.js.
    let originalTree=null;
    const scoped=async(expected=null)=>{
        if(first.tabId!==q.tab_id || pcb.uuid!==q.pcb_id || !await matches())return false;
        const tree=await boardTree(q,"pcb");
        const parents=boardList(await eda.dmt_Schematic.getAllSchematicsInfo(),8192)
            .filter(s=>s.parentBoardName===tree.board_name);
        if(parents.length!==1 || parents[0].uuid!==q.schematic_id || parents[0].parentProjectUuid!==uuid ||
            !tree.sibling_pages.includes(q.page_id))return false;
        const membership=await boardDigest(JSON.stringify([tree,[q.schematic_id]]));
        if(originalTree===null)originalTree=membership;
        return membership===originalTree && (expected===null || membership===expected) && await matches();
    };
    const readRevision=async()=>{
        if(!await matches())return null;
        const source=await eda.sys_FileManager.getDocumentSource();
        if(typeof source!=="string")return null;
        boardLimit(source.length,16*1024*1024);
        const {meta,head,body}=sourceDocument(source,pcb.uuid,"PCB");
        for(const k of ["client","version","updateTime"])delete head[k];
        const hash=await boardDigest(JSON.stringify([meta,head,await boardDigest(body)]));
        return await matches()?hash:null;
    };
    if(typeof eda.pcb_Document?.importChanges!=="function" || !await scoped() ||
        await readRevision()!==q.pcb_revision)return rejectNative();
    if(q.mode==="available")return nativeImportReply("available",false);
    if(q.mode!=="dispatch" || !Number.isSafeInteger(q.expires) || !Number.isSafeInteger(q.not_before) ||
        q.not_before>=q.expires || q.version!==version)return rejectNative();
    const snapshot=await readImportObservation();
    if(snapshot.issue || snapshot.guard!==q.guard || snapshot.revision!==q.pcb_revision ||
        snapshot.tab_id!==q.tab_id || snapshot.parent_count!==1 || typeof snapshot.tree_digest!=="string" ||
        !await scoped(snapshot.tree_digest) ||
        await readRevision()!==q.pcb_revision || !await matches() ||
        Date.now()<q.not_before*1000 || Date.now()>=q.expires*1000)return rejectNative();
    nativeDispatched=true;
    const answer=await eda.pcb_Document.importChanges(q.schematic_id);
    if(typeof answer==="boolean")nativeReturned=answer;
    if(!await scoped())return nativeImportReply("readback",true,nativeReturned);
    const one=await readRevision(),two=await readRevision();
    return nativeImportReply("readback",true,nativeReturned,one&&one===two&&await scoped()?two:null);
} catch {
    return nativeDispatched?nativeImportReply(nativeReturned===null?"native_call":"readback",true,nativeReturned):rejectNative();
}
