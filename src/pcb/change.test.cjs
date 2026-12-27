const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const definitions = ["source_guard.js","pcb_source.js","pcb_rebuild.js","pcb_change.js","pcb_route_guard.js","pcb_placement.js","pcb_route_constraints.js"].map(n=>readFileSync(join(__dirname,"..","editor",n),"utf8")).join("\n");
const bind = new Function("eda", "sameTab", "pcb", definitions + "\nreturn {inspectChange, applyChange, verifyChange, pcbDelta};");
const state = properties => Object.fromEntries(Object.entries(properties).map(([name, value]) =>
    ["getState_" + name, () => value]));
const at = {x:250, y:525};
const rect = {min:{x:-10,y:15}, max:{x:150,y:200}};
const polygon = data => ({getSource:() => data});

// Serialized examples are independent of the API getters. Each corresponds to
// one request below, so a correct getter can coexist with a stale source body.
const ring=[-10,15,"L",150,15,150,200,-10,200,-10,15];
const bodies={
    POLY:{layerId:11,polyType:"NORMAL",netName:null,width:8,path:ring},
    LINE:{layerId:1,netName:"N",width:6,startX:250,startY:525,endX:-10,endY:15},
    VIA:{netName:"N",viaType:"NORMAL",centerX:250,centerY:525,holeDiameter:10,viaDiameter:20,unusedInnerLayers:[]},
    STRING:{layerId:4,x:250,y:525,text:"REV A",fontFamily:"default",fontSize:40,strokeWidth:4,
        angle:-270,origin:"LEFT_BOTTOM",mirror:true,reverse:false,expansion:0},
    PAD:{num:"MH1",layerId:12,centerX:250,centerY:525,plated:false,padAngle:0,netName:"",
        defaultPad:{padType:"ELLIPSE",width:80,height:80},hole:{holeType:"ROUND",width:70,height:70},
        padType:"NORMAL",specialPad:[],padOffsetX:0,padOffsetY:0,relativeAngle:0},
    POUR:{layerId:2,netName:"N",path:[ring],pourType:{pourType:"SOLID"},keepIsland:false}
};
const sourceBody=type=>({locked:false,groupId:0,...bodies[type]});
const sourceHead='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|';
const sourceRow=(type,id,body)=>JSON.stringify({type,id})+"||"+JSON.stringify(body)+"|";
const placedSource=(id,pose,designator,extra=[])=>[sourceHead,sourceRow("COMPONENT",id,pose),
    ...(designator===undefined?[]:[sourceRow("ATTR","designator",{parentId:id,key:"Designator",value:designator})]),...extra].join("\n");
const rec=(type,key,data)=>({type,key,data});
const emit=rows=>[sourceHead,...rows.map(({type,key,data},i)=>
    JSON.stringify({type,id:key,ticket:i+1})+"||"+JSON.stringify(data)+"|")].join("\n");
const emptyNet=rec("NET",'["NET",""]',{netType:null,specialColor:null,retLine:true,differentialName:null,isPositiveNet:false,equalLengthGroupName:null});
const emptySelector=rec("RULE_SELECTOR",'["RULE_SELECTOR",["NET",""]]',{ruleOrder:4,ruleKeyValue:{},copperValue:{},innerPlaneValue:{},parent:null});

// An in-memory host keeps separate creation and readback paths and counts every mutation.
function host(sameTab = async () => true) {
    const eda = {
        pcb_Layer:{getAllLayers:async () => [1,2,3,4,11,12].map(id => ({id,type:id<=2?"SIGNAL":"OTHER",layerStatus:1,locked:false}))},
        pcb_Net:{getAllNetsName:async () => ["N"]},
        pcb_MathPolygon:{createPolygon:polygon}
    };
    const records = new Map();
    const writes = [];
    const sourceTypes={Via:"VIA",Pad:"PAD",Line:"LINE",Arc:"ARC",Pour:"POUR",String:"STRING",Polyline:"POLY",Component:"COMPONENT"};
    eda.sys_FileManager = {getDocumentSource:async () => [
        sourceHead,
        sourceRow("ACTIVE_LAYER","active",{layerId:1}),
        ...[...records].map(([id,raw]) => sourceRow(sourceTypes[raw.PrimitiveType],id,raw.Source ?? {}))
    ].join("\n")+"\n"};
    const family = (api, type, decode) => {
        eda[api] = {
            create:async (...args) => {
                writes.push("create");
                const raw = {PrimitiveId:"id-1", PrimitiveType:type, PrimitiveLock:false,
                    Source:sourceBody(sourceTypes[type]), ...decode(...args)};
                records.set("id-1",raw);
                return state(raw);
            },
            get:async id => records.has(id) ? state(records.get(id)) : undefined,
            getAll:async () => [...records.values()].filter(raw=>raw.PrimitiveType===type).map(state),
            getAllPrimitiveId:async () => [...records.keys()],
            delete:async id => { writes.push("delete"); return records.delete(id); }
        };
    };
    family("pcb_PrimitivePolyline","Polyline",(Net,Layer,Polygon,LineWidth) => ({Net, Layer, Polygon, LineWidth}));
    family("pcb_PrimitiveVia","Via",(Net,X,Y,HoleDiameter,Diameter,ViaType) => ({Net,X,Y,HoleDiameter,Diameter,ViaType}));
    family("pcb_PrimitiveLine","Line",(Net,Layer,StartX,StartY,EndX,EndY,LineWidth) => ({Net,Layer,StartX,StartY,EndX,EndY,LineWidth}));
    family("pcb_PrimitiveArc","Arc",(Net,Layer,StartX,StartY,EndX,EndY,ArcAngle,LineWidth,InteractiveMode) =>
        ({Net,Layer,StartX,StartY,EndX,EndY,ArcAngle,LineWidth,InteractiveMode}));
    family("pcb_PrimitiveString","String",(Layer,X,Y,Text,FontFamily,FontSize,LineWidth,AlignMode,Rotation,Reverse,Expansion,Mirror) =>
        ({Layer,X,Y,Text,FontFamily,FontSize,LineWidth,AlignMode,Rotation,Reverse,Expansion,Mirror}));
    family("pcb_PrimitivePad","Pad",(Layer,PadNumber,X,Y,Rotation,Pad,Net,Hole,HoleOffsetX,HoleOffsetY,HoleRotation,Metallization,PadType) =>
        ({Layer,PadNumber,X,Y,Rotation,Pad,Net,Hole,HoleOffsetX,HoleOffsetY,HoleRotation,Metallization,PadType}));
    family("pcb_PrimitivePour","Pour",(Net,Layer,ComplexPolygon,PourFillMethod,PreserveSilos,PourName,PourPriority,LineWidth) =>
        ({Net,Layer,ComplexPolygon,PourFillMethod,PreserveSilos,PourName,PourPriority,LineWidth}));
    family("pcb_PrimitiveComponent","Component",() => ({}));
    const getPour=eda.pcb_PrimitivePour.get;
    eda.pcb_PrimitivePour.get=async id=>{
        const boundary=await getPour(id);
        return boundary && {...boundary,getCopperRegion:async()=>undefined};
    };
    eda.pcb_PrimitivePoured={getAll:async()=>[]};
    eda.pcb_PrimitiveComponent.getAll = async () => [];
    eda.pcb_PrimitiveComponent.modify = async (id, props) => {
        writes.push("modify");
        assert.deepEqual(Object.keys(props).sort(), ["rotation","x","y"]);
        Object.assign(records.get(id), {X:props.x,Y:props.y,Rotation:props.rotation});
        return state(records.get(id));
    };
    return {eda, records, writes, ...bind(eda,sameTab,{uuid:"board"})};
}

const cases = [
    [{kind:"add_outline_rect",rect,line_width:8}, "outline_polyline","POLY",{path:ring.slice(0,-2)}],
    [{kind:"add_track",net:"N",layer:1,start:at,end:rect.min,line_width:6}, "copper_line","LINE",{endX:0}],
    [{kind:"add_via",net:"N",at,hole_diameter:10,diameter:20}, "through_via","VIA",{unusedInnerLayers:[15]}],
    [{kind:"add_text",layer:4,at,text:"REV A",font_size:40,line_width:4,rotation:90,mirror:true}, "silkscreen_text","STRING",{text:"REV B"}],
    [{kind:"add_npth_pad",at,number:"MH1",hole_diameter:70,pad_diameter:80}, "npth_pad","PAD",{padOffsetX:1}],
    [{kind:"add_pour_rect",net:"N",layer:2,rect}, "copper_pour","POUR",{pourType:{pourType:"GRID"}}]
];

test("polygon pour verifies every straight vertex and its single closed contour without rebuilding",async()=>{
    const f=host(),points=[[0,0],[10,0],[10,10],[5,4],[0,10]].map(([x,y])=>({x,y}));
    const change={kind:"add_pour_polygon",net:"N",layer:2,points};
    assert.deepEqual(await f.inspectChange(change),{before:null});
    const start=await f.eda.sys_FileManager.getDocumentSource();
    const {id}=await f.applyChange(change,null);
    const reverse=[5,4,"L",10,10,10,0,0,0,0,10,5,4];
    const record=f.records.get(id);
    record.Source.path=[reverse];
    assert.equal(await f.verifyChange(change,id,null),true);
    assert.equal(f.pcbDelta(change,id,start,await f.eda.sys_FileManager.getDocumentSource()),true);
    for (const bad of [[...reverse.slice(0,-2)], [reverse,reverse], [...reverse.slice(0,5),"ARC",...reverse.slice(5)]]) {
        record.Source.path=bad; record.ComplexPolygon=polygon(bad);
        assert.equal(await f.verifyChange(change,id,null),false);
        assert.equal(f.pcbDelta(change,id,start,await f.eda.sys_FileManager.getDocumentSource()),false);
    }
    assert.deepEqual(f.writes,["create"]);
});

test("one concave outline verifies against both full perimeters and can be removed by its own ID",async()=>{
    const f=host(),points=[[0,0],[20,0],[20,16],[8,5],[0,16]].map(([x,y])=>({x,y}));
    const c={kind:"add_outline_polygon",points,line_width:3},source=()=>f.eda.sys_FileManager.getDocumentSource();
    assert.deepEqual(await f.inspectChange(c),{before:null});
    const old=await source(),{id}=await f.applyChange(c,null),raw=f.records.get(id);
    const forward=[0,0,"L",20,0,20,16,8,5,0,16,0,0];
    const reverse=[8,5,"L",20,16,20,0,0,0,0,16,8,5];
    assert.deepEqual(raw.Polygon.getSource(),forward);
    raw.Source={...raw.Source,path:reverse,width:3};
    assert.equal(await f.verifyChange(c,id,null),true);
    assert.equal(f.pcbDelta(c,id,old,await source()),true);
    assert.equal((await f.inspectChange(c)).issue,"pcb_graphic_exists");
    const remove={kind:"remove",primitive:"outline_polyline",id};
    const {before}=await f.inspectChange(remove);assert.equal(before.scope,"direct_pcb");
    for(const bad of [reverse.slice(0,-2),[reverse,reverse],[0,0,"L",20,0,20,16,0,16,0,0]]){
        raw.Source.path=bad;
        assert.equal(f.pcbDelta(c,id,old,await source()),false);
        assert.equal((await f.inspectChange(c)).issue,"pcb_graphic_exists");
        assert.equal((await f.inspectChange(remove)).issue,"pcb_ownership_unverified");
        raw.Polygon=polygon(bad);assert.equal(await f.verifyChange(c,id,null),false);
        raw.Polygon=polygon(forward);
    }
    raw.Source.path=reverse;const prior=await source();
    assert.deepEqual(await f.applyChange(remove,before),{id});
    assert.equal(await f.verifyChange(remove,id,before),true);
    assert.equal(f.pcbDelta(remove,id,prior,await source()),true);
    assert.deepEqual(f.writes,["create","delete"]);
});

