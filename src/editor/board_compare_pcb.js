return readPcb(()=>boardRead(q,"pcb",sameTab,async (_tree,body)=>{
    const parsedSource=body.trim()?pcbRows(body):[];
    if(!parsedSource) boardBad();
    boardLimit(parsedSource.length,120000);
    const ids=new Set(),labels=new Map(),detached=[],refs=new Map(),parts=[];
    const definitions=q.include_footprints===true && q.check_project_footprints===true;
    const attrs=new Map(),footprintRefs=new Map(),uidRefs=new Map(),anchored=[],uidCount=new Map(),refCount=new Map();
    const assignments=q.include_pad_assignments===true?pcbPadTerminalIndex():null;
    const directIds=new Set(),observedPads=[];
    const optionalText=v=>{try{return boardText(v);}catch{return null;}};
    for(const raw of parsedSource){
        if(!raw.trim()) continue;
        const line=raw.trimEnd(),r=pcbRecord(line);
        if(!r||r.header.type==="DOCHEAD") boardBad();
        if(!["PAD","COMPONENT","ATTR"].includes(r.header.type) &&
            !(assignments && ["PAD_NET","VIA"].includes(r.header.type))) continue;
        const [a,b]=sourceFields(line.slice(0,-1)),head=sourceHeaderObject(a);
        if(head.type==="PAD_NET"){
            assignments.add(pcbPadMapping(head.id,sourceHeaderObject(b)));
        } else if(head.type==="VIA"){
            directIds.add(head.id);
        } else if(head.type==="COMPONENT"){
            const id=boardRef(head.id);
            if(!id||ids.has(id)) boardBad();
            ids.add(id);
            if(definitions){
                const properties=sourceHeaderObject(b).attrs;
                if(boardObject(properties))attrs.set(id,properties);
            }
        } else if(head.type==="ATTR"){
            const d=sourceHeaderObject(b);
            if(d.key==="Designator") boardGroup(labels,boardRef(d.parentId),boardRef(d.value));
            if(definitions && d.key==="Footprint")boardGroup(footprintRefs,boardRef(d.parentId),d.value);
            if(definitions && d.key==="Unique ID")boardGroup(uidRefs,boardRef(d.parentId),d.value);
        } else {
            const d=sourceHeaderObject(b),number=boardNumber(d.num);
            if(assignments)directIds.add(head.id);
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
            if(definitions){
                if(uid)uidCount.set(uid,(uidCount.get(uid)??0)+1);
                if(ref)refCount.set(ref.toUpperCase(),(refCount.get(ref.toUpperCase())??0)+1);
                const a=attrs.get(id),fp=footprintRefs.get(id),u=uidRefs.get(id);
                const agrees=(x,y)=>x==null || x==="" || x===y;
                if(part.source_reference_agrees && ref.trim()===ref && uid && uid.trim()===uid &&
                    a?.["Unique ID"]===uid && (!u || u.length===1 && u[0]===uid) && agrees(a.Designator,ref) &&
                    footprint && (footprint.library_id===uuid || footprint.library_id==="project") &&
                    fp?.length===1 && fp[0]===footprint.id && agrees(a.Footprint,footprint.id))anchored.push(part);
            }
            for(const p of pads){
                boardLimit(++total,30000);
                const number=boardNumber(p.getState_PadNumber()),net=boardText(p.getState_Net());
                const padId=assignments?optionalText(p.getState_PrimitiveId?.()):null;
                if(assignments)assignments.register(padId,id,number);
                if(boardRef(p.getState_ParentComponentPrimitiveId())!==id){
                    part.pins_known=false;
                    detached.push({designator:ref,number,net,reason:"pad_owner_unverified"});continue;
                }
                const hole=p.getState_Hole(),round=Array.isArray(hole)&&hole[0]==="ROUND"&&
                    (hole.length===2||hole.length===3&&hole[1]===hole[2])&&Number.isFinite(hole[1])&&hole[1]>0;
                const npth=round&&p.getState_Layer()===12&&p.getState_Metallization()===false;
                const pin={number,net,kind:npth&&number===""?"unnumbered_component_hole":"physical_pad"};
                part.pins.push(pin);
                if(assignments && pin.kind==="physical_pad")observedPads.push({padId,owner:id,pin});
            }
        }
    }
    if(ids.size!==seen.size) boardBad();
    if(assignments && observedPads.length){
        if(!await sameTab())boardStop("board_changed");
        let vias;
        try{vias=await eda.pcb_PrimitiveVia?.getAll();}catch{}
        let complete=Array.isArray(vias)&&vias.length<=30000;
        if(complete)for(const v of vias){
            const id=optionalText(v?.getState_PrimitiveId?.());
            if(!id?.trim()){complete=false;break;}
            assignments.register(id,null,null);
        }
        if(!await sameTab())boardStop("board_changed");
        for(const {padId,owner,pin} of observedPads){
            const {row,status}=assignments.resolve(padId,owner,pin.number,pin.net);
            const ambiguous=padId && (assignments.nativeCount(padId)>1 || directIds.has(padId) || ids.has(padId));
            const number=optionalText(row?.source_number),net=optionalText(row?.source_net);
            const comparable=number!==null && (net==="" || !!net?.trim()) && (pin.net==="" || !!pin.net?.trim());
            const reason=ambiguous?"ambiguous":!complete?"unverified":({
                source_owner_conflict:"owner_conflict",number_conflict:"number_conflict",net_conflict:"net_conflict",
                number_ambiguous:"ambiguous",source_instance_id_ambiguous:"ambiguous",
                owner_id_number_net_agree:"agrees"
            })[status]??"unverified";
            pin.source_assignment={status:(reason==="agrees"||reason==="net_conflict")&&!comparable ||
                reason==="number_conflict"&&number===null?"unverified":reason,number,net};
        }
    }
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
    if(definitions)await boardFootprintDefinitions(anchored.filter(p=>
        uidCount.get(p.unique_id)===1 && refCount.get(p.designator.toUpperCase())===1),sameTab);
    return {scope:"active_pcb_pads_and_placements",parts:boardSort(parts),detached:boardSort(detached),
        project_definitions_requested:definitions,
        omitted:0,pads_part_table:partTable,opaque_part_entries:opaqueParts,native_digest:await boardDigest(revision_input)};
}));
