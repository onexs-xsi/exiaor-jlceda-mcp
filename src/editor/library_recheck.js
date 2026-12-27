// Only compare names inside the project worker. An interrupted operation can
// leave just the digest of a name, without a returned asset ID.
const kinds=["symbol","footprint","device"];
const names=new Map();
const exactHash=name=>{
    if(!names.has(name))names.set(name,libraryHash(name));
    return names.get(name);
};
const locate=async kind=>{
    const expected=q.expected[kind],key=expected.id;
    const out={asset_type:kind,identity:"unavailable",id:null,name:null,name_matches:null,
        source:kind==="device"?"not_applicable":"unavailable",terminals:null};
    let rows;
    try{rows=await listAssets(kind,q.tab);}catch{return {out};}
    if(!rows)return {out};
    const old=rows.get(key);
    if(!expected.name_sha256){
        out.identity=old?"id_only":"not_found";
        return {out};
    }
    const matches=row=>exactHash(row.name).then(h=>h===expected.name_sha256);
    let candidate=old && await matches(old)?old:null;
    if(!candidate){
        const all=Array.from(rows.values());
        for(let start=0;!candidate && start<all.length;start+=32){
            const slice=all.slice(start,start+32);
            const flags=await Promise.all(slice.map(matches));
            candidate=slice.find((_,i)=>flags[i]);
        }
    }
    if(!candidate){
        out.name_matches=0;
        out.identity=old?"renamed":"not_found";
        return {out};
    }
    const folded=nameKey(candidate.name);
    out.name_matches=Array.from(rows.values()).filter(r=>nameKey(r.name)===folded).length;
    const owner=kind==="device"?candidate.libraryUuid===uuid:
        q.linked?!!projectTeam && candidate.libraryUuid===projectTeam:assetOwner(candidate.libraryUuid,kind);
    if(out.name_matches!==1)out.identity="ambiguous";
    else if(!owner || candidate.libraryType!=null &&
        ![assetTypes[kind],String(assetTypes[kind])].includes(candidate.libraryType))out.identity="owner_mismatch";
    else if(key && key!==candidate.uuid)out.identity=old?"name_reused":"id_changed";
    else out.identity=key?"matched":"name_only";
    if(out.identity!=="ambiguous" && out.identity!=="owner_mismatch"){
        out.id=candidate.uuid;
        out.name=label(candidate.name);
    }
    if(out.identity!=="matched" && out.identity!=="name_only")return {out};
    return {out,row:candidate};
};

const examine=async(kind,entry)=>{
    const {out,row}=entry;
    if(!row)return null;
    try{
        const sample=await (q.linked?linkDefinition(kind):snapshotAsset(kind));
        ensure(sample.asset.libraryUuid===row.libraryUuid);
        out.source="read";
        out.terminals=sample.rows.length;
        return sample;
    }catch{
        if(!q.linked){
            // A valid empty document is different from a failed geometry call.
            // This evidence never grants permission to populate the document.
            try{
                const {raw,asset}=await readAsset(kind);
                const doc=readDefinition(raw,kind,row.uuid,true);
                if(doc.meta && row.libraryUuid===asset.libraryUuid){
                    out.source="empty_template";
                    entry.blank=await libraryHash(doc.proof);
                }
            }catch{}
        }
        return null;
    }
};

const generated=async(sym,fp,props)=>{
    const doc=readDefinition(sym.raw,"symbol",created.symbol_id,false);
    const boxes=doc.records.filter(r=>r.type==="RECT" && r.id==="body1");
    ensure(boxes.length===1);
    const rect=boxes[0].data;
    ensure([rect.dotX1,rect.dotX2,rect.dotY1,rect.dotY2].every(Number.isSafeInteger) &&
        rect.dotX1===-rect.dotX2 && rect.dotY1===-rect.dotY2);
    q.body_width=2*rect.dotX2;
    q.body_height=2*rect.dotY2;
    const labels=new Map();
    for(const {type,data} of doc.records){
        if(type!=="ATTR" || data.key!=="Pin Number")continue;
        ensure(!labels.has(data.parentId));
        labels.set(data.parentId,data.value);
    }
    const pins=new Map(sym.rows.map(p=>[p.pinNumber,p])),pads=new Map(fp.rows.map(p=>[p.padNumber,p]));
    ensure(labels.size===pins.size && labels.size===pads.size);
    q.pin_length=sym.rows[0].length;
    q.layout=sym.rows.map((_,i)=>{
        const number=labels.get("pin"+(i+1)),pin=pins.get(number),pad=pads.get(number);
        ensure(pin && pad && pads.delete(number) && typeof number==="string" &&
            /^[A-Za-z0-9_]{1,32}$/.test(number) && typeof pin.pinName==="string" &&
            pin.pinName.length<=128 && typeof pin.direction==="string" && pin.direction.length<=16);
        return {number,name:pin.pinName,direction:pin.direction,pin_x:pin.x,pin_y:pin.y,
            pin_rotation:pin.rotation,length:pin.length,pad_x:pad.x,pad_y:pad.y,
            pad_width:pad.width,pad_height:pad.height};
    });
    // Reconstruct in memory and verify against both source documents using
    // the same checks as creation. Only the Rust layer has the intent digest.
    for(const [kind,sample] of [["symbol",sym],["footprint",fp]]){
        const expected=buildDefinition(sample.raw,kind,created[kind+"_id"],true).expected;
        await verifyAsset(kind,expected,sample);
    }
    return {mapping:q.layout,definition:props?[...props,q.body_width,q.body_height]:null};
};

