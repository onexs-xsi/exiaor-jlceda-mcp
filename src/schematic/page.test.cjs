"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const invoke=new AsyncFunction("eda","req","uuid",["page","source_guard","page_geometry","page_details"].map(load).join("\n"));
const row=(type,id,data)=>({type,id,data});
function component(id,x,y,rotation=0,mirror=false) {
    return row("COMPONENT",id,{partId:"local-unit",x,y:-y,rotation,isMirror:mirror});
}
function doc(rows) {
    const head='{"type":"DOCHEAD"}||{"uuid":"sheet","docType":"SCH_PAGE"}';
    return [head,...rows.map(({type,id,data},i)=>
        JSON.stringify({type,id,ticket:i+1})+"||"+JSON.stringify(data))].join("|\n");
}
const list=rows=>({getAll:async()=>rows,get:async id=>rows.find(r=>r.primitiveId===id)});
const attr=(id,key,value,parent="U")=>({primitiveId:id,parentPrimitiveId:parent,key,value,
    x:3,y:6,rotation:90,keyVisible:false,valueVisible:true});
const terminal=(id,number,x,y,flag)=>({primitiveId:id,pinNumber:number,x,y,noConnected:flag});
function inventory(){
    const devices=[{primitiveId:"U",componentType:"part",designator:"R1",name:"R",x:0,y:0},
        {primitiveId:"V",componentType:"part",designator:"C1",name:"C",x:20,y:0}];
    const wires=[{primitiveId:"w",line:[2,0,10,0],net:"OK"}];
    const labels=[attr("d","Designator","R1"),attr("hidden","Local secret","unrelated"),
        attr("n","Name","R"),attr("net","NET","OK","w"),attr("v","Name","other","V")];
    const pins={U:[terminal("P","01",2,0,false),terminal("Q","2",3,6,true),
        terminal("A","3",8,0,undefined)],V:[terminal("P","1",10,0,false)]};
    const records=[
        component("U",0,0),component("V",20,0),row("WIRE","w",{}),
        row("LINE","s",{lineGroup:"w",startX:2,startY:0,endX:10,endY:0}),
        row("NO_CONNECT","mark",{parentId:"U",pinId:"Q",pinNumber:"2",x:3,y:-6}),
        row("TEXT","label",{value:"hidden page note"}),
        row("CIRCLE","circle",{}),row("RECT","rect",{}),
    ];
    for(const a of labels) records.push(row("ATTR",a.primitiveId,{key:a.key,parentId:a.parentPrimitiveId,
        value:a.value,x:a.x,y:-a.y,rotation:a.rotation,keyVisible:a.keyVisible,valueVisible:a.valueVisible}));
    const raw=id=>records.find(r=>r.id===id).data;
    const f={devices,wires,labels,pins,records,raw,tab:"tab",reads:0};
    const host={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:"sheet",parentProjectUuid:"project",tabId:f.tab})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"sheet",name:"A",parentSchematicUuid:"schematic"})},
        sys_FileManager:{getDocumentSource:async()=>{
            if(f.reads++) f.onRead?.();
            return doc(records);
        }},
        sch_PrimitiveComponent:{...list(devices),getAllPinsByPrimitiveId:async id=>pins[id]},
        sch_PrimitiveWire:list(wires),
        sch_PrimitiveText:list([{primitiveId:"label",x:-2,y:4,content:"hidden page note"}]),
        sch_PrimitiveRectangle:list([{primitiveId:"rect",topLeftX:4,topLeftY:15,width:5,height:3,rotation:0}]),
        sch_PrimitiveCircle:list([{primitiveId:"circle",centerX:6,centerY:7,radius:3}]),
        sch_PrimitiveAttribute:{getAll:async id=>labels.filter(a=>a.parentPrimitiveId===id)}
    };
    f.host=host;
    f.read=async args=>invoke(host,{input:{offset:0,limit:20,page_id:"sheet",...args}},"project");
    return f;
}
test("only an opt-in stable read can hand off document source to the server",async()=>{
    const basic=new AsyncFunction("eda","req","uuid",["page","source_guard","read_page"].map(load).join("\n"));
    const f=inventory();
    const request=include_revision=>basic(f.host,{input:{view:"wires",offset:0,limit:10,include_revision}},"project");
    assert.equal((await request(false)).revision_source,undefined);
    assert.equal(f.reads,0);
    assert.equal((await request(true)).revision_source,doc(f.records));
    const other=inventory();
    other.onRead=()=>{other.raw("label").value="changed";};
    const reply=await basic(other.host,{input:{view:"wires",offset:0,limit:10,include_revision:true}},"project");
    assert.equal(reply.issue,"revision_changed");
    assert.equal(reply.items,undefined);
    assert.equal(reply.revision_source,undefined);
});
const labelArgs={view:"annotations",parent_id:"U"};
test("annotation projection is restricted to the exact owner, key, ID and display fields",async()=>{
    const f=inventory(), data=await f.read(labelArgs);
    assert.equal(data.total,2);
    assert.deepEqual(data.items.map(r=>r.id),["d","n"]);
    assert.equal(data.items[0].key,"Designator");
    assert.equal(data.items[0].x,3);
    assert.equal(data.items[0].y,6);
    assert.equal(data.items[0].rotation,90);
    assert.equal(data.items[0].source_matches,true);
    assert.equal(data.items[0].key_visible,false);
    assert.equal(data.items[0].value_visible,true);
    assert.equal(data.items[0].owner_value_matches,true);
    for(const unrelated of ["Local secret","unrelated","hidden page note","other","circle"])
        assert.ok(!JSON.stringify(data).includes(unrelated));
    const w=await f.read({view:"annotations",parent_id:"w",id:"net",key:"NET"});
    assert.equal(w.total,1);
    assert.equal(w.items[0].value,"OK");
    assert.equal(w.items[0].parent_type,"wire");
    assert.equal((await f.read({...labelArgs,key:"NET"})).total,0);
    assert.equal((await f.read({...labelArgs,key:"Name",id:"d"})).total,0);
    assert.equal((await f.read({...labelArgs,parent_id:"circle"})).issue,"annotation_parent_missing");
});
test("label retrieval preserves null visibility, duplicate-key evidence and stale owner observations",async()=>{
    const f=inventory();
    f.raw("d").locked=true;
    f.raw("d").y=9;
    f.devices[0].designator="R2";
    f.labels[0].valueVisible=null;
    f.labels.push(attr("other","Designator","D2"));
    f.records.push(row("ATTR","other",{...f.raw("d"),value:"D2"}));
    const a=(await f.read({...labelArgs,id:"d"})).items[0];
    assert.equal(a.unlocked,false);
    assert.equal(a.unique_key,false);
    assert.equal(a.source_matches,false);
    assert.equal(a.owner_value_matches,false);
    assert.equal(a.value_visible,null);
    assert.equal(a.visibility_known,false);
    f.labels.shift();
    assert.equal((await f.read({...labelArgs,id:"d"})).issue,"annotation_unavailable");
});
test("no-connect links preserve leading zeros and qualify repeated pin IDs by their owning part",async()=>{
    const f=inventory();
    const data=await f.read({view:"no_connect",marked:false,limit:1});
    assert.equal(data.parts_checked,2);
    assert.equal(data.pins_checked,4);
    assert.equal(data.unknown_flags,1);
    assert.equal(data.total,2);
    assert.equal(data.next_offset,1);
    assert.deepEqual(data.items[0].wire_contacts.ids,["w"]);
    assert.equal(data.items[0].number,"01");
    assert.equal(data.items[0].pin_id,"P");
    assert.equal(data.items[0].component_id,"U");
    const v=await f.read({view:"no_connect",component_id:"V",id:"P"});
    assert.equal(v.total,1);
    assert.equal(v.items[0].number,"1");
    const only=await f.read({view:"no_connect",marked:true});
    assert.equal(only.total,1);
    assert.equal(only.items[0].pin_id,"Q");
    assert.equal(only.items[0].wire_contacts.count,0);
    assert.deepEqual(only.items[0].marker,{id:"mark",state:"identified"});
    f.raw("mark").pinNumber="different";
    assert.equal((await f.read({view:"no_connect",marked:true})).items[0].marker.state,"ambiguous");
    const all=await f.read({view:"no_connect",component_id:"U"});
    assert.equal(all.total,3);
    assert.equal(all.items[2].no_connect,null);
    assert.equal(all.items[2].wire_contacts.count,1);
});
test("a marker attribute must agree with the specific pin, native flag and coordinates",async()=>{
    const f=inventory(),r=f.records.find(v=>v.id==="mark");
    Object.assign(r,{type:"ATTR",data:{parentId:"Q",key:"NO_CONNECT",x:3,y:-6,value:"yes",zIndex:7}});
    const sample=async()=>(await f.read({view:"no_connect",component_id:"U",id:"Q"})).items[0].marker;
    assert.deepEqual(await sample(),{id:"mark",state:"identified"});
    r.data.x++;
    assert.equal((await sample()).state,"ambiguous");
    r.data.x--;
    f.pins.U[1].noConnected=false;
    assert.equal((await sample()).state,"ambiguous");
    r.data.value="no";
    assert.deepEqual(await sample(),{id:"mark",state:"identified"});
});
test("a source-only wire, bad parent geometry, duplicate pin or stale native line cannot imply an open pin",async()=>{
    for(const alter of [
        f=>f.records.push(row("WIRE","extra",{})),
        f=>f.raw("s").endX++,
        f=>f.wires[0].line=[2,0,10],
        f=>f.raw("w").dots=[[2,0,10,0]],
    ]){
        const f=inventory();alter(f);
        const data=await f.read({view:"no_connect",marked:false});
        assert.equal(data.items[0].wire_contacts,null,String(alter));
    }
    const f=inventory();
    f.records.splice(f.records.findIndex(r=>r.id==="s"),1);
    f.raw("w").dots=[[2,0,10,0]];
    f.wires[0].line=[10,0,2,0];
    assert.equal((await f.read({view:"no_connect",marked:false})).items[0].wire_contacts.count,1);
    f.pins.U.push(terminal("P","4",30,6,false));
    assert.equal((await f.read({view:"no_connect"})).issue,"no_pin_data");
    const g=inventory();
    g.raw("U").y=3;
    assert.equal((await g.read({view:"no_connect"})).issue,"no_pin_data");
});

