const boardCapturePage=async()=>{
    const now=await active();
    return page.parentSchematicUuid===query.schematic_id && now?.documentType===1 &&
        now.uuid===page.uuid && now.tabId===current.tabId && now.parentProjectUuid===uuid;
};
return readPage(()=>boardRead(query,"schematic",boardCapturePage,async (tree,body)=>{
    const raw=await eda.sch_Netlist.getNetlist();
    if(typeof raw!=="string") boardBad();
    boardLimit(raw.length,8*1024*1024);
    // Reject duplicate JSON field names before using a numbered terminal or component.
    const doc=sourceHeaderObject(raw);
    if(doc.projectId!==uuid || !boardObject(doc.components)) boardBad();
    if(doc.schematicId!=null && doc.schematicId!==query.schematic_id) boardStop("board_membership");
    // projectId is a verified scope. A schematicId hint alone does not prove
    // that every entry in a project netlist is restricted to that schematic.
    const isolated=tree.schematic_count===1;
    const visible=boardList(await eda.sch_PrimitiveComponent.getAll(undefined,true),30000);
    const byRef=new Map(),byUid=new Map();
    for(const p of visible) if(p?.componentType==="part"){
        const ref=boardRef(p.designator),uid=boardRef(p.uniqueId);
        boardGroup(byRef,ref,uid);boardGroup(byUid,uid,p);
    }
    const all=Object.values(doc.components),refCount=new Map(),uidCount=new Map();
    boardLimit(all.length,6000);
    for(const c of all){
        if(!boardObject(c)||!boardObject(c.props)) boardBad();
        const ref=boardRef(c.props.Designator);
        refCount.set(ref,(refCount.get(ref)??0)+1);
        const uid=boardRef(c.props["Unique ID"]);
        if(uid) uidCount.set(uid,(uidCount.get(uid)??0)+1);
    }
    const parts=[],detached=[];
    let omitted=0,n=0;
    for(const c of all){
        const ref=boardRef(c.props.Designator),reported=boardRef(c.props["Unique ID"]);
        const matches=byRef.get(ref)??[], sole=matches.length===1 && refCount.get(ref)===1?matches[0]:null;
        const conflict=!!(reported&&sole&&reported!==sole);
        if(!isolated && (!reported||sole!==reported||byUid.get(reported)?.length!==1||uidCount.get(reported)!==1)){omitted++;continue;}
        const uid=conflict?null:reported??sole;
        const pinsKnown=boardObject(c.pinInfoMap), pins=[];
        if(pinsKnown) for(const p of Object.values(c.pinInfoMap)){
            boardLimit(++n,30000);
            pins.push({number:boardNumber(p?.number),net:boardText(p?.net),kind:"schematic_pin"});
        }
        const part={designator:ref,unique_id:uid,identity_conflict:conflict,pins_known:pinsKnown,pins:boardSort(pins),
            uid_in_netlist:!!reported && uid===reported};
        // The footprint belongs to a loaded instance, not to every component
        // returned by the project netlist. Do not retain the instance's other fields.
        if(reported && sole===reported && byUid.get(reported)?.length===1 && uidCount.get(reported)===1){
            try{
                const fp=byUid.get(reported)[0].footprint;
                const lib=boardRef(fp?.libraryUuid),id=boardRef(fp?.uuid);
                if(lib && id)part.footprint={library_id:lib,id};
            }catch{/* Optional footprint references can be unavailable. */}
        }
        parts.push(part);
    }
    await boardVerifyFootprints(parts,boardCapturePage);
    const definitions=query.check_project_footprints===true;
    const inventory=(!isolated||definitions) && omitted===0 &&
        await boardParentInventory(query,tree,body,doc,parts,boardCapturePage);
    if(definitions && inventory)await boardFootprintDefinitions(parts,boardCapturePage);
    return {scope:isolated?"project_or_parent_netlist":inventory?"single_page_parent_inventory_verified":"loaded_parent_uid_subset",
        project_definitions_requested:definitions,
        omitted,pads_part_table:null,opaque_part_entries:0,
        parts:boardSort(parts),detached,
        // Hash only the selected projection for a subset; unrelated board data is not retained.
        native_digest:await boardDigest(isolated?raw:JSON.stringify([parts,omitted]))};
}));
