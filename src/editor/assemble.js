// Page-scoped getter evidence must agree with this exact document's source.
const moduleChanged={issue:"page_changed"};
const moduleRead=async fn=>{
    const currentPage=async()=>{
        const d=await active();
        return d?.uuid===page.uuid && d.tabId===current.tabId && d.documentType===1 && d.parentProjectUuid===uuid;
    };
    if(!await currentPage()) throw moduleChanged;
    const value=await fn();
    if(!await currentPage()) throw moduleChanged;
    return value;
};
// The active page stores local device/symbol references on child ATTR records.
// The supplier and footprint can be inherited and absent or blank here.
const moduleIdentities=(source,boundIds,listedIds,checkOtherParts)=>{
    const result=new Map();
    if(!boundIds.size && !checkOtherParts) return {identities:result,unlistedAnchors:[]};
    const keys=new Set(["Device","Symbol","Designator","Unique ID","Supplier Part","Footprint"]);
    const unlistedComponents=new Map(),otherFields=new Map();
    try {
        const {body}=sourceDocument(source,page.uuid,"SCH_PAGE");
        for(const raw of body.trimEnd().split("\n")){
            if(!raw.trim()) continue;
            const [outer,inner]=sourceFields(raw.trimEnd());
            const header=JSON.parse(outer);
            if(checkOtherParts && header.type==="COMPONENT" && !listedIds.has(header.id)){
                const d=JSON.parse(inner.replace(/\|$/,""));
                unlistedComponents.set(header.id,[d.x,-d.y]);
            }
            if(header.type!=="ATTR") continue;
            const d=JSON.parse(inner.replace(/\|$/,""));
            if(!keys.has(d.key)) continue;
            if(!boundIds.has(d.parentId)){
                // Fresh placements have both records even before annotation.
                if(checkOtherParts && !listedIds.has(d.parentId) &&
                    (d.key==="Designator" || d.key==="Unique ID" || typeof d.value==="string" && d.value.trim())){
                    if(!otherFields.has(d.parentId)) otherFields.set(d.parentId,new Set());
                    otherFields.get(d.parentId).add(d.key);
                }
                continue;
            }
            if(!result.has(d.parentId)) result.set(d.parentId,new Map());
            const fields=result.get(d.parentId);
            if(fields.has(d.key)) return null;
            fields.set(d.key,d.value);
        }
    } catch { return null; }
    // A missing ordinary part has unenumerated pins even when its origin is far
    // from the route. A frame or a marker lacking part identity is not a part.
    for(const id of unlistedComponents.keys()){
        if(["Device","Symbol","Designator","Unique ID"].every(key=>otherFields.get(id)?.has(key))) return null;
    }
    return {identities:result,unlistedAnchors:[...unlistedComponents.values()]};
};
const moduleIdentityMatches=(fields,row)=>{
    if(!fields) return false;
    for(const [key,value] of [["Device",row.component?.uuid],["Symbol",row.symbol?.uuid]]){
        if(typeof value!=="string" || !value.trim() || fields.get(key)!==value) return false;
    }
    // Before numbering, a newly placed device has an explicit null Designator
    // and an empty Unique ID. Its getter shows a placeholder such as R?.
    // Never use that shared placeholder to identify or locate a part.
    const mark=fields.get("Designator");
    if(typeof row.uniqueId!=="string" || fields.get("Unique ID")!==row.uniqueId ||
        row.uniqueId!=="" && !row.uniqueId.trim() ||
        typeof row.designator!=="string" || !row.designator.trim() ||
        mark!==row.designator && !(mark===null && /^[^\s?]+\?$/.test(row.designator))) return false;
    return [["Supplier Part",row.supplierId],["Footprint",row.footprint?.uuid]].every(([key,value])=>{
        const source=fields.get(key);
        return source==null || source==="" || typeof source==="string" && source===value;
    });
};
const assemble=async () => {
    const source=await moduleRead(()=>eda.sys_FileManager.getDocumentSource());
    if(typeof source!=="string" || !source) return {issue:"no_source"};
    let guard;
    try { guard=guardSource(source); } catch { return moduleChanged; }
    const evidence=pageEvidence(source);
    const uncertain={issue:"module_source"};
    const parts=eda.sch_PrimitiveComponent;
    const rows=await moduleRead(()=>parts.getAll(undefined,false));
    const unavailable={issue:"drawing_unavailable"};
    if(!Array.isArray(rows) || rows.some(p=>!p.primitiveId ||
        (p.componentType!=="sheet" && (!Number.isFinite(p.x) || !Number.isFinite(p.y)))) ||
        new Set(rows.map(p=>p.primitiveId)).size!==rows.length) return unavailable;
    if(!evidence) return uncertain;
    const bound=query.parts.filter(p=>p.id);
    const boundAliases=new Set(bound.map(p=>p.alias));
    const checkPaths=query.wires.some(w=>w.via.length || boundAliases.has(w.from.alias) && boundAliases.has(w.to.alias));
    const inventory=moduleIdentities(source,new Set(bound.map(p=>p.id)),new Set(rows.map(p=>p.primitiveId)),checkPaths);
    if(!inventory) return uncertain;
    const devices=rows.filter(p=>p.componentType==="part");
    if(query.wires.length && devices.length+query.parts.filter(p=>!p.id).length>2000) return unavailable;

    // Reuse the placement readback contract, using one checked page inventory
    // and the same checked terminal observations for both placements and paths.
    const observedPins=new Map();
    const readPins=async id=>{
        if(!observedPins.has(id)) observedPins.set(id,await moduleRead(()=>parts.getAllPinsByPrimitiveId(id)));
        return observedPins.get(id);
    };
    const {inspectPart,verifyPart}=modulePartChecks({
        lib_LibrariesList:eda.lib_LibrariesList,lib_Device:eda.lib_Device,
        lib_Symbol:eda.lib_Symbol,lib_Footprint:eda.lib_Footprint,
        sch_PrimitiveComponent:{getAll:async()=>rows,getAllPinsByPrimitiveId:readPins}
    });

    const catalog=new Map(), units=new Map();
    const mismatch={issue:"module_part"}, badPin={issue:"module_pin"};
    let candidate=null;
    for(const {alias,change,id} of query.parts){
        const occupants=rows.filter(p=>p.componentType!=="sheet" && p.x===change.x && p.y===change.y);
        if(!id && occupants.length) return {issue:"module_occupied"};
        if(id && (occupants.length!==1 || occupants[0].primitiveId!==id)) return mismatch;
        if(!id && !evidence.emptyAt(change.x,change.y)) return uncertain;
        const key=JSON.stringify([change.device_id,change.expected_part,change.sub_part]);
        if(!catalog.has(key)){
            const result=await moduleRead(()=>inspectPart(change));
            if(result.issue) return result;
            catalog.set(key,result.before);
        }
        const before=catalog.get(key);
        // Use the same catalog and document-local identity rules as placement readback.
        if(id && !await moduleRead(()=>verifyPart(change,id,before))) return mismatch;
        if(id && (!evidence.hasComponent(id,change) || !moduleIdentityMatches(inventory.identities.get(id),occupants[0])))
            return uncertain;
        if(!id && !candidate) candidate=before;
        units.set(alias,{id,before});
    }
    // A bound endpoint can already be unusable before the opposite part is
    // placed. Reuse the checked pin group rather than deferring that failure.
    const terminals=new Map();
    for(const wire of query.wires){
        for(const anchor of [wire.from,wire.to]){
            const unit=units.get(anchor.alias);
            if(unit.before.pin_numbers.filter(n=>n===anchor.pin_number).length!==1) return badPin;
            if(!unit.id) continue;
            const group=observedPins.get(unit.id);
            const found=group?.filter(p=>String(p.pinNumber??"")===anchor.pin_number);
            if(found?.length!==1) return badPin;
            const p=found[0];
            const grid=n=>Number.isInteger(n) && n>=-2147483648 && n<=2147483647;
            if(typeof p.primitiveId!=="string" || !p.primitiveId.trim() || p.noConnected!==false || !grid(p.x) || !grid(p.y) ||
                group.some(other=>other!==p && p.primitiveId===other.primitiveId)) return badPin;
            terminals.set(anchor,p);
        }
    }

    const routes=[],knownPaths=[];
    if(checkPaths){
        // Resolve the live component + terminal pair, never a catalog pin UUID.
        // Read contacts once per page device across the whole template.
        const contacts=rows.filter(p=>p.componentType!=="part" && p.componentType!=="sheet").map(p=>({p,owner:null}));
        for(let i=0;i<devices.length;i+=8){
            const batch=devices.slice(i,i+8);
            const groups=await moduleRead(()=>Promise.all(batch.map(p=>readPins(p.primitiveId))));
            for(const [j,group] of groups.entries()){
                if(!Array.isArray(group) || group.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.y)))
                    return unavailable;
                for(const p of group) contacts.push({p,owner:batch[j].primitiveId});
            }
        }
        const wires=await moduleRead(()=>eda.sch_PrimitiveWire.getAll());
        if(!Array.isArray(wires)) return unavailable;
        const actual=new Map();
        for(const w of wires){
            const segments=wireGroups(w.line);
            if(!segments || !w.primitiveId || actual.has(w.primitiveId)) return unavailable;
            actual.set(w.primitiveId,{net:w.net,segments});
        }
        const conflict={issue:"module_wire"};
        const pathIssue=(segments,except)=>{
            for(const [id,wire] of actual){
                if(id!==except && wire.segments.some(s=>segments.some(t=>drawingTouches(t,s)))) return conflict;
            }
            const status=evidence.wirePathStatus(segments,except);
            return status==="clear" ? null : status==="occupied" ? conflict : uncertain;
        };
        const planned=[];
        for(const [index,{id,from,to,net,via}] of query.wires.entries()){
            const ends=[terminals.get(from),terminals.get(to)];
            const route=ends.map((p,i)=>p?{
                component_id:units.get(i===0?from.alias:to.alias).id,
                pin_id:p.primitiveId,point:[p.x,p.y]
            }:null);
            const points=[route[0]?.point,...via,route[1]?.point].filter(Boolean);
            if(candidate){
                if(!via.length && !ends.every(Boolean)) continue;
                if(points.length>=2) knownPaths.push({index,points});
            }
            const segments=points.length===1?[[...points[0],...points[0]]]:drawingPath(points);
            if(inventory.unlistedAnchors.some(([x,y])=>segments.some(s=>drawingCovers(s,x,y)))) return uncertain;
            const bound=actual.get(id);
            if(id && (bound?.net!==net ||
                !drawingEqual(wireKey(bound.segments),wireKey(segments)))) return conflict;
            if(id && !evidence.hasWire(id,segments,net)) return uncertain;
            const touches=s=>segments.some(t=>drawingTouches(s,t));
            const issue=pathIssue(segments,id);
            if(issue) return issue;
            if(planned.some(touches)) return conflict;
            planned.push(...segments);
            if(contacts.some(({p,owner})=>!route.some(r=>r && r.component_id===owner && r.pin_id===p.primitiveId) &&
                segments.some(s=>drawingCovers(s,p.x,p.y))))
                return conflict;
            if(!candidate) routes.push(route);
        }
    }
    const after=await moduleRead(()=>eda.sys_FileManager.getDocumentSource());
    try {
        if(typeof after!=="string" || guardSource(after)!==guard ||
            source.slice(source.indexOf("\n")+1)!==after.slice(after.indexOf("\n")+1)) return moduleChanged;
    } catch { return moduleChanged; }
    return {tab:current.tabId,source:after,candidate,routes,known_paths:knownPaths};
};
return readPage(async()=>{
    try { return await assemble(); }
    catch(e) { if(e===moduleChanged) return e; throw e; }
});
