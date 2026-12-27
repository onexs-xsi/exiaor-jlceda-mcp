const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const js=name=>readFileSync(join(__dirname,"../../editor",name+".js"),"utf8");
const scripts=["pcb_guard","source_guard","pcb_source","pcb_change","pcb_rebuild","pcb_route_guard","pcb_placement","pcb_route_constraints","pcb_pad_route_search","pcb_route_multilayer","pcb_pad_route_group"];
const observe=new (Object.getPrototypeOf(async()=>{}).constructor)("req","uuid","eda",scripts.map(js).join("\n"));
const pair=(net,a,b,layer=1,width_mil=2)=>({net,layer,width_mil,a,b,
    start_pad:{component_id:net+"a",pad_id:net+"ap"},end_pad:{component_id:net+"b",pad_id:net+"bp"}});
const horizontal=(a=22,b=98,layer=1,width=2)=>pair("N",{x:a,y:40},{x:b,y:40},layer,width);
const vertical=(layer=1)=>pair("M",{x:60,y:10},{x:60,y:70},layer);
const byPair=({a,b,...fields})=>fields;

async function observeGroup(pairs,{names=pairs.map(p=>p.net),unstable=false,noEdge=false,modify=()=>{},gap=3}={}){
    const groups=[],pins=[],summaries=[],records=[];
    const record=(type,id,data)=>records.push(JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|");
    const getters=fields=>Object.fromEntries(Object.entries(fields).map(([k,v])=>["getState_"+k,()=>v]));
    for(const row of pairs) for(const [component,at] of [
            [row.start_pad.component_id,row.a],[row.end_pad.component_id,row.b]]){
        const {net}=row;
        const layer=component===row.end_pad.component_id&&row.multilayer?row.multilayer.end_layer:row.layer;
        const id=component+"p";
        record("COMPONENT",component,{layerId:layer});
        record("PAD_NET",JSON.stringify(["PAD_NET",component,"1","p"]),{padNet:net});
        const p=getters({PrimitiveId:id,PrimitiveType:"Pad",ParentComponentPrimitiveId:component,Layer:layer,
            Net:net,X:at.x,Y:at.y,PadNumber:"1",Pad:["RECT",4,4],PadType:0,Hole:null,SpecialPad:[]});
        pins.push(p);groups.push({...getters({PrimitiveId:component}),getAllPins:async()=>[p]});
        summaries.push({type:"ComponentPad",primitiveId:id,componentId:component,layerId:layer,net,
            bbox:{left:at.x-2,right:at.x+2,top:at.y+2,bottom:at.y-2}});
    }
    const path=[0,0,"L",120,0,120,80,0,80,0,0];
    if(noEdge)record("LAYER","11",{layerId:11});
    else record("POLY","edge",{layerId:11,polyType:"NORMAL",netName:"",width:1,path});
    const list=items=>({getAll:async()=>items});
    const doc={documentType:3,uuid:"board",parentProjectUuid:"project",tabId:"tab"};
    const baseSource=()=>['{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|',...records].join("\n");
    let reads=0,lookups=0,spatial=0;
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},dmt_Pcb:{getCurrentPcbInfo:async()=>doc},
        sys_FileManager:{getDocumentSource:async()=>baseSource()+(++reads===2 && unstable?'\n{"type":"CANVAS"}||{}|':'')},pcb_Net:{getAllNetsName:async()=>{lookups++;return names;}},
        pcb_Layer:{getAllLayers:async()=>[1,2,12].map(id=>({id,type:id===12?"OTHER":"SIGNAL",layerStatus:1,locked:false}))},
        pcb_Primitive:{findPrimitives:async()=>{spatial++;return {items:summaries,total:summaries.length,hasMore:false};}},
        pcb_PrimitiveComponent:list(groups),pcb_PrimitivePad:list(pins),pcb_PrimitiveVia:list([]),
        pcb_PrimitiveArc:list([]),pcb_PrimitiveLine:list([]),pcb_PrimitivePolyline:list([{...getters({
            PrimitiveId:"edge",PrimitiveType:"Polyline",Layer:11,Net:"",LineWidth:1,Polygon:{getSource:()=>path}})}])};
    const q={pairs:pairs.map(byPair),pcb_id:"board",min_foreign_copper_gap_mil:gap,min_outline_gap_mil:1};
    modify(q,eda,{record,summaries,getters});
    const result=await observe({input:q},"project",eda);
    assert.equal(reads,2);
    assert.equal(lookups,1);
    if(names?.some(name=>names.filter(x=>x===name).length===1))assert.equal(spatial,1);
    return result;
}

