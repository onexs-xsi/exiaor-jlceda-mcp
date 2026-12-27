// One read-only observation. Inventory ownership must agree with the active
// getter, not just the document title. No navigation or mutation is needed.
const observeStructure=async readAnchor=>{
    const active={...await currentDocument()};
    if(!validActive(active) || active.uuid!==q.document_id ||
        active.documentType!==(q.kind==="page"?1:3) || !usable(active.tabId) ||
        !await ready() || !await sameActive(active)) return {issue:"active_changed"};
    const list=await inventory(), anchor=byId(list,active.uuid);
    if(!anchor || anchor[0]!==q.kind || !await sameActive(active)) return {issue:"structure_ambiguous"};
    const current=await readAnchor();
    if(current.issue || current.document.tab_id!==active.tabId || current.document.name!==anchor[2])
        return {issue:"active_changed"};
    const doc=q.kind==="page"?await schemes.getCurrentSchematicPageInfo():await pcbs.getCurrentPcbInfo();
    const parent=byId(list,anchor[3]);
    if(doc?.uuid!==active.uuid || doc.name!==anchor[2] ||
        doc.parentProjectUuid!=null && doc.parentProjectUuid!==uuid ||
        (q.kind==="page"?doc.parentSchematicUuid!==anchor[3]:
            doc.parentProjectUuid!==uuid || doc.parentBoardName!==undefined && (doc.parentBoardName??"")!==(parent?.[2]??"")) ||
        !await sameActive(active) || !equal(list,await inventory()) || !await sameActive(active))
        return {issue:"structure_changed"};
    return {source:current.source,list,document:current.document,
        observed_at:new Date().toISOString()};
};
