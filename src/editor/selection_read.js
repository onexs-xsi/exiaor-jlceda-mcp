const start=Date.now();
let ids=firstSelection, samples=1;
const changed=()=>!equal(ids,q.previous_ids??firstSelection);
while (q.wait_ms>0 && !changed() && Date.now()-start<q.wait_ms) {
    await new Promise(done=>setTimeout(done,Math.min(150,Math.max(1,q.wait_ms-(Date.now()-start)))));
    if (!await sameActive(focus)) return {issue:"active_changed"};
    ids=await selected();
    if (!ids) return {issue:"selection_unavailable"};
    samples++;
}
let cursor=null, cursor_status="unavailable";
try {
    const point=await selection.getCurrentMousePosition();
    if (point==null) cursor_status="outside_canvas";
    else if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
        cursor={x:point.x,y:point.y};cursor_status="observed";
    }
} catch { /* cursor does not determine the selection */ }
if (!await sameActive(focus)) return {issue:"active_changed"};
return {...meta,ids,cursor,cursor_status,changed:q.wait_ms||q.previous_ids!=null?changed():null,
    timed_out:q.wait_ms>0&&!changed(),samples,observed_ms:Math.max(0,Date.now()-start)};