const box=id=>({view:"bbox",id});
test("the host bounds getter receives one active ID. A missing or inconsistent beta result is never a zero box",async()=>{
    const f=inventory(), seen=[];
    f.host.sch_Primitive={getPrimitivesBBox:async ids=>{
        seen.push(ids);
        return {minX:-4,minY:-5,maxX:9,maxY:8};
    }};
    const data=await f.read(box("U"));
    assert.equal(data.total,1);
    assert.deepEqual(data.items[0],{id:"U",type:"part",bounds:[-4,-5,9,8],basis:"native",native:"observed"});
    assert.deepEqual(seen,[["U"]]);
    for(const id of ["not_here","hidden","mark"]){
        assert.equal((await f.read(box(id))).total,0);
    }
    assert.deepEqual(seen,[["U"]]);
    for(const bad of [
        {minX:0,minY:0,maxX:3,maxY:6},
        {minX:4,minY:-5,maxX:-1,maxY:4},
        {minX:-1,minY:-5,maxX:1,maxY:Infinity},
        {x:0,y:0,width:4,height:10}
    ]){
        f.host.sch_Primitive.getPrimitivesBBox=async()=>bad;
        const r=(await f.read(box("w"))).items[0];
        assert.equal(r.native,"inconsistent");
        assert.equal(r.basis,"geometry");
        assert.deepEqual(r.bounds,[2,0,10,0]);
    }
    f.host.sch_Primitive.getPrimitivesBBox=async()=>{throw Error("not implemented");};
    const note=(await f.read(box("label"))).items[0];
    assert.equal(note.basis,"anchor");
    assert.equal(note.native,"failed");
    assert.deepEqual(note.bounds,[-2,4,-2,4]);
});
test("box fallbacks report their actual evidence, including clockwise source Y orientation, missing host types and bounded frames",async()=>{
    const f=inventory();
    for(const [id,expected,basis] of [
        // A pin without a known no-connect flag still supplies measured geometry.
        ["U",[0,0,8,6],"pins_and_anchor"],["V",[10,0,20,0],"pins_and_anchor"],
        ["w",[2,0,10,0],"geometry"],["circle",[3,4,9,10],"geometry"],
        ["rect",[4,12,9,15],"geometry"],["label",[-2,4,-2,4],"anchor"]
    ]){
        const v=await f.read(box(id));
        assert.equal(v.items[0].basis,basis);
        assert.deepEqual(v.items[0].bounds,expected);
        assert.equal(v.coverage.incomplete,basis!=="geometry");
    }
    delete f.host.sch_PrimitiveText;
    const gap=await f.read(box("label"));
    assert.equal(gap.items[0].bounds,null);
    assert.equal(gap.coverage.boxes.unknown,1);
    assert.deepEqual(gap.coverage.missing_apis,["text"]);
    f.host.sch_PrimitiveRectangle.getAll=async()=>[
        {primitiveId:"rect",topLeftX:0,topLeftY:10,width:70,height:50,rotation:0,bindSchematicPageUuid:"frame"}];
    assert.equal((await f.read({view:"placement",bounds:[1,1,3,3]})).coverage.excluded_frames,1);
});
test("placement paginates actual overlap candidates. It never treats omitted geometry as proof of space",async()=>{
    const f=inventory(), req={view:"placement",bounds:[4,1,7,3],margin:1,limit:1};
    const data=await f.read(req);
    assert.deepEqual(data.area,[3,0,8,4]);
    assert.equal(data.coverage.examined,6);
    assert.equal(data.coverage.incomplete,true);
    assert.equal(data.coverage.boxes.anchor,1);
    assert.equal(data.total,3);
    assert.equal(data.items[0].id,"U");
    assert.equal(data.next_offset,1);
    const rest=await f.read({...req,offset:1,limit:4});
    assert.deepEqual(rest.items.map(p=>p.id),["circle","w"]);
    assert.equal(rest.next_offset,null);
    const unpadded=await f.read({...req,margin:0});
    assert.equal(unpadded.total,1);
    assert.deepEqual(unpadded.items.map(row=>row.id),["U"]);
    assert.equal((await f.read({...req,bounds:[9,1,10,3],margin:0})).total,0);
    assert.ok(!JSON.stringify(data).includes("hidden page note"));
    f.host.sch_Primitive={getPrimitivesBBox:async([id])=>id==="U"?{minX:-3,minY:-5,maxX:20,maxY:3}:undefined};
    const native=await f.read({view:"placement",bounds:[10,-5,11,-4]});
    assert.equal(native.items[0].id,"U");
    assert.equal(native.items[0].basis,"native");
    assert.ok(!Object.hasOwn(native,"safe"));
});
test("net markers show only corroborated endpoint IDs and preserve ambiguous observations without claiming a connection",async()=>{
    const f=inventory(), query={view:"net_markers",net:"OK"};
    f.devices.push({primitiveId:"port",componentType:"netport",net:"OK",x:2,y:0,rotation:0,mirror:false});
    f.records.push(component("port",2,0),row("ATTR","portNet",{parentId:"port",key:"NET",value:"OK"}));
    f.devices.push({primitiveId:"flag",componentType:"netflag",net:"OTHER",x:10,y:0,rotation:0,mirror:false});
    f.records.push(component("flag",10,0),row("ATTR","flagNet",{parentId:"flag",key:"NET",value:"OTHER"}));
    const r=await f.read(query);
    assert.equal(r.total,1);
    assert.equal(r.items[0].id,"port");
    assert.equal(r.items[0].type,"netport");
    assert.equal(r.items[0].wire_id,"w");
    assert.equal(r.items[0].source_matches,true);
    assert.equal((await f.read({...query,id:"flag"})).total,0);
    const flag=await f.read({view:"net_markers",id:"flag"});
    assert.equal(flag.items[0].type,"netflag");
    assert.equal(flag.items[0].wire_id,null);
    f.devices[2].x=4;
    f.raw("port").x=4;
    const middle=(await f.read(query)).items[0];
    assert.equal(middle.wire_contacts.count,1);
    assert.equal(middle.wire_id,null);
    f.raw("portNet").value="MISMATCH";
    assert.equal((await f.read(query)).items[0].source_matches,false);
    f.raw("s").endX=4;
    assert.equal((await f.read(query)).items[0].wire_contacts,null);
});

