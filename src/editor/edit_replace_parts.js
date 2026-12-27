// One addressed replacement at a time. Never send an entire designator
// pattern to the host. A completed prefix cannot authorize a retry.
const batchChange=(c,t)=>({kind:"replace_part",id:t.id,current_part:t.current_part,
    device_id:c.device_id,expected_part:c.expected_part});
const batchConflict={issue:"replacement_batch"};
const batchSource=()=>eda.sys_FileManager.getDocumentSource();

// Use the same addressed source, library lookup, projected terminals, route
// inventory and original-unit checks as one replacement for EVERY target.
const scanReplacements=async c=>{
    if(!query.save || !Array.isArray(c.targets) || c.targets.length<2 || c.targets.length>6 ||
        new Set(c.targets.map(t=>t.id)).size!==c.targets.length ||
        new Set(c.targets.map(t=>t.designator.toLowerCase())).size!==c.targets.length) return batchConflict;
    const source=await batchSource();
    const targets=[];
    let common,first;
    for(const t of c.targets){
        const check=await inspectReplacement(batchChange(c,t));
        if(check.issue)return {issue:check.issue};
        const {instance,contacts,routes,...context}=check.before;
        if(!first) {first=check;common=context;}
        const peers=check.proof.devices;
        if(!drawingEqual(common,context) || instance.designator!==t.designator ||
            instance.designator.trim()!==instance.designator || instance.designator.includes("?") ||
            instance.part===c.expected_part || instance.device_id===c.device_id ||
            peers.some(p=>p.designator?.trim().toLowerCase()===t.designator.toLowerCase()) ||
            targets.some(r=>r.instance.unique_id===instance.unique_id))return batchConflict;
        targets.push({instance,contacts,routes});
    }
    if(!samePageSource(source,await batchSource()))return batchConflict;
    return {before:{...common,targets,
        scope:"Same active page, in listed order. Each replacement may reset fields. One full-page save only after all readbacks. On interruption earlier edits may remain unsaved. No rollback or replay. Review properties, PCB links and netlist."},
        source,first};
};
const previewReplacements=async c=>{
    const scan=await scanReplacements(c);
    if(scan.issue)return scan;
    const scope=await saveScene(page.uuid,scan.source);
    if(!scope)return {issue:"save_scope_changed"};
    if(!samePageSource(scan.source,await batchSource()))return batchConflict;
    return {source:scan.source,guard:guardSource(scan.source),tab:current.tabId,before:scan.before,
        summary:scope.summary,binding:scope.binding};
};

// A prior native change may regenerate that instance's own primitive and
// pin IDs. Substitute only the observed ID of its exact endpoint on this
// wire. Coordinates, pin number, flags and every other endpoint stay bound.
const batchRoutes=(routes,completed)=>routes.map(w=>{
    const pins=w.pins.map(p=>{
        const step=completed.find(t=>t.old.id===p.component_id);
        if(!step)return p;
        const route=step.routes.find(r=>r.wire_id===w.wire_id);
        const observed=route?.pins.filter(q=>q.component_id===step.live.id &&
            q.number===p.number && q.x===p.x && q.y===p.y);
        if(observed?.length!==1)throw Error("Unverified replacement terminal");
        return {...p,component_id:step.live.id,pin_id:observed[0].pin_id};
    });
    pins.sort((a,b)=>connectionOrder({id:a.component_id},{id:b.component_id}) ||
        connectionOrder({id:a.pin_id},{id:b.pin_id}));
    return {...w,pins};
});

