// A review explicitly requests a focus change. Only activate verified,
// already-open tabs under this parent, and leave the original tab selected.
// Never issue close/open/discard commands here, even on an interrupted tour.
const request=req.input, origin=request.binding, main=origin.document_id;
const started=Date.now();
const expires=()=> Date.now()>=request.expires*1000;
let phase="start",saved=false,dispatched=false;
const deadline=()=>{
    if(Date.now()-started<=16500)return false;
    phase=dispatched?"readback_deadline":"precondition_deadline";
    return true;
};
// A previous visit is not evidence of the active focus after a later native
// call. Only a successful final binding check can confirm restoration.
const response=(state,extra={})=>({state,phase,saved,dispatched,active_restored:null,...extra});
// editor::run caps the complete CLI response at 16 MiB. Measure the UTF-8
// JSON for all returned source, guards, identifiers and metadata together.
// Reserve another MiB for the external envelope and serializer overhead.
const replyBudget=15*1024*1024;
const replyBytes=value=>{
    const json=JSON.stringify(value);
    return json.length>replyBudget ? Infinity : new TextEncoder().encode(json).byteLength;
};
const tooLarge=()=>{
    phase=dispatched?"readback_limit":"reply_limit";
    return null;
};
const fitsReply=(pages,source)=>{
    const data={...response("verified"),phase:"complete",saved:true,dispatched:true,
        active_restored:true,pages,source};
    return replyBytes({editor_version:version,project:friendlyName,project_id:uuid,data})<=replyBudget;
};
const sameTable=(a,b)=>{
    if(!a||!b||a.unbound.length||b.unbound.length)return false;
    const mapping=s=>s.items.map(({kind,id,name,schematic_id,tab_id})=>[kind,id,name,schematic_id,tab_id]);
    return equal(mapping(a),mapping(b));
};
let baseline=null;
const visit=async(checks)=>{
    if(deadline())return null;
    if (!await confirmSaveBinding(origin,true))return null;
    const first=await tabInventory();
    if(!first || first.unbound.length || tabKey(first)!==origin.tab_key ||
        baseline && !sameTable(first,baseline) || first.active?.kind!=="page" ||
        first.active.tab_id!==origin.tab_id || first.active.id!==main)return null;
    baseline=first;
    const sibling=first.items.filter(t=>t.kind==="page" && t.schematic_id===first.active.schematic_id);
    const rows=sibling.filter(t=>!t.active);
    if(!rows.length || sibling.length>12 || new Set(sibling.map(t=>t.id)).size!==sibling.length ||
        !equal([main,...rows.map(t=>t.id)],request.page_ids))return null;
    let last=first,transferred=0,restored=true;
    const samples=[];
    const activate=async tab=>{
        if(!await sameActive(last.focus))return false;
        const snapshot=await tabInventory();
        if(!sameTable(first,snapshot) || snapshot.active?.tab_id!==last.active.tab_id ||
            !await sameActive(last.focus))return false;
        // Finish a restoration or a post-save readback even if the deadline
        // elapsed. Do not start a new pre-save visit with an expired plan.
        if(tab.tab_id!==origin.tab_id && (deadline() || !dispatched && expires()))return false;
        restored=false;
        if(await desk.activateDocument(tab.tab_id)!==true || !await sameProject() ||
            await desk.waitForDocumentReady(tab.tab_id,2000)!==true)return false;
        const current=await tabInventory();
        if(!sameTable(first,current) || !sameDocument(tab,current.active) || tab.tab_id!==current.active?.tab_id)return false;
        last=current;
        restored=current.active.tab_id===origin.tab_id;
        return true;
    };
    try {
        for(const tab of rows) {
            if(deadline()||!await activate(tab))return null;
            const source=await eda.sys_FileManager.getDocumentSource();
            if(!source||!await sameActive(last.focus))return null;
            const guard=guardSource(source,tab.id,"SCH_PAGE");
            const reread=await eda.sys_FileManager.getDocumentSource();
            if(!reread || guard!==guardSource(reread,tab.id,"SCH_PAGE") ||
                source.slice(source.indexOf("\n")+1)!==reread.slice(reread.indexOf("\n")+1) ||
                !await sameActive(last.focus))return null;
            if(checks) {
                const check=checks[samples.length];
                if(check?.id!==tab.id || check.tab_id!==tab.tab_id || check.guard!==guard)return null;
            }
            // Bound accumulated sibling samples with the same reply budget.
            // The active page and the complete envelope are checked below.
            transferred+=replyBytes(reread);
            if(transferred>replyBudget)return tooLarge();
            samples.push({id:tab.id,tab_id:tab.tab_id,guard,source:reread});
        }
    } finally {
        // If the user has changed focus or the inventory changed, leave it
        // alone. Reactivation is permitted only from the last tab we selected.
        if(!restored && last.active?.id!==main && await sameActive(last.focus))
            await activate(first.active);
    }
    if(!restored || samples.length!==rows.length || checks && samples.length!==checks.length ||
        !await confirmSaveBinding(origin,true))return null;
    const source=await eda.sys_FileManager.getDocumentSource();
    if(!source || guardSource(source,main,"SCH_PAGE")!==origin.guard || !await sameActive(first.focus))return null;
    if(!fitsReply(samples,source))return tooLarge();
    return {pages:samples,source};
};

try {
    if(request.mode==="review") {
        phase="review";
        const checked=await visit(null);
        if (!checked || expires())return response("interrupted");
        phase="complete";
        return response("reviewed",{pages:checked.pages,active_restored:true});
    }
    phase="precondition";
    if(request.mode!=="save" || !Array.isArray(request.checks) ||
        expires() || !await visit(request.checks) || deadline() || expires() ||
        !await confirmSaveBinding(origin,true) || deadline() || expires())return response("rejected");
    phase="save";dispatched=true;saved=null;
    const ok=await eda.sch_Document.save();
    if(ok===false){saved=false;return response("save_failed");}
    if(ok!==true)return response("unknown");
    saved=true;
    phase="readback";
    const readback=await visit(request.checks);
    if(!readback || !await confirmSaveBinding(origin,true))return response("unknown");
    phase="complete";
    return response("verified",{...readback,active_restored:true});
} catch {
    return response(dispatched?"unknown":"interrupted");
}
