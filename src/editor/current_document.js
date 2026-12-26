const q=req.input;
const focus={...await currentDocument()};
if (!validActive(focus) || (q.document_id!=null && focus.uuid!==q.document_id) ||
    (q.tab_id!=null && focus.tabId!==q.tab_id)) return {issue:"active_changed"};
const schematic=focus.documentType===1;
const doc=schematic?await eda.dmt_Schematic.getCurrentSchematicPageInfo():await eda.dmt_Pcb.getCurrentPcbInfo();
if (!nonblank(doc?.uuid) || doc.uuid!==focus.uuid || !nonblank(doc.name) ||
    (schematic ? !nonblank(doc.parentSchematicUuid) : doc.parentProjectUuid!==uuid) || !await sameActive(focus)) return {issue:"active_changed"};
const meta={
    document:{kind:schematic?"page":"pcb",id:focus.uuid,name:doc.name,tab_id:focus.tabId},
    units:schematic?"10 mil":"mil"
};
