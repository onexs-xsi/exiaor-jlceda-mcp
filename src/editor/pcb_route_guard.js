// Evidence for a user-drawn path. Every returned relation is either a modeled
// stroke contact or a conservative native-envelope candidate. No DRC or edits.
const pcbRouteKey=(...fields)=>JSON.stringify(fields);
const pcbRouteNamed=s=>typeof s==="string" && !!s.trim();
// Only compare two independent native geometry observations with this bound.
// A user-specified endpoint or completed route step keeps its exact coordinates.
const pcbRouteNumeric=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&
    Math.abs(a-b)<=Math.min(1e-8,8*Number.EPSILON*Math.max(1,Math.abs(a),Math.abs(b)));
const pcbRouteSamePoint=(p,q)=>p&&q&&pcbRouteNumeric(p.x,q.x)&&pcbRouteNumeric(p.y,q.y);
const pcbRoutePoint=(x,y)=>Number.isFinite(x) && Number.isFinite(y)?{x,y}:null;
const pcbRouteBox=(x,y,u,v,r=0)=>{
    if (![x,y,u,v,r].every(Number.isFinite) || r<0) return null;
    const b={l:Math.min(x,u)-r,b:Math.min(y,v)-r,r:Math.max(x,u)+r,t:Math.max(y,v)+r};
    return Object.values(b).every(Number.isFinite)?b:null;
};
const pcbRouteInBox=(p,b)=>b && p && p.x>=b.l && p.x<=b.r && p.y>=b.b && p.y<=b.t;
const pcbRouteUnion=(boxes)=>boxes.length && boxes.every(Boolean)?boxes.reduce((a,b)=>({
    l:Math.min(a.l,b.l),r:Math.max(a.r,b.r),b:Math.min(a.b,b.b),t:Math.max(a.t,b.t)})):null;