test("NPTH position and round drill change on one original ID, retaining the independently measured circular pad",async()=>{
    const f=host(),create=cases.find(([c])=>c.kind==="add_npth_pad")[0],source=()=>f.eda.sys_FileManager.getDocumentSource();
    const {id}=await f.applyChange(create,null),raw=f.records.get(id),old=await source();
    const c={kind:"modify_npth_pad",id,at:{x:-12,y:30},hole_diameter:60};
    raw.Pad=["ELLIPSE",2.032,80];raw.SpecialPad=[];
    assert.equal((await f.inspectChange({...c,at:create.at,hole_diameter:create.hole_diameter})).issue,"no_change");
    assert.equal((await f.inspectChange({...c,hole_diameter:81})).issue,"pcb_npth_diameter");
    raw.SpecialPad=[{layerId:1}];assert.equal((await f.inspectChange(c)).issue,"pcb_ownership_unverified");raw.SpecialPad=[];
    raw.Source.hole.extraGeometry=1;
    assert.equal((await f.inspectChange(c)).issue,"pcb_ownership_unverified");
    delete raw.Source.hole.extraGeometry;
    const {before}=await f.inspectChange(c);assert.equal(before.default_pad_mil.width,80);
    f.eda.pcb_PrimitivePad.modify=async(key,props)=>{
        assert.equal(key,id);assert.deepEqual(props,{x:-12,y:30,hole:["ROUND",60]});
        raw.X=props.x;raw.Y=props.y;raw.Hole=["ROUND",60,60];
        Object.assign(raw.Source,{centerX:props.x,centerY:props.y,hole:{holeType:"ROUND",width:60,height:60}});
        f.writes.push("modify");return state(raw);
    };
    assert.deepEqual(await f.applyChange(c,before),{id});
    assert.equal(await f.verifyChange(c,id,before),true);
    assert.equal(f.pcbDelta(c,id,old,await source()),true);
    raw.Hole=["ROUND",60,61];assert.equal(await f.verifyChange(c,id,before),false);raw.Hole=["ROUND",60,60];
    raw.Source.defaultPad.width=79;assert.equal(f.pcbDelta(c,id,old,await source()),false);raw.Source.defaultPad.width=80;
    raw.Source.plated=true;assert.equal(f.pcbDelta(c,id,old,await source()),false);raw.Source.plated=false;
    f.eda.pcb_PrimitiveComponent.getAll=async()=>[{getState_PrimitiveId:()=>"owner",getAllPins:async()=>[
        {getState_PrimitiveId:()=>id,getState_ParentComponentPrimitiveId:()=>"owner"}]}];
    assert.equal(await f.verifyChange(c,id,before),false);
    assert.equal((await f.inspectChange({...c,at:create.at})).issue,"pcb_ownership_unverified");
    assert.deepEqual(f.writes,["create","modify"]);
});

test("moving an independent round hole sends coordinates only and preserves hole metadata",async()=>{
    const f=host(),create=cases.find(([c])=>c.kind==="add_npth_pad")[0],{id}=await f.applyChange(create,null);
    const raw=f.records.get(id);raw.SpecialPad=undefined;raw.Source.hole.retained=7;
    const old=await f.eda.sys_FileManager.getDocumentSource(),c={kind:"modify_npth_pad",id,at:{x:1,y:0}};
    const {before}=await f.inspectChange(c);
    f.eda.pcb_PrimitivePad.modify=async(key,props)=>{
        assert.equal(key,id);assert.deepEqual(props,{x:1,y:0});
        raw.X=props.x;raw.Y=props.y;Object.assign(raw.Source,{centerX:props.x,centerY:props.y});return state(raw);
    };
    assert.deepEqual(await f.applyChange(c,before),{id});
    assert.equal(await f.verifyChange(c,id,before),true);
    assert.equal(f.pcbDelta(c,id,old,await f.eda.sys_FileManager.getDocumentSource()),true);
    delete raw.Source.hole.retained;
    assert.equal(f.pcbDelta(c,id,old,await f.eda.sys_FileManager.getDocumentSource()),false);
});

test("designator move binds the visible attribute and its individual owner without moving the footprint",async()=>{
    const f=host(),c={kind:"move_designator",id:"label",component_id:"part",designator:"U5",at:{x:42,y:12}};
    const owner={PrimitiveId:"part",PrimitiveType:"Component",PrimitiveLock:false,Layer:1,X:4,Y:9,Rotation:0,
        Designator:"U5",Footprint:"foot"};
    const label={PrimitiveId:"label",PrimitiveType:"Attribute",PrimitiveLock:false,ParentPrimitiveId:"part",Layer:3,
        Key:"Designator",Value:"U5",X:5,Y:10,Rotation:90,ValueVisible:true};
    const component={groupId:0,locked:false,layerId:1,x:4,y:9,angle:0};
    const attr={parentId:"part",layerId:3,key:"Designator",value:"U5",x:5,y:10,angle:90,valueVisible:true};
    const source=()=>emit([rec("COMPONENT","part",component),rec("ATTR","label",attr)]);
    f.eda.sys_FileManager.getDocumentSource=async()=>source();
    f.eda.pcb_PrimitiveComponent.get=async()=>state(owner);
    f.eda.pcb_PrimitiveAttribute={get:async()=>state(label),getAll:async id=>id==="part"?[state(label)]:[],
        modify:async(id,xy)=>{assert.equal(id,c.id);assert.deepEqual(xy,c.at); f.writes.push("attribute");
            Object.assign(label,{X:xy.x,Y:xy.y});Object.assign(attr,xy);return state(label);}};
    for (const mismatch of [{component_id:"sibling"},{designator:"U9"}])
        assert.equal((await f.inspectChange({...c,...mismatch})).issue,"pcb_ownership_unverified");
    label.ValueVisible=false;
    assert.equal((await f.inspectChange(c)).issue,"pcb_primitive_type");
    label.ValueVisible=true;component.positionX=7;component.positionY=9;
    assert.equal((await f.inspectChange(c)).issue,"pcb_ownership_unverified");
    delete component.positionX;delete component.positionY;
    component.x=1000;owner.X=1000+2.2737367544323206e-13;
    assert.equal((await f.inspectChange(c)).issue,undefined);
    owner.X+=.000001;
    assert.equal((await f.inspectChange(c)).issue,"pcb_ownership_unverified");
    component.x=4;owner.X=4;
    const old=source(),{before}=await f.inspectChange(c);
    assert.equal(before.component_id,"part");assert.deepEqual(f.writes,[]);
    assert.deepEqual(await f.applyChange(c,before),{id:"label"});
    assert.equal(await f.verifyChange(c,c.id,before),true);
    assert.equal(f.pcbDelta(c,c.id,old,source()),true);
    attr.angle=89;assert.equal(f.pcbDelta(c,c.id,old,source()),false);
    attr.angle=90;component.x=5;assert.equal(f.pcbDelta(c,c.id,old,source()),false);
    assert.deepEqual(f.writes,["attribute"]);
});

test("a grouped POURED row needs the exact boundary key, child ID and native contour",async()=>{
    const f=host(),c={kind:"rebuild_pour",id:"boundary",layer:2,net:"N"};
    const key=JSON.stringify(["POURED",c.id]),child={id:"island",strokeWidth:0,fill:true,path:[ring]};
    const region=state({PrimitiveId:c.id,PrimitiveType:"Poured",Layer:2,PourPrimitiveId:c.id,
        PourFills:[{id:child.id,path:polygon(ring),lineWidth:0,fill:true}]});
    let present=false,body={pourFill:[child]},owner=key;
    const source=()=>emit([rec("POUR",c.id,sourceBody("POUR")),...(present?[rec("POURED",owner,body)]:[])]);
    const boundary={...state({PrimitiveId:c.id,PrimitiveType:"Pour",PrimitiveLock:false,Layer:2,Net:c.net,
        ComplexPolygon:polygon([ring]),PourName:"P",PourPriority:1,PourFillMethod:"solid",PreserveSilos:false,LineWidth:1}),
        getCopperRegion:async()=>present?region:undefined,
        rebuildCopperRegion:async()=>{present=true;return region;}};
    f.eda.pcb_PrimitivePour.get=async()=>boundary;
    f.eda.sys_FileManager.getDocumentSource=async()=>source();
    f.eda.pcb_PrimitivePoured={getAll:async()=>present?[region]:[]};
    const base=source(),first=await f.inspectChange(c);
    const receipt=await f.applyChange(c,first.before);
    assert.equal(receipt.derived.id,key);
    assert.equal(await f.verifyChange(c,c.id,first.before,receipt),true);
    const delta={},binding={before:null,after:receipt.derived};
    assert.equal(f.pcbDelta(c,c.id,base,source(),delta,binding),true);
    assert.equal(delta.rebuilt_fill.id,key);
    assert.equal((await f.inspectChange(c)).before.derived.id,key);
    const remove={kind:"remove",id:c.id,primitive:"copper_pour"};
    assert.equal((await f.inspectChange(remove)).before.derived.id,key);
    for(const bad of [{pourFill:[]},{pourFill:[child,child]},{pourFill:[{...child,id:"unknown"}]},
        {pourFill:[{...child,strokeWidth:1}]},{pourFill:[child],targetId:c.id},{pourFill:[{...child,lineWidth:0}]}]){
        body=bad;
        assert.equal(f.pcbDelta(c,c.id,base,source(),{},binding),false);
        assert.ok((await f.inspectChange(remove)).issue);
    }
    body={pourFill:[child]};
    for(const wrong of [c.id,JSON.stringify(["POURED","other"]),JSON.stringify(["POURED",c.id,null])]){
        owner=wrong;
        assert.ok((await f.inspectChange(c)).issue);
        assert.equal(f.pcbDelta(c,c.id,base,source(),{},binding),false);
    }
});

test("rebuild is explicit, scoped to one pour and corroborated by its owned source record",async()=>{
    const f=host(),c={kind:"rebuild_pour",id:"boundary",layer:2,net:"N"};
    const boundary=sourceBody("POUR"), row=()=>rec("POUR",c.id,boundary);
    const body={targetId:c.id,partitionId:null,strokeWidth:0,fill:1,path:[ring]};
    const sibling=rec("POURED","other-fill",{...body,targetId:"other"});
    const result=(id="generated",owner=c.id)=>state({PrimitiveId:id,PrimitiveType:"Poured",Layer:2,
        PourPrimitiveId:owner,PourFills:[{id:"child",path:polygon([ring]),lineWidth:0,fill:true}]});
    let generated,appended=null;
    const source=()=>emit([row(),sibling,...(appended?[appended]:[])]);
    const item={...state({PrimitiveType:"Pour",PrimitiveId:c.id,PrimitiveLock:false,Layer:2,Net:"N",
        ComplexPolygon:polygon([ring]),PourName:"P",PourPriority:1,PourFillMethod:"solid",PreserveSilos:false,LineWidth:1}),
        getCopperRegion:async()=>generated,rebuildCopperRegion:async()=>{
            f.writes.push("single rebuild");generated=result();appended=rec("POURED","generated",body);return generated;
        }};
    f.eda.pcb_PrimitivePour.get=async id=>id===c.id?item:undefined;
    f.eda.sys_FileManager.getDocumentSource=async()=>source();
    const old=source(),first=await f.inspectChange(c);
    assert.equal(first.before.derived,null);assert.deepEqual(f.writes,[]);
    const receipt=await f.applyChange(c,first.before);
    assert.equal(receipt.id,c.id);assert.equal(receipt.derived.id,"generated");assert.equal(receipt.derived.fill_count,1);
    assert.equal(await f.verifyChange(c,c.id,first.before,receipt),true);
    const delta={},observation={before:null,after:receipt.derived};
    assert.equal(f.pcbDelta(c,c.id,old,source(),delta,observation),true);
    assert.deepEqual(delta.rebuilt_fill,{id:"generated",previous_id:null,native_fill_count:1,
        source_path_nonempty:true,derived_record_changed:true});
    assert.equal(f.pcbDelta(c,c.id,old,old,{},observation),false);
    const current=source(),again=(await f.inspectChange(c)).before;
    assert.match(again.derived.shape_sha256,/^[a-f0-9]{64}$/);
    assert.equal(f.pcbDelta(c,c.id,current,current,delta,{before:receipt.derived,after:receipt.derived}),true);
    assert.equal(delta.rebuilt_fill.derived_record_changed,false);
    sibling.data={...body,targetId:"other",path:[]};
    assert.equal(f.pcbDelta(c,c.id,old,source(),{},observation),false);
    sibling.data={...body,targetId:"other"};
    appended.data={...body,targetId:"other"};
    assert.equal((await f.inspectChange(c)).issue,"pcb_fill_unverified");
    assert.equal(f.pcbDelta(c,c.id,old,source(),{},observation),false);
    appended.data={...body,path:[null]};assert.equal((await f.inspectChange(c)).issue,"pcb_fill_unverified");
    appended.data={...body,path:[[0,0,"L",90,0,0,91,0,0]]};
    assert.equal((await f.inspectChange(c)).issue,"pcb_fill_unverified");
    assert.equal(f.pcbDelta(c,c.id,old,source(),{},observation),false);
    appended.data=body; generated=result("generated","other");
    assert.equal(await f.verifyChange(c,c.id,first.before,receipt),false);
    assert.equal((await f.inspectChange(c)).issue,"pcb_fill_unverified");
    assert.deepEqual(f.writes,["single rebuild"]);
});

