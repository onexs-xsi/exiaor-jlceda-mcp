const parts = eda.sch_PrimitiveComponent;
const isPartChange = c => ["add_part","update_part","remove_part"].includes(c.kind);
const isProjectPlacement=c=>c.kind==="add_part" && Object.hasOwn(c,"library_id");
const placementId=s=>typeof s==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const projectPlacementScope=async library=>{
    if(!placementId(library) || !await sameProject())return false;
    const [local,system]=await Promise.all([eda.lib_LibrariesList.getProjectLibraryUuid(),
        eda.lib_LibrariesList.getSystemLibraryUuid()]);
    return local===library && placementId(system) && system.toLowerCase()!==local.toLowerCase() &&
        await sameProject();
};
// Never use a project lookup to resolve a different library's identifiers.
// The geometry API reports an asset UUID but may omit the library UUID.
const placementAsset=(value,key,library,type,geometry=false)=>placementId(key) && value?.uuid===key &&
    (value.libraryUuid===library || geometry && value.libraryUuid==null) &&
    (value.libraryType===type || value.libraryType===String(type) || geometry && value.libraryType==null);
const placementAssociation=(a,role,library)=>{
    const r=a?.[role], alternatives=a?.[role+"s"],bare=a?.[role+"Uuid"];
    const type=role==="symbol"?2:4;
    const same=item=>item?.uuid===r.uuid && item.libraryUuid===library &&
        (item.libraryType==null || item.libraryType===type || item.libraryType===String(type)) &&
        (role!=="symbol" || item.type==null || item.type===2 || item.type==="2");
    return placementId(r?.uuid) && same(r) && (bare==null || bare===r.uuid) &&
        (alternatives==null || Array.isArray(alternatives) && (!alternatives.length ||
            alternatives.length===1 && same(alternatives[0]) && alternatives[0].isPrimary!==false));
};
const placementUnits=names=>Array.isArray(names) && names.length<=32 &&
    new Set(names).size===names.length && names.every(s=>typeof s==="string" && s.trim()===s &&
        (s || names.length===1) && s.length<=128 && !/[\x00-\x1f\x7f]/.test(s));
const placementLabel=s=>connectionText(s) && s.length<=320 &&
    !/[\x00-\x1f\x7f-\x9f\\]|:\/\/|(?:data|file|mailto|https?):|[a-z]:\/|[a-z0-9+/]{80}/i.test(s);