// The global Pad view can omit the component getter. It never establishes
// parentage by itself. Require an independent component view, complete
// identity and the same physical parameters before merging these views.
const pcbRouteTwinPad=(global,local)=>{
    if("getState_ParentComponentPrimitiveId" in global || global.getState_PrimitiveType?.()!=="Pad" ||
        local.getState_PrimitiveType?.()!=="ComponentPad")return false;
    const lock=local.getState_PrimitiveLock?.(),angle=local.getState_Rotation?.();
    if(typeof lock!=="boolean" || !Number.isFinite(angle) || lock!==global.getState_PrimitiveLock?.() ||
        angle!==global.getState_Rotation?.() || local.getState_PadType()!==global.getState_PadType() ||
        local.getState_PadNumber()!==global.getState_PadNumber())return false;
    for(const key of ["getState_Pad","getState_Hole","getState_SpecialPad"]){
        if(typeof global[key]!=="function" || typeof local[key]!=="function" ||
            JSON.stringify(global[key]())!==JSON.stringify(local[key]()))return false;
    }
    return true;
};
// On simple component pads the two getters can report tenths of a mil
// while the independent spatial bounds retain finer coordinates. Check
// rounding in that direction only. Do not snap an endpoint or infer annular
// contact from a rounded observation.
const pcbRouteRoundedPad=(shape,angle,center,box)=>{
    if(!Number.isFinite(angle)||angle%90!==0||!Array.isArray(shape)||
        !(shape.length===3 || shape[0]==="RECT" && shape.length===4 && Number.isFinite(shape[3]) &&
            shape[3]>=0 && shape[3]<=Math.min(shape[1],shape[2])/2))return null;
    const w=shape[angle%180===0?1:2],h=shape[angle%180===0?2:1];
    const dx=box.r-box.l,dy=box.t-box.b;
    // Exclude ties, including loss of precision from subtracting absolute coordinates.
    const eps=16*Number.EPSILON*Math.max(1,...Object.values(box).map(Math.abs));
    const agrees=(actual,reported)=>Math.round(actual*10)/10===reported &&
        Math.abs(actual-reported)+eps<0.05;
    const pairs=[[box.l+dx/2,center.x],[box.b+dy/2,center.y],[dx,w],[dy,h]];
    if(!pairs.every(([a,b])=>agrees(a,b)) && !pairs.every(([a,b])=>pcbRouteNumeric(a,b)))return null;
    // Make sure the submitted center is inside even the inscribed circle.
    if(Math.hypot(box.l+dx/2-center.x,box.b+dy/2-center.y)+eps>=Math.min(dx,dy)/2)return null;
    return pcbRouteBox(center.x-w/2,center.y-h/2,center.x+w/2,center.y+h/2);
};
const pcbRoutePadEnvelope=d=>{
    const shape=d?.defaultPad;
    if (!shape || !["RECT","ELLIPSE","OVAL","ROUNDRECT"].includes(shape.padType) || !Array.isArray(d.specialPad) || d.specialPad.length ||
        ![shape.width,shape.height].every(n=>Number.isFinite(n)&&n>0) || ![d.padOffsetX,d.padOffsetY].every(Number.isFinite)) return null;
    const radius=Math.hypot(shape.width,shape.height)/2+Math.hypot(d.padOffsetX,d.padOffsetY);
    return pcbRouteBox(d.centerX,d.centerY,d.centerX,d.centerY,radius);
};
// A centered solid pad reaches the end of its major axis at every rotation.
// Confirm its dimensions against its native bounds, not a search envelope.
const pcbRoutePadSpan=(shape,source,box,rotation)=>{
    if(!Array.isArray(shape)||!box)return null;
    const [type,rawWidth,rawHeight,corner]=shape;
    const rect=type==="RECT";
    if(!["RECT","ELLIPSE","OVAL"].includes(type)||
        !(shape.length===3 || rect&&shape.length===4&&Number.isFinite(corner)&&corner>=0)||
        ![rawWidth,rawHeight].every(n=>Number.isFinite(n)&&n>0))return null;
    let w=rawWidth,h=rawHeight;
    if(source){
        if(source.padType!==type||![source.width,source.height].every(n=>Number.isFinite(n)&&n>0)||
            !pcbRouteNumeric(h,source.height)||!pcbRouteNumeric(w,source.width)&&
            !(type==="ELLIPSE"&&source.width===source.height&&pcbMixedEllipseWidth(w,source.width)))return null;
        w=source.width;h=source.height;
    }
    if(corner!=null&&corner>Math.min(w,h)/2)return null;
    const dx=box.r-box.l,dy=box.t-box.b;
    // Subtracting absolute board coordinates can introduce a few ulps.
    const eps=Math.min(1e-8,16*Number.EPSILON*Math.max(1,w,h,...Object.values(box).map(Math.abs)));
    const close=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=eps;
    const bounds=(x,y)=>close(dx,x)&&close(dy,y);
    if(!bounds(w,h)&&!bounds(h,w)){
        if(!Number.isFinite(rotation))return null;
        const t=(rotation%360)*Math.PI/180,c=Math.abs(Math.cos(t)),s=Math.abs(Math.sin(t));
        if(type==="ELLIPSE"){
            if(!bounds(Math.hypot(w*c,h*s),Math.hypot(w*s,h*c)))return null;
        }else{
            const r=rect?corner:Math.min(w,h)/2;
            if(r==null||!bounds((w-2*r)*c+(h-2*r)*s+2*r,(w-2*r)*s+(h-2*r)*c+2*r))return null;
        }
    }
    // Ignore rectangular corners. The major-axis diameter is supported even
    // when the source has no independent corner-radius measurement.
    return Math.max(w,h);
};
// A control-point hull bounds explicit straight and cubic paths. Rectangles
// use a conservative radius valid for any anchor orientation/rotation.
const pcbRoutePathEnvelope=(raw,width)=>{
    if (!Array.isArray(raw)||!raw.length || !Number.isFinite(width)||width<0) return null;
    const paths=Array.isArray(raw[0])?raw:[raw],boxes=[];let tokens=0;
    for(const p of paths) {
        if (!Array.isArray(p) || (tokens+=p.length)>200000) return null;
        if (p[0]==="R" || p[0]==="CIRCLE") {
            const radius=p[0]==="R"?Math.hypot(p[3],p[4]):p[3];
            const b=pcbRouteBox(p[1],p[2],p[1],p[2],radius+width/2);
            if (!b || !Number.isFinite(radius) || radius<=0) return null;
            boxes.push(b);continue;
        }
        if (![p[0],p[1]].every(Number.isFinite)) return null;
        let l=p[0],r=l,b=p[1],t=b;
        for(let i=2;i<p.length;) {
            const cmd=p[i++],arity=cmd==="L"?2:cmd==="C"?6:0,first=i;
            if(!arity) return null;
            while(i<p.length && Number.isFinite(p[i])) {
                const x=p[i++],y=p[i++];if(!Number.isFinite(y)) return null;
                l=Math.min(l,x);r=Math.max(r,x);t=Math.max(t,y);b=Math.min(b,y);
            }
            if(i===first || (i-first)%arity) return null;
        }
        boxes.push(pcbRouteBox(l,b,r,t,width/2));
    }
    return pcbRouteUnion(boxes);
};
// Multi-island evidence is local to the routing inventory. A match establishes
// the layer of every island, even if this reader cannot bound its arc extents.
const pcbRouteMultiFill=(row,region,owner,layer,budget)=>{
    const source=row.d.pourFill;
    if(!Array.isArray(source) || source.length<2 || source.length>512 || source.length>budget.children ||
        !pcbFillId(owner) || !pcbFillId(row.id) || row.id!==pcbGroupKey(owner) ||
        row.groupHeader.type!=="POURED" || Object.keys(row.groupHeader).some(k=>!["type","ticket","id"].includes(k)) ||
        Object.keys(row.d).length!==1 || region.getState_PrimitiveType()!=="Poured" ||
        region.getState_PrimitiveId()!==owner || region.getState_PourPrimitiveId()!==owner ||
        region.getState_Layer()!==layer)return null;
    budget.children-=source.length;
    const native=region.getState_PourFills();
    if(!Array.isArray(native) || native.length!==source.length)return null;
    const byId=new Map();
    for(const child of native){
        if(!pcbFillId(child?.id) || child.id===owner || child.id===row.id || byId.has(child.id))return null;
        byId.set(child.id,child);
    }
    const boxes=[];
    for(const child of source){
        const match=byId.get(child?.id);
        if(!match || Object.keys(child).length!==4 || !Object.hasOwn(child,"path") ||
            typeof child.fill!=="boolean" || child.fill!==match.fill ||
            !Number.isFinite(child.strokeWidth) || child.strokeWidth<0 || child.strokeWidth!==match.lineWidth)return null;
        byId.delete(child.id);
        const raw=child.path, other=match.path?.getSource?.();
        if(!Array.isArray(raw)||!Array.isArray(other)||!raw.length||!other.length)return null;
        const a=pcbFillContours(raw),b=pcbFillContours(other);
        if(a.length!==b.length || a.length>budget.tokens/4)return null;
        for(let i=0;i<a.length;i++){
            const u=a[i],v=b[i];
            if(!Array.isArray(u)||!Array.isArray(v)||u.length<4||u.length!==v.length||u.length>budget.tokens)return null;
            budget.tokens-=u.length;
            for(let j=0;j<u.length;j++)if(u[j]!==v[j])return null;
        }
        // The complete native token sequence matched. Validate its grammar as
        // serialized and keep a conservative envelope only if all islands fit.
        if(!pcbFillPath(raw))return null;
        boxes.push(pcbRoutePathEnvelope(raw,child.strokeWidth));
    }
    return {bbox:pcbRouteUnion(boxes)};
};
const pcbRouteOverlap=(a,b,tolerance)=>!a || !b ||
    !(a.r+tolerance<b.l || a.l-tolerance>b.r || a.t+tolerance<b.b || a.b-tolerance>b.t);
