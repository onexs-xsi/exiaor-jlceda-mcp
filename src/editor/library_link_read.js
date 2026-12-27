const linkInventory=async()=>{
    ensure(await sameAnchor(q.tab) && projectTeam);
    const ids=new Set(),index=[];
    let device;
    for(const kind of ["symbol","footprint","device"]){
        const list=await listAssets(kind,q.tab);
        ensure(list);
        const wanted=created[kind+"_id"],name=expectedAssetName(kind);
        let match;
        for(const [id,row] of list){
            if(id===wanted){
                ensure(row.name===name && row.libraryUuid===(kind==="device"?uuid:projectTeam));
                ensure(row.libraryType==null || [assetTypes[kind],String(assetTypes[kind])].includes(row.libraryType));
                match=row;
                if(kind==="device"){device=row;continue;}
            }else if(nameKey(row.name)===nameKey(name)){
                return {issue:kind==="device"?"device_name_taken":"link_identity"};
            }
            if(id!==wanted && Object.values(created).includes(id))return {issue:"link_identity"};
            ids.add(id);
            index.push([kind,id,row.name,row.libraryUuid??null]);
        }
        if(wanted && !match)return {issue:"link_identity"};
    }
    index.sort((a,b)=>a[0]===b[0]?(a[1]<b[1]?-1:a[1]===b[1]?0:1):(a[0]<b[0]?-1:1));
    return {ids,device,inventory_sha256:await libraryHash(index)};
};

// Source attributes can appear before their owners. Account for every
// terminal and preserve leading zeroes, without interpreting ranges or aliases.
const linkNumbers=(kind,sample)=>{
    const symbol=kind==="symbol",key=created[kind+"_id"];
    const {body}=sourceDocument(sample.raw,key,kind.toUpperCase());
    const physical=new Map(),labels=new Map();
    let part,meta,nested=false;
    const lines=[];
    const records=body.split("\n");
    const last=records.findLastIndex(line=>line.trim().length>0);
    for(const [i,raw] of records.entries()){
        const line=raw.trimEnd();
        if(!line){lines.push(raw);continue;}
        ensure(line.endsWith("|") || i===last);
        const [a,b]=sourceFields(line.replace(/\|$/,""));
        const h=sourceHeaderObject(a),{type,id}=h,v=sourceHeaderObject(b);
        ensure(nonblank(type));
        if(type==="DOCHEAD"){
            ensure(!nested && lines.length===1 && meta && v.uuid===key && v.docType===kind.toUpperCase());
            nested=true;
            for(const k of ["client","updateTime","version"])delete v[k];
            lines.push([h,v]);
            continue;
        }
        lines.push(raw);
        if(type==="META"){
            ensure(!meta && v.title===expectedAssetName(kind));
            meta=true;
        }else if(type==="PART"){
            ensure(symbol && !part && nonblank(id));
            part=id;
        }else if(type==="PIN" || type==="PAD"){
            ensure(type===(symbol?"PIN":"PAD") && nonblank(id) && !physical.has(id));
            if(!symbol)ensure(v.padType==="NORMAL" && (!v.hole || v.plated===true));
            physical.set(id,v);
        }else if(symbol && type==="ATTR" && v.key==="Pin Number"){
            ensure(nonblank(v.parentId) && !labels.has(v.parentId));
            labels.set(v.parentId,v.value);
        }
    }
    ensure(meta && physical.size===sample.rows.length && (!symbol || part && labels.size===physical.size));
    const byNumber=new Map();
    for(const [id,row] of physical){
        if(symbol)ensure(row.partId===part);
        const n=symbol?labels.get(id):row.num;
        ensure(typeof n==="string" && /^[A-Za-z0-9_]{1,32}$/.test(n) && !byNumber.has(n));
        byNumber.set(n,id);
    }
    const seen=new Set(),numbers=new Set(),points=new Map();
    for(const t of sample.rows){
        const id=symbol?t.pinId:t.padId,n=symbol?t.pinNumber:t.padNumber;
        ensure(nonblank(id) && !seen.has(id) && byNumber.has(n) && !numbers.has(n.toUpperCase()));
        ensure(byNumber.get(n)===id);
        ensure(Number.isFinite(t.x) && Number.isFinite(t.y));
        if(!symbol)ensure(t.type==="NORMAL" && (!t.holeType && !t.holeDiameter && !t.slotSize || t.plated===true));
        seen.add(id);
        numbers.add(n.toUpperCase());
        points.set(n,t);
    }
    // Preserve all non-header records, including unrelated or unknown drawing
    // types. The two native headers may refresh only their volatile stamps.
    return {points,source:[sample.proof[0],sample.proof[1],lines]};
};
const linkDefinition=async kind=>{
    const s=await snapshotAsset(kind);
    const {asset,geometry:g}=s;
    ensure(asset.libraryUuid===projectTeam && [assetTypes[kind],String(assetTypes[kind])].includes(asset.libraryType));
    ensure(g.libraryType==null || [assetTypes[kind],String(assetTypes[kind])].includes(g.libraryType));
    if(kind==="symbol")ensure(asset.subPartNames.every(n=>typeof n==="string" && n.trim()===n));
    return s;
};
const linkProof=async(sym,fp)=>{
    const symbol=linkNumbers("symbol",sym),footprint=linkNumbers("footprint",fp);
    const pins=symbol.points,pads=footprint.points;
    ensure(pins.size===pads.size);
    const mapping=Array.from(pins,([number,pin])=>{
        const pad=pads.get(number);
        ensure(pad);
        return {number,pin_x:pin.x,pin_y:pin.y,pad_x:pad.x,pad_y:pad.y};
    });
    mapping.sort((a,b)=>a.number<b.number?-1:a.number===b.number?0:1);
    const assets_sha256=await libraryHash([uuid,projectTeam,symbol.source,sym.asset.type,
        sym.asset.subPartNames,sym.geometry,footprint.source,fp.geometry]);
    // readbackHash must use the same two canonical header stamps as
    // assets_sha256, even when a subsequent observation refreshes them.
    sym.proof[2]=symbol.source[2];
    fp.proof[2]=footprint.source[2];
    return {assets_sha256,mapping,sym,fp};
};
const observeLink=async()=>{
    let list,sym,fp;
    try{
        list=await linkInventory();
        if(list.issue)return list;
        sym=await linkDefinition("symbol");
        fp=await linkDefinition("footprint");
    }catch{return {issue:"link_identity"};}
    try{return {...list,...await linkProof(sym,fp)};}
    catch{return {issue:"link_terminals"};}
};