test("resize changes only the selected four-sided source outline and preserves its original width",async()=>{
    const f=host(),create=cases[0][0],{id}=await f.applyChange(create,null);
    const c={kind:"resize_outline_rect",id,rect:{min:{x:-12,y:14},max:{x:160,y:194}}};
    const raw=f.records.get(id),old=await f.eda.sys_FileManager.getDocumentSource();
    assert.equal((await f.inspectChange({...c,rect})).issue,"no_change");
    raw.Source.path=ring.slice(0,-2);
    assert.equal((await f.inspectChange(c)).issue,"pcb_ownership_unverified");
    raw.Source.path=ring;const {before}=await f.inspectChange(c);
    assert.deepEqual(before.rect_mil,rect);
    f.eda.pcb_PrimitivePolyline.modify=async(key,props)=>{
        assert.equal(key,id);assert.deepEqual(Object.keys(props),["polygon"]);
        raw.Polygon=props.polygon;raw.Source.path=props.polygon.getSource();
        f.writes.push("resize");return state(raw);
    };
    assert.deepEqual(await f.applyChange(c,before),{id});
    assert.equal(await f.verifyChange(c,id,before),true);
    assert.equal(f.pcbDelta(c,id,old,await f.eda.sys_FileManager.getDocumentSource()),true);
    raw.Source.width++;assert.equal(f.pcbDelta(c,id,old,await f.eda.sys_FileManager.getDocumentSource()),false);
    assert.deepEqual(f.writes,["create","resize"]);
});

test("removing a rebuilt pour verifies disappearance of precisely its derived region before and after saving",async()=>{
    const c={kind:"remove",primitive:"copper_pour",id:"boundary"};
    const fill=(id,owner)=>state({PrimitiveId:id,PrimitiveType:"Poured",Layer:2,PourPrimitiveId:owner,
        PourFills:[{id:"child-"+id,path:polygon([ring]),lineWidth:0,fill:true}]});
    const body=owner=>({targetId:owner,partitionId:null,strokeWidth:0,fill:1,path:[ring]});
    for(const mode of ["clean","source_orphan","getter_orphan","reassigned","sibling_source_lost","sibling_getter_lost",
        "before_dispatch","after_save"]){
        const result=await exerciseSave({change:c,setup:async h=>{
            const boundary=sourceBody("POUR"),shape={PrimitiveId:c.id,PrimitiveType:"Pour",PrimitiveLock:false,
                Net:"N",Layer:2,ComplexPolygon:polygon([ring]),PourFillMethod:"solid",PreserveSilos:false,LineWidth:1,
                PourName:"main",PourPriority:1};
            let present=true,priorReads=0,postReads=0;
            h.eda.sys_FileManager.getDocumentSource=async()=>{
                const rows=present?[rec("POUR",c.id,boundary)]:[];
                rows.push(rec("POURED","plane",body(null)));
                if(present || mode!=="sibling_source_lost")rows.push(rec("POURED","sibling",body("other")));
                if(present || ["source_orphan","reassigned"].includes(mode))
                    rows.push(rec("POURED","fill",body(!present && mode==="reassigned"?"other":c.id)));
                return emit(rows);
            };
            const region=fill("fill",c.id);
            const api=h.eda.pcb_PrimitivePour;
            api.get=async id=>present && id===c.id?{...state(shape),getCopperRegion:async()=>region}:undefined;
            api.getAllPrimitiveId=async()=>present?[c.id]:[];
            api.delete=async id=>{assert.equal(id,c.id);present=false;h.writes.push("delete boundary");return true;};
            h.eda.pcb_PrimitivePoured.getAll=async()=>{
                const rows=present || mode!=="sibling_getter_lost"?[fill("sibling","other")]:[];
                rows.push(fill("plane",undefined));
                if(present || mode==="getter_orphan")rows.push(region);
                if(!present && mode==="reassigned")rows.push(fill("fill","other"));
                if(present && ++priorReads>=3 && mode==="before_dispatch")rows.push(fill("unexpected","other"));
                if(!present && ++postReads>=2 && mode==="after_save")rows.push(region);
                return rows;
            };
            const preview=await h.inspectChange(c);
            assert.equal(preview.before.derived.id,"fill");
            assert.match(preview.before.other_fill_inventory_sha256,/^[a-f0-9]{64}$/);
            return preview.before;
        }});
        assert.equal(result.reply.state,mode==="clean"?"verified":mode==="before_dispatch"?"rejected":"unknown",mode);
        assert.equal(result.saves,["clean","after_save"].includes(mode)?1:0,mode);
        assert.deepEqual(result.writes,mode==="before_dispatch"?[]:["delete boundary"],mode);
        if(mode==="after_save")assert.equal(result.reply.saved,true);
    }
});

test("partial text editing preserves omitted style, exact layer and other source records",async()=>{
    const f=host(),create=cases.find(([c])=>c.kind==="add_text")[0],{id}=await f.applyChange(create,null);
    const c={kind:"modify_text",id,text:"REV C",mirror:false};
    const target=f.records.get(id),old=await f.eda.sys_FileManager.getDocumentSource();
    assert.equal((await f.inspectChange({kind:"modify_text",id,rotation:90})).issue,"no_change");
    const {before}=await f.inspectChange(c);
    f.eda.pcb_PrimitiveString.modify=async(key,props)=>{
        assert.equal(key,id);assert.deepEqual(props,{text:"REV C",mirror:false});
        Object.assign(target,{Text:props.text,Mirror:props.mirror});Object.assign(target.Source,props);
        f.writes.push("string");return state(target);
    };
    assert.deepEqual(await f.applyChange(c,before),{id});
    assert.equal(await f.verifyChange(c,id,before),true);
    assert.equal(f.pcbDelta(c,id,old,await f.eda.sys_FileManager.getDocumentSource()),true);
    target.Source.fontSize++;assert.equal(f.pcbDelta(c,id,old,await f.eda.sys_FileManager.getDocumentSource()),false);
    target.Source.fontSize--;target.Layer=3;assert.equal(await f.verifyChange(c,id,before),false);
    assert.deepEqual(f.writes,["create","string"]);
});

test("drawing preview and dispatch stop before mutation when a single open path is implicitly closed",async()=>{
    const f=host(),c={kind:"add_graphic_line",layer:4,start:{x:5,y:10},end:{x:35,y:27},line_width:4};
    f.eda.pcb_MathPolygon.createPolygon=path=>polygon([...path,"L",path[0],path[1]]);
    assert.equal((await f.inspectChange(c)).issue,"pcb_graphic_path");
    assert.deepEqual(await f.applyChange(c,null),{precondition_failed:true});
    assert.deepEqual(f.writes,[]);
});

test("drawing additions and removals bind noncopper layer and distinguish a reversed arc from an opposite sweep",async()=>{
    for(const arc of [false,true]) {
        const f=host(),c={kind:arc?"add_graphic_arc":"add_graphic_line",layer:arc?11:3,
            start:{x:5,y:10},end:{x:35,y:27},line_width:4,...(arc?{sweep_degrees:-90}:{})};
        assert.deepEqual(await f.inspectChange(c),{before:null});
        const source=()=>f.eda.sys_FileManager.getDocumentSource(),old=await source();
        const {id}=await f.applyChange(c,null),item=f.records.get(id);
        assert.equal(item.PrimitiveType,"Polyline");
        const reverse=arc?[35,27,"ARC",90,5,10]:[35,27,"L",5,10];
        const actual=item.Polygon.getSource();
        assert.deepEqual(actual,arc?[5,10,"ARC",-90,35,27]:[5,10,"L",35,27]);
        item.Source={locked:false,groupId:0,layerId:c.layer,netName:null,width:4,polyType:"NORMAL",path:reverse};
        const evidence={};
        assert.equal(await f.verifyChange(c,id,null),true);assert.equal(f.pcbDelta(c,id,old,await source(),evidence),true);
        assert.equal(evidence.graphic_primitive,"graphic_polyline");
        assert.equal((await f.inspectChange(c)).issue,"pcb_graphic_exists");
        const remove={kind:"remove",id,primitive:"graphic_polyline"};
        if(arc) {
            item.Source.path=[35,27,"ARC",-90,5,10];assert.equal(f.pcbDelta(c,id,old,await source()),false);
            assert.equal((await f.inspectChange(remove)).issue,"pcb_ownership_unverified");
        }
        item.Source.path=[...actual,"L",5,10];
        assert.equal(f.pcbDelta(c,id,old,await source()),false);
        assert.equal((await f.inspectChange(remove)).issue,"pcb_ownership_unverified");
        item.Source.path=actual;
        item.Source.layerId=1;assert.equal((await f.inspectChange(remove)).issue,"pcb_ownership_unverified");item.Source.layerId=c.layer;
        const beforeRemove=await source(),{before}=await f.inspectChange(remove);
        assert.equal(before.scope,"direct_pcb");assert.deepEqual(await f.applyChange(remove,before),{id});
        assert.equal(await f.verifyChange(remove,id,before),true);assert.equal(f.pcbDelta(remove,id,beforeRemove,await source()),true);
        assert.deepEqual(f.writes,["create","delete"]);
    }
});

test("existing tracks and through vias use one geometric modify, keep the net, and verify the whole source",async()=>{
    for (const [create,category] of cases.filter(([c])=>["add_track","add_via"].includes(c.kind))) {
        const f=host(),line=category==="copper_line",id=(await f.applyChange(create,null)).id;
        const {kind:unused,...same}=create;
        const change={...same,kind:line?"modify_track":"modify_via",id};
        assert.equal((await f.inspectChange(change)).issue,"no_change");
        if (line) {Object.assign(change,{start:{x:0,y:0},end:{x:50,y:0},line_width:10});}
        else Object.assign(change,{at:{x:10,y:20},hole_diameter:12,diameter:23});
        for (const bad of [{net:"other"},...(line?[{layer:2}]:[])]) {
            assert.equal((await f.inspectChange({...change,...bad})).issue,"pcb_ownership_unverified");
        }
        const api=f.eda[line?"pcb_PrimitiveLine":"pcb_PrimitiveVia"];
        const old=await f.eda.sys_FileManager.getDocumentSource(),raw=f.records.get(id);
        const altered={...(raw.Source),...(line?{startX:0,startY:0,endX:50,endY:0,width:10}:
            {centerX:10,centerY:20,holeDiameter:12,viaDiameter:23})};
        const {before}=await f.inspectChange(change);
        assert.equal(before.scope,"direct_pcb");
        api.modify=async(target,props)=>{
            assert.equal(target,id);
            assert.deepEqual(props,line?{startX:0,startY:0,endX:50,endY:0,lineWidth:10}:{x:10,y:20,holeDiameter:12,diameter:23});
            Object.assign(raw,line?{StartX:0,StartY:0,EndX:50,EndY:0,LineWidth:10}:{X:10,Y:20,HoleDiameter:12,Diameter:23});
            raw.Source=altered;
            f.writes.push("modify");
            return state(raw);
        };
        assert.deepEqual(await f.applyChange(change,before),{id});
        assert.equal(await f.verifyChange(change,id,before),true);
        const changed=await f.eda.sys_FileManager.getDocumentSource();
        assert.equal(f.pcbDelta(change,id,old,changed),true);
        assert.equal(f.pcbDelta(change,id,old,changed.replace('"netName":"N"','"netName":"X"')),false);
        assert.equal(f.pcbDelta(change,id,old,changed.replace('"locked":false','"locked":true')),false);
        assert.equal(f.pcbDelta(change,id,old,changed+sourceRow("LINE","new",sourceBody("LINE"))),false);
        assert.deepEqual(f.writes,["create","modify"]);
    }
});

