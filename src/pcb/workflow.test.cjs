const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const readScript=name=>readFileSync(join(__dirname,"../editor",name),"utf8");
const scripts=["pcb_guard.js","source_guard.js","pcb_source.js","pcb_change.js","pcb_rebuild.js","pcb_route_guard.js","pcb_placement.js","pcb_route_constraints.js","pcb_workflow.js"];
const AsyncFunction=(async()=>{}).constructor;
const observe=new AsyncFunction("req","uuid","eda",scripts.map(readScript).join("\n"));
const getters=values=>Object.fromEntries(Object.entries(values).map(([k,v])=>["getState_"+k,()=>v]));
const point=(x,y)=>({x,y});
const track=(start,end,layer=1)=>({kind:"add_track",net:"G",layer,start,end,line_width:4,route_guard:true});
const via=at=>({kind:"add_via",net:"G",at,diameter:12,hole_diameter:6,route_guard:true});
const outlineFor=(fixture,path,nativePath=path)=>{
    fixture.row("POLY","edge",{polyType:"NORMAL",layerId:11,width:2,netName:"",path});
    fixture.eda.pcb_PrimitiveArc={getAll:async()=>[]};
    fixture.eda.pcb_PrimitivePolyline={getAll:async()=>[getters({PrimitiveId:"edge",PrimitiveType:"Polyline",Layer:11,
        Net:"",LineWidth:2,Polygon:{getSource:()=>nativePath}})]};
};
const gettersFor=store=>({getAll:async()=>store});

function board(){
    const lines=[],vias=[],pads=[],parts=[],summaries=[],source=[],items=new Map();
    const row=(t,id,d)=>source.push(JSON.stringify({type:t,id})+"||"+JSON.stringify(d)+"|");
    const document=()=>['{"type":"DOCHEAD"}||{"uuid":"b","docType":"PCB"}|','{"type":"CANVAS"}||{}|',...source].join("\n");
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:3,parentProjectUuid:"p",uuid:"b",tabId:"t"})},
        dmt_Pcb:{getCurrentPcbInfo:async()=>({uuid:"b",parentProjectUuid:"p"})},sys_FileManager:{getDocumentSource:async()=>document()},
        pcb_Layer:{getAllLayers:async()=>[1,2,12].map(id=>({id,type:id===12?"OTHER":"SIGNAL",locked:false,layerStatus:1}))},
        pcb_Net:{getAllNetsName:async()=>["G","X"]},pcb_Primitive:{findPrimitives:async({types})=>{
            const items=summaries.filter(s=>types.includes(s.type));return {items,hasMore:false,total:items.length};
        },getPrimitivesBBox:async([id])=>{
            const b=summaries.find(s=>s.primitiveId===id)?.bbox;
            return b?{minX:b.left,minY:b.bottom,maxX:b.right,maxY:b.top}:undefined;
        }},
        pcb_PrimitiveLine:gettersFor(lines),pcb_PrimitiveVia:gettersFor(vias),pcb_PrimitivePad:gettersFor(pads),
        pcb_PrimitiveComponent:{...gettersFor(parts),get:async id=>items.get(id)}};
    const box=(x,y,u,v)=>({left:Math.min(x,u),right:Math.max(x,u),top:Math.max(y,v),bottom:Math.min(y,v)});
    const line=(id,x,y,u,v,net="G",layer=1,sourceNet=net)=>{
        const d={startX:x,startY:y,endX:u,endY:v,width:4,netName:sourceNet,layerId:layer,locked:false,groupId:0};
        row("LINE",id,d);lines.push(getters({PrimitiveId:id,PrimitiveType:"Line",PrimitiveLock:false,Layer:layer,
            Net:net,StartX:x,StartY:y,EndX:u,EndY:v,LineWidth:4}));
        summaries.push({type:"Line",primitiveId:id,layerId:layer,net,bbox:box(x-2,y-2,u+2,v+2)});
    };
    const pad=(id,x,y,net="G",hole=null,layer=1)=>{
        row("PAD",id,{centerX:x,centerY:y,num:"1",layerId:layer,netName:net,defaultPad:{padType:"RECT",width:8,height:8},
            padOffsetX:0,padOffsetY:0,specialPad:[]});
        pads.push(getters({PrimitiveId:id,PrimitiveType:"Pad",Layer:layer,X:x,Y:y,Net:net,PadNumber:"1",Pad:["RECT",8,8],Hole:hole,
            PadType:0,SpecialPad:[],PrimitiveLock:false}));
        summaries.push({type:"Pad",primitiveId:id,net,layerId:layer,bbox:box(x-4,y-4,x+4,y+4)});
    };
    const component=(id,name,x,y,angle=0)=>{
        row("COMPONENT",id,{positionX:x,positionY:y,angle,layerId:1,locked:false,groupId:0});
        row("ATTR",id+"-D",{parentId:id,key:"Designator",value:name});
        summaries.push({type:"Component",primitiveId:id,layerId:1,net:"",bbox:box(x-5,y-5,x+5,y+5)});
        const p={...getters({PrimitiveId:id,PrimitiveType:"Component",PrimitiveLock:false,X:x,Y:y,Rotation:angle,
            Designator:name,Layer:1,Footprint:{uuid:"f"}}),getAllPins:async()=>[]};parts.push(p);items.set(id,p);return p;
    };
    const route=(changes,ids=[],layers=changes.map(c=>({from:c.layer??1,to:c.layer??2})))=>
        observe({input:{mode:"route",pcb_id:"b",changes,completed_ids:ids,route_layers:layers}},"p",eda);
    const placement=changes=>observe({input:{mode:"placement",pcb_id:"b",changes}},"p",eda);
    return {eda,row,lines,vias,pads,parts,summaries,component,line,pad,route,placement};
}

test("manual path offers one step without adopting coincident existing geometry; bound IDs are checked",async()=>{
    const f=board(),a=point(0,0),b=point(60,0),c=point(60,40);
    f.pad("first-pad",a.x,a.y);f.pad("last-pad",c.x,c.y,"G",null,2);
    const changes=[track(a,b),via(b),track(b,c,2)];
    const plan=await f.route(changes);
    assert.equal(plan.state,"ready");assert.equal(plan.next_index,0);
    assert.equal(plan.steps[0].planned_contacts[0].relation,"same_net_via_at_endpoint");
    f.line("placed",0,0,60,0);
    assert.equal((await f.route(changes)).state,"needs_binding");
    assert.equal((await f.route(changes,["wrong"])).state,"blocked");
    const remaining=await f.route(changes,["placed"]);
    assert.equal(remaining.steps[0].status,"bound");assert.equal(remaining.next_index,1);
    assert.equal((await f.route([changes[0]],["placed"])).state,"complete");
});

