const canvasSource=async()=>{
    if(!await sameActive(focus))throw {issue:"map_changed"};
    const text=await eda.sys_FileManager.getDocumentSource();
    if(typeof text!=="string" || text.length>24*1024*1024)throw {issue:"map_too_large"};
    const {meta,head,body}=sourceDocument(text,focus.uuid,schematic?"SCH_PAGE":"PCB",true);
    for (const k of ["client","version","updateTime"])delete head[k];
    return {header:JSON.stringify([meta,head]),body};
};