const pcbRouteStroke=(kind,id,layer,net,a,b,width,hole=0)=>a && b && Number.isFinite(width) && width>0 &&
    Number.isFinite(hole) && hole>=0 && hole<width && (kind==="via"?hole>0:!pcbEqual(a,b))?
    {kind,id,layer,net,a,b,width,hole,bbox:pcbRouteBox(a.x,a.y,b.x,b.y,width/2)}:null;
const pcbRouteProposed=c=>c.kind==="add_track"?pcbRouteStroke("line",null,c.layer,c.net,c.start,c.end,c.line_width):
    c.kind==="add_via"?pcbRouteStroke("via",null,12,c.net,c.at,c.at,c.diameter,c.hole_diameter):null;
const pcbRouteStrokeEqual=(a,b)=>a && b && a.kind===b.kind && a.layer===b.layer && a.net===b.net &&
    a.width===b.width && a.hole===b.hole && ((pcbEqual(a.a,b.a)&&pcbEqual(a.b,b.b)) || (pcbEqual(a.a,b.b)&&pcbEqual(a.b,b.a)));
const pcbRouteSourceAgrees=(a,b)=>a && b && a.kind===b.kind && a.layer===b.layer && a.net===b.net &&
    pcbRouteNumeric(a.width,b.width) && pcbRouteNumeric(a.hole,b.hole) &&
    ((pcbRouteSamePoint(a.a,b.a)&&pcbRouteSamePoint(a.b,b.b)) || (pcbRouteSamePoint(a.a,b.b)&&pcbRouteSamePoint(a.b,b.a)));
// An independent search envelope is sometimes tighter than the full stroke.
// Permit the centerline, round caps, and square-cap projections. A box far
// outside those extents cannot independently identify this same stroke.
const pcbRoutePlausibleBox=(s,box)=>{
    if(!box)return true;
    const le=(a,b)=>a<=b||pcbRouteNumeric(a,b);
    if(s.kind==="via"){
        return pcbRouteNumeric(s.a.x,box.l+(box.r-box.l)/2)&&pcbRouteNumeric(s.a.y,box.b+(box.t-box.b)/2)&&
            le(s.bbox.l,box.l)&&le(box.r,s.bbox.r)&&le(s.bbox.b,box.b)&&le(box.t,s.bbox.t);
    }
    const reach=s.width*Math.SQRT1_2;
    for(const [axis,low,high] of [["x","l","r"],["y","b","t"]]){
        const lo=Math.min(s.a[axis],s.b[axis]),hi=Math.max(s.a[axis],s.b[axis]);
        if(!le(lo-reach,box[low])||!le(box[low],lo+reach)||!le(hi-reach,box[high])||!le(box[high],hi+reach))return false;
    }
    return true;
};
const pcbRouteArray=(p)=>[p.x,p.y];
const pcbRoutePointDistance=(p,a,b)=>{
    const dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy);
    if (!len) return Math.hypot(p.x-a.x,p.y-a.y);
    const t=Math.max(0,Math.min(len,(p.x-a.x)*dx/len+(p.y-a.y)*dy/len));
    return Math.hypot((p.x-a.x)-t*dx/len,(p.y-a.y)-t*dy/len);
};
const pcbRouteContact=(a,b,tol)=>{
    const split=a.kind==="line" && b.kind==="line" &&
        pcbSegmentSplitRisk(pcbRouteArray(a.a),pcbRouteArray(a.b),pcbRouteArray(b.a),pcbRouteArray(b.b));
    const gap=split?0:Math.min(pcbRoutePointDistance(a.a,b.a,b.b),pcbRoutePointDistance(a.b,b.a,b.b),
        pcbRoutePointDistance(b.a,a.a,a.b),pcbRoutePointDistance(b.b,a.a,a.b))-(a.width+b.width)/2;
    if (gap>tol) return null;
    if (!a.trusted || !b.trusted) return {relation:"source_or_native_conflict",blocked:true};
    if (!pcbRouteNamed(b.net) || a.net!==b.net) return {relation:"other_or_unassigned_net_contact",blocked:true};
    if(b.kind==="via"&&b.owner && a.kind==="line" && ![1,2].includes(a.layer))
        return {relation:"component_via_inner_annulus_unverified",blocked:true};
    if (pcbRouteStrokeEqual(a,b)) return {relation:"coincident_existing_geometry",blocked:true};
    if (split) return {relation:"same_layer_crossing_or_split",blocked:true};
    const shared=[a.a,a.b].some(p=>[b.a,b.b].some(q=>pcbEqual(p,q)));
    if (!shared) return {relation:"same_net_contact_away_from_endpoint",blocked:true};
    if (a.kind==="via" && b.kind==="via") return {relation:"overlapping_drills",blocked:true};
    const via=a.kind==="via"?a:b.kind==="via"?b:null,line=a.kind==="line"?a:b;
    if (via && Math.hypot(line.b.x-line.a.x,line.b.y-line.a.y)+line.width/2<=via.hole/2+tol)
        return {relation:"endpoint_inside_drill_copper_unproven",blocked:true};
    return {relation:via?"same_net_via_at_endpoint":"same_net_shared_endpoint",blocked:false};
};

