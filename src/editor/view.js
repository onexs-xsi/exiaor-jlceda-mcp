const c=q.change;
const requested=c.kind==="set_selection"?[...c.ids].sort():c.kind==="clear_selection"?[]:null;
if (q.expected_ids && !equal(q.expected_ids,firstSelection)) return {issue:"selection_changed"};
if (c.kind==="fit_selection" && !firstSelection.length) return {issue:"nothing_selected"};
if (requested?.length) {
    // Never clear the user's selection to discover whether a supplied ID exists.
    // Require a unique current document record before the first UI operation.
    const candidates=new Map(requested.map(id=>[id,0]));
    try {
        const source=await eda.sys_FileManager.getDocumentSource();
        const {body}=sourceDocument(source,focus.uuid,schematic?"SCH_PAGE":"PCB");
        for (const line of body.trimEnd().split("\n")) {
            if (!line.trim()) continue;
            const header=sourceHeaderObject(sourceFields(line)[0]);
            if (header.type==="DOCHEAD") throw Error();
            if (candidates.has(header.id)) {
                const type=header.type;
                if (!nonblank(type) || /^(META|CANVAS|LAYER|NET|RULE|DOCTYPE|PCB_CONFIG)$/.test(type)) throw Error();
                candidates.set(header.id,candidates.get(header.id)+1);
            }
        }
        if ([...candidates.values()].some(n=>n!==1)) return {issue:"primitive_missing"};
    } catch { return {issue:"primitive_missing"}; }
}
if (!await sameActive(focus) || !equal(await selected(),firstSelection) || !await sameActive(focus))
    return {issue:"selection_changed"};
let phase="check", dispatched=false, confirmed=false, zoomed=null, region=null, after=null;
const result=(ok)=>({
    ...meta,kind:c.kind,state:ok?"verified":"unknown",verified:ok,phase,dispatched,
    previous_count:firstSelection.length,selected_count:after?.length??null,selection_matches:confirmed,
    zoom_accepted:zoomed,region,edited:false,saved:false
});
try {
    if (requested && !equal(firstSelection,requested)) {
        if (firstSelection.length) {
            phase="clear";dispatched=true;
            if (await selection.clearSelected()!==true || !await sameActive(focus) || !equal(await selected(),[]))
                return result(false);
        }
        if (requested.length) {
            phase="select";
            if (!await sameActive(focus)) return result(false);
            dispatched=true;
            if (await selection.doSelectPrimitives(requested)!==true) return result(false);
        }
    }
    phase="read_selection";
    after=await selected();
    if (!after || !equal(after,requested??firstSelection) || !await sameActive(focus)) return result(false);
    confirmed=true;
    if (c.kind==="fit_all" || c.kind==="fit_selection" || c.kind==="fit_region" || c.zoom===true) {
        phase="zoom";dispatched=true;
        if (c.kind==="fit_region") {
            zoomed=await desk.zoomToRegion(c.left,c.right,c.top,c.bottom,focus.tabId)===true;
        } else {
            const box=c.kind==="fit_all"?await desk.zoomToAllPrimitives(focus.tabId)
                :await desk.zoomToSelectedPrimitives(focus.tabId);
            zoomed=!!box && [box.left,box.right,box.top,box.bottom].every(Number.isFinite);
            if (zoomed) region={left:box.left,right:box.right,top:box.top,bottom:box.bottom};
        }
        if (!zoomed || !await sameActive(focus)) return result(false);
        after=await selected();
        confirmed=!!after && equal(after,requested??firstSelection);
        if (!confirmed || !await sameActive(focus)) return result(false);
    }
    phase="complete";return result(true);
} catch {return result(false);}
