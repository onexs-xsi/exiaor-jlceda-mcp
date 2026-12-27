const q=req.input;
const sources=await identify();
const stamp=()=>new Date().toISOString();
if(q.op==="libraries") return {items:sources,observed_at:stamp()};
const source=sources.find(s=>s.status==="available" && s.library_id===q.library_id);
if(!source) return {issue:"library_unavailable"};
const library=source.library_id;
const mismatch={issue:"asset_identity_mismatch"};
const unavailable={issue:"geometry_unavailable"};
const unitError={issue:"unit_unresolved"};
const type=q.asset_type;
let api,code;
switch(type){
    case "device": api=eda.lib_Device; code="3"; break;
    case "symbol": api=eda.lib_Symbol; code="2"; break;
    case "footprint": api=eda.lib_Footprint; code="4"; break;
    case "model": api=eda.lib_3DModel; code="5"; break;
    default: return mismatch;
}
// The current project worker distinguishes its selector from the owner
// recorded on a symbol, footprint or device. A team ID is never a selector.
const worker=source.role==="project" && library==="project" && type!=="model";
const context=async()=>{
    // editor::query supplies the binding outside input. Never infer it from
    // metadata or accept a caller's input.project_id as a replacement.
    if(!worker || !id(req.project_id) || typeof req.project!=="string" || !req.project.trim())return null;
    const p=await attempt(()=>eda.dmt_Project.getCurrentProjectInfo());
    const system=sources.find(r=>r.role==="system")?.library_id;
    if(p?.itemType!=="Project" || p.uuid!==req.project_id || p.friendlyName!==req.project ||
       !system || system.toLowerCase()===library ||
       p.uuid===system || p.teamUuid===system || p.teamUuid && !id(p.teamUuid))return null;
    return {project:p.uuid,team:id(p.teamUuid)};
};
const initial=await context();
const stable=async()=>{
    const p=await context();
    return !!initial && p?.project===initial.project && p.team===initial.team;
};
if(worker && !initial)return {issue:"library_changed"};
const owner=value=>value===library || !!initial && (value===initial.project ||
    type!=="device" && !!initial.team && value===initial.team);
const belongs=item=>owner(item?.libraryUuid) && id(item.uuid) &&
    (item.libraryType==null || item.libraryType===code || item.libraryType===Number(code));
const identity=item=>({id:item.uuid,name:title(item.name,type),
    ...(type==="symbol"?{symbol_type:item.type==="2"?2:Number.isSafeInteger(item.type)?item.type:null}:{})});
const link=(ref,bare)=>reference(initial && type==="device" && ref?.libraryUuid===initial.project?
    initial.project:library,ref,bare);
