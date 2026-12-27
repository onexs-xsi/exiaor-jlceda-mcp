// Native two-dimensional instance envelopes and centerline margins. These
// observations do not establish courtyard, board thickness or 3D interference.
const pcbPlacementBox=(l,b,r,t)=>[l,b,r,t].every(Number.isFinite) && l<r && b<t?
    {min_x:l,min_y:b,max_x:r,max_y:t}:null;
const pcbPlacementNativeBox=b=>b?pcbPlacementBox(b.minX,b.minY,b.maxX,b.maxY):null;
const pcbPlacementSummaryBox=b=>b && [b.left,b.right,b.bottom,b.top].every(Number.isFinite)?pcbPlacementBox(Math.min(b.left,b.right),Math.min(b.top,b.bottom),
    Math.max(b.left,b.right),Math.max(b.top,b.bottom)):null;
const pcbPlacementProjection=(box,current,change)=>{
    if (!box || !current?.at || !Number.isFinite(current.rotation)) return {box:null,basis:"unavailable",exact:false};
    if ((change.rotation-current.rotation)%360===0) {
        const dx=change.at.x-current.at.x,dy=change.at.y-current.at.y;
        const projected=pcbPlacementBox(box.min_x+dx,box.min_y+dy,box.max_x+dx,box.max_y+dy);
        return {box:projected,basis:!dx&&!dy?"observed_native_box":"translated_native_box",exact:!!projected};
    }
    // Keep a conservative reference envelope for review even at right angles.
    // The host can preserve text orientation while rotating a footprint.
    const radius=Math.max(...[box.min_x,box.max_x].flatMap(x=>[box.min_y,box.max_y].map(y=>Math.hypot(x-current.at.x,y-current.at.y))));
    return {box:pcbPlacementBox(change.at.x-radius,change.at.y-radius,change.at.x+radius,change.at.y+radius),
        basis:"rotation_envelope_unverified",exact:false};
};
const pcbPlacementGap=(a,b)=>{
    const ox=Math.min(a.max_x,b.max_x)-Math.max(a.min_x,b.min_x),oy=Math.min(a.max_y,b.max_y)-Math.max(a.min_y,b.min_y);
    const gap=Math.hypot(Math.max(0,-ox),Math.max(0,-oy));
    return {gap_mil:gap,relation:ox>0&&oy>0?"overlap":gap===0?"touch":"separated",overlap_x_mil:Math.max(0,ox),overlap_y_mil:Math.max(0,oy)};
};
const pcbPlacementRegionCheck=(box,zones)=>{
    let minimum=null,intersections=0;
    if(!box)return {count:zones.length,result:"unverified",minimum_gap_mil:null,intersections:0};
    for(const z of zones){
        const r=pcbPlacementBox(z.min?.x,z.min?.y,z.max?.x,z.max?.y);
        if(!r)return {count:zones.length,result:"unverified",minimum_gap_mil:null,intersections:0};
        const gap=pcbPlacementGap(box,r).gap_mil;
        if(!Number.isFinite(gap))return {count:zones.length,result:"unverified",minimum_gap_mil:null,intersections:0};
        const eps=128*Number.EPSILON*Math.max(1,...Object.values(box).map(Math.abs),...Object.values(r).map(Math.abs));
        if(gap===0)intersections++;
        else if(gap<=eps)return {count:zones.length,result:"unverified",minimum_gap_mil:null,intersections};
        minimum=minimum===null?gap:Math.min(minimum,gap);
    }
    return {count:zones.length,result:intersections?"violated":"outside_all",minimum_gap_mil:minimum,intersections};
};
const pcbSingleOutline = async (source,decode,matches,diagnostic=null)=>{
    const reject=detail=>{
        if(diagnostic) diagnostic.detail=detail;
        return null;
    };
    try {
        let row=null,issue=null;
        const complete=pcbVisitRecords(source,r=>{
            const d=r.body();
            if (d?.layerId!==11) return true;
            if (r.header.type==="LAYER"||r.header.type==="ACTIVE_LAYER") return true;
            // Metadata alone does not establish an edge. A second record, even
            // of identical geometry, is not a verified single contour.
            if (r.header.type!=="POLY" || d.polyType!=="NORMAL"){
                issue="outline_unsupported";
                return false;
            }
            if (row || (d.netName!==null && d.netName!=="") || d.parentId || d.parentComponentId){
                issue="outline_structure_unverified";
                return false;
            }
            const shape=decode(d.path);
            if (!shape || !pcbRouteNamed(r.header.id) || !Number.isFinite(d.width) || d.width<0){
                issue=diagnostic?.detail??"outline_structure_unverified";
                return false;
            }
            row={id:r.header.id,...shape,width:d.width};return true;
        },true);
        if(!complete) return reject(issue??"outline_read_failed");
        if(!row && !diagnostic)return null;
        if(!await sameTab())return reject("outline_read_failed");
        const [lines,arcs,polys]=await Promise.all([eda.pcb_PrimitiveLine.getAll(undefined,11),
            eda.pcb_PrimitiveArc.getAll(undefined,11),eda.pcb_PrimitivePolyline.getAll()]);
        if (![lines,arcs,polys].every(Array.isArray)) return reject("outline_read_failed");
        const onEdge=p=>{
            const layer=p.getState_Layer();
            if(!row && !Number.isInteger(layer))throw Error();
            return layer===11;
        };
        if ([...lines,...arcs].some(onEdge)) return reject("outline_source_mismatch");
        const target=polys.filter(onEdge);
        if(!await sameTab())return reject("outline_read_failed");
        if(!row && !target.length) return reject("outline_missing");
        if (!row || target.length!==1) return reject("outline_source_mismatch");
        const p=target[0];
        return p.getState_PrimitiveId()===row.id && p.getState_PrimitiveType()==="Polyline" &&
            (p.getState_Net()??"")==="" && p.getState_LineWidth()===row.width &&
            await matches(p,p.getState_Polygon().getSource(),row)?row:reject("outline_source_mismatch");
    } catch {return reject("outline_read_failed");}
};
const pcbPlacementOutline=source=>pcbSingleOutline(source,path=>{
    const rect=pcbExplicitRect(path);return rect?{rect}:null;
},(p,path,row)=>pcbReadRect(p,"outline_polyline",path,row.rect));

