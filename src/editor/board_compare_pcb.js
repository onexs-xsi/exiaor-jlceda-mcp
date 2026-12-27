return readPcb(()=>boardRead(q,"pcb",sameTab,async (_tree,body)=>{
    const parsedSource=body.trim()?pcbRows(body):[];
    if(!parsedSource) boardBad();
    boardLimit(parsedSource.length,120000);
    const ids=new Set(),labels=new Map(),detached=[],refs=new Map(),parts=[];
    for(const raw of parsedSource){
        if(!raw.trim()) continue;
        const line=raw.trimEnd(),r=pcbRecord(line);
        if(!r||r.header.type==="DOCHEAD") boardBad();
        if(!["PAD","COMPONENT","ATTR"].includes(r.header.type)) continue;
        const [a,b]=sourceFields(line.slice(0,-1)),head=sourceHeaderObject(a);
        if(head.type==="COMPONENT"){
            const id=boardRef(head.id);
            if(!id||ids.has(id)) boardBad();
            ids.add(id);
        } else if(head.type==="ATTR"){
            const d=sourceHeaderObject(b);
            if(d.key==="Designator") boardGroup(labels,boardRef(d.parentId),boardRef(d.value));
        } else {
            const d=sourceHeaderObject(b),number=boardNumber(d.num);
            if([d.parentId,d.parentComponentId].some(v=>v!=null && v!=="")) continue;
            const h=d.hole;
            const round=h?.holeType==="ROUND" && h.width===h.height && Number.isFinite(h.width) && h.width>0;
            detached.push({designator:null,number,net:boardText(d.netName),
                reason:round&&d.layerId===12&&d.plated===false&&number===""?"unnumbered_board_hole":"board_pad_without_component"});
        }
    }
    const list=boardList(await eda.pcb_PrimitiveComponent.getAll(),6000), seen=new Set();
    let total=0;
    for(let i=0;i<list.length;i+=24){
        if(!await sameTab()) boardStop("board_changed");
        const batch=await Promise.all(list.slice(i,i+24).map(async c=>{
            let footprint=null;
            if(q.include_footprints===true)try {
                const fp=c.getState_Footprint?.(),lib=boardRef(fp?.libraryUuid),id=boardRef(fp?.uuid);
                if(lib && id)footprint={library_id:lib,id};
            }catch{/* Optional footprint evidence; no library document is opened. */}
            return {
            id:boardRef(c.getState_PrimitiveId()),ref:boardRef(c.getState_Designator()),
            uid:boardRef(c.getState_UniqueId()),pads:boardList(await c.getAllPins(),30000),footprint
        };}));
        for(const {id,ref,uid,pads,footprint} of batch){
            if(!id||seen.has(id)||!ids.has(id)) boardBad();
            seen.add(id);
            const sourceRefs=labels.get(id)??[];
            const part={designator:ref,unique_id:uid,
                identity_conflict:sourceRefs.length>1||sourceRefs.length===1&&sourceRefs[0]!==ref,pins_known:true,pins:[],
                source_reference_agrees:!!ref && sourceRefs.length===1 && sourceRefs[0]===ref};
            if(footprint)part.footprint=footprint;
            parts.push(part);boardGroup(refs,ref,part);
            for(const p of pads){
                boardLimit(++total,30000);
                const number=boardNumber(p.getState_PadNumber()),net=boardText(p.getState_Net());
                if(boardRef(p.getState_ParentComponentPrimitiveId())!==id){
                    part.pins_known=false;
                    detached.push({designator:ref,number,net,reason:"pad_owner_unverified"});continue;
                }
                const hole=p.getState_Hole(),round=Array.isArray(hole)&&hole[0]==="ROUND"&&
                    (hole.length===2||hole.length===3&&hole[1]===hole[2])&&Number.isFinite(hole[1])&&hole[1]>0;
                const npth=round&&p.getState_Layer()===12&&p.getState_Metallization()===false;
                part.pins.push({number,net,kind:npth&&number===""?"unnumbered_component_hole":"physical_pad"});
            }
        }
    }
    if(ids.size!==seen.size) boardBad();
    const raw=await eda.pcb_Net.getNetlist("PADS");
    const {rows,partTable,partRefs,opaqueParts,revision_input}=parseBoardPads(raw,boardStop);
    if(partTable){
        const listed=new Map();
        for(const ref of partRefs) listed.set(ref,(listed.get(ref)??0)+1);
        const issue=(designator,reason)=>detached.push({designator,number:null,net:null,reason});
        for(const [ref,count] of listed){
            if(count!==1) issue(ref,"pads_part_ref_repeated");
            if(!refs.has(ref)) issue(ref,"pads_part_without_placement");
        }
        if(opaqueParts===0) for(const ref of refs.keys()) if(!listed.has(ref)) issue(ref,"placement_not_listed_in_part_table");
    }
    for(const t of rows){
        const designator=boardRef(t.designator),number=boardNumber(t.pin_number),net=boardText(t.net);
        const owner=refs.get(designator);
        if(t.kind==="terminal"&&owner?.length===1&&!owner[0].identity_conflict){
            owner[0].pins.push({number,net,kind:"pads_terminal"});
        } else {
            detached.push({designator,number,net,reason:t.kind==="empty_signal"?"empty_signal":
                t.kind==="opaque_terminal"?"opaque_terminal":owner?.length?"ambiguous_terminal_owner":"unplaced_terminal_owner"});
        }
    }
    for(const part of parts) boardSort(part.pins);
    if(q.include_footprints===true)await boardVerifyFootprints(parts,sameTab);
    return {scope:"active_pcb_pads_and_placements",parts:boardSort(parts),detached:boardSort(detached),
        omitted:0,pads_part_table:partTable,opaque_part_entries:opaqueParts,native_digest:await boardDigest(revision_input)};
}));