test("each step checks both requested pad owners and the full track width at the board edge",async()=>{
    const f=board(),a=point(10,10),b=point(45,10),c=point(80,10);
    f.pad("start",a.x,a.y);f.pad("end",c.x,c.y);
    outlineFor(f,[0,0,"L",100,0,100,40,0,40,0,0]);
    const constraints={start_pad:{pad_id:"start",at:a,layer:1},end_pad:{pad_id:"end",at:c,layer:1},min_outline_gap_mil:8};
    const changes=[track(a,b),track(b,c)].map(v=>({...v,route_constraints:constraints}));
    const first=await f.route(changes);
    assert.equal(first.state,"ready");
    for(const step of first.steps) {
        const r=step.route_constraints;assert.equal(r.met,true);
        assert.equal(r.start_pad.observed_net,"G");assert.equal(r.end_pad.observed_layer,1);
        assert.equal(r.outline.outline_id,"edge");assert.equal(r.outline.nominal_gap_mil,8);
    }
    for(const [patch,field,reason] of [
        [{end_pad:{...constraints.end_pad,component_id:"not-the-owner"}},"end_pad","pad_not_found_for_owner"],
        [{end_pad:{...constraints.end_pad,at:point(80,11)}},"end_pad","coordinate_mismatch"],
        [{end_pad:{...constraints.end_pad,layer:2}},"end_pad","layer_mismatch"],
        [{min_outline_gap_mil:8.001},"outline","copper_edge_below_requested_gap"]
    ]){
        const wrong=await f.route(changes.map(v=>({...v,route_constraints:{...constraints,...patch}})));
        assert.equal(wrong.state,"blocked");assert.equal(wrong.steps[0].route_constraints[field].reason,reason);
    }
});

test("a concave notch catches an outside middle; through via radius and unknown outlines are distinct",async()=>{
    const f=board(),path=[0,0,"L",100,0,100,100,65,100,65,35,35,35,35,100,0,100,0,0];
    outlineFor(f,path);
    const edge=(c,gap)=>({...c,route_constraints:{min_outline_gap_mil:gap}});
    const segment=track(point(15,70),point(85,70));
    let report=await f.route([edge(segment,0)]);
    assert.equal(report.steps[0].route_constraints.outline.reason,"centerline_touches_or_crosses_outline");
    report=await f.route([edge(via(point(15,70)),9)]);
    assert.equal(report.steps[0].route_constraints.outline.nominal_gap_mil,9);
    assert.equal(report.steps[0].route_constraints.outline.state,"met");
    report=await f.route([edge(via(point(15,70)),9.001)]);
    assert.equal(report.state,"blocked");
    const contradicted=board();
    outlineFor(contradicted,path,[0,0,"L",100,0,100,80,0,80,0,0]);
    report=await contradicted.route([edge(segment,0)]);
    assert.equal(report.steps[0].route_constraints.outline.state,"unverified");
    assert.equal(report.steps[0].route_constraints.outline.detail,"outline_source_mismatch");
    assert.equal((await contradicted.route([segment])).state,"ready");
});
test("manual route preserves the reason a real board outline could not be established",async()=>{
    const fixtures={
        outline_missing:f=>f.row("LAYER","11",{layerId:11}),
        outline_unsupported:f=>outlineFor(f,[0,0,"ARC",4,2,0,0]),
        outline_structure_unverified:f=>outlineFor(f,[0,0,"L",50,0,50,50]),
        outline_read_failed:f=>{f.eda.pcb_PrimitivePolyline.getAll=async()=>{throw Error("unavailable");};}
    };
    for(const [detail,configure] of Object.entries(fixtures)){
        const f=board();
        f.eda.pcb_PrimitiveArc=gettersFor([]);f.eda.pcb_PrimitivePolyline=gettersFor([]);
        configure(f);
        const r=await f.route([{...track(point(5,5),point(15,5)),route_constraints:{min_outline_gap_mil:0}}]);
        assert.equal(r.state,"blocked",detail);
        assert.equal(r.next_index,null);
        assert.deepEqual(r.steps[0].route_constraints.outline,{state:"unverified",reason:"single_outline_unverified",detail,
            requested_gap_mil:0,outline_id:null,vertex_count:0,nominal_gap_mil:null,basis:"copper_outer_edge_to_single_outline_centerline"});
    }
});
test("the real preview and apply both reject a stale remote endpoint before native create",async()=>{
    const f=board(),a=point(10,10),b=point(40,10),z=point(80,10);
    f.pad("end",z.x,z.y);
    const c={...track(a,b),route_constraints:{end_pad:{pad_id:"end",at:z,layer:1}}};
    const load=op=>new AsyncFunction("req","uuid","eda","version","friendlyName",
        [...scripts.slice(0,-1),op].map(readScript).join("\n"));
    const prepare=load("pcb_prepare.js"),apply=load("pcb_apply.js"),q={pcb_id:"b",change:c,save:false};
    f.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Fixture"})};
    let dispatched=0;
    f.eda.pcb_PrimitiveLine.create=async()=>{dispatched++;return null;};
    const prepared=await prepare({input:q},"p",f.eda,"test","Fixture");
    assert.equal(prepared.before,null);
    assert.equal(typeof prepared.guard,"string");
    const dispatch={...q,tab:prepared.tab,before:prepared.before,guard:prepared.guard,version:"test",
        route_constraints:prepared.route_constraints,expires:Math.floor(Date.now()/1000)+30};
    const altered=structuredClone(prepared.route_constraints);
    altered.end_pad.pad_number="changed";
    assert.equal((await apply({input:{...dispatch,route_constraints:altered}},"p",f.eda,"test","Fixture")).state,"rejected");
    // Only the getter moves. The document fingerprint and route segment stay the same.
    f.pads[0].getState_X=()=>z.x+1;
    assert.equal((await prepare({input:q},"p",f.eda,"test","Fixture")).issue,"pcb_route_constraints");
    const result=await apply({input:dispatch},"p",f.eda,"test","Fixture");
    assert.equal(result.state,"rejected");assert.equal(result.applied,false);assert.equal(dispatched,0);
});
test("guarded through vias recheck both routing signal layers even if only the native layer list changes",async()=>{
    const f=board(),all=f.eda.pcb_Layer.getAllLayers,base=await all();
    const signal={id:15,type:"SIGNAL",layerStatus:1,locked:false};
    let layers=[...base,signal],writes=0;
    f.eda.pcb_Layer.getAllLayers=async()=>layers;
    f.eda.pcb_PrimitiveVia.create=async()=>{writes++;return null;};
    f.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Fixture"})};
    const load=op=>new AsyncFunction("req","uuid","eda","version","friendlyName",[...scripts.slice(0,-1),op].map(readScript).join("\n"));
    const prepare=load("pcb_prepare.js"),apply=load("pcb_apply.js");
    const inspect=change=>prepare({input:{pcb_id:"b",change,save:false}},"p",f.eda,"test","Fixture");
    for(const [from_layer,to_layer] of [[1,15],[15,1]]){
        layers=[...base,signal];
        const change={...via(point(24,24)),route_transition:{from_layer,to_layer}};
        const plan=await inspect(change);
        assert.equal(typeof plan.guard,"string");
        const input={pcb_id:"b",change,save:false,tab:plan.tab,before:plan.before,guard:plan.guard,
            version:"test",expires:Math.floor(Date.now()/1000)+30};
        for(const unavailable of [[],[{...signal,layerStatus:0}],[{...signal,locked:true}],[{...signal,type:"PLANE"}]]){
            layers=[...base,...unavailable];
            assert.equal((await inspect(change)).issue,"pcb_layer_unavailable");
            assert.equal((await apply({input},"p",f.eda,"test","Fixture")).state,"rejected");
        }
    }
    layers=base;
    const independent={...via(point(24,24))};delete independent.route_guard;
    assert.equal(typeof (await inspect(independent)).guard,"string");
    assert.equal(writes,0);
});
test("a component pad binds through its selected native parent and exact source assignment",async()=>{
    const f=board(),a=point(10,10),b=point(60,10);
    const part={...getters({PrimitiveId:"component"}),getAllPins:async()=>[pad]};
    const pad=getters({PrimitiveId:"componentlocal",ParentComponentPrimitiveId:"component",Layer:1,Net:"G",X:a.x,Y:a.y,
        PadNumber:"01",Hole:null,Pad:["ELLIPSE",8,8],PadType:0,SpecialPad:[]});
    f.parts.push(part);
    f.row("COMPONENT","component",{layerId:1,positionX:0,positionY:0});
    f.row("PAD_NET",["PAD_NET","component","01","local"],{padNet:"G"});
    f.summaries.push({type:"ComponentPad",primitiveId:"componentlocal",componentId:"component",net:"G",layerId:1,
        bbox:{left:6,right:14+1e-14,top:14,bottom:6}});
    const c={...track(a,b),route_constraints:{start_pad:{pad_id:"componentlocal",component_id:"component",at:a,layer:1}}};
    const r=await f.route([c]);
    assert.equal(r.state,"ready");assert.equal(r.steps[0].route_constraints.start_pad.pad_number,"01");
    assert.equal(r.steps[0].route_constraints.start_pad.source_local_id,"local");
    const wrong={...c,route_constraints:{start_pad:{...c.route_constraints.start_pad,pad_id:"local"}}};
    assert.equal((await f.route([wrong])).steps[0].route_constraints.start_pad.reason,"pad_not_found_for_owner");
    delete c.route_constraints.start_pad.component_id;
    assert.equal((await f.route([c])).steps[0].route_constraints.start_pad.reason,"pad_not_found_for_owner");
    c.route_constraints.start_pad.component_id="component";
    f.summaries[0].bbox.right+=1e-4;
    assert.equal((await f.route([c])).steps[0].route_constraints.start_pad.reason,"pad_center_or_membership_unverified");
});

