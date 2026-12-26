return readPage(async () => {
    const change = query.change;
    let before = null;
    if (change.kind === "replace_text" || change.kind === "remove_text") {
        const item = await eda.sch_PrimitiveText.get(change.id);
        if (item?.primitiveId !== change.id) return {issue:"text_missing"};
        before = {id:item.primitiveId, text:item.content, x:item.x, y:item.y, rotation:item.rotation};
    }
    if (change.kind==="drawing") {
        const result=await inspectDrawing(change.edit);
        if (result.issue) return result;
        before=result.before;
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
    if(change.kind==="add_part" && !await pagePositionAvailable(pageEvidence(source),change))
        return {issue:"position_unavailable"};
    if(change.kind==="drawing" && change.edit.kind==="add_wire"){
        const status=pageEvidence(source)?.wirePathStatus(drawingPath(change.edit.points));
        if(status!=="clear") return {issue:status==="occupied"?"wire_conflict":"drawing_unavailable"};
    }
    return {source,guard:guardSource(source), tab:current.tabId, before};
});
