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
    const sourceTypes={Via:"VIA",Pad:"PAD",Line:"LINE",Pour:"POUR",String:"STRING",Polyline:"POLY",Component:"COMPONENT"};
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
    [{kind:"add_outline_rect",rect,line_width:8}, "outline_polyline","POLY",{path:ring.slice(0,-2)}],
    [{kind:"add_track",net:"N",layer:1,start:at,end:rect.min,line_width:6}, "copper_line","LINE",{endX:0}],
    [{kind:"add_via",net:"N",at,hole_diameter:10,diameter:20}, "through_via","VIA",{unusedInnerLayers:[15]}],
    [{kind:"add_text",layer:4,at,text:"REV A",font_size:40,line_width:4,rotation:90,mirror:true}, "silkscreen_text","STRING",{text:"REV B"}],
    [{kind:"add_npth_pad",at,number:"MH1",hole_diameter:70,pad_diameter:80}, "npth_pad","PAD",{padOffsetX:1}],
    [{kind:"add_pour_rect",net:"N",layer:2,rect}, "copper_pour","POUR",{pourType:{pourType:"GRID"}}]
];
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
    const source=angle=>sourceHead+"\n"+sourceRow("COMPONENT",change.id,{...at,angle});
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
    const line=(a,b,layer=1)=>h.records.set("old",{PrimitiveId:"old",PrimitiveType:"Line",Layer:layer,
        StartX:a[0],StartY:a[1],EndX:b[0],EndY:b[1],
        Source:{...sourceBody("LINE"),layerId:layer,startX:a[0],startY:a[1],endX:b[0],endY:b[1]}});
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
    const comp=(x,val)=>rec("COMPONENT","p",{x,y:10,angle:0,attrs:{Value:val}});
    const label=x=>rec("ATTR","label",{parentId:"p",x,y:4,angle:0,key:"Designator",value:"U1"});
    const a=[head,comp(0,"foo"),label(1)].join("\n");
    const b=[head,comp(5,"foo"),label(6)].join("\n");
    assert.equal(h.pcbDelta(move,"p",a,b),true);
    assert.equal(h.pcbDelta(move,"p",a,b.replace('"Value":"foo"','"Value":"bar"')),false);
    assert.equal(h.pcbDelta(move,"p",a,b.replace('"x":6','"x":600')),false);
});
async function exerciseSave({change=cases[0][0],removing,mismatch,collateral=false,late=false,
    badGetter=false,switchTab=false,ack=true,mapSource=value=>value}={}) {
    const h=host();
    let before=null;
    if (removing) {
        const [add,primitive]=removing,{id}=await h.applyChange(add,null);
        change={kind:"remove",primitive,id};
        before=(await h.inspectChange(change)).before;
    }
    const load=name=>readFileSync(join(__dirname,"..","editor",name),"utf8");
    const asyncFn=Object.getPrototypeOf(async()=>{}).constructor;
    const run=new asyncFn("eda","req","uuid","friendlyName","version",
        ["pcb_guard.js","source_guard.js","pcb_source.js","pcb_change.js","pcb_apply.js"].map(load).join("\n"));
    const makeGuard=new Function("source",load("source_guard.js")+"\nreturn guardSource(source,'board','PCB');");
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
    h.eda.dmt_Pcb={getCurrentPcbInfo:async()=>({uuid:"board",parentProjectUuid:"pr"})};
    let tabId="tab";
    h.eda.dmt_SelectControl={getCurrentDocumentInfo:async()=>({documentType:3,uuid:"board",tabId,parentProjectUuid:"pr"})};
    let saves=0;h.eda.pcb_Document={save:async()=>{saves++;if(switchTab) tabId="other";return ack;}};
    const guard=makeGuard(await h.eda.sys_FileManager.getDocumentSource());
    const reply=await run(h.eda,{input:{change,pcb_id:"board",tab:"tab",version:"v",before,guard,
        save:true,expires:Date.now()/1000+60}},"pr","Demo","v");
    return {reply,saves,writes:h.writes};
}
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
        h.eda.pcb_PrimitiveLine.getAll=async()=>[state({Layer:layerId,StartX:a[0],StartY:a[1],EndX:b[0],EndY:b[1]})];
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
