// Sequential same-layer reservations. The native inventory is read once and
// never mutated; the synthetic strokes live only for this invocation.
const pcbGroupDraft=(batch,inventory,known,outline,diagnostic)=>{
    const reserved=[];
    return batch.pairs.map((pair,index)=>{
        const {net,layer,width_mil}=pair;
        const request={...pair,min_outline_gap_mil:batch.min_outline_gap_mil,
            min_foreign_copper_gap_mil:batch.min_foreign_copper_gap_mil};
        const previous=reserved.filter(segment=>segment.layer===layer);
        const prior_indices=[...new Set(previous.map(segment=>segment.index))];
        const context={index,net,layer,width_mil,prior_indices,prior_segments:previous.length};
        const skip=(reason,endpoint=null,detail=null)=>({...context,state:"planning_unverified",
            reason,endpoint,detail,planning:null,points:null,steps:null});
        if(!known) return skip("inventory_unverified");
        if(!known.has(net)) return skip("net_not_unique_or_missing");
        if(!inventory || inventory.foreign_inventory_incomplete) return skip("inventory_unverified");
        if(!inventory.signal(layer)) return skip("signal_layer_unverified");
        if(!outline) return skip("single_outline_unverified",null,diagnostic.detail);
        if(inventory.obs.length+previous.length>30000) return skip("combined_obstacle_budget");
        const inv={...inventory,obs:inventory.obs.concat(previous)};
        const endpoints={};
        for(const side of ["start_pad","end_pad"]){
            const e=pair[side];
            const hits=inventory.obs.filter(o=>o.kind==="pad" && o.id===e.pad_id && o.owner===e.component_id);
            if(hits.length!==1) return skip("endpoint_not_corroborated",side,
                hits.length?"ambiguous_pad_id_for_owner":"pad_not_found_for_owner");
            const pad=hits[0];
            if(!pad.center || !pcbRouteNamed(pad.number) || !pcbRouteNamed(pad.source_local_id) ||
                e.component_id+pad.source_local_id!==e.pad_id)
                return skip("endpoint_not_corroborated",side,"pad_source_or_center_unverified");
            const check=pcbRouteAnchorCheck({...e,at:pad.center,layer},inventory,net);
            if(check.state!=="met") return skip("endpoint_not_corroborated",side,check.reason);
            endpoints[side]={...e,number:pad.number,at:pad.center};
        }
        const {points,planning}=pcbPadSearch(request,inv,outline,endpoints.start_pad.at,endpoints.end_pad.at);
        const result={...context,...endpoints,state:planning.state,reason:planning.reason,planning,points,steps:null};
        if(!points) return result;
        const steps=[],strokes=[];
        // Every chosen edge must retain both gap checks over the exact augmented
        // set. Reserve the whole candidate atomically, including its line width.
        for(let i=1;i<points.length;i++){
            const track={kind:"add_track",net,layer,line_width:width_mil,start:points[i-1],end:points[i]};
            const review=pcbRouteReview(track,inv);
            const edge=pcbRouteEdgeCheck(track,outline,batch.min_outline_gap_mil);
            const gap=pcbForeignCopper(track,inv,batch.min_foreign_copper_gap_mil);
            const stroke=pcbRouteProposed(track);
            if(!stroke || review.blocked || edge.state!=="met" || gap.state!=="met")
                return skip("segment_check_unverified");
            steps.push({contact_clear:true,outline:{state:edge.state,requested_gap_mil:edge.requested_gap_mil,
                nominal_gap_mil:edge.nominal_gap_mil},
                foreign_copper:{state:gap.state,requested_gap_mil:gap.requested_gap_mil,
                    modeled_pairs:gap.modeled_pairs,envelope_exclusions:gap.envelope_exclusions,
                    below_minimum:gap.below_minimum,unverified_candidates:gap.unverified_candidates}});
            strokes.push({...stroke,index, trusted:true,clearance_geometry_verified:true});
        }
        reserved.push(...strokes);
        return {...result,steps};
    });
};
return readPcb(async()=>{
    const read=async()=>{
        if(!await sameTab())throw Error();
        const s=await eda.sys_FileManager.getDocumentSource();
        if(typeof s!=="string" || s.length>12*1024*1024 || !await sameTab())throw Error();
        sourceDocument(s,pcb.uuid,"PCB");
        return s;
    };
    try {
        const before=await read();
        let known=null;
        const inventory=await pcbReadRouteInventory(before,names=>{
            known=new Set();
            for(const {net} of q.pairs) {
                if(pcbRouteNamed(net) && names.filter(n=>n===net).length===1) known.add(net);
            }
            return known.size>0;
        },{},true);
        const diagnostic={};
        const outline=inventory && !inventory.foreign_inventory_incomplete ?
            await pcbRouteOutline(before,inventory,diagnostic):null;
        const items=pcbGroupDraft(q,inventory,known,outline,diagnostic);
        const after=await read();
        if(!sameNativeSource(before,after,pcb.uuid,"PCB"))return {issue:"pcb_changed"};
        return {tab:first.tabId,source:after,items};
    } catch {return {issue:"pad_route_unavailable"};}
});
