// An instance may report an external library UUID together with a project
// clone's asset UUID. Resolve only explicit references to the current project
// library. A name, an external lookup, or an unverified return is insufficient.
const boardVerifyFootprints=async(parts,same)=>{
    const refs=parts.map(p=>p.footprint).filter(Boolean);
    if(!refs.length)return;
    const library=async()=>{
        try {return boardRef(await eda.lib_LibrariesList?.getProjectLibraryUuid?.());}
        catch {return null;}
    };
    if(!await same())boardStop("board_changed");
    const id=await library();
    if(!id)return;
    const requested=[...new Set(refs.filter(f=>f.library_id===id).map(f=>f.id))].sort().slice(0,128);
    const verified=new Set(),typedOwners=new Map();
    for(let i=0;i<requested.length;i+=8){
        if(!await same())boardStop("board_changed");
        await Promise.all(requested.slice(i,i+8).map(async asset=>{
            try {
                const found=await eda.lib_Footprint?.get?.(asset,id);
                if(found?.uuid===asset && found.libraryUuid===id)verified.add(asset);
                // Keep the selection in this project even when metadata declares
                // another owner. boardRead repeats the entire bounded observation.
                if(id==="project" && found?.uuid===asset &&
                    (found.libraryType===4 || found.libraryType==="4") &&
                    typeof found.libraryUuid==="string" && /^[A-Za-z0-9_-]{1,128}$/.test(found.libraryUuid)){
                    typedOwners.set(asset,found.libraryUuid);
                }
            }catch{/* Leave this footprint's namespace unverified. */}
        }));
    }
    if(!await same() || await library()!==id || !await same())boardStop("board_changed");
    for(const f of refs)if(f.library_id===id){
        if(verified.has(f.id))f.project_reference_verified=true;
        if(typedOwners.has(f.id))f.project_metadata_owner={reported_id:typedOwners.get(f.id)};
    }
};
