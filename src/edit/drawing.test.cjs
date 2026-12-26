const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const source = ["source_guard","page_evidence","drawing"].map(name=>
    readFileSync(join(__dirname,"..","editor",name+".js"),"utf8")).join("\n");
const bind = new Function("eda","page",source+"\nreturn {inspectDrawing,applyDrawing,verifyDrawing};");
const matches = async () => true;

function host(){
    const eda={}, writes=[], pins=[];
    const collection = (name,shape) => {
        const rows=[];
        const get = async id=>rows.find(r=>r.primitiveId===id);
        const api={
            get, getAll:async()=>rows,
            create:async (...args)=>{
                writes.push(args);
                const item={primitiveId:name+"1",...shape(...args)};
                rows.push(item);
                return item;
            },
            modify:async (id,patch)=>{
                writes.push(patch);
                return Object.assign(await get(id),patch);
            },
            delete:async id=>{
                const index=rows.findIndex(r=>r.primitiveId===id);
                if(index<0) return false;
                writes.push(id);
                rows.splice(index,1);
                return true;
            }
        };
        eda["sch_Primitive"+name]=api;
        return rows;
    };
    const wires=collection("Wire",(line,net)=>({line:line.flat(),net}));
    const parts=collection("Component",(direction,net,x,y,rotation,mirror)=>
        ({componentType:"netport",direction,net,x,y,rotation,mirror}));
    eda.sch_PrimitiveComponent.createNetPort=eda.sch_PrimitiveComponent.create;
    eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId=async()=>pins;
    const rectangles=collection("Rectangle",(topLeftX,topLeftY,width,height,cornerRadius,rotation)=>
        ({topLeftX,topLeftY,width,height,cornerRadius,rotation,bindSchematicPageUuid:null}));
    collection("Circle",(centerX,centerY,radius)=>({centerX,centerY,radius}));
    collection("Polygon",line=>({line}));
    const snapshot=()=>{
        const rows=[];
        const add=(type,id,data)=>rows.push(JSON.stringify({type,id})+"||"+JSON.stringify(data));
        add("CANVAS","canvas",{});
        for(const p of parts) add("COMPONENT",p.primitiveId,
            {x:p.x,y:-p.y,rotation:p.rotation,isMirror:p.mirror});
        for(const w of wires){
            const id=w.primitiveId;
            add("WIRE",id,{dots:[]});
            add("ATTR",id+".net",{parentId:id,key:"NET",value:w.net});
            for(let i=0;i<w.line.length;i+=4){
                const [x,y,u,v]=w.line.slice(i,i+4);
                add("LINE",id+"."+i,{lineGroup:id,startX:x,startY:-y,endX:u,endY:-v});
            }
        }
        return '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"s"}|\n'+rows.join("|\n");
    };
    eda.sys_FileManager={getDocumentSource:async()=>snapshot()};
    const {inspectDrawing:inspect,applyDrawing:apply,verifyDrawing:readback}=bind(eda,{uuid:"s"});
    const verify=(d,id,before)=>readback(d,id,before,snapshot());
    const execute=async d=>{
        const {before,issue}=await inspect(d);
        assert.equal(issue,undefined);
        const {id}=await apply(d,before,matches);
        assert.equal(await verify(d,id,before),true);
        return id;
    };
    return {inspect,apply,verify,execute,writes,wires,pins,parts,rectangles};
}
const path={kind:"add_wire",points:[[0,0],[20,0],[20,10]],net:"N",pins:[]};
const port={kind:"add_net_port",direction:"IN",net:"N",x:0,y:0};

test("independent wire segments survive reversed native order and complete-ID changes",async()=>{
    const h=host();
    const id=await h.execute(path);
    assert.deepEqual(h.writes[0],[[[0,0,20,0],[20,0,20,10]],"N"]);
    h.wires[0].line=[20,10,20,0,20,0,0,0];
    assert.equal(await h.verify(path,id,{contacts:[]}),true);
    h.wires[0].line.push(20,0,30,0);
    assert.equal(await h.verify(path,id,{contacts:[]}),false);
    const rename={kind:"rename_wire",id,net:"D"};
    const {before}=await h.inspect(rename);
    assert.equal(before.segments.length,3);
    await h.execute(rename);
    assert.deepEqual(h.writes[1],{net:"D"});
    h.wires[0].line.splice(4);
    assert.equal(await h.verify(rename,id,before),false);
    await h.execute({kind:"remove_wire",id});
    assert.equal(h.wires.length,0);
});