const pcbRoutingInventory=async(source,net,diagnostics={},strictForeign=false)=>{
    if (!pcbRouteNamed(net)) return null;
    return pcbReadRouteInventory(source,names=>names.includes(net) && names.filter(n=>n===net).length===1,
        diagnostics,strictForeign);
};
// Read-only groups validate each requested net against this same native name
// list. The single-net caller above still requires one exact occurrence.
const pcbReadRouteInventory=async(source,acceptNames,diagnostics,strictForeign)=>{
  try {
    diagnostics.stage="native_inventory";
    if (!await sameTab() || typeof source!=="string" || source.length>12*1024*1024) return null;
    const [layers,names,lines,vias,pads,parts]=await Promise.all([eda.pcb_Layer.getAllLayers(),eda.pcb_Net.getAllNetsName(),
        eda.pcb_PrimitiveLine.getAll(),eda.pcb_PrimitiveVia.getAll(),eda.pcb_PrimitivePad.getAll(),eda.pcb_PrimitiveComponent.getAll()]);
    if (![layers,names,lines,vias,pads,parts].every(Array.isArray) || !await sameTab() ||
        !acceptNames(names) || parts.length>2048 || lines.length+vias.length+pads.length>20000) return null;
    diagnostics.stage="layers";
    const byLayer=new Map();
    for (const l of layers) {
        if (!Number.isInteger(l?.id) || byLayer.has(l.id)) return null;
        if ((l.type==="SIGNAL" || l.type==="PLANE") && !pcbIsCopper(l.id) && l.layerStatus!==0) return null;
        byLayer.set(l.id,l);
    }
    const signal=id=>{const l=byLayer.get(id);return pcbIsCopper(id)&&l?.type==="SIGNAL" && [1,2].includes(l.layerStatus) && l.locked===false;};
    const allTypes=["Line","Arc","Via","Pad","ComponentPad","Polyline","Poured","Pour","Fill","Region","Image","String","Attribute","Object"];
    const summary=[],byId=new Map(),push=(map,k,v)=>{if (!map.has(k)) map.set(k,[]);map.get(k).push(v);};
    diagnostics.stage="spatial_summary";
    let cursor,expectedTotal;
    const cursors=new Set();
    do {
        if (!await sameTab()) return null;
        const batch=await eda.pcb_Primitive.findPrimitives({types:allTypes,limit:200,...(cursor?{cursor}:{})});
        if (!Array.isArray(batch?.items) || typeof batch.hasMore!=="boolean" || batch.items.length>200 ||
            summary.length+batch.items.length>20000) return null;
        if (batch.total!=null) {
            if (!Number.isSafeInteger(batch.total) || batch.total<0 || batch.total>20000 ||
                expectedTotal!=null && expectedTotal!==batch.total) return null;
            expectedTotal=batch.total;
        }
        for (const r of batch.items) {
            if (!pcbRouteNamed(r?.primitiveId) || !allTypes.includes(r.type)) return null;
            const b=r.bbox;
            const entry={id:r.primitiveId,type:r.type,layer:r.layerId,net:r.net,owner:r.componentId??null,
                bbox:b?pcbRouteBox(b.left,b.top,b.right,b.bottom):null};
            summary.push(entry);push(byId,entry.id,entry);
        }
        cursor=batch.hasMore?batch.nextCursor:null;
        if (batch.hasMore && (!pcbRouteNamed(cursor) || cursors.has(cursor) || !batch.items.length)) return null;
        if (cursor) cursors.add(cursor);
    } while(cursor);
    if (expectedTotal!=null && expectedTotal!==summary.length) return null;
    diagnostics.stage="component_pads";
    const nativePins=new Map(),allPins=[],owners=new Set(),mappings=pcbPadTerminalIndex();
    for(const v of vias)mappings.register(v.getState_PrimitiveId(),null,null);
    const pinKey=p=>pcbRouteKey(p.getState_PrimitiveId(),p.getState_X(),p.getState_Y(),p.getState_Layer(),
        p.getState_Net(),String(p.getState_PadNumber()));
    for(let i=0;i<parts.length;i+=12) {
        if (!await sameTab()) return null;
        const groups=await Promise.all(parts.slice(i,i+12).map(async part=>[part.getState_PrimitiveId(),await part.getAllPins()]));
        for (const [owner,pins] of groups) {
            if (!pcbRouteNamed(owner) || owners.has(owner) || !Array.isArray(pins) || allPins.length+pins.length>30000) return null;
            owners.add(owner);
            for (const p of pins) {
                if (p.getState_ParentComponentPrimitiveId()!==owner) return null;
                const entry={owner,p};allPins.push(entry);push(nativePins,pinKey(p),entry);
                mappings.register(p.getState_PrimitiveId(),owner,pcbPadNumber(p.getState_PadNumber()));
            }
        }
    }
    const srcByKey=new Map(),sourceIds=new Set(),sourceOwners=new Map(),aux=[],obs=[],used=new Set(),usedSource=new Set();
    const sourceFamilies={LINE:"Line",ARC:"Arc",CARC:"Arc",VIA:"Via",PAD:"Pad",POLY:"Polyline",POURED:"Poured",POUR:"Pour",
        REGION:"Region",FILL:"Fill",STRING:"String",ATTR:"Attribute",IMAGE:"Image",TEARDROP:"Object",OBJ:"Object"};
    diagnostics.stage="source_records";
    let recordCount=0;
    const missingTerminals=new Map();
    if (!pcbVisitRecords(source,r=>{
        if (++recordCount>120000) return false;
        const t=r.header.type,id=r.header.id;
        if (t==="COMPONENT") {sourceOwners.set(id,(sourceOwners.get(id)??0)+1);return true;}
        if (t==="PAD_NET") {
            const m=pcbPadMapping(id,r.body());
            const full=mappings.full(m);
            if(!full)return false;
            if(mappings.nativeCount(full)!==1){
                missingTerminals.set(full,m);
                if(missingTerminals.size>30000)return false;
            }
            mappings.add(m);return true;
        }
        if (!Object.hasOwn(sourceFamilies,t)) {
            // A future spatial primitive on copper cannot silently disappear from a guarded route.
            const d=r.body();
            if (d && (pcbIsCopper(d.layerId)||d.layerId===12) && ["path","centerX","startX","positionX","x"].some(k=>Object.hasOwn(d,k)))
                aux.push({id,type:t,layer:d.layerId,bbox:null,net:d.netName});
            return true;
        }
        const d=r.body(),family=sourceFamilies[t],v={id,type:family,record:t,d};
        if(t==="POURED" && Object.hasOwn(d,"pourFill"))v.groupHeader=r.header;
        if(typeof id==="string")sourceIds.add(id);
        push(srcByKey,pcbRouteKey(family,id),v);return true;
    },true)) return null;
    diagnostics.stage="geometry";
    const copperLayer=id=>Number.isInteger(id) && (id===12 || pcbIsCopper(id));
    const summaryFor=(id,type)=> (byId.get(id)??[]).filter(s=>s.type===type || type==="Pad"&&s.type==="ComponentPad");
    const sourceFor=(id,type)=>srcByKey.get(pcbRouteKey(type,id))??[];
    // A PAD_NET has no geometry. An independently located instance can rule
    // out distant routes; its envelope alone cannot establish copper contact.
    const omittedPads=new Map(),representedPads=new Set(),boxReads=[];
    for(const p of pads){
        const id=p.getState_PrimitiveId();
        if(missingTerminals.has(id))push(omittedPads,id,p);
    }
    const positiveBox=b=>b && b.r>b.l && b.t>b.b;
    for(const [id,m] of missingTerminals){
        const o={kind:"unresolved_terminal",id,type:"PAD_NET",owner:m.component_id,number:m.source_number,
            source_local_id:m.source_local_id,net:m.source_net,layer:null,bbox:null};
        obs.push(o);
        if(mappings.nativeCount(id)!==0 || mappings.sourceRows(id).length!==1 ||
            sourceOwners.get(m.component_id)!==1 || !owners.has(m.component_id) ||
            sourceIds.has(id) || sourceOwners.has(id))continue;
        const spatial=byId.get(id)??[],globals=omittedPads.get(id)??[];
        if(spatial.length>1 || globals.length>1)continue;
        const s=spatial[0],p=globals[0];
        if(s && (s.owner!==m.component_id || !["Pad","ComponentPad","Via"].includes(s.type) ||
            !copperLayer(s.layer) || s.type==="Via" && s.layer!==12 || s.net!==m.source_net))continue;
        if(p && (!["Pad","ComponentPad"].includes(p.getState_PrimitiveType?.()) || p.getState_ParentComponentPrimitiveId?.()!==m.component_id ||
            p.getState_Net()!==m.source_net || !copperLayer(p.getState_Layer()) ||
            pcbPadNumber(p.getState_PadNumber())!==m.source_number || s && (s.type==="Via" || p.getState_Layer()!==s.layer)))continue;
        if(!s && !p)continue;
        const center=p && pcbRoutePoint(p.getState_X(),p.getState_Y());
        if(p && !center)continue;
        if(s && positiveBox(s.bbox) && center && !pcbRouteInBox(center,s.bbox))continue;
        o.layer=s?.layer??p.getState_Layer();
        if(p)representedPads.add(p);
        if(s)used.add(s);
        if(positiveBox(s?.bbox))o.bbox=s.bbox;
        else boxReads.push({o,center});
    }
    // Only query an individual box when another native API has already
    // established full ID, owner and layer. Never substitute a component origin.
    if(typeof eda.pcb_Primitive.getPrimitivesBBox==="function"){
        for(let i=0;i<Math.min(128,boxReads.length);i+=8){
            if(!await sameTab())return null;
            await Promise.all(boxReads.slice(i,i+8).map(async({o,center})=>{
                try{
                    const b=await eda.pcb_Primitive.getPrimitivesBBox([o.id]);
                    if(!b||b.minX>=b.maxX||b.minY>=b.maxY)return;
                    const box=pcbRouteBox(b.minX,b.minY,b.maxX,b.maxY);
                    if(positiveBox(box) && (!center || pcbRouteInBox(center,box)))o.bbox=box;
                }catch{}
            }));
        }
    }
    const sourceStroke=r=>{
        const d=r.d;
        if (r.type==="Line") return pcbRouteStroke("line",r.id,d.layerId,d.netName,pcbRoutePoint(d.startX,d.startY),
            pcbRoutePoint(d.endX,d.endY),d.width);
        if (r.type==="Via" && d.viaType==="NORMAL" && Array.isArray(d.unusedInnerLayers) && !d.unusedInnerLayers.length) {
            const p=pcbRoutePoint(d.centerX,d.centerY);
            return pcbRouteStroke("via",r.id,12,d.netName,p,p,d.viaDiameter,d.holeDiameter);
        }
        return null;
    };
    const nativeStroke=(p,type)=>{
        const id=p.getState_PrimitiveId(),n=p.getState_Net(),layer=type==="Via"?12:p.getState_Layer();
        if (type==="Line" && Number.isInteger(layer) && !copperLayer(layer)) return;
        let track;
        if (type==="Line") track=pcbRouteStroke("line",id,layer,n,pcbRoutePoint(p.getState_StartX(),p.getState_StartY()),
            pcbRoutePoint(p.getState_EndX(),p.getState_EndY()),p.getState_LineWidth());
        else if (p.getState_ViaType()===0) {
            const at=pcbRoutePoint(p.getState_X(),p.getState_Y());
            track=pcbRouteStroke("via",id,12,n,at,at,p.getState_Diameter(),p.getState_HoleDiameter());
        }
        const ss=sourceFor(id,type),sums=summaryFor(id,type),raw=ss.length===1?ss[0]:null;
        const direct=track && raw && !mappings.sourceRows(id).length && pcbRouteSourceAgrees(track,sourceStroke(raw)) && sums.length===1 &&
            sums[0].net===n && !sums[0].owner && sums[0].layer===layer &&
            [raw.d.parentId,raw.d.parentComponentId].every(v=>v==null||v==="");
        const viaMap=type==="Via"&&mappings.resolve(id,null,null,n,true),owner=viaMap?.row?.component_id;
        const spatial=sums.length===1?sums[0]:null;
        const embedded=track && !ss.length && !sourceFor(id,"Pad").length && viaMap?.status==="component_via_id_net_agree" &&
            owners.has(owner) && sourceOwners.get(owner)===1 && spatial?.owner===owner && spatial.net===n &&
            spatial.layer===12 && spatial.bbox && ["l","r","t","b"].every(k=>pcbRouteNumeric(spatial.bbox[k],track.bbox[k]));
        const conflict=direct&&!pcbRoutePlausibleBox(track,spatial.bbox);
        if (direct || embedded)used.add(sums[0]);
        if (direct)usedSource.add(raw);
        let clearanceBox=null,verified=false,parallelStrip=null;
        if(strictForeign && track){
            const sourceShape=direct?sourceStroke(raw):null;
            clearanceBox=pcbRouteUnion([track.bbox,...(sourceShape?[sourceShape.bbox]:[]),...(!conflict&&spatial?.bbox?[spatial.bbox]:[])]);
            verified=!conflict && clearanceBox && ["l","r","b","t"].every(k=>pcbRouteNumeric(clearanceBox[k],track.bbox[k])) &&
                (direct?pcbRouteStrokeEqual(track,sourceShape):!!embedded);
            // A longitudinal endpoint discrepancy cannot move a parallel
            // track's transverse edge. Keep the independent spatial extent
            // for an exact one-axis exclusion in the clearance check.
            if(direct&&!conflict&&type==="Line"&&spatial.bbox&&track.width===sourceShape.width&&
                !pcbRouteStrokeEqual(track,sourceShape)){
                for(const [axis,lo,hi] of [["x","l","r"],["y","b","t"]]){
                    if([track.b,sourceShape.a,sourceShape.b].every(p=>p[axis]===track.a[axis])){
                        parallelStrip={axis,low:spatial.bbox[lo],high:spatial.bbox[hi]};break;
                    }
                }
            }
        }
        if(conflict)obs.push({...spatial,kind:"unknown",source_or_native_conflict:true});
        obs.push(track?{...track,type,owner:embedded?owner:null,trusted:!!(direct&&!conflict||embedded),
            clearance_bbox:clearanceBox,clearance_geometry_verified:!!verified,parallel_strip:parallelStrip,
            spatial_geometry_verified:!!(direct && spatial?.bbox && !conflict),
            direct_unlocked:!!direct && !conflict && pcbStandaloneUnlocked(raw.d) && p.getState_PrimitiveLock()===false}:
            {kind:"unknown",id,type,layer,net:n,bbox:pcbRouteUnion(sums.map(s=>s.bbox))});
    };
    for(const p of lines) nativeStroke(p,"Line");
    for(const p of vias) nativeStroke(p,"Via");
    const emittedPins=new Set(),globalCounts=new Map();
    for(const p of pads){
        const id=p.getState_PrimitiveId();
        globalCounts.set(id,(globalCounts.get(id)??0)+1);
    }
    const addPad=(p,owner,paired=false,globalConflict=false)=>{
        const id=p.getState_PrimitiveId(),layer=p.getState_Layer(),n=p.getState_Net(),number=pcbPadNumber(p.getState_PadNumber()),
            center=pcbRoutePoint(p.getState_X(),p.getState_Y());
        if (Number.isInteger(layer) && !copperLayer(layer)) return;
        const sums=summaryFor(id,"Pad");
        const ss=sourceFor(id,"Pad"),src=ss.length===1?ss[0]:null;
        const link=owner?mappings.resolve(id,owner,number,n):null;
        const belongs=owner?sourceOwners.get(owner)===1 && !ss.length && !sourceFor(id,"Via").length &&
            link.status==="owner_id_number_net_agree":src && !mappings.sourceRows(id).length &&
            pcbRouteSamePoint({x:src.d.centerX,y:src.d.centerY},center) && src.d.layerId===layer &&
            src.d.netName===n && src.d.num!=null && pcbPadNumber(src.d.num)===number && !src.d.parentId && !src.d.parentComponentId;
        let bbox=pcbRouteUnion(sums.map(s=>s.bbox));
        if (src && !owner) {
            const rawBox=pcbRoutePadEnvelope(src.d);
            bbox=rawBox && bbox?pcbRouteUnion([bbox,rawBox]):null;
        }
        const trusted=!!(!globalConflict && center && belongs && sums.length===1 && sums[0].layer===layer && sums[0].net===n && (owner?sums[0].owner===owner:!sums[0].owner) &&
            pcbRouteInBox(center,bbox));
        if (trusted) {used.add(sums[0]);if(!owner) usedSource.add(src);}
        const shape=p.getState_Pad(),special=p.getState_SpecialPad?.();
        const simple=(owner || (src?.d.padOffsetX===0 && src.d.padOffsetY===0 && Array.isArray(src.d.specialPad) && !src.d.specialPad.length)) &&
            typeof p.getState_SpecialPad==="function" && (special===undefined || Array.isArray(special)&&!special.length) &&
            p.getState_Hole()===null && p.getState_PadType()===0 && ["RECT","ELLIPSE","OVAL"].includes(shape?.[0]) &&
            Number.isFinite(shape[1]) && shape[1]>0 && Number.isFinite(shape[2]) && shape[2]>0;
        // An explicit endpoint also needs the independently reported pad envelope
        // center. This is checked separately from the conservative search envelope.
        const nativeBox=sums.length===1?sums[0].bbox:null;
        const centered=trusted && simple && positiveBox(nativeBox) &&
            pcbRouteNumeric(center.x,nativeBox.l+(nativeBox.r-nativeBox.l)/2) &&
            pcbRouteNumeric(center.y,nativeBox.b+(nativeBox.t-nativeBox.b)/2) &&
            (owner || (src.d.hole==null && src.d.defaultPad?.padType===shape[0]));
        const rounded=paired && trusted && simple && positiveBox(nativeBox) && pcbRouteNamed(n) &&
            (layer===1 || layer===2) && pcbRouteRoundedPad(shape,p.getState_Rotation(),center,nativeBox);
        if(rounded)bbox=pcbRouteUnion([bbox,rounded]);
        let span=null;
        if(centered && (!paired || rounded)){
            const ref=owner?null:src.d.defaultPad;
            span=pcbRoutePadSpan(shape,ref,nativeBox,null);
            if(span===null && typeof p.getState_Rotation==="function"){
                try{span=pcbRoutePadSpan(shape,ref,nativeBox,p.getState_Rotation());}catch{}
            }
        }
        obs.push({kind:"pad",type:"Pad",id,owner,layer,net:n,number,center,bbox,trusted,
            source_local_id:link?.row?.source_local_id??null,
            verified_center:!!(paired?rounded:centered),confirmed_copper_span:span});
    };
    for(const p of pads) {
        if(representedPads.has(p))continue;
        const id=p.getState_PrimitiveId(),possible=nativePins.get(pinKey(p))??[];
        const pin=possible.length===1 && globalCounts.get(id)===1?possible[0]:null;
        const spatial=byId.get(id)??[];
        const paired=pin && spatial.length===1 && spatial[0].type==="ComponentPad" && spatial[0].owner===pin.owner &&
            !sourceIds.has(id) && !sourceOwners.has(id) && pcbRouteTwinPad(p,pin.p);
        if (pin && !emittedPins.has(pin) && (paired || p.getState_ParentComponentPrimitiveId?.()===pin.owner))
            {emittedPins.add(pin);addPad(pin.p,pin.owner,paired);}
        else addPad(p,null);
    }
    for(const x of allPins) if(!emittedPins.has(x)) addPad(x.p,x.owner,false,globalCounts.has(x.p.getState_PrimitiveId()));
    // In a grouped POURED record the source key encodes the owner, while the
    // native Poured ID equals that owner's ID. Bind the complete fill before
    // removing an empty group or excluding a distant, independently seen fill.
    const grouped=[];
    for(const group of srcByKey.values())for(const r of group)if(r.groupHeader)grouped.push(r);
    if(grouped.length && typeof pcbGroupedFill==="function" && typeof eda.pcb_PrimitivePoured?.getAll==="function"){
        let listed=null;
        try{if(await sameTab())listed=await eda.pcb_PrimitivePoured.getAll();}catch{}
        if(!await sameTab())return null;
        if(Array.isArray(listed) && listed.length<=30000){
            const regions=new Map();
            const multiBudget={children:4096,tokens:500000};
            let complete=true;
            for(const p of listed){
                try{
                    const id=p.getState_PrimitiveId(),owner=p.getState_PourPrimitiveId();
                    if(!pcbRouteNamed(id)){complete=false;break;}
                    push(regions,id,p);
                    if(owner!=null && owner!==id)push(regions,owner,p);
                }catch{complete=false;break;}
            }
            for(const r of complete?grouped:[]){
                try{
                    const key=JSON.parse(r.id);
                    if(!Array.isArray(key) || key.length!==2 || key[0]!=="POURED" || !pcbRouteNamed(key[1]))continue;
                    const owner=key[1],defs=sourceFor(owner,"Pour"),native=regions.get(owner)??[],sums=summaryFor(owner,"Poured");
                    if(defs.length!==1 || sourceFor(r.id,"Poured").length!==1 || native.length!==1 || sums.length>1)continue;
                    const d=defs[0].d,layer=d.layerId,net=d.netName??null;
                    if(!copperLayer(layer)||d.parentId||d.parentComponentId ||
                        sums.some(s=>s.layer!==layer || s.owner || s.net!=null && s.net!==net))continue;
                    let occupied=true,bounded=null;
                    if(Array.isArray(r.d.pourFill) && r.d.pourFill.length>1){
                        const parents=summaryFor(owner,"Pour");
                        if(!pcbIsCopper(layer) || !["SIGNAL","PLANE"].includes(byLayer.get(layer)?.type) ||
                            [d.parentId,d.parentComponentId].some(v=>v!=null && v!=="") ||
                            parents.length>1 || parents.some(s=>s.layer!==layer || s.owner || s.net!=null && s.net!==net))continue;
                        const multi=pcbRouteMultiFill(r,native[0],owner,layer,multiBudget);
                        if(!multi)continue;
                        bounded=multi.bbox;
                    }else{
                        const change={id:owner,layer},fill=pcbGroupedFill({header:r.groupHeader},change,r.d);
                        const checked=pcbFillState(native[0],change);
                        if(!checked?.grouped || !fill || !pcbDerivedAgrees(checked,fill))continue;
                        occupied=checked.fill_count>0;
                        if(occupied)bounded=pcbRoutePathEnvelope(checked.geometry.path,checked.geometry.width);
                    }
                    if(occupied){
                        const boxes=sums.map(s=>s.bbox).filter(Boolean);
                        obs.push({kind:"unknown",id:owner,type:"Poured",layer,net,
                            bbox:bounded?pcbRouteUnion([bounded,...boxes]):null});
                    }
                    usedSource.add(r);
                    for(const s of sums)used.add(s);
                }catch{/* Unresolved groups retain the ordinary conservative obstacle below. */}
            }
        }
    }
    for(const s of summary) if (!used.has(s) && s.type!=="Pour" && (copperLayer(s.layer)||!Number.isInteger(s.layer)||["Poured","Via"].includes(s.type)))
        obs.push({...s,kind:"unknown",layer:s.type==="Via"?12:s.layer});
    for(const group of srcByKey.values()) for(const r of group) {
        if (usedSource.has(r)||r.type==="Pour") continue; // A pour definition itself is not poured copper.
        if(r.groupHeader){
            // A mismatched group cannot borrow layer or bounds from fields
            // belonging to the separate, ungrouped record representation.
            obs.push({kind:"unknown",id:r.id,type:r.type,layer:null,net:null,bbox:null});
            continue;
        }
        let layer=r.d.layerId??(r.type==="Via"?12:null);
        if (r.type==="Poured") layer=sourceFor(r.d.targetId,"Pour")[0]?.d.layerId??null;
        if (Number.isInteger(layer) && !copperLayer(layer)) continue;
        if (r.type==="Attribute" && r.d.x===null && r.d.y===null && r.d.keyVisible===false && r.d.valueVisible===false) continue;
        const stroke=sourceStroke(r),sums=summaryFor(r.id,r.type);
        if (stroke) obs.push({...stroke,type:r.type,trusted:false});
        else {
            let bbox=pcbRouteUnion(sums.map(s=>s.bbox)),d=r.d;
            if (r.type==="Arc") {
                const chord=Math.hypot(d.endX-d.startX,d.endY-d.startY),sweep=Math.abs(d.angle);
                const reach=chord/2*Math.tan(sweep*Math.PI/720)+d.width/2;
                const sourceBox=sweep>0 && sweep<360 && Number.isFinite(d.width) && d.width>=0?
                    pcbRouteBox(d.startX,d.startY,d.endX,d.endY,reach):null;
                bbox=sourceBox?(bbox?pcbRouteUnion([bbox,sourceBox]):sourceBox):null;
            } else if (r.type==="Pad") {
                const sourceBox=pcbRoutePadEnvelope(d);
                bbox=sourceBox?(bbox?pcbRouteUnion([sourceBox,bbox]):sourceBox):null;
            } else if (Object.hasOwn(d,"path")) {
                const width=d.strokeWidth??d.width??0;
                const sourceBox=pcbRoutePathEnvelope(d.path,width);
                bbox=sourceBox?(bbox?pcbRouteUnion([sourceBox,bbox]):sourceBox):null;
            }
            obs.push({kind:"unknown",id:r.id,type:r.type,layer,net:d.netName??null,bbox});
        }
    }
    for(const s of aux) obs.push({...s,kind:"unknown"});
    if (obs.length>30000 || !await sameTab()) return null;
    const activePlanes=layers.filter(l=>l.type==="PLANE" && l.layerStatus!==0).map(l=>l.id);
    const incompleteOwners=strictForeign && (sourceOwners.size!==owners.size ||
        [...sourceOwners].some(([id,n])=>n!==1||!owners.has(id)));
    return {obs,signal,foreign_inventory_incomplete:incompleteOwners,outline_items:summary.filter(s=>s.layer===11),
        through:pcbThroughLayers(layers)&&!activePlanes.length,coverage:{active_plane_layers:activePlanes,
        native_summaries:summary.length,board_lines:lines.length,
        native_via_getters:vias.length,board_vias:vias.length,matched_component_vias:obs.filter(o=>o.kind==="via"&&o.trusted&&o.owner).length,
        board_pad_getters:pads.length,component_instances:parts.length,modeled_and_conservative_candidates:obs.length}};
  } catch {return null;}
};

