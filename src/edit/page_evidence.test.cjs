"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
function script(entry) {
    const files=["page","source_guard","page_evidence","drawing","item_evidence","components","replace_part",entry];
    if(entry==="apply") files.unshift("page_commit");
    return new AsyncFunction("eda","req","uuid","friendlyName","version","const confirmSaveBinding=async()=>true;\n"+files.map(load).join("\n"));
}
const preview=script("prepare"), apply=script("apply");
const place={kind:"add_part",device_id:"catalog",expected_part:"C123",sub_part:"A",x:8,y:15,rotation:90,mirror:true};
const wire={kind:"drawing",edit:{kind:"add_wire",points:[[2,3],[11,3],[11,9]],net:"POWER",pins:[
    {component_id:"left",pin_id:"a"},{component_id:"right",pin_id:"b"}
]}};
const row=(type,id,data)=>({type,id,data});
function component(id,x,y,rotation=0,mirror=false) {
    return row("COMPONENT",id,{partId:"local-unit",x,y:-y,rotation,isMirror:mirror});
}
function doc(rows) {
    const head='{"type":"DOCHEAD"}||{"uuid":"sheet","docType":"SCH_PAGE"}';
    return [head,...rows.map(({type,id,data},i)=>
        JSON.stringify({type,id,ticket:i+1})+"||"+JSON.stringify(data))].join("|\n");
}

// The getter model and source records are independent. A mutation can appear
// in the getter while the document source omits or misrepresents it.
function fixture(change,fault,initialRows=[]) {
    const components=[], wires=[], pins=new Map();
    const source=[row("CANVAS","canvas",{originX:0,originY:0}),...initialRows];
    let serialize=doc;
    const calls={create:0,save:0};
    if(change.kind==="update_part"){
        components.push({primitiveId:"U",componentType:"part",component:{uuid:"device"},supplierId:"C1",
            subPartName:"local-unit",x:0,y:0,rotation:0,mirror:false,name:"Original",designator:"U1"});
        pins.set("U",[{primitiveId:"p1",pinNumber:"1",x:2,y:0,noConnected:false}]);
        source.push(component("U",0,0),row("ATTR","device",{parentId:"U",key:"Device",value:"device"}),
            row("ATTR","name",{parentId:"U",key:"Name",value:"Original"}));
    }
    if(change===wire) {
        for(const [id,x,y,pin] of [["left",2,3,"a"],["right",11,9,"b"]]) {
            components.push({primitiveId:id,componentType:"part",x,y,mirror:false,rotation:0});
            pins.set(id,[{primitiveId:pin,pinNumber:"1",x,y,noConnected:false}]);
            source.push(component(id,x,y));
        }
    }
    function append(records) {
        if(fault==="stale") return;
        if(typeof fault==="function") {
            const next=fault(records,source);
            if(typeof next==="function") serialize=next;
        }
        source.push(...records);
    }
    const lib={uuid:"catalog",libraryUuid:"system",name:"device",subPartNames:["A"],
        association:{symbol:{uuid:"catalog-symbol",libraryUuid:"system"}},
        property:{supplierId:"C123",manufacturer:"maker",manufacturerId:"model"}};
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:"sheet",parentProjectUuid:"project",tabId:"tab"})},
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"sheet",name:"A",parentSchematicUuid:"schematic"})},
        sys_FileManager:{getDocumentSource:async()=>serialize(source)},
        sch_Document:{save:async()=>{calls.save++;return true;}},
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>lib},
        lib_Symbol:{get:async()=>({name:"symbol"}),getGeometry:async()=>({pins:[{pinNumber:"1"}]})},
        sch_PrimitiveComponent:{
            get:async id=>components.find(p=>p.primitiveId===id),
            getAll:async()=>components,
            getAllPinsByPrimitiveId:async id=>pins.get(id),
            modify:async(id,patch)=>{
                const item=components.find(p=>p.primitiveId===id);
                Object.assign(item,patch);
                Object.assign(source.find(r=>r.id===id).data,{x:item.x,y:-item.y,rotation:item.rotation,isMirror:item.mirror});
                source.find(r=>r.id==="name").data.value=item.name;
                const offset=[[2,0],[0,2],[-2,0],[0,-2]][item.rotation/90];
                Object.assign(pins.get(id)[0],{x:item.x+(item.mirror?-1:1)*offset[0],y:item.y+offset[1]});
                calls.modify=(calls.modify??0)+1;
                if(typeof fault==="function")fault(pins,source);
                return item;
            },
            create:async(ref,x,y,unit,angle,mirror)=>{
                assert.deepEqual([ref,x,y,unit,angle,mirror],[{uuid:"catalog",libraryUuid:"system"},8,15,"A",270,true]);
                const rotation=(360-angle)%360;
                const id="placed"+(++calls.create);
                const item={primitiveId:id,componentType:"part",x,y,rotation,mirror,subPartName:unit,
                    component:{uuid:"document-device",libraryUuid:"system",name:"device"},symbol:{name:"symbol"},
                    supplierId:"C123",manufacturer:"maker",manufacturerId:"model"};
                components.push(item);
                pins.set(id,[{primitiveId:"pin",pinNumber:"1",x:7,y:15,noConnected:false}]);
                append([component(id,x,y,rotation,mirror)]);
                return item;
            }
        },
        sch_PrimitiveWire:{
            getAll:async()=>wires,
            create:async(segments,net)=>{
                assert.deepEqual([segments,net],[[[2,3,11,3],[11,3,11,9]],"POWER"]);
                const id="wire"+(++calls.create), item={primitiveId:id,line:segments.flat(),net};
                wires.push(item);
                append([row("WIRE",id,{zIndex:1}),
                    row("LINE","seg-a",{lineGroup:id,startX:11,startY:-9,endX:11,endY:-3}),
                    row("LINE","seg-b",{lineGroup:id,startX:2,startY:-3,endX:11,endY:-3}),
                    row("ATTR","net",{parentId:id,key:"NET",value:"POWER"})]);
                return item;
            }
        }
    };
    const invoke=(fn,input)=>fn(eda,{input},"project","Demo","v");
    const inspect=()=>invoke(preview,{change,page_id:"sheet"});
    async function prepare() {
        const v=await inspect();
        assert.equal(v.issue,undefined);
        const input={page_id:"sheet",change,save:true,guard:v.guard,tab:v.tab,version:"v",expires:Math.floor(Date.now()/1000)+60};
        if(change===place || change.kind==="update_part") input.part_binding=Object.fromEntries(["device_id","part","unit","library_id","symbol_id",
            "footprint_id","pin_numbers","symbol","footprint","model","manufacturer","name"].map(k=>[k,v.before[k]??null]));
        else input.drawing_before=v.before;
        return input;
    }
    return {inspect,prepare,dispatch:q=>invoke(apply,q),calls,components,wires,
        pins,records:source,
        wireApi:eda.sch_PrimitiveWire,documentApi:eda.sch_Document,source:()=>serialize(source)};
}