const examineDevice=async row=>{
    const result={association:"unavailable",device_evidence:null,symbol_link:"unavailable",footprint_link:"unavailable"};
    if(!row)return {result};
    const p=row.otherProperty;
    for(const [kind,field] of [["symbol","Symbol"],["footprint","Footprint"]]){
        const ref=row[kind],key=created[kind+"_id"]??q.expected[kind].id;
        const values=[ref?.uuid,row[kind+"Uuid"],p?.[field]].filter(x=>x!=null && x!=="");
        result[kind+"_link"]=!values.length?"not_reported":
            ref?.libraryUuid!=null && ref.libraryUuid!==uuid?"outside_scope":
            new Set(values).size!==1 || key && values[0]!==key ||
                ref?.name!=null && q[kind+"_name"]!=null && ref.name!==q[kind+"_name"]?"conflict":
            !ref?.libraryUuid || !assetId(ref.uuid)?"unqualified":key?"declared":"unavailable";
    }
    const links=[result.symbol_link,result.footprint_link];
    if(links.some(k=>k==="conflict" || k==="outside_scope"))result.association="conflict";
    if(!links.every(k=>k==="declared") || !created.symbol_id || !created.footprint_id)return {result};
    const template=p?.Designator,part=p?.["Supplier Part"]||null;
    if(typeof template!=="string" || !/^[A-Z]{1,8}\?$/.test(template) ||
        part!==null && (typeof part!=="string" || !/^C[0-9]{1,31}$/.test(part)))return {result};
    try{
        result.device_evidence=await checkDevice(row,template,part);
        result.association="consistent";
        return {result,props:[template,part]};
    }catch{return {result};}
};

const pairing=(s,f)=>{
    const pins=s.rows.map(r=>r.pinNumber),pads=f.rows.map(r=>r.padNumber);
    if(![...pins,...pads].every(n=>typeof n==="string" && /^[A-Za-z0-9_]{1,32}$/.test(n)))return "unavailable";
    if([pins,pads].some(a=>new Set(a.map(n=>n.toUpperCase())).size!==a.length))return "repeated";
    return pins.length===pads.length && pins.every(n=>pads.includes(n))?"same_numbers":"different_numbers";
};

const sampleProject=async()=>{
    const entries={};
    for(const kind of kinds){
        delete created[kind+"_id"];
        delete q[kind+"_name"];
        entries[kind]=await locate(kind);
    }
    const selected=Object.values(entries).filter(e=>e.row);
    const ids=selected.map(e=>e.row.uuid);
    for(const {row,out} of selected){
        if(ids.indexOf(row.uuid)!==ids.lastIndexOf(row.uuid)){
            out.identity="ambiguous";
            out.name=null;
            out.id=null;
            delete entries[out.asset_type].row;
            continue;
        }
        created[out.asset_type+"_id"]=row.uuid;
        q[out.asset_type+"_name"]=row.name;
    }
    q.name=q.device_name??(q.linked?null:q.symbol_name??q.footprint_name);
    const sym=await examine("symbol",entries.symbol),fp=await examine("footprint",entries.footprint);
    const {result,props}=await examineDevice(entries.device.row);
    result.pairing=sym && fp?pairing(sym,fp):"unavailable";
    if(sym && fp){
        try{
            if(q.linked){
                const proof=await linkProof(sym,fp);
                result.mapping=proof.mapping;
                result.assets_sha256=proof.assets_sha256;
            }else Object.assign(result,await generated(sym,fp,props));
        }catch{} // Independent counts and identity observations remain useful.
        if(result.association==="consistent" && result.mapping)
            result.readback_sha256=await readbackHash(entries.device.row,sym,fp);
    }
    result.items=kinds.map(k=>entries[k].out);
    result.stamp=await libraryHash([sym?.proof,fp?.proof,entries.symbol.blank,entries.footprint.blank]);
    return result;
};

try{
    const active=await currentDocument();
    ensure(validActive(active) && active.documentType===1 && active.uuid===q.page_id);
    q.tab=active.tabId;
    ensure(await sameAnchor(q.tab));
    const source=await eda.sys_FileManager.getDocumentSource();
    const guard=guardSource(source,q.page_id,"SCH_PAGE");
    const before=await sampleProject();
    const after=await sampleProject();
    if(!await anchored(q.tab,guard) || !equal(before,after))return {issue:"observation_changed"};
    return {...after,source};
}catch{return {issue:"library_anchor"};}