test("moving a track excludes only the corroborated original line and rejects a crossing seen in either inventory",async()=>{
    const f=host(),create=cases.find(([q])=>q.kind==="add_track")[0];
    const {id}=await f.applyChange(create,null);
    const c={...create,kind:"modify_track",id,start:{x:0,y:0},end:{x:40,y:0}};
    const extra={...f.records.get(id),PrimitiveId:"other",StartX:20,EndX:20,StartY:-3,EndY:3};
    const source=await f.eda.sys_FileManager.getDocumentSource();
    assert.equal((await f.inspectChange(c,source+sourceRow("LINE","other",{...sourceBody("LINE"),
        startX:20,endX:20,startY:-3,endY:3}))).issue,"pcb_track_split_risk");
    f.eda.pcb_PrimitiveLine.getAll=async()=>[state(extra),state(f.records.get(id))];
    assert.equal((await f.inspectChange(c,source)).issue,"pcb_track_split_risk");
    f.eda.pcb_PrimitiveLine.getAll=async()=>[];
    assert.equal((await f.inspectChange(c,source)).issue,"pcb_track_split_risk");
    assert.deepEqual(f.writes,["create"]);
});
test("a getter via bound by a component mapping cannot be removed or modified even with a colliding direct record",async()=>{
    const f=host(),create=cases.find(([q])=>q.kind==="add_via")[0];
    const {id}=await f.applyChange(create,null);
    const mapping=sourceRow("PAD_NET",["PAD_NET","id","-1","-1"],{padNet:"N"});
    const source=await f.eda.sys_FileManager.getDocumentSource();
    for(const input of [sourceHead+"\n"+mapping,source+mapping]){
        for(const c of [{kind:"remove",id,primitive:"through_via"},{...create,kind:"modify_via",id,at:{x:90,y:80}}])
            assert.equal((await f.inspectChange(c,input)).issue,"pcb_ownership_unverified");
    }
    assert.deepEqual(f.writes,["create"]);
});
for (const [change, primitive, type, mismatch] of cases) {
    test(change.kind + " uses one native edit and can remove the exact ID", async () => {
        const api = host();
        assert.deepEqual(await api.inspectChange(change), {before:null});
        assert.deepEqual(api.writes, []);
        const {id} = await api.applyChange(change, null);
        assert.equal(await api.verifyChange(change,id,null), true);
        const removal = {kind:"remove",primitive,id};
        const {before} = await api.inspectChange(removal);
        assert.equal(before.id, id);
        assert.deepEqual(await api.applyChange(removal,before), {id});
        assert.equal(await api.verifyChange(removal,id,before), true);
        assert.deepEqual(api.writes, ["create","delete"]);
    });
    test(change.kind + " requires a complete independent source body and unchanged peers", () => {
        const api=host(),body=sourceBody(type);
        const delta=(data,extra="")=>api.pcbDelta(change,"item",sourceHead,
            [sourceHead,sourceRow(type,"item",data),extra].join("\n"));
        assert.equal(delta(body),true);
        assert.equal(delta({...body,groupId:"0",partitionId:""}),true);
        for (const key of Object.keys(body)) {
            assert.equal(delta({...body,[key]:undefined}),false,"missing "+key);
        }
        for (const patch of [mismatch,{locked:true},{groupId:1},{partitionId:"area"},
            {parentId:"owner"},{parentComponentId:"component"}]) {
            assert.equal(delta({...body,...patch}),false,JSON.stringify(patch));
        }
        assert.equal(delta(body,sourceRow("LINE","branch",bodies.LINE)),false);
        assert.equal(delta(body,sourceRow(type,"item",body)),false);
    });
    test("removing " + primitive + " requires standalone unlocked source evidence before dispatch and in the delta",async()=>{
        const h=host(),{id}=await h.applyChange(change,null),remove={kind:"remove",primitive,id};
        const original=sourceBody(type);
        for (const patch of [{locked:true},{locked:undefined},{locked:0},{groupId:1},{groupId:null},
            {groupId:undefined},{partitionId:"partition"},{parentId:"owner"},{parentComponentId:"part"}]) {
            const src=sourceHead+"\n"+sourceRow(type,id,{...original,...patch});
            assert.equal((await h.inspectChange(remove,src)).issue,"pcb_ownership_unverified",JSON.stringify(patch));
            assert.equal(h.pcbDelta(remove,id,src,sourceHead),false,JSON.stringify(patch));
        }
        const independent=sourceHead+"\n"+sourceRow(type,id,{...original,groupId:"0",partitionId:"",parentId:""});
        assert.equal((await h.inspectChange(remove,independent)).before.id,id);
        assert.equal(h.pcbDelta(remove,id,independent,sourceHead),true);
        assert.deepEqual(h.writes,["create"]);
        const result=await exerciseSave({removing:[change,primitive],mismatch:{locked:true}});
        assert.equal(result.reply.state,"rejected");
        assert.equal(result.reply.phase,"precondition");
        assert.equal(result.saves,0);
        assert.deepEqual(result.writes,["create"]);
    });
    test(change.kind + " checks the complete delta before saving even when getters agree", async () => {
        const good=await exerciseSave({change});
        assert.equal(good.reply.state,"verified");
        assert.equal(good.saves,1);
        for (const fault of [{mismatch},{collateral:true}]) {
            const {reply,saves}=await exerciseSave({change,...fault});
            assert.equal(saves,0);
            assert.equal(reply.phase,"document_delta");
            assert.equal(reply.state,"unknown");
            assert.equal(reply.accepted,true);
            assert.equal(reply.verified,false);
        }
    });
}

test("a missing ID can return an empty list, but requires independent inventory evidence", async ()=>{
    const h=host(), primitive="outline_polyline", id="removed", remove={kind:"remove",primitive,id};
    const api=h.eda.pcb_PrimitivePolyline;
    api.get=async()=>[];
    assert.equal((await h.inspectChange(remove)).issue,"pcb_primitive_missing");
    assert.ok(await h.verifyChange(remove,id,{id}));
    api.getAllPrimitiveId=async()=>[id];
    assert.equal(await h.verifyChange(remove,id,{id}),false);
    api.getAllPrimitiveId=async()=>[{}];
    assert.equal(await h.verifyChange(remove,id,{id}),false);
    api.getAllPrimitiveId=async()=>[];
    api.get=async()=>[{}];
    assert.equal(await h.verifyChange(remove,id,{id}),false);
});

test("an unassigned pad requires dimensions from the source, stable peers and only exact generated defaults",async()=>{
    const h=host(),c=cases[4][0];
    const {id}=await h.applyChange(c,null);
    const raw=h.records.get(id);
    raw.Pad=["ELLIPSE",c.pad_diameter*0.0254,c.pad_diameter];
    assert.equal(await h.verifyChange(c,id,null),true);
    raw.Pad[1]=1.59;
    assert.equal(await h.verifyChange(c,id,null),false);
    const net=emptyNet,rule=emptySelector;
    const part=rec("PAD",id,sourceBody("PAD"));
    const peer=rec("LINE","other",{layerId:1,netName:"SIG",width:8}),policy=rec("RULE","r",{scope:"all"});
    const before=emit([policy,peer]),source=emit([net,policy,rule,part,peer]),evidence={};
    assert.equal(h.pcbDelta(c,id,before,source,evidence),true);
    assert.deepEqual(evidence,{initialized_unassigned_net:true,removed_unused_unassigned_net:false,sequential_tickets:true});
    const removal={kind:"remove",primitive:"npth_pad",id};
    assert.equal(h.pcbDelta(removal,id,source,before,evidence),true);
    assert.equal(evidence.removed_unused_unassigned_net,true);
    const reopened=source.replace('"ruleKeyValue":{}','"ruleKeyValue":{"NET_LENGTH_TOLERANCE":["default",null]}');
    assert.equal(h.pcbDelta(removal,id,reopened,before),true);
    assert.equal(h.pcbDelta(removal,id,reopened.replace('"default"','"custom"'),before),false);
    assert.equal(h.pcbDelta(removal,id,source.replace('"netName":""','"netName":"N"'),before),false);
    assert.equal(h.pcbDelta(removal,id,source.replace('"copperValue":{}','"copperValue":{"a":1}'),before),false);
    assert.equal(h.pcbDelta(removal,id,source,emit([net,policy,peer])),false);
    assert.equal(h.pcbDelta(c,id,emit([net,policy,rule,peer]),source),true);
    const checkRemainder=(rows,prunable)=>{
        const initial=emit([net,rule,part,...rows]);
        assert.equal(h.pcbDelta(removal,id,initial,emit(rows)),prunable,JSON.stringify(rows));
        const kept={};
        assert.equal(h.pcbDelta(removal,id,initial,emit([net,rule,...rows]),kept),true,JSON.stringify(rows));
        assert.equal(kept.removed_unused_unassigned_net,false);
    };
    const settings=["CANVAS","LAYER","LAYER_PHYS","ACTIVE_LAYER","RULE_TEMPLATE","RULE",
        "SILK_OPTS","D3_ATTRIBUTE","PREFERENCE","PANELIZE"].map(kind=>rec(kind,kind,{}));
    checkRemainder([...settings,rec("PRIMITIVE",'["PRIMITIVE","ALL"]',{display:true,pick:false}),
        rec("POLY","outline",{polyType:"NORMAL",layerId:11,netName:""}),rec("STRING","silk",{layerId:3}),
        peer,rec("VIA","named-via",{netName:"SIG"}),rec("PAD_NET","pin",{padNet:"SIG"}),
        rec("NET",'["NET","SIG"]',{}),rec("RULE_SELECTOR",'["RULE_SELECTOR",["NET","SIG"]]',{})],true);
    for (const [kind,body] of [
        ["LINE",{layerId:1,netName:""}],["ARC",{layerId:2,netName:null}],["POLY",{layerId:15,polyType:"NORMAL",netName:""}],
        ["POLY",{layerId:11,polyType:"?",netName:""}],["FILL",{layerId:1}],["STRING",{layerId:1,netName:""}],
        ["VIA",{netName:"  "}],["PAD",{netName:""}],["POUR",{netName:null}],["POURED",{}],
        ["PAD_NET",{padNet:""}],["FOOTPRINT_NET",{net:""}],["FUTURE",{}],["RULE_SELECTOR",{}],
        ["PRIMITIVE",{display:true,pick:true}],["LINE",{}]
    ]) checkRemainder([rec(kind,"remaining",body)],false);
    checkRemainder([rec("PRIMITIVE",'["PRIMITIVE","ALL"]',{display:true,pick:false,netName:""})],false);
    checkRemainder([rec("PRIMITIVE",'["PRIMITIVE","ALL"]',{display:true,pick:"false"})],false);
    const pref=(key,value)=>rec("PRIMITIVE",JSON.stringify(["PRIMITIVE",...key]),value);
    checkRemainder([pref(["PAD"],{display:true,pick:true,transparency:0}),
        pref(["PICTURE"],{display:true,pick:false,transparency:0.5}),
        pref(["0-ALL",0],{display:true}),pref(["0-DRC",0],{color:"#00ffcc"}),
        pref(["0-BOARDSHAPE",0],{display:true,color:"#fedcba"}),
        pref(["BACKGROUND"],{color:"#1234AB"})],true);
    for(const row of [pref(["PAD"],{display:true,pick:false,transparency:-1}),
        pref(["TRACK"],{display:true,pick:true,transparency:"1"}),
        pref(["TRACK"],{display:true,pick:true,transparency:0,netName:""}),
        pref(["0-ALL",1],{display:true}),pref(["0-DRC",0],{color:"#xyz"}),
        pref(["0-DRC",0],{color:"#123456",netName:""}),pref(["UNRECOGNIZED"],{color:"#123456"})])
        checkRemainder([row],false);
    checkRemainder([rec("RULE","custom",{selector:["NET",""]})],false);
    checkRemainder([rec("RULE_TEMPLATE","custom",{condition:{padNet:""}})],false);
    for (const [index,primitive] of [[1,"copper_line"],[2,"through_via"]]) {
        const kind=cases[index][2],target=rec(kind,id,{...sourceBody(kind),netName:null});
        const other=rec("VIA","other",{netName:""});
        const remove={kind:"remove",primitive,id};
        assert.equal(h.pcbDelta(remove,id,emit([net,rule,target,other]),emit([other])),false);
        assert.equal(h.pcbDelta(remove,id,emit([net,rule,target,other]),emit([net,rule,other])),true);
        assert.equal(h.pcbDelta(remove,id,emit([net,rule,target]),emit([])),true);
    }
    for(const body of [
        source.replace('"width":80','"width":2.032'),source.replace('"width":8}','"width":9}'),
        source.replace('"ticket":4','"ticket":5'),source.replace('"plated":false','"plated":true'),
        source.replace('"ruleKeyValue":{}','"ruleKeyValue":{"extra":1}'),
        emit([net,policy,part,peer]),emit([net,peer,rule,part,policy]),emit([net,policy,rule,part,peer,rule])
    ]) assert.equal(h.pcbDelta(c,id,before,body),false);
});

