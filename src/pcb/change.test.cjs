const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const definitions = ["pcb_source.js","pcb_change.js"].map(n=>readFileSync(join(__dirname,"..","editor",n),"utf8")).join("\n");
const bind = new Function("eda", "sameTab", "pcb", definitions + "\nreturn {inspectChange, applyChange, verifyChange, pcbDelta};");
const state = properties => Object.fromEntries(Object.entries(properties).map(([name, value]) =>
    ["getState_" + name, () => value]));
const at = {x:250, y:525};
const rect = {min:{x:-10,y:15}, max:{x:150,y:200}};
const polygon = data => ({getSource:() => data});

// An in-memory host keeps separate creation and readback paths and counts every mutation.
function host(sameTab = async () => true) {
    const eda = {
        pcb_Layer:{getAllLayers:async () => [1,2,3,4,11,12].map(id => ({id,type:id<=2?"SIGNAL":"OTHER",layerStatus:1,locked:false}))},
        pcb_Net:{getAllNetsName:async () => ["N"]},
        pcb_MathPolygon:{createPolygon:polygon}
    };
    const records = new Map();
    const writes = [];
    const sourceTypes={Via:"VIA",Pad:"PAD",Line:"LINE",Pour:"POUR",String:"STRING",Polyline:"POLY",Component:"COMPONENT"};
    eda.sys_FileManager = {getDocumentSource:async () => [
        '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|',
        ...[...records].map(([id,raw]) => JSON.stringify({type:sourceTypes[raw.PrimitiveType],id})+"||{}|")
    ].join("\n")+"\n"};
    const family = (api, type, decode) => {
        eda[api] = {
            create:async (...args) => {
                writes.push("create");
                const raw = {PrimitiveId:"id-1", PrimitiveType:type, PrimitiveLock:false, ...decode(...args)};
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
    family("pcb_PrimitiveString","String",(Layer,X,Y,Text,FontFamily,FontSize,LineWidth,AlignMode,Rotation,Reverse,Expansion,Mirror) =>
        ({Layer,X,Y,Text,FontFamily,FontSize,LineWidth,AlignMode,Rotation,Reverse,Expansion,Mirror}));
    family("pcb_PrimitivePad","Pad",(Layer,PadNumber,X,Y,Rotation,Pad,Net,Hole,HoleOffsetX,HoleOffsetY,HoleRotation,Metallization,PadType) =>
        ({Layer,PadNumber,X,Y,Rotation,Pad,Net,Hole,HoleOffsetX,HoleOffsetY,HoleRotation,Metallization,PadType}));
    family("pcb_PrimitivePour","Pour",(Net,Layer,ComplexPolygon,PourFillMethod,PreserveSilos,PourName,PourPriority,LineWidth) =>
        ({Net,Layer,ComplexPolygon,PourFillMethod,PreserveSilos,PourName,PourPriority,LineWidth}));
    family("pcb_PrimitiveComponent","Component",() => ({}));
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
    [{kind:"add_outline_rect",rect,line_width:8}, "outline_polyline"],
    [{kind:"add_track",net:"N",layer:1,start:at,end:rect.min,line_width:6}, "copper_line"],
    [{kind:"add_via",net:"N",at,hole_diameter:10,diameter:20}, "through_via"],
    [{kind:"add_text",layer:4,at,text:"REV A",font_size:40,line_width:4,rotation:90,mirror:true}, "silkscreen_text"],
    [{kind:"add_npth_pad",at,number:"MH1",hole_diameter:70,pad_diameter:80}, "npth_pad"],
    [{kind:"add_pour_rect",net:"N",layer:2,rect}, "copper_pour"]
];
for (const [change, primitive] of cases) {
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
    const head='{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"board"}|';
    const rec=(type,key,data)=>({type,key,data});
    const emit=rows=>[head,...rows.map(({type,key,data},i)=>JSON.stringify({type,id:key,ticket:i+1})+"||"+JSON.stringify(data)+"|")].join("\n");
    const net=rec("NET",'["NET",""]',{netType:null,specialColor:null,retLine:true,differentialName:null,isPositiveNet:false,equalLengthGroupName:null});
    const rule=rec("RULE_SELECTOR",'["RULE_SELECTOR",["NET",""]]',{ruleOrder:4,ruleKeyValue:{},copperValue:{},innerPlaneValue:{},parent:null});
    const part=rec("PAD",id,{num:c.number,layerId:12,centerX:c.at.x,centerY:c.at.y,plated:false,padAngle:0,netName:"",
        defaultPad:{padType:"ELLIPSE",width:c.pad_diameter,height:c.pad_diameter},
        hole:{holeType:"ROUND",width:c.hole_diameter,height:c.hole_diameter},padType:"NORMAL",specialPad:[]});
    const peer=rec("LINE","other",{width:8}),policy=rec("RULE","r",{scope:"all"});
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
    for(const body of [
        source.replace('"width":80','"width":2.032'),source.replace('"width":8}','"width":9}'),
        source.replace('"ticket":4','"ticket":5'),source.replace('"plated":false','"plated":true'),
        source.replace('"ruleKeyValue":{}','"ruleKeyValue":{"extra":1}'),
        emit([net,policy,part,peer]),emit([net,peer,rule,part,policy]),emit([net,policy,rule,part,peer,rule])
    ]) assert.equal(h.pcbDelta(c,id,before,body),false);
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
    const {before}=await api.inspectChange(change);
    api.records.get("part").PrimitiveLock=true;
    assert.equal((await api.inspectChange(change)).issue, "pcb_primitive_locked");
    api.records.get("part").PrimitiveLock=false;
    await api.applyChange(change,before);
    assert.equal(await api.verifyChange(change,"part",before),true);
    api.records.get("part").Layer=1;
    assert.equal(await api.verifyChange(change,"part",before),false);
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
        source.replace("||{}|","|||"),source.replace("||{}|",'||{"parentId":"footprint"}|')]) {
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
    const line=(a,b,layer=1)=>h.records.set("old",{PrimitiveId:"old",PrimitiveType:"Line",Layer:layer,
        StartX:a[0],StartY:a[1],EndX:b[0],EndY:b[1]});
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
            rec("COMPONENT","a",{x,y,angle}),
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
    const old=rec("LINE","old",{endX:10}),newTrack=rec("LINE","new",{netName:"N"});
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
    const comp=(x,val)=>rec("COMPONENT","p",{x,y:10,angle:0,attrs:{Value:val}});
    const label=x=>rec("ATTR","label",{parentId:"p",x,y:4,angle:0,key:"Designator",value:"U1"});
    const a=[head,comp(0,"foo"),label(1)].join("\n");
    const b=[head,comp(5,"foo"),label(6)].join("\n");
    assert.equal(h.pcbDelta(move,"p",a,b),true);
    assert.equal(h.pcbDelta(move,"p",a,b.replace('"Value":"foo"','"Value":"bar"')),false);
    assert.equal(h.pcbDelta(move,"p",a,b.replace('"x":6','"x":600')),false);
});
async function exerciseSave({collateral=false,switchTab=false,ack=true}={}) {
    const h=host(),change=cases[0][0];
    const load=name=>readFileSync(join(__dirname,"..","editor",name),"utf8");
    const asyncFn=Object.getPrototypeOf(async()=>{}).constructor;
    const run=new asyncFn("eda","req","uuid","friendlyName","version",
        ["pcb_guard.js","source_guard.js","pcb_source.js","pcb_change.js","pcb_apply.js"].map(load).join("\n"));
    const makeGuard=new Function("source",load("source_guard.js")+"\nreturn guardSource(source,'board','PCB');");
    const original=h.eda.pcb_PrimitivePolyline.create;
    h.eda.pcb_PrimitivePolyline.create=async(...args)=>{
        const reply=await original(...args);if(collateral) h.records.set("extra",{PrimitiveType:"Line",PrimitiveId:"extra"});return reply;
    };
    h.eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"pr",friendlyName:"Demo"})};
    h.eda.dmt_Pcb={getCurrentPcbInfo:async()=>({uuid:"board",parentProjectUuid:"pr"})};
    let tabId="tab";
    h.eda.dmt_SelectControl={getCurrentDocumentInfo:async()=>({documentType:3,uuid:"board",tabId,parentProjectUuid:"pr"})};
    let saves=0;h.eda.pcb_Document={save:async()=>{saves++;if(switchTab) tabId="other";return ack;}};
    const guard=makeGuard(await h.eda.sys_FileManager.getDocumentSource());
    const reply=await run(h.eda,{input:{change,pcb_id:"board",tab:"tab",version:"v",before:null,guard,
        save:true,expires:Date.now()/1000+60}},"pr","Demo","v");
    return {reply,saves};
}
test("a collateral native mutation returns unknown and never invokes the requested save",async()=>{
    const {reply,saves}=await exerciseSave({collateral:true});
    assert.equal(reply.state,"unknown");assert.equal(reply.phase,"document_delta");assert.equal(saves,0);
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
