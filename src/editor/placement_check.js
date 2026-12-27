// Lookup is always by the primitive ID in the local receipt. Never consult
// selection, search the canvas by position, or try a non-project library.
const readCheck=async fn=>{try{return await fn();}catch{return undefined;}};
const key=q.primitive_id;
const onPage=async()=>await sameActive(current) &&
    current.tabId===q.tab && current.uuid===q.page_id;
const axis=(p,source=false)=>{
    const mirror=source?p?.isMirror:p?.mirror;
    return [p?.x,p?.y,p?.rotation].every(Number.isFinite) && typeof mirror==="boolean"?
        {x:p.x,y:source?-p.y:p.y,rotation:p.rotation,mirror}:null;
};
const combine=states=>states.includes("differs")?"differs":states.every(x=>x==="matches")?"matches":"unknown";
const compare=(actual,want)=>actual==null?"unknown":actual===want?"matches":"differs";
const lookupField=(rows,name)=>{
    if(!rows)return {state:"unavailable"};
    const found=rows.filter(a=>a?.key===name);
    if(!found.length)return {state:"absent"};
    if(found.length!==1 || found[0].parentPrimitiveId!=null && found[0].parentPrimitiveId!==key ||
        found[0].value===undefined)return {state:"ambiguous"};
    const value=found[0].value;
    return {state:value==null || value===""?"empty":"present",value};
};
const sameField=(f,wanted)=>f.state==="present"?compare(f.value,wanted):f.state;
const placementRef=(kind,field,rows,direct,native)=>{
    const expected=q[kind+"_id"];
    const refs=rows.map(r=>r?.[kind==="device"?"component":kind]);
    const ids=refs.map(r=>compare(r?.uuid,expected));
    const source=sameField(lookupField(direct,field),expected);
    const attr=sameField(lookupField(native,field),expected);
    const names=refs.map(r=>!expectedAssetName(kind) || !r?.name?"unknown":compare(r.name,expectedAssetName(kind)));
    const owners=refs.map(r=>r?.libraryUuid===""?"empty":r?.libraryUuid==null?"absent":
        localOwner(r.libraryUuid)?"project":"other");
    const owner=owners[0]===owners[1]?owners[0]:"inconsistent";
    const badType=refs.some(r=>r?.libraryType!=null && ![assetTypes[kind],String(assetTypes[kind])].includes(r.libraryType));
    const exact=ids.every(v=>v==="matches") && (source==="matches" ||
        kind==="footprint" && ["empty","absent"].includes(source) && attr==="matches");
    const status=badType || owners.includes("other") || [...ids,...names,source,attr].includes("differs")?"differs":
        exact && attr!=="ambiguous" && (owner==="project" ||
            owner==="empty" && attr==="matches" && combine(names)==="matches")?"matches":"unknown";
    return {status,source,attribute:attr,owner,live:combine(ids),names:combine(names)};
};

// The envelope may change as the editor refreshes a placed definition.
// Never use the new projection as the baseline until Rust has matched it
// against the pin digest recorded before dispatch.
const currentDefinition=async()=>{
    if(!q.readback_sha256)return null;
    ensure(await sameAnchor(q.tab));
    const bound=await projectDevice(true);
    const {layout,definition,readback_sha256,assets_sha256,content}=bound;
    return {unit:bound.unit,part:bound.unit_id,supplier:definition[1],
        evidence:{layout,definition,assets_sha256,content,readback_sha256,
            pins:await readCheck(()=>layout.map(placedPoint))??null}};
};
// A name collision can stop the shared placement reader before it returns
// any geometry. Report the reason without selecting a different asset.
const unavailableScope=async()=>{
    if(!q.readback_sha256)return "not_bound";
    for(const kind of ["symbol","footprint","device"]){
        const inventory=await listAssets(kind,q.tab);
        if(!inventory)return "unavailable";
        const id=created[kind+"_id"],name=expectedAssetName(kind);
        for(const [other,row] of inventory){
            if(other!==id && nameKey(row.name)===nameKey(name))return "ambiguous";
        }
        if(inventory.get(id)?.name!==name)return "id_or_name_changed";
    }
    return "unavailable";
};
const unitStatus=(rows,def,raw)=>{
    if(!def?.evidence || !rows[0] || !rows[1] || !raw)return "unknown";
    const name=rows[0].subPartName??"";
    if(name!==(rows[1].subPartName??"") ||
        def.part && nonblank(raw.partId) && def.part!==raw.partId)return "conflict";
    if(name && name===def.part)return raw.partId===def.part?"part_id":"unknown";
    if(name===(def.unit??""))return name?"name":"default";
    return name && def.part?"conflict":"unknown";
};

