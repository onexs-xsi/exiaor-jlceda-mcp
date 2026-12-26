// The native client does not expose a transactional dirty-page list. Report
// a conservative set of open editing tabs, independent of unsaved flags.
const saveScene = async (documentId, raw=null) => {
    const scene=await tabInventory();
    const current=scene?.active;
    if (!current || current.id!==documentId) return null;
    const type=current.kind==="page"?"SCH_PAGE":"PCB";
    const source=raw??await eda.sys_FileManager.getDocumentSource();
    if (!source) return null;
    const final=await tabInventory();
    if (!final || tabKey(final)!==tabKey(scene)) return null;
    const guard=guardSource(source,documentId,type,true);
    const related=scene.items.filter(t=>current.kind==="page" ?
        t.kind==="page" && t.schematic_id===current.schematic_id : t.id===documentId);
    const all=tabSummary(scene);
    const duplicate=scene.items.filter(t=>t.id===documentId).length!==1;
    const open_pages=all.unresolved_page_tabs;
    const open_pcbs=all.unresolved_pcb_tabs;
    // A page save may also include other open pages of its parent schematic.
    // A manufacturing export may have a wider scope, so retain both counts.
    const isolated=!duplicate && related.length===1 && (current.kind==="page"?open_pages:open_pcbs)===0;
    const binding={tab_key:tabKey(scene),tab_id:current.tab_id,document_id:documentId,
        doc_type:type,guard,version};
    return {source,binding,summary:{
        active:current,open_documents:all.items,related_documents:related,
        unresolved_page_tabs:open_pages,unresolved_pcb_tabs:open_pcbs,
        same_document_multiple_tabs:duplicate,isolated,
        all_tabs_identified:open_pages+open_pcbs===0 && !duplicate,
        other_sources_verified:false,unsaved_changes_known:false
    }};
};
const confirmSaveBinding=async (expected,checkSource=false)=>{
    if (!expected || expected.version!==version || !nonblank(expected.document_id) || !nonblank(expected.tab_key))
        return false;
    try {
        const scene=await tabInventory(), doc=scene?.active;
        if (!doc || doc.id!==expected.document_id || doc.tab_id!==expected.tab_id ||
            (doc.kind==="page"?"SCH_PAGE":"PCB")!==expected.doc_type ||
            tabKey(scene)!==expected.tab_key) return false;
        if (checkSource) {
            const source=await eda.sys_FileManager.getDocumentSource();
            if (!source || guardSource(source,doc.id,expected.doc_type,true)!==expected.guard) return false;
            const after=await tabInventory();
            if (!after || tabKey(after)!==expected.tab_key) return false;
        }
        return await sameActive(scene.focus);
    } catch { return false; }
};
