// Read-only, finite orthogonal search. Every applicable observation remains in
// collision checks even when only some envelopes contribute candidate coordinates.
// Prefix sums mark every grid edge (or every possible drill center) that
// touches an envelope, without testing each candidate against every primitive.
const pcbPadGridMasks=(xs,ys,boxes,centers=false)=>{
    const w=xs.length,h=ys.length,stride=w+1;
    const lower=(a,v,upper=false)=>{
        let lo=0,hi=a.length;
        while(lo<hi){const m=(lo+hi)>>1;if(upper?a[m]<=v:a[m]<v)lo=m+1;else hi=m;}
        return lo;
    };
    const make=()=>new Int32Array(stride*(h+1));
    const horizontal=make(),vertical=centers?null:make();
    const mark=(g,x1,y1,x2,y2)=>{
        if(x1>x2||y1>y2)return;
        g[y1*stride+x1]++;g[y1*stride+x2+1]--;g[(y2+1)*stride+x1]--;g[(y2+1)*stride+x2+1]++;
    };
    for(const b of boxes){
        const lx=lower(xs,b.l),rx=lower(xs,b.r,true)-1,by=lower(ys,b.b),ty=lower(ys,b.t,true)-1;
        if(centers)mark(horizontal,lx,by,rx,ty);
        else{
            mark(horizontal,Math.max(0,lx-1),by,Math.min(w-2,rx),ty);
            mark(vertical,lx,Math.max(0,by-1),rx,Math.min(h-2,ty));
        }
    }
    for(const g of vertical?[horizontal,vertical]:[horizontal])for(let j=0;j<h;j++)for(let i=0;i<w;i++){
        const k=j*stride+i;g[k]+=(i?g[k-1]:0)+(j?g[k-stride]:0)-(i&&j?g[k-stride-1]:0);
    }
    return {horizontal,vertical,stride};
};
const pcbPadSearch = (q, inventory, outline, start, end) => {
    const planning = {method:"bounded_orthogonal_envelopes", state:"planning_unverified", reason:null,
        rounds:0, states_examined:0, outline_edge_tests:0, obstacles:0, unknown_envelopes:0,
        round_limit:3,state_limit:6200,outline_edge_test_limit:320000,drc_run:false};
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
        if (o.kind==="pad" && [q.start_pad,q.end_pad].some(p=>p.pad_id===o.id && p.component_id===o.owner)) continue;
        // A track or via already terminating at a requested pad may share the
        // endpoint. The final full segment checks decide the actual contact.
        const shared=o.trusted && o.net===q.net && ["line","via"].includes(o.kind) &&
            [o.a,o.b].some(p=>pcbEqual(p,start)||pcbEqual(p,end));
        if (shared) continue;
        const boxes=[o.bbox,o.clearance_bbox].filter(Boolean);
        const box=pcbRouteUnion(boxes);
        if (!o.bbox || !box || ![box.l,box.r,box.b,box.t].every(Number.isFinite))
            return stop("planning_unverified","unlocalized_obstacle");
        const pad=radius+(o.trusted && o.net===q.net ? 0 : q.min_foreign_copper_gap_mil);
        envelope.push({l:box.l-pad,r:box.r+pad,b:box.b-pad,t:box.t+pad});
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
        const {stride,horizontal,vertical}=pcbPadGridMasks(xs,ys,envelope);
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
    return stop(clipped?"search_limit":"no_candidate",clipped?"candidate_axes_or_step_limit":
        failedReview?"candidate_preflight_blocked":"no_corridor_in_conservative_envelopes");
};