for(const [label,change,id] of [["add_part",place,"placed1"],["add_wire",wire,"wire1"]]) {
    test(label+" confirms the returned ID and matching serialized fields before saving once",async()=>{
        const h=fixture(change), q=await h.prepare(), initial=h.source();
        const r=await h.dispatch(q);
        assert.equal(r.state,"verified");
        assert.equal(r.verified,true);
        assert.equal(r.saved,true);
        assert.equal(r.id,id);
        assert.notEqual(r.source,initial);
        assert.equal(r.source,h.source());
        assert.deepEqual(h.calls,{create:1,save:1});
    });
    test(label+" getter success with unchanged source is unknown and cannot authorize a save",async()=>{
        const h=fixture(change,"stale"),q=await h.prepare(),initial=h.source();
        const r=await h.dispatch(q);
        assert.equal(h.source(),initial);
        assert.equal(r.state,"unknown");
        assert.equal(r.verified,false);
        assert.deepEqual(h.calls,{create:1,save:0});
    });
}

test("a second prepared placement cannot create over the actual first placement while its source still lags",async()=>{
    const h=fixture(place,"stale"), first=await h.prepare(), second=await h.prepare();
    second.expires=first.expires+1;
    assert.equal(first.guard,second.guard);
    await h.dispatch(first);
    assert.equal(h.components.length,1);
    const r=await h.dispatch(second);
    assert.equal(r.state,"rejected");
    assert.equal(r.applied,false);
    assert.equal(h.components.length,1);
    assert.deepEqual(h.calls,{create:1,save:0});
});
test("a new object with the exact ID still needs the requested pose or wire shape and net",async()=>{
    for(const [change,fault] of [
        [place,rows=>rows[0].data.y=15],[place,rows=>rows[0].data.rotation=0],
        [place,rows=>rows[0].data.isMirror=false],[wire,rows=>rows[1].data.endY=-4],
        [wire,rows=>rows[3].data.value="OTHER"],[wire,rows=>rows[1].data.lineGroup="unrelated"]
    ]) {
        const h=fixture(change,fault),q=await h.prepare(), r=await h.dispatch(q);
        assert.equal(r.state,"unknown");
        assert.equal(r.verified,false);
        assert.deepEqual(h.calls,{create:1,save:0});
    }
});

