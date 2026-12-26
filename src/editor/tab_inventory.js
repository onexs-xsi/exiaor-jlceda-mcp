const inventory = async () => {
    const [parents,pages,pcbs] = await Promise.all([
        eda.dmt_Schematic.getAllSchematicsInfo(),
        eda.dmt_Schematic.getAllSchematicPagesInfo(),
        eda.dmt_Pcb.getAllPcbsInfo()
    ]);
    if (![parents,pages,pcbs].every(Array.isArray)) return null;
    const docs=new Map(), names=new Map();
    for (const p of parents) {
        if (p?.parentProjectUuid!==uuid || !nonblank(p.uuid) || !nonblank(p.name) || names.has(p.uuid)) return null;
        names.set(p.uuid,p.name);
    }
    for (const [kind,rows] of [["page",pages],["pcb",pcbs]]) {
        for (const d of rows) {
            if (!nonblank(d?.uuid) || !nonblank(d.name) || docs.has(d.uuid) || names.has(d.uuid)) return null;
            if (kind==="page" ? !names.has(d.parentSchematicUuid) : d.parentProjectUuid!==uuid) return null;
            docs.set(d.uuid, {kind,id:d.uuid,name:d.name,
                schematic_id:kind==="page"?d.parentSchematicUuid:null});
        }
    }
    return docs;
};
const tabInventory = async () => {
    const active={...await currentDocument()};
    if (active.parentProjectUuid!=null && active.parentProjectUuid!==uuid) return null;
    const docs=await inventory();
    if (!docs) return null;
    // Construct whole native tab keys from verified UUIDs only. Never split
    // an incoming tab ID or infer a document from a title or substring.
    const nativeTabs=new Map();
    if (nonblank(uuid) && !uuid.includes("@")) {
        for (const [id,doc] of docs) {
            if (id.includes("@")) continue;
            const key=id+"@"+uuid;
            if (!docs.has(key)) nativeTabs.set(key,doc);
        }
    }
    const root=await desk.getSplitScreenTree();
    const pending=[root], seen=new Set(), items=[], unbound=[];
    let examined=0;
    while (pending.length) {
        const node=pending.pop();
        if (!node || ++examined>2048) return null;
        // A branch with empty tabs can be returned by some layouts.
        if (Array.isArray(node.children) && node.children.length) {
            if (node.tabs?.length || node.children.length>1024) return null;
            pending.push(...node.children.slice().reverse());
            continue;
        }
        if (!Array.isArray(node.tabs)) return null;
        for (const t of node.tabs) {
            if (!nonblank(t?.tabId) || seen.has(t.tabId) || seen.size>=4096) return null;
            seen.add(t.tabId);
            const selected=validActive(active) && t.tabId===active.tabId;
            const native=nativeTabs.get(t.tabId);
            const declared=t.data?.doctype;
            const sheetId=t.data?.["data-model-sheet-uuid"];
            const schematicId=t.data?.["data-schematic-uuid"];
            // Non-drawing tabs may coexist with a schematic. A tab naming a
            // known page/board cannot silently disappear from the save scope
            // because its type is missing, malformed or contradictory.
            if (t.documentType!==1 && t.documentType!==3) {
                if (selected || native || docs.has(t.documentUuid) || docs.has(t.tabId) ||
                    docs.has(sheetId) || declared===1 || declared===3) return null;
                continue;
            }
            const kind=t.documentType===1?"page":"pcb";
            if ((declared!=null && declared!==t.documentType) || (native && native.kind!==kind)) return null;
            const ids=new Set();
            if (selected) ids.add(active.uuid);
            if (nonblank(t.documentUuid)) ids.add(t.documentUuid);
            if (!t.tabId.includes("@") && docs.has(t.tabId)) ids.add(t.tabId);
            // Split-screen tabs can omit documentUuid. Their tab IDs are
            // opaque even when a document UUID happens to be a substring.
            if (t.documentType===1 && nonblank(sheetId) && nonblank(schematicId) &&
                t.data.pid===uuid) ids.add(sheetId);
            if (t.documentType!==1 && docs.has(sheetId)) return null;
            // Unlike pages, a PCB tab may lack any explicit document UUID.
            // Its composite key alone is insufficient to bind an inactive tab.
            if (native && kind==="pcb" && t.data?.pid===uuid && declared===t.documentType)
                ids.add(native.id);
            if (ids.size>1) return null;
            const doc=docs.get([...ids][0]);
            if (doc && (doc.kind!==kind || (native && native.id!==doc.id))) return null;
            const foreignProject = t.parentProjectUuid!=null && t.parentProjectUuid!==uuid ||
                t.data?.pid!=null && t.data.pid!==uuid;
            const foreignPage = t.documentType===1 && (
                sheetId!=null && sheetId!==doc?.id ||
                schematicId!=null && schematicId!==doc?.schematic_id
            );
            if (!doc || foreignProject || foreignPage) {
                if (selected) return null;
                // The opaque ID participates in the handoff only. Never expose
                // unverified titles or document IDs to the caller.
                unbound.push([t.documentType,t.tabId]);
                continue;
            }
            if (selected && active.documentType!==t.documentType) return null;
            items.push({...doc,tab_id:t.tabId,active:selected});
        }
    }
    const selected=items.find(item=>item.active)??null;
    if ((active.documentType===1 || active.documentType===3) && !selected) return null;
    if (!await sameActive(active)) return null;
    return {items,active:selected,unbound,docs,focus:active};
};
const sameDocument = (a,b) => !!a && !!b && ["kind","id","name","schematic_id"].every(field=>a[field]===b[field]);
const tabKey = scene => JSON.stringify([scene.items,scene.unbound,currentKey(scene.focus)]);
const tabSummary = scene => ({
    active:scene.active,items:scene.items,
    unresolved_page_tabs:scene.unbound.filter(t=>t[0]===1).length,
    unresolved_pcb_tabs:scene.unbound.filter(t=>t[0]===3).length
});