test("only an exact or native three-place mm ellipse width corroborates the requested mil pad",async()=>{
    for(const [diameter,rounded] of [[122,3.099],[123,3.124]]) {
        const h=host(),c={...cases[4][0],pad_diameter:diameter};
        const {id}=await h.applyChange(c,null);
        const raw=h.records.get(id);
        for(const width of [rounded,diameter,diameter*0.0254]){
            raw.Pad=["ELLIPSE",width,diameter];
            assert.equal(await h.verifyChange(c,id,null),true);
        }
        for(const width of [rounded+0.001,rounded-0.001,rounded+0.00001,0,NaN,"3.099"]){
            raw.Pad=["ELLIPSE",width,diameter];
            assert.equal(await h.verifyChange(c,id,null),false);
        }
        raw.Pad=["ELLIPSE",rounded,diameter];
        const pad={...sourceBody("PAD"),defaultPad:{padType:"ELLIPSE",width:diameter,height:diameter}};
        assert.equal(h.pcbDelta(c,id,emit([]),emit([rec("PAD",id,pad)])),true);
        pad.defaultPad.width+=0.001;
        assert.equal(h.pcbDelta(c,id,emit([]),emit([rec("PAD",id,pad)])),false);
        raw.Pad[2]+=0.001;
        assert.equal(await h.verifyChange(c,id,null),false);
    }
});

test("an explicit null net is unassigned, missing fields and mismatched named nets fail", async () => {
    for(const i of [0,1,2,4]){
        const base=cases[i][0], change=("net" in base) ? {...base,net:""} : base;
        const h=host();
        const {id}=await h.applyChange(change,null);
        const row=h.records.get(id);
        row.Net=null;
        assert.equal(await h.verifyChange(change,id,null),true);
        if(base.net)assert.equal(await h.verifyChange(base,id,null),false);
        row.Net=undefined;
        assert.equal(await h.verifyChange(change,id,null),false);
        row.Net="N";
        assert.equal(await h.verifyChange(change,id,null),false);
    }
});

test("equal bounding boxes cannot stand in for a closed rectangular outline", async () => {
    const [change] = cases[0];
    const api = host();
    const {id} = await api.applyChange(change,null);
    for (const path of [
        [-10,15,"L",150,200,-10,200,150,15,-10,15],
        [-10,15,"L",150,15,150,200,-10,200],
        [-10,15,"ARC",90,150,15,150,200,-10,200,-10,15]
    ]) {
        api.records.get(id).Polygon=polygon(path);
        assert.equal(await api.verifyChange(change,id,null), false);
    }
    api.records.get(id).Polygon=polygon([150,200,"L",150,15,"L",-10,15,-10,200,150,200]);
    assert.equal(await api.verifyChange(change,id,null), true);
});

test("moving a component retains the designator, side and footprint identity", async () => {
    const change={kind:"move_component",id:"part",at,rotation:180};
    const api=host();
    api.records.set("part",{PrimitiveType:"Component",PrimitiveId:"part",PrimitiveLock:false,
        Designator:"U4",Footprint:{uuid:"pkg"},Layer:2,X:0,Y:40,Rotation:10});
    api.eda.sys_FileManager.getDocumentSource=async()=>placedSource("part",{locked:false,groupId:0,layerId:2,x:0,y:40,angle:10},"U4");
    const {before}=await api.inspectChange(change);
    api.records.get("part").PrimitiveLock=true;
    assert.equal((await api.inspectChange(change)).issue, "pcb_primitive_locked");
    api.records.get("part").PrimitiveLock=false;
    await api.applyChange(change,before);
    assert.equal(await api.verifyChange(change,"part",before),true);
    api.records.get("part").Layer=1;
    assert.equal(await api.verifyChange(change,"part",before),false);
});

test("a move at the same position and equivalent angle is rejected in preview and source verification",async()=>{
    const h=host(),change={kind:"move_component",id:"part",at,rotation:90};
    const part={PrimitiveType:"Component",PrimitiveId:change.id,PrimitiveLock:false,
        Designator:"U1",Footprint:{uuid:"pkg"},Layer:1,X:at.x,Y:at.y};
    const source=angle=>placedSource(change.id,{locked:false,groupId:0,layerId:1,...at,angle},"U1");
    h.eda.sys_FileManager.getDocumentSource=async()=>source(h.records.get(change.id).Rotation);
    for (const angle of [90,-270,450]) {
        h.records.set(change.id,{...part,Rotation:angle});
        assert.equal((await h.inspectChange(change)).issue,"no_change");
        assert.equal(h.pcbDelta(change,change.id,source(angle),source(90)),false);
    }
    assert.ok((await h.inspectChange({...change,rotation:180})).before);
    assert.ok((await h.inspectChange({...change,at:{...at,x:at.x+1}})).before);
    assert.equal(h.pcbDelta(change,change.id,source(0),source(90)),true);
    assert.deepEqual(h.writes,[]);
});

test("unknown net, disabled layer, wrong pad class and a tab change stop before any write", async () => {
    const api=host();
    assert.equal((await api.inspectChange({...cases[1][0],net:"absent"})).issue,"pcb_net_missing");
    assert.equal((await api.inspectChange({...cases[1][0],layer:24})).issue,"pcb_layer_unavailable");
    api.records.set("p",{PrimitiveType:"ComponentPad",PrimitiveId:"p",PrimitiveLock:false,Layer:12});
    assert.equal((await api.inspectChange({kind:"remove",primitive:"npth_pad",id:"p"})).issue,"pcb_primitive_type");
    assert.deepEqual(api.writes,[]);
    const switched=host(async () => false);
    assert.equal(await switched.applyChange(cases[0][0],null),null);
    assert.deepEqual(switched.writes,[]);
});

test("an API-visible primitive must also have one direct record in this PCB to be removable", async () => {
    const api=host(), [add,primitive]=cases[1];
    const {id}=await api.applyChange(add,null);
    const remove={kind:"remove",primitive,id};
    const source=await api.eda.sys_FileManager.getDocumentSource();
    const [head,record]=source.split("\n");
    for (const rejected of [head,head+"\n"+record+"\n"+record,source+"\n"+head,
        source.replace('"PCB"','"FOOTPRINT"'),source.replace('"LINE"','"PAD"'),
        head+"\n"+record.split("||")[0]+"|||",
        head+"\n"+sourceRow("LINE",id,{...sourceBody("LINE"),parentId:"footprint"})]) {
        assert.equal((await api.inspectChange(remove,rejected)).issue,"pcb_ownership_unverified");
    }
    assert.deepEqual(api.writes,["create"]);
});

test("a footprint-pad ID collision disallows removal even with a same-ID top-level PAD", async () => {
    const api=host(), [add,primitive]=cases[4];
    const {id}=await api.applyChange(add,null);
    api.eda.pcb_PrimitiveComponent.getAll=async()=>[{
        ...state({PrimitiveId:"owner"}),getAllPins:async()=>[state({PrimitiveId:id,ParentComponentPrimitiveId:"owner"})]
    }];
    assert.equal((await api.inspectChange({kind:"remove",primitive,id})).issue,"pcb_ownership_unverified");
    assert.deepEqual(api.writes,["create"]);
});

test("a single segment rejects crossings, T junctions and overlaps while allowing endpoint contact or another layer",async()=>{
    const h=host();
    const change={kind:"add_track",layer:1,net:"",start:{x:0,y:0},end:{x:10,y:0},line_width:1};
    const line=(a,b,layer=1)=>h.records.set("old",{PrimitiveId:"old",PrimitiveType:"Line",Layer:layer,Net:"",
        StartX:a[0],StartY:a[1],EndX:b[0],EndY:b[1],
        Source:{...sourceBody("LINE"),netName:null,layerId:layer,startX:a[0],startY:a[1],endX:b[0],endY:b[1]}});
    assert.deepEqual(await h.inspectChange(change),{before:null});
    for(const [a,b] of [[[5,-1],[5,1]],[[5,0],[5,1]],[[5,0],[15,0]],[[10,0],[0,0]],[[0,-3],[0,3]]]){
        line(a,b);assert.equal((await h.inspectChange(change)).issue,"pcb_track_split_risk");
    }
    line([10,0],[10,4]);assert.deepEqual(await h.inspectChange(change),{before:null});
    line([5,-1],[5,1],2);assert.deepEqual(await h.inspectChange(change),{before:null});
    h.eda.pcb_Layer.getAllLayers=async()=>[{id:1,type:"PLANE",layerStatus:1,locked:false}];
    assert.equal((await h.inspectChange(change)).issue,"pcb_layer_unavailable");
    assert.deepEqual(h.writes,[]);
});
test("through vias respect active stack locks and deliberately unassigned vias need no catalog net",async()=>{
    const h=host(),change={...cases[2][0],net:""};
    h.eda.pcb_Net.getAllNetsName=async()=>{throw Error("unassigned");};
    assert.deepEqual(await h.inspectChange(change),{before:null});
    h.eda.pcb_Layer.getAllLayers=async()=>[{id:1,type:"SIGNAL",layerStatus:2,locked:true}];
    assert.equal((await h.inspectChange(change)).issue,"pcb_layer_unavailable");
});

test("shared copper endpoints require the requested net in each available source or getter observation",async()=>{
    const c={kind:"add_track",net:"N",layer:1,start:{x:0,y:0},end:{x:10,y:0},line_width:1};
    const h=host();
    const data=netName=>({...sourceBody("LINE"),netName,startX:10,startY:0,endX:14,endY:4});
    const peer=net=>state({Layer:1,Net:net,StartX:14,StartY:4,EndX:10,EndY:0});
    for(const [want,srcNet,getterNet,allowed] of [
        ["N","N","N",true],["N","other","N",false],["N","N","other",false],
        ["N",undefined,"N",false],["N","N",undefined,false],["N","n","n",false],
        ["",null,"",true],["","",null,true],["","",undefined,false],["","N","",false]
    ]){
        const source=sourceHead+"\n"+sourceRow("LINE","peer",data(srcNet));
        h.eda.pcb_PrimitiveLine.getAll=async()=>[peer(getterNet)];
        assert.equal((await h.inspectChange({...c,net:want},source)).issue,allowed?undefined:"pcb_track_split_risk");
    }
    assert.deepEqual(h.writes,[]);
    const result=await exerciseSave({change:c,mapSource:s=>s.trimEnd()+"\n"+sourceRow("LINE","peer",data("other"))});
    assert.equal(result.reply.state,"rejected");assert.equal(result.saves,0);assert.deepEqual(result.writes,[]);
});

