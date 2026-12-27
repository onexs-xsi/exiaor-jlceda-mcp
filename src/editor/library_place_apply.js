// Single dispatch. Never delete, retry or save a placement whose final state
// the host cannot prove. New parts can have an explicitly unassigned UID.
let phase="prepare",primitive_id=null;
try{
    const {source,bound,pins}=await inspectPlacement(true);
    ensure(source && bound && pins);
    const fresh=await projectDevice();
    ensure(fresh.content===bound.content && drawingEqual(fresh.layout,bound.layout) && drawingEqual(fresh.definition,bound.definition) &&
        fresh.unit===bound.unit && await anchored(q.tab,q.guard) && Date.now()<q.expires*1000);
    phase="place";
    const placed=await parts.create(fresh.hit,q.x,q.y,fresh.unit,(360-q.rotation)%360,q.mirror,true,true);
    ensure(nonblank(placed?.primitiveId) && !pageEvidence(source).hasId(placed.primitiveId));
    const id=primitive_id=placed.primitiveId;
    phase="readback";
    ensure(await sameAnchor(q.tab));
    const after=await eda.sys_FileManager.getDocumentSource();
    ensure(partNeighborsMatch(drawingRecords(source,true),drawingRecords(after,true),id,true) &&
        pageEvidence(after)?.hasComponent(id,q));
    const item=editItem(after,id);
    ensure(item?.type==="COMPONENT" && itemField(item,"Device",q.device_id) && itemField(item,"Symbol",q.symbol_id));
    const [template,part]=fresh.definition;
    const field=(key,want)=>{
        const rows=item.fields.get(key);
        if(!rows)return "absent";
        ensure(rows.length===1 && Object.hasOwn(rows[0],"value"));
        const value=rows[0].value;
        if(value===null || value==="")return "empty";
        ensure(value===want);
        return "present";
    };
    const footprint_source=field("Footprint",q.footprint_id);
    field("Supplier Part",part);
    for(const key of ["Add into BOM","Convert to PCB"])ensure(!item.fields.has(key) || itemField(item,key,"yes"));
    const rows=await isolatedSites(after,pins,id);
    const listed=rows.find(row=>row.primitiveId===id),p=await parts.get(id);
    const refs=[listed,p].flatMap(row=>[row.component,row.symbol,row.footprint]);
    const emptyOwners=refs.every(ref=>ref?.libraryUuid==="");
    const actualUnit=fresh.unit_id && item.data.partId===fresh.unit_id;
    const matches=(ref,key,type,kind)=>ref?.uuid===key && (emptyOwners || localOwner(ref.libraryUuid)) &&
        (ref.libraryType==null || [type,String(type)].includes(ref.libraryType)) &&
        (!emptyOwners && ref.name==null || ref.name===expectedAssetName(kind));
    for(const row of [listed,p]){
        ensure(row?.primitiveId===id && row.componentType==="part" && !row.parentPrimitiveId && drawingUnlocked(row) &&
            row.x===q.x && row.y===q.y && row.rotation===q.rotation && row.mirror===q.mirror &&
            matches(row.component,q.device_id,3,"device") && matches(row.symbol,q.symbol_id,2,"symbol") &&
            matches(row.footprint,q.footprint_id,4,"footprint") &&
            ((row.subPartName??"")===(fresh.unit??"") || actualUnit && row.subPartName===fresh.unit_id) &&
            (row.subPartName??"")===(listed.subPartName??"") &&
            (row.supplierId??"")===(part??"") && row.addIntoBom===true && row.addIntoPcb===true &&
            row.uniqueId===listed.uniqueId && row.designator===listed.designator);
    }
    const uid=p.uniqueId,label=p.designator;
    ensure((uid==="" || nonblank(uid)) && itemField(item,"Unique ID",uid) && nonblank(label));
    const prefix=template.slice(0,-1);
    ensure((label===template || label.startsWith(prefix) && /^[0-9]+$/.test(label.slice(prefix.length))) &&
        (itemField(item,"Designator",label) || uid==="" && label===template && itemField(item,"Designator",null)));
    if(uid==="" || emptyOwners){
        const attrs=await eda.sch_PrimitiveAttribute.getAll(id);
        ensure(Array.isArray(attrs));
        const expected=[["Unique ID",uid],["Designator",label]];
        if(emptyOwners){
            ensure(actualUnit && p.subPartName===fresh.unit_id);
            expected.push(["Device",q.device_id],["Symbol",q.symbol_id],["Footprint",q.footprint_id]);
        }
        for(const [key,value] of expected){
            const entries=attrs.filter(a=>a?.key===key);
            ensure(entries.length===1 && entries[0].parentPrimitiveId===id && entries[0].value===value);
        }
    }
    ensure(!rows.some(other=>other.primitiveId!==id && other.componentType==="part" &&
        (uid!=="" && other.uniqueId===uid || label!==template && other.designator===label)));
    const live=await parts.getAllPinsByPrimitiveId(id);
    ensure(Array.isArray(live) && live.length===pins.length);
    const ids=new Set(),byNumber=new Map();
    for(const pin of live){
        ensure(nonblank(pin?.primitiveId) && !ids.has(pin.primitiveId) && pin.noConnected===false &&
            nonblank(pin.pinNumber) && !byNumber.has(pin.pinNumber));
        ids.add(pin.primitiveId);
        byNumber.set(pin.pinNumber,pin);
    }
    const observed=pins.map(({number,x,y})=>{
        const pin=byNumber.get(number);
        ensure(pin && pin.x===x && pin.y===y);
        return {number:pin.pinNumber,x:pin.x,y:pin.y};
    });
    const checked=await projectDevice(true);
    ensure(checked.content===fresh.content && drawingEqual(checked.layout,fresh.layout) &&
        drawingEqual(checked.definition,fresh.definition) && checked.unit===fresh.unit && checked.unit_id===fresh.unit_id &&
        await sameAnchor(q.tab) && samePageSource(after,await eda.sys_FileManager.getDocumentSource()) &&
        await sameAnchor(q.tab));
    return {state:"verified",verified:true,phase:"complete",primitive_id,unique_id:uid,
        designator:label,footprint_source,readback_sha256:fresh.readback_sha256,
        post_library_sha256:checked.readback_sha256,library_content_sha256:checked.content,
        ...(linkedDevice?{post_assets_sha256:checked.assets_sha256}:{}),
        reference_evidence:emptyOwners?"project_attributes":"qualified_refs",
        source:after,pins:observed};
}catch{
    return {state:phase==="prepare"?"rejected":"unknown",verified:false,phase,primitive_id};
}
