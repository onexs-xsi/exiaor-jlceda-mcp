// Save once, then optionally close only the exact active tab whose unchanged
// source was read back. Never use closeDocument as a way to discard edits.
const q=req.input, binding=q.binding;
const prior=binding?.tab_id;
const reject={state:"rejected",phase:"precondition",saved:false,closed:false,reopened:false};
const currentBefore={...await currentDocument()};
if (!binding || !validActive(currentBefore) || currentBefore.uuid!==q.document_id ||
    prior!==currentBefore.tabId || !["save","save_reopen","save_close"].includes(q.kind)) return reject;
const expired=()=>Date.now()>=q.expires*1000;
const expected=async ()=>{
    const raw=await eda.sys_FileManager.getDocumentSource();
    if(!raw || guardSource(raw,q.document_id,binding.doc_type,true)!==binding.guard) return null;
    return raw;
};
const state={state:"unknown",phase:"save",saved:null,closed:false,reopened:false,tab_id:prior,
    host_accepted:false,source_verified_before_close:false};
try {
    const source=await expected();
    if(!source || expired() || !await confirmSaveBinding(binding,true) || expired()) return reject;
    const ack=await (binding.doc_type==="SCH_PAGE"?eda.sch_Document:eda.pcb_Document).save();
    if (ack===false) return {...state,state:"save_failed",saved:false};
    if (ack!==true) return state;
    state.saved=true;state.host_accepted=true;
    state.phase="saved_readback";
    if (!await confirmSaveBinding(binding,true)) return state;
    const observed=await expected();
    if (!observed || source.slice(source.indexOf("\n")+1)!==observed.slice(observed.indexOf("\n")+1)
        || !await sameActive(currentBefore)) return state;
    state.source_verified_before_close=true;
    if (q.kind==="save") return {...state,state:"verified",phase:"complete",source:observed};
    state.phase="before_close";
    if (expired() || !await confirmSaveBinding(binding,true) || expired()) return state;
    state.phase="close";state.closed=null;
    if (await desk.closeDocument(prior)!==true) return state;
    state.phase="closed_readback";
    if (!await sameProject()) return state;
    const closed=await tabInventory();
    if (!closed || closed.items.some(t=>t.id===q.document_id || t.tab_id===prior) ||
        closed.unbound.length || !closed.docs.has(q.document_id) ||
        !equal(closed.items.map(t=>[t.tab_id,t.id]).sort(),q.others.map(t=>[t.tab_id,t.id]).sort()))
        return state;
    state.closed=true;state.tab_id=null;
    if (q.kind==="save_close")
        return {...state,state:"verified",phase:"complete",source:observed};
    if (expired() || !await sameProject() || expired()) return state;
    state.phase="reopen";state.reopened=null;
    const tab=await desk.openDocument(q.document_id);
    if (!nonblank(tab)) return state;
    state.tab_id=tab;
    state.phase="wait_reopen";
    if (!await sameProject() || await desk.waitForDocumentReady(tab,6000)!==true) return state;
    state.phase="reopen_readback";
    const final=await tabInventory();
    if(!final || final.active?.id!==q.document_id || final.active.tab_id!==tab ||
       !sameDocument(final.active,q.document) || final.unbound.length ||
       !equal(final.items.filter(t=>t.tab_id!==tab).map(t=>[t.tab_id,t.id]).sort(),q.others.map(t=>[t.tab_id,t.id]).sort()))
        return state;
    state.reopened=true;
    const reopened=await expected();
    if (!reopened || !await sameActive(final.focus)) return state;
    return {...state,state:"verified",phase:"complete",source:reopened};
} catch {return state;}
