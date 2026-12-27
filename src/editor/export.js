// Keep generation separate from byte retrieval and local publication. A
// later tab mismatch must not be reported as a pre-export page selection.
let requested=false;
const answer=await readPage(async () => {
    const schematic_id=page.parentSchematicUuid;
    if(!nonblank(schematic_id) || (query.schematic_id!=null && query.schematic_id!==schematic_id))
        return {issue:"schematic_mismatch"};
    const snapshot=async()=>{
        if(!await sameActive(current)) return null;
        const sch=eda.dmt_Schematic;
        const [parents,pages,here,raw]=await Promise.all([
            sch.getAllSchematicsInfo(),sch.getAllSchematicPagesInfo(),
            sch.getCurrentSchematicPageInfo(),eda.sys_FileManager.getDocumentSource()
        ]);
        if(!Array.isArray(parents) || !Array.isArray(pages) ||
            here?.uuid!==page.uuid || here.parentSchematicUuid!==schematic_id ||
            here.name!==page.name || !await sameActive(current)) return null;
        const matches=parents.filter(p=>p?.uuid===schematic_id);
        if(matches.length!==1 || matches[0].parentProjectUuid!==uuid || !nonblank(matches[0].name)) return null;
        const siblings=[],seen=new Set();
        for(const p of pages){
            if(!nonblank(p?.uuid) || seen.has(p.uuid)) return null;
            seen.add(p.uuid);
            if(p.parentSchematicUuid!==schematic_id) continue;
            if(!nonblank(p.name)) return null;
            siblings.push([p.uuid,p.name]);
        }
        if(!siblings.some(([id,name])=>id===page.uuid && name===page.name)) return null;
        const {meta,head,body}=sourceDocument(raw,page.uuid,"SCH_PAGE",true);
        for(const field of ["client","version","updateTime"]) delete head[field];
        return {body,header:JSON.stringify([meta,head]),parent:matches[0].name,siblings};
    };
    const before=await snapshot().catch(()=>null);
    if(!before) return {issue:"export_context_unavailable"};
    const factory=eda.sch_ManufactureData;
    const {format,scope}=query;
    const scoped=["png","svg","pdf"].includes(format) && scope!=="native";
    const guarded=scoped || format==="svg" || format==="json";
    const method=scoped?"getExportDocumentFile":
        ({png:"getPngFile",svg:"getSvgFile",csv:"getBomFile",xlsx:"getBomFile",json:"getNetlistFile"})[format];
    if(!method || typeof factory?.[method]!=="function") return {issue:"export_unsupported"};
    if(guarded && (query.save_binding?.document_id!==page.uuid ||
        !await confirmSaveBinding(query.save_binding,true))) return {issue:"save_scope_changed"};
    const started_at=new Date().toISOString();
    let file;
    requested=true;
    try {
        // The scoped drawing API may be absent on current hosts. Never switch
        // scope, retry, issue a save or unpack a multi-file drawing here.
        if(scoped){
            const whole=scope==="schematic";
            file=await factory.getExportDocumentFile("drawing",format.toUpperCase(),undefined,
                whole?"Current Schematic":"Current Schematic Page",
                whole?{range:"All",outputMethod:"Merged sheet"}:undefined);
        } else if(format==="csv" || format==="xlsx") file=await factory.getBomFile("materials",format);
        else if(format==="json") file=await factory.getNetlistFile("netlist","JLCEDA");
        else file=await factory[method]("drawing");
    }catch{
        return {issue:"export_failed"};
    }
    const size=file?.size;
    if (!Number.isSafeInteger(size) || size<1) return {issue:"no_file"};
    if (size > query.max_bytes) return {issue:"too_large"};
    let bytes;
    try {
        const content=await file.arrayBuffer();
        if(content?.byteLength!==size) return {issue:"invalid_file"};
        bytes=new Uint8Array(content);
    } catch {
        return {issue:"invalid_file"};
    }
    if(bytes.length!==size) return {issue:"invalid_file"};
    let content=null;
    if(format==="xlsx"){
        try {content=await inspectBomWorkbook(bytes);} catch {return {issue:"invalid_file"};}
        if(!content) return {issue:"invalid_file"};
    } else if(bytes[0]===80 && bytes[1]===75 && bytes[2]===3 && bytes[3]===4) {
        return {issue:["png","pdf","svg"].includes(format)?"drawing_archive":"invalid_file"};
    }
    const payload=size>5*1024*1024?await compressExport(file,bytes,size):encodeSmallExport(bytes);
    if(payload.issue)return payload;
    bytes=null;
    const after=await snapshot().catch(()=>null);
    if(!after || after.header!==before.header || after.body!==before.body ||
        after.parent!==before.parent || !equal(after.siblings,before.siblings) ||
        (guarded && !await confirmSaveBinding(query.save_binding,false)))
        return {issue:"export_revision_changed"};
    return {
        ...payload,size,content,method,scope,schematic_id,
        schematic_page_ids:before.siblings.map(([id])=>id),
        source_stability:{body_equal:true,canonical_header_equal:true,inventory_equal:true,
            started_at,finished_at:new Date().toISOString(),body_utf16_units:before.body.length,
            scope:"Active page source excluding volatile client, version and updateTime fields. Parent schematic and page list verified separately. Other page bodies not checked."}
    };
}).catch(()=>({issue:requested?"export_failed":"export_context_unavailable"}));
return requested && answer?.issue==="page_changed"?{issue:"export_revision_changed"}:answer;