test("component via blocks another net and cannot serve as an added or completed via",async()=>{
    const f=board(),a=point(10,10),b=point(60,10);
    f.parts.push({...getters({PrimitiveId:"part"}),getAllPins:async()=>[]});
    f.row("COMPONENT","part",{layerId:1,positionX:100,positionY:100});
    f.row("PAD_NET",["PAD_NET","part","v","v"],{padNet:"G"});
    f.vias.push(getters({PrimitiveId:"partv",Net:"G",ViaType:0,X:a.x,Y:a.y,Diameter:12,HoleDiameter:6,PrimitiveLock:false}));
    f.summaries.push({type:"Via",primitiveId:"partv",componentId:"part",net:"G",layerId:12,
        bbox:{left:4,right:16,top:16,bottom:4}});
    let r=await f.route([track(a,b)]);
    assert.equal(r.state,"ready");
    assert.ok(r.steps[0].relations.some(x=>x.relation==="same_net_via_at_endpoint" && x.component_id==="part"));
    r=await f.route([{...track(a,b),net:"X"}]);
    assert.equal(r.state,"blocked");
    assert.ok(r.steps[0].relations.some(x=>x.relation==="other_or_unassigned_net_contact"));
    r=await f.route([via(a)]);
    assert.equal(r.state,"blocked");assert.deepEqual(r.steps[0].matching_ids,[]);
    assert.equal((await f.route([via(a)],["partv"])).steps[0].reason,"bound_id_missing_or_geometry_mismatch");
    f.summaries[0].componentId="elsewhere";
    assert.equal((await f.route([track(a,b)])).state,"blocked");
});

function routedPart(f,id,pins=[]){
    f.parts.push({...getters({PrimitiveId:id}),getAllPins:async()=>pins});
    f.row("COMPONENT",id,{layerId:1,positionX:0,positionY:0});
}

// The per-component and global APIs return different native types for one
// physical pad. Only the findPrimitives box has four-decimal geometry.
function roundedPinBoard(angle=0,sourceNet="G"){
    const f=board(),at=point(-12.4,40.8),id="Ulocal";
    const native={PrimitiveId:id,Layer:1,Net:"G",X:at.x,Y:at.y,Rotation:angle,PrimitiveLock:false,
        PadNumber:"01",Hole:null,Pad:["RECT",14.2,7.6,0],PadType:0,SpecialPad:[],
        Metallization:false,HoleOffsetX:0,HoleOffsetY:0,HoleRotation:0};
    const local=getters({...native,PrimitiveType:"ComponentPad",ParentComponentPrimitiveId:"U"});
    const global=getters({...native,PrimitiveType:"Pad"});
    f.parts.push({...getters({PrimitiveId:"U",PrimitiveType:"Component",PrimitiveLock:false,Layer:1}),
        getAllPins:async()=>[local]});
    f.row("COMPONENT","U",{layerId:1,positionX:0,positionY:0,locked:false});
    f.pads.push(global);
    const mapping=net=>f.row("PAD_NET",JSON.stringify(["PAD_NET","U","01","local"]),{padNet:net});
    mapping(sourceNet);
    const summary={primitiveId:id,type:"ComponentPad",layerId:1,componentId:"U",net:"G"};
    f.summaries.push(summary);
    const bounds=(cx=-12.3666,cy=40.7781,w=14.2398,h=7.5664)=>{
        const v=n=>Number(n.toFixed(4));
        summary.bbox={left:v(cx-w/2),right:v(cx+w/2),bottom:v(cy-h/2),top:v(cy+h/2)};
    };
    if(angle%180===0)bounds();else bounds(-12.3666,40.7781,7.5664,14.2398);
    const change=(start=at,limits={})=>({...track(start,point(60,start.y)),
        route_constraints:{start_pad:{pad_id:id,component_id:"U",at:start,layer:1},...limits}});
    return {f,at,id,local,global,summary,bounds,mapping,change};
}

test("rounded native component-pad bounds corroborate the unrounded getter endpoint at orthogonal turns",async()=>{
    for(const angle of [0,90,180,270]){
        const {f,at,change}=roundedPinBoard(angle);
        const plan=await f.route([change()]);
        assert.equal(plan.state,"ready",String(angle));
        const step=plan.steps[0],anchor=step.route_constraints.start_pad;
        assert.deepEqual([anchor.state,anchor.component_id,anchor.pad_number,anchor.source_local_id],["met","U","01","local"]);
        assert.deepEqual(anchor.observed_at,at);assert.deepEqual(step.geometry.start,at);
        assert.equal(step.relation_count,1);
        assert.equal(step.relations[0].relation,"same_net_solid_pad_center");
    }
    const {f,at,change,global,bounds}=roundedPinBoard();
    global.getState_ParentComponentPrimitiveId=()=>"U";
    bounds(at.x,at.y,14.2,7.6);
    assert.equal((await f.route([change()])).state,"ready");
});

