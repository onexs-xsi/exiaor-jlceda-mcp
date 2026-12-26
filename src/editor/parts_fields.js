const id=value=>typeof value==="string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)?value:null;
// Return only named fields. In particular, never send descriptions, arbitrary
// properties, classifications, authors, file locations or embedded model data.
const label=v=>typeof v==="string" && v.length<=320 && v.trim() && [...v].length<=160 &&
    !/[\x00-\x1f\x7f-\x9f\\]|:\/\/|(?:data|file|mailto|https?):|[a-z]:\/|(?:^|\s)(?:\.{1,2}|~)\/|(?:^|\s)\/\S*\/|[a-z0-9+/]{80}|\S@\S+\.\S/i.test(v)?v:null;
const title=(v,type)=>type==="model" && typeof v==="string" && v.includes("/")?null:label(v);
const attempt=async fn=>{try{return await fn();}catch{return null;}};
const identify=async()=>{
    // The aggregate library API covers other libraries. Never enumerate it.
    const [project,system]=await Promise.all([
        attempt(()=>eda.lib_LibrariesList.getProjectLibraryUuid()),
        attempt(()=>eda.lib_LibrariesList.getSystemLibraryUuid())
    ]);
    return [id(project),id(system)].map((value,i)=>{
        const ambiguous=value && project===system;
        return {role:i?"system":"project",library_id:ambiguous?null:value,
            status:ambiguous?"ambiguous":value?"available":"unavailable"};
    });
};
const reference=(library,ref,bare)=>{
    if(!ref) return {status:bare?"unqualified":"not_reported"};
    if(!ref.libraryUuid) return {status:"unqualified"};
    if(ref.libraryUuid!==library) return {status:"outside_scope"};
    if(!id(ref.uuid) || (bare && bare!==ref.uuid)) return {status:"inconsistent"};
    return {status:"declared",id:ref.uuid};
};
const finite=v=>Number.isFinite(v)?v:null;
const terminal=(entry,pad)=>{
    const n=pad?entry?.padNumber:entry?.pinNumber;
    const number=Number.isSafeInteger(n)?String(n):label(n)?.trim()??null;
    const common={id:label(pad?entry?.padId:entry?.pinId),number,
        number_status:number?"present":typeof n==="string" && !n.trim()?"unnumbered":"invalid",
        x:finite(entry?.x),y:finite(entry?.y),rotation:finite(entry?.rotation)};
    if(!pad) return {...common,name:label(entry?.pinName),length:finite(entry?.length),
        direction:label(entry?.direction),side:label(entry?.side)};
    const layers=entry?.layerIds;
    return {...common,width:finite(entry?.width),height:finite(entry?.height),
        type:label(entry?.type),shape:label(entry?.shape),hole_diameter:finite(entry?.holeDiameter),
        plated:typeof entry?.plated==="boolean"?entry.plated:null,
        layers:Array.isArray(layers) && layers.length<=128 && layers.every(Number.isSafeInteger)?layers:null};
};
