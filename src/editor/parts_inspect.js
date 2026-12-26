const library = await eda.lib_LibrariesList.getSystemLibraryUuid();
if (!library) return {issue:"system_library_unavailable"};
const q=req.input;
const device=await eda.lib_Device.get(q.device_id,library);
if (device?.uuid!==q.device_id || device.libraryUuid!==library)
    return {issue:"device_missing"};
const prop=device.property??{};
if (q.expected_part!=null && prop.supplierId!==q.expected_part)
    return {issue:"device_changed"};
const att=prop.otherProperty??{};
const symbol=device.association?.symbol;
const footprint=device.association?.footprint;
const names=device.subPartNames??[];
if(!Array.isArray(names) || names.some(s=>s!=="" && !label(s)) ||
    q.sub_part!=null && names.filter(s=>s===q.sub_part).length!==1) return {issue:"unknown_sub_part"};
const selected=q.sub_part??(names.length===1 && names[0]!==""?names[0]:null);
const sheet=datasheet(att.Datasheet);
const details={source:"system",observed_at:new Date().toISOString(),id:device.uuid,name:label(device.name),part:label(prop.supplierId),
    manufacturer:label(prop.manufacturer),model:label(prop.manufacturerId),
    sub_parts:names,selected_sub_part:selected,
    footprint:label(footprint?.name??att.FootprintName),symbol:label(symbol?.name??att.SymbolName),
    model_name:title(att["3D Model Title"],"model"),datasheet:sheet.url,
    datasheet_status:sheet.status,datasheet_content_read:sheet.content_read};
const geometry=async(ref,pad)=>{
    if(ref.status!=="declared") return null;
    if(!pad && names.length>1 && !selected) {ref.status="unit_required";return null;}
    const g=await attempt(()=>pad?eda.lib_Footprint.getGeometry(ref.id,library):
        eda.lib_Symbol.getGeometry(ref.id,library,selected??undefined));
    if(!g) ref.status="unavailable";
    else if((g.uuid!=null && g.uuid!==ref.id) || (g.libraryUuid!=null && g.libraryUuid!==library))
        ref.status="identity_mismatch";
    else if(!pad && (names.length>1 || selected && g.subPartName!=null && g.subPartName!=="") &&
        g.subPartName!==selected) ref.status="unit_unresolved";
    else if(!Array.isArray(pad?g.pads:g.pins)) ref.status="invalid_geometry";
    else {ref.status="present";return g;}
    return null;
};
const s=reference(library,symbol,device.association?.symbolUuid);
const f=reference(library,footprint,device.association?.footprintUuid);
const sym=await geometry(s,false),fp=await geometry(f,true);
details.symbol_geometry_status=s.status;
details.footprint_geometry_status=f.status;
const pins=Array.isArray(sym?.pins)?sym.pins.map(p=>({
    number:p.pinNumber??"",name:p.pinName,x:p.x,y:p.y,rotation:p.rotation,side:p.side,length:p.length,direction:p.direction
})):null;
const pads=Array.isArray(fp?.pads)?fp.pads.map(p=>({
    number:p.padNumber??"",x:p.x,y:p.y,width:p.width,height:p.height,rotation:p.rotation,
    type:p.type,shape:p.shape,plated:p.plated,layers:p.layerIds
})):null;
const attributes=Object.entries(att).filter(([key])=>publicKey(key) && !["Symbol","Footprint"].includes(key))
    .map(([key,raw])=>({key,value:publicScalar(raw)})).filter(row=>row.value!=null);
return {details,pins,pads,attributes,symbol_box:sym?.bodyBBox??null,footprint_box:fp?.bodyBBox??null};
