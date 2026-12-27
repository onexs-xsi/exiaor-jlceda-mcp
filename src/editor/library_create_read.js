// Use the very same project-worker evidence at creation and at placement.
const ensure=ok=>{if(!ok)throw Error("unverified");};
const expectedAssetName=kind=>q[kind+"_name"]??q.name;
const metadata=(row,kind,key)=>{
    ensure(row?.uuid===key && row.name===expectedAssetName(kind) && assetOwner(row.libraryUuid,kind));
    ensure(row.libraryType==null || [assetTypes[kind],String(assetTypes[kind])].includes(row.libraryType));
    if(kind==="symbol")ensure([2,"2"].includes(row.type) && !row.cbbUuid &&
        Array.isArray(row.subPartNames) && row.subPartNames.length<=1);
    if(kind==="footprint")ensure(!row.model3D?.uuid);
};
const readAsset=async (kind,step)=>{
    const key=created[kind+"_id"];
    step?.("page_anchor");
    ensure(await sameAnchor(q.tab));
    step?.("project_metadata");
    const asset=await api[kind].get(key,library);
    metadata(asset,kind,key);
    step?.("page_anchor");
    ensure(await sameAnchor(q.tab));
    step?.("project_source");
    const raw=await api[kind].getDocumentSource(key,library);
    return {raw,asset};
};
const association=(value,kind)=>{
    const key=created[kind+"_id"];
    const same=item=>item?.uuid===key && localOwner(item.libraryUuid) &&
        (item.name==null || item.name===expectedAssetName(kind));
    const list=value[kind+"s"];
    ensure(same(value[kind]) && (value[kind+"Uuid"]==null || value[kind+"Uuid"]===key));
    if(list!=null)ensure(Array.isArray(list) && (!list.length ||
        list.length===1 && same(list[0]) && list[0].isPrimary!==false));
};
const checkDevice=async (row,designator,supplier)=>{
    const key=created.device_id;
    metadata(row,"device",key);
    ensure(await sameAnchor(q.tab));
    let device;
    try{device=await api.device.get(key,library);}
    catch{
        // Some project devices have a complete native inventory row but
        // reject detail lookup. Never derive a link from a name alone.
        ensure(await sameAnchor(q.tab) && row.libraryUuid===uuid);
        for(const kind of ["symbol","footprint"]){
            const item=row[kind],id=created[kind+"_id"];
            ensure(item?.libraryUuid===uuid && item.uuid===id && item.name===expectedAssetName(kind) &&
                row[kind+"Uuid"]===id && row.otherProperty?.[kind==="symbol"?"Symbol":"Footprint"]===id);
        }
    }
    if(device!=null){
        metadata(device,"device",key);
        const a=device.association,p=device.property;
        ensure(a && p && p.designator===designator && p.addIntoBom===true && p.addIntoPcb===true);
        ensure((p.supplierId||null)===(supplier||null));
        association(a,"symbol");
        association(a,"footprint");
        ensure(a.symbolType==null || [2,"2"].includes(a.symbolType));
        ensure(!a.model3D?.uuid);
    }
    // Some project workers return only a search item. Require a new unique
    // device UUID, both fully qualified links and the observed flags.
    for(const kind of ["symbol","footprint"]){
        if(device==null || row[kind]!=null)association(row,kind);
        if(row[kind+"Uuid"]!=null)ensure(row[kind+"Uuid"]===created[kind+"_id"]);
    }
    ensure(!row.model3DUuid);
    const props=row.otherProperty;
    ensure(!props?.Symbol || props.Symbol===created.symbol_id);
    ensure(!props?.Footprint || props.Footprint===created.footprint_id);
    for(const [name,value] of [["Designator",designator],["Add into BOM","yes"],
        ["Convert to PCB","yes"],["Supplier Part",supplier]]){
        if(value!=null && (device==null || props?.[name]!=null))ensure(props?.[name]===value);
    }
    if(row.supplierId)ensure(row.supplierId===supplier);
    if(props?.["Supplier Part"])ensure(props["Supplier Part"]===supplier);
    return device==null?"project_search":"get";
};

const snapshotAsset=async (kind,step)=>{
    const key=created[kind+"_id"];
    const {asset,raw}=await readAsset(kind,step);
    const symbol=kind==="symbol",unit=asset.subPartNames?.[0]||undefined;
    step?.("page_anchor");
    ensure(await sameAnchor(q.tab));
    step?.("project_geometry");
    const g=symbol?await api.symbol.getGeometry(key,library,unit):await api.footprint.getGeometry(key,library);
    ensure(g?.uuid===key && (g.libraryUuid==null || assetOwner(g.libraryUuid,kind)));
    if(symbol && g.subPartName)ensure(g.subPartName===unit);
    const rows=symbol?g.pins:g.pads;
    ensure(Array.isArray(rows) && rows.length && rows.length<=128);
    step?.("project_source");
    const {meta,head,body}=sourceDocument(raw,key,kind.toUpperCase());
    for(const k of ["client","updateTime","version"])delete head[k];
    // A second document header can immediately follow META in a native
    // project definition. Normalize the same three stamp fields on both
    // headers, without discarding the source, user or edit version.
    let stable=body;
    const lines=body.split("\n");
    if(lines[1]?.includes("DOCHEAD")){
        const [h,b]=sourceFields(lines[1].trimEnd().replace(/\|$/,""));
        const outer=sourceHeaderObject(h);
        if(outer.type==="DOCHEAD"){
            const first=sourceHeaderObject(sourceFields(lines[0])[0]),value=sourceHeaderObject(b);
            ensure(first.type==="META" && value.docType===head.docType && value.uuid===key);
            for(const k of ["client","updateTime","version"])delete value[k];
            stable=[lines[0],[outer,value],...lines.slice(2)];
        }
    }
    return {raw,rows,unit,asset,geometry:g,proof:[meta,head,stable,asset.libraryUuid,asset.name,asset.type,
        asset.subPartNames,rows]};
};
// Only a digest leaves the editor. Object property ordering is not evidence.
const libraryHash=async value=>{
    const packet=JSON.stringify(value,(_,v)=>
        v && typeof v==="object" && !Array.isArray(v)?
            Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
    ensure(packet.length<=6*1024*1024);
    const hash=await globalThis.crypto.subtle.digest("SHA-256",new TextEncoder().encode(packet));
    return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
};
const readbackHash=(row,symbol,footprint)=>libraryHash([uuid,library,row.uuid,row.libraryUuid,row.name,
    row.symbol,row.footprint,row.otherProperty,row.supplierId,symbol.proof,footprint.proof]);
