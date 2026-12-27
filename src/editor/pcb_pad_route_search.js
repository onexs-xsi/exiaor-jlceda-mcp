// Read-only, finite orthogonal search. Every applicable observation remains in
// collision checks even when only some envelopes contribute candidate coordinates.
// Prefix sums mark every grid edge (or every possible drill center) that
// touches an envelope, without testing each candidate against every primitive.
const pcbPadLanding=(o,q,start,end,layer)=>{
    if(!o.trusted||o.net!==q.net)return null;
    const terminals=[];
    if(layer===q.layer)terminals.push([start,q.start_pad]);
    if(layer===(q.multilayer?.end_layer??q.layer))terminals.push([end,q.end_pad]);
    if(o.kind==="pad"){
        const hit=terminals.find(([at,p])=>o.verified_center&&o.owner===p.component_id&&o.id===p.pad_id&&pcbEqual(o.center,at));
        return hit?{at:hit[0],other:hit[0]}:null;
    }
    if(!["line","via"].includes(o.kind)||!o.a||!o.b)return null;
    const connected=terminals.map(([at])=>at).filter(at=>pcbEqual(at,o.a)||pcbEqual(at,o.b));
    // A single existing trace joining both pads should not trigger a parallel bypass.
    if(connected.length!==1)return null;
    if(o.clearance_bbox && ["l","r","b","t"].some(k=>!pcbRouteNumeric(o.bbox[k],o.clearance_bbox[k])))return null;
    const at=connected[0],other=pcbEqual(at,o.a)?o.b:o.a;
    return {at,other};
};
// Native straight copper only. A spatial-only observation, a conflicting
// source, an off-grid end or an unassigned net retains its entire envelope.
const pcbPadDiagonalRule=(o,net,diameter,gap)=>{
    if(o.kind!=="line" || o.type!=="Line" || !pcbRouteNamed(o.id) || o.owner ||
        !o.trusted || o.clearance_geometry_verified!==true || !o.clearance_bbox ||
        !pcbRouteNamed(o.net) || o.net===net || !Number.isInteger(o.layer) || !pcbIsCopper(o.layer) ||
        !o.a || !o.b || o.a.x===o.b.x || o.a.y===o.b.y)return null;
    const a=pcbRouteGridPoint(o.a),b=pcbRouteGridPoint(o.b),w=pcbRouteGrid(o.width),
        d=pcbRouteGrid(diameter),g=pcbRouteGrid(gap);
    if(!a || !b || w===null || w<=0n || d===null || d<=0n || g===null || g<0n)return null;
    return {a,b,threshold:(w+d+2n*g)**2n,allowEquality:g>0n};
};
const pcbPadMaskBudget=()=>({left:16000,limited:false});
const pcbPadGridMasks=(xs,ys,boxes,centers=false,budget=pcbPadMaskBudget())=>{
    const w=xs.length,h=ys.length,stride=w+1;
    const lower=(a,v,upper=false)=>{
        let lo=0,hi=a.length;
        while(lo<hi){const m=(lo+hi)>>1;if(upper?a[m]<=v:a[m]<v)lo=m+1;else hi=m;}
        return lo;
    };
    const make=()=>new Int32Array(stride*(h+1));
    const horizontal=make(),vertical=centers?null:make();
    const mark=(g,x1,y1,x2,y2,delta=1)=>{
        if(x1>x2||y1>y2)return;
        g[y1*stride+x1]+=delta;g[y1*stride+x2+1]-=delta;g[(y2+1)*stride+x1]-=delta;g[(y2+1)*stride+x2+1]+=delta;
    };
    const gridX=xs.map(pcbRouteGrid),gridY=ys.map(pcbRouteGrid);
    // Only visit grid edges/centers intersecting this one broad-phase box.
    // If it cannot fit, retain the whole rectangle using the prefix mask.
    const block=(g,x1,y1,x2,y2,dx,dy,rule)=>{
        if(x1>x2 || y1>y2)return;
        const work=(x2-x1+1)*(y2-y1+1);
        if(!rule || work>budget.left){
            if(rule)budget.limited=true;
            mark(g,x1,y1,x2,y2);
            return;
        }
        budget.left-=work;
        for(let y=y1;y<=y2;y++)for(let x=x1;x<=x2;x++){
            const a={x:gridX[x],y:gridY[y]},b={x:gridX[x+dx],y:gridY[y+dy]};
            if(a.x!==null && a.y!==null && b.x!==null && b.y!==null){
                const [num,den]=pcbRouteSeparation(a,b,rule.a,rule.b);
                const distance=4n*num,required=rule.threshold*den;
                if(distance>required || distance===required && rule.allowEquality)continue;
            }
            mark(g,x,y,x,y);
        }
    };
    for(const b of boxes){
        const lx=lower(xs,b.l),rx=lower(xs,b.r,true)-1,by=lower(ys,b.b),ty=lower(ys,b.t,true)-1;
        if(centers)block(horizontal,lx,by,rx,ty,0,0,b.diagonal);
        else{
            const x1=Math.max(0,lx-1),x2=Math.min(w-2,rx),y1=Math.max(0,by-1),y2=Math.min(h-2,ty);
            block(horizontal,x1,by,x2,ty,1,0,b.diagonal);
            block(vertical,lx,y1,rx,y2,0,1,b.diagonal);
            if(b.port){
                const {at,other}=b.port,ix=lower(xs,at.x),iy=lower(ys,at.y);
                if(xs[ix]!==at.x||ys[iy]!==at.y)continue;
                // Subtract only this object's mask along the terminal's row and
                // column. Never release the half-ray pointing along existing copper.
                // Intersecting masks belonging to other primitives stay counted.
                if(iy>=by&&iy<=ty){
                    if(other.y!==at.y||other.x>=at.x)mark(horizontal,x1,iy,Math.min(x2,ix-1),iy,-1);
                    if(other.y!==at.y||other.x<=at.x)mark(horizontal,Math.max(x1,ix),iy,x2,iy,-1);
                }
                if(ix>=lx&&ix<=rx){
                    if(other.x!==at.x||other.y>=at.y)mark(vertical,ix,y1,ix,Math.min(y2,iy-1),-1);
                    if(other.x!==at.x||other.y<=at.y)mark(vertical,ix,Math.max(y1,iy),ix,y2,-1);
                }
            }
        }
    }
    for(const g of vertical?[horizontal,vertical]:[horizontal])for(let j=0;j<h;j++)for(let i=0;i<w;i++){
        const k=j*stride+i;g[k]+=(i?g[k-1]:0)+(j?g[k-stride]:0)-(i&&j?g[k-stride-1]:0);
    }
    return {horizontal,vertical,stride};
};
const pcbPadPlanning=()=>({method:"bounded_orthogonal_envelopes", state:"planning_unverified", reason:null,
        rounds:0, states_examined:0, outline_edge_tests:0, obstacles:0, unknown_envelopes:0,
        round_limit:3,state_limit:6200,outline_edge_test_limit:320000,drc_run:false});