test("rounded membership requires unique native/source identities and compatible geometry on both sides",async()=>{
    const cases={
        null_global_parent:q=>{q.global.getState_ParentComponentPrimitiveId=()=>null;},
        undefined_parent_result:q=>{q.global.getState_ParentComponentPrimitiveId=()=>undefined;},
        conflicting_global_parent:q=>{q.global.getState_ParentComponentPrimitiveId=()=>"V";},
        missing_local_parent:q=>{delete q.local.getState_ParentComponentPrimitiveId;},
        global_kind:q=>{q.global.getState_PrimitiveType=()=>"ComponentPad";},
        global_lock:q=>{q.global.getState_PrimitiveLock=()=>true;},
        wrong_global_size:q=>{q.global.getState_Pad=()=>["RECT",14.3,7.6,0];},
        wrong_global_angle:q=>{q.global.getState_Rotation=()=>90;},
        wrong_global_hole:q=>{q.global.getState_Hole=()=>["ROUND",1];},
        wrong_global_number:q=>{q.global.getState_PadNumber=()=>"1";},
        duplicate_global:q=>{q.f.pads.push({...q.global});},
        duplicate_local:q=>{q.f.parts[0].getAllPins=async()=>[q.local,{...q.local}];},
        duplicate_source:q=>q.mapping("G"),
        duplicate_spatial:q=>{q.f.summaries.push({...q.summary});},
        wrong_spatial_owner:q=>{q.summary.componentId="V";},
        wrong_spatial_net:q=>{q.summary.net="X";},
        wrong_global_net:q=>{q.global.getState_Net=()=>"X";},
        nonorthogonal:q=>{q.local.getState_Rotation=q.global.getState_Rotation=()=>45;},
        nonorthogonal_bounds:q=>q.bounds(-12.3666,40.7781,7.5664,14.2398),
        center_outside_bucket:q=>q.bounds(-12.3498),
        size_outside_bucket:q=>q.bounds(-12.3666,40.7781,14.2502),
        exact_center_wrong_size:q=>q.bounds(-12.4,40.8,14.2502),
        exact_center_wrong_orientation:q=>q.bounds(-12.4,40.8,7.6,14.2),
        center_half_tie:q=>q.bounds(-12.3666,40.75),
        size_half_tie:q=>q.bounds(-12.3666,40.7781,14.15)
    };
    for(const [why,alter] of Object.entries(cases)){
        const q=roundedPinBoard();alter(q);
        const plan=await q.f.route([q.change()]);
        assert.ok(plan.state==="blocked" || typeof plan.issue==="string",why);
        assert.ok(plan.next_index==null,why);
    }
    const q=roundedPinBoard(0,"X");
    const plan=await q.f.route([q.change()]);
    assert.ok(plan.state==="blocked" || typeof plan.issue==="string");
    assert.ok(plan.next_index==null);
});

test("component-pad display precision cannot move a submitted point, clear a via drill or reduce copper spacing",async()=>{
    const {f,at,change}=roundedPinBoard();
    for(const changed of [point(-12.3666,40.7781),point(at.x+1e-12,at.y)]){
        const plan=await f.route([change(changed)]);
        assert.equal(plan.state,"blocked");
        const step=plan.steps[0],anchor=step.route_constraints.start_pad;
        assert.equal(anchor.reason,"coordinate_mismatch");
        assert.deepEqual(anchor.observed_at,at);
        assert.deepEqual(step.geometry.start,changed);
    }
    const ring=await f.route([via(at)]);
    assert.equal(ring.state,"blocked");
    assert.ok(ring.steps[0].relations.some(r=>r.relation==="via_pad_annulus_contact_unproven"));
    f.line("other-net",at.x,at.y+10,60,at.y+10,"X");
    for(const [gap,state] of [[6,"met"],[6.001,"blocked"]]){
        const plan=await f.route([change(at,{min_foreign_copper_gap_mil:gap})]);
        assert.equal(plan.steps[0].route_constraints.foreign_copper.state,state);
        assert.equal(plan.state,state==="met"?"ready":"blocked");
    }
});

test("a concentric via must reach corroborated pad copper outside the drill, including on an intermediate layer",async()=>{
    const f=board(),at=point(20,20),change={...via(at),diameter:20,hole_diameter:12};
    let shape=["ELLIPSE",8,8],angle=0;
    const pad=getters({PrimitiveId:"Ux",ParentComponentPrimitiveId:"U",Layer:1,Net:"G",X:20,Y:20,
        PadNumber:"1",Hole:null,PadType:0,SpecialPad:[]});
    pad.getState_Pad=()=>shape;pad.getState_Rotation=()=>angle;
    routedPart(f,"U",[pad]);f.row("PAD_NET",["PAD_NET","U","1","x"],{padNet:"G"});
    const summary={type:"ComponentPad",primitiveId:"Ux",componentId:"U",net:"G",layerId:1};
    f.summaries.push(summary);
    const size=(w,h)=>summary.bbox={left:20-w/2,right:20+w/2,top:20+h/2,bottom:20-h/2};
    for(const d of [8,12,16]){
        shape=["ELLIPSE",d,d];size(d,d);
        const report=await f.route([change]);
        assert.equal(report.state,d===16?"ready":"blocked");
        assert.equal(report.steps[0].relations[0].relation,d===16?
            "same_net_via_at_solid_pad_center":"via_pad_annulus_contact_unproven");
    }
    // A long narrow solid pad reaches the ring even when its short side does not.
    shape=["OVAL",18,4];angle=45;
    const projected=4+14/Math.sqrt(2);size(projected,projected);
    assert.equal((await f.route([change])).state,"ready");
    size(8,8);
    assert.equal((await f.route([change])).state,"blocked");
    assert.equal((await f.route([track(at,point(80,20))])).state,"ready");
    // The requested top-bottom tracks can be absent; every signal layer occupied by a through via still counts.
    shape=["ELLIPSE",8,8];size(8,8);summary.layerId=15;pad.getState_Layer=()=>15;
    const layers=f.eda.pcb_Layer.getAllLayers;
    f.eda.pcb_Layer.getAllLayers=async()=>[...await layers(),{id:15,type:"SIGNAL",locked:false,layerStatus:1}];
    const report=await f.route([track(point(0,20),at),change,track(at,point(40,20),2)]);
    assert.equal(report.state,"blocked");
    assert.equal(report.steps[1].relations[0].relation,"via_pad_annulus_contact_unproven");
});

test("board pad dimensions and the live native shape must still agree immediately before dispatch",async()=>{
    const f=board(),at=point(10,10),change={...via(at),diameter:12,hole_diameter:6};
    f.pad("P",10,10);
    const load=op=>new AsyncFunction("req","uuid","eda","version","friendlyName",
        [...scripts.slice(0,-1),op].map(readScript).join("\n"));
    f.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Fixture"})};
    const q={pcb_id:"b",change,save:false};
    let writes=0;f.eda.pcb_PrimitiveVia.create=async()=>{writes++;};
    const prepare=load("pcb_prepare.js"),before=await prepare({input:q},"p",f.eda,"v","Fixture");
    assert.equal(typeof before.guard,"string");
    f.pads[0].getState_Pad=()=>["RECT",16,16];
    assert.equal((await prepare({input:q},"p",f.eda,"v","Fixture")).issue,"pcb_route_uncertain");
    const actual=await load("pcb_apply.js")({input:{...q,before:before.before,guard:before.guard,tab:before.tab,
        version:"v",expires:Math.floor(Date.now()/1000)+30}},"p",f.eda,"v","Fixture");
    assert.equal(actual.state,"rejected");assert.equal(writes,0);
});

