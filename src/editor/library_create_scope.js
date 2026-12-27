// Never use a metadata owner, a missing selector, or a caller-supplied
// alternate UUID as a library argument. All reads and writes use this worker.
const q=req.input, library="project";
const api={symbol:eda.lib_Symbol,footprint:eda.lib_Footprint,device:eda.lib_Device};
const assetTypes={symbol:2,footprint:4,device:3};
const assetId=s=>typeof s==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const localOwner=owner=>owner===library || owner===uuid;
// In project searches the current worker reports the project's team on
// definitions, but the project itself on devices and their two links.
// Accept the team only as metadata for a known symbol or footprint.
let projectTeam;
const assetOwner=(owner,kind)=>localOwner(owner) ||
    (kind==="symbol" || kind==="footprint") && !!projectTeam && owner===projectTeam;
const nameKey=s=>s.normalize("NFKC").trim().toUpperCase();
const supported=()=>Object.entries(api).every(([kind,service])=>
    ["create","get","search",...(kind==="device"?[]:["getDocumentSource","getGeometry"])]
        .every(fn=>typeof service?.[fn]==="function")) &&
    ["getDocumentReadyState","openLibraryDocument","activateDocument","getSplitScreenIdByTabId"].every(fn=>typeof desk?.[fn]==="function") &&
    typeof api.footprint.openInEditor==="function" &&
    typeof eda.sys_FileManager?.setDocumentSource==="function" &&
    typeof eda.sch_Document?.save==="function" && typeof eda.pcb_Document?.save==="function";
const inProject=async()=>{
    const p=await eda.dmt_Project.getCurrentProjectInfo();
    if(q.library_id!==library || p?.uuid!==uuid || p.friendlyName!==friendlyName)return false;
    const [local,system]=await Promise.all([eda.lib_LibrariesList.getProjectLibraryUuid(),
        eda.lib_LibrariesList.getSystemLibraryUuid()]);
    const team=p.teamUuid||null;
    if(local!==library || !assetId(system) || system.toLowerCase()===library || system===uuid ||
        team!==null && (!assetId(team) || team===system))return false;
    if(projectTeam===undefined)projectTeam=team;
    return team===projectTeam;
};
const sameAnchor=async tab=>{
    if(!await inProject())return false;
    const d=await currentDocument();
    return validActive(d) && d.documentType===1 && d.tabId===tab && d.uuid===q.page_id;
};
const anchored=async(tab,guard)=>{
    if(!await sameAnchor(tab))return false;
    const source=await eda.sys_FileManager.getDocumentSource();
    return guardSource(source,q.page_id,"SCH_PAGE")===guard && await sameAnchor(tab);
};

// Native project search is fuzzy. Read the whole bounded inventory rather than
// assuming a name query proves absence. Existing imported items can report a
// different owner. They are only exclusion evidence, never write targets.
const listAssets=async(kind,tab)=>{
    const rows=new Map(),size=100;
    for(let page=1;page<=101;page++){
        if(!await sameAnchor(tab))return null;
        const items=kind==="footprint" ? await api[kind].search("",library,undefined,size,page) :
            await api[kind].search("",library,undefined,undefined,size,page);
        if(!Array.isArray(items) || items.length>size)return null;
        for(const row of items){
            if(!assetId(row?.uuid) || rows.has(row.uuid) || !nonblank(row.name) ||
                row.name.length>1024 || rows.size>=10000)return null;
            rows.set(row.uuid,row);
        }
        if(items.length<size)return rows;
    }
    return null;
};
const collect=async(tab,created={})=>{
    const entries=[],added={};
    for(const kind of Object.keys(api)){
        const rows=await listAssets(kind,tab);
        if(!rows)return {issue:"library_inventory"};
        const key=created[kind+"_id"];
        if(key && !rows.has(key))return {issue:"library_inventory"};
        for(const [id,row] of rows){
            if(id===key){
                if(row.name!==q.name || !assetOwner(row.libraryUuid,kind))return {issue:"library_inventory"};
                added[kind]=row;
            }else{
                if(nameKey(row.name)===nameKey(q.name))return {issue:"library_conflict"};
                entries.push([kind,id,row.name,row.libraryUuid??null]);
            }
        }
    }
    entries.sort(([a,x],[b,y])=>a===b?(x<y?-1:x===y?0:1):(a<b?-1:1));
    const bytes=new TextEncoder().encode(JSON.stringify(entries));
    const hash=await globalThis.crypto.subtle.digest("SHA-256",bytes);
    return {added,ids:new Set(entries.map(e=>e[1])),
        digest:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("")};
};
const inspectLibrary=async()=>{
    try{
        if(!supported() || !await inProject())return {issue:"library_unavailable"};
        const active=await currentDocument();
        if(!validActive(active) || active.documentType!==1 || active.uuid!==q.page_id)
            return {issue:"library_anchor"};
        const tab=active.tabId, source=await eda.sys_FileManager.getDocumentSource();
        const guard=guardSource(source,q.page_id,"SCH_PAGE");
        const list=await collect(tab,q.continuation?.created);
        if(list.issue)return list;
        let continuation_sha256;
        if(q.continuation || q.continue_plan_id){
            q.tab=tab;
            try{continuation_sha256=(await checkpoint(list)).digest;}
            catch{return {issue:"library_continuation"};}
        }
        if(!await anchored(tab,guard))return {issue:"library_anchor"};
        return {library_id:library,tab,source,guard,inventory_sha256:list.digest,continuation_sha256};
    }catch{return {issue:"library_inventory"};}
};
