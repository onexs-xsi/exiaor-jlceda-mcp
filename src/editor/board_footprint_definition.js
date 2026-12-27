// Call only with instances whose native source and footprint links were checked
// on the active page or PCB. This observes a project definition, not the
// geometry of a placed instance or equivalence to any external library.
const boardFootprintDefinitions=async(parts,same)=>{
    const identifier=s=>typeof s==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
    const refs=boardList(parts,6000).map(p=>p.footprint).filter(Boolean);
    for(const ref of refs)delete ref.project_definition_sha256;
    const ids=[...new Set(refs.filter(r=>identifier(r.id) && identifier(r.library_id)).map(r=>r.id))]
        .sort().slice(0,128);
    if(!ids.length)return;

    const activeTarget=async()=>{
        try{if(await same()===true)return;}catch{}
        boardStop("board_changed");
    };
    const lookup=async fn=>{
        try{return await fn();}catch{return null;}
    };
    const scope=async()=>{
        await activeTarget();
        const p=await lookup(()=>eda.dmt_Project.getCurrentProjectInfo());
        const selector=await lookup(()=>eda.lib_LibrariesList.getProjectLibraryUuid());
        await activeTarget();
        if(p?.uuid!=null && p.uuid!==uuid)boardStop("board_changed");
        return selector==="project" && p?.uuid===uuid && identifier(uuid) && identifier(p.teamUuid)
            ?p.teamUuid:null;
    };
    const team=await scope();
    if(!team)return;
    const verify=async()=>{if(await scope()!==team)boardStop("board_changed");};

    // Normalize only native envelope stamps and record tickets. Preserve row
    // order, IDs, unknown drawing fields and all non-header content.
    const digest=async(raw,id)=>{
        const {meta,head,body}=sourceDocument(raw,id,"FOOTPRINT");
        const records=[[meta,head]],lines=body.trimEnd().split("\n");
        if(lines.length>30000)return null;
        let content=false;
        for(const [index,line] of lines.entries()){
            const text=line.trimEnd();
            if(!text)continue;
            if(!text.endsWith("|") && index!==lines.length-1)return null;
            const [outer,inner]=sourceFields(text.replace(/\|$/,""));
            const h=sourceHeaderObject(outer),data=sourceHeaderObject(inner);
            if(!boardRef(h.type))return null;
            if(h.type==="DOCHEAD"){
                if(records.length!==2 || records[1][0].type!=="META" ||
                    data.uuid!==id || data.docType!=="FOOTPRINT")return null;
            }else if(h.type==="META"){
                if(records.length!==1)return null;
            }else content=true;
            records.push([h,data]);
        }
        if(!content)return null;
        for(const [h,data] of records){
            delete h.ticket;
            delete h.firstTicket;
            if(h.type==="DOCHEAD"){
                for(const k of ["client","version","updateTime"])delete data[k];
            }
        }
        const canonical=JSON.stringify(["board-project-footprint-v1",uuid,team,id,records],(_,v)=>{
            if(Number.isInteger(v) && !Number.isSafeInteger(v))throw Error("Unsafe definition number");
            return boardObject(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v;
        });
        return boardDigest(canonical);
    };

    const hashes=new Map(),encoder=new globalThis.TextEncoder();
    const maxSource=2*1024*1024;
    let remaining=16*1024*1024;
    // Use only the verified literal selector, never the instance's library ID,
    // project UUID or team UUID. Consume the byte budget in sorted ID order.
    for(let i=0;i<ids.length && remaining>0;i+=4){
        if(i)await verify();
        const batch=ids.slice(i,i+4);
        const assets=await Promise.all(batch.map(id=>lookup(()=>eda.lib_Footprint.get(id,"project"))));
        await verify();
        const sources=await Promise.all(batch.map((id,j)=>{
            const item=assets[j];
            if(item?.uuid!==id || item.libraryUuid!==team || ![4,"4"].includes(item.libraryType))return null;
            return lookup(()=>eda.lib_Footprint.getDocumentSource(id,"project"));
        }));
        await activeTarget();
        for(const [j,raw] of sources.entries()){
            if(typeof raw!=="string")continue;
            if(raw.length>remaining){remaining=0;break;}
            const bytes=encoder.encode(raw).byteLength;
            remaining-=bytes;
            if(remaining<0)break;
            if(bytes>maxSource)continue;
            const id=batch[j],hash=await lookup(()=>digest(raw,id));
            if(hash)hashes.set(id,hash);
        }
    }
    // boardRead repeats this entire observation. Never publish partial hashes
    // against a different project, team, worker or active tab.
    await verify();
    for(const ref of refs){
        if(identifier(ref.library_id) && hashes.has(ref.id))
            ref.project_definition_sha256=hashes.get(ref.id);
    }
};