test("quoted pipe pairs cannot split a native header, object ID or label",()=>{
    const inspect=new Function("page","source",[load("source_guard"),load("page_evidence"),
        "return pageEvidence(source);"].join("\n"));
    const head=JSON.stringify({type:"DOCHEAD",note:'a"||b'})+"||"+
        JSON.stringify({uuid:"sheet",docType:"SCH_PAGE",title:"A||B"});
    const primitive=JSON.stringify({type:"COMPONENT",id:"a||b"})+"||"+
        JSON.stringify({x:8,y:-15,rotation:90,isMirror:true,title:"图页||器件"});
    const valid=head+"|\r\n"+primitive;
    for(const raw of [valid,valid+"|",valid+"|\r\n"]){
        const evidence=inspect({uuid:"sheet"},raw);
        assert.equal(evidence.hasComponent("a||b",place),true);
        assert.equal(evidence.emptyAt(place.x,place.y),false);
    }
    for(const raw of [head+"|\n",head+"X\n"+primitive,head+"\n"+primitive,valid+"|\n"+head+"|"]){
        assert.equal(inspect({uuid:"sheet"},raw),null);
    }
    assert.equal(inspect({uuid:"elsewhere"},valid),null);
});

async function expectUnknown(h) {
    const q=await h.prepare(), before=h.source();
    const r=await h.dispatch(q);
    assert.notEqual(h.source(),before);
    assert.equal(r.state,"unknown");
    assert.equal(r.verified,false);
    assert.deepEqual(h.calls,{create:1,save:0});
}
test("a source-only duplicate origin prevents placement verification and saving",async()=>{
    await expectUnknown(fixture(place,records=>{
        records.push(component("extra",place.x,place.y));
    }));
    const other=fixture(place,null,[component("elsewhere",place.x+1,place.y)]);
    assert.equal((await other.dispatch(await other.prepare())).state,"verified");
    assert.deepEqual(other.calls,{create:1,save:1});
});
test("unrelated source edits cannot confirm a missing returned ID",async()=>{
    for(const change of [place,wire]) {
        await expectUnknown(fixture(change,records=>{
            records.splice(0,records.length,row("TEXT","note",{value:"annotation || only"}));
        }));
    }
});

test("placement keeps all older page records and only adds the witnessed component and its own attributes",async()=>{
    const original=()=>row("TEXT","old",{value:"keep",x:4,y:-3});
    for(const fault of [
        (_,s)=>s.splice(s.findIndex(r=>r.id==="old"),1),
        (_,s)=>{s.find(r=>r.id==="old").data.value="changed";},
        added=>added.push(row("ATTR","leak",{parentId:"old",key:"Name",value:"changed"})),
        added=>added.push(component("second",70,100)),
        added=>added.push(row("WIRE","extra",{}))
    ])await expectUnknown(fixture(place,fault,[original()]));
    const h=fixture(place,(added,s)=>{
        // Object keys may be serialized in a different order. Native field
        // values and record identities (including tickets) remain identical.
        s.find(r=>r.id==="old").data={y:-3,x:4,value:"keep"};
        added.push(row("ATTR","newName",{parentId:"placed1",key:"Name",value:"device"}));
    },[original()]);
    assert.equal((await h.dispatch(await h.prepare())).state,"verified");
    assert.deepEqual(h.calls,{create:1,save:1});
});

