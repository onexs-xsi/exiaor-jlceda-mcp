return readPcb(async()=>{
    const read=async()=>{
        if(!await sameTab())throw Error();
        const s=await eda.sys_FileManager.getDocumentSource();
        if(typeof s!=="string" || s.length>12*1024*1024 || !await sameTab())throw Error();
        sourceDocument(s,pcb.uuid,"PCB");
        return s;
    };
    const unavailable=reason=>q.multilayer?{planning:{...pcbLayerPlanning(),reason},points:null,vertices:null}:{planning:{method:"bounded_orthogonal_envelopes",state:"planning_unverified",
        reason,rounds:0,states_examined:0,outline_edge_tests:0,obstacles:0,unknown_envelopes:0,
        round_limit:3,state_limit:6200,outline_edge_test_limit:320000,drc_run:false},points:null};
    try {
        const before=await read(), d={};
        const inv=await pcbRoutingInventory(before,q.net,d,true);
        let value=unavailable("inventory_or_layer_unverified"),start=null,end=null;
        if(inv && inv.signal(q.layer) && !inv.foreign_inventory_incomplete){
            const anchor=(e,layer)=>{
                const p=inv.obs.filter(p=>p.kind==="pad" && p.id===e.pad_id && p.owner===e.component_id);
                if(p.length!==1 || !p[0].center || !pcbRouteNamed(p[0].number) ||
                    typeof p[0].source_local_id!=="string" || e.component_id+p[0].source_local_id!==e.pad_id ||
                    pcbRouteAnchorCheck({...e,at:p[0].center,layer},inv,q.net).state!=="met") return null;
                return {...e,number:p[0].number,at:p[0].center};
            };
            start=anchor(q.start_pad,q.layer);end=anchor(q.end_pad,q.multilayer?.end_layer??q.layer);
            if(start && end){
                const diagnostic={},outline=await pcbRouteOutline(before,inv,diagnostic);
                value=pcbPadExistingPath(q,inv,outline,start,end)??
                    (q.multilayer?pcbLayerSearch(q,inv,outline,start.at,end.at):pcbPadSearch(q,inv,outline,start.at,end.at));
                if(value.planning.reason==="single_outline_unverified")value.planning.detail=diagnostic.detail;
            }else value=unavailable("endpoint_not_corroborated");
        }
        const after=await read();
        if(!sameNativeSource(before,after,pcb.uuid,"PCB"))return {issue:"pcb_changed"};
        return {tab:first.tabId,source:after,start_pad:start,end_pad:end,...value};
    } catch {return {issue:"pad_route_unavailable"};}
});
