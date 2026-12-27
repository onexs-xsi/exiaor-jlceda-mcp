const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const js=name=>readFileSync(join(__dirname,"../../editor",name+".js"),"utf8");
const logic=["pcb_source","pcb_change","pcb_route_guard","pcb_placement","pcb_route_constraints","pcb_pad_route_search"].map(js).join("\n");
const functions=new Function(logic+"\nreturn {pcbPadSearch,pcbRouteOutlineShape,pcbForeignCopper,pcbRouteEdgeCheck,pcbRouteReview,pcbPadGridMasks,pcbPadDiagonalRule};")();
const {pcbPadSearch:search,pcbRouteOutlineShape:shape}=functions;
const outline={id:"edge",...shape([0,0,"L",120,0,120,80,0,80,0,0])};
const config={net:"N",layer:1,width_mil:2,min_outline_gap_mil:1,min_foreign_copper_gap_mil:3,
    start_pad:{component_id:"A",pad_id:"Ap"},end_pad:{component_id:"B",pad_id:"Bp"}};
const start={x:8,y:40},end={x:112,y:40};
const box=(id,l,b,r,t,layer=1)=>({id,kind:"unknown",type:"Fill",net:"OTHER",layer,bbox:{l,b,r,t}});
const inventory=obs=>({obs,signal:i=>i===1,foreign_inventory_incomplete:false});
test("finds a multi-bend orthogonal path around alternate barriers and rechecks every segment",()=>{
    const inv=inventory([box("a",20,0,28,54),box("b",50,25,58,80),box("c",82,0,90,54)]);
    const result=search(config,inv,outline,start,end);
    assert.equal(result.planning.state,"candidate");
    assert.equal(result.planning.drc_run,false);
    assert.ok(result.points.length>=6);
    assert.deepEqual(result.points[0],start);
    assert.deepEqual(result.points.at(-1),end);
    for(let i=1;i<result.points.length;i++){
        const a=result.points[i-1], b=result.points[i],c={kind:"add_track",start:a,end:b,layer:1,net:"N",line_width:2};
        assert.ok((a.x===b.x)!==(a.y===b.y));
        assert.equal(functions.pcbRouteReview(c,inv).blocked,false);
        assert.equal(functions.pcbForeignCopper(c,inv,3).state,"met");
        assert.equal(functions.pcbRouteEdgeCheck(c,outline,1).state,"met");
    }
});
test("unknown location, missing outline, unsupported grid and incomplete inventory yield no draft",()=>{
    const checks=[
        [inventory([{kind:"unknown",layer:null,bbox:null}]),outline,start,"unlocalized_obstacle"],
        [inventory([]),null,start,"single_outline_unverified"],
        [inventory([]),outline,{x:0.0001,y:40},"unsupported_coordinate_grid"],
        [{...inventory([]),foreign_inventory_incomplete:true},outline,start,"inventory_or_layer_unverified"]
    ];
    for(const [inv,shape,a,reason] of checks){
        const result=search(config,inv,shape,a,end);
        assert.equal(result.planning.state,"planning_unverified");
        assert.equal(result.planning.reason,reason);assert.equal(result.points,null);
    }
});
test("a full-width barrier blocks; confirmed opposite-layer obstacles do not",()=>{
    assert.equal(search(config,inventory([box("wall",45,0,65,80)]),outline,start,end).planning.state,"no_candidate");
    assert.deepEqual(search(config,inventory([box("wall",45,0,65,80,2)]),outline,start,end).points,[start,end]);
});
test("a corroborated foreign diagonal permits a real corridor inside its box, but never a crossing",()=>{
    const a={x:20,y:60},b={x:30,y:70},bbox={l:-2,b:-2,r:82,t:82};
    const line={id:"slant",kind:"line",type:"Line",layer:1,net:"F",a:{x:0,y:0},b:{x:80,y:80},
        width:4,hole:0,bbox,clearance_bbox:bbox,trusted:true,clearance_geometry_verified:true};
    const q={...config,width_mil:4,min_foreign_copper_gap_mil:5};
    const inv=inventory([line]),r=search(q,inv,outline,a,b);
    assert.equal(r.planning.state,"candidate");
    for(let i=1;i<r.points.length;i++){
        const change={kind:"add_track",net:"N",layer:1,line_width:4,start:r.points[i-1],end:r.points[i]};
        assert.equal(functions.pcbForeignCopper(change,inv,5).state,"met");
        assert.equal(functions.pcbRouteReview(change,inv).blocked,false);
    }
    assert.equal(search(q,inv,outline,a,{x:60,y:20}).points,null);
    for(const unsupported of [{kind:"unknown",type:"Arc"},{trusted:false},{clearance_geometry_verified:false},
        {net:""},{net:"N"},{clearance_bbox:null},{a:{x:0.0001,y:0}}])
        assert.equal(search(q,inventory([{...line,...unsupported}]),outline,a,b).points,null);
});