test("via center protection includes standalone source and footprint getters but excludes only the via being modified",async()=>{
    const c=cases[2][0],h=host(),api=h.eda.pcb_PrimitiveVia;
    const row=(x,y)=>sourceRow("VIA","via",{...sourceBody("VIA"),centerX:x,centerY:y,netName:"different"});
    assert.equal((await h.inspectChange(c,sourceHead+"\n"+row(at.x,at.y))).issue,"pcb_via_center_occupied");
    assert.equal((await h.inspectChange(c,sourceHead+"\n"+row(at.x,null))).issue,"pcb_via_centers_unverified");
    const footprint=(x,y)=>state({PrimitiveId:"ownerlocal",X:x,Y:y});
    api.getAll=async()=>[footprint(at.x,at.y)];
    assert.equal((await h.inspectChange(c,sourceHead)).issue,"pcb_via_center_occupied");
    api.getAll=async()=>[footprint(at.x+.001,at.y)];
    assert.deepEqual(await h.inspectChange(c,sourceHead),{before:null});
    assert.deepEqual(h.writes,[]);
    const f=host(),{id}=await f.applyChange(c,null),source=await f.eda.sys_FileManager.getDocumentSource();
    const modify={...c,kind:"modify_via",id,diameter:c.diameter+1};
    assert.equal((await f.inspectChange(modify,source)).before.id,id);
    const target={x:14,y:12};
    assert.equal((await f.inspectChange({...modify,at:target},source+row(14,12))).issue,"pcb_via_center_occupied");
    f.eda.pcb_PrimitiveVia.getAll=async()=>[state(f.records.get(id)),footprint(14,12)];
    assert.equal((await f.inspectChange({...modify,at:target},source)).issue,"pcb_via_center_occupied");
    f.eda.pcb_PrimitiveVia.getAll=async()=>[];
    assert.equal((await f.inspectChange(modify,source)).issue,"pcb_via_centers_unverified");
    assert.deepEqual(f.writes,["create"]);
    const result=await exerciseSave({change:c,mapSource:s=>s.trimEnd()+"\n"+row(at.x,at.y)});
    assert.equal(result.reply.state,"rejected");assert.equal(result.saves,0);assert.deepEqual(result.writes,[]);
});

