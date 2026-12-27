// A state is a grid location on one requested signal layer after a bounded
// number of through vias. Drill exclusions include every observed layer.
const pcbLayerPlanning=()=>({method:"bounded_multilayer_orthogonal",state:"planning_unverified",reason:null,
    rounds:0,states_examined:0,outline_edge_tests:0,obstacles:0,unknown_envelopes:0,vias_used:null,
    round_limit:3,state_limit:20000,outline_edge_test_limit:500000,drc_run:false});
const pcbLayerSearch=(q,inv,outline,start,end)=>{
    const p=pcbLayerPlanning(), stop=(state,reason)=>({planning:{...p,state,reason},vertices:null,points:null});
    const cfg=q.multilayer,layers=cfg.signal_layers;
    if(!inv || inv.foreign_inventory_incomplete || !layers.every(inv.signal))
        return stop("planning_unverified","inventory_or_layer_unverified");
    if(!outline)return stop("planning_unverified","single_outline_unverified");
    if(![start,end].every(pcbRouteGridPoint) || [q.width_mil,q.min_foreign_copper_gap_mil,q.min_outline_gap_mil,
        cfg.via_diameter_mil,cfg.via_hole_diameter_mil].some(v=>pcbRouteGrid(v)===null))
        return stop("planning_unverified","unsupported_coordinate_grid");
    if(pcbEqual(start,end))return stop("no_candidate","coincident_endpoints");
    const firstLayer=layers.indexOf(q.layer),lastLayer=layers.indexOf(cfg.end_layer);
    const seg=(a,b,layer)=>({kind:"add_track",net:q.net,layer,line_width:q.width_mil,start:a,end:b});
    const via=at=>({kind:"add_via",net:q.net,at,diameter:cfg.via_diameter_mil,hole_diameter:cfg.via_hole_diameter_mil});
    const bounds=pcbRouteUnion(outline.vertices.map(v=>pcbRouteBox(v.x,v.y,v.x,v.y)));
    const local=pcbRouteBox(start.x,start.y,end.x,end.y);
    const proximity=b=>Math.max(0,local.l-b.r,b.l-local.r)+Math.max(0,local.b-b.t,b.b-local.t);
    const expand=(b,d)=>({l:b.l-d,r:b.r+d,b:b.b-d,t:b.t+d});
    const tracks=layers.map(()=>[]),drills=[],axes=[],blind=new Set();
    let through=inv.through===true,viaReason="through_span_unverified";
    for(const o of inv.obs){
        const affected=layers.map((id,j)=>!Number.isInteger(o.layer)||o.layer===12||id===o.layer?j:-1).filter(j=>j>=0);
        const b=pcbRouteUnion([o.bbox,o.clearance_bbox].filter(Boolean));
        p.obstacles++;if(!o.trusted)p.unknown_envelopes++;
        if(!o.bbox||!b||![b.l,b.r,b.b,b.t].every(Number.isFinite)||b.l>b.r||b.b>b.t){
            through=false;viaReason="unlocalized_obstacle";for(const j of affected)blind.add(j);continue;
        }
        const gap=o.trusted && o.net===q.net?0:q.min_foreign_copper_gap_mil;
        const drill={...expand(b,cfg.via_diameter_mil/2+gap),
            diagonal:pcbPadDiagonalRule(o,q.net,cfg.via_diameter_mil,gap)};
        drills.push(drill);axes.push(drill);
        if(affected.length){
            const box={...expand(b,q.width_mil/2+gap),diagonal:pcbPadDiagonalRule(o,q.net,q.width_mil,gap)};
            for(const j of affected)tracks[j].push({...box,
                port:pcbPadLanding(o,q,start,end,layers[j])});
            axes.push(box);
        }
    }
    if(blind.has(firstLayer)||blind.has(lastLayer))return stop("planning_unverified","unlocalized_obstacle");
    if(!through&&firstLayer!==lastLayer)return stop("planning_unverified",viaReason);
    axes.sort((a,b)=>proximity(a)-proximity(b)||a.l-b.l||a.b-b.b||a.r-b.r||a.t-b.t);
    const low=v=>(Math.floor(v*1000)-1)/1000,high=v=>(Math.ceil(v*1000)+1)/1000;
    let clipped=false,rejected=false,reviewWork=0;
    const budget=pcbPadMaskBudget();
    for(const cap of [16,28,44]){
        p.rounds++;
        const X=new Set([start.x,end.x]),Y=new Set([start.y,end.y]);
        const push=(axis,v,min,max)=>{if(min<v&&v<max&&!axis.has(v)){
            if(axis.size>=cap)clipped=true;else axis.add(v);
        }};
        const addX=v=>push(X,v,bounds.l,bounds.r),addY=v=>push(Y,v,bounds.b,bounds.t);
        for(const ratio of [0.5,0.25,0.75]){
            addX(Math.round((start.x+(end.x-start.x)*ratio)*1000)/1000);
            addY(Math.round((start.y+(end.y-start.y)*ratio)*1000)/1000);
        }
        for(const radius of [q.width_mil/2,cfg.via_diameter_mil/2]){
            const inset=radius+q.min_outline_gap_mil;
            addX(high(bounds.l+inset));addX(low(bounds.r-inset));
            addY(high(bounds.b+inset));addY(low(bounds.t-inset));
        }
        for(const b of axes){addX(low(b.l));addX(high(b.r));addY(low(b.b));addY(high(b.t));}
        for(const v of outline.vertices){
            const d=q.width_mil/2+q.min_outline_gap_mil;
            addX(low(v.x-d));addX(high(v.x+d));addY(low(v.y-d));addY(high(v.y+d));
        }
        const xs=[...X].sort((a,b)=>a-b),ys=[...Y].sort((a,b)=>a-b);
        const w=xs.length,h=ys.length,n=w*h,planes=n*layers.length;
        const masks=tracks.map(boxes=>pcbPadGridMasks(xs,ys,boxes,false,budget)),drillMask=pcbPadGridMasks(xs,ys,drills,true,budget);
        const xy=k=>({x:xs[k%w],y:ys[Math.floor(k/w)]});
        const cell=v=>ys.indexOf(v.y)*w+xs.indexOf(v.x);
        const startCell=cell(start),endCell=cell(end);
        const parent=new Int32Array(planes*(cfg.max_vias+1)).fill(-1);
        const queues=Array.from({length:cfg.max_vias+1},()=>[]);
        const first=firstLayer*n+startCell;
        parent[first]=first;queues[0].push(first);
        const edgeCache=new Map();
        const edge=(a,b,change)=>{
            const key=Math.min(a,b)*n+Math.max(a,b);
            if(!edgeCache.has(key)){
                if(p.outline_edge_tests+outline.vertices.length>p.outline_edge_test_limit)return null;
                p.outline_edge_tests+=outline.vertices.length;
                edgeCache.set(key,pcbRouteEdgeCheck(change,outline,q.min_outline_gap_mil).state==="met");
            }
            return edgeCache.get(key);
        };
        let goal=-1;
        search:for(let count=0;count<=cfg.max_vias;count++){
            const queue=queues[count];
            for(let head=0;head<queue.length;head++){
                if(p.states_examined>=p.state_limit)return stop("search_limit","state_budget");
                p.states_examined++;
                const key=queue[head],k=key%n,l=Math.floor((key%planes)/n),x=k%w,y=Math.floor(k/w);
                if(k===endCell&&l===lastLayer){goal=key;break search;}
                const adj=p.rounds===2?[[0,1],[0,-1],[1,0],[-1,0]]:[[1,0],[-1,0],[0,1],[0,-1]];
                for(const [dx,dy] of adj){
                    const i=x+dx,j=y+dy,next=j*w+i,to=key+(next-k);
                    if(i<0||j<0||i>=w||j>=h||parent[to]!==-1)continue;
                    const m=masks[l];
                    if((dx?m.horizontal:m.vertical)[Math.min(y,j)*m.stride+Math.min(x,i)])continue;
                    const ok=edge(k,next,seg(xy(k),xy(next),layers[l]));
                    if(ok===null)return stop("search_limit","outline_budget");
                    if(ok){parent[to]=key;queue.push(to);}
                }
                // Do not stack drills, land on the selected pad centers, or use
                // an already occupied through-column even on an unselected layer.
                if(!through||count===cfg.max_vias||k===startCell||k===endCell||
                    parent[key]%n===k||drillMask.horizontal[y*drillMask.stride+x])continue;
                const ok=edge(k,k,via(xy(k)));
                if(ok===null)return stop("search_limit","outline_budget");
                if(ok)for(let t=0;t<layers.length;t++){
                    const to=(count+1)*planes+t*n+k;
                    if(t!==l&&!blind.has(t)&&parent[to]===-1){parent[to]=key;queues[count+1].push(to);}
                }
            }
        }
        if(goal<0)continue;
        const trace=[];
        for(let k=goal;;k=parent[k]){
            trace.push({...xy(k%n),layer:layers[Math.floor((k%planes)/n)]});
            if(k===first)break;
        }
        const vertices=[];
        for(const v of trace.reverse()){
            const a=vertices.at(-2),b=vertices.at(-1);
            if(a&&a.layer===b.layer&&b.layer===v.layer&&
                (a.x===b.x&&b.x===v.x||a.y===b.y&&b.y===v.y))vertices.pop();
            vertices.push(v);
        }
        if(vertices.length>33){clipped=true;continue;}
        reviewWork+=(vertices.length-1)*inv.obs.length;
        if(reviewWork>400000)return stop("search_limit","review_budget");
        const planned=[];
        let valid=true;
        for(let i=1;i<vertices.length&&valid;i++){
            const {layer:from,...a}=vertices[i-1],{layer:to,...b}=vertices[i];
            const c=from===to?seg(a,b,from):via(a);
            if(p.outline_edge_tests+outline.vertices.length>p.outline_edge_test_limit)
                return stop("search_limit","outline_budget");
            p.outline_edge_tests+=outline.vertices.length;
            if(pcbRouteEdgeCheck(c,outline,q.min_outline_gap_mil).state!=="met" || pcbRouteReview(c,inv).blocked ||
                pcbForeignCopper(c,inv,q.min_foreign_copper_gap_mil).state!=="met"){valid=false;break;}
            const s={...pcbRouteProposed(c),trusted:true};
            for(const [j,t] of planned.entries()){
                if(t.layer!==s.layer&&t.layer!==12&&s.layer!==12)continue;
                const tol=128*Number.EPSILON*Math.max(1,...Object.values(s.bbox).map(Math.abs),...Object.values(t.bbox).map(Math.abs));
                if(!pcbRouteOverlap(s.bbox,t.bbox,tol))continue;
                const contact=pcbRouteContact(s,t,tol);
                if(contact&&(contact.blocked||j!==planned.length-1)){valid=false;break;}
            }
            planned.push(s);
        }
        if(valid)return {vertices,points:null,planning:{...p,state:"candidate",reason:null,vias_used:Math.floor(goal/planes)}};
        rejected=true;
    }
    if(!through||blind.size)return stop("planning_unverified",!through?viaReason:"unlocalized_obstacle");
    if(budget.limited)return stop("search_limit","review_budget");
    return stop(clipped?"search_limit":"no_candidate",clipped?"candidate_axes_or_step_limit":
        rejected?"candidate_preflight_blocked":"no_corridor_in_conservative_envelopes");
};