const moving={kind:"update_part",id:"U",x:8,y:0,properties:{}};
test("ordinary part poses reject old and proposed wire or pin contacts, including independent getter-only evidence on dispatch",async()=>{
    const raw=(x,y)=>branch("neighbor",x,y,x,y+2);
    for(const x of [2,10]){
        for(const rows of [raw(x,0),[row("WIRE","dots",{dots:[[x,0,x,-2]]})]]){
            const h=fixture(moving,null,rows);
            assert.equal((await h.inspect()).issue,"part_pose_contact");
            assert.deepEqual(h.calls,{create:0,save:0});
        }
        const live=fixture(moving),q=await live.prepare();
        live.wires.push({primitiveId:"late",net:"N",line:[x,-2,x,2]});
        assert.equal((await live.dispatch(q)).state,"rejected");
        assert.deepEqual(live.calls,{create:0,save:0});
        const neighbor=fixture(moving,null,[component("other",40,0)]);
        neighbor.components.push({primitiveId:"other",componentType:"part",x:40,y:0,rotation:0,mirror:false});
        neighbor.pins.set("other",[{primitiveId:"p1",pinNumber:"1",x,y:0,noConnected:false}]);
        assert.equal((await neighbor.inspect()).issue,"part_pose_contact");
    }
});
test("a free move or rotation verifies the placed pins, while property-only changes on wired parts remain available",async()=>{
    for(const change of [moving,{...moving,x:.5,y:-2.5,rotation:90,mirror:true},
        {kind:"update_part",id:"U",name:"Renamed",properties:{}}]){
        const nameOnly=!!change.name;
        const h=fixture(change,null,branch("wire",nameOnly?2:70,0,nameOnly?3:75,0));
        const r=await h.dispatch(await h.prepare());
        assert.equal(r.state,"verified");assert.equal(r.saved,true);
        assert.deepEqual(h.calls,{create:0,modify:1,save:1});
    }
    for(const fault of [
        pins=>{pins.get("U")[0].x+=1;},
        (_,s)=>{s.find(r=>r.type==="TEXT").data.value="lost";},
        (_,s)=>{s.push(...branch("auto",10,0,10,8));}
    ]){
        const h=fixture(moving,fault,[row("TEXT","existing",{value:"keep"})]);
        assert.equal((await h.dispatch(await h.prepare())).state,"unknown");
        assert.deepEqual(h.calls,{create:0,modify:1,save:0});
    }
});
test("a returned ID formerly used by an annotation cannot confirm a new part",async()=>{
    const initial=[row("TEXT","placed1",{value:"previous annotation"})];
    await expectUnknown(fixture(place,(_records,source)=>{
        source.splice(source.findIndex(r=>r.type==="TEXT"),1);
    },initial));
});