test("ordinary routes require independent evidence for contact at the reported pad center",async()=>{
    const f=board(),start=point(9,4.5),c={...track(start,point(60,4.5)),line_width:1};
    const id="Ulocal",pad=getters({PrimitiveId:id,ParentComponentPrimitiveId:"U",Layer:1,Net:"G",X:9,Y:4.5,
        PadNumber:"1",Hole:null,Pad:["ELLIPSE",20,10],PadType:0,SpecialPad:[]});
    routedPart(f,"U",[pad]);
    f.row("PAD_NET",["PAD_NET","U","1","local"],{padNet:"G"});
    const summary={type:"ComponentPad",primitiveId:id,componentId:"U",net:"G",layerId:1,
        bbox:{left:-10,right:10,bottom:-5,top:5}};
    f.summaries.push(summary);
    // The getter is in the corner of the envelope, outside the observed ellipse.
    let r=await f.route([c]);
    assert.equal(r.state,"blocked");assert.equal(r.steps[0].relations[0].relation,"pad_copper_contact_unproven");
    assert.equal((await f.route([track(point(100,100),point(180,100))])).state,"ready");
    summary.bbox={left:-100,right:-80,bottom:-50,top:-40};
    assert.equal((await f.route([c])).state,"blocked"); // getter endpoint outside the conflicting box
    summary.bbox={left:-1,right:19,bottom:-0.5,top:9.5};
    r=await f.route([c]);assert.equal(r.state,"ready");assert.equal(r.steps[0].relations[0].relation,"same_net_solid_pad_center");
});

test("unobserved mapped terminals block unbounded contact but use corroborated spatial envelopes on the correct layers",async()=>{
    const f=board(),c=track(point(0,0),point(60,0)),strict={...c,route_constraints:{min_foreign_copper_gap_mil:4}};
    routedPart(f,"U");
    f.row("PAD_NET",["PAD_NET","U","1","local"],{padNet:"X"});
    let r=await f.route([c]);
    assert.equal(r.state,"blocked");assert.equal(r.next_index,null);
    assert.deepEqual(r.steps[0].relations,[{id:"Ulocal",type:"PAD_NET",component_id:"U",source_local_id:"local",
        pad_number:"1",net:"X",layer:null,relation:"terminal_location_unverified",blocks_preview:true}]);
    // The source has no position; one independently identified spatial row gives an exclusion envelope only.
    const s={type:"ComponentPad",primitiveId:"Ulocal",componentId:"U",net:"X",layerId:1,bbox:{left:10,right:20,bottom:30,top:40}};
    f.summaries.push(s);
    assert.equal((await f.route([c])).state,"ready");assert.equal((await f.route([strict])).state,"ready");
    s.bbox={left:10,right:20,bottom:4,top:10};
    assert.equal((await f.route([c])).state,"ready");assert.equal((await f.route([strict])).state,"blocked");
    s.bbox={left:10,right:20,bottom:-5,top:5};
    r=await f.route([c]);assert.equal(r.steps[0].relations[0].relation,"unverified_terminal_in_envelope");
    s.layerId=2;assert.equal((await f.route([c])).state,"ready");
    assert.equal((await f.route([via(point(15,0))])).state,"blocked");
    // A list item without bounds can use an individual native box of the exact instance.
    s.layerId=1;s.bbox=null;
    let boxCalls=0;f.eda.pcb_Primitive.getPrimitivesBBox=async ids=>{
        boxCalls++;assert.deepEqual(ids,["Ulocal"]);return {minX:10,maxX:20,minY:30,maxY:40};
    };
    assert.equal((await f.route([strict])).state,"ready");assert.equal(boxCalls,1);
    s.componentId="someone_else";
    assert.equal((await f.route([c])).state,"blocked");assert.equal(boxCalls,1);
});

test("loss of a mapped terminal's only native location rejects the ordinary preview handoff before creation",async()=>{
    const f=board(),c=track(point(0,0),point(60,0));
    routedPart(f,"U");
    f.row("PAD_NET",["PAD_NET","U","7","p"],{padNet:"X"});
    f.summaries.push({type:"Pad",primitiveId:"Up",componentId:"U",layerId:1,net:"X",bbox:{left:90,right:110,bottom:80,top:90}});
    const load=op=>new AsyncFunction("req","uuid","eda","version","friendlyName",
        [...scripts.slice(0,-1),op].map(readScript).join("\n"));
    const q={pcb_id:"b",change:c,save:false};
    f.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Fixture"})};
    let writes=0;f.eda.pcb_PrimitiveLine.create=async()=>{writes++;};
    const prepared=await load("pcb_prepare.js")({input:q},"p",f.eda,"v","Fixture");assert.equal(prepared.before,null);
    f.summaries.pop();
    assert.equal((await load("pcb_prepare.js")({input:q},"p",f.eda,"v","Fixture")).issue,"pcb_route_uncertain");
    const reply=await load("pcb_apply.js")({input:{...q,tab:prepared.tab,before:prepared.before,guard:prepared.guard,
        version:"v",expires:Math.floor(Date.now()/1000)+30}},"p",f.eda,"v","Fixture");
    assert.equal(reply.state,"rejected");assert.equal(writes,0);
});

test("large pin inventories and independently identifiable board-pad getters do not block distant routes",async()=>{
    const f=board(),pins=[];
    routedPart(f,"U",pins);
    for(let i=0;i<187;i++){
        const local="p"+i,id="U"+local,n=String(i+1),x=1000+25*i;
        const p=getters({PrimitiveId:id,PrimitiveType:"Pad",ParentComponentPrimitiveId:"U",Layer:1,Net:"X",X:x,Y:20,
            PadNumber:n,Hole:null,Pad:["RECT",8,8],PadType:0,SpecialPad:[]});
        f.row("PAD_NET",["PAD_NET","U",n,local],{padNet:"X"});
        if(i<180)pins.push(p);
        if(i===186)f.pads.push(p);
        else f.summaries.push({primitiveId:id,type:"Pad",componentId:"U",layerId:1,net:"X",
            bbox:{left:x-4,right:x+4,bottom:16,top:24}});
    }
    let calls=0;
    f.eda.pcb_Primitive.getPrimitivesBBox=async ids=>{
        calls++;assert.deepEqual(ids,["Up186"]);return {minX:5646,maxX:5654,minY:16,maxY:24};
    };
    const clear=track(point(0,0),point(60,0)),r=await f.route([clear]);
    assert.equal(r.state,"ready");assert.equal(calls,1);assert.equal(r.steps[0].relation_count,0);
    const near=await f.route([track(point(5640,20),point(5660,20))]);
    assert.equal(near.state,"blocked");assert.equal(near.steps[0].relations[0].id,"Up186");
});

