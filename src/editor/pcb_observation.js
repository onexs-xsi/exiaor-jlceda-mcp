const pcbObservationDigest = async text => {
    const bytes=await globalThis.crypto.subtle.digest("SHA-256",new globalThis.TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
};
// Bind result membership but allow callers to choose a new page size.
const pcbObservationFilters=q=>[q.id??null,q.layer??null,q.net??null,q.designator??null,
    q.component_id??null,q.rule_type??null,q.rule_name??null];
const pcbObservationSource = async (stop,unavailable,oversize) => {
    if (!await sameTab()) stop("pcb_changed");
    const source=await eda.sys_FileManager.getDocumentSource();
    if (typeof source!=="string") stop(unavailable);
    if (source.length>16*1024*1024) stop(oversize);
    const {meta,head,body}=sourceDocument(source,pcb.uuid,"PCB",true);
    for (const k of ["client","version","updateTime"]) delete head[k];
    return {head:JSON.stringify([meta,head]),body};
};
