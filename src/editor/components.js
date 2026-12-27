const parts = eda.sch_PrimitiveComponent;
const isPartChange = c => ["add_part","update_part","remove_part"].includes(c.kind);
const inspectPart = async (c,observe) => {
    if (c.kind==="add_part") {
        const library=await eda.lib_LibrariesList.getSystemLibraryUuid();
        if (!library) return {issue:"system_library_unavailable"};
        const item=await eda.lib_Device.get(c.device_id,library);
        if(item?.uuid!==c.device_id || item.libraryUuid!==library) return {issue:"device_missing"};
        if(item.property?.supplierId!==c.expected_part) return {issue:"device_changed"};
        const choices=item.subPartNames??[];
        if(Array.isArray(choices) && choices.length>1) observe?.({multiple:true});
        if(!Array.isArray(choices) || choices.some(s=>typeof s!=="string") ||
            choices.length>1 && !c.sub_part ||
            c.sub_part!=null && choices.filter(s=>s===c.sub_part).length!==1)
            return {issue:"unknown_sub_part"};
        let unit=c.sub_part??(choices[0]||null);
        const symbol=item.association?.symbol;
        const fp=item.association?.footprint;
        const reference=(ref,bare)=>typeof ref?.uuid==="string" && ref.uuid.trim() &&
            ref.libraryUuid===library && (!bare || bare===ref.uuid);
        if(!reference(symbol,item.association?.symbolUuid) ||
            (fp?.uuid || item.association?.footprintUuid) && !reference(fp,item.association?.footprintUuid))
            return {issue:"missing_symbol"};
        const [geometry,sym,footprint]=await Promise.all([
            eda.lib_Symbol.getGeometry(symbol.uuid,library,unit??undefined),
            eda.lib_Symbol.get(symbol.uuid,library),
            fp?.uuid?eda.lib_Footprint.get(fp.uuid,library):null
        ]);
        // Default-unit lookups may omit identity fields. Never accept a
        // contradictory one, or infer which unit a multi-unit getter chose.
        const matches=(row,ref)=>row && (row.uuid==null || row.uuid===ref.uuid) &&
            (row.libraryUuid==null || row.libraryUuid===library);
        if(!matches(geometry,symbol) || !Array.isArray(geometry.pins) || !geometry.pins.length ||
            geometry.pins.some(p=>!p || typeof p!=="object" || Array.isArray(p)) ||
            !matches(sym,symbol) || !sym.name || fp?.uuid && (!matches(footprint,fp) || !footprint.name))
            return {issue:"missing_symbol"};
        const units=sym.subPartNames??[];
        if(Array.isArray(units) && units.length>1) observe?.({multiple:true});
        if(!Array.isArray(units) || units.some(s=>typeof s!=="string") ||
            units.length>1 && !c.sub_part ||
            unit && units.some(Boolean) && units.filter(s=>s===unit).length!==1)
            return {issue:"unknown_sub_part"};
        if(!unit && units.length===1 && units[0] && geometry.subPartName===units[0]) unit=units[0];
        if(!unit && units.length===1 && units[0] && geometry.subPartName && units[0]!==geometry.subPartName)
            return {issue:"unknown_sub_part"};
        if((choices.length>1 || units.length>1 || unit && geometry.subPartName!=null && geometry.subPartName!=="") &&
            geometry.subPartName!==unit) return {issue:"unknown_sub_part"};
        observe?.({geometry});
        return {before:{device_id:item.uuid,library_id:library,name:item.name,
            part:item.property.supplierId,unit,symbol_id:symbol.uuid,
            symbol:sym.name,footprint:footprint?.name??null,manufacturer:item.property.manufacturer,
            model:item.property.manufacturerId,
            footprint_id:item.association?.footprint?.uuid??null,
            pin_numbers:geometry.pins.map(p=>String(p.pinNumber??"")).sort()}};
    }
    const item=await parts.get(c.id);
    if(item?.primitiveId!==c.id || item.componentType!=="part") return {issue:"part_missing"};
    if(c.kind==="remove_part" && (!drawingUnlocked(item) || item.parentPrimitiveId)) return {issue:"item_source_conflict"};
    if(c.designator!=null && c.designator!==item.designator &&
        (await parts.getAll(undefined,false)).some(t=>t.primitiveId!==c.id&&t.componentType==="part"&&t.designator===c.designator))
        return {issue:"designator_used"};
    const pins=await parts.getAllPinsByPrimitiveId(c.id);
    if(!Array.isArray(pins)) return {issue:"no_pin_data"};
    // Keep unrelated properties in the host. Preview only returns requested keys.
    const retained=c.kind==="update_part"?{...(item.otherProperty??{})}:{};
    if(Object.keys(c.properties??{}).length &&
        Object.entries(retained).some(([k,v])=>["__proto__","prototype","constructor"].includes(k) ||
            typeof v!=="string"))return {issue:"property_conflict"};
    return {retained,before:{id:item.primitiveId,name:item.name,designator:item.designator,
        device_id:item.component?.uuid,part:item.supplierId,unit:item.subPartName,
        ...(c.kind==="remove_part"?{unique_id:item.uniqueId??null,symbol_id:item.symbol?.uuid??null}:{}),
        x:item.x,y:item.y,rotation:item.rotation,mirror:item.mirror,bom:item.addIntoBom,pcb:item.addIntoPcb,
        properties:Object.fromEntries(Object.keys(c.properties??{}).map(k=>[k,item.otherProperty?.[k]??null])),
        pins:pins.map(p=>({id:p.primitiveId,number:p.pinNumber,x:p.x,y:p.y,no_connect:p.noConnected}))}};
};
const applyPart = async (c,before) => {
    if(c.kind==="add_part"){
        // 4.1.140 create() uses the opposite angle from modify(), getAll()
        // and the page source. Keep requests and verification in page units.
        const createRotation=(360-c.rotation)%360;
        const item=await parts.create({uuid:c.device_id,libraryUuid:before.library_id},
            c.x,c.y,before.unit??undefined,createRotation,c.mirror);
        return item?.primitiveId??null;
    }
    if(c.kind==="remove_part") return await parts.delete(c.id)===true?c.id:null;
    const patch={};
    for(const key of ["x","y","rotation","mirror","designator","name"]) {
        if(c[key]!=null) patch[key]=c[key];
    }
    if(c.bom!=null) patch.addIntoBom=c.bom;
    if(c.pcb!=null) patch.addIntoPcb=c.pcb;
    if(Object.keys(c.properties).length) patch.otherProperty={...before.retained,...c.properties};
    const changed=await parts.modify(c.id,patch);
    return changed?.primitiveId===c.id?c.id:null;
};
const verifyPart = async (c,id,before) => {
    const items=await parts.getAll(undefined,false);
    if(!Array.isArray(items))return false;
    const matches=items.filter(x=>x?.primitiveId===id);
    if(matches.length>1)return false;
    const p=matches[0];
    if(c.kind==="remove_part"){
        if(p!=null || await parts.get(id)!=null)return false;
        const children=await eda.sch_PrimitiveAttribute.getAll(id);
        return Array.isArray(children) && !children.length;
    }
    if(!p || p.componentType!=="part") return false;
    for(const key of ["x","y","rotation","mirror","designator","name"]) {
        if(c[key]!=null && p[key]!==c[key]) return false;
    }
    if(c.kind==="add_part"){
        const pins=await parts.getAllPinsByPrimitiveId(id);
        // Placed device, symbol and footprint IDs are document-local. Check the
        // placement ID, exact catalog fields, selected unit and terminal numbers.
        return !!p.component?.uuid && p.component.libraryUuid===before.library_id &&
            p.supplierId===c.expected_part && p.component.name===before.name &&
            p.symbol?.name===before.symbol && (p.footprint?.name??null)===before.footprint &&
            (!before.model || p.manufacturerId===before.model) &&
            (!before.manufacturer || p.manufacturer===before.manufacturer) &&
            (!before.unit || before.unit===p.subPartName) && Array.isArray(pins) &&
            JSON.stringify(pins.map(x=>String(x.pinNumber??"")).sort())===JSON.stringify(before.pin_numbers);
    }
    return (c.bom??before.bom)===p.addIntoBom && (c.pcb??before.pcb)===p.addIntoPcb &&
        (c.designator??before.designator)===p.designator && (c.name??before.name)===p.name &&
        before.unit===p.subPartName && before.device_id===p.component?.uuid && before.part===p.supplierId &&
        Object.entries({...before.retained,...c.properties}).every(([k,v])=>
            Object.prototype.hasOwnProperty.call(p.otherProperty??{},k) && p.otherProperty[k]===v);
};
