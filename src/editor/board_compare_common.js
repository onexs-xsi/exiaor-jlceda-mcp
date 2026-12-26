// All returned evidence is a bounded projection. Source and raw netlists stay in the editor.
const boardStop=issue=>{throw Object.assign(new Error(),{boardIssue:issue});};
const boardBad=()=>boardStop("board_observation_unavailable");
const boardLimit=(v,n)=>{if(v>n) boardStop("board_observation_size");};
const boardText=v=>{
    if(typeof v!=="string") return null;
    if(/[\u0000-\u001f\u007f]/.test(v) || /^data:/i.test(v) || v.length>512 ||
        new globalThis.TextEncoder().encode(v).length>512) boardBad();
    return v;
};
const boardRef=v=>{const s=boardText(v);return s?.trim()?s:null;};
const boardNumber=v=>typeof v==="string"?boardText(v):Number.isSafeInteger(v)&&v>=0?String(v):null;
const boardList=(v,max)=>{if(!Array.isArray(v)) boardBad();boardLimit(v.length,max);return v;};
const boardObject=v=>v!=null && typeof v==="object" && !Array.isArray(v);
const boardGroup=(map,key,v)=>{if(key===null) return;if(!map.has(key)) map.set(key,[]);map.get(key).push(v);};
const boardSort=rows=>rows.sort((a,b)=>{
    const aa=JSON.stringify(a),bb=JSON.stringify(b);return aa<bb?-1:aa>bb?1:0;
});
const boardDigest=async s=>{
    const hash=await globalThis.crypto.subtle.digest("SHA-256",new globalThis.TextEncoder().encode(s));
    return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
};
const boardTree=async (q,kind)=>{
    const [boards,schematics,pcbs,pages]=await Promise.all([
        eda.dmt_Board.getAllBoardsInfo(),eda.dmt_Schematic.getAllSchematicsInfo(),
        eda.dmt_Pcb.getAllPcbsInfo(),eda.dmt_Schematic.getAllSchematicPagesInfo()
    ]);
    for(const rows of [boards,schematics,pcbs,pages]){
        boardList(rows,8192);
        if(rows.some(r=>!boardRef(r?.uuid))||new Set(rows.map(r=>r.uuid)).size!==rows.length) boardBad();
    }
    if([boards,schematics,pcbs].some(rows=>rows.some(r=>r.parentProjectUuid!==uuid))) boardBad();
    const b=boards.find(r=>r.uuid===q.board_id);
    const parent=schematics.find(r=>r.uuid===q.schematic_id);
    if(!b||!boardRef(b.name)||boards.filter(r=>r.name===b.name).length!==1 ||
        !parent || parent.parentBoardName!==b.name ||
        !pages.some(r=>r.uuid===q.page_id && r.parentSchematicUuid===parent.uuid)) boardStop("board_membership");
    if(kind==="pcb" && !pcbs.some(r=>r.uuid===q.pcb_id && r.parentBoardName===b.name)) boardStop("board_membership");
    return {board_name:b.name,schematic_count:schematics.length,
        sibling_pages:pages.filter(r=>r.parentSchematicUuid===parent.uuid).map(r=>r.uuid).sort()};
};
const boardRead=async (q,kind,same,project)=>{
    const id=kind==="pcb"?q.pcb_id:q.page_id, type=kind==="pcb"?"PCB":"SCH_PAGE";
    const source=async()=>{
        if(!await same()) boardStop("board_changed");
        const s=await eda.sys_FileManager.getDocumentSource();
        if(typeof s!=="string") boardBad();
        boardLimit(s.length,16*1024*1024);
        const {meta,head,body}=sourceDocument(s,id,type,true);
        for(const k of ["client","version","updateTime"]) delete head[k];
        return {body,hash:await boardDigest(JSON.stringify([meta,head,await boardDigest(body)]))};
    };
    try {
        const tree=await boardTree(q,kind),start=await source();
        const first=await project(tree,start.body);
        if(!await same()) boardStop("board_changed");
        const second=await project(tree,start.body),end=await source();
        const endTree=await boardTree(q,kind);
        if(start.hash!==end.hash || JSON.stringify(tree)!==JSON.stringify(endTree) ||
            JSON.stringify(first)!==JSON.stringify(second) || !await same()) boardStop("board_changed");
        const encoded=JSON.stringify(second);
        boardLimit(encoded.length,2*1024*1024);
        boardLimit(new globalThis.TextEncoder().encode(encoded).length,2*1024*1024);
        return {board_id:q.board_id,schematic_id:q.schematic_id,page_id:q.page_id,pcb_id:q.pcb_id??null,
            revision:start.hash,observation:second};
    } catch(e){return {issue:e?.boardIssue??"board_observation_unavailable"};}
};