test("explicit placement limit checks intermediate and final order; defaults preserve advisory overlap and margin",async()=>{
    const f=board();f.component("a","U1",10,10);f.component("b","U2",50,10);f.component("u","J1",130,10);
    const move=(id,designator,x,to)=>({kind:"move_component",id,expected_pose:{at:point(x,10),rotation:0,layer:1,designator},
        at:point(to,10),rotation:0});
    const poly=[0,0,"L",150,0,150,50,0,50,0,0];
    f.row("POLY","border",{polyType:"NORMAL",layerId:11,width:2,netName:null,path:poly});
    f.eda.pcb_PrimitiveArc={getAll:async()=>[]};
    f.eda.pcb_PrimitivePolyline={getAll:async()=>[getters({PrimitiveId:"border",PrimitiveType:"Polyline",Layer:11,
        Net:null,LineWidth:2,Polygon:{getSource:()=>poly}})]};
    const changes=[move("a","U1",10,50),move("b","U2",50,80)];
    const advisory=await f.placement(changes),report=advisory.steps[0].clearance;
    assert.equal(advisory.state,"ready");assert.equal(report.target_basis,"translated_native_box");
    assert.equal(report.phases[0].overlaps,1);assert.equal(report.phases[1].overlaps,0);
    assert.equal(report.outline.signed_margin_mil,5);
    const strict=changes.map(c=>({...c,placement_limits:{min_component_gap_mil:0,min_outline_gap_mil:5}}));
    const stopped=await f.placement(strict);assert.equal(stopped.state,"blocked");
    assert.equal(stopped.steps[0].clearance.phases[0].result,"violated");
    assert.equal(stopped.steps[0].clearance.phases[1].result,"within_requested_box_limit");
    const rotation=await f.placement([{...move("a","U1",10,20),rotation:90,placement_limits:{min_outline_gap_mil:1}}]);
    assert.equal(rotation.state,"blocked");assert.equal(rotation.steps[0].clearance.outline.result,"unverified");
    const outside=await f.placement([{...move("b","U2",50,151),placement_limits:{min_outline_gap_mil:0}}]);
    assert.equal(outside.steps[0].clearance.outline.signed_margin_mil,-6);assert.equal(outside.state,"blocked");
    const other=f.summaries.find(s=>s.primitiveId==="u");
    for(const value of [null,"",false]){
        other.bbox={left:value,right:19,bottom:-80,top:-30};
        const unsafe=await f.placement([{...move("a","U1",10,20),placement_limits:{min_component_gap_mil:1}}]);
        assert.equal(unsafe.state,"blocked");
        assert.equal(unsafe.steps[0].clearance.phases[0].result,"unverified");
    }
    delete other.bbox;
    const missing=await f.placement([{...move("a","U1",10,20),placement_limits:{min_component_gap_mil:1}}]);
    assert.equal(missing.state,"blocked");assert.equal(missing.steps[0].clearance.phases[0].result,"unverified");
});

test("foreign-net contact, same-net interior split, unverified drill and near curved copper block; different layers do not",async()=>{
    const a=point(0,0),b=point(80,0),c=[track(a,b)];
    for(const [setup,reason] of [
        [f=>f.line("cross",30,-10,30,10,"X"),"other_or_unassigned_net_contact"],
        [f=>f.line("touch",30,0,30,10),"same_layer_crossing_or_split"],
        [f=>f.line("stale",80,0,100,0,"G",1,"X"),"source_or_native_conflict"],
        [f=>f.pad("hole",80,0,"G",["ROUND",4]),"pad_copper_contact_unproven"],
        [f=>f.pad("P",80,0,"X"),"other_net_pad_in_envelope"],
        [f=>{f.summaries.push({type:"Arc",primitiveId:"arc",net:"G",layerId:1,bbox:{left:30,right:40,top:6,bottom:-2}});},
            "unmodeled_primitive_in_envelope"]]) {
        const f=board();setup(f);const plan=await f.route(c);
        assert.equal(plan.state,"blocked");assert.ok(plan.steps[0].relations.some(r=>r.relation===reason));
    }
    const f=board();f.line("bottom",30,-10,30,10,"X",2);f.pad("same",80,0);
    const approved=await f.route(c);
    assert.equal(approved.state,"ready");assert.ok(approved.steps[0].relations.some(r=>r.relation==="same_net_solid_pad_center"));
    assert.equal((await f.route([via(point(30,0))])).state,"blocked");
});

test("requested foreign-copper gap uses both stroke radii, allows equality and checks through vias across signal layers",async()=>{
    const f=board(),c=track(point(0,0),point(50,0));
    const limited=(step,gap)=>({...step,route_constraints:{min_foreign_copper_gap_mil:gap}});
    f.line("parallel",0,10,50,10,"X");
    f.line("same",0,-7,50,-7,"G");
    let r=await f.route([c]);
    assert.equal(r.state,"ready");assert.equal(r.steps[0].route_constraints,undefined);
    r=await f.route([limited(c,6)]);
    assert.equal(r.state,"ready");assert.equal(r.steps[0].route_constraints.foreign_copper.state,"met");
    r=await f.route([limited(c,6.001)]);
    const gap=r.steps[0].route_constraints.foreign_copper;
    assert.equal(r.state,"blocked");assert.equal(r.next_index,null);assert.equal(gap.below_minimum,1);
    assert.equal(gap.examples[0].id,"parallel");assert.equal(gap.examples[0].nominal_gap_mil,6);
    const bottom=board();
    bottom.line("bottom",0,10,50,10,"X",2);
    assert.equal((await bottom.route([limited(c,7)])).state,"ready");
    r=await bottom.route([limited(via(point(25,0)),3)]);
    assert.equal(r.state,"blocked");assert.equal(r.steps[0].route_constraints.foreign_copper.examples[0].nominal_gap_mil,2);
});

test("parallel tracks keep an exact transverse gap when only the foreign longitudinal endpoint differs",async()=>{
    for(const vertical of [false,true]){
        const p=(along,across)=>vertical?point(across,along):point(along,across);
        const f=board(),end=p(100+1e-13,0);
        f.line("first-lane",0,0,end.x,end.y,"X");
        f.lines[0][vertical?"getState_EndY":"getState_EndX"]=()=>100;
        const observe=async(from,to,gap)=>{
            const r=await f.route([{...track(from,to),route_constraints:{min_foreign_copper_gap_mil:gap}}]);
            return r.steps[0].route_constraints.foreign_copper;
        };
        for(const side of [-10,10]){
            const e=await observe(p(0,side),p(100,side),6);
            assert.equal(e.state,"met");assert.equal(e.envelope_exclusions,1);assert.equal(e.modeled_pairs,0);
            assert.notEqual((await observe(p(0,side),p(100,side),6.001)).state,"met");
        }
        assert.notEqual((await observe(p(0,10),p(100,9.999),6)).state,"met");
        const edge=vertical?"right":"top";f.summaries[0].bbox[edge]=2.001;
        assert.notEqual((await observe(p(0,10),p(100,10),6)).state,"met");
        f.summaries[0].bbox[edge]=2;
        f.lines[0][vertical?"getState_StartX":"getState_StartY"]=()=>4e-16;
        assert.notEqual((await observe(p(0,10),p(100,10),6)).state,"met");
    }
});

test("missing component inventory and curved or disagreeing spatial observations cannot release a strict route",async()=>{
    const f=board(),c={...track(point(0,0),point(60,0)),route_constraints:{min_foreign_copper_gap_mil:6}};
    for(let i=0;i<10;i++)f.summaries.push({type:"Arc",primitiveId:"arc"+i,net:"X",layerId:1,bbox:{left:10,right:12,bottom:7,top:9}});
    f.summaries.push({type:"Fill",primitiveId:"far",net:"X",layerId:1,bbox:{left:0,right:50,bottom:80,top:90}});
    let r=await f.route([c]),e=r.steps[0].route_constraints.foreign_copper;
    assert.equal(r.next_index,null);assert.equal(e.state,"unverified");assert.equal(e.unverified_candidates,10);
    assert.equal(e.examples.length,8);assert.equal(e.examples_omitted,2);assert.equal(e.envelope_exclusions,1);
    assert.ok(e.examples.every(x=>x.nominal_gap_mil===null));
    const mismatch=board();
    mismatch.line("foreign",0,40,60,40,"X");mismatch.summaries[0].bbox.bottom=7;
    r=await mismatch.route([c]);
    assert.equal(r.steps[0].route_constraints.foreign_copper.examples[0].reason,"possible_copper_in_envelope");
    const missing=board();
    missing.row("COMPONENT","unobserved",{positionX:0,positionY:20,angle:0,layerId:1});
    r=await missing.route([c]);
    assert.equal(r.state,"blocked");assert.equal(r.steps[0].route_constraints.foreign_copper.state,"unverified");
});

