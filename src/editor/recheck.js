// Bracket the source with the active document and project identity. Reading
// a receipt never reopens a tab or attempts a compensating edit.
const q=req.input;
const start={...await currentDocument()};
if (!validActive(start) || start.uuid!==q.document_id ||
    start.documentType!==(q.kind==="page"?1:3)) return {issue:"active_changed"};
const read=async()=>{
    const source=await eda.sys_FileManager.getDocumentSource();
    const guard=guardSource(source,q.document_id,q.kind==="page"?"SCH_PAGE":"PCB");
    return {source,guard};
};
const before=await read();
const document=q.kind==="page"?await eda.dmt_Schematic.getCurrentSchematicPageInfo():await eda.dmt_Pcb.getCurrentPcbInfo();
if (!document || document.uuid!==q.document_id || (q.kind==="pcb" && document.parentProjectUuid!==uuid) ||
    !nonblank(document.name) || !await sameActive(start)) return {issue:"active_changed"};
let page_order=null;
if (q.schematic_id!=null) {
    if (document.parentSchematicUuid!==q.schematic_id) return {issue:"active_changed"};
    const siblings=async()=>{
        const rows=await eda.dmt_Schematic.getAllSchematicPagesInfo();
        if (!Array.isArray(rows)) return null;
        if(q.group!=null){
            const parents=await eda.dmt_Schematic.getAllSchematicsInfo();
            const matched=parents?.filter(p=>p.uuid===q.schematic_id);
            if(matched?.length!==1||matched[0].parentProjectUuid!==uuid||
                !q.group.every(id=>{
                    const found=rows.filter(p=>p.uuid===id);
                    return found.length===1 && found[0].parentSchematicUuid===q.schematic_id;
                }))return null;
        }
        const order=rows.filter(p=>p.parentSchematicUuid===q.schematic_id).map(p=>p.uuid);
        if (!order.includes(q.document_id)||!order.every(nonblank)||new Set(order).size!==order.length) return null;
        return order;
    };
    page_order=await siblings();
    if(!page_order || !equal(page_order,await siblings())) return {issue:"active_changed"};
}
const after=await read();
if (!await sameActive(start) || after.guard!==before.guard ||
    before.source.slice(before.source.indexOf("\n")+1)!==after.source.slice(after.source.indexOf("\n")+1))
    return {issue:"active_changed"};
return {source:after.source,page_order,document:{id:document.uuid,name:document.name,
    kind:q.kind,tab_id:start.tabId},observed_at:new Date().toISOString()};
