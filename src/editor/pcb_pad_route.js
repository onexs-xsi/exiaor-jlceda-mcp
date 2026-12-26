// Obtain coordinates for the requested template. The subsequent pcb.route
// inspection corroborates these observations against PAD_NET and spatial data.
return readPcb(async()=>{
    const requested=[q.start_pad,q.end_pad],found=new Map();
    const fail=issue=>({issue});
    try{
        for(const owner of new Set(requested.map(p=>p.component_id))){
            if(!await sameTab())return fail("pcb_changed");
            const part=await eda.pcb_PrimitiveComponent.get(owner);
            if(!part||Array.isArray(part)||part.getState_PrimitiveId()!==owner)return fail("pad_route_owner");
            if(!await sameTab())return fail("pcb_changed");
            const pins=await part.getAllPins();
            if(!Array.isArray(pins)||pins.length>30000)return fail("pad_route_unavailable");
            for(const target of requested.filter(p=>p.component_id===owner)){
                const matches=pins.filter(p=>p.getState_PrimitiveId()===target.pad_id);
                if(matches.length!==1||matches[0].getState_ParentComponentPrimitiveId()!==owner)
                    return fail("pad_route_id");
                const p=matches[0],x=p.getState_X(),y=p.getState_Y(),number=pcbPadNumber(p.getState_PadNumber());
                if(!Number.isFinite(x)||!Number.isFinite(y)||typeof number!=="string"||!number.trim()||number.length>2048)
                    return fail("pad_route_unavailable");
                if(p.getState_Net()!==q.net)return fail("pad_route_net");
                if(p.getState_Layer()!==q.layer)return fail("pad_route_layer");
                found.set(target,{...target,number,at:{x,y}});
            }
        }
        return {tab:first.tabId,start_pad:found.get(q.start_pad),end_pad:found.get(q.end_pad)};
    }catch{return fail("pad_route_unavailable");}
});
