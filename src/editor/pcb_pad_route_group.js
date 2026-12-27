// Sequential reservations. The native inventory is read once and
// never mutated; the synthetic strokes live only for this invocation.
const pcbGroupDraft=(batch,inventory,known,outline,diagnostic)=>{
    const reserved=[];
    return batch.pairs.map((pair,index)=>{
        const {net,layer,width_mil}=pair;
        const request={...pair,min_outline_gap_mil:batch.min_outline_gap_mil,
            min_foreign_copper_gap_mil:batch.min_foreign_copper_gap_mil};
        const previous=reserved.filter(s=>pair.multilayer || s.layer===12 || s.layer===layer);
        const prior_indices=[...new Set(previous.map(segment=>segment.index))];
        const prior_vias=previous.filter(s=>s.kind==="via").length;
        const context={index,net,layer,width_mil,prior_indices,prior_segments:previous.length-prior_vias,prior_vias};
        const skip=(reason,endpoint=null,detail=null)=>({...context,state:"planning_unverified",
            reason,endpoint,detail,planning:null,points:null,steps:null});
        if(!known) return skip("inventory_unverified");
        if(!known.has(net)) return skip("net_not_unique_or_missing");
        if(!inventory || inventory.foreign_inventory_incomplete) return skip("inventory_unverified");
        if(!inventory.signal(layer) || pair.multilayer && !pair.multilayer.signal_layers.every(inventory.signal))
            return skip("signal_layer_unverified");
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
            const targetLayer=side==="end_pad"&&pair.multilayer?pair.multilayer.end_layer:layer;
            const check=pcbRouteAnchorCheck({...e,at:pad.center,layer:targetLayer},inventory,net);
            if(check.state!=="met") return skip("endpoint_not_corroborated",side,check.reason);
            endpoints[side]={...e,number:pad.number,at:pad.center};
        }
        const existing=pcbPadExistingPath(request,inventory,outline,endpoints.start_pad,endpoints.end_pad);
        if(existing)return {...context,...endpoints,...existing,state:existing.planning.state,reason:null,steps:null};
        const search=pair.multilayer?pcbLayerSearch:pcbPadSearch;
        const {points,vertices,planning}=search(request,inv,outline,endpoints.start_pad.at,endpoints.end_pad.at);
        const result={...context,...endpoints,state:planning.state,reason:planning.reason,planning,points,steps:null,
            ...(pair.multilayer?{vertices}:{})};
        const path=vertices??points?.map(p=>({...p,layer}));
        if(!path) return result;
        const steps=[],strokes=[];
        // Every chosen edge must retain both gap checks over the exact augmented
        // set. Reserve the whole candidate atomically, including its line width.
        for(let i=1;i<path.length;i++){
            const {layer:from,...start}=path[i-1],{layer:to,...end}=path[i];
            const c=from===to?{kind:"add_track",net,layer:from,line_width:width_mil,start,end}:
                {kind:"add_via",net,at:start,diameter:pair.multilayer.via_diameter_mil,hole_diameter:pair.multilayer.via_hole_diameter_mil};
            const review=pcbRouteReview(c,inv);
            const edge=pcbRouteEdgeCheck(c,outline,batch.min_outline_gap_mil);
            const gap=pcbForeignCopper(c,inv,batch.min_foreign_copper_gap_mil);
            const stroke=pcbRouteProposed(c);
            if(!stroke || review.blocked || edge.state!=="met" || gap.state!=="met")
                return skip("segment_check_unverified");
            steps.push({...(pair.multilayer?{kind:from===to?"track":"via",from_layer:from,to_layer:to}:{}),
                contact_clear:true,outline:{state:edge.state,requested_gap_mil:edge.requested_gap_mil,
                nominal_gap_mil:edge.nominal_gap_mil},
                foreign_copper:{state:gap.state,requested_gap_mil:gap.requested_gap_mil,
                    modeled_pairs:gap.modeled_pairs,envelope_exclusions:gap.envelope_exclusions,
                    below_minimum:gap.below_minimum,unverified_candidates:gap.unverified_candidates}});
            strokes.push({...stroke,index,trusted:true,clearance_geometry_verified:true});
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