test("rectangle add and resize reject an identical board perimeter independently of winding, width or native shorthand",async()=>{
    const c=cases[0][0],h=host(),api=h.eda.pcb_PrimitivePolyline;
    const src=(layerId,path)=>sourceHead+"\n"+sourceRow("POLY","peer",{...sourceBody("POLY"),layerId,path,width:2});
    const reverse=[150,200,"L",150,15,-10,15,-10,200,150,200];
    assert.equal((await h.inspectChange(c,src(11,[reverse]))).issue,"pcb_graphic_exists");
    assert.deepEqual(await h.inspectChange(c,src(3,reverse)),{before:null});
    const shifted={min:{x:-9,y:15},max:{x:151,y:200}};
    assert.deepEqual(await h.inspectChange({...c,rect:shifted},src(11,reverse)),{before:null});
    const rectangle={getSource:()=>["R",-10,200,160,185,0,0],getCenter:async()=>({x:70,y:107.5})};
    api.getAll=async()=>[state({PrimitiveId:"peer",Layer:11,Polygon:rectangle})];
    assert.equal((await h.inspectChange(c,sourceHead)).issue,"pcb_graphic_exists");
    assert.deepEqual(h.writes,[]);
    const f=host(),{id}=await f.applyChange(c,null),source=await f.eda.sys_FileManager.getDocumentSource();
    const resize={kind:"resize_outline_rect",id,rect:shifted},path=[-9,15,"L",151,15,151,200,-9,200,-9,15];
    assert.equal((await f.inspectChange(resize,source)).before.id,id);
    assert.equal((await f.inspectChange(resize,source+sourceRow("POLY","peer",{...sourceBody("POLY"),path}))).issue,"pcb_graphic_exists");
    assert.deepEqual(f.writes,["create"]);
    const result=await exerciseSave({change:c,mapSource:s=>s.trimEnd()+"\n"+sourceRow("POLY","peer",sourceBody("POLY"))});
    assert.equal(result.reply.state,"rejected");assert.equal(result.saves,0);assert.deepEqual(result.writes,[]);
});
test("through vias need both unique outer layers and an unlocked active stack on create and remove",async()=>{
    const h=host(),[change,primitive]=cases[2];
    const top={id:1,type:"SIGNAL",layerStatus:1,locked:false},bottom={...top,id:2,layerStatus:2};
    const inner={...top,id:15,type:"PLANE"},multi={...top,id:12,type:"OTHER"};
    const stack=[top,bottom,inner,multi];
    for (const layers of [[top,bottom],stack,[top,bottom,{...inner,layerStatus:0,locked:true}],
        [top,bottom,{...inner,id:80,layerStatus:0,locked:true}],[top,bottom,{...top,id:80,type:"OTHER",locked:true}]]) {
        h.eda.pcb_Layer.getAllLayers=async()=>layers;
        assert.deepEqual(await h.inspectChange(change),{before:null});
    }
    const {id}=await h.applyChange(change,null);
    for (const layers of [[],[top],[bottom],[top,bottom,top],[...stack,inner],[...stack,multi],
        [top,{...bottom,layerStatus:0}],[top,{...bottom,locked:true}],[top,{...bottom,type:"PLANE"}],
        [top,bottom,{...inner,locked:true}],[top,bottom,{...inner,locked:undefined}],
        [top,bottom,{...inner,type:"OTHER"}],[top,bottom,{...inner,layerStatus:3}],
        [top,bottom,{...inner,id:80}],[top,bottom,{...top,id:80,locked:true}],
        [top,bottom,{...top,id:80,layerStatus:undefined}],
        [top,bottom,{...multi,locked:true}],[top,bottom,{...multi,layerStatus:0}],
        [top,bottom,{...multi,type:"SIGNAL"}]]) {
        h.eda.pcb_Layer.getAllLayers=async()=>layers;
        for (const op of [change,{kind:"remove",primitive,id}]) {
            assert.equal((await h.inspectChange(op)).issue,"pcb_layer_unavailable",JSON.stringify(layers));
        }
    }
    assert.deepEqual(h.writes,["create"]);
});
test("native one-ring array and rectangle shorthand corroborate geometry without accepting multiple rings",async()=>{
    const h=host(),change=cases[5][0],{id}=await h.applyChange(change,null);
    const row=h.records.get(id);
    const path=row.ComplexPolygon.getSource();
    Object.assign(row,{PourName:"auto",PourPriority:2,LineWidth:0.2});
    assert.equal(await h.verifyChange(change,id,null),true);
    row.PreserveSilos=true;
    assert.equal(await h.verifyChange(change,id,null),false);
    row.PreserveSilos=false;
    row.ComplexPolygon=polygon([path]);
    assert.equal(await h.verifyChange(change,id,null),true);
    row.ComplexPolygon=polygon([path,path]);
    assert.equal(await h.verifyChange(change,id,null),false);
    row.ComplexPolygon={getSource:()=>["R",-10,200,160,185,0,0],getCenter:async()=>({x:70,y:107.5})};
    assert.equal(await h.verifyChange(change,id,null),true);
});
test("unpositioned component attributes may follow the rotation but cannot change other fields",()=>{
    const h=host(),c={kind:"move_component",id:"a",at:{x:100,y:50},rotation:90};
    const sample=(x,y,angle,attrAngle,hx=null,hy=null,visible=false)=>{
        const rec=(type,id,data)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|";
        return ['{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|',
            rec("COMPONENT","a",{locked:false,groupId:0,layerId:1,x,y,angle}),
            rec("ATTR","attr",{parentId:"a",x:hx,y:hy,angle:attrAngle,visible})].join("\n");
    };
    const before=sample(0,0,0,0);
    assert.equal(h.pcbDelta(c,"a",before,sample(100,50,90,90)),true);
    for (const bad of [sample(100,50,90,90,0,0),sample(100,50,90,10),sample(100,50,90,90,null,null,true)])
        assert.equal(h.pcbDelta(c,"a",before,bad),false);
});
test("complete source delta catches other modified geometry before save, including native track splitting",async()=>{
    const h=host(),q=cases[1][0];
    const head='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|';
    const rec=(type,id,body)=>JSON.stringify({type,id})+"||"+JSON.stringify(body)+"|";
    const old=rec("LINE","old",{endX:10}),newTrack=rec("LINE","new",sourceBody("LINE"));
    const before=[head,old].join("\n"),after=[head,newTrack,old].join("\n");
    assert.equal(h.pcbDelta(q,"new",before,after),true);
    assert.equal(h.pcbDelta(q,"new",before,after+"\n"+rec("LINE","split",{})),false);
    assert.equal(h.pcbDelta(q,"new",before,after.replace('"endX":10','"endX":5')),false);
    assert.equal(h.pcbDelta(q,"new",before,before),false);
    const panel=rec("PANELIZE","settings",{enabled:false,counts:[2,3]});
    const sorted=rec("PANELIZE","settings",{counts:[2,3],enabled:false});
    const delta=post=>h.pcbDelta(q,"new",before+"\n"+panel,after+"\n"+post);
    assert.ok(delta(panel));
    assert.ok(delta(panel.slice(0,-1)));
    assert.equal(delta(sorted),false);
    const noSep=before+"\n"+panel.slice(0,-1);
    const newLast=before+"\n"+panel+"\n"+newTrack.slice(0,-1);
    assert.ok(h.pcbDelta(q,"new",noSep,newLast));
    assert.ok(h.pcbDelta({kind:"remove",primitive:"copper_line"},"new",newLast,noSep));
    assert.equal(h.pcbDelta(q,"new",noSep,newLast.slice(0,-1)),false);
    assert.equal(h.pcbDelta(q,"new",noSep,before+"\n"+panel.slice(0,-1)+"\n"+newTrack),false);
    assert.equal(delta(sorted.replace("false","true")),false);
    assert.equal(delta(sorted.replace("[2,3]","[3,2]")),false);
    assert.equal(delta(sorted+"\n"+panel),false);
    assert.equal(delta(""),false);
    const move={kind:"move_component",id:"p",at:{x:5,y:10},rotation:0};
    const comp=(x,val)=>rec("COMPONENT","p",{locked:false,groupId:0,layerId:1,x,y:10,angle:0,attrs:{Value:val}});
    const label=x=>rec("ATTR","label",{parentId:"p",x,y:4,angle:0,key:"Designator",value:"U1"});
    const a=[head,comp(0,"foo"),label(1)].join("\n");
    const b=[head,comp(5,"foo"),label(6)].join("\n");
    assert.equal(h.pcbDelta(move,"p",a,b),true);
    assert.equal(h.pcbDelta(move,"p",a,b.replace('"Value":"foo"','"Value":"bar"')),false);
    assert.equal(h.pcbDelta(move,"p",a,b.replace('"x":6','"x":600')),false);
});
async function exerciseSave({change=cases[0][0],removing,mismatch,collateral=false,late=false,
    badGetter=false,switchTab=false,ack=true,mapSource=value=>value,setup}={}) {
    const h=host();
    let before=setup?await setup(h):null;
    if (removing) {
        const [add,primitive]=removing,{id}=await h.applyChange(add,null);
        change={kind:"remove",primitive,id};
        before=(await h.inspectChange(change)).before;
    }
    const load=name=>readFileSync(join(__dirname,"..","editor",name),"utf8");
    const asyncFn=Object.getPrototypeOf(async()=>{}).constructor;
    const desktop=["desktop.js","tab_inventory.js","save_scope.js","source_guard.js"].map(load).join("\n");
    const run=new asyncFn("eda","req","uuid","friendlyName","version",
        desktop+"\n"+["pcb_guard.js","pcb_source.js","pcb_rebuild.js","pcb_change.js","pcb_route_guard.js","pcb_placement.js","pcb_route_constraints.js","pcb_apply.js"].map(load).join("\n"));
    const saveBinding=new asyncFn("eda","uuid","friendlyName","version","source",desktop+"\nreturn (await saveScene('board',source)).binding;");
    const source=h.eda.sys_FileManager.getDocumentSource;
    let changedReads=0;
    h.eda.sys_FileManager.getDocumentSource=async()=>{
        const row=h.records.get("id-1");
        if (row) {
            changedReads++;
            if (mismatch) Object.assign(row.Source,mismatch);
            if (collateral || (late && changedReads===2)) {
                h.records.set("extra",{PrimitiveType:"Line",PrimitiveId:"extra",Source:sourceBody("LINE")});
            }
        }
        return mapSource(await source(),!!row);
    };
    if (badGetter) h.eda.pcb_PrimitivePolyline.get=async()=>undefined;
    h.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"pr",friendlyName:"Demo"})};
    const pcbDoc={uuid:"board",name:"Board",parentProjectUuid:"pr"};
    h.eda.dmt_Pcb={getCurrentPcbInfo:async()=>pcbDoc,getAllPcbsInfo:async()=>[pcbDoc]};
    h.eda.dmt_Schematic={getAllSchematicsInfo:async()=>[],getAllSchematicPagesInfo:async()=>[]};
    h.eda.dmt_EditorControl={getSplitScreenTree:async()=>({tabs:[{tabId:"tab",documentType:3,documentUuid:"board"}]})};
    let tabId="tab";
    h.eda.dmt_SelectControl={getCurrentDocumentInfo:async()=>({documentType:3,uuid:"board",tabId,parentProjectUuid:"pr"})};
    let saves=0;h.eda.pcb_Document={save:async()=>{saves++;if(switchTab) tabId="other";return ack;}};
    const binding=await saveBinding(h.eda,"pr","Demo","v",await h.eda.sys_FileManager.getDocumentSource());
    const guard=binding.guard;
    const reply=await run(h.eda,{input:{change,pcb_id:"board",tab:"tab",version:"v",before,guard,
        save:true,save_binding:binding,expires:Date.now()/1000+60}},"pr","Demo","v");
    return {reply,saves,writes:h.writes};
}
// Change only how the two native read paths represent the new object.
function afterCreation(api,edit) {
    return h=>{
        const family=h.eda[api],create=family.create;
        family.create=async(...args)=>{
            const item=await create(...args);
            edit(h.records.get(item.getState_PrimitiveId()));
            return item;
        };
        return null;
    };
}
test("track additions accept independent endpoint ordering but refuse changes to endpoints, layer, width or net",async()=>{
    const change=cases[1][0],a=change.start,b=change.end;
    const getter={StartX:b.x,StartY:b.y,EndX:a.x,EndY:a.y};
    const source={startX:b.x,startY:b.y,endX:a.x,endY:a.y};
    for(const [native,record,accepted] of [
        [getter,{},true],[{},source,true],[getter,source,true],
        [{...getter,StartX:b.x+0.00001},source,false],[getter,{...source,endY:a.y+0.00001},false],
        [{...getter,Net:"OTHER"},source,false],[getter,{...source,layerId:2},false],
        [getter,{...source,width:change.line_width+1},false],
    ]){
        const run=await exerciseSave({change,setup:afterCreation("pcb_PrimitiveLine",row=>{
            Object.assign(row,native);Object.assign(row.Source,record);
        })});
        assert.deepEqual(run.writes,["create"]);
        assert.equal(run.reply.state,accepted?"verified":"unknown");
        assert.equal(run.saves,accepted?1:0);
    }
});
test("new NPTH reads back both exact round tuples, preserving independent native and source checks before save",async()=>{
    const change=cases[4][0],d=change.hole_diameter;
    for(const [hole,sourceHole,accepted] of [
        [["ROUND",d],{},true],[["ROUND",d,d],{},true],
        [["ROUND",d,d+0.001],{},false],[["ROUND",d,d,d],{},false],
        [["SLOT",d,d],{},false],[["ROUND",String(d)],{},false],
        [["ROUND",d,d],{height:d+0.001},false],[["ROUND",d,d],{holeType:"SLOT"},false],
    ]){
        const run=await exerciseSave({change,setup:afterCreation("pcb_PrimitivePad",row=>{
            row.Hole=hole;
            row.Source.hole={...row.Source.hole,...sourceHole};
        })});
        assert.deepEqual(run.writes,["create"]);
        assert.equal(run.reply.state,accepted?"verified":"unknown");
        assert.equal(run.saves,accepted?1:0);
    }
});
test("only an explicit via can introduce a named net and its exact source pair",async()=>{
    const c={kind:"add_via",create_named_net:true,net:"测试 N",at,hole_diameter:10,diameter:20};
    const peer=rec("ACTIVE_LAYER","active",{layerId:1});
    const net=rec("NET",JSON.stringify(["NET",c.net]),emptyNet.data);
    const selector=rec("RULE_SELECTOR",JSON.stringify(["RULE_SELECTOR",["NET",c.net]]),emptySelector.data);
    const via=rec("VIA","id-1",{...sourceBody("VIA"),netName:c.net});
    const before=emit([peer]),after=emit([net,selector,via,peer]);
    const h=host();
    let listed=[];
    h.eda.pcb_Net.getAllNetsName=async()=>listed;
    assert.deepEqual(await h.inspectChange(c,before),{before:null});
    assert.deepEqual(await h.inspectChange({...c,create_named_net:false},before),{issue:"pcb_net_missing"});
    for(const src of [emit([net,peer]),emit([selector,peer]),emit([via,peer]),before.replace('"ticket":1','"ticket":2')])
        assert.deepEqual(await h.inspectChange(c,src),{issue:"pcb_net_unverified"});
    listed=[c.net];
    assert.deepEqual(await h.inspectChange(c,before),{issue:"pcb_net_unverified"});
    assert.deepEqual(await h.inspectChange(c,after),{issue:"pcb_net_exists"});
    assert.deepEqual(await h.applyChange(c,null,undefined,before),{precondition_failed:true});
    assert.deepEqual(h.writes,[]);
    const delta={};
    assert.equal(h.pcbDelta(c,"id-1",before,after,delta),true);
    assert.deepEqual(delta,{initialized_unassigned_net:false,removed_unused_unassigned_net:false,sequential_tickets:true,created_named_net:c.net});
    assert.equal(h.pcbDelta({...c,create_named_net:false},"id-1",before,after),false);
    for (const rows of [[via,peer],[net,via,peer],[selector,via,peer],[net,net,selector,via,peer],
        [net,selector,via,peer,emptyNet],[net,selector,via,{...peer,data:{layerId:2}}],
        [net,{...selector,data:{...selector.data,ruleKeyValue:{NET_LENGTH_TOLERANCE:["default",null]}}},via,peer],
        [net,selector,{...via,data:{...via.data,netName:"别名"}},peer],
        [{...net,key:JSON.stringify(["NET","other"])},selector,via,peer]]) {
        assert.equal(h.pcbDelta(c,"id-1",before,emit(rows)),false);
    }
    assert.equal(h.pcbDelta(c,"id-1",emit([net,peer]),after),false);
    assert.equal(h.pcbDelta(c,"id-1",before,after.replace('"ticket":1','"ticket":5')),false);

    // Exercise the actual mutation, readback and save scripts; the underlying
    // host keeps its net list, primitive getter and source records independent.
    async function run(fault){
        return exerciseSave({change:c,setup:async f=>{
            f.eda.pcb_Net.getAllNetsName=async()=>f.records.size?(fault==="list"?[]:[c.net]):[];
            return null;
        },mapSource:(_s,changed)=>!changed?before:emit([net,selector,
            {...via,data:{...via.data,...(fault==="source"?{centerX:0}:{})}},peer,
            ...(fault==="peer"?[emptyNet]:[])])});
    }
    const ok=await run();
    assert.equal(ok.reply.state,"verified"); assert.equal(ok.reply.delta.created_named_net,c.net);
    assert.equal(ok.saves,1); assert.deepEqual(ok.writes,["create"]);
    for(const fault of ["list","source","peer"]){
        const r=await run(fault);
        assert.equal(r.reply.state,"unknown");assert.equal(r.saves,0);assert.deepEqual(r.writes,["create"]);
    }
});
test("unqualified component moves require a unique unlocked source pose before dispatch and saving",async()=>{
    const change={kind:"move_component",id:"part",at:{x:70,y:20},rotation:90};
    const initial={x:10,y:20,angle:0,layerId:1,locked:false,groupId:0};
    const placed={PrimitiveId:"part",PrimitiveType:"Component",PrimitiveLock:false,Layer:1,
        X:10,Y:20,Rotation:0,Designator:"U1",Footprint:{uuid:"pkg"}};
    const h=host();h.records.set("part",placed);
    for(const patch of [{locked:true},{locked:undefined},{groupId:"assembly"},{partitionId:"zone"},
        {parentComponentId:"other"},{parentId:"board-group"},{x:11},{angle:90},{layerId:2}]){
        const src=placedSource("part",{...initial,...patch},"U1");
        assert.equal((await h.inspectChange(change,src)).issue,"pcb_ownership_unverified");
        if(patch.locked || patch.groupId || patch.partitionId || patch.parentId || patch.parentComponentId)
            assert.equal(h.pcbDelta(change,"part",src,placedSource("part",{...initial,...patch,...change.at,angle:90},"U1")),false);
    }
    for(const src of [placedSource("part",initial,"U2"),placedSource("part",initial,undefined),
        placedSource("part",initial,"U1",[sourceRow("COMPONENT","part",initial)]),
        placedSource("part",initial,"U1",[sourceRow("ATTR","also",{parentId:"part",key:"Designator",value:"U1"})])])
        assert.equal((await h.inspectChange(change,src)).issue,"pcb_ownership_unverified");
    h.records.set("part",{...placed,Designator:null});
    assert.ok((await h.inspectChange(change,placedSource("part",initial,undefined))).before);
    assert.equal((await h.inspectChange(change,placedSource("part",initial,"U1"))).issue,"pcb_ownership_unverified");
    for(const late of [null,{locked:true},{groupId:"new-group"}]){
        const setup=async f=>{
            const pose={...initial};f.records.set("part",{...placed});
            f.eda.sys_FileManager.getDocumentSource=async()=>placedSource("part",pose,"U1");
            const {before}=await f.inspectChange(change);
            const layers=f.eda.pcb_Layer.getAllLayers,modify=f.eda.pcb_PrimitiveComponent.modify;
            f.eda.pcb_Layer.getAllLayers=async()=>{if(late) Object.assign(pose,late);return layers();};
            f.eda.pcb_PrimitiveComponent.modify=async(id,p)=>{
                const result=await modify(id,p);Object.assign(pose,{x:p.x,y:p.y,angle:p.rotation});return result;
            };
            return before;
        };
        const {reply,writes,saves}=await exerciseSave({change,setup});
        assert.equal(reply.state,late?"rejected":"verified");
        assert.equal(saves,late?0:1);
        assert.deepEqual(writes,late?[]:["modify"]);
    }
});
test("removing an empty NET still referenced by a peer cannot authorize saving the native deletion",async()=>{
    for (const [remaining,expected] of [
        [rec("LINE","active",{layerId:1,netName:""}),"unknown"],
        [rec("FUTURE","unclassified",{}),"unknown"],
        [rec("POLY","frame",{layerId:11,polyType:"NORMAL",netName:""}),"verified"]
    ]) {
        const mapSource=(source,hasTarget)=>emit(hasTarget ? [
            emptyNet,emptySelector,rec("PAD","id-1",sourceBody("PAD")),remaining
        ] : [remaining]);
        const {reply,saves,writes}=await exerciseSave({removing:cases[4],mapSource});
        assert.equal(reply.state,expected);
        assert.equal(reply.accepted,true);
        assert.deepEqual(writes,["create","delete"]);
        if (expected==="verified") {
            assert.equal(saves,1);
            assert.equal(reply.delta.removed_unused_unassigned_net,true);
        } else {
            assert.equal(saves,0);
            assert.equal(reply.phase,"document_delta");
            assert.equal(reply.verified,false);
        }
    }
});
test("a failed getter or a peer inserted between delta and save never invokes save",async()=>{
    for (const [fault,phase] of [[{badGetter:true},"readback"],[{late:true},"before_save"]]) {
        const {reply,saves}=await exerciseSave(fault);
        assert.equal(saves,0);
        assert.equal(reply.state,"unknown");
        assert.equal(reply.phase,phase);
        assert.equal(reply.saved,false);
    }
});
test("a tab change after a PCB save preserves progress without certifying the final document",async()=>{
    const {reply,saves}=await exerciseSave({switchTab:true});
    assert.equal(reply.state,"unknown");assert.equal(reply.phase,"saved_readback");
    assert.ok(reply.saved&&reply.accepted&&reply.applied&&reply.id);assert.equal(reply.verified,false);
    assert.deepEqual(reply.pcb,{id:"board"});assert.ok(!("source" in reply));assert.equal(saves,1);
});
test("PCB save requires a boolean acknowledgement and a stable final read",async()=>{
    for(const [ack,state] of [[true,"verified"],[false,"save_failed"],[null,"unknown"]]){
        const {reply,saves}=await exerciseSave({ack});
        assert.equal(reply.state,state);assert.equal(reply.saved,ack);assert.equal(saves,1);
    }
});