const pcbPlacementScene=async(source,changes,seen)=>{
    const subjects=new Map(changes.map((c,i)=>[c.id,i])),parts=new Map();
    const sourceIndex=pcbPoseIndex(source),outline=await pcbPlacementOutline(source);
    let complete=false,reason="native_component_inventory_unavailable";
    try {
        if (!sourceIndex || !await sameTab()) throw Error();
        const list=await eda.pcb_PrimitiveComponent.getAll();
        if (!Array.isArray(list)||list.length>4000 || list.length*changes.length>160000) throw Error();
        for(const p of list) {
            const s=pcbSnapshot("component",p);
            if (!s || !pcbRouteNamed(s.id) || parts.has(s.id)) throw Error();
            const raw=sourceIndex.parts.get(s.id),d=raw?.[0];
            const sourcePose=raw?.length===1 && d?.layerId===s.layer && pcbSourcePoseAt(d,s.at) &&
                Number.isFinite(d.angle) && (d.angle-s.rotation)%360===0;
            parts.set(s.id,{s,pose_agrees:!!sourcePose,box:null});
        }
        complete=parts.size===sourceIndex.parts.size && [...sourceIndex.parts].every(([id,rows])=>rows.length===1 && parts.has(id));
        reason=complete?null:"source_and_native_component_inventory_disagree";
        const found=new Set(),cursors=new Set();let cursor,total;
        do {
            if (!await sameTab()) throw Error();
            const batch=await eda.pcb_Primitive.findPrimitives({types:["Component"],limit:200,...(cursor?{cursor}:{})});
            if (!Array.isArray(batch?.items)||batch.items.length>200 || typeof batch.hasMore!=="boolean") throw Error();
            if (batch.total!=null && (!Number.isSafeInteger(batch.total)||batch.total<0 || batch.total>4000 ||
                total!=null && total!==batch.total)) throw Error();
            if (batch.total!=null) total=batch.total;
            for(const item of batch.items) {
                const part=parts.get(item?.primitiveId);
                if (!part || item.type!=="Component" || part.s.layer!==item.layerId || found.has(item.primitiveId)) throw Error();
                found.add(item.primitiveId);part.box=pcbPlacementSummaryBox(item.bbox);
            }
            cursor=batch.hasMore?batch.nextCursor:null;
            if (batch.hasMore && (!pcbRouteNamed(cursor)||cursors.has(cursor)||!batch.items.length)) throw Error();
            if (cursor) cursors.add(cursor);
        } while(cursor);
        if(found.size!==parts.size || total!=null && total!==found.size) throw Error();
    } catch {complete=false;reason="native_component_envelopes_incomplete";}
    for(const [id,i] of subjects) {
        let box=null;
        try {if(await sameTab()) box=pcbPlacementNativeBox(await eda.pcb_Primitive.getPrimitivesBBox([id]));} catch {}
        const previous=parts.get(id);
        const s=seen[i],same=!previous || pcbEqual(s,previous.s);
        const sourceOwned=sourceIndex?.parts.get(id)?.length===1;
        const consistent=(!previous?.box||pcbEqual(previous.box,box)) && same && !!s && sourceOwned;
        parts.set(id,{s,pose_agrees:!!consistent,box:consistent?box:null});
    }
    return {parts,outline,complete,reason,subjects};
};

