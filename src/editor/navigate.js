const q=req.input;
const scene=await tabInventory();
if (!scene || tabKey(scene)!==q.binding || !sameDocument(scene.docs.get(q.document.id),q.document))
    return {issue:"tabs_changed"};
const action=q.change;
const target=q.document;
const before=scene.active;
const found=scene.items.filter(i=>i.id===target.id);
const activate=action.kind==="activate_tab";
const wanted=activate?found.find(t=>t.tab_id===action.tab_id):found[0];
if (activate && !wanted || !activate && found.length>1) return {issue:"tab_conflict"};
if (!activate && action.kind!=="open_document") return {issue:"bad_action"};
if (!await sameActive(scene.focus)) return {issue:"tabs_changed"};
let tab=wanted?.tab_id??null, phase="check", dispatched=false, ready=false;
const report=(verified,active=null)=>({
    kind:action.kind,previous:before,requested:target,active,
    state:verified?"verified":"unknown",verified,dispatched,phase,ready,
    tab_id:tab,edited:false,saved:false
});
try {
    if (!wanted) {
        phase="open";dispatched=true;
        tab=await desk.openDocument(target.id);
        if (!nonblank(tab)) {tab=null;return report(false);}
    } else if (!wanted.active) {
        phase="activate";dispatched=true;
        if (await desk.activateDocument(tab)!==true) return report(false);
    }
    phase="wait_ready";
    if (!await sameProject() || await desk.waitForDocumentReady(tab,5000)!==true) return report(false);
    ready=true;
    phase="read_back";
    const after=await tabInventory();
    if (!after || !sameDocument(after.docs.get(target.id),target) ||
        after.active?.tab_id!==tab || after.active?.id!==target.id) return report(false);
    if (scene.items.some(t=>!after.items.some(a=>a.tab_id===t.tab_id && a.id===t.id))) return report(false);
    const doc=target.kind==="page" ? await eda.dmt_Schematic.getCurrentSchematicPageInfo()
        : await eda.dmt_Pcb.getCurrentPcbInfo();
    if (!doc || doc.uuid!==target.id || doc.name!==target.name ||
        (target.kind==="page"?doc.parentSchematicUuid!==target.schematic_id:doc.parentProjectUuid!==uuid) ||
        !await sameActive(after.focus)) return report(false);
    phase="complete";
    return report(true,after.active);
} catch { return report(false); }