test("contradictory independent line envelopes block their own locations but leave the corridor between them available",async()=>{
    for(const net of ["G","X"]){
        const f=board();
        f.line("displaced",0,0,10,0,net);
        f.summaries[0].bbox={left:98,right:112,bottom:98,top:102};
        const near=track(point(102,90),point(102,110)),middle=track(point(50,40),point(50,60));
        for(const constraints of [undefined,{min_foreign_copper_gap_mil:3}]){
            const add=c=>constraints?{...c,route_constraints:constraints}:c;
            const blocked=await f.route([add(near)]);
            assert.equal(blocked.state,"blocked");
            assert.ok(blocked.steps[0].relations.some(r=>r.relation==="source_or_native_conflict"));
            assert.equal((await f.route([add(middle)])).state,"ready");
        }
        if(net==="G")assert.equal((await f.route([track(point(0,0),point(10,0))],["displaced"])).state,"blocked");
    }
    const good=board(),c=track(point(10,0),point(10,20));good.line("terminal",0,0,10,0);
    for(const bbox of [{left:0,right:10,top:0,bottom:0},{left:-2,right:12+1e-14,bottom:-2,top:2}]){
        good.summaries[0].bbox=bbox;
        assert.equal((await good.route([c])).state,"ready");
    }
    const drilled=board(),center=point(10,10);
    drilled.row("VIA","hole",{viaType:"NORMAL",unusedInnerLayers:[],centerX:10,centerY:10,netName:"G",
        viaDiameter:12,holeDiameter:6,locked:false,groupId:0});
    drilled.vias.push(getters({PrimitiveId:"hole",Net:"G",ViaType:0,X:10,Y:10,Diameter:12,HoleDiameter:6,PrimitiveLock:false}));
    drilled.summaries.push({type:"Via",primitiveId:"hole",net:"G",layerId:12,bbox:{left:4,right:16+1e-14,top:16,bottom:4}});
    assert.equal((await drilled.route([via(center)],["hole"])).state,"complete");
    drilled.summaries[0].bbox={left:94,right:106,top:106,bottom:94};
    assert.equal((await drilled.route([via(center)],["hole"])).state,"blocked");
    assert.equal((await drilled.route([track(point(100,90),point(100,110),2)])).state,"blocked");
});

test("new nearby copper with an unverified edge prevents constrained preview and dispatch without a board-source change",async()=>{
    const f=board(),c={...track(point(0,0),point(50,0)),route_constraints:{min_foreign_copper_gap_mil:8}};
    const load=name=>new AsyncFunction("req","uuid","eda","version","friendlyName",[...scripts.slice(0,-1),name].map(readScript).join("\n"));
    const prepare=load("pcb_prepare.js"),apply=load("pcb_apply.js"),q={pcb_id:"b",change:c,save:false};
    f.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Fixture"})};
    let writes=0;f.eda.pcb_PrimitiveLine.create=async()=>{writes++;return null;};
    const prepared=await prepare({input:q},"p",f.eda,"test","Fixture");
    assert.equal(prepared.route_constraints.foreign_copper.state,"met");
    f.summaries.push({type:"Arc",primitiveId:"nearby",net:"X",layerId:1,bbox:{left:5,right:10,bottom:7,top:9}});
    assert.equal((await prepare({input:q},"p",f.eda,"test","Fixture")).issue,"pcb_route_constraints");
    const result=await apply({input:{...q,tab:prepared.tab,before:prepared.before,guard:prepared.guard,
        route_constraints:prepared.route_constraints,version:"test",expires:Math.floor(Date.now()/1000)+30}},"p",f.eda,"test","Fixture");
    assert.equal(result.state,"rejected");assert.equal(writes,0);
});

test("future path intersections and distant off-diagonal envelopes are distinguished before any dispatch",async()=>{
    const f=board(),p=point;
    assert.equal((await f.route([track(p(0,0),p(40,40)),track(p(40,40),p(0,40)),track(p(0,40),p(40,0))])).state,"blocked");
    f.summaries.push({type:"Arc",primitiveId:"distant",net:"X",layerId:1,bbox:{left:0,right:4,top:60,bottom:55}});
    assert.equal((await f.route([track(p(0,0),p(100,100))])).state,"ready");
});

test("a newly reported foreign pad blocks single-step apply before the native create even while board source is unchanged",async()=>{
    const f=board(),c=track(point(0,0),point(50,0));
    assert.equal((await f.route([c])).state,"ready");
    f.pads.push(getters({PrimitiveId:"unexpected",PrimitiveType:"Pad",Layer:1,X:50,Y:0,Net:"X",PadNumber:"1",Hole:null,
        Pad:["RECT",10,10],SpecialPad:[],PadType:0}));
    f.summaries.push({type:"Pad",primitiveId:"unexpected",layerId:1,net:"X",bbox:{left:45,right:55,top:5,bottom:-5}});
    let writes=0;f.eda.pcb_PrimitiveLine.create=async()=>{writes++;};f.eda.pcb_Document={save:async()=>{writes++;}};
    f.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"project"})};
    const src=await f.eda.sys_FileManager.getDocumentSource();
    const guard=new Function("src",readScript("source_guard.js")+"\nreturn guardSource(src,'b','PCB');")(src);
    const apply=new AsyncFunction("req","uuid","friendlyName","version","eda",scripts.slice(0,-1).map(readScript).join("\n")+"\n"+readScript("pcb_apply.js"));
    const result=await apply({input:{pcb_id:"b",tab:"t",version:"v",guard,expires:Date.now()/1000+60,
        save:false,change:c,before:null}},"p","project","v",f.eda);
    assert.equal(result.state,"rejected");assert.equal(result.accepted,false);assert.equal(writes,0);
});

test("placement uses exact source and getter for each ID, rechecks and never infers who moved or saved it",async()=>{
    const f=board();const a=f.component("A","U1",10,20),b=f.component("B","U2",25,35);
    const move=(id,designator,from,to)=>({kind:"move_component",id,at:to,rotation:90,expected_pose:{at:from,rotation:0,layer:1,designator}});
    const changes=[move("A","U1",point(10,20),point(50,60)),move("B","U2",point(25,35),point(90,80))];
    let plan=await f.placement(changes);
    assert.equal(plan.state,"ready");assert.equal(plan.next_index,0);
    a.getState_X=()=>11;assert.equal((await f.placement(changes)).state,"blocked");
    a.getState_X=()=>10;b.getState_Designator=()=>"U3";assert.equal((await f.placement(changes)).state,"blocked");
    b.getState_Designator=()=>"U2";
    const different=f.eda.pcb_PrimitiveComponent.get;let calls=0;
    f.eda.pcb_PrimitiveComponent.get=async id=>{if(++calls>2) return undefined;return different(id);};
    plan=await f.placement(changes);assert.equal(plan.issue,"workflow_unavailable");
});

