const q=req.input;
const system=async()=>(await identify()).find(s=>s.role==="system")?.library_id;
const library=await system();
if(!library) return {issue:"system_library_unavailable"};

// A library string is not a document fetch. Do not forward credentials,
// local paths, query parameters, fragments or arbitrary inline content.
const datasheet=value=>{
    const missing={status:"not_reported",url:null,content_read:false};
    const omitted={...missing,status:"omitted"};
    if(value==null || value==="") return missing;
    if(typeof value!=="string" || value.length>512 ||
        !/^https:\/\/[a-z0-9.-]+\/[^\\\s?#\x00-\x1f\x7f]*$/i.test(value)) return omitted;
    try {
        const host=new URL(value).hostname;
        if(!/(^|\.)(lcsc\.com|szlcsc\.com|lceda\.cn|easyeda\.com)$/i.test(host)) return omitted;
        return {status:"declared_https",url:value,content_read:false};
    }catch{return omitted;}
};
const specification=(attrs,key)=>{
    if(!attrs || !Object.hasOwn(attrs,key) || attrs[key]==null || attrs[key]==="")
        return {key,status:"not_reported",value:null};
    const raw=attrs[key];
    const value=typeof raw==="boolean" || Number.isFinite(raw)?raw:label(raw);
    return {key,status:value==null?"omitted":"present",value};
};
const geometry=async(ref,pad,unit,multi)=>{
    if(ref.status!=="declared") return null;
    const g=await attempt(()=>pad?eda.lib_Footprint.getGeometry(ref.id,library):
        eda.lib_Symbol.getGeometry(ref.id,library,unit??undefined));
    const rows=pad?g?.pads:g?.pins;
    if(!g) ref.status="unavailable";
    else if(g.uuid!==ref.id || (g.libraryUuid!=null && g.libraryUuid!==library)) ref.status="identity_mismatch";
    else if(!pad && (multi || g.subPartName) && g.subPartName!==unit) ref.status="unit_unresolved";
    else if(!Array.isArray(rows)) ref.status="invalid_geometry";
    else if(rows.length>(pad?10000:4096)) ref.status="too_large";
    else {
        ref.status="present";
        return rows.map(entry=>terminal(entry,pad));
    }
    return null;
};
const read=async candidate=>{
    const item=await eda.lib_Device.get(candidate.device_id,library);
    if(item?.uuid!==candidate.device_id || item.libraryUuid!==library ||
        (item.libraryType!=null && !["3",3].includes(item.libraryType))) return {issue:"device_missing"};
    const p=item.property;
    if(p?.supplierId!==candidate.expected_part) return {issue:"device_changed"};
    const a=item.association;
    const symbol=reference(library,a?.symbol,a?.symbolUuid);
    const footprint=reference(library,a?.footprint,a?.footprintUuid);
    const units=Array.isArray(item.subPartNames)?item.subPartNames:null;
    const selected=candidate.sub_part??(units?.length===1?label(units[0]):null);
    if(candidate.sub_part!=null && (!label(selected) || units?.filter(x=>x===selected).length!==1))
        return {issue:"unknown_sub_part"};
    if(symbol.status==="declared" && (!units || (!selected && (units.length>1 ||
        (units.length===1 && units[0]!==""))))) symbol.status="unit_unresolved";
    const [pins,pads]=await Promise.all([
        geometry(symbol,false,selected,units?.length>1),
        geometry(footprint,true,null,false)
    ]);
    const details={device_id:item.uuid,name:label(item.name),part:p.supplierId,manufacturer:label(p.manufacturer),
        model:label(p.manufacturerId),symbol,footprint,selected_sub_part:selected,
        sub_part_count:units?.length??null,sub_parts:units?.slice(0,256).map(label)??null,
        sub_parts_truncated:units!=null && units.length>256,datasheet:datasheet(p.otherProperty?.Datasheet)};
    return {details,specs:q.attributes.map(key=>specification(p.otherProperty,key)),pins,pads};
};
const [left,right]=await Promise.all([read(q.left),read(q.right)]);
if(left.issue) return left;
if(right.issue) return right;
if(await system()!==library) return {issue:"system_library_unavailable"};
return {library_id:library,left,right,observed_at:new Date().toISOString()};