test("a stable getter cannot authorize removing conflicting source geometry in any of the six families",async()=>{
    const casesByFamily=[
        [{layerId:1},{width:9},{path:[0,0,"L",5,3]},{netName:"P"}],
        [{layerId:3},{netName:"P"},{width:1},{startY:501}],
        [{viaType:"BLIND"},{netName:"P"},{centerY:500},{holeDiameter:11},{viaDiameter:21}],
        [{layerId:1},{text:"REV X"},{x:249},{angle:0},{mirror:false},{origin:"RIGHT_BOTTOM"}],
        [{netName:"P"},{plated:true},{layerId:1},{num:"02"},{centerX:300},{padAngle:90},
            {hole:{holeType:"SLOT",width:70,height:70}},{hole:{holeType:"ROUND",width:70,height:80}},
            {hole:{holeType:"ROUND",width:68,height:68}},{defaultPad:{padType:"RECT",width:80,height:80}},
            {defaultPad:{padType:"ELLIPSE",width:81,height:80}},{padOffsetX:5},{specialPad:[{}]}],
        [{layerId:1},{netName:"P"},{keepIsland:true},{pourType:{pourType:"GRID"}},{path:[[0,0,"L",8,3]]}]
    ];
    for (const [i,patches] of casesByFamily.entries()) {
        const [add,primitive,type]=cases[i], h=host(), {id}=await h.applyChange(add,null);
        const c={kind:"remove",primitive,id};
        for (const patch of patches) {
            const src=sourceHead+"\n"+sourceRow(type,id,{...sourceBody(type),...patch});
            assert.equal((await h.inspectChange(c,src)).issue,"pcb_ownership_unverified",primitive+JSON.stringify(patch));
            const {reply,writes,saves}=await exerciseSave({removing:cases[i],mismatch:patch});
            assert.equal(reply.state,"rejected",primitive+JSON.stringify(patch));
            assert.equal(reply.applied,false);
            assert.equal(saves,0);
            assert.deepEqual(writes,["create"]); // fixture setup only
        }
        assert.deepEqual(h.writes,["create"]);
    }
});

test("NPTH removal corroborates both circle dimensions, exact or rounded getter widths and round-hole encodings",async()=>{
    for (const [diameter,mm] of [[122,3.099],[123,3.124]]) {
        const h=host(), {id}=await h.applyChange(cases[4][0],null),raw=h.records.get(id);
        raw.Hole=["ROUND",70,70];
        raw.Source.defaultPad={padType:"ELLIPSE",width:diameter,height:diameter};
        const c={kind:"remove",primitive:"npth_pad",id};
        for (const width of [diameter,diameter*0.0254,mm]) {
            raw.Pad=["ELLIPSE",width,diameter];
            assert.deepEqual((await h.inspectChange(c)).before.default_pad_mil,
                {type:"ELLIPSE",width:diameter,height:diameter});
        }
        raw.Source.defaultPad.width+=0.001; // same rounded mm, different source width
        assert.equal((await h.inspectChange(c)).issue,"pcb_ownership_unverified");
        raw.Source.defaultPad.width=diameter;
        raw.Hole=["ROUND",70,71];
        assert.equal((await h.inspectChange(c)).issue,"pcb_ownership_unverified");
        assert.deepEqual(h.writes,["create"]);
    }
});

test("oppositely enumerated ends and equivalent closed rectangle representations corroborate removals",async()=>{
    const h=host(),{id}=await h.applyChange(cases[1][0],null), raw=h.records.get(id);
    const {startX,startY,endX,endY}=raw.Source;
    Object.assign(raw.Source,{startX:endX,startY:endY,endX:startX,endY:startY});
    assert.ok((await h.inspectChange({kind:"remove",primitive:"copper_line",id})).before);
    for (const i of [0,5]) {
        const h=host(),[add,primitive]=cases[i],{id}=await h.applyChange(add,null),raw=h.records.get(id);
        const getter= i===0 ? "Polygon" : "ComplexPolygon";
        raw[getter]={getSource:()=>["R",-10,200,160,185,0,0],getCenter:async()=>({x:70,y:107.5})};
        assert.ok((await h.inspectChange({kind:"remove",primitive,id})).before);
        raw[getter].getCenter=async()=>({x:71,y:107.5});
        assert.equal((await h.inspectChange({kind:"remove",primitive,id})).issue,"pcb_ownership_unverified");
    }
});

test("source-only and getter-only crossings, branches and overlaps stop before create; endpoint-only contact stays usable",async()=>{
    const h=host(), c={kind:"add_track",layer:1,net:"N",start:{x:0,y:0},end:{x:10,y:0},line_width:1};
    const data=(a,b,layerId)=>({...sourceBody("LINE"),layerId,startX:a[0],startY:a[1],endX:b[0],endY:b[1]});
    for (const [a,b,layerId,bad] of [
        [[5,-1],[5,1],1,true], [[5,0],[5,1],1,true], [[10,0],[0,0],1,true],
        [[9,0],[12,0],1,true], [[10,-2],[10,2],1,true], [[10,0],[10,3],1,false],
        [[5,-1],[5,1],2,false], [[0,5],[10,5],1,false]
    ]) {
        const src=sourceHead+"\n"+sourceRow("LINE","peer",data(a,b,layerId));
        assert.equal((await h.inspectChange(c,src)).issue,bad?"pcb_track_split_risk":undefined);
        h.eda.pcb_PrimitiveLine.getAll=async()=>[state({Net:"N",Layer:layerId,StartX:a[0],StartY:a[1],EndX:b[0],EndY:b[1]})];
        assert.equal((await h.inspectChange(c,sourceHead)).issue,bad?"pcb_track_split_risk":undefined);
        h.eda.pcb_PrimitiveLine.getAll=async()=>[];
    }
    assert.deepEqual(h.writes,[]);
    const peer=sourceRow("LINE","hidden",data([120,265],[120,275],1));
    const result=await exerciseSave({change:cases[1][0],mapSource:s=>s.trimEnd()+"\n"+peer});
    assert.equal(result.reply.state,"rejected");
    assert.equal(result.reply.applied,false);
    assert.equal(result.saves,0);
    assert.deepEqual(result.writes,[]);
});

test("native text alignment and pour-fill enum values agree with their source names",async()=>{
    const label=host(),{id}=await label.applyChange(cases[3][0],null),text=label.records.get(id);
    const removeText={kind:"remove",primitive:"silkscreen_text",id};
    const origins=["LEFT_TOP","LEFT_MIDDLE","LEFT_BOTTOM","CENTER_TOP","CENTER","CENTER_BOTTOM","RIGHT_TOP","RIGHT_MIDDLE","RIGHT_BOTTOM"];
    for (const [i,name] of origins.entries()) {
        text.AlignMode=i+1;
        text.Source.origin=name;
        assert.ok((await label.inspectChange(removeText)).before);
        text.Source.origin=origins[(i+1)%origins.length];
        assert.equal((await label.inspectChange(removeText)).issue,"pcb_ownership_unverified");
    }
    text.AlignMode=10;
    text.Source.origin="UNKNOWN";
    assert.equal((await label.inspectChange(removeText)).issue,"pcb_ownership_unverified");
    const pour=host();
    await pour.applyChange(cases[5][0],null);
    const raw=pour.records.get(id),removePour={kind:"remove",primitive:"copper_pour",id};
    for (const [source,native] of [["SOLID","solid"],["GRID","90grid"],["GRID45","45grid"]]) {
        raw.Source.pourType={pourType:source};
        raw.PourFillMethod=native;
        assert.ok((await pour.inspectChange(removePour)).before);
    }
    raw.Source.pourType={pourType:"UNKNOWN"};
    raw.PourFillMethod="unknown";
    assert.equal((await pour.inspectChange(removePour)).issue,"pcb_ownership_unverified");
});

test("sole named via removal binds native membership and both default source records",async()=>{
    const id="id-1",name="N",change={kind:"remove",primitive:"through_via",id};
    const peer=rec("ACTIVE_LAYER","active",{layerId:1}),via=rec("VIA",id,sourceBody("VIA"));
    const net=rec("NET",JSON.stringify(["NET",name]),emptyNet.data);
    const selector=rec("RULE_SELECTOR",JSON.stringify(["RULE_SELECTOR",["NET",name]]),emptySelector.data);
    const rows=[peer,net,selector,via],initial=emit(rows);
    const h=host();
    await h.applyChange(cases[2][0],null);
    const item=await h.eda.pcb_PrimitiveVia.get(id);
    let members=[item];
    h.eda.pcb_Net.getAllPrimitivesByNet=async()=>members;
    const preview=await h.inspectChange(change,initial);
    assert.equal(preview.before.may_remove_unused_named_net,name);
    for(const other of [
        rec("PAD_NET",'["PAD_NET","p","1","inner"]',{padNet:name}),
        rec("LINE","wire",{netName:name}),
        rec("RULE","rule",{nested:{target:["NET",name]}}),
        rec("UNKNOWN","opaque",{}),selector]){
        const actual=await h.inspectChange(change,emit([...rows,other]));
        assert.equal(actual.before.id,id);
        assert.equal(Object.hasOwn(actual.before,"may_remove_unused_named_net"),false);
    }
    for(const list of [[],[item,item],[state({PrimitiveId:"other",PrimitiveType:"Via",Net:name})],
        [state({PrimitiveId:id,PrimitiveType:"Pad",Net:name})],[state({PrimitiveId:id,PrimitiveType:"Via",Net:"other"})]]){
        members=list;
        assert.equal((await h.inspectChange(change,initial)).before.may_remove_unused_named_net,undefined);
        assert.deepEqual(await h.applyChange(change,preview.before,null,initial),{precondition_failed:true});
    }
    assert.deepEqual(h.writes,["create"]);
    members=[item];
    const changedRule={...selector,data:{...selector.data,copperValue:{width:8}}};
    assert.equal((await h.inspectChange(change,emit([peer,net,changedRule,via]))).before.may_remove_unused_named_net,undefined);

    const run=(mode,sourceBefore=initial)=>exerciseSave({change,setup:async f=>{
        await f.applyChange(cases[2][0],null);
        const target=await f.eda.pcb_PrimitiveVia.get(id);
        f.eda.pcb_Net.getAllNetsName=async()=>f.records.has(id)||["kept","stale_name","unwarned_kept"].includes(mode)?[name]:[];
        f.eda.pcb_Net.getAllPrimitivesByNet=async()=>f.records.has(id)||mode==="stale_member"?[target]:[];
        return (await f.inspectChange(change,sourceBefore)).before;
    },mapSource:(_,exists)=>exists?sourceBefore:emit(
        mode==="kept"?[peer,net,selector]:
        mode==="unwarned_kept"?[peer,net,changedRule]:
        mode==="partial"?[peer,selector]:mode==="collateral"?[{...peer,data:{layerId:2}}]:[peer])});
    const cleaned=await run("removed");
    assert.equal(cleaned.reply.state,"verified");
    assert.equal(cleaned.reply.delta.removed_unused_named_net,name);
    assert.deepEqual(cleaned.writes,["create","delete"]);assert.equal(cleaned.saves,1);
    for(const [mode,src] of [["kept",initial],["unwarned_kept",emit([peer,net,changedRule,via])]]){
        const kept=await run(mode,src);
        assert.equal(kept.reply.state,"verified");assert.equal(kept.saves,1);
        assert.equal(kept.reply.delta.removed_unused_named_net,undefined);
    }
    for(const [mode,src] of [["partial",initial],["stale_name",initial],["stale_member",initial],["collateral",initial],
        ["unwarned_removed",emit([peer,net,changedRule,via])]]){
        const r=await run(mode,src);
        assert.equal(r.reply.state,"unknown",mode);assert.equal(r.saves,0,mode);
        assert.deepEqual(r.writes,["create","delete"],mode);
    }
});