// Slab intersection with an expanded box. A hit is conservative at rounded
// stroke corners. A miss excludes the whole stroke from this native envelope.
const pcbRouteNearEnvelope=(target,box,eps)=>{
    if (!box) return true;
    let low=0,high=1;
    const radius=target.width/2+eps;
    for (const [k,l,r] of [["x","l","r"],["y","b","t"]]) {
        const x=target.a[k],delta=target.b[k]-x,min=box[l]-radius,max=box[r]+radius;
        if (delta===0) {if(x<min || x>max) return false;continue;}
        let a=(min-x)/delta,b=(max-x)/delta;
        if (a>b) [a,b]=[b,a];
        low=Math.max(low,a);high=Math.min(high,b);if(low>high) return false;
    }
    return true;
};
const pcbRouteReview=(c,inventory,ignore=null)=>{
    const proposed=pcbRouteProposed(c),target=proposed&&{...proposed,trusted:true};
    const relations=[],candidates=[];let count=0,blockers=0;
    const add=(o,label,blocked)=>{
        if (relations.length<32) relations.push({id:o.id??null,type:o.type??null,layer:o.layer??null,net:o.net??null,
            component_id:o.owner??null,pad_number:o.number??null,...(o.kind==="unresolved_terminal"?{source_local_id:o.source_local_id}:{}),
            relation:label,blocks_preview:blocked});
        count++;if(blocked) blockers++;
    };
    if (!target?.bbox || (target.kind==="via"?!inventory.through:!inventory.signal(target.layer))) {
        add({},"required_copper_layer_unavailable",true);
    } else for (const o of inventory.obs) {
        if (o===ignore) continue;
        if (target.kind!=="via" && Number.isInteger(o.layer) && o.layer!==12 && o.layer!==target.layer) continue;
        const tol=128*Number.EPSILON*Math.max(1,...Object.values(target.bbox).map(Math.abs),
            ...Object.values(o.bbox??{}).map(Math.abs));
        const atPadGetter=o.kind==="pad" && (pcbEqual(target.a,o.center)||pcbEqual(target.b,o.center));
        if (!atPadGetter && (!pcbRouteOverlap(target.bbox,o.bbox,tol) || !pcbRouteNearEnvelope(target,o.bbox,tol))) continue;
        if (o.kind==="line" || o.kind==="via") {
            const relation=pcbRouteContact(target,o,tol);
            if (relation) {
                if (relation.relation==="coincident_existing_geometry" && !o.owner && pcbRouteNamed(o.id)) candidates.push(o.id);
                add(o,relation.relation,relation.blocked);
            }
        } else if (o.kind==="pad") {
            const same=o.trusted && o.net===target.net && atPadGetter && o.verified_center;
            const ring=same && target.kind==="via";
            if(ring&&!(Number.isFinite(o.confirmed_copper_span)&&
                Math.min(target.width,o.confirmed_copper_span)>target.hole+2*tol))
                add(o,"via_pad_annulus_contact_unproven",true);
            else add(o,same?(ring?"same_net_via_at_solid_pad_center":"same_net_solid_pad_center"):
                !o.trusted?"unverified_pad_in_envelope":o.net!==target.net?"other_net_pad_in_envelope":
                "pad_copper_contact_unproven",!same);
        } else if(o.source_or_native_conflict)add(o,"source_or_native_conflict",true);
        else if(o.kind==="unresolved_terminal")add(o,o.bbox?"unverified_terminal_in_envelope":"terminal_location_unverified",true);
        else add(o,"unmodeled_primitive_in_envelope",true);
    }
    return {blocked:blockers!==0,blockers,relation_count:count,relations,relations_omitted:count-relations.length,
        matching_ids:[...new Set(candidates)].slice(0,8)};
};