test("metadata edits preserve omitted PCB/BOM, sibling records and inherited values before saving",async()=>{
    const change={kind:"update_part",id:"U",name:"Renamed",properties:{}};
    const fixtureWithFlags=(fault,request=change)=>{
        const h=fixture(request,(_pins,records)=>fault?.(h.components[0],records),
            [row("TEXT","note",{value:"keep"})]);
        Object.assign(h.components[0],{addIntoBom:true,addIntoPcb:true});
        for(const [id,key] of [["bom","Add into BOM"],["pcb","Convert to PCB"]])
            h.records.push(row("ATTR",id,{parentId:"U",key,value:"yes"}));
        return h;
    };
    for(const fault of [
        p=>{p.addIntoBom=false;},p=>{p.addIntoPcb=false;},
        (_,rows)=>{rows.find(r=>r.id==="pcb").data.value="no";},
        (p,rows)=>{p.addIntoBom=false;rows.find(r=>r.id==="bom").data.value="no";},
        (_,rows)=>{rows.splice(rows.findIndex(r=>r.id==="bom"),1);},
        (_,rows)=>{rows.find(r=>r.id==="note").data.value="changed";},
        (_,rows)=>{rows.find(r=>r.id==="U").data.parentId="another";},
        (_,rows)=>{rows.push(row("ATTR","extra",{parentId:"U",key:"Footprint",value:"foreign"}));}
    ]){
        const h=fixtureWithFlags(fault),r=await h.dispatch(await h.prepare());
        assert.equal(r.state,"unknown");assert.equal(r.verified,false);
        assert.deepEqual(h.calls,{create:0,modify:1,save:0});
    }
    const permitted=fixtureWithFlags((_,rows)=>{rows.find(r=>r.id==="bom").data.value="no";},
        {...change,bom:false});
    assert.equal((await permitted.dispatch(await permitted.prepare())).saved,true);
    const inherited=fixtureWithFlags();
    inherited.records.splice(inherited.records.findIndex(r=>r.id==="bom"),1);
    assert.equal((await inherited.dispatch(await inherited.prepare())).state,"verified");
    const moved=fixtureWithFlags((_,rows)=>{rows.find(r=>r.id==="pcb").data.value="no";},moving);
    assert.equal((await moved.dispatch(await moved.prepare())).state,"unknown");
    assert.equal(moved.calls.save,0);
});
test("an unterminated interior record invalidates post-mutation evidence",async()=>{
    await expectUnknown(fixture(place,()=>rows=>doc(rows).replace("|\n","\n")));
});
const netRow=(id,value)=>row("ATTR",id,{parentId:"wire1",key:"NET",value});
function branch(id,x,y,u,v) {
    return [row("WIRE",id,{}),row("LINE",id+"-line",{lineGroup:id,startX:x,startY:-y,endX:u,endY:-v})];
}
test("source-only wires block duplicate paths, branch taps and endpoint contacts before creating or saving",async()=>{
    for(const [x,y,u,v] of [[2,3,11,3],[5,3,5,8],[11,9,12,9]]) {
        const h=fixture(wire,null,branch("prior",x,y,u,v));
        assert.equal((await h.inspect()).issue,"wire_conflict");
        assert.deepEqual(h.calls,{create:0,save:0});
    }
});
test("desktop dispatch independently checks source isolation even with a matching page guard",async()=>{
    const q=await fixture(wire).prepare();
    const occupied=fixture(wire,null,branch("existing",5,3,5,8));
    // Exercise the desktop gate with the exact current guard and unchanged
    // getter evidence, independently of the server's fresh preview check.
    const stamp=new Function("page","source",load("source_guard")+"\nreturn guardSource(source);");
    q.guard=stamp({uuid:"sheet"},occupied.source());
    const r=await occupied.dispatch(q);
    assert.equal(r.state,"rejected");
    assert.equal(r.applied,false);
    assert.deepEqual(occupied.calls,{create:0,save:0});
});
test("unresolved source wires cannot authorize a wire, but do not ban unrelated part placements",async()=>{
    for(const records of [[row("WIRE","old",{})],[row("WIRE","old",{dots:[[1,1,2,2]]})],
        [row("LINE","loose",{lineGroup:"unknown",startX:3,startY:-3,endX:3,endY:0})]]) {
        assert.equal((await fixture(wire,null,records).inspect()).issue,"drawing_unavailable");
        assert.equal((await fixture(place,null,records).inspect()).issue,undefined);
    }
    const graphic=[row("POLYGON","graphic",{}),row("LINE","edge",{lineGroup:"graphic",startX:2,startY:-3,endX:5,endY:-3})];
    const h=fixture(wire,null,[...branch("elsewhere",25,50,40,50),...graphic]);
    assert.equal((await h.dispatch(await h.prepare())).state,"verified");
    assert.deepEqual(h.calls,{create:1,save:1});
});
test("a new touching wire visible in either readback channel prevents saving the added path",async()=>{
    for(const channel of ["source","getter"]) {
        const h=fixture(wire,records=>{
            if(channel==="source") records.push(...branch("branch",5,3,5,8));
            else h.wires.push({primitiveId:"branch",net:"POWER",line:[5,3,5,8]});
        });
        await expectUnknown(h);
    }
});
test("empty dots, matching repeated NET and empty attributes allow the exact set of LINEs",async()=>{
    const h=fixture(wire,records=>{
        records[0].data.dots=[];
        records.push(netRow("repeat","POWER"),netRow("blank",""),netRow("nil",null));
        records.push(row("TEXT","note",{value:"annotation || unchanged meaning"}));
    });
    const r=await h.dispatch(await h.prepare());
    assert.equal(r.state,"verified");
    assert.equal(r.saved,true);
    assert.deepEqual(h.calls,{create:1,save:1});
});
for(const [label,damage] of [
    ["nonempty mixed dots",rows=>{rows[0].data.dots=[[2,-3,11,-3]];}],
    ["unsupported dots",rows=>{rows[0].data.dots={x:2,y:-3};}],
    ["contradictory NET names",rows=>{rows.push(netRow("other","OTHER"));}],
    ["only empty NET placeholders",rows=>{rows[3].data.value="";rows.push(netRow("nil",null));}],
    ["duplicate source ID",rows=>{rows.push({...rows[1]});}],
    ["duplicate segment with another ID",rows=>{rows.push({...rows[1],id:"repeat-segment"});}],
    ["degenerate extra segment",rows=>{rows.push(row("LINE","zero",{lineGroup:"wire1",startX:2,startY:-3,endX:2,endY:-3}));}]
]) {
    test("wire with "+label+" cannot authorize saving",async()=>expectUnknown(fixture(wire,damage)));
}

