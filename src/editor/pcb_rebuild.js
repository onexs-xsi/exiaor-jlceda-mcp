// Read only bounded evidence identifying one pour and its derived native fill.
// The API exposes a region with child fills; the source exposes its own path.
// Counts and path presence alone do not measure copper area or connectivity.
const pcbFillId=id=>typeof id==="string" && !!id.trim() && !/[\p{Cc}]/u.test(id) &&
    new globalThis.TextEncoder().encode(id).length<=512;
const pcbFillState = (region,c) => {
    if (region===undefined) return null;
    if (!region || region.getState_PrimitiveType()!=="Poured" || region.getState_PourPrimitiveId()!==c.id ||
        region.getState_Layer()!==c.layer) return undefined;
    const nativeId=region.getState_PrimitiveId(),fills=region.getState_PourFills();
    const grouped=nativeId===c.id, id=grouped?pcbGroupKey(c.id):nativeId;
    if (!pcbFillId(nativeId) || !pcbFillId(id) || !Array.isArray(fills) || fills.length>1) return undefined;
    if (!fills.length) return {id,grouped,fill_count:0,geometry:null};
    const child=fills[0],path=child?.path?.getSource?.();
    if (!pcbFillId(child?.id) || typeof child.fill!=="boolean" || !Number.isFinite(child.lineWidth) || child.lineWidth<0 ||
        !pcbFillPath(path) || !path.length) return undefined;
    if(grouped && (child.id===id || child.id===c.id))return undefined;
    return {id,grouped,fill_count:1,child_id:child.id,geometry:{fill:child.fill,width:child.lineWidth,path:pcbFillContours(path)}};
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
// For a grouped region the native owner and Poured object share an ID.
// Its source key is the string encoding ["POURED", owner]. The child ID
// and geometry must also agree. Never grant deletion rights by name alone.
const pcbGroupKey=owner=>JSON.stringify(["POURED",owner]);
const pcbGroupedFill=(record,c,body)=>{
    const id=record.header.id;
    if(!pcbFillId(id) || !Array.isArray(body.pourFill) || Object.keys(body).length!==1 ||
        !Object.keys(record.header).every(k=>["type","ticket","id"].includes(k)))return undefined;
    let key;
    try{key=JSON.parse(id);}catch{return undefined;}
    if(!Array.isArray(key) || key.length!==2 || key[0]!=="POURED" || !pcbFillId(key[1]) ||
        id!==pcbGroupKey(key[1]))return undefined;
    if(key[1]!==c.id)return null;
    if(!body.pourFill.length)return {id,grouped:true,body:{path:[]}};
    const child=body.pourFill[0];
    if(body.pourFill.length!==1 || !child || typeof child!=="object" || Array.isArray(child) ||
        Object.keys(child).length!==4 || !pcbFillId(child.id) || child.id===c.id || child.id===id ||
        typeof child.fill!=="boolean" || !Number.isFinite(child.strokeWidth) || child.strokeWidth<0 ||
        !pcbFillPath(child.path) || !child.path.length)return undefined;
    return {id,grouped:true,body:child};
};
const pcbFillRecord = (record,c) => {
    if (record.raw.length>8*1024*1024) return undefined;
    const body=record.body();
    if (!body || typeof body!=="object" || Array.isArray(body))return undefined;
    if (Object.hasOwn(body,"pourFill"))return pcbGroupedFill(record,c,body);
    if (typeof body.targetId!=="string" || !body.targetId.trim() ||
        record.header.id===pcbGroupKey(c.id))return undefined;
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
    if(record.raw.length>8*1024*1024)return undefined;
    const d=record.body();
    if(d && typeof d==="object" && !Array.isArray(d) && !Object.hasOwn(d,"pourFill") &&
        (d.targetId==null || d.targetId==="")){
        const id=record.header.id;
        return pcbFillId(id) && (unowned===undefined || unowned.has(id))?null:undefined;
    }
    return pcbFillRecord(record,c);
};
const pcbDerivedAgrees = (native,source) => {
    if (native===null || source===null) return native===null && source===null;
    if (!native || !source || native.id!==source.id || !!native.grouped!==!!source.grouped)return false;
    if (source.grouped && native.fill_count && native.child_id!==source.body.id)return false;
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
            if(id===previousId || id===c.id || pcbGroupKey(id)===previousId ||
                owner!=null && !pcbFillId(owner) || !Number.isSafeInteger(layer))return undefined;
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