test("drill-mask equality, tangent copper, overlapping blockers and exhausted work preserve conservative behavior",()=>{
    const bbox={l:-35,b:-45,r:35,t:45},o={id:"D",kind:"line",type:"Line",net:"F",layer:15,width:4,
        trusted:true,clearance_geometry_verified:true,clearance_bbox:bbox,a:{x:-30,y:-40},b:{x:30,y:40}};
    // (-4,3) is exactly 5 mil from the line. A 2 mil drill envelope and 4 mil line leave 2 mil.
    const hit=(diameter,gap,left,other=[])=>{
        const budget={left,limited:false},diagonal=functions.pcbPadDiagonalRule(o,"N",diameter,gap);
        const masks=functions.pcbPadGridMasks([-4],[3],[{...bbox,diagonal},...other],true,budget);
        return [masks.horizontal[0]>0,budget.limited];
    };
    assert.deepEqual(hit(2,2,1),[false,false]);
    assert.deepEqual(hit(2,2.001,1),[true,false]);
    assert.deepEqual(hit(6,0,1),[true,false]);
    assert.deepEqual(hit(2,2,1,[bbox]),[true,false]);
    assert.deepEqual(hit(2,2,0),[true,true]);
});
test("a same-net stub uses only the shared endpoint; the router must leave the occupied direction",()=>{
    const a={x:10,y:10},b={x:80,y:10};
    const stub={kind:"line",type:"Line",id:"stub",net:"N",layer:1,trusted:true,a,b:{x:30,y:10},
        width:2,hole:0,bbox:{l:9,r:31,b:9,t:11}};
    const pad={kind:"pad",type:"Pad",id:"Ap",owner:"A",net:"N",layer:1,trusted:true,verified_center:true,
        center:a,bbox:{l:6,r:14,b:6,t:14}};
    const inv=inventory([pad,stub]),r=search(config,inv,outline,a,b);
    assert.equal(r.planning.state,"candidate",JSON.stringify(r.planning));
    assert.ok(r.points.length>=4);
    assert.ok(r.points[1].x===a.x||r.points[1].x<a.x);
    for(let i=1;i<r.points.length;i++)assert.equal(functions.pcbRouteReview({kind:"add_track",net:"N",layer:1,
        line_width:2,start:r.points[i-1],end:r.points[i]},inv).blocked,false);
    assert.equal(search(config,inventory([{...stub,b,bbox:{l:9,r:81,b:9,t:11}}]),outline,a,b).points,null);
    assert.equal(search(config,inventory([stub,box("short",8,8,12,12)]),outline,a,b).points,null);
});
test("all obstacles stay active when only a subset supplies grid coordinates",()=>{
    const clutter=Array.from({length:85},(_,i)=>box("small"+i,12+i,3,12.1+i,5));
    clutter.push(box("wall",47.3,0,48.2,80));
    const r=search(config,inventory(clutter),outline,start,end);
    assert.equal(r.points,null);assert.equal(r.planning.obstacles,86);
    assert.ok(r.planning.states_examined<=r.planning.state_limit);
});

