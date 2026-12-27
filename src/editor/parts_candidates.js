const q=req.input;
const system=async()=>(await identify()).find(s=>s.role==="system")?.library_id;
const library=await system();
if(!library) return {issue:"system_library_unavailable"};

const specification=(attrs,key)=>{
    if(!attrs || !Object.hasOwn(attrs,key) || attrs[key]==null || attrs[key]==="")
        return {key,status:"not_reported",value:null};
    const value=publicScalar(attrs[key]);
    return {key,status:value==null?"omitted":"present",value};
};
const geometry=async(ref,pad,unit,multi)=>{
    if(q.counts && !(pad?q.counts.pads:q.counts.pins)) return null;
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
        if(q.counts) {
            // Count physical rows, including repeated terminal numbers. An
            // empty or malformed geometry is insufficient evidence even for 0.
            const credible=row=>{
                if(!row || typeof row!=="object" || Array.isArray(row)) return false;
                const t=terminal(row,pad);
                return t.id!=null || t.number!=null || (t.x!=null && t.y!=null);
            };
            if(!rows.length || !Array.from(rows).every(credible)) {
                ref.status="invalid_geometry";
                return null;
            }
            return rows.length;
        }
        return rows.map(entry=>terminal(entry,pad));
    }
    return null;
};
const read=async candidate=>{
    const fetchItem=()=>eda.lib_Device.get(candidate.device_id,library);
    const item=q.counts?await attempt(fetchItem):await fetchItem();
    if(q.counts && item===null) return {issue:"device_unavailable"};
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
    const specs=q.attributes.map(key=>specification(p.otherProperty,key));
    if(q.counts) return {details:{
        device_id:item.uuid,part:p.supplierId,selected_sub_part:selected,
        manufacturer:label(p.manufacturer),model:label(p.manufacturerId),
        supplier:label(p.supplier),datasheet:datasheet(p.otherProperty?.Datasheet),
        package:footprint.id?label(a?.footprint?.name):null,symbol,footprint
    },specs,pins,pads};
    const details={device_id:item.uuid,name:label(item.name),part:p.supplierId,manufacturer:label(p.manufacturer),
        model:label(p.manufacturerId),symbol,footprint,selected_sub_part:selected,
        sub_part_count:units?.length??null,sub_parts:units?.slice(0,256).map(label)??null,
        sub_parts_truncated:units!=null && units.length>256,datasheet:datasheet(p.otherProperty?.Datasheet)};
    return {details,specs,pins,pads};
};
