return readPcb(async()=>{
    const read=async()=>{
        if(!await sameTab())throw Error();
        const s=await eda.sys_FileManager.getDocumentSource();
        if(typeof s!=="string"||s.length>12*1024*1024||!await sameTab())throw Error();
        sourceDocument(s,pcb.uuid,"PCB");
        return s;
    };
    try{
        const before=await read(),index=pcbPoseIndex(before),selected=[];
        if(!index)return {issue:"arrange_inventory"};
        for(const id of q.component_ids){
            if(!await sameTab())return {issue:"pcb_changed"};
            const p=await eda.pcb_PrimitiveComponent.get(id);
            const s=p&&!Array.isArray(p)?pcbSnapshot("component",p):null;
            if(!s || s.id!==id || !pcbRouteNamed(s.designator) || !pcbPoseAgrees(index,s))
                return {issue:"arrange_instance"};
            selected.push(s);
        }
        const scene=await pcbPlacementScene(before,selected.map(s=>({id:s.id})),selected);
        const result=pcbArrangeLayout(q,scene,selected);
        const after=await read();
        if(!sameNativeSource(before,after,pcb.uuid,"PCB"))return {issue:"pcb_changed"};
        return {tab:first.tabId,source:after,...result};
    }catch{return {issue:"arrange_inventory"};}
});
