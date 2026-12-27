// Optional route limits. The board edge is the outline centerline. Work on an
// exact integer grid for membership, intersections and the clearance decision.
const pcbRouteGrid=v=>{
    if (!Number.isFinite(v)||Math.abs(v)>1e9) return null;
    const n=Math.round(v*1000);
    return n/1000===v?BigInt(n):null;
};
const pcbRouteGridPoint=p=>{
    const x=pcbRouteGrid(p?.x),y=pcbRouteGrid(p?.y);
    return x===null||y===null?null:{x,y};
};
const pcbRouteTurn=(a,b,p)=>(b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const pcbRouteBetween=(x,a,b)=>a<=x&&x<=b || b<=x&&x<=a;
const pcbRouteOn=(a,b,p)=>pcbRouteTurn(a,b,p)===0n && pcbRouteBetween(p.x,a.x,b.x) && pcbRouteBetween(p.y,a.y,b.y);
const pcbRouteIntersect=(a,b,c,d)=>{
    const ab1=pcbRouteTurn(a,b,c),ab2=pcbRouteTurn(a,b,d),cd1=pcbRouteTurn(c,d,a),cd2=pcbRouteTurn(c,d,b);
    return (ab1<0n&&ab2>0n || ab1>0n&&ab2<0n) && (cd1<0n&&cd2>0n || cd1>0n&&cd2<0n) ||
        ab1===0n&&pcbRouteOn(a,b,c) || ab2===0n&&pcbRouteOn(a,b,d) ||
        cd1===0n&&pcbRouteOn(c,d,a) || cd2===0n&&pcbRouteOn(c,d,b);
};
const pcbRouteOutlineShape=raw=>{
    const p=Array.isArray(raw)&&raw.length===1&&Array.isArray(raw[0])?raw[0]:raw;
    if(!Array.isArray(p)||p[2]!=="L"||p.length>387) return null;
    const vertices=[];
    for(let i=0;i<p.length;){
        if(i>0&&p[i]==="L") i++;
        const v={x:p[i++],y:p[i++]};
        if(!pcbRouteGridPoint(v)) return null;
        vertices.push(v);
    }
    if(!pcbEqual(vertices.pop(),vertices[0])||vertices.length<3||vertices.length>128) return null;
    const grid=vertices.map(pcbRouteGridPoint),n=grid.length;
    for(let i=0;i<n;i++){
        const a=grid[i],b=grid[(i+1)%n];
        if(pcbRouteTurn(grid[(i+n-1)%n],a,b)===0n) return null;
        for(let j=i+2;j<n;j++){
            if((j+1)%n!==i && pcbRouteIntersect(a,b,grid[j],grid[(j+1)%n])) return null;
        }
    }
    return {vertices,grid,rect:pcbExplicitRect(p)};
};
const pcbRouteOutline=async(source,inventory,diagnostic=null)=>{
    const decode=path=>{
        const shape=pcbRouteOutlineShape(path);
        if(!shape && diagnostic && Array.isArray(path)){
            const tokens=path.length===1 && Array.isArray(path[0])?path[0]:path;
            if(tokens.some(t=>Array.isArray(t) || typeof t==="string" && t!=="L"))
                diagnostic.detail="outline_unsupported";
        }
        return shape;
    };
    const row=await pcbSingleOutline(source,decode,(p,path,r)=>
        pcbPolygonMatches(path,r.vertices) || !!r.rect&&pcbReadRect(p,"outline_polyline",path,r.rect),diagnostic);
    if(!row) {
        if(diagnostic?.detail==="outline_missing" && inventory.outline_items.length)
            diagnostic.detail="outline_source_mismatch";
        return null;
    }
    if(inventory.outline_items.some(s=>s.id!==row.id || s.type!=="Polyline" || s.owner)){
        if(diagnostic)diagnostic.detail="outline_source_mismatch";
        return null;
    }
    return row;
};
const pcbRouteInside=(p,grid)=>{
    let winding=0;
    for(let i=0;i<grid.length;i++){
        const a=grid[i],b=grid[(i+1)%grid.length];
        if(pcbRouteOn(a,b,p)) return false;
        const side=pcbRouteTurn(a,b,p);
        if(a.y<=p.y && b.y>p.y && side>0n) winding++;
        if(a.y>p.y && b.y<=p.y && side<0n) winding--;
    }
    return winding!==0;
};
// Squared point-to-segment distance as a rational number in grid units.
const pcbRouteSquared=(p,a,b)=>{
    const dx=b.x-a.x,dy=b.y-a.y,x=p.x-a.x,y=p.y-a.y;
    const len=dx*dx+dy*dy, dot=x*dx+y*dy;
    if(dot<=0n || len===0n) return [x*x+y*y,1n];
    if(dot>=len) return [(p.x-b.x)**2n+(p.y-b.y)**2n,1n];
    return [(dx*y-dy*x)**2n,len];
};
// Exact squared centerline separation, including a zero-length drill center.
const pcbRouteSeparation=(a,b,u,v)=>{
    if(pcbRouteIntersect(a,b,u,v))return [0n,1n];
    return [pcbRouteSquared(a,u,v),pcbRouteSquared(b,u,v),pcbRouteSquared(u,a,b),pcbRouteSquared(v,a,b)]
        .reduce((p,q)=>p[0]*q[1]<=q[0]*p[1]?p:q);
};
const pcbRouteEdgeCheck=(c,outline,gap)=>{
    const stroke=pcbRouteProposed(c),a=pcbRouteGridPoint(stroke?.a),b=pcbRouteGridPoint(stroke?.b);
    const width=pcbRouteGrid(stroke?.width),clearance=pcbRouteGrid(gap);
    const evidence={requested_gap_mil:gap,outline_id:outline?.id??null,vertex_count:outline?.vertices.length??0,
        basis:"copper_outer_edge_to_single_outline_centerline",nominal_gap_mil:null};
    if(!outline||!a||!b||width===null||clearance===null||width<=0n||clearance<0n)
        return {...evidence,state:"unverified",reason:!outline?"single_outline_unverified":"outside_supported_grid"};
    const grid=outline.grid;
    if(!pcbRouteInside(a,grid)||!pcbRouteInside(b,grid)) return {...evidence,state:"blocked",reason:"center_outside_or_on_outline"};
    let best=null;
    for(let i=0;i<grid.length;i++){
        const u=grid[i],v=grid[(i+1)%grid.length];
        if(pcbRouteIntersect(a,b,u,v)) return {...evidence,state:"blocked",reason:"centerline_touches_or_crosses_outline"};
        for(const d of [pcbRouteSquared(a,u,v),pcbRouteSquared(b,u,v),pcbRouteSquared(u,a,b),pcbRouteSquared(v,a,b)]){
            if(!best || d[0]*best[1]<best[0]*d[1]) best=d;
        }
    }
    const ok=4n*best[0]>=(width+2n*clearance)**2n*best[1];
    return {...evidence,nominal_gap_mil:Math.sqrt(Number(best[0])/Number(best[1]))/1000-stroke.width/2,
        state:ok?"met":"blocked",reason:ok?null:"copper_edge_below_requested_gap"};
};
const pcbRouteAnchorCheck=(a,inventory,net)=>{
    const owner=a.component_id??null;
    const hits=inventory.obs.filter(p=>p.kind==="pad"&&p.id===a.pad_id&&(p.owner??null)===owner);
    const p=hits.length===1?hits[0]:null;
    const reason=!p?(hits.length?"ambiguous_pad_id_for_owner":"pad_not_found_for_owner"):
        !p.trusted||!p.verified_center?"pad_center_or_membership_unverified":
        p.net!==net?"net_mismatch":!inventory.signal(a.layer)?"endpoint_layer_unverified":p.layer!==a.layer?"layer_mismatch":
        !pcbEqual(p.center,a.at)?"coordinate_mismatch":null;
    const state=reason===null?"met":["net_mismatch","coordinate_mismatch","layer_mismatch"].includes(reason)?"blocked":"unverified";
    return {pad_id:a.pad_id,component_id:owner,requested_at:a.at,requested_layer:a.layer,requested_net:net,
        observed_at:p?.center??null,observed_layer:p?.layer??null,observed_net:p?.net??null,pad_number:p?.number??null,
        source_local_id:p?.source_local_id??null,candidate_count:hits.length,state,reason};
};
// Bound the requested copper edge against the current observation. Envelopes
// can exclude a candidate, but their intersection cannot prove a pad or a
// curved/filled primitive's actual copper edge. Never measure that box as copper.
const pcbParallelStripClear=(o,target,a,b,w,g)=>{
    const strip=o.parallel_strip;
    if(!strip||!o.trusted||o.kind!=="line"||target.kind!=="line"||!a||!b||w===null||g===null||
        a[strip.axis]!==b[strip.axis])return false;
    const center=pcbRouteGrid(o.a[strip.axis]),width=pcbRouteGrid(o.width);
    if(center===null||width===null)return false;
    const t=a[strip.axis],sign=t>=center?1n:-1n;
    // Doubled units also represent half-grid copper edges. Both independent
    // bounds must meet the threshold, without a floating-point allowance.
    const edge=pcbRouteGrid(2*(sign>0n?strip.high:strip.low));
    if(edge===null)return false;
    const metal=2n*sign*(t-center)-width-w,box=sign*(2n*t-edge)-w;
    return metal>0n&&box>0n&&metal>=2n*g&&box>=2n*g;
};
const pcbForeignCopper=(c,inventory,gap)=>{
    const target=pcbRouteProposed(c),examples=[];
    let modeled_pairs=0,envelope_exclusions=0,below_minimum=0,unverified_candidates=0;
    const issue=(o,reason,distance=null)=>{
        if(reason==="foreign_copper_below_minimum")below_minimum++;else unverified_candidates++;
        if(examples.length<8)examples.push({id:typeof o?.id==="string"?o.id:null,type:typeof o?.type==="string"?o.type:null,
            layer:Number.isInteger(o?.layer)?o.layer:null,net:typeof o?.net==="string"?o.net:null,
            reason,nominal_gap_mil:distance});
    };
    const layerOK=target?.bbox && (target.kind==="via"?inventory.through:inventory.signal(target.layer));
    if(!layerOK)issue(null,"layer_span_unverified");
    else {
        if(inventory.foreign_inventory_incomplete)issue(null,"unverified_net_or_source");
        const a=pcbRouteGridPoint(target.a),b=pcbRouteGridPoint(target.b),w=pcbRouteGrid(target.width),g=pcbRouteGrid(gap);
        for(const o of inventory.obs){
            if(target.kind!=="via"&&Number.isInteger(o.layer)&&o.layer!==12&&target.layer!==o.layer)continue;
            if(o.trusted===true && o.net===target.net)continue;
            const box=o.clearance_bbox??o.bbox;
            const eps=128*Number.EPSILON*Math.max(1,gap,...Object.values(target.bbox).map(Math.abs),...Object.values(box??{}).map(Math.abs));
            if(!pcbRouteOverlap(target.bbox,box,gap+eps)||!pcbRouteNearEnvelope(target,box,gap+eps)){
                envelope_exclusions++;
                continue;
            }
            if(!Number.isInteger(o.layer)){
                issue(o,"layer_span_unverified");
                continue;
            }
            if(o.kind!=="line" && o.kind!=="via"){
                issue(o,"possible_copper_in_envelope");
                continue;
            }
            if(!o.clearance_geometry_verified&&pcbRouteNamed(o.net)&&pcbParallelStripClear(o,target,a,b,w,g)){
                envelope_exclusions++;
                continue;
            }
            if(!o.trusted || !o.clearance_geometry_verified || !pcbRouteNamed(o.net)){
                issue(o,"unverified_net_or_source");
                continue;
            }
            if(o.kind==="via"&&o.owner && target.kind==="line" && ![1,2].includes(target.layer)){
                issue(o,"layer_span_unverified");
                continue;
            }
            const u=pcbRouteGridPoint(o.a),v=pcbRouteGridPoint(o.b),ow=pcbRouteGrid(o.width);
            if(!a||!b||!u||!v||w===null||ow===null||g===null){
                issue(o,"unsupported_geometry_or_grid");
                continue;
            }
            modeled_pairs++;
            const [num,den]=pcbRouteSeparation(a,b,u,v),diameters=w+ow;
            if(4n*num>=(diameters+2n*g)**2n*den)continue;
            // Where outer disks overlap, a drill can exclude all of the modeled
            // overlap. The ordinary contact guard remains independently active.
            if((target.kind==="via"||o.kind==="via") && 4n*num<diameters**2n*den){
                issue(o,"possible_copper_in_envelope");
                continue;
            }
            const nominal=Math.max(0,Math.sqrt(Number(num)/Number(den))/1000-(target.width+o.width)/2);
            issue(o,"foreign_copper_below_minimum",nominal);
        }
    }
    const state=below_minimum?"blocked":unverified_candidates?"unverified":"met";
    return {requested_gap_mil:gap,basis:"current_copper_outer_envelopes",state,
        reason:below_minimum?"foreign_copper_below_minimum":unverified_candidates?"foreign_copper_gap_unverified":null,
        modeled_pairs,envelope_exclusions,below_minimum,unverified_candidates,examples,
        examples_omitted:below_minimum+unverified_candidates-examples.length};
};
const pcbCheckRouteConstraints=(c,inventory,outline,outlineDiagnostic)=>{
    const q=c.route_constraints;
    if(!q) return null;
    const result={requested:q};
    if(q.start_pad) result.start_pad=pcbRouteAnchorCheck(q.start_pad,inventory,c.net);
    if(q.end_pad) result.end_pad=pcbRouteAnchorCheck(q.end_pad,inventory,c.net);
    if(q.min_outline_gap_mil!=null){
        result.outline=pcbRouteEdgeCheck(c,outline,q.min_outline_gap_mil);
        if(result.outline.reason==="single_outline_unverified" && outlineDiagnostic?.detail)
            result.outline.detail=outlineDiagnostic.detail;
    }
    if(q.min_foreign_copper_gap_mil!=null)result.foreign_copper=pcbForeignCopper(c,inventory,q.min_foreign_copper_gap_mil);
    result.met=[result.start_pad,result.end_pad,result.outline,result.foreign_copper].filter(Boolean).every(r=>r.state==="met");
    return result;
};
