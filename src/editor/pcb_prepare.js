return readPcb(async () => {
    const source = await eda.sys_FileManager.getDocumentSource();
    if (typeof source !== "string" || !source) return {issue:"no_source"};
    const inspected = await inspectChange(q.change, source);
    if (inspected.issue) return inspected;
    return {source, guard:guardSource(source, pcb.uuid, "PCB"), tab:first.tabId, before:inspected.before};
});
