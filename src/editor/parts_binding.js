// Only the explicitly resolved project library. If a lookup fails, never
// default to a symbol's first unit, a name search or another library.
const q=req.input, library=q.library_id;
const scope=q.scope??"project_assets", geometryOnly=scope==="project_geometry";
if(!["project_geometry","project_assets"].includes(scope) || (geometryOnly && library!=="project"))
    return {issue:"library_unavailable"};
const current=async()=>{
    if(geometryOnly){
        const p=await attempt(()=>eda.dmt_Project.getCurrentProjectInfo());
        if(!p || p.itemType!=="Project" || p.uuid!==req.project_id || p.friendlyName!==req.project) return false;
    }
    return (await identify()).some(v=>v.role==="project" && v.status==="available" && v.library_id===library);
};
const mismatch={issue:"asset_identity_mismatch"};
const unresolved={issue:"unit_unresolved"};
const unavailable={issue:"geometry_unavailable"};
const changed={issue:"library_changed"};
const belongs=(v,key,kind)=>v?.uuid===key && (geometryOnly?id(v.libraryUuid)!=null:v.libraryUuid===library) &&
    ((!geometryOnly && v.libraryType==null) || v.libraryType===kind || v.libraryType===String(kind));
const local=(g,key,kind)=>g.uuid===key && (g.libraryUuid==null || g.libraryUuid===library) &&
    (!geometryOnly || g.libraryType==null || g.libraryType===kind || g.libraryType===String(kind));
const project=(entry,index,pad,unit)=>{
    const t=terminal(entry,pad);
    // Keep leading zeroes and case. A trimmed, omitted or compound number
    // cannot establish a one-to-one mapping.
    const n=pad?entry?.padNumber:entry?.pinNumber;
    let number=t.number;
    let state=t.number_status;
    if(number && typeof n==="string" && n!==number) {
        state="invalid";
        number=null;
    }
    if(number && (/[,，;；、|/\s]/.test(number) || /^\d+(?:-|\.\.|~|～)\d+$/.test(number))) {
        state="compound";
    }
    const row={unit,index,id:t.id,number,state};
    if(!pad) return {...row,role:"pin"};
    const hole=t.hole_diameter>0 || Number.isFinite(entry?.slotSize?.length) &&
        entry.slotSize.length>0 && Number.isFinite(entry.slotSize.width) && entry.slotSize.width>0;
    const role=t.type==="MARKER"?"marker":t.type==="TEST"?"test":
        t.type!=="NORMAL"?"unknown":
        hole && t.plated===false?"mechanical_candidate":
        (hole || entry?.holeType!=null || entry?.slotSize!=null) && t.plated!==true?"unknown":"pad";
    return {...row,role};
};
async function observe(){
    const rows=[],geometryOwners=[];
    if(!await current()) return {issue:"library_unavailable"};
    const symbol=await attempt(()=>eda.lib_Symbol.get(q.symbol_id,library));
    if(!symbol) return {issue:"asset_unavailable"};
    if(!belongs(symbol,q.symbol_id,2)) return mismatch;
    if(symbol.type!==2 && symbol.type!=="2") return {issue:"component_symbol_required"};
    const symbolOwner=symbol.libraryUuid;
    const declared=symbol.subPartNames;
    if(!Array.isArray(declared) || declared.length>32) return unresolved;
    const names=declared.length===1 && declared[0]===""?[]:[...declared];
    if(!names.every(v=>label(v) && v===v.trim()) || new Set(names).size!==names.length)
        return unresolved;
    if(q.sub_parts!=null || names.length>1) {
        if(!Array.isArray(q.sub_parts) || q.sub_parts.length!==names.length ||
            new Set(q.sub_parts).size!==names.length || !names.every(v=>q.sub_parts.includes(v))) return unresolved;
    }
    if(!await current()) return changed;
    const footprint=await attempt(()=>eda.lib_Footprint.get(q.footprint_id,library));
    if(!footprint) return {issue:"asset_unavailable"};
    if(!belongs(footprint,q.footprint_id,4)) return mismatch;
    const footprintOwner=footprint.libraryUuid;
    const units=names.length?names:[null];
    let pins=0;
    for(const [unit,name] of units.entries()){
        if(!await current()) return changed;
        const g=await attempt(()=>eda.lib_Symbol.getGeometry(q.symbol_id,library,name??undefined));
        if(!g || !Array.isArray(g.pins)) return unavailable;
        if(!local(g,q.symbol_id,2)) return mismatch;
        if((units.length>1 || (g.subPartName!=null && g.subPartName!=="")) && g.subPartName!==name) return unresolved;
        pins+=g.pins.length;
        geometryOwners.push(g.libraryUuid===library);
        if(pins>4096) return {issue:"binding_too_large"};
        for(let i=0;i<g.pins.length;i++) rows.push(project(g.pins[i],i,false,unit));
    }
    if(!await current()) return changed;
    const g=await attempt(()=>eda.lib_Footprint.getGeometry(q.footprint_id,library));
    if(!g || !Array.isArray(g.pads)) return unavailable;
    if(!local(g,q.footprint_id,4)) return mismatch;
    geometryOwners.push(g.libraryUuid===library);
    if(g.pads.length>10000) return {issue:"binding_too_large"};
    for(let i=0;i<g.pads.length;i++) rows.push(project(g.pads[i],i,true,null));
    if(!await current()) return changed;
    return {role:"project",scope,library_id:library,asset_type:"binding",symbol_id:q.symbol_id,
        footprint_id:q.footprint_id,sub_parts:names,items:rows,metadata_owners:[symbolOwner,footprintOwner],
        geometry_owner_reported:geometryOwners};
}
const first=await observe();
if(first.issue) return first;
if(geometryOnly){
    const second=await observe();
    if(second.issue) return second;
    if(JSON.stringify(first)!==JSON.stringify(second)) return {issue:"binding_changed"};
}
return {...first,observation_count:geometryOnly?2:1,observed_at:new Date().toISOString()};