test("one native inventory; later foreign tracks detour around reserved strokes with both widths and both gaps",async()=>{
    const a=horizontal(22,98,1,8),b=vertical();
    const result=await observeGroup([a,b]);
    assert.ok(!result.issue,JSON.stringify(result.issue));
    const [first,second]=result.items;
    assert.equal(first.state,"candidate",JSON.stringify(first));
    assert.deepEqual(first.points,[a.a,a.b]);
    assert.equal(second.state,"candidate",JSON.stringify(second));
    assert.deepEqual(second.prior_indices,[0]);
    assert.equal(second.prior_segments,1);
    assert.ok(second.points.length>=4);
    const crossing=second.points.find((p,i,arr)=>i && p.x===arr[i-1].x &&
        Math.min(p.y,arr[i-1].y)<=40 && Math.max(p.y,arr[i-1].y)>=40);
    assert.ok(crossing && (crossing.x<14 || crossing.x>106),JSON.stringify(second.points));
    for(const s of second.steps){
        assert.equal(s.contact_clear,true);
        assert.equal(s.foreign_copper.state,"met");
        assert.equal(s.foreign_copper.requested_gap_mil,3);
        assert.equal(s.outline.state,"met");
        assert.ok(s.outline.nominal_gap_mil>=1);
    }
});

test("a full-width reservation wins by input order, later blocked paths produce no partial draft",async()=>{
    const barrier=horizontal(5,115,1,4),cross=vertical();
    const {items}=await observeGroup([barrier,cross]);
    assert.equal(items[0].state,"candidate");
    assert.equal(items[1].state,"no_candidate",JSON.stringify(items[1]));
    assert.equal(items[1].reason,"no_corridor_in_conservative_envelopes");
    assert.equal(items[1].points,null);
    assert.equal(items[1].steps,null);
    const reverse=await observeGroup([cross,barrier]);
    assert.deepEqual(reverse.items[0].points,[cross.a,cross.b]);
    assert.deepEqual(reverse.items[1].prior_indices,[0]);
});

test("group search narrows an existing diagonal only when serialized, getter and spatial geometry agree",async()=>{
    const pairs=[pair("N",{x:20,y:60},{x:30,y:70},1,4),pair("M",{x:85,y:16},{x:105,y:16},2,4)];
    for(const conflict of [false,true]){
        const result=await observeGroup(pairs,{names:["N","M","F"],gap:5,modify:(_q,eda,{record,summaries,getters})=>{
            record("LINE","D",{startX:5,startY:5,endX:75,endY:75,layerId:1,width:4,netName:"F",locked:false,groupId:0});
            const line=getters({PrimitiveId:"D",PrimitiveType:"Line",Layer:1,Net:"F",PrimitiveLock:false,
                StartX:5,StartY:5,EndX:75,EndY:conflict?74:75,LineWidth:4});
            eda.pcb_PrimitiveLine.getAll=async(_net,layer)=>layer===11?[]:[line];
            summaries.push({primitiveId:"D",type:"Line",layerId:1,net:"F",bbox:{left:3,bottom:3,right:77,top:77}});
        }});
        assert.equal(result.items[0].state==="candidate",!conflict);
        assert.equal(result.items[1].state,"candidate");
        if(!conflict)assert.ok(result.items[0].steps.every(s=>s.contact_clear && s.foreign_copper.state==="met"));
    }
});

test("a different layer does not inherit an unrelated synthetic line",async()=>{
    const h=horizontal(),v=vertical(2);
    const r=await observeGroup([h,v]);
    assert.deepEqual(r.items[1].points,[v.a,v.b]);
    assert.deepEqual(r.items[1].prior_indices,[]);
});

function placedLines(lines){
    return (_q,eda,{record,summaries,getters})=>{
        const native=[];
        for(const {id,a,b,layer=1,net="N",space=true,sourceEnd=b} of lines){
            record("LINE",id,{startX:a.x,startY:a.y,endX:sourceEnd.x,endY:sourceEnd.y,layerId:layer,
                width:2,netName:net,locked:false,groupId:0});
            native.push(getters({PrimitiveId:id,PrimitiveType:"Line",Layer:layer,Net:net,PrimitiveLock:false,
                StartX:a.x,StartY:a.y,EndX:b.x,EndY:b.y,LineWidth:2}));
            summaries.push({type:"Line",primitiveId:id,layerId:layer,net,bbox:space?{
                left:Math.min(a.x,b.x)-1,right:Math.max(a.x,b.x)+1,
                bottom:Math.min(a.y,b.y)-1,top:Math.max(a.y,b.y)+1}:null});
        }
        eda.pcb_PrimitiveLine.getAll=async(_net,layer)=>layer===11?[]:native;
    };
}