const applyReplacements=async c=>{
    const matches = async () => {
        const who = await eda.dmt_Project.getCurrentProjectInfo();
        const doc = await active();
        return who?.uuid===uuid && who.friendlyName===friendlyName &&
            doc?.documentType===1 && doc.uuid===page.uuid && doc.parentProjectUuid===uuid && doc?.tabId===query.tab;
    };
    const end=Date.now()+15500;
    const rows=c.targets.map(t=>({previous_primitive_id:t.id,designator:t.designator,
        primitive_id:null,state:"not_attempted",source_accepted:null}));
    const completed=[];
    let phase="preflight";
    const receipt=raw=>({...raw,phase:raw.phase??phase,id:completed[0]?.live.id??null,
        planned_steps:rows.length,confirmed_steps:completed.length,replacement_steps:rows});
    const stop=()=>receipt({
        state:rows.every(r=>["not_attempted","rejected"].includes(r.state))?"rejected":"unknown",
        saved:phase==="save"?null:false,verified:false
    });
    try{
        const review=query.replacement;
        if(current.tabId!==query.tab || version!==query.version || query.save!==true ||
            !review || !await matches() || !await confirmSaveBinding(query.save_binding,true))return stop();
        const initial=await batchSource();
        if(!initial || guardSource(initial)!==query.guard)return stop();
        const scene=await scanReplacements(c);
        if(scene.issue || !drawingEqual(scene.before,review) || !samePageSource(scene.source,initial))
            return stop();
        const {address,candidate,sibling_pages}=review;
        let checkpoint=initial;
        const bound=async()=>await matches() && await confirmSaveBinding(query.save_binding) && await matches();
        const stable=async()=>await bound() && samePageSource(checkpoint,await batchSource()) && await matches();
        const maySend=()=>Date.now()<Math.min(end,query.expires*1000);
        const scope=async directory=>drawingEqual(await replacementAddress(directory),address) &&
            drawingEqual(directory.map(p=>p.id),sibling_pages);
        const confirmed=async()=>{
            // Also compare instance fields that need not occur in protected
            // source rows, e.g. the live supplier code and footprint name.
            for(const s of completed){
                const live=await instanceAt(s.live.id,address);
                if(!drawingEqual(live,s.live) ||
                    !await verifyPart({kind:"add_part",expected_part:c.expected_part},s.live.id,candidate))return false;
            }
            return true;
        };
        for(const [i,t] of c.targets.entries()){
            phase="before_step";
            if(!maySend() || !await stable())return stop();
            const step=i===0?scene.first:await inspectReplacement(batchChange(c,t));
            if(step.issue)return stop();
            const {instance:old,contacts,routes}=review.targets[i], live=step.before;
            if(!drawingEqual(live.instance,old) || !drawingEqual(live.contacts,contacts) ||
                !drawingEqual(live.routes,batchRoutes(routes,completed)) ||
                !drawingEqual(live.candidate,candidate) || !drawingEqual(live.address,address) ||
                !drawingEqual(live.sibling_pages,sibling_pages) || !await confirmed() || !await scope([]) ||
                !await stable() || !maySend())return stop();
            const row=rows[i];
            phase="dispatch";
            row.state="unknown";
            const reply=await eda.sch_SourcePrimitiveComponent.replace({...address,primitiveId:t.id,
                libraryUuid:candidate.library_id,name:candidate.name});
            if(reply?.ok!==true){
                if(reply?.ok===false && reply.error?.code==="REPLACE_REJECTED" &&
                    await stable() && await confirmed() && drawingEqual(old,await instanceAt(old.id,address))){
                    row.state="rejected";
                    row.source_accepted=false;
                }
                return stop();
            }
            row.source_accepted=true;
            const id=reply.value?.primitiveId;
            if(!connectionText(id) || reply.value?.designator!==t.designator ||
                id!==t.id && (c.targets.some(r=>r.id===id) || drawingRecords(checkpoint,true).byId.has(id)) ||
                completed.some(r=>r.live.id===id))return stop();
            row.primitive_id=id;
            phase="readback";
            const observe=async()=>{
                const snapshot=await batchSource();
                if(!snapshot || samePageSource(checkpoint,snapshot))return null;
                const after=await instanceAt(id,address);
                if(!after || after.part!==c.expected_part || after.device_id===old.device_id)return null;
                // A still-pending API can be polled. Do not ignore a conflicting
                // observation after the new code and device are both visible.
                if(
                    candidate.unit && after.unit!==candidate.unit ||
                    ["x","y","rotation","mirror","designator","unique_id","footprint","bom","pcb","pins"]
                        .some(k=>!drawingEqual(old[k],after[k])) ||
                    !await verifyPart({kind:"add_part",expected_part:c.expected_part},id,candidate) ||
                    id!==old.id && (await parts.getAll(undefined,false)).some(p=>p.primitiveId===old.id))
                    return false;
                const evidence=await replacementEvidence(after);
                if(!evidence || !drawingEqual(evidence.contacts,contacts) ||
                    !drawingEqual(evidence.proof,step.proof) || !samePageSource(snapshot,await batchSource()))return false;
                return {old,live:after,routes:evidence.routes,snapshot};
            };
            let seen;
            // The API is asynchronous. Poll only reads, never dispatch twice.
            for(let attempt=0;attempt<10;attempt++){
                if(!await bound())return stop();
                seen=await observe();
                if(seen===false)return stop();
                if(seen)break;
                if(attempt===9 || Date.now()>=end)return stop();
                await new Promise(resolve=>setTimeout(resolve,300));
            }
            const directory=[];
            if(!await scope(directory) || !await replacementSiblings(address,directory,seen.live) ||
                !await confirmed() || !await bound() || !samePageSource(seen.snapshot,await batchSource()) ||
                !await matches())return stop();
            checkpoint=seen.snapshot;
            completed.push({old,live:seen.live,routes:seen.routes});
            row.state="confirmed";
        }

        // Reuse one guarded page save. Re-read every placed instance, all
        // contacted routes and both ends before and after the native save.
        phase="before_save";
        if(!maySend() || !await stable())return stop();
        const verify=async snapshot=>{
            const directory=[];
            if(!samePageSource(checkpoint,snapshot) || !await scope(directory) ||
                !await confirmed())return false;
            for(const [i,s] of completed.entries()){
                const evidence=await replacementEvidence(s.live);
                if(!evidence || !drawingEqual(evidence.contacts,review.targets[i].contacts) ||
                    !drawingEqual(evidence.routes,batchRoutes(review.targets[i].routes,completed)) ||
                    !await replacementSiblings(address,directory,s.live))return false;
            }
            return maySend() && await stable();
        };
        const outcome=await finishPageChange({id:completed[0].live.id,verify,matches:bound,save:true});
        return receipt(outcome);
    }catch{
        return stop();
    }
};
