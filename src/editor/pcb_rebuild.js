// Read only bounded evidence identifying one pour and its derived native fill.
// The API exposes a region with child fills; the source exposes its own path.
// Counts and path presence alone do not measure copper area or connectivity.
const pcbFillId=id=>typeof id==="string" && !!id.trim() && !/[\p{Cc}]/u.test(id) &&
    new globalThis.TextEncoder().encode(id).length<=512;
const pcbFillState = (region,c) => {
    if (region===undefined) return null;
    if (!region || region.getState_PrimitiveType()!=="Poured" || region.getState_PourPrimitiveId()!==c.id ||
        region.getState_Layer()!==c.layer) return undefined;
    const id=region.getState_PrimitiveId(),fills=region.getState_PourFills();
    if (!pcbFillId(id) || id===c.id || !Array.isArray(fills) || fills.length>1) return undefined;
    if (!fills.length) return {id,fill_count:0,geometry:null};
    const child=fills[0],path=child?.path?.getSource?.();
    if (!pcbFillId(child?.id) || typeof child.fill!=="boolean" || !Number.isFinite(child.lineWidth) || child.lineWidth<0 ||
        !pcbFillPath(path) || !path.length) return undefined;
    return {id,fill_count:1,child_id:child.id,geometry:{fill:child.fill,width:child.lineWidth,path:pcbFillContours(path)}};
};
const pcbFillContours=path=>path.length && !Array.isArray(path[0])?[path]:path;
const pcbFillPath = path => {
    if (!Array.isArray(path) || path.length>250000) return false;
    let total=0;
    return pcbFillContours(path).every(points=>{
        if (!Array.isArray(points) || points.length<4 || (total+=points.length)>250000) return false;
        if (points[0]==="R" || points[0]==="CIRCLE") {
            const rectangle=points[0]==="R";
            return points.length>=(rectangle?6:4) && points.length<=(rectangle?8:5) &&
                points.slice(1).every(Number.isFinite) && points[3]>0 && (!rectangle || points[4]>0);
        }
        if (!Number.isFinite(points[0]) || !Number.isFinite(points[1])) return false;
        for (let i=2;i<points.length;) {
            const command=points[i++],arity=({L:2,C:6,ARC:3,CARC:3})[command];
            if (typeof arity!=="number") return false;
            const start=i;while (i<points.length && Number.isFinite(points[i])) i++;
            if (i===start || (i-start)%arity!==0) return false;
        }
        return true;
    });
};
const pcbCompactFill=async state=>{
    if (state==null) return state;
    const bytes=await globalThis.crypto.subtle.digest("SHA-256",new globalThis.TextEncoder().encode(JSON.stringify(state)));
    return {id:state.id,fill_count:state.fill_count,shape_sha256:Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("")};
};
const pcbFillRecord = (record,c) => {
    if (record.raw.length>8*1024*1024) return undefined;
    const body=record.body();
    if (!body || typeof body!=="object" || Array.isArray(body) ||
        typeof body.targetId!=="string" || !body.targetId.trim()) return undefined;
    if (body.targetId!==c.id) return null;
    const id=record.header.id;
    if (!pcbFillId(id) || id===c.id ||
        !(body.partitionId==null || body.partitionId==="") || !pcbFillPath(body.path) ||
        ![true,false,0,1].includes(body.fill) || !Number.isFinite(body.strokeWidth) || body.strokeWidth<0) return undefined;
    return {id,body};
};
const pcbDerivedAgrees = (native,source) => {
    if (native===null || source===null) return native===null && source===null;
    if (!native || !source || native.id!==source.id) return false;
    if (native.fill_count===0) return native.geometry===null && !source.body.path.length;
    return native.fill_count===1 && source.body.path.length>0 && pcbEqual(native.geometry,{
        fill:Boolean(source.body.fill),width:source.body.strokeWidth,path:pcbFillContours(source.body.path)});
};
const pcbCurrentFill = async (c,item,source) => {
    if (typeof item.getCopperRegion!=="function" || typeof item.rebuildCopperRegion!=="function" ||
        !await sameTab()) return undefined;
    const observed=pcbFillState(await item.getCopperRegion(),c);
    if (observed===undefined || !await sameTab()) return undefined;
    let fill=null;
    const ids=new Set();
    const valid=pcbVisitRecords(source,r=>{
        if (r.header.type!=="POURED") return true;
        if (typeof r.header.id!=="string" || ids.size>=30000 || ids.has(r.header.id)) return false;
        ids.add(r.header.id);
        const match=pcbFillRecord(r,c);
        if (match===undefined || match && fill) return false;
        if (match) fill=match;
        return true;
    });
    return valid && pcbDerivedAgrees(observed,fill)?await pcbCompactFill(observed):undefined;
};
