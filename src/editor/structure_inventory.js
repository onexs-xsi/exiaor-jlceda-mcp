// Keep only identity, ownership, name and reuse status. No library objects,
// title blocks or other document content belong in the inventory.
const q=req.input;
const boards=eda.dmt_Board, pcbs=eda.dmt_Pcb, schemes=eda.dmt_Schematic;
const kind=q.kind.split("_")[1], adding=q.kind==="add_"+kind;
const normalized=name=>name.normalize("NFKC").trim().toUpperCase();
const usable=value=>nonblank(value) && value.length<=512 && !/[\u0000-\u001f\u007f-\u009f]/.test(value);
const ready=async()=>typeof eda.dmt_Project.waitForReady!=="function" ||
    await eda.dmt_Project.waitForReady(uuid,1500)===true;
const byId=(list,id)=>list?.find(row=>row[1]===id);
const inventory=async()=>{
    const [allBoards,allSchemes,allPcbs,pages]=await Promise.all([
        boards.getAllBoardsInfo(),schemes.getAllSchematicsInfo(),pcbs.getAllPcbsInfo(),
        schemes.getAllSchematicPagesInfo()
    ]);
    if(![allBoards,allSchemes,allPcbs,pages].every(Array.isArray)) return null;
    const rows=new Map(), names=new Map(), linked=new Map();
    const append=(type,item,parent,reuse=false)=>{
        if(!usable(item?.uuid) || !usable(item.name) || rows.has(item.uuid) ||
            (type!=="page" && item.parentProjectUuid!==uuid)) return false;
        rows.set(item.uuid,[type,item.uuid,item.name,parent,reuse]);
        return true;
    };
    // Board renames are by exact current name. Resolve both directions of
    // each relationship so children cannot silently move to a namesake.
    for(const b of allBoards){
        if(b?.itemType!=="Board" || !append("board",b,null) || names.has(normalized(b.name))) return null;
        names.set(normalized(b.name),b);
        for(const type of ["schematic","pcb"]){
            const child=b[type];
            if(child==null) continue;
            if(!usable(child.uuid) || linked.has(child.uuid) ||
                child.parentProjectUuid!=null && child.parentProjectUuid!==uuid ||
                child.parentBoardName!=null && child.parentBoardName!==b.name) return null;
            linked.set(child.uuid,{type,child,board:b});
        }
    }
    for(const [type,items,tag] of [["schematic",allSchemes,"Schematic"],["pcb",allPcbs,"PCB"]]){
        for(const item of items){
            const reuse=item?.itemType==="CBB "+tag || item?.cbbSymbol!=null;
            if(item?.itemType!==tag && item?.itemType!=="CBB "+tag) return null;
            const link=linked.get(item.uuid);
            if(link){
                if(link.type!==type || link.board.name!==item.parentBoardName ||
                    link.child.name!=null && link.child.name!==item.name ||
                    link.child.itemType!=null && link.child.itemType!==item.itemType ||
                    link.child.cbbSymbol!=null && !reuse) return null;
                linked.delete(item.uuid);
            } else if(item.parentBoardName!=null && item.parentBoardName!=="") return null;
            if(!append(type,item,link?.board.uuid??null,reuse)) return null;
        }
    }
    if(linked.size) return null;
    for(const p of pages){
        if(p?.itemType!=="Schematic Page" || rows.get(p.parentSchematicUuid)?.[0]!=="schematic" ||
            p.parentProjectUuid!=null && p.parentProjectUuid!==uuid ||
            !append("page",p,p.parentSchematicUuid)) return null;
    }
    return [...rows.values()].sort((a,b)=>a[1]<b[1]?-1:1);
};

const conflict=(list,id)=>list.some(r=>r[0]===kind && r[1]!==id &&
    normalized(r[2])===normalized(q.name));
const unsafeReuse=(list,target)=>list.some(row=>{
    if(!row[4]) return false;
    if(normalized(row[2])===normalized(q.name)) return true;
    return target && (row===target || row[3]===target[1] ||
        row[3]!=null && row[3]===target[3] || normalized(row[2])===normalized(target[2]));
});
const inspect=async()=>{
    const active={...await currentDocument()};
    if(!validActive(active) || active.uuid!==q.document_id || !usable(active.tabId))
        return {issue:"active_changed"};
    if(!await ready()) return {issue:"structure_changed"};
    const list=await inventory();
    if(!list) return {issue:"structure_ambiguous"};
    const anchor=byId(list,q.document_id), target=byId(list,q.target_id);
    if(anchor?.[0]!== (active.documentType===1?"page":"pcb")) return {issue:"active_changed"};
    if(!adding && target?.[0]!==kind) return {issue:"invalid_structure_target"};
    if(conflict(list,null)) return {issue:"structure_name_conflict"};
    if(unsafeReuse(list,target)) return {issue:"reuse_block"};
    const api=kind==="board"?boards:kind==="pcb"?pcbs:schemes;
    const label=kind==="board"?"Board":kind==="pcb"?"Pcb":"Schematic";
    if(typeof api["modify"+label+"Name"]!=="function" || adding && typeof api["create"+label]!=="function")
        return {issue:"structure_unavailable"};
    if(!await sameActive(active)) return {issue:"active_changed"};
    const type=active.documentType===1?"SCH_PAGE":"PCB";
    try {
        const source=await eda.sys_FileManager.getDocumentSource();
        const guard=guardSource(source,active.uuid,type);
        if(!equal(list,await inventory()) || !await sameActive(active)) return {issue:"structure_changed"};
        if(guardSource(await eda.sys_FileManager.getDocumentSource(),active.uuid,type)!==guard ||
            !await sameActive(active)) return {issue:"active_changed"};
        return {list,active,source,guard};
    } catch {
        return {issue:"no_source"};
    }
};
