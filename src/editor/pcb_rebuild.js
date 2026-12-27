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
// Inner-plane fills can lack a pour boundary. Keep their complete source
// records among the protected peers. At preflight require a matching native
// region without an owner before classifying an unbound row this way.
const pcbRemovalFillRecord=(record,c,unowned)=>{
    const d=record.body();
    if(d && typeof d==="object" && !Array.isArray(d) && (d.targetId==null || d.targetId==="")){
        const id=record.header.id;
        return pcbFillId(id) && (unowned===undefined || unowned.has(id))?null:undefined;
    }
    return pcbFillRecord(record,c);
};
const pcbDerivedAgrees = (native,source) => {
    if (native===null || source===null) return native===null && source===null;
    if (!native || !source || native.id!==source.id) return false;
    if (native.fill_count===0) return native.geometry===null && !source.body.path.length;
    return native.fill_count===1 && source.body.path.length>0 && pcbEqual(native.geometry,{
        fill:Boolean(source.body.fill),width:source.body.strokeWidth,path:pcbFillContours(source.body.path)});
};
// getCopperRegion() belongs to the boundary. The separate Poured inventory
// remains queryable after that boundary is deleted and can reveal an orphan.
const pcbListedFill=async(c,previousId,witness)=>{
    if(!await sameTab())return undefined;
    const rows=await eda.pcb_PrimitivePoured.getAll();
    if(!Array.isArray(rows)||rows.length>30000||!await sameTab())return undefined;
    let result=null;
    const ids=new Set(),peers=[];
    witness.unowned=new Set();
    for(const row of rows){
        const id=row.getState_PrimitiveId(),owner=row.getState_PourPrimitiveId();
        if(!pcbFillId(id)||ids.has(id))return undefined;
        ids.add(id);
        if(owner!==c.id){
            const layer=row.getState_Layer();
            if(id===previousId || owner!=null && !pcbFillId(owner) || !Number.isSafeInteger(layer))return undefined;
            if(owner==null)witness.unowned.add(id);
            peers.push([id,owner??null,layer]);
            continue;
        }
        if(result || row.getState_PrimitiveType()!=="Poured")return undefined;
        result=pcbFillState(row,c);
        if(!result)return undefined;
    }
    peers.sort((a,b)=>a[0]<b[0]?-1:1);
    const bytes=new globalThis.TextEncoder().encode(JSON.stringify(peers));
    const hash=new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256",bytes));
    witness.peers=Array.from(hash,b=>b.toString(16).padStart(2,"0")).join("");
    return result;
};
const pcbCurrentFill = async (c,item,source,witness=null) => {
    if (typeof item.getCopperRegion!=="function" || !witness && typeof item.rebuildCopperRegion!=="function" ||
        !await sameTab()) return undefined;
    const observed=pcbFillState(await item.getCopperRegion(),c);
    if (observed===undefined || !await sameTab() ||
        witness && !pcbEqual(observed,await pcbListedFill(c,observed?.id,witness))) return undefined;
    let fill=null;
    const ids=new Set();
    const valid=pcbVisitRecords(source,r=>{
        if (r.header.type!=="POURED") return true;
        if (typeof r.header.id!=="string" || ids.size>=30000 || ids.has(r.header.id)) return false;
        ids.add(r.header.id);
        const match=witness?pcbRemovalFillRecord(r,c,witness.unowned):pcbFillRecord(r,c);
        if (match===undefined || match && fill) return false;
        if (match) fill=match;
        return true;
    });
    return valid && pcbDerivedAgrees(observed,fill)?await pcbCompactFill(observed):undefined;
};
