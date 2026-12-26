"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const load=file=>readFileSync(join(__dirname,"../editor",file+".js"),"utf8");
const run=new (async()=>{}).constructor("eda","req","uuid",
    ["page","source_guard","audit"].map(load).join("\n"));

// Independent source records and native rows. Source Y has the opposite sign.
function fixture(){
    const rows=[], live=[], wires=[], groups=new Map(), calls=[];
    const add=(type,id,data)=>rows.push({type,id,data});
    const attr=(id,key,value)=>add("ATTR",id+"-"+key,{parentId:id,key,value});
    const insert=(id,componentType="part")=>{
        add("COMPONENT",id,{x:5,y:-3,rotation:90,isMirror:false});
        attr(id,"Device","device");
        attr(id,"Symbol","symbol");
        const entry={primitiveId:id,componentType,x:5,y:3,rotation:90,mirror:false,
            component:{uuid:"device"},symbol:{uuid:"symbol"}};
        live.push(entry);
        if(componentType==="part"){
            attr(id,"Unique ID","unit-"+id);
            attr(id,"Designator","R"+id);
            Object.assign(entry,{uniqueId:"unit-"+id,designator:"R"+id});
            groups.set(id,[{primitiveId:"1",pinNumber:"1",x:5,y:0,noConnected:false}]);
        }
    };
    const extend=(id,x,y,u,v)=>{
        const wire=wires.find(w=>w.primitiveId===id);
        add("LINE",id+"-"+wire.line.length,{lineGroup:id,startX:u,startY:-v,endX:x,endY:-y});
        wire.line.push(x,y,u,v);
    };
    const connect=id=>{
        add("WIRE",id,{dots:[]});
        attr(id,"NET","SIG");
        wires.push({primitiveId:id,net:"SIG",line:[]});
        extend(id,0,0,10,0);
    };
    const row=id=>rows.find(r=>r.id===id).data;
    add("CANVAS","canvas",{});
    insert("p");
    connect("w");
    const current={documentType:1,parentProjectUuid:"project",uuid:"page",tabId:"tab"};
    const encode=(meta,data)=>JSON.stringify(meta)+"||"+JSON.stringify(data);
    let reads=0;
    const source=()=>[encode({type:"DOCHEAD"},{uuid:"page",docType:"SCH_PAGE",updateTime:++reads}),
        ...rows.map(({type,id,data})=>encode({type,id},data))].join("|\n");
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>current},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"page",name:"demo"})},
        sys_FileManager:{getDocumentSource:async()=>source()},
        sch_PrimitiveComponent:{getAll:async()=>live,
            getAllPinsByPrimitiveId:async id=>{calls.push(id);return groups.get(id);}},
        sch_PrimitiveWire:{getAll:async()=>wires}
    };
    return {eda,current,live,rows,row,groups,wires,insert,connect,extend,calls,source,add,
        go:()=>run(eda,{input:{page_id:"page"}},"project")};
}

async function blocked(edit,reason="audit_incomplete"){
    const h=fixture();
    edit(h);
    const result=await h.go();
    assert.equal(result.issue,reason,String(edit));
    for(const field of ["wires","parts","pins"]) assert.equal(result[field],undefined);
}

test("a missing wire cannot turn a projected pin contact into pin_without_wire",async()=>{
    const h=fixture(), result=await h.go();
    assert.deepEqual(result.wires,[{id:"w",line:[0,0,10,0],net:"SIG"}]);
    assert.deepEqual(result.pins,[{component_id:"p",id:"1",number:"1",x:5,y:0,no_connect:false}]);
    await blocked(h=>h.wires.pop());
    await blocked(h=>h.live.pop());
    await blocked(h=>h.live[0].componentType="netflag");
    await blocked(h=>h.live[0].primitiveId="other");
    await blocked(h=>h.wires[0].primitiveId="other");
    await blocked(h=>h.groups.set("p",[]),"no_pin_data");
    await blocked(h=>h.groups.clear(),"no_pin_data");
});

