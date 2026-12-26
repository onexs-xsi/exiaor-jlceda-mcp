// Native pixels and the geometry projection use the same per-tab source
// guard. Neither path changes the user's selection, zoom or document.
try {
    const before=await canvasSource();
    if (!await sameActive(focus)) return {issue:"map_changed"};
    const render=q.mode==="geometry"?await renderGeometry():null;
    if(render?.issue)return render;
    const blob=render?render.blob:await desk.getCurrentRenderedAreaImage(focus.tabId);
    const captured_at=new Date().toISOString();
    if (!blob || !Number.isSafeInteger(blob.size) || blob.size<45) return {issue:"viewport_unavailable"};
    if (blob.size>q.max_bytes) return {issue:"viewport_too_large"};
    const bytes=new Uint8Array(await blob.arrayBuffer());
    if (bytes.byteLength!==blob.size) return {issue:"viewport_unavailable"};
    const later=await canvasSource();
    if (before.header!==later.header || before.body!==later.body || !await sameActive(focus))
        return {issue:"map_changed"};
    let binary="";
    for(let i=0;i<bytes.length;i+=8192) binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return {document:meta.document,source_stable:true,captured_at,bytes:bytes.length,encoded:btoa(binary),
        mode:render?"geometry":"native",geometry:render?.geometry??null};
} catch(e) {
    return {issue:["map_changed","map_too_large"].includes(e?.issue)?e.issue:"viewport_unavailable"};
}
