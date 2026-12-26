const q = req.input;
const active = () => eda.dmt_SelectControl.getCurrentDocumentInfo();
const first = {...await active()};
if (first?.documentType !== 3 || first.parentProjectUuid !== uuid)
    return {issue:"no_active_pcb"};
if (!first.tabId || !first.uuid || (q.pcb_id != null && q.pcb_id !== first.uuid))
    return {issue:"pcb_changed"};
const pcb = await eda.dmt_Pcb.getCurrentPcbInfo();
const sameTab = async () => {
    const now = await active();
    return now?.documentType === 3 && now.parentProjectUuid === uuid &&
        now.uuid === first.uuid && now.tabId === first.tabId;
};
if (pcb?.uuid !== first.uuid || pcb.parentProjectUuid !== uuid || !(await sameTab()))
    return {issue:"pcb_changed"};
const page = rows => {
    const items = rows.slice(q.offset, q.offset + q.limit);
    const end = q.offset + items.length;
    return {items, total:rows.length, offset:q.offset, next_offset:end < rows.length ? end : null};
};
const readPcb = async (read,writing=false) => {
    const result = !writing && q.include_revision===true ?
        await readWithRevision(read,pcb.uuid,"PCB") : await read();
    if (!await sameTab().catch(()=>false)) {
        if (!writing) return {issue:"pcb_changed"};
        const {id,accepted,applied,saved,phase}=result;
        return {pcb:{id:pcb.uuid},state:"unknown",verified:false,id,accepted,applied,saved,phase};
    }
    return {pcb:{id:pcb.uuid, name:pcb.name, board_name:pcb.parentBoardName ?? null}, ...result};
};
