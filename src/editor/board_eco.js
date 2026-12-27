// Single selectively confirmed board-side designator change. The caller chose an
// earlier schematic observation, not a live editor-wide import.
return readPcb(async()=>{
    const {unique_id:uid,from,to}=q.change;
    const dispatch=q.dispatch;
    const rejected=()=>({state:"rejected",phase:"precondition",accepted:false,applied:false,
        verified:false,saved:false});
    const insist=test=>{if(!test) boardStop("eco_target");};
    const matches=async()=>{
        const p=await eda.dmt_Project.getCurrentProjectInfo();
        return p?.uuid===uuid && p.friendlyName===friendlyName && await sameTab();
    };
    const readSource=async()=>{
        const raw=await eda.sys_FileManager.getDocumentSource();
        insist(typeof raw==="string" && !!raw.trim());
        const {meta,head,body}=sourceDocument(raw,pcb.uuid,"PCB");
        for(const k of ["client","version","updateTime"]) delete head[k];
        return {raw,body,revision:await boardDigest(JSON.stringify([meta,head,await boardDigest(body)]))};
    };
    const ownership=async()=>{
        const tree=await boardTree(q,"pcb");
        const parents=boardList(await eda.dmt_Schematic.getAllSchematicsInfo(),8192)
            .filter(s=>s.parentBoardName===tree.board_name);
        insist(parents.length===1 &&
            parents[0].uuid===q.schematic_id && parents[0].parentProjectUuid===uuid);
        return tree;
    };
    const inspect=async(reference,free)=>{
        insist(await matches());
        const tree=await ownership();
        const start=await readSource();
        const observed=await readEcoObservation();
        if(observed.issue)boardStop(observed.issue);
        insist(observed.revision===start.revision);
        const o=observed.observation, target=o.parts.filter(p=>p.unique_id===uid);
        insist(target.length===1 && target[0].designator===reference && target[0].source_reference_agrees===true &&
            !target[0].identity_conflict && target[0].pins_known===true && o.pads_part_table===true && o.opaque_part_entries===0);
        const designator=s=>boardRef(s)?.trim().toUpperCase();
        const key=designator(reference), reserved=designator(free);
        const ids=new Set(),pending=new Set(),attrs=new Set();
        let componentId=null,attributeId=null;
        // Independent serialized owner, UID and attribute checks. A getter UID
        // alone can identify neither the source row nor its current lock bit.
        const lines=pcbRows(start.body);
        insist(lines && lines.length<=120000);
        for(const raw of lines){
            if(!raw.trim()) continue;
            const line=raw.trimEnd(), r=pcbRecord(line);
            insist(r && r.header.type!=="DOCHEAD");
            if(!["COMPONENT","ATTR"].includes(r.header.type)) continue;
            const [a,b]=sourceFields(line.slice(0,-1)),head=sourceHeaderObject(a), d=sourceHeaderObject(b);
            const id=boardRef(head.id);
            insist(id && !ids.has(id));
            ids.add(id);
            if(head.type==="COMPONENT"){
                const reported=d.attrs?.["Unique ID"];
                insist(boardRef(reported));
                if(designator(reported)===designator(uid)){
                    insist(reported===uid && !componentId && d.locked===false &&
                        !Object.hasOwn(d.attrs,"Designator"));
                    componentId=id;
                }
                pending.add(id);
            } else if(d.key==="Designator"){
                const value=designator(d.value);
                insist(value && value!==reserved && !attrs.has(d.parentId));
                attrs.add(d.parentId);
                if(value===key) {
                    insist(d.value===reference && !attributeId && d.locked===false);
                    attributeId=id;
                }
            }
        }
        insist(componentId && attributeId && pending.size===o.parts.length && attrs.size===pending.size &&
            !o.detached.some(row=>[key,reserved].includes(designator(row.designator)) ||
                ["opaque_terminal","pad_owner_unverified"].includes(row.reason)));
        const list=boardList(await eda.pcb_PrimitiveComponent.getAll(),6000);
        let targetItem=null;
        for(const c of list){
            const id=c.getState_PrimitiveId();
            insist(pending.delete(id) && attrs.has(id));
            const own=c.getState_UniqueId(), ref=c.getState_Designator();
            insist(boardRef(own) && boardRef(ref) && designator(ref)!==reserved);
            if(id===componentId){
                insist(own===uid && ref===reference && c.getState_PrimitiveLock()===false);
                targetItem=c;
            }else insist(designator(own)!==designator(uid) && designator(ref)!==key);
        }
        insist(targetItem && pending.size===0);
        const labels=boardList(await eda.pcb_PrimitiveAttribute.getAll(componentId),4096)
            .filter(a=>a.getState_Key()==="Designator");
        insist(labels.length===1 && labels[0].getState_PrimitiveId()===attributeId &&
            labels[0].getState_ParentPrimitiveId()===componentId && labels[0].getState_Value()===reference &&
            labels[0].getState_PrimitiveLock()===false);
        // All pins, PADS declarations grouped by owner, pad assignments, detached
        // observations and footprint evidence must survive under the new name.
        const stable={...o,parts:boardSort(o.parts.map(p=>p===target[0]?{...p,designator:null}:p))};
        delete stable.native_digest;
        const other=await boardDigest(JSON.stringify([tree,stable]));
        const guard=await boardDigest(JSON.stringify([tree,observed.revision,o]));
        insist(await matches());
        const end=await readSource();
        insist(sameNativeSource(start.raw,end.raw,pcb.uuid,"PCB") && end.revision===start.revision &&
            await matches());
        return {observed,membership:JSON.stringify(tree),source:end.raw,guard,before:{component_id:componentId,
            attribute_id:attributeId,unique_id:uid,designator:reference,component_locked:false,
            attribute_locked:false,other_evidence:other,pads:target[0].pins.filter(p=>p.kind==="physical_pad").length}};
    };
    let phase="precondition", accepted=null;
    const uncertain=()=>({phase,state:"unknown",applied:null,accepted,verified:false,saved:false});
    try {
        const before=await inspect(from,to);
        if(!dispatch){
            if(new globalThis.TextEncoder().encode(JSON.stringify([before.observed,before.source])).length>14*1024*1024)
                return {issue:"eco_size"};
            return {...before.observed,source:before.source,before:before.before,guard:before.guard,tab_id:first.tabId};
        }
        if(first.tabId!==dispatch.tab_id || version!==dispatch.version ||
            before.guard!==dispatch.guard || before.observed.revision!==dispatch.revision ||
            !boardObject(dispatch.before) || Object.keys(before.before).length!==Object.keys(dispatch.before).length ||
            Object.entries(before.before).some(([k,v])=>v!==dispatch.before[k])) return rejected();
        const current=await eda.pcb_PrimitiveComponent.get(before.before.component_id);
        // Reading components and attributes may yield while board membership changes.
        // The PCB source and active tab can still match after a parent or page move.
        if(before.membership!==JSON.stringify(await ownership()))return rejected();
        const source=await eda.sys_FileManager.getDocumentSource();
        if(!current || Array.isArray(current) || typeof current.toAsync!=="function" ||
            !sameNativeSource(before.source,source,pcb.uuid,"PCB") || !await matches())return rejected();
        const part=current.toAsync();
        if(part.getState_PrimitiveId()!==dispatch.before.component_id ||
            part.getState_UniqueId()!==uid || part.getState_Designator()!==from ||
            part.getState_PrimitiveLock()!==false || typeof part.setState_Designator!=="function" ||
            typeof part.done!=="function" || !Number.isSafeInteger(dispatch.expires) ||
            Date.now()>=dispatch.expires*1000)return rejected();
        phase="mutation";
        part.setState_Designator(to);
        const answer=await part.done();
        if(answer?.getState_PrimitiveId()!==dispatch.before.component_id ||
            answer.getState_UniqueId()!==uid || answer.getState_Designator()!==to)return uncertain();
        accepted=true;phase="readback";
        // Only re-read while native attributes and the PADS export converge.
        // The setter and submission above are never retried.
        for(const wait of [0,100,250]){
            if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
            if(!await matches())return uncertain();
            let after;
            try{after=await inspect(to,from);}catch{continue;}
            const now=after.before;
            if(now.component_id!==before.before.component_id || now.attribute_id!==before.before.attribute_id ||
                now.other_evidence!==before.before.other_evidence || after.observed.revision===dispatch.revision ||
                !await matches())return uncertain();
            // Rust independently checks the expected single-attribute delta against
            // the exact backed-up native source before making a success receipt.
            return {state:"verified",phase:"complete",tab_id:first.tabId,accepted:true,
                applied:true,verified:true,saved:false,other_evidence:now.other_evidence,source:after.source};
        }
        return uncertain();
    } catch(e) {
        if(!dispatch)return {issue:e?.boardIssue??"eco_target"};
        return phase==="precondition"?rejected():uncertain();
    }
},!!q.dispatch);
