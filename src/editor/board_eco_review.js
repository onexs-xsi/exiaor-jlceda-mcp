// Capture only a repeated, read-only PCB observation. The full document is needed
// only for the independent dispatch guard; the review cache never stores it.
try {
    const matches=async()=>{
        const p=await eda.dmt_Project.getCurrentProjectInfo();
        return p?.uuid===uuid && p.friendlyName===friendlyName && await sameTab();
    };
    if(!await matches())boardStop("board_changed");
    const tree=await boardTree(q,"pcb");
    const parentIds=async()=>boardList(await eda.dmt_Schematic.getAllSchematicsInfo(),8192)
        .filter(s=>s.parentBoardName===tree.board_name)
        .map(s=>{if(s.parentProjectUuid!==uuid)boardStop("board_membership");return s.uuid;}).sort();
    const parents=await parentIds();
    const before=await eda.sys_FileManager.getDocumentSource();
    const observed=await readReviewObservation();
    if(observed.issue)return observed;
    const after=await eda.sys_FileManager.getDocumentSource();
    const endTree=await boardTree(q,"pcb");
    if(!parents.includes(q.schematic_id) || JSON.stringify(parents)!==JSON.stringify(await parentIds()))
        boardStop("board_membership");
    if(!sameNativeSource(before,after,pcb.uuid,"PCB") || JSON.stringify(tree)!==JSON.stringify(endTree) ||
        !await matches())boardStop("board_changed");
    const {meta,head,body}=sourceDocument(after,pcb.uuid,"PCB");
    for(const k of ["client","version","updateTime"])delete head[k];
    const revision=await boardDigest(JSON.stringify([meta,head,await boardDigest(body)]));
    if(observed.revision!==revision)boardStop("board_changed");
    const guard=await boardDigest(JSON.stringify([tree,observed.revision,observed.observation]));
    const result={...observed,tab_id:first.tabId,guard,parent_count:parents.length,
        tree_digest:await boardDigest(JSON.stringify([tree,parents]))};
    if(q.need_source===true){
        result.source=after;
        boardLimit(new globalThis.TextEncoder().encode(JSON.stringify(result)).length,14*1024*1024);
    }
    if(!await matches())boardStop("board_changed");
    return result;
} catch(e){return {issue:e?.boardIssue??"board_observation_unavailable"};}