test("observed placed copper is ordered from the requested pad and never reserves a new route",async()=>{
    const n=horizontal(),m=pair("M",{x:36,y:12},{x:84,y:12});
    const u={x:22,y:58},v={x:98,y:58};
    const lines=[{id:"s2",a:v,b:u},{id:"s3",a:n.b,b:v},{id:"s1",a:n.a,b:u}];
    for(const reversed of [false,true]){
        const p=reversed?{...n,a:n.b,b:n.a}:n;
        const result=await observeGroup([p,m],{modify:placedLines(lines)});
        const [observed,candidate]=result.items;
        assert.equal(observed.state,"existing_path_observed");
        assert.equal(observed.planning.state,observed.state);
        assert.equal(observed.steps,null);
        assert.equal(observed.points,null);
        assert.deepEqual(observed.existing_path,{
            net:"N",layer:1,outline_id:"edge",start_pad:{...p.start_pad,number:"1",at:p.a},
            end_pad:{...p.end_pad,number:"1",at:p.b},segment_count:3,
            segment_ids:reversed?["s3","s2","s1"]:["s1","s2","s3"],
            vertices:reversed?[n.b,v,u,n.a]:[n.a,u,v,n.b],clearance_verified:false,electrical_verified:false});
        assert.equal(candidate.state,"candidate");assert.equal(candidate.prior_segments,0);
        assert.deepEqual(candidate.prior_indices,[]);
    }
    const options={signal_layers:[1,2],end_layer:1,max_vias:2,via_diameter_mil:8,via_hole_diameter_mil:4};
    const multi=await observeGroup([{...n,multilayer:options},m],{modify:placedLines(lines)});
    assert.equal(multi.items[0].state,"existing_path_observed");
    assert.equal(multi.items[0].planning.vias_used,null);
    assert.equal(multi.items[0].vertices,null);
});

test("a missing link, a crossing, another layer, stale source or missing spatial extent cannot witness a path",async()=>{
    const n=horizontal(),m=vertical(2),mid={x:60,y:40};
    const base=[{id:"first",a:n.a,b:mid},{id:"last",a:mid,b:n.b}];
    const inconsistent=[
        [base[0],{...base[1],a:{x:60.001,y:40}}],
        [base[0],{...base[1],a:{x:48,y:40}}],
        [base[0],{...base[1],layer:2}],
        [base[0],{...base[1],net:"M"}],
        [base[0],{...base[1],sourceEnd:{x:97,y:40}}],
        [base[0],{...base[1],space:false}],
        [base[0],{...base[1],id:"first"}],
    ];
    for(const lines of inconsistent){
        const result=await observeGroup([n,m],{modify:placedLines(lines)});
        assert.ok(!result.items?.[0]?.existing_path);
        assert.notEqual(result.items?.[0]?.state,"existing_path_observed");
    }
    const noEdge=await observeGroup([n,m],{modify:placedLines(base),noEdge:true});
    assert.equal(noEdge.items[0].reason,"single_outline_unverified");
    assert.ok(!noEdge.items[0].existing_path);
    const changed=await observeGroup([n,m],{modify:placedLines(base),unstable:true});
    assert.equal(changed.issue,"pcb_changed");assert.equal(changed.items,undefined);
});

test("path evidence is bounded by actual placed segments and never returns a truncated prefix",async()=>{
    for(const count of [64,65]){
        const n=horizontal(22,22+count),m=pair("M",{x:20,y:15},{x:65,y:15},2);
        const lines=Array.from({length:count},(_,i)=>({id:"piece-"+i,
            a:{x:22+i,y:40},b:{x:23+i,y:40}}));
        const row=(await observeGroup([n,m],{modify:placedLines(lines)})).items[0];
        if(count===64){
            assert.equal(row.existing_path.segment_count,64);
            assert.deepEqual(row.existing_path.segment_ids,lines.map(x=>x.id));
        }else assert.equal(row.existing_path,undefined);
    }
});

