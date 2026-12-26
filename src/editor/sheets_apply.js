// Creating a page changes the active tab. readPage's same-tab postcondition
// applies only to preview. Check the precise allowed inventory delta here.
const rejectPage = {state:"rejected"};
const creatingPage = query.kind==="add_page";
const reorder=query.kind==="reorder_pages";
const expired = () => Date.now()>=query.expires*1000;
if(!await sheetReady()) return rejectPage;
const before = await inventory();
const original = sheetRow(before,page.uuid);
if(!original || version!==query.version || current.tabId!==query.tab ||
    JSON.stringify(before)!==JSON.stringify(query.list) || (!reorder && nameTaken(before,null)) ||
    original[3]!==query.schematic_id || expired() ||
    !await sheetIdentity(page.uuid,query.tab,original[2])) return rejectPage;
const source = await eda.sys_FileManager.getDocumentSource();
if(!source || guardSource(source,page.uuid,"SCH_PAGE")!==query.guard ||
    JSON.stringify(await inventory())!==JSON.stringify(before) ||
    !await sheetIdentity(page.uuid,query.tab,original[2]) || expired()) return rejectPage;

let id=page.uuid, tab=query.tab, created=false;
const uncertain = () => ({state:created?"partial":"unknown",id});
if(reorder) {
    if (typeof sheets.reorderSchematicPages!=="function") return rejectPage;
    const order=await pageOrder(before);
    if (!order || !sameRows(order.previous,query.previous_order) ||
        sameRows(order.previous,query.page_ids) || !sameRows(order.others,query.other_pages) ||
        !await sheetIdentity(page.uuid,query.tab,original[2]) || expired()) return rejectPage;
    try {
        if (await sheets.reorderSchematicPages(query.schematic_id,order.requested)!==true ||
            !await sheetReady()) return uncertain();
        for (const delay of [0,80,180,350,700]) {
            if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
            if (!await sheetIdentity(page.uuid,query.tab,original[2]) || !sameRows(await inventory(),before))
                return uncertain();
            const after=await pageOrder(before);
            if (!after || !sameRows(after.others,order.others)) return uncertain();
            if (!sameRows(after.previous,query.page_ids)) continue;
            const final=await eda.sys_FileManager.getDocumentSource();
            if (!final || guardSource(final,page.uuid,"SCH_PAGE")!==query.guard ||
                !sameRows((await pageOrder(before))?.previous,query.page_ids) ||
                !await sheetIdentity(page.uuid,query.tab,original[2])) return uncertain();
            return {state:"verified",id,schematic_id:query.schematic_id,name:original[2],
                opened_new_tab:false,verified:true,page_ids:after.previous};
        }
    } catch { return uncertain(); }
    return uncertain();
}
const check = async () => {
    const list=await inventory();
    const target=sheetRow(list,id);
    if(!target || target[3]!==query.schematic_id || nameTaken(list,id)) return null;
    const rest=rows=>JSON.stringify(rows.filter(r=>r[1]!==id));
    if(rest(list)!==rest(before)) return null;
    if(!await sheetIdentity(id,tab,target[2])) return null;
    return target;
};
// The tree and the active-tab model may publish the new name at different times.
// Recheck only reads. Never repeat a mutation even if its acknowledgement is lost.
const confirmedName = async () => {
    for (const pause of [0,60,120,240,480,800,1000]) {
        if(pause) await new Promise(resolve=>setTimeout(resolve,pause));
        const live=await active();
        if(live?.uuid!==id || live.tabId!==tab || live.parentProjectUuid!==uuid) return null;
        const row=await check();
        if(row?.[2]===query.name) return row;
    }
    return null;
};
try {
    if(creatingPage){
        id=await sheets.createSchematicPage(query.schematic_id);
        if(typeof id!=="string" || !id.trim() || before.some(r=>r[1]===id))
            return {state:"unknown"};
        created=true;
        if(!await sheetReady()) return uncertain();
        const doc=await active();
        tab=doc?.tabId;
        if(!tab || tab===query.tab) return uncertain();
        const added=await check();
        if(!added) return uncertain();
        // Never rename a page unless this call just added it to the intact tree.
        const fresh=await eda.sys_FileManager.getDocumentSource();
        // A newly created empty page can have no primitives yet.
        if(!fresh || !guardSource(fresh,id,"SCH_PAGE",true) || (await check())?.[2]!==added[2] ||
            expired()) return uncertain();
        if(added[2]!==query.name && await sheets.modifySchematicPageName(id,query.name)!==true)
            return uncertain();
    } else if(query.kind==="rename_page"){
        if(await sheets.modifySchematicPageName(id,query.name)!==true) return uncertain();
    } else return rejectPage;
    if(!await sheetReady()) return uncertain();
    const finalRow=await confirmedName();
    if(finalRow?.[2]!==query.name) return uncertain();
    return {state:"verified",id,name:finalRow[2],schematic_id:finalRow[3],
        verified:true,opened_new_tab:creatingPage};
} catch {
    return uncertain();
}