const describe=(item,hit)=>{
    if(type==="device"){
        const a=hit?item:item.association;
        const p=item.property,fields=hit?item.otherProperty:null;
        const related=(ref,bare,property)=>{
            const value=link(ref,bare);
            return initial && property && value.status==="declared" && property!==value.id?
                {status:"inconsistent"}:value;
        };
        return {part:label(hit?fields?.["Supplier Part"]:p?.supplierId),
            manufacturer:label(hit?fields?.Manufacturer:p?.manufacturer),
            model:label(hit?fields?.["Manufacturer Part"]:p?.manufacturerId),
            symbol:related(a?.symbol,a?.symbolUuid,fields?.Symbol),
            footprint:related(a?.footprint,a?.footprintUuid,fields?.Footprint),
            ...(hit?{model_3d:link(a.model3D,a.model3DUuid)}:{})};
    }
    if(type==="footprint" && !hit) return {model_3d:link(item.model3D)};
    return {};
};
const search=async()=>{
    let rows;
    if(q.properties!=null){
        if(type!=="device" || source.role!=="system" || q.query!=null) return {issue:"system_properties_required"};
        const fields={name:"name",part_number:"partNumber",supplier_id:"supplierId",
            value:"value",symbol_name:"symbolName",footprint_name:"footprintName"};
        const criteria={};
        for(const [key,field] of Object.entries(fields))
            if(q.properties[key]!=null) criteria[field]=q.properties[key];
        if(!Object.keys(criteria).length) return {issue:"system_properties_required"};
        rows=await api.searchByProperties(criteria,library,undefined,undefined,q.page_size,q.page);
    } else {
    // Device and symbol have an extra symbolType argument before pagination.
        rows=type==="device" || type==="symbol" ?
            await api.search(q.query,library,undefined,undefined,q.page_size,q.page):
            await api.search(q.query,library,undefined,q.page_size,q.page);
    }
    if(!Array.isArray(rows) || rows.length>q.page_size) return {issue:"library_query_failed"};
    const seen=new Set(), missing=[];
    for(const row of rows){
        if(!id(row?.uuid) || seen.has(row.uuid)) return mismatch;
        seen.add(row.uuid);
        if(belongs(row)) continue;
        // Property hits on the system catalog may omit libraryUuid. Never
        // attach our own ID to these rows. Return only re-identified objects.
        if(q.properties==null || row.libraryUuid!=null ||
            row.libraryType!=null && row.libraryType!==code && row.libraryType!==Number(code)) return mismatch;
        missing.push(row);
    }
    const resolved=new Map();
    if(missing.length){
        const supplier=row=>label(row.otherProperty?.["Supplier Part"]);
        const codes=[...new Set(missing.map(supplier).filter(s=>/^C[0-9]+$/.test(s)))];
        if(codes.length){
            const matches=await api.getByLcscIds(codes,library,true);
            if(!Array.isArray(matches)) return mismatch;
            for(const row of missing){
                const part=supplier(row);
                if(!codes.includes(part)) continue;
                const hits=matches.filter(h=>h?.uuid===row.uuid && supplier(h)===part);
                if(hits.length!==1 || !belongs(hits[0])) return mismatch;
                resolved.set(row.uuid,{object:hits[0],hit:true});
            }
        }
        for(const row of missing){
            if(resolved.has(row.uuid)) continue;
            const item=await api.get(row.uuid,library);
            if(!belongs(item) || item.uuid!==row.uuid ||
                supplier(row) && supplier(row)!==item.property?.supplierId) return mismatch;
            resolved.set(row.uuid,{object:item,hit:false});
        }
    }
    return {items:rows.map(row=>{
        const {object,hit}=resolved.get(row.uuid)??{object:row,hit:true};
        return {...identity(object),...describe(object,hit)};
    })};
};
// A UUID lookup alone does not distinguish projects in the same team.
// Confirm an indirect owner against the actual project inventory.
const listed=async()=>{
    let hit;
    const seen=new Set();
    for(let page=1;page<=101;page++){
        if(!await stable())return {issue:"library_changed"};
        const rows=type==="footprint"?await api.search("",library,undefined,100,page):
            await api.search("",library,undefined,undefined,100,page);
        if(!Array.isArray(rows) || rows.length>100)return {issue:"library_query_failed"};
        for(const row of rows){
            if(!id(row?.uuid) || seen.has(row.uuid) || seen.size>=10000)return mismatch;
            seen.add(row.uuid);
            if(row.uuid===q.id)hit=row;
        }
        if(rows.length<100){
            if(!hit)return {issue:"asset_unavailable"};
            return belongs(hit)?{item:hit}:mismatch;
        }
    }
    return mismatch;
};
const get=async()=>{
    let item,evidence="get";
    try{item=await api.get(q.id,library);}
    catch(e){
        if(!initial || type!=="device" || q.view!=="summary")throw e;
        if(!await stable())return {issue:"library_changed"};
    }
    if(initial && item==null && type==="device" && q.view==="summary"){
        const found=await listed();
        if(found.issue)return found;
        item=found.item;
        evidence="project_search";
    }
    if(item==null) return {issue:"asset_unavailable"};
    if(!belongs(item) || item.uuid!==q.id) return mismatch;
    if(initial && item.libraryUuid!==library && evidence==="get"){
        const found=await listed();
        if(found.issue)return found.issue==="asset_unavailable"?mismatch:found;
        const seen=found.item;
        if(!label(item.name) || seen.name!==item.name || seen.libraryUuid!==item.libraryUuid)return mismatch;
        evidence="project_search_and_get";
    }
    const asset=identity(item);
    const names=Array.isArray(item.subPartNames)?item.subPartNames:null;
    const page=rows=>rows.slice(q.offset,q.offset+q.limit);
    if(q.view==="summary"){
        const summary={...asset,...describe(item,evidence==="project_search")};
        if(type==="symbol" || type==="device"){
            summary.sub_part_count=names?.length??null;
            summary.sub_parts=names?.slice(0,256).map(n=>names.length===1 && n===""?"":label(n))??null;
            summary.sub_parts_truncated=names!=null && names.length>256;
        }
        return {asset,identity_evidence:evidence,total:1,items:page([summary])};
    }
    const pad=q.view==="pads";
    let geometry;
    if(initial && !await stable())return {issue:"library_changed"};
    if(pad && type==="footprint") geometry=await attempt(()=>api.getGeometry(q.id,library));
    else if(q.view==="pins" && type==="symbol"){
        // Omitting the unit on a multi-unit item silently selects its first unit.
        if(!names || (names.length>1 && !q.sub_part)) return unitError;
        const selected=q.sub_part??(names.length===1 && names[0]!==""?names[0]:null);
        if(selected!=null && (!label(selected) || names.filter(n=>n===selected).length!==1)) return unitError;
        if(names.length===1 && names[0]==null) return unitError;
        geometry=await attempt(()=>api.getGeometry(q.id,library,selected??undefined));
        if(geometry && (names.length>1 || geometry.subPartName) && geometry.subPartName!==selected)
            return unitError;
        asset.selected_sub_part=selected;
    } else return unavailable;
    // Geometry has a UUID but need not report libraryUuid. The preceding get()
    // bound the object to the library passed explicitly to both operations.
    if(!geometry) return unavailable;
    if(geometry.uuid!==item.uuid || geometry.libraryType!=null && ![code,Number(code)].includes(geometry.libraryType) ||
        (geometry.libraryUuid!=null &&
        geometry.libraryUuid!==library && geometry.libraryUuid!==item.libraryUuid)) return mismatch;
    const rows=pad?geometry.pads:geometry.pins;
    if(!Array.isArray(rows)) return unavailable;
    return {asset,identity_evidence:evidence,total:rows.length,items:page(rows).map(entry=>terminal(entry,pad))};
};
const result=await attempt(q.op==="search"?search:get);
if(!result) return {issue:"library_query_failed"};
if(result.issue) return result;
const after=await identify();
if(!after.some(s=>s.role===source.role && s.library_id===library) || initial &&
    (sources[1].library_id!==after[1].library_id || !await stable()))return {issue:"library_changed"};
return {...result,library_id:library,role:source.role,asset_type:type,observed_at:stamp()};