test("placement tolerates native coordinate roundoff for the moved and stationary parts only",async()=>{
    const f=board(),x=1000,peerX=2000;
    f.component("a","U1",x+2**-43,10).getState_X=()=>x;
    const peer=f.component("b","U2",peerX+2**-42,10);
    peer.getState_X=()=>peerX;
    const change={kind:"move_component",id:"a",at:point(1100,10),rotation:0,
        expected_pose:{at:point(x,10),rotation:0,layer:1,designator:"U1"},placement_limits:{min_component_gap_mil:10}};
    const ready=await f.placement([change]);
    assert.equal(ready.state,"ready");
    assert.equal(ready.steps[0].clearance.phases[0].compared,1);
    assert.equal(ready.steps[0].clearance.phases[0].unverified,0);

    const wrongPose={...change,expected_pose:{...change.expected_pose,at:point(x+2**-43,10)}};
    assert.equal((await f.placement([wrongPose])).steps[0].reason,"source_getter_or_starting_pose_mismatch");
    peer.getState_X=()=>peerX+0.01;
    const blocked=await f.placement([change]);
    assert.equal(blocked.state,"blocked");
    assert.equal(blocked.steps[0].clearance.phases[0].unverified,1);
});

test("grouped poured copper blocks nearby routes on its own layer; only confirmed empty groups are skipped",async()=>{
    const path=[10,-6,"L",30,-6,30,6,10,6,10,-6],child={id:"island",fill:true,strokeWidth:0,path:[path]};
    const setup=(empty=false)=>{
        const f=board(),owner="boundary";
        f.row("POUR",owner,{layerId:1,netName:"X",path:[path]});
        f.row("POURED",JSON.stringify(["POURED",owner]),{pourFill:empty?[]:[child]});
        const fill={id:child.id,fill:true,lineWidth:0,path:{getSource:()=>path}};
        const native=getters({PrimitiveId:owner,PrimitiveType:"Poured",PourPrimitiveId:owner,Layer:1,PourFills:empty?[]:[fill]});
        f.eda.pcb_PrimitivePoured=gettersFor([native]);
        f.summaries.push({type:"Poured",primitiveId:owner,layerId:1,net:"X",bbox:empty?null:{left:10,right:30,bottom:-6,top:6}});
        return {f,native,fill};
    };
    const route=(f,y,layer)=>f.route([{...track(point(0,y),point(50,y),layer),
        route_constraints:{min_foreign_copper_gap_mil:2}}]);
    const {f,native,fill}=setup();
    assert.equal((await route(f,40,1)).state,"ready");
    assert.equal((await route(f,0,2)).state,"ready");
    const touching=await route(f,0,1);
    assert.equal(touching.state,"blocked");
    assert.deepEqual(touching.steps[0].relations.map(x=>[x.type,x.id,x.layer]),[["Poured","boundary",1]]);
    assert.equal(touching.steps[0].route_constraints.foreign_copper.state,"unverified");
    native.getState_PourFills=()=>[{...fill,id:"different"}];
    assert.equal((await route(f,40,1)).state,"blocked");
    const empty=setup(true);
    assert.equal((await route(empty.f,0,1)).state,"ready");
    empty.native.getState_PourFills=()=>[fill];
    assert.equal((await route(empty.f,0,1)).state,"blocked");
});

function multiIslandBoard({layers=[15,16],count=21,arc=true,alter=()=>{}}={}){
    const f=board(),regions=[];
    f.eda.pcb_Layer.getAllLayers=async()=>[1,2,12,15,16].map(id=>({
        id,type:id===12?"OTHER":"SIGNAL",locked:false,layerStatus:1}));
    for(const layer of layers){
        const owner="boundary-"+layer,key=JSON.stringify(["POURED",owner]);
        const children=Array.from({length:count},(_,i)=>{
            const x=20+i*10;
            const path=arc && i===count-1?[x,0,"ARC",90,x+2,2,"L",x,0]:[x,0,"L",x+2,0,x+2,2,x,0];
            return {id:"isle-"+layer+"-"+i,fill:true,strokeWidth:0,path:[path]};
        });
        const fills=children.map(c=>({id:c.id,fill:c.fill,lineWidth:c.strokeWidth,
            path:{getSource:()=>c.path[0].slice()}})).reverse();
        const data={key,body:{pourFill:children},sourceOwner:owner,nativeOwner:owner,nativeLayer:layer,fills};
        alter(data);
        f.row("POUR",data.sourceOwner,{layerId:layer,netName:"X",path:[0,-4,"L",240,-4,240,4,0,4,0,-4]});
        f.row("POURED",data.key,data.body);
        regions.push(getters({PrimitiveId:owner,PrimitiveType:"Poured",PourPrimitiveId:data.nativeOwner,
            Layer:data.nativeLayer,PourFills:data.fills}));
        // A native search box never suffices to bound an unsupported arc.
        f.summaries.push({type:"Poured",primitiveId:owner,layerId:layer,net:"X",
            bbox:{left:20,right:22,bottom:0,top:2}});
    }
    f.eda.pcb_PrimitivePoured=gettersFor(regions);
    return f;
}
const withForeignGap=c=>({...c,route_constraints:{min_foreign_copper_gap_mil:2}});
test("all raw and native islands match by ID even in reverse order; arc groups are layer-local and still obstruct through drills",async()=>{
    const f=multiIslandBoard();
    const line=l=>withForeignGap(track(point(-50,30),point(-10,30),l));
    for(const l of [1,2])assert.equal((await f.route([line(l)])).state,"ready");
    for(const l of [15,16]){
        const result=await f.route([line(l)]);
        assert.equal(result.state,"blocked");
        assert.deepEqual(result.steps[0].relations.map(r=>[r.type,r.id,r.layer]),[["Poured","boundary-"+l,l]]);
        assert.equal(result.steps[0].route_constraints.foreign_copper.state,"unverified");
    }
    const drill=await f.route([withForeignGap(via(point(-40,30)))]);
    assert.equal(drill.state,"blocked");
    assert.deepEqual(drill.steps[0].relations.map(r=>r.layer).sort(),[15,16]);
});

test("only fully bounded multi-island paths can exclude distant copper on the same layer",async()=>{
    const f=multiIslandBoard({layers:[15],count:3,arc:false});
    assert.equal((await f.route([withForeignGap(track(point(80,20),point(95,20),15))])).state,"ready");
    assert.equal((await f.route([withForeignGap(track(point(39,1),point(45,1),15))])).state,"blocked");
});

test("a mismatched island, key, duplicate, owner or layer cannot release an unrelated signal layer",async()=>{
    for(const alter of [
        d=>{d.fills[0].id="unknown";},
        d=>{d.fills[0].id=d.fills[1].id;},
        d=>{d.body.pourFill[0].id=d.body.pourFill[1].id;},
        d=>{d.fills[0].path={getSource:()=>[20,0,"L",21,0,20,0]};},
        d=>{d.fills[0].fill=false;},
        d=>{d.fills[0].lineWidth=0.01;},
        d=>{d.body.pourFill[0].extra=true;},
        d=>{d.body.targetId=d.sourceOwner;},
        d=>{d.key=d.key.replace(",",", ");},
        d=>{d.nativeOwner="other";},
        d=>{d.nativeLayer=16;},
        d=>{d.sourceOwner="other";},
    ]){
        const f=multiIslandBoard({layers:[15],count:3,alter});
        const result=await f.route([withForeignGap(track(point(-50,30),point(-10,30),1))]);
        assert.equal(result.state,"blocked",String(alter));
        assert.ok(result.steps[0].relations.some(r=>r.type==="Poured" && r.layer===null));
    }
    const large=multiIslandBoard({layers:[15],count:513,arc:false});
    assert.equal((await large.route([track(point(-50,30),point(-10,30),1)])).state,"blocked");
});
