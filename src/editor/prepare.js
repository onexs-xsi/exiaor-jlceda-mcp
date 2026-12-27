return readPage(async () => {
    const change = query.change;
    let before = null;
    let reviewed;
    if (change.kind === "replace_text" || change.kind === "remove_text") {
        const item = await eda.sch_PrimitiveText.get(change.id);
        if (item?.primitiveId !== change.id) return {issue:"text_missing"};
        if(change.kind==="remove_text" && (!drawingUnlocked(item) || item.parentPrimitiveId)) return {issue:"item_source_conflict"};
        before = {id:item.primitiveId, text:item.content, x:item.x, y:item.y, rotation:item.rotation};
    }
    if (change.kind==="drawing") {
        const result=await inspectDrawing(change.edit);
        if (result.issue) return result;
        before=result.before;
        reviewed=result.source;
    }
    if (change.kind==="replace_part") {
        const result=await inspectReplacement(change);
        if(result.issue) return result;
        before=result.before;
    }
    if (isPartChange(change)) {
        const result=await inspectPart(change);
        if (result.issue) return result;
        before=result.before;
    }
    const source = await eda.sys_FileManager.getDocumentSource();
    if (!source) return {issue:"no_source"};
    if(["replace_text","remove_text","update_part","remove_part"].includes(change.kind)){
        const issue=existingItemIssue(change,before,source);
        if(issue) return {issue};
        if(change.kind==="update_part" && changesPartPose(change,before) &&
            (!await isolatedPartPose(change,before,source) ||
            !samePageSource(source,await eda.sys_FileManager.getDocumentSource())))return {issue:"part_pose_contact"};
        if(removesPageItem(change) && (!await inspectedItemRemoval(change,before,source) ||
            !samePageSource(source,await eda.sys_FileManager.getDocumentSource()))) return {issue:"item_source_conflict"};
    }
    if(change.kind==="drawing" && change.edit.kind==="rename_wire" &&
        change.edit.net===before?.net) return {issue:"no_change"};
    if(reviewed!==undefined && !samePageSource(reviewed,source)) return {issue:"connection_unavailable"};
    if(change.kind==="add_part"){
        try{if(!drawingRecords(source,true))return {issue:"item_source_conflict"};}
        catch{return {issue:"item_source_conflict"};}
        if(!await pagePositionAvailable(pageEvidence(source),change))return {issue:"position_unavailable"};
    }

    const scope=query.save?await saveScene(page.uuid,source):null;
    if(query.save && !scope) return {issue:"save_scope_changed"};
    return {source,guard:guardSource(source), tab:current.tabId, before,summary:scope?.summary,binding:scope?.binding};
});
