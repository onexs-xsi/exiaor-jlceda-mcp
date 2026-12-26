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
if (q.sub_part!=null && !names.includes(q.sub_part)) return {issue:"unknown_sub_part"};
const selected=q.sub_part??(names.length===1?names[0]:null);
const details={source:"system",observed_at:new Date().toISOString(),id:device.uuid,name:device.name,part:prop.supplierId??null,
    manufacturer:prop.manufacturer??null,model:prop.manufacturerId??null,
    sub_parts:names,selected_sub_part:selected,
    footprint:footprint?.name??att.FootprintName??null,symbol:symbol?.name??att.SymbolName??null,
    model_name:att["3D Model Title"]??null,datasheet:att.Datasheet??null};
let sym=null,fp=null;
if (symbol?.libraryUuid===library && symbol.uuid && (selected||names.length<=1)) {
    try {sym=await eda.lib_Symbol.getGeometry(symbol.uuid,library,selected??undefined);}
    catch {sym=null;}
}
if (footprint?.libraryUuid===library && footprint.uuid) {
    try {fp=await eda.lib_Footprint.getGeometry(footprint.uuid,library);}
    catch {fp=null;}
}
const pins=Array.isArray(sym?.pins)?sym.pins.map(p=>({
    number:p.pinNumber??"",name:p.pinName,x:p.x,y:p.y,rotation:p.rotation,side:p.side,length:p.length,direction:p.direction
})):null;
const pads=Array.isArray(fp?.pads)?fp.pads.map(p=>({
    number:p.padNumber??"",x:p.x,y:p.y,width:p.width,height:p.height,rotation:p.rotation,
    type:p.type,shape:p.shape,plated:p.plated,layers:p.layerIds
})):null;
const attributes=Object.entries(att).filter(([k,v])=>["string","number","boolean"].includes(typeof v)
    && !["Symbol","Footprint","3D Model","3D Model Transform"].includes(k)).map(([key,value])=>({key,value}));
return {details,pins,pads,attributes,symbol_box:sym?.bodyBBox??null,footprint_box:fp?.bodyBBox??null};
