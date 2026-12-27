// Plan translations in caller order. Current boxes move in the model only
// after a candidate has passed, so a later device's occupied slot stays blocked.
const pcbArrangeLayout=(q,scene,selected)=>{
    const stats={slots_examined:0,box_comparisons:0,comparison_limit:500000,
        selected_instances:selected.length,inventory_components:scene.parts.size};
    const fail=(state,reason,index=null)=>({state,reason,at_index:index,moves:null,fixed:null,stats});
    if(!scene.complete)return fail("unverified","component_inventory_incomplete");
    if(!scene.outline?.rect)return fail("unverified","rectangular_outline_unverified");
    const occupied=new Map();
    for(const [id,p] of scene.parts){
        if(!p.pose_agrees || !p.box)return fail("unverified","component_envelope_unverified");
        occupied.set(id,p.box);
    }
    const fixed=[];
    for(const id of q.fixed_ids){
        const s=scene.parts.get(id)?.s;
        if(!s || ![1,2].includes(s.layer) || !Number.isFinite(s.rotation) ||
            !Number.isFinite(s.at?.x)||!Number.isFinite(s.at?.y))return fail("unverified","fixed_instance_unverified");
        fixed.push({id,at:s.at,rotation:s.rotation,layer:s.layer});
    }
    const moves=[], L=q.layout, maxSlots=L.kind==="grid"?L.rows*L.columns:1;
    let cursor=0;
    const dest=(i,k)=>{
        const at=selected[i].at;
        if(L.kind==="grid")return {x:L.origin.x+(k%L.columns)*L.pitch_x_mil,
            y:L.origin.y+Math.floor(k/L.columns)*L.pitch_y_mil};
        const value=L.kind==="align"?L.coordinate_mil:i===selected.length-1?L.end_mil:
            L.start_mil+(L.end_mil-L.start_mil)*(i/(selected.length-1));
        return {...at,[L.axis]:value};
    };
    const inside=(box)=>{
        const {min,max}=scene.outline.rect;
        const margin=Math.min(box.min_x-min.x,max.x-box.max_x,box.min_y-min.y,max.y-box.max_y);
        const eps=128*Number.EPSILON*Math.max(1,...Object.values(box).map(Math.abs),...Object.values(min).map(Math.abs),...Object.values(max).map(Math.abs));
        const limit=q.min_outline_gap_mil;
        return Number.isFinite(margin) && margin>=limit && (margin===limit || margin-limit>eps);
    };
    for(const [i,s] of selected.entries()){
        let found=false,lastReason="no_grid_slot";
        for(let k=L.kind==="grid"?cursor:0;k<maxSlots;k++){
            stats.slots_examined++;
            const at=dest(i,k);
            if(!Number.isFinite(at.x)||!Number.isFinite(at.y))return fail("unverified","coordinate_unrepresentable",i);
            const goal=pcbPlacementProjection(scene.parts.get(s.id).box,s,{at,rotation:s.rotation});
            if(!goal.exact||!goal.box)return fail("unverified","translation_unverified",i);
            if(!inside(goal.box)){lastReason="outline_margin";continue;}
            const zones=pcbPlacementRegionCheck(goal.box,q.forbidden_rects);
            if(zones.result!=="outside_all"){lastReason="forbidden_rectangle";continue;}
            let clear=true;
            for(const [id,other] of occupied){
                if(id===s.id)continue;
                if(stats.box_comparisons>=stats.comparison_limit)return fail("search_limit","comparison_budget",i);
                stats.box_comparisons++;
                const v=pcbPlacementGap(goal.box,other),g=q.min_component_gap_mil;
                const eps=128*Number.EPSILON*Math.max(1,...Object.values(goal.box).map(Math.abs),...Object.values(other).map(Math.abs));
                if(!Number.isFinite(v.gap_mil)||v.relation==="overlap"||v.gap_mil<g||(v.gap_mil>g&&v.gap_mil-g<=eps)){
                    lastReason="component_gap";clear=false;break;
                }
            }
            if(!clear)continue;
            moves.push({id:s.id,designator:s.designator,from:{at:s.at,rotation:s.rotation,layer:s.layer},to:{at,rotation:s.rotation}});
            occupied.set(s.id,goal.box);
            cursor=k+1;found=true;break;
        }
        if(!found)return fail("no_candidate",L.kind==="grid"?"no_grid_slot":lastReason,i);
    }
    return {state:"candidate",reason:null,at_index:null,moves,fixed,stats};
};