// Positive evidence only. Arc interiors, crossings, fills and vias do not add
// graph edges. Earlier synthetic reservations cannot witness existing copper.
const pcbPadExistingPath=(q,inv,outline,start,end)=>{
    if(!outline || !inv || inv.foreign_inventory_incomplete || !inv.signal(q.layer) ||
        q.multilayer && (q.multilayer.end_layer!==q.layer || !q.multilayer.signal_layers.every(inv.signal)) ||
        !pcbRouteNamed(outline.id) || ![start.at,end.at].every(pcbRouteGridPoint) || pcbEqual(start.at,end.at) ||
        [q.width_mil,q.min_outline_gap_mil,q.min_foreign_copper_gap_mil,
            ...(q.multilayer?[q.multilayer.via_diameter_mil,q.multilayer.via_hole_diameter_mil]:[])]
            .some(v=>pcbRouteGrid(v)===null))return null;
    const encoder=new TextEncoder();
    const exactId=s=>pcbRouteNamed(s) && s.length<=512 && !/[\x00-\x1f\x7f-\x9f]/.test(s) && encoder.encode(s).length<=512;
    if(!exactId(outline.id))return null;
    const counts=new Map();
    for(const o of inv.obs)if(typeof o.id==="string")counts.set(o.id,(counts.get(o.id)??0)+1);
    for(const p of [start,end]){
        if(counts.get(p.pad_id)!==1 || !exactId(p.number) ||
            pcbRouteAnchorCheck({...p,layer:q.layer},inv,q.net).state!=="met")return null;
    }
    const key=p=>JSON.stringify([p.x,p.y]),graph=new Map();
    const link=(from,to,id,width)=>{
        const k=key(from);
        if(!graph.has(k))graph.set(k,[]);
        graph.get(k).push({from,to,id,width});
    };
    let edges=0;
    const reservedIds=new Set([outline.id,start.component_id,start.pad_id,end.component_id,end.pad_id]);
    for(const o of inv.obs){
        if(o.kind!=="line" || o.type!=="Line" || o.layer!==q.layer || o.net!==q.net || o.owner ||
            !o.trusted || !o.clearance_geometry_verified || !o.spatial_geometry_verified || !o.bbox ||
            !exactId(o.id) || counts.get(o.id)!==1 || reservedIds.has(o.id) ||
            !pcbRouteGridPoint(o.a) || !pcbRouteGridPoint(o.b) || pcbEqual(o.a,o.b) ||
            !(pcbRouteGrid(o.width)>0n))continue;
        if(++edges>8192)return null;
        link(o.a,o.b,o.id,o.width);link(o.b,o.a,o.id,o.width);
    }
    const first=key(start.at),last=key(end.at);
    if(!graph.has(first) || !graph.has(last))return null;
    // Choose the same witness when the user exchanges the two pads, even
    // with equal-length branches or a different native enumeration order.
    const reverse=first>last,origin=reverse?last:first,goal=reverse?first:last;
    const queue=[origin],parents=new Map([[origin,{depth:0}]]);
    for(let i=0;i<queue.length && !parents.has(goal);i++){
        const current=queue[i],depth=parents.get(current).depth;
        if(depth===64)continue;
        for(const edge of graph.get(current).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)){
            const next=key(edge.to);
            if(parents.has(next))continue;
            if(parents.size>=4096)return null;
            parents.set(next,{parent:current,edge,depth:depth+1});
            queue.push(next);
            if(next===goal)break;
        }
    }
    if(!parents.has(goal))return null;
    const path=[];
    for(let k=goal;k!==origin;){
        const {parent,edge}=parents.get(k);
        path.push(edge);k=parent;
    }
    if(!reverse)path.reverse();
    const planning=q.multilayer?pcbLayerPlanning():pcbPadPlanning();
    const vertices=[start.at],segment_ids=[];
    for(const e of path){
        const to=reverse?e.from:e.to;
        const c={kind:"add_track",net:q.net,layer:q.layer,start:vertices.at(-1),end:to,line_width:e.width};
        if(pcbRouteEdgeCheck(c,outline,0).state!=="met")return null;
        planning.outline_edge_tests+=outline.vertices.length;
        segment_ids.push(e.id);vertices.push(to);
    }
    planning.state="existing_path_observed";
    return {planning,points:null,...(q.multilayer?{vertices:null}:{}),existing_path:{
        net:q.net,layer:q.layer,outline_id:outline.id,start_pad:start,end_pad:end,segment_count:path.length,
        segment_ids,vertices,clearance_verified:false,electrical_verified:false}};
};
const pcbPadSearch = (q, inventory, outline, start, end) => {
    const planning = pcbPadPlanning();
    const stop = (state,reason) => ({planning:{...planning,state,reason},points:null});
    if (!inventory || inventory.foreign_inventory_incomplete || !inventory.signal(q.layer))
        return stop("planning_unverified","inventory_or_layer_unverified");
    if (!outline) return stop("planning_unverified","single_outline_unverified");
    if (![start,end].every(pcbRouteGridPoint) || [q.width_mil,q.min_foreign_copper_gap_mil,q.min_outline_gap_mil]
        .some(v=>pcbRouteGrid(v)===null)) return stop("planning_unverified","unsupported_coordinate_grid");
    if (pcbEqual(start,end)) return stop("no_candidate","coincident_endpoints");
    const change=(a,b)=>({kind:"add_track",start:a,end:b,layer:q.layer,net:q.net,line_width:q.width_mil});
    const radius=q.width_mil/2, envelope=[];
    for (const o of inventory.obs) {
        if (Number.isInteger(o.layer) && o.layer!==12 && o.layer!==q.layer) continue;
        const boxes=[o.bbox,o.clearance_bbox].filter(Boolean);
        const box=pcbRouteUnion(boxes);
        if (!o.bbox || !box || ![box.l,box.r,box.b,box.t].every(Number.isFinite))
            return stop("planning_unverified","unlocalized_obstacle");
        const pad=radius+(o.trusted && o.net===q.net ? 0 : q.min_foreign_copper_gap_mil);
        envelope.push({l:box.l-pad,r:box.r+pad,b:box.b-pad,t:box.t+pad,
            port:pcbPadLanding(o,q,start,end,q.layer),diagonal:pcbPadDiagonalRule(o,q.net,q.width_mil,q.min_foreign_copper_gap_mil)});
        planning.obstacles=envelope.length;
        if(!o.trusted) planning.unknown_envelopes++;
    }
    const region=pcbRouteBox(start.x,start.y,end.x,end.y);
    const proximity=b=>Math.max(0,region.l-b.r,b.l-region.r)+Math.max(0,region.b-b.t,b.b-region.t);
    envelope.sort((a,b)=>proximity(a)-proximity(b)||a.l-b.l||a.b-b.b||a.r-b.r||a.t-b.t);
    const bounds={l:Math.min(...outline.vertices.map(p=>p.x)),r:Math.max(...outline.vertices.map(p=>p.x)),
        b:Math.min(...outline.vertices.map(p=>p.y)),t:Math.max(...outline.vertices.map(p=>p.y))};
    const low=x=>(Math.floor(x*1000)-1)/1000,high=x=>(Math.ceil(x*1000)+1)/1000;
    const inset=radius+q.min_outline_gap_mil, seenPaths=new Set();
    let clipped=false,failedReview=false;
    const budget=pcbPadMaskBudget();
    for (const maxAxes of [16,32,56]) {
        planning.rounds++;
        const X=new Set([start.x,end.x]),Y=new Set([start.y,end.y]);
        const add=(set,v,min,max)=>{if(min<v&&v<max && !set.has(v)) {
            if(set.size<maxAxes)set.add(v);else clipped=true;
        }};
        const x=v=>add(X,v,bounds.l,bounds.r),y=v=>add(Y,v,bounds.b,bounds.t);
        // Keep inside offsets for every board extent, then favor obstacle sides
        // close to the endpoints. Also seed concave outline corners when possible.
        x(high(bounds.l+inset));x(low(bounds.r-inset));y(high(bounds.b+inset));y(low(bounds.t-inset));
        for(const b of envelope){x(low(b.l));x(high(b.r));y(low(b.b));y(high(b.t));}
        for(const p of outline.vertices){x(low(p.x-inset));x(high(p.x+inset));y(low(p.y-inset));y(high(p.y+inset));}
        const xs=[...X].sort((a,b)=>a-b), ys=[...Y].sort((a,b)=>a-b);
        const w=xs.length,h=ys.length, px=i=>({x:xs[i%w],y:ys[Math.floor(i/w)]});
        const index=p=>ys.indexOf(p.y)*w+xs.indexOf(p.x);
        const {stride,horizontal,vertical}=pcbPadGridMasks(xs,ys,envelope,false,budget);
        const first=index(start),last=index(end),parent=new Int32Array(w*h).fill(-1),queue=[first];
        parent[first]=first;
        let head=0;
        while(head<queue.length && parent[last]===-1) {
            if(planning.states_examined>=planning.state_limit) return stop("search_limit","state_budget");
            planning.states_examined++;
            const k=queue[head++],i=k%w,j=Math.floor(k/w);
            const neighbors=planning.rounds===2?[[0,1],[0,-1],[1,0],[-1,0]]:[[1,0],[-1,0],[0,1],[0,-1]];
            for(const [dx,dy] of neighbors){
                const u=i+dx,v=j+dy,n=v*w+u;
                if(u<0||v<0||u>=w||v>=h||parent[n]!==-1)continue;
                if((dx?horizontal:vertical)[Math.min(j,v)*stride+Math.min(i,u)]>0)continue;
                if(planning.outline_edge_tests+outline.vertices.length>planning.outline_edge_test_limit)
                    return stop("search_limit","outline_budget");
                planning.outline_edge_tests+=outline.vertices.length;
                if(pcbRouteEdgeCheck(change(px(k),px(n)),outline,q.min_outline_gap_mil).state!=="met")continue;
                parent[n]=k;queue.push(n);
            }
        }
        if(parent[last]===-1)continue;
        const trace=[];
        for(let k=last;;k=parent[k]){trace.push(px(k));if(k===first)break;}
        const points=[];
        for(const p of trace.reverse()){
            const a=points.at(-2), b=points.at(-1);
            if(a && (a.x===b.x&&b.x===p.x || a.y===b.y&&b.y===p.y))points.pop();
            points.push(p);
        }
        if(points.length>33){clipped=true;continue;}
        const signature=JSON.stringify(points);
        if(seenPaths.has(signature))continue;
        seenPaths.add(signature);
        if((points.length-1)*inventory.obs.length>400000)return stop("search_limit","review_budget");
        let valid=true;
        const strokes=[];
        for(let i=1;i<points.length&&valid;i++) {
            const c=change(points[i-1],points[i]),s={...pcbRouteProposed(c),trusted:true};
            if(pcbRouteReview(c,inventory).blocked || pcbForeignCopper(c,inventory,q.min_foreign_copper_gap_mil).state!=="met" ||
                pcbRouteEdgeCheck(c,outline,q.min_outline_gap_mil).state!=="met")valid=false;
            for(let j=0;j<strokes.length-1&&valid;j++){
                const t=strokes[j],tol=128*Number.EPSILON*Math.max(1,...Object.values(s.bbox).map(Math.abs),...Object.values(t.bbox).map(Math.abs));
                if(pcbRouteOverlap(s.bbox,t.bbox,tol)&&pcbRouteContact(s,t,tol))valid=false;
            }
            strokes.push(s);
        }
        if(valid)return {planning:{...planning,state:"candidate",reason:null},points};
        failedReview=true;
    }
    if(budget.limited)return stop("search_limit","review_budget");
    return stop(clipped?"search_limit":"no_candidate",clipped?"candidate_axes_or_step_limit":
        failedReview?"candidate_preflight_blocked":"no_corridor_in_conservative_envelopes");
};