test("a cross-layer candidate reserves its drill for a later pair and reports layer-specific steps",async()=>{
    const h=horizontal(),v=vertical();
    h.multilayer={signal_layers:[1,2],end_layer:2,via_diameter_mil:8,via_hole_diameter_mil:4,max_vias:1};
    const result=await observeGroup([h,v]);
    const [first,next]=result.items;
    assert.equal(first.state,"candidate",JSON.stringify(first.planning));
    assert.equal(first.steps.filter(s=>s.kind==="via").length,1);
    assert.equal(first.vertices.at(-1).layer,2);
    assert.deepEqual(next.prior_indices,[0]);
    assert.equal(next.prior_vias,1);
    assert.equal(next.prior_segments,first.steps.filter(s=>s.kind==="track"&&s.from_layer===1).length);
    assert.equal(next.state,"candidate",JSON.stringify(next.planning));
    const via=first.vertices[first.steps.findIndex(s=>s.kind==="via")];
    for(let i=1;i<next.points.length;i++){
        const p=next.points[i-1],q=next.points[i];
        const dx=Math.max(0,Math.min(p.x,q.x)-via.x,via.x-Math.max(p.x,q.x));
        const dy=Math.max(0,Math.min(p.y,q.y)-via.y,via.y-Math.max(p.y,q.y));
        assert.ok(Math.hypot(dx,dy)>=4+v.width_mil/2+3,"later copper must clear the reserved via");
    }
});

test("endpoint failure, missing net or duplicate native name never reserves a fictional segment",async()=>{
    const h=horizontal(),v=vertical();
    for(const options of [
        {names:["M"]},
        {names:["N","N","M"]},
        {modify:q=>{q.pairs[0].start_pad.component_id="wrong";}},
        {modify:q=>{q.pairs[0].layer=2;}}
    ]){
        const {items}=await observeGroup([h,v],options);
        assert.equal(items[0].state,"planning_unverified");
        assert.equal(items[0].reason,options.names?"net_not_unique_or_missing":"endpoint_not_corroborated");
        if(!options.names)assert.equal(items[0].endpoint,"start_pad");
        assert.equal(items[0].points,null);
        assert.deepEqual(items[1].points,[v.a,v.b]);
        assert.deepEqual(items[1].prior_indices,[]);
    }
});

test("any source drift after group planning suppresses every row",async()=>{
    const result=await observeGroup([horizontal(),vertical()],{unstable:true});
    assert.equal(result.issue,"pcb_changed");
    assert.ok(!result.items && !result.source);
});

test("three rows retain the first reservation even if the middle row cannot be checked",async()=>{
    const missing=pair("G",{x:7,y:13},{x:108,y:63},2);
    const {items}=await observeGroup([horizontal(),missing,vertical()],{names:["N","M"]});
    assert.equal(items[0].state,"candidate");
    assert.equal(items[1].reason,"net_not_unique_or_missing");
    assert.equal(items[2].state,"candidate");
    assert.deepEqual(items[2].prior_indices,[0]);
    assert.ok(items[2].points.length>=4);
});

test("incomplete inventory, unverified outline or unsupported gap grid gives no draft",async()=>{
    for(const [options,reason] of [
        [{names:null},"inventory_unverified"],
        [{modify:(_,e)=>{e.pcb_PrimitivePolyline.getAll=async()=>[];}},"single_outline_unverified"],
        [{modify:q=>{q.min_outline_gap_mil=.0005;}},"unsupported_coordinate_grid"]
    ]){
        const result=await observeGroup([horizontal(),vertical()],options);
        for(const item of result.items) {
            assert.equal(item.reason,reason);
            assert.equal(item.points,null);
        }
    }
});

test("no native board edge, contradictory getters and read failures are distinct for all pairs",async()=>{
    for(const [detail,modify] of [
        ["outline_missing",(_,e)=>{e.pcb_PrimitivePolyline.getAll=async()=>[];}],
        ["outline_source_mismatch",()=>{}],
        ["outline_read_failed",(_,e)=>{e.pcb_PrimitivePolyline.getAll=async()=>{throw Error("internal");};}]
    ]){
        const {items}=await observeGroup([horizontal(),vertical()],{noEdge:true,modify});
        for(const row of items){
            assert.equal(row.reason,"single_outline_unverified");
            assert.equal(row.detail,detail);
            assert.equal(row.points,null);
            assert.deepEqual(row.prior_indices,[]);
        }
    }
});