test("crossings, overlaps, unexpected joints and malformed groups stop before a write",async()=>{
    const h=host();
    for(const line of [[5,-1,5,1],[5,0,8,0],[0,0,-5,0],[25,20,25,30,20,4,25,4]]){
        h.wires[0]={primitiveId:"w",net:"N",line};
        assert.equal((await h.inspect(path)).issue,"wire_conflict");
    }
    h.wires[0].line=[0,0,1,1,2,3];
    assert.equal((await h.inspect(path)).issue,"drawing_unavailable");
    h.wires[0].line=[-10,-10,-5,-10,30,5,40,5];
    assert.ok((await h.inspect(path)).before);
    assert.deepEqual(h.writes,[]);
});

test("pin identity, position and no-connect mark are rechecked before writing",async()=>{
    const h=host();
    h.parts.push({componentType:"part",primitiveId:"part",x:-2,y:0,rotation:0,mirror:false});
    h.pins.push({primitiveId:"pad",x:0,y:0,noConnected:false});
    const d={...path,pins:[{component_id:"part",pin_id:"pad"}]};
    assert.equal((await h.inspect(path)).issue,"pin_mismatch");
    const {before}=await h.inspect(d);
    assert.equal(before.contacts.length,1);
    assert.equal(await h.apply(d,before,async()=>false),null);
    for(const [x,noConnected] of [[5,false],[0,true],[0,undefined],[-1,false]]){
        Object.assign(h.pins[0],{x,noConnected});
        assert.equal(await h.apply(d,before,matches),null);
    }
    assert.deepEqual(h.writes,[]);
});

test("ports require a matching exposed endpoint and cannot delete ordinary parts",async()=>{
    const h=host();
    assert.equal((await h.inspect(port)).issue,"wire_conflict");
    const wire=await h.execute(path);
    assert.equal((await h.inspect({...port,net:"M"})).issue,"wire_conflict");
    assert.equal((await h.inspect({...port,x:10})).issue,"wire_conflict");
    const id=await h.execute(port);
    assert.deepEqual(h.writes[1],["IN","N",0,0,0,false]);
    assert.equal((await h.inspect({kind:"remove_wire",id:wire})).issue,"wire_conflict");
    h.parts[0].componentType="part";
    assert.equal((await h.inspect({kind:"remove_net_port",id})).issue,"drawing_conflict");
    h.parts[0].componentType="netport";
    await h.execute({kind:"remove_net_port",id});
    await h.execute({kind:"remove_wire",id:wire});
});

test("a disjoint diagonal with overlapping bounds is permitted; true intersections still block",async()=>{
    const h=host(),d={...path,points:[[10,20],[40,20],[40,30]]};
    for(const line of [[0,19,60,79],[60,79,0,19]]){
        h.wires[0]={primitiveId:"diagonal",net:"OTHER",line};
        assert.ok((await h.inspect(d)).before);
    }
    for(const line of [[0,0,60,60],[20,20,60,60],[40,30,60,60],[25,10,25,25]]){
        h.wires[0].line=line;
        assert.equal((await h.inspect(d)).issue,"wire_conflict");
    }
    h.wires[0].line=[0,19.25,60,79.25];
    assert.equal((await h.inspect(d)).issue,"wire_conflict"); // Conservative when signs are not known exact.
});

test("native graphic dimensions are checked and sheet links prevent rectangle deletion",async()=>{
    const h=host();
    for(const d of [
        {kind:"add_rectangle",x:40,y:100,width:20,height:10},
        {kind:"add_circle",x:20,y:30,radius:40},
        {kind:"add_polygon",points:[[0,0],[20,10],[30,100]]}
    ]){
        const id=await h.execute(d);
        const remove={kind:d.kind.replace("add_","remove_"),id};
        if(d.kind==="add_rectangle"){
            h.rectangles[0].bindSchematicPageUuid="child";
            assert.equal((await h.inspect(remove)).issue,"drawing_conflict");
            assert.equal(await h.verify(d,id),false);
            h.rectangles[0].bindSchematicPageUuid=null;
        }
        await h.execute(remove);
    }
});