test("equal table sizes do not hide duplicate primitives or duplicate pins",async()=>{
    await blocked(h=>{h.connect("v");h.wires[1]=h.wires[0];});
    await blocked(h=>{h.insert("q");h.live[1]=h.live[0];});
    await blocked(h=>h.groups.get("p").push({...h.groups.get("p")[0],x:7}));
    await blocked(h=>h.groups.get("p")[0].primitiveId=" ");
    await blocked(h=>h.add("COMPONENT","p",h.row("p")));
    await blocked(h=>h.add("WIRE","w",{}));
    await blocked(h=>h.add("LINE","w-0",h.row("w-0")));
});

test("a local pin ID is reusable across placements and every segment remains independent",async()=>{
    const h=fixture();
    for(let i=1;i<49;i++) h.insert("p"+i);
    for(let i=0;i<25;i++) h.insert("flag"+i,"netflag");
    h.insert("frame","sheet");
    for(let i=1;i<126;i++) h.connect("w"+i);
    for(let i=1;i<=52;i++) h.extend("w"+i,10,5,10,1);
    h.rows.reverse();
    const result=await h.go();
    assert.equal(result.parts,49);
    assert.equal(result.wires.length,126);
    assert.equal(result.wires.reduce((n,w)=>n+w.line.length/4,0),178);
    assert.equal(result.pins.length,49);
    assert.ok(result.pins.every(p=>p.id==="1"));
    assert.deepEqual(h.calls,[...h.groups.keys()]);
});

test("declared part identity and placement must agree, absent attributes do not invent values",async()=>{
    for(const edit of [
        h=>h.row("p-Unique ID").value="stale",
        h=>h.live[0].designator="wrong",
        h=>h.live[0].component.uuid="other",
        h=>h.row("p-Symbol").value="other",
        h=>h.live[0].y=-3,
        h=>h.live[0].rotation=0,
        h=>h.live[0].mirror=true,
        h=>h.add("ATTR","extra",{parentId:"p",key:"Designator",value:"R2"})
    ]) await blocked(edit);
    const h=fixture();
    h.rows.splice(h.rows.findIndex(r=>r.id==="p-Designator"),1);
    h.row("w-NET").value="";
    h.wires[0].net="generated";
    assert.equal((await h.go()).wires[0].net,"generated");
});

test("source LINE or dots must account for the exact multiset without dropping reportable defects",async()=>{
    const h=fixture();
    h.rows.splice(h.rows.findIndex(r=>r.id==="w-0"),1);
    h.row("w").dots=[[0,0,10,0,10,-3],[2,5,2,5],[4,9,6,7]];
    const line=[10,3,10,0,0,0,10,0,2,-5,2,-5,4,-9,6,-7];
    h.wires[0].line=line;
    assert.deepEqual((await h.go()).wires[0].line,line);
    h.row("w").dots[0][5]=3;
    assert.equal((await h.go()).issue,"audit_incomplete");
    for(const edit of [
        h=>h.row("w").dots=[[0,0,10,0]],
        h=>h.row("w-0").endX=11,
        h=>h.row("w-0").lineGroup="missing",
        h=>h.row("w-NET").value="changed",
        h=>{h.extend("w",10,0,10,5); h.wires[0].line.copyWithin(4,0,4);},
        h=>h.wires[0].line.push(1,2,3),
        h=>h.add("LINE","extra",{lineGroup:"w",startX:0,startY:0,endX:10,endY:0})
    ]) await blocked(edit);
});

test("unstable native source, invalid source records and changed tabs never return geometry",async()=>{
    await blocked(h=>h.eda.sys_FileManager.getDocumentSource=async()=>null,"no_source");
    await blocked(h=>h.eda.sys_FileManager.getDocumentSource=async()=>
        h.source().replace('"id":"w"','"id":"v","id":"w"'));
    await blocked(h=>h.eda.sys_FileManager.getDocumentSource=async()=>h.source().replace('"page"','"wrong"'));
    await blocked(h=>h.eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId=async id=>{
        h.row("p").x=20;
        return h.groups.get(id);
    },"audit_changed");
    await blocked(h=>h.eda.sch_PrimitiveWire.getAll=async()=>{
        h.current.tabId="different";
        return h.wires;
    },"page_changed");
});
