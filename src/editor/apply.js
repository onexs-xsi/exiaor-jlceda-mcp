return readPage(async () => {
    const matches = async () => {
        const who = await eda.dmt_Project.getCurrentProjectInfo();
        const doc = await active();
        return who?.uuid===uuid && who.friendlyName===friendlyName &&
            doc?.documentType===1 && doc.uuid===page.uuid && doc.parentProjectUuid===uuid && doc?.tabId===query.tab;
    };
    const reject = () => ({state:"rejected",applied:false,saved:false,verified:false});
    if (current.tabId!==query.tab || version!==query.version || !await matches()) return reject();
    if(query.save && !await confirmSaveBinding(query.save_binding,true)) return reject();
    const c = query.change;
    let partBefore;
    const projectPlacement=isProjectPlacement(c);
    const bindPart=async()=>{
        const result=await inspectPart(c);
        if(projectPlacement && (!query.part_binding?.project_evidence_sha256 ||
            query.part_binding.library_id!==c.library_id || query.part_binding.device_id!==c.device_id ||
            query.part_binding.part!==c.expected_part))return false;
        if(result.issue || !result.before || Object.entries(query.part_binding).some(([key,val])=>
            JSON.stringify(result.before[key]??null)!==JSON.stringify(val))) return false;
        partBefore={...result.before,retained:result.retained};
        return true;
    };
    if(isPartChange(c) && !projectPlacement && !await bindPart())return reject();
    const source = await eda.sys_FileManager.getDocumentSource();
    if (!source || guardSource(source)!==query.guard || !await matches() ||
        Date.now() >= query.expires*1000) return reject();
    const texts = eda.sch_PrimitiveText;
    const simpleText=c.kind==="add_text" || c.kind==="replace_text";
    if(c.kind==="remove_text"){
        const row=await texts.get(c.id);
        if(row?.primitiveId!==c.id || !drawingUnlocked(row) || row.parentPrimitiveId ||
            existingItemIssue(c,{text:row.content,x:row.x,y:row.y,
            rotation:row.rotation},source) || !await matches() || Date.now()>=query.expires*1000) return reject();
    }
    if(["update_part","remove_part"].includes(c.kind) &&
        existingItemIssue(c,partBefore,source)) return reject();
    const addingPart=c.kind==="add_part";
    const movingPart=c.kind==="update_part" && changesPartPose(c,partBefore);
    let partPage;
    if(addingPart || c.kind==="update_part"){
        try{partPage=drawingRecords(source,true);}catch{return reject();}
        if(!partPage)return reject();
    }
    const addingWire=c.kind==="drawing" && ["add_wire","connect_pins"].includes(c.edit.kind);
    const prior=addingPart || addingWire ? pageEvidence(source) : null;
    if((addingPart || addingWire) && !prior) return reject();
    const route=addingWire ? drawingPath(c.edit.points??query.drawing_before.wire.points) : null;
    if(addingWire && prior.wirePathStatus(route)!=="clear") return reject();
    let id = c.id ?? null;
    let priorScene;
    let accepted = false;
    const confirmDispatch=async (before=true)=>{
        if(!await matches()) return false;
        if(!before) return true;
        const now=await eda.sys_FileManager.getDocumentSource();
        return !!now && (simpleText?samePageSource(source,now):guardSource(now)===query.guard) && await matches() &&
            Date.now()<query.expires*1000;
    };
    let removal;
    if(c.kind==="remove_part" || c.kind==="remove_text"){
        removal=await inspectedItemRemoval(c,partBefore,source);
        if(!removal || !await confirmDispatch()) return reject();
    }
    let textScene;
    if(simpleText){
        try{textScene=await textWriteScene(texts,c,source);}catch{return reject();}
        if(!textScene || !await confirmDispatch())return reject();
    }
    switch(c.kind){
        case "replace_part":
            if(query.save!==true) return reject();
            return replacePart(c,query.replacement,confirmDispatch);
        case "drawing": {
            if(c.edit.kind==="add_graphics")
                return commitNewGraphics(c.edit,query.drawing_before,confirmDispatch,query.save);
            if(["adjust_annotations","update_graphics"].includes(c.edit.kind))
                return commitArtwork(c.edit,query.drawing_before,confirmDispatch,query.save);
            if(["set_no_connect","renumber_parts"].includes(c.edit.kind))
                return commitPinOrLabel(c.edit,query.drawing_before,confirmDispatch,query.save);
            if(["move_connected_part","rename_net","reroute_wire","extend_wire","branch_wire","move_net_marker"].includes(c.edit.kind))
                return commitConnection(c.edit,query.drawing_before,confirmDispatch,query.save);
            let dispatched=false;
            const r=await applyDrawing(c.edit,query.drawing_before,confirmDispatch,()=>{dispatched=true;});
            if(!dispatched) return reject();
            id=r?.id;
            priorScene=r?.scene;
            accepted=!!id;
            break;
        }
        case "add_part":
        case "update_part":
        case "remove_part":
            if(addingPart && (!await pagePositionAvailable(prior,c) ||
                projectPlacement && !await bindPart() || !await confirmDispatch()))
                return reject();
            if(movingPart && (!await isolatedPartPose(c,partBefore,source) || !await confirmDispatch()))return reject();
            if(c.kind==="update_part" && !movingPart && !await confirmDispatch())return reject();
            id=await applyPart(c,partBefore);
            accepted=!!id;
            break;
        case "add_text": {
            const created = await texts.create(c.x,c.y,c.text,0);
            id = created?.primitiveId;
            accepted = !!id;
            break;
        }
        case "replace_text": {
            const item = await texts.modify(c.id,{content:c.text});
            accepted = item?.primitiveId === c.id;
            break;
        }
        case "remove_text":
            accepted = await texts.delete(c.id) === true;
            break;
        case "save_document":
            accepted = query.save === true;
            break;
        default: return reject();
    }
    let footprintSource;
    const verify = async snapshot => {
        if(!await matches()) return false;
        if((addingPart || addingWire) && prior.hasId(id)) return false;
        if(addingPart && !pageEvidence(snapshot)?.hasComponent(id,c)) return false;
        if(projectPlacement){
            const observed=projectFootprintSource(snapshot,id,partBefore);
            if(!observed || footprintSource && footprintSource!==observed)return false;
            footprintSource=observed;
        }
        if(partPage && !partNeighborsMatch(partPage,drawingRecords(snapshot,true),id,addingPart,
            !addingPart && !movingPart?c:null))return false;
        if(movingPart && !await isolatedPartPose(c,partBefore,snapshot,true))return false;
        // verifyDrawing reconciles both channels and terminal contacts for
        // wire creation, renaming and removal on every save checkpoint.
        if(c.kind==="save_document") return true;
        if(samePageSource(snapshot,source)) return false;
        if(simpleText)return verifyTextWrite(texts,c,id,textScene,snapshot);
        if(["remove_text","update_part","remove_part"].includes(c.kind) &&
            !itemEditMatches(c,id,source,snapshot,partBefore,removal)) return false;
        if(c.kind==="drawing") return verifyDrawing(c.edit,id,query.drawing_before,snapshot,priorScene);
        if(isPartChange(c)) return verifyPart(c,id,partBefore);
        return c.kind==="remove_text" && !(await texts.getAll()).some(t=>t.primitiveId===id);
    };
    if(!accepted)return {state:"unknown",id,phase:"dispatch"};
    const result=await finishPageChange({id,verify,matches,save:query.save,
        expected:c.kind==="save_document"?query.guard:null});
    if(projectPlacement && result.verified)result.project_footprint_source=footprintSource;
    return result;
},true);
