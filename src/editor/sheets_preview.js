return readPage(async ()=>{
    if(!await sheetReady()) return {issue:"page_changed"};
    const list=await inventory();
    const old=sheetRow(list,page.uuid);
    if(!old || page.name!==old[2] || old[3]!==query.schematic_id ||
        !await sheetIdentity(page.uuid,current.tabId,old[2])) return {issue:"page_changed"};
    const reorder=query.kind==="reorder_pages";
    let order;
    if(reorder) {
        order=await pageOrder(list);
        if(!order || sameRows(order.previous,query.page_ids) ||
            typeof sheets.reorderSchematicPages!=="function") return {issue:"invalid_order"};
    } else if(nameTaken(list,null)) return {issue:"page_name_conflict"};
    const source=await eda.sys_FileManager.getDocumentSource();
    if(!source) return {issue:"no_source"};
    return {source,guard:guardSource(source,page.uuid,"SCH_PAGE"),tab:current.tabId,list,
        ...(reorder?{previous_order:order.previous,other_pages:order.others}:{})};
});