test("a netflag uses its two native Name labels and never chooses between disagreeing aliases",async()=>{
    const f=inventory(), q={view:"net_markers",id:"power"};
    f.devices.push({primitiveId:"power",componentType:"netflag",net:"OK",x:2,y:0,rotation:0,mirror:false});
    f.records.push(component("power",2,0),
        row("ATTR","power.hidden",{parentId:"power",key:"Global Net Name",value:"OK",valueVisible:false}),
        row("ATTR","power.visible",{parentId:"power",key:"Name",value:"OK",valueVisible:true}));
    const [m]=(await f.read(q)).items;
    assert.equal(m.source_matches,true);
    assert.equal(m.wire_id,"w");
    assert.deepEqual(m.label_keys,["Global Net Name","Name"]);
    f.raw("power.hidden").value="ALIAS";
    const [bad]=(await f.read(q)).items;
    assert.equal(bad.source_matches,false);
    assert.equal(bad.wire_id,null);
    f.raw("power.hidden").value="OK";
    f.raw("power.visible").locked=true;
    assert.equal((await f.read(q)).items[0].unlocked,false);
    f.records.push(row("ATTR","again",{...f.raw("power.visible")}));
    assert.equal((await f.read(q)).items[0].source_matches,false);
});
test("marker lookup requires exactly one non-empty name on the wire, including a hidden owner",async()=>{
    const f=inventory(), req={view:"net_markers",id:"flagged"};
    const add=(id,parentId,key,value,visible)=>{
        f.records.push(row("ATTR",id,{parentId,key,value,valueVisible:visible}));
    };
    f.devices.push({primitiveId:"flagged",componentType:"netflag",net:"OK",x:2,y:0,rotation:0,mirror:false});
    f.records.push(component("flagged",2,0));
    add("net.hidden","flagged","Global Net Name","OK",false);
    add("printed","flagged","Name","OK",true);
    f.raw("net").valueVisible=false;
    for(let i=0;i<4;i++) add("empty."+i,"w","NET","",true);
    assert.equal((await f.read(req)).items[0].wire_id,"w");
    f.wires[0].getState_Net=()=>"OTHER";
    assert.equal((await f.read(req)).items[0].wire_id,null);
    delete f.wires[0].getState_Net;
    f.raw("empty.0").value="OK";
    assert.equal((await f.read(req)).items[0].wire_id,null);
    f.raw("empty.0").value="other";
    assert.equal((await f.read(req)).items[0].wire_id,null);
});
test("all new views discard a changed source or tab, including a same-page tab switch",async()=>{
    for(const args of [labelArgs,{view:"no_connect"},box("circle"),{view:"placement",bounds:[0,0,3,3]}]){
        const f=inventory();
        f.onRead=()=>f.raw("label").value="changed";
        assert.equal((await f.read(args)).issue,"inventory_changed");
        const switched=inventory();
        switched.onRead=()=>switched.tab="other";
        const reply=await switched.read(args);
        assert.equal(reply.issue,"page_changed");
        assert.equal(reply.items,undefined);
        const duplicate=inventory();
        duplicate.records.push(row("COMPONENT","U",{}));
        assert.equal((await duplicate.read(args)).issue,"inventory_unavailable");
    }
});