test("the complete native script binds both assembled pad IDs, one closed outline, and the source around the search",async()=>{
    const scripts=["pcb_guard","source_guard","pcb_source","pcb_change","pcb_rebuild","pcb_route_guard","pcb_placement","pcb_route_constraints","pcb_pad_route_search","pcb_route_multilayer","pcb_pad_route_avoid"];
    const observe=new (Object.getPrototypeOf(async()=>{}).constructor)("req","uuid","eda",scripts.map(js).join("\n"));
    const groups=[],pins=[],summaries=[],records=[];
    const record=(type,id,data)=>records.push(JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|");
    const getters=fields=>Object.fromEntries(Object.entries(fields).map(([k,v])=>["getState_"+k,()=>v]));
    for(const [component,at] of [["A",start],["B",end]]){
        const id=component+"p";
        record("COMPONENT",component,{layerId:1});
        record("PAD_NET",JSON.stringify(["PAD_NET",component,"1","p"]),{padNet:"N"});
        const p=getters({PrimitiveId:id,PrimitiveType:"Pad",ParentComponentPrimitiveId:component,Layer:1,
            Net:"N",X:at.x,Y:at.y,PadNumber:"1",Pad:["RECT",4,4],PadType:0,Hole:null,SpecialPad:[]});
        pins.push(p);groups.push({...getters({PrimitiveId:component}),getAllPins:async()=>[p]});
        summaries.push({type:"ComponentPad",primitiveId:id,componentId:component,layerId:1,net:"N",
            bbox:{left:at.x-2,right:at.x+2,top:at.y+2,bottom:at.y-2}});
    }
    const path=[0,0,"L",120,0,120,80,0,80,0,0];
    record("POLY","edge",{layerId:11,polyType:"NORMAL",netName:"",width:1,path});
    const list=items=>({getAll:async()=>items});
    const doc={documentType:3,uuid:"board",parentProjectUuid:"project",tabId:"tab"};
    const baseSource=()=>['{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|',...records].join("\n");
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},dmt_Pcb:{getCurrentPcbInfo:async()=>doc},
        sys_FileManager:{getDocumentSource:async()=>baseSource()},pcb_Net:{getAllNetsName:async()=>["N"]},
        pcb_Layer:{getAllLayers:async()=>[1,2,12].map(id=>({id,type:id===12?"OTHER":"SIGNAL",layerStatus:1,locked:false}))},
        pcb_Primitive:{findPrimitives:async()=>({items:summaries,total:summaries.length,hasMore:false})},
        pcb_PrimitiveComponent:list(groups),pcb_PrimitivePad:list(pins),pcb_PrimitiveVia:list([]),
        pcb_PrimitiveArc:list([]),pcb_PrimitiveLine:list([]),pcb_PrimitivePolyline:list([getters({
            PrimitiveId:"edge",PrimitiveType:"Polyline",Layer:11,Net:"",LineWidth:1,Polygon:{getSource:()=>path}})])};
    const q={...config,pcb_id:"board"};
    let r=await observe({input:q},"project",eda);
    assert.equal(r.planning?.state,"candidate",JSON.stringify(r.planning??r.issue));
    assert.deepEqual(r.points,[start,end]);assert.equal(r.end_pad.number,"1");
    const multilayer={signal_layers:[1,2],end_layer:1,via_diameter_mil:8,via_hole_diameter_mil:4,max_vias:2};
    const layered=await observe({input:{...q,multilayer}},"project",eda);
    assert.equal(layered.planning.state,"candidate");
    assert.equal(layered.planning.vias_used,0);
    assert.deepEqual(layered.vertices,[{...start,layer:1},{...end,layer:1}]);
    const mismatch=await observe({input:{...q,multilayer:{...multilayer,end_layer:2}}},"project",eda);
    assert.equal(mismatch.planning.reason,"endpoint_not_corroborated");
    assert.equal(mismatch.vertices,null);
    const nativeLine=eda.pcb_PrimitiveLine.getAll;
    const {x:startX,y:startY}=end,{x:endX,y:endY}=start;
    record("LINE","placed",{startX,startY,endX,endY,layerId:1,netName:"N",width:2,locked:false,groupId:0});
    const line=getters({PrimitiveId:"placed",PrimitiveType:"Line",Layer:1,Net:"N",PrimitiveLock:false,
        StartX:startX,StartY:startY,EndX:endX,EndY:endY,LineWidth:2});
    eda.pcb_PrimitiveLine.getAll=async(_net,layer)=>layer===11?[]:[line];
    summaries.push({primitiveId:"placed",type:"Line",net:"N",layerId:1,bbox:{left:Math.min(startX,endX)-1,
        right:Math.max(startX,endX)+1,bottom:Math.min(startY,endY)-1,top:Math.max(startY,endY)+1}});
    for(const request of [q,{...q,multilayer}]){
        const result=await observe({input:request},"project",eda);
        assert.equal(result.planning.state,"existing_path_observed");
        assert.equal(result.points,null);
        assert.equal(result.planning.rounds,0);
        assert.deepEqual(result.existing_path.segment_ids,["placed"]);
        assert.deepEqual(result.existing_path.vertices,[start,end]);
    }
    eda.pcb_PrimitiveLine.getAll=nativeLine;records.pop();summaries.pop();
    let reads=0;
    eda.sys_FileManager.getDocumentSource=async()=>baseSource()+(++reads===2?'\n{"type":"CANVAS"}||{}|':'');
    r=await observe({input:q},"project",eda);
    assert.equal(r.issue,"pcb_changed");assert.equal(r.points,undefined);

    // LAYER metadata alone does not supply an edge. A missing native getter
    // must be distinguished from the absence of geometric records.
    const [edge]=records.splice(-1);
    record("LAYER","11",{layerId:11});
    const poly=eda.pcb_PrimitivePolyline,readPoly=poly.getAll;
    eda.sys_FileManager.getDocumentSource=async()=>baseSource();
    const rejected=async detail=>{
        const reply=await observe({input:q},"project",eda);
        assert.equal(reply.planning?.reason,"single_outline_unverified");
        assert.equal(reply.planning.detail,detail);
        assert.equal(reply.planning.states_examined,0);
        assert.equal(reply.points,null);
    };
    await rejected("outline_source_mismatch");
    poly.getAll=async()=>[];
    await rejected("outline_missing");
    summaries.push({type:"Polyline",primitiveId:"other",layerId:11,
        bbox:{left:0,right:120,top:80,bottom:0}});
    await rejected("outline_source_mismatch");
    summaries.pop();
    poly.getAll=async()=>{throw Error("native failure");};
    await rejected("outline_read_failed");
    poly.getAll=readPoly;
    records.push(edge,edge);
    await rejected("outline_structure_unverified");
    records.pop();
    records[records.length-1]=edge.replace('"L",120,0','"ARC",90,120,0');
    await rejected("outline_unsupported");
});