test("source and live component IDs and poses must agree before routing even far from an origin",async()=>{
    const ghost=component("ghost",200,50);
    const h=fixture(wire,null,[ghost]);
    // Its symbol need not have a pin at its origin. Never assume the route
    // is safe just because that origin is outside the segment bounds.
    assert.equal((await h.inspect()).issue,"drawing_unavailable");
    const q=await fixture(wire).prepare();
    const stamp=new Function("page","source",load("source_guard")+"\nreturn guardSource(source);");
    q.guard=stamp({uuid:"sheet"},h.source());
    assert.equal((await h.dispatch(q)).state,"rejected");
    assert.deepEqual(h.calls,{create:0,save:0});
    for(const drift of [
        f=>f.components[0].x++,
        f=>f.components[0].mirror=true,
        f=>f.components[0].rotation=90,
        f=>f.components.push({...f.components[0]}),
        f=>f.components.push({...f.components[0],primitiveId:"not-in-source"}),
        f=>f.pins.set("left",[]),
        f=>f.pins.get("left").push({...f.pins.get("left")[0],x:77})
    ]){
        const f=fixture(wire);
        drift(f);
        assert.equal((await f.inspect()).issue,"drawing_unavailable");
        assert.deepEqual(f.calls,{create:0,save:0});
    }
});

test("direct add_wire checks the native pin mark before dispatch and again before save",async()=>{
    const attr={parentId:"a",key:"NO_CONNECT",pinId:"a",pinNumber:"1",x:2,y:-3,value:"no"};
    for(const mark of [row("ATTR","nc",{...attr,value:"yes"}),row("ATTR","nc",{...attr,y:3}),
        row("NO_CONNECT","nc",{parentId:"left",pinId:"a"})]){
        const f=fixture(wire,null,[mark]);
        assert.equal((await f.inspect()).issue,"pin_mismatch");
        assert.deepEqual(f.calls,{create:0,save:0});
    }
    const h=fixture(wire,()=>{attr.value="yes";},[row("ATTR","nc",attr)]);
    assert.equal((await h.dispatch(await h.prepare())).state,"unknown");
    assert.deepEqual(h.calls,{create:1,save:0});
});

test("a successful wire getter cannot hide added components or changed endpoint contacts",async()=>{
    for(const drift of [
        (f,records)=>records.push(component("ghost",200,50)),
        f=>f.components.pop(),
        f=>f.pins.get("left")[0].noConnected=true,
        f=>f.pins.get("left")[0].primitiveId="new",
        f=>f.pins.get("right")[0].x++,
        f=>f.pins.get("right").push({primitiveId:"c",x:4,y:3,noConnected:false})
    ]){
        const h=fixture(wire,records=>drift(h,records));
        await expectUnknown(h);
    }
});

