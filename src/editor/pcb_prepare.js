return readPcb(async () => {
    const source = await eda.sys_FileManager.getDocumentSource();
    if (typeof source !== "string" || !source) return {issue:"no_source"};
    const inspected = await inspectChange(q.change, source);
    if (inspected.issue) return inspected;
    if ((pcbCreatesNamedNet(q.change) || inspected.before?.may_remove_unused_named_net!==undefined) && (!await sameTab() ||
        !sameNativeSource(source,await eda.sys_FileManager.getDocumentSource(),pcb.uuid,"PCB") ||
        !await sameTab())) return {issue:"pcb_changed"};
    if(inspected.route_constraints){
        const document=raw=>{
            const {meta,head,body}=sourceDocument(raw,pcb.uuid,"PCB");
            for(const name of ["client","version","updateTime"]) delete head[name];
            return {meta,head,body};
        };
        try {
            if(!await sameTab() || !pcbEqual(document(source),document(await eda.sys_FileManager.getDocumentSource())))
                return {issue:"pcb_changed"};
        } catch {return {issue:"pcb_changed"};}
    }
    const scope=q.save?await saveScene(pcb.uuid,source):null;
    if (q.save && !scope) return {issue:"save_scope_changed"};
    return {source,summary:scope?.summary,binding:scope?.binding, guard:guardSource(source, pcb.uuid, "PCB"), tab:first.tabId,
        before:inspected.before,...(inspected.route_constraints?{route_constraints:inspected.route_constraints}:{})};
});