const annotation=async(rows,list,direct,native)=>{
    const [p,listed]=rows;
    if(!p || !listed || !Array.isArray(list))return "unknown";
    const uid=p.uniqueId,designator=p.designator;
    if((uid!=="" && !nonblank(uid)) || !nonblank(designator))return "unknown";
    if(uid!==listed.uniqueId || designator!==listed.designator)return "conflict";
    const prefix=q.designator_template.slice(0,-1);
    if((designator!==q.designator_template && !(designator.startsWith(prefix) && /^\d+$/.test(designator.slice(prefix.length)))) ||
        q.designator && designator!==q.designator || q.uid_sha256 && await libraryHash(uid)!==q.uid_sha256)return "conflict";
    if(list.some(r=>r?.primitiveId!==key && r?.componentType==="part" &&
        (uid && r.uniqueId===uid || designator!==q.designator_template &&
        r.designator?.toUpperCase?.()===designator.toUpperCase())))return "duplicate";
    for(const [name,value] of [["Unique ID",uid],["Designator",designator]]){
        const f=lookupField(direct,name),g=lookupField(native,name);
        if(f.state==="present" && f.value!==value || g.state==="present" && g.value!==value)return "conflict";
        if(f.state==="ambiguous" || g.state==="ambiguous")return "unknown";
        if(f.value!==value && !(name==="Designator" && !uid && designator===q.designator_template &&
            f.state==="empty" && g.value===designator))return "unknown";
        if(!uid && g.value!==value)return "unknown";
    }
    return uid && designator!==q.designator_template?"assigned":"pending";
};
const pinData=rows=>{
    if(!Array.isArray(rows))return {count:null,pins:null,quality:"unavailable"};
    const count=rows.length,ids=new Set(),numbers=new Set(),pins=[];
    if(count>128)return {count,pins:null,quality:"too_many"};
    for(const r of rows){
        if(!nonblank(r?.primitiveId) || ids.has(r.primitiveId) || typeof r.pinNumber!=="string" ||
            !/^[A-Za-z0-9_]{1,32}$/.test(r.pinNumber) || numbers.has(r.pinNumber.toUpperCase()) ||
            !Number.isFinite(r.x) || !Number.isFinite(r.y))return {count,pins:null,quality:"ambiguous"};
        ids.add(r.primitiveId);
        numbers.add(r.pinNumber.toUpperCase());
        pins.push({number:r.pinNumber,x:r.x,y:r.y});
    }
    return {count,pins,quality:"observed"};
};
const observeInstance=async source=>{
    ensure(await onPage());
    const parsed=await readCheck(()=>drawingRecords(source));
    const raw=parsed?.byId.get(key),rawPart=raw?.type==="COMPONENT"?raw.data:null;
    const direct=rawPart?parsed.rows.filter(r=>r.type==="ATTR" && r.data.parentId===key).map(r=>r.data):null;
    const list=await readCheck(()=>parts.getAll(undefined,false));
    const matches=Array.isArray(list)?list.filter(r=>r?.primitiveId===key):null;
    const p=await readCheck(async()=>(await parts.get(key))??null);
    const correct=r=>r?.primitiveId===key && r.componentType==="part" && !r.parentPrimitiveId;
    const listed=matches?.length===1?matches[0]:null;
    const rows=[correct(p)?p:null,correct(listed)?listed:null];
    const source_status=!parsed?"invalid":!raw?"missing":rawPart?"present":"other";
    const instance=matches?.length>1?"ambiguous":rows.every(Boolean)?"present":
        matches?.length===0 && p===null?"missing":p && !correct(p) || listed && !correct(listed)?"other":"unknown";
    const pose=axis(rows[0]),listedPose=axis(rows[1]),source_pose=axis(rawPart,true);
    const wanted=axis(q);
    const pose_state=combine([pose,listedPose,source_pose].map(site=>!site?"unknown":equal(site,wanted)?"matches":"differs"));
    ensure(await onPage());
    const attrs=rows.some(Boolean)?await readCheck(()=>eda.sch_PrimitiveAttribute.getAll(key)):null;
    const native=Array.isArray(attrs)&&attrs.every(a=>a?.parentPrimitiveId===key)?attrs:null;
    const pins=pinData(rows.some(Boolean)?await readCheck(()=>parts.getAllPinsByPrimitiveId(key)):null);
    const def=await readCheck(currentDefinition);
    const library_scope=def?"matched":(await readCheck(unavailableScope)??"unavailable");
    if(def)ensure(await sameAnchor(q.tab));
    const references={};
    for(const [kind,field] of [["device","Device"],["symbol","Symbol"],["footprint","Footprint"]]){
        references[kind]=placementRef(kind,field,rows,direct,native);
    }
    const flagStates=rows.flatMap(r=>[compare(r?.addIntoBom,true),compare(r?.addIntoPcb,true)]);
    for(const [name,want] of [["Add into BOM","yes"],["Convert to PCB","yes"]]){
        const field=sameField(lookupField(direct,name),want);
        if(field!=="absent")flagStates.push(field);
    }
    const flags=combine(flagStates);
    const supplierField=lookupField(direct,"Supplier Part");
    const supplier=def?combine([...rows.map(r=>r?compare(r.supplierId??"",def.supplier??""):"unknown"),
        ["empty","absent"].includes(supplierField.state)?"matches":sameField(supplierField,def.supplier)]):"unknown";
    const identity=await libraryHash(rows.map(r=>r && [r.uniqueId,r.designator,r.subPartName,
        r.component?.uuid,r.symbol?.uuid,r.footprint?.uuid]));
    return {source_status,instance,pose,listed_pose:listedPose,source_pose,pose_state,references,
        annotation:await annotation(rows,list,direct,native),unit:unitStatus(rows,def,rawPart),flags,supplier,...pins,
        identity,library_scope,library:def?.evidence??null};
};
try{
    ensure(await onPage());
    const source=await eda.sys_FileManager.getDocumentSource();
    const first=await observeInstance(source);
    ensure(await onPage() && samePageSource(source,await eda.sys_FileManager.getDocumentSource()));
    const second=await observeInstance(source);
    ensure(await onPage() && samePageSource(source,await eda.sys_FileManager.getDocumentSource()) &&
        await onPage() && drawingEqual(first,second));
    delete first.identity;
    return {...first,source};
}catch{return {issue:"placement_changed"};}