const oldWireEdits=[
    {kind:"drawing",edit:{kind:"rename_wire",id:"w",net:"NEW"}},
    {kind:"drawing",edit:{kind:"remove_wire",id:"w"}}
];
function existingWire(change,mutate,more=[]) {
    const base=[...branch("w",2,3,11,3),row("ATTR","name",{parentId:"w",key:"NET",value:"OLD"})];
    const h=fixture(change,null,[...base,...more]);
    h.calls.edit=0;
    h.wires.push({primitiveId:"w",net:"OLD",line:[2,3,11,3]});
    const update=async id=>{
        assert.equal(id,"w");
        h.calls.edit++;
        if(change.edit.kind==="rename_wire"){
            const live=h.wires[0];
            live.net=change.edit.net;
            base[2].data.value=live.net;
            mutate?.(h,base);
            return live;
        }
        h.wires.length=0;
        h.records.splice(1,base.length);
        mutate?.(h,base);
        return true;
    };
    h.wireApi.modify=update;
    h.wireApi.delete=update;
    return h;
}

for(const change of oldWireEdits){
    test(change.edit.kind+" rejects locked ownership and collateral loss even off the selected path",async()=>{
        for(const [kind,patch] of [["WIRE",{groupId:"group"}],["LINE",{locked:true}],["ATTR",{isLocked:true}],
            ["WIRE",{parentId:"other"}],["LINE",{parentId:"other"}]]){
            const f=existingWire(change),q=await f.prepare();
            Object.assign(f.records.find(r=>r.type===kind).data,patch);
            assert.ok((await f.inspect()).issue);
            assert.equal((await f.dispatch(q)).state,"rejected");
            assert.deepEqual(f.calls,{edit:0,create:0,save:0});
        }
        const remote=row("TEXT","far-label",{value:"note",x:900,y:45,rotation:0});
        const f=existingWire(change,h=>h.records.splice(h.records.indexOf(remote),1),[remote]);
        const r=await f.dispatch(await f.prepare());
        assert.equal(r.state,"unknown");
        assert.deepEqual(f.calls,{edit:1,create:0,save:0});
    });
    test(change.edit.kind+" requires the original NET, path, owner and every neighboring wire",async()=>{
        const good=existingWire(change), result=await good.dispatch(await good.prepare());
        assert.equal(result.state,"verified");
        assert.deepEqual(good.calls,{edit:1,create:0,save:1});
        const crossing=branch("other",6,1,6,6);
        const h=existingWire(change,null,crossing);
        assert.equal((await h.inspect()).issue,"wire_conflict");
        const q=await existingWire(change).prepare();
        const stamp=new Function("page","source",load("source_guard")+"\nreturn guardSource(source);");
        q.guard=stamp({uuid:"sheet"},h.source());
        assert.equal((await h.dispatch(q)).state,"rejected");
        assert.deepEqual(h.calls,{edit:0,create:0,save:0});
        for(const drift of [f=>f.wires[0].net="stale",f=>f.wires[0].line[2]++]){
            const f=existingWire(change);
            drift(f);
            assert.equal((await f.inspect()).issue,"drawing_unavailable");
            assert.equal(f.calls.edit,0);
        }
    });
    test(change.edit.kind+" cannot save a stale source, reused path or remote branch",async()=>{
        const renaming=change.edit.kind==="rename_wire";
        for(const damage of [
            (h,rows)=>renaming?rows[2].data.value="OLD":h.records.push(...rows),
            (h,rows)=>renaming?rows[1].data.endX++:h.records.push(rows[2]),
            h=>h.records.push(...branch("cross",7,1,7,8)),
            h=>h.wires.push({primitiveId:"cross",net:"OLD",line:[7,1,7,8]}),
            h=>h.records.push(component("not-in-live",40,70))
        ]){
            const h=existingWire(change,damage);
            const r=await h.dispatch(await h.prepare());
            assert.equal(r.state,"unknown");
            assert.equal(r.verified,false);
            assert.deepEqual(h.calls,{edit:1,create:0,save:0});
        }
    });
}

test("post-save terminal drift retains the save acknowledgment without claiming verified",async()=>{
    const h=fixture(wire);
    h.documentApi.save=async()=>{
        h.calls.save++;
        h.pins.get("right")[0].x++;
        return true;
    };
    const result=await h.dispatch(await h.prepare());
    assert.equal(result.phase,"after_save");
    assert.equal(result.state,"unknown");
    assert.equal(result.saved,true);
    assert.equal(result.verified,false);
    assert.deepEqual(h.calls,{create:1,save:1});
});
