return readPcb(async () => {
    const rejected = () => ({state:"rejected", phase:"precondition", accepted:false, applied:false, saved:false, verified:false});
    const matches = async () => {
        const who = await eda.dmt_Project.getCurrentProjectInfo();
        return who?.uuid === uuid && who.friendlyName === friendlyName && await sameTab();
    };
    const stamp = async () => {
        const source = await eda.sys_FileManager.getDocumentSource();
        return typeof source === "string" && source.length ? guardSource(source, pcb.uuid, "PCB") : null;
    };
    if (first.tabId !== q.tab || version !== q.version || !(await matches())) return rejected();
    const live = await inspectChange(q.change);
    if (live.issue || !pcbEqual(live.before, q.before) || !(await matches())) return rejected();
    const initial=await eda.sys_FileManager.getDocumentSource();
    if (typeof initial!=="string" || guardSource(initial,pcb.uuid,"PCB")!==q.guard ||
        !(await matches()) || Date.now() >= q.expires * 1000) return rejected();
    let id = null, accepted = null, applied = null, saved = false, phase = "mutation";
    let delta=null;
    const unknown = () => ({state:"unknown", id, accepted, applied, saved, verified:false, phase,delta});
    try {
        const receipt = await applyChange(q.change, live.before, q.expires);
        if (!receipt) return unknown();
        id = receipt.id;
        accepted = true;
        phase = "readback";
        if (!(await matches())) return unknown();
        if (!(await verifyChange(q.change, id, live.before)) || !(await matches()))
            return unknown();
        phase="document_delta";
        let changedStamp=null;
        for (const pause of [0,100,250]) {
            if (pause) await new Promise(resolve=>setTimeout(resolve,pause));
            if (!(await matches())) return unknown();
            const source=await eda.sys_FileManager.getDocumentSource();
            if (typeof source!=="string" || !source) return unknown();
            const mark=guardSource(source,pcb.uuid,"PCB");
            const evidence={};
            if (pcbDelta(q.change,id,initial,source,evidence)) {delta=evidence;changedStamp=mark;break;}
            if (mark!==q.guard) return unknown();
        }
        if (!changedStamp || !(await matches())) return unknown();
        applied = true;
        if (q.save) {
            phase = "before_save";
            if (await stamp() !== changedStamp || !(await matches())) return unknown();
            phase = "save";
            saved = null;
            const ok = await eda.pcb_Document.save();
            if (ok === false) return {state:"save_failed", id, accepted, applied, saved:false, verified:false, phase,delta};
            if (ok !== true) return unknown();
            saved = true;
            phase = "saved_readback";
            if (!(await matches()) || !(await verifyChange(q.change, id, live.before)) ||
                !(await matches()) || await stamp() !== changedStamp) return unknown();
        }
        return {state:"verified", id, accepted, applied, saved, verified:true, phase:"complete",delta};
    } catch {
        return unknown();
    }
},true);