const placementPins=(pins,live=false)=>{
    const rows=replacementPins(pins);
    if(!rows || rows.some(([n])=>n!==n.trim() || n.length>128 || !placementLabel(n)))return null;
    const ids=pins.map(p=>live?p.primitiveId:p.pinId);
    return ids.every(connectionText) && new Set(ids).size===ids.length?rows:null;
};
const projectPartEvidence=async (c,item,sym,fp,geometry,unit)=>{
    const library=c.library_id;
    if(!placementAsset(sym,item.association.symbol.uuid,library,2) ||
        !placementAsset(fp,item.association.footprint.uuid,library,4) ||
        !placementAsset(geometry,sym.uuid,library,2,true) ||
        ![2,"2"].includes(sym.type) || sym.cbbUuid ||
        ![item.name,sym.name,fp.name].every(placementLabel) ||
        ![item.property.manufacturer,item.property.manufacturerId].every(s=>s==null || s==="" || placementLabel(s)) ||
        !placementUnits(sym.subPartNames) || !placementUnits(item.subPartNames) ||
        !drawingEqual(sym.subPartNames.filter(Boolean),item.subPartNames.filter(Boolean)) ||
        geometry.subPartName!=null && geometry.subPartName!=="" && geometry.subPartName!==unit)return null;
    const local=placementPins(geometry.pins);
    if(!local || !await projectPlacementScope(library))return null;
    const footprint=await eda.lib_Footprint.getGeometry(fp.uuid,library);
    if(!placementAsset(footprint,fp.uuid,library,4,true) || !Array.isArray(footprint.pads) ||
        !footprint.pads.length || footprint.pads.length>10000)return null;
    const ids=new Set(),numbers=new Set();
    for(const pad of footprint.pads){
        if(!connectionText(pad?.padId) || ids.has(pad.padId) || !Number.isFinite(pad.x) ||
            !Number.isFinite(pad.y) || typeof pad.padNumber!=="string" || pad.padNumber.trim()!==pad.padNumber)return null;
        ids.add(pad.padId);
        if(pad.type==="NORMAL" && pad.padNumber)numbers.add(pad.padNumber);
    }
    if(local.some(([n])=>!numbers.has(n)))return null;
    // Keep definition data inside the editor. Bind the selected unit, local
    // geometry and catalog metadata without returning raw objects to the caller.
    const packet=JSON.stringify([item.uuid,library,item.name,item.property,item.association,
        item.subPartNames,sym.name,sym.type,sym.subPartNames,fp.name,unit,geometry,footprint],
        (_,v)=>v && typeof v==="object" && !Array.isArray(v)?
            Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    if(packet.length>2*1024*1024)return null;
    const bytes=new globalThis.TextEncoder().encode(packet);
    const hash=await globalThis.crypto.subtle.digest("SHA-256",bytes);
    if(!await projectPlacementScope(library))return null;
    return {local,digest:Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("")};
};
const inspectPart = async (c,observe) => {
    if(isProjectPlacement(c)){
        const unavailable={issue:"project_library_unavailable"};
        const invalid={issue:"project_device_unverified"};
        try{
            if(!await projectPlacementScope(c.library_id))return unavailable;
        }catch{return unavailable;}
        try{
            const r=await inspectPlacement(c,observe,true);
            return r.issue && r.issue!=="unknown_sub_part"?invalid:r;
        }catch{return invalid;}
    }
    if(c.kind==="add_part")return inspectPlacement(c,observe,false);
    return inspectExistingPart(c);
};
const inspectPlacement = async (c,observe,project) => {
        const library=project?c.library_id:await eda.lib_LibrariesList.getSystemLibraryUuid();
        if (!library) return {issue:"system_library_unavailable"};
        if(project && !placementId(c.device_id))return {issue:"device_missing"};
        const item=await eda.lib_Device.get(c.device_id,library);
        if(item?.uuid!==c.device_id || item.libraryUuid!==library) return {issue:"device_missing"};
        if(item.property?.supplierId!==c.expected_part) return {issue:"device_changed"};
        if(project && (!placementAsset(item,c.device_id,library,3) ||
            [item.otherProperty,item.property.otherProperty].some(fields=>
                fields?.["Supplier Part"]!=null && fields["Supplier Part"]!==c.expected_part) ||
            !placementAssociation(item.association,"symbol",library) ||
            !placementAssociation(item.association,"footprint",library) ||
            item.association.symbolType!=null && ![2,"2"].includes(item.association.symbolType) ||
            !await projectPlacementScope(library)))return {issue:"device_missing"};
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
        const evidence=project?await projectPartEvidence(c,item,sym,footprint,geometry,unit):null;
        if(project && !evidence)return {issue:"missing_symbol"};
        observe?.({geometry});
        return {local:evidence?.local,before:{device_id:item.uuid,library_id:library,name:item.name,
            part:item.property.supplierId,unit,symbol_id:symbol.uuid,
            symbol:sym.name,footprint:footprint?.name??null,manufacturer:item.property.manufacturer,
            model:item.property.manufacturerId,
            footprint_id:item.association?.footprint?.uuid??null,
            ...(project?{project_evidence_sha256:evidence.digest}:{}),
            pin_numbers:geometry.pins.map(p=>String(p.pinNumber??"")).sort()}};
};
const inspectExistingPart=async c=>{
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
// A default footprint can leave an empty page attribute. Do not conceal that
// limitation or use it to override a conflicting, explicitly stored ID.
const projectFootprintSource=(source,id,before)=>{
    const row=editItem(source,id);
    if(row?.type!=="COMPONENT" || !itemField(row,"Device",before.device_id) ||
        !itemField(row,"Symbol",before.symbol_id) || !itemField(row,"Supplier Part",before.part))return null;
    const entries=row.fields.get("Footprint");
    if(!entries)return "absent";
    if(entries.length!==1 || !Object.hasOwn(entries[0],"value"))return null;
    const value=entries[0].value;
    return value===before.footprint_id?"present":value===null || value===""?"empty":null;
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
        if(isProjectPlacement(c)){
            const exact=(ref,key,type)=>ref?.uuid===key && ref.libraryUuid===c.library_id &&
                (ref.libraryType==null || ref.libraryType===type || ref.libraryType===String(type));
            const actual=placementPins(pins,true);
            if(!exact(p.component,before.device_id,3) || !exact(p.symbol,before.symbol_id,2) ||
                !exact(p.footprint,before.footprint_id,4) || (p.subPartName===""?null:p.subPartName??null)!==before.unit ||
                (p.manufacturerId??"")!==(before.model??"") || (p.manufacturer??"")!==(before.manufacturer??"") ||
                !actual || pins.some(pin=>pin.noConnected!==false))return false;
            const fresh=await inspectPart(c);
            if(!fresh.local || fresh.before.project_evidence_sha256!==before.project_evidence_sha256 ||
                !drawingEqual(actual,projectReplacement(c,fresh.local)))return false;
        }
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
