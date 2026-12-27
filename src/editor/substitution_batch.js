// A read-only screen for a precise list. Never call preview, dispatch, save,
// navigate, or use a catalog unit selector as a native replacement option.
return readPage(async()=>{
    const attempt=async fn=>{try{return await fn();}catch{return null;}};
    const readSource=()=>eda.sys_FileManager.getDocumentSource();
    const source=await attempt(readSource);
    const deadline=Date.now()+12000;
    if(typeof source!=="string" || !source || !await attempt(()=>guardSource(source))) return {issue:"no_source"};
    const selected=async()=>{
        const doc=await attempt(active);
        return doc?.parentProjectUuid===uuid && doc.uuid===page.uuid && doc.tabId===current.tabId && doc.documentType===1;
    };
    const initial=await attempt(()=>saveScene(page.uuid,source));
    const directory=[],address=await attempt(()=>replacementAddress(directory));
    if(!await selected()) return {issue:"page_changed"};

    const requested=query.targets;
    const metadata={multiple:false};
    const inspect=await attempt(()=>inspectPart({kind:"add_part",device_id:query.device_id,
        expected_part:query.expected_part,sub_part:query.sub_part},entry=>Object.assign(metadata,entry)));
    const candidate=inspect?.before;
    const geometry=metadata.geometry;
    const local=geometry && await attempt(()=>replacementPins(geometry.pins));
    const problem=metadata.multiple?"candidate_multiple_units":!inspect?"candidate_read_failed":
        inspect.issue??(!candidate || !connectionText(candidate.name)?"candidate_name_unreported":
        !connectionText(candidate.footprint)?"candidate_footprint_unreported":
        !replacementSymbolVerified(candidate,geometry)?"candidate_symbol_unverified":
        !local || !drawingEqual(local.map(([n])=>n),candidate.pin_numbers)?"candidate_pins_unverified":
        !await attempt(()=>uniqueReplacement(candidate))?"candidate_name_unverified":null);
    const short=value=>connectionText(value) && value.length<=160?value:null;
    const summary=problem?{issue:problem}:{issue:null,device_id:candidate.device_id,part:candidate.part,
        name:short(candidate.name),model:short(candidate.model),symbol:short(candidate.symbol),
        unit:short(candidate.unit),footprint:short(candidate.footprint),pin_count:local.length};
    // Replacing only the owner does not change connectionScene's parsing mode.
    // All rows are checked against the same full-page live/source inventory.
    const scene=await attempt(()=>connectionScene(source,{kind:"replace_part",id:requested[0].id}));
    const shared=!address?"address_unresolved":!scene?"scene_unverified":
        typeof eda.sch_SourcePrimitiveComponent?.replace!=="function"?"native_replace_unavailable":null;
    const tooMany=directory.length>24 || directory.length*requested.length>48;
    const loaded=directory.length && !tooMany && !shared && !problem?
        await attempt(()=>parts.getAll("part",true)):null;
    const inspectOne=async (row,t)=>{
        if(!scene) return "scene_unverified";
        const found=scene.devices.filter(d=>d.id===t.id);
        if(found.length!==1) return "target_missing_or_ambiguous";
        const owner=found[0];
        if(owner.designator!==t.designator) return "designator_changed";
        if(scene.devices.some(d=>d!==owner && (
            d.designator?.trim().toLowerCase()===t.designator.toLowerCase() ||
            owner.unique_id && d.unique_id===owner.unique_id))) return "shared_designator_or_uid";
        if(shared) return shared;
        if(scene.pins.some(p=>p.component_id===t.id && p.no_connect)) return "no_connect_pin";
        const old=await instanceAt(t.id,address);
        if(!old || old.designator!==t.designator || old.unique_id!==owner.unique_id ||
            old.device_id!==owner.device_id) return "instance_source_unverified";
        if(typeof old.part!=="string" || !/^C[0-9]+$/.test(old.part) || old.part.length>128)
            return "current_part_unverified";
        row.current_part=old.part;
        row.pin_count=old.pins.length;
        if(old.part===query.expected_part) return "same_supplier_code";
        if(old.device_id===query.device_id) return "same_device_id";
        if(problem) return problem;
        if(!connectionText(old.footprint)) return "current_footprint_unverified";
        if(old.footprint!==candidate.footprint) return "footprint_mismatch";
        if(!drawingEqual(old.pins.map(([n])=>n),candidate.pin_numbers)) return "pin_number_mismatch";
        const projected=projectReplacement(old,local);
        if(!projected) return "orientation_unverified";
        if(!drawingEqual(old.pins,projected)) return "pin_position_mismatch";
        if(tooMany) return "sibling_check_limit";
        if(directory.length && !await replacementSingleOriginal(old)) return "replacement_original_units";
        const evidence=replacementSceneEvidence(old,scene);
        if(!evidence) return "contact_or_lock_unverified";
        row.contact_count=evidence.contacts.length;
        row.route_count=evidence.routes.length;
        if(directory.length && (!Array.isArray(loaded) ||
            !await replacementSiblings(address,directory,old,loaded))) return "replacement_sibling_scope";
        return "preconditions_observed";
    };

    const items=[];
    for(const [index,t] of requested.entries()) {
        if(!await selected())return {issue:"page_changed"};
        const row={index,id:t.id,designator:t.designator};
        row.reason=Date.now()>=deadline?"inspection_budget":
            (await attempt(()=>inspectOne(row,t))??"observation_failed");
        items.push(row);
    }
    if(address){
        const end=[];
        if(!drawingEqual(address,await attempt(()=>replacementAddress(end))) || !drawingEqual(directory,end))
            return {issue:"page_changed"};
    }
    if(!problem && await attempt(()=>eda.lib_LibrariesList.getSystemLibraryUuid())!==candidate.library_id)
        return {issue:"system_library_unavailable"};
    const scope=await attempt(()=>saveScene(page.uuid,source));
    const isolated=initial?.summary?.isolated===true && scope?.summary?.isolated===true &&
        !!scope.binding && drawingEqual(initial.binding,scope.binding);
    if(!await selected() || !samePageSource(source,await attempt(readSource))) return {issue:"page_changed"};
    return {source,guard:guardSource(source),tab:current.tabId,candidate:summary,items,
        isolated,...(isolated?{summary:scope.summary,binding:scope.binding}:{})};
});
