const active = () => eda.dmt_SelectControl.getCurrentDocumentInfo();
const current = {...await active()};
const [boards, schematics, pages, pcbs] = await Promise.all([
    eda.dmt_Board.getAllBoardsInfo(), eda.dmt_Schematic.getAllSchematicsInfo(),
    eda.dmt_Schematic.getAllSchematicPagesInfo(), eda.dmt_Pcb.getAllPcbsInfo()
]);
const now = await active();
if (["uuid","tabId","parentProjectUuid","documentType"].some(k => current[k] !== now?.[k]) ||
    ![boards,schematics,pages,pcbs].every(Array.isArray) ||
    [boards,schematics,pcbs].some(rows => rows.some(x => x?.parentProjectUuid !== uuid)) ||
    pages.some(p => !p || p.parentProjectUuid != null && p.parentProjectUuid !== uuid))
    return null;

// A board name is only a cross-check. If two boards claim the same child, or
// the two native views disagree, leave that parent unknown without guessing.
const links = new Map();
for (const board of boards) {
    for (const kind of ["schematic","pcb"]) {
        const child = board[kind];
        if (!child?.uuid) continue;
        links.set(child.uuid, links.has(child.uuid) ? null : {kind,board,child});
    }
}
const boardId = (kind,x) => {
    const link = links.get(x.uuid);
    if (!link || link.kind !== kind) return null;
    const {board,child} = link;
    if (x.parentBoardName !== board.name ||
        child.parentBoardName != null && child.parentBoardName !== board.name ||
        child.parentProjectUuid != null && child.parentProjectUuid !== uuid ||
        child.name != null && child.name !== x.name ||
        child.itemType != null && x.itemType != null && child.itemType !== x.itemType) return null;
    return board.uuid;
};
const row = (kind,x,parent_id) => ({kind,id:x.uuid,name:x.name,parent_id});
const active_kind = now?.parentProjectUuid !== uuid ? null :
    now.documentType === 1 ? "page" : now.documentType === 3 ? "pcb" : null;
return {
    active_kind,active_id:active_kind ? now.uuid ?? null : null,
    active_tab_id:active_kind && typeof now.tabId==="string" ? now.tabId : null,
    items: [
        ...boards.map(x=>row("board",x,null)),
        ...schematics.map(x=>row("schematic",x,boardId("schematic",x))),
        ...pages.map(x=>row("page",x,x.parentSchematicUuid)),
        ...pcbs.map(x=>row("pcb",x,boardId("pcb",x)))
    ]
};