const pcbPlacementAssess=async(source,changes,seen)=>{
    const scene=await pcbPlacementScene(source,changes,seen);
    const target=new Map();
    for(const [id,i] of scene.subjects) target.set(id,pcbPlacementProjection(scene.parts.get(id)?.box,seen[i],changes[i]));
    return changes.map((change,i)=>{
        const limits=change.placement_limits??{},limit=limits.min_component_gap_mil??null,edgeLimit=limits.min_outline_gap_mil??null;
        const goal=target.get(change.id),current=scene.parts.get(change.id)?.box??null;
        const phases=[];
        for(const final of [false,true]) {
            let unknown=0,overlaps=0,touches=0,below=0,onBand=0,minimum=null,compared=0;
            const nearby=[];
            for(const [id,other] of scene.parts) {
                if(id===change.id) continue;
                const j=scene.subjects.get(id),after=j!=null && (final || j<i);
                const peer=after?target.get(id):{box:other.box,exact:other.pose_agrees && !!other.box,basis:"observed_native_box"};
                if (!peer?.box || !goal?.box) {unknown++;continue;}
                const values=pcbPlacementGap(goal.box,peer.box);
                const exact=goal.exact && peer.exact && Number.isFinite(values.gap_mil);
                const eps=128*Number.EPSILON*Math.max(1,...Object.values(goal.box).map(Math.abs),...Object.values(peer.box).map(Math.abs));
                if (!exact) unknown++;
                else {
                    compared++;minimum=minimum===null?values.gap_mil:Math.min(minimum,values.gap_mil);
                    if(values.relation==="overlap") overlaps++;
                    if(values.relation==="touch") touches++;
                    if(limit!=null && (values.relation==="overlap" || values.gap_mil<limit)) below++;
                    if(limit!=null && values.gap_mil>limit && values.gap_mil-limit<=eps) onBand++;
                }
                nearby.push({id,designator:other.s?.designator??null,layer:other.s?.layer??null,
                    side_relation:other.s?.layer===seen[i]?.layer?"same":"opposite_or_unknown",
                    role:j==null?"unselected":after?"selected_target_position":"selected_current_position",
                    peer_basis:peer.basis,nominal_bounds_known:!!exact,...values});
            }
            nearby.sort((a,b)=>a.gap_mil-b.gap_mil || (a.relation==="overlap"?0:1)-(b.relation==="overlap"?0:1) ||
                (a.id<b.id?-1:a.id>b.id?1:0));
            const result=limit===null?"advisory":below?"violated":
                !goal?.exact || !scene.complete || unknown || onBand?"unverified":"within_requested_box_limit";
            phases.push({phase:final?"final":"at_requested_step",result,strict_limit_mil:limit,minimum_known_gap_mil:minimum,
                compared,unverified:unknown,overlaps,touches,nearest:nearby.slice(0,6),other_rows_omitted:Math.max(0,nearby.length-6)});
        }
        let margin=null,status=edgeLimit===null?"advisory":"unverified",sides=null;
        if (goal?.box && scene.outline) {
            const b=goal.box,{min,max}=scene.outline.rect;
            sides={left:b.min_x-min.x,right:max.x-b.max_x,bottom:b.min_y-min.y,top:max.y-b.max_y};
            margin=Math.min(...Object.values(sides));
            if (!Number.isFinite(margin)) {margin=null;sides=null;}
            if(edgeLimit!==null && goal.exact && margin!==null){
                const eps=128*Number.EPSILON*Math.max(1,...Object.values(b).map(Math.abs),...Object.values(min).map(Math.abs),...Object.values(max).map(Math.abs));
                status=margin<edgeLimit?"violated":margin>edgeLimit && margin-edgeLimit<=eps?"unverified":"within_requested_box_limit";
            }
        }
        const restrictions={};
        if(limits.forbidden_rects?.length)
            restrictions.forbidden_rects=pcbPlacementRegionCheck(goal?.exact?goal.box:null,limits.forbidden_rects);
        if(limits.fixed_components?.length){
            let matched=0;
            for(const f of limits.fixed_components){
                const p=scene.parts.get(f.id),s=p?.s;
                if(!scene.subjects.has(f.id) && p?.pose_agrees && s?.id===f.id && pcbEqual(s.at,f.at) &&
                    s.layer===f.layer && (s.rotation-f.rotation)%360===0)matched++;
            }
            restrictions.fixed_components={count:limits.fixed_components.length,matched,
                result:scene.complete && matched===limits.fixed_components.length?"fixed_poses_agree":"unverified"};
        }
        return {current_bbox_mil:current,target_bbox_mil:goal?.box??null,target_basis:goal?.basis??"unavailable",
            inventory_complete:scene.complete,inventory_issue:scene.reason,phases,
            outline:{id:scene.outline?.id??null,strict_limit_mil:edgeLimit,result:status,signed_margin_mil:margin,sides_mil:sides,
                basis:scene.outline?"single_rectangle_centerline":"outline_unverified"},
            ...restrictions,blocks_preview:phases.some(p=>p.result==="unverified" || p.result==="violated") ||
                status==="unverified" || status==="violated" || !!(restrictions.forbidden_rects &&
                    restrictions.forbidden_rects.result!=="outside_all") ||
                !!(restrictions.fixed_components && restrictions.fixed_components.result!=="fixed_poses_agree")};
    });
};
