return readPage(async () => {
    const matches = async () => {
        const who = await eda.dmt_Project.getCurrentProjectInfo();
        const doc = await active();
        return who?.uuid===uuid && who.friendlyName===friendlyName &&
            doc?.documentType===1 && doc.uuid===page.uuid && doc.parentProjectUuid===uuid && doc?.tabId===query.tab;
    };
    const reject = () => ({state:"rejected",applied:false,saved:false,verified:false});
    if (current.tabId!==query.tab || version!==query.version || !await matches()) return reject();
    const c = query.change;
    let partBefore;
    if(isPartChange(c)){
        const result=await inspectPart(c);
        if(result.issue || !result.before || Object.entries(query.part_binding).some(([key,val])=>
            JSON.stringify(result.before[key]??null)!==JSON.stringify(val))) return reject();
        partBefore={...result.before,retained:result.retained};
    }
    const source = await eda.sys_FileManager.getDocumentSource();
    if (!source || guardSource(source)!==query.guard || !await matches() ||
        Date.now() >= query.expires*1000) return reject();
    const texts = eda.sch_PrimitiveText;
    const addingPart=c.kind==="add_part";
    const addingWire=c.kind==="drawing" && c.edit.kind==="add_wire";
    const prior=addingPart || addingWire ? pageEvidence(source) : null;
    if((addingPart || addingWire) && !prior) return reject();
    const route=addingWire ? drawingPath(c.edit.points) : null;
    if(addingWire && prior.wirePathStatus(route)!=="clear") return reject();
    let id = c.id ?? null;
    let accepted = false;
    const confirmDispatch=async (before=true)=>{
        if(!await matches()) return false;
        if(!before) return true;
        const now=await eda.sys_FileManager.getDocumentSource();
        return !!now && guardSource(now)===query.guard && await matches() &&
            Date.now()<query.expires*1000;
    };
    switch(c.kind){
        case "replace_part":
            if(query.save!==true) return reject();
            return replacePart(c,query.replacement,confirmDispatch);
        case "drawing": {
            const r=await applyDrawing(c.edit,query.drawing_before,confirmDispatch);
            id=r?.id;
            accepted=!!id;
            break;
        }
        case "add_part":
        case "update_part":
        case "remove_part":
            if(addingPart && (!await pagePositionAvailable(prior,c) || !await confirmDispatch()))
                return reject();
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
    const verify = async snapshot => {
        if(!await matches()) return false;
        if(addingPart || addingWire) {
            const evidence=pageEvidence(snapshot);
            if(!evidence || prior.hasId(id)) return false;
            if(addingPart && !evidence.hasComponent(id,c)) return false;
            if(addingWire && (!evidence.hasWire(id,route,c.edit.net) || evidence.wirePathStatus(route,id)!=="clear"))
                return false;
        }
        if(c.kind==="save_document") return true;
        if(c.kind==="drawing") return verifyDrawing(c.edit,id,query.drawing_before);
        if(isPartChange(c)) return verifyPart(c,id,partBefore);
        const row = (await texts.getAll()).find(t=>t.primitiveId===id);
        if(c.kind==="remove_text") return !row;
        return !!row && row.content===c.text &&
            (c.kind!=="add_text" || (row.x===c.x && row.y===c.y));
    };
    if(!accepted)return {state:"unknown",id,phase:"dispatch"};
    return finishPageChange({id,verify,matches,save:query.save,
        expected:c.kind==="save_document"?query.guard:null});
},true);
