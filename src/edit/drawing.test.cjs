const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const source = ["source_guard","page_evidence","drawing","item_evidence","connected","artwork"].map(name=>
    readFileSync(join(__dirname,"..","editor",name+".js"),"utf8")).join("\n");
const bind = new Function("eda","page",source+"\nreturn {inspectDrawing,applyDrawing,verifyDrawing};");
const matches = async () => true;

function host(){
    const eda={}, writes=[], pins=[], extra=[];
    let changeRows=rows=>rows;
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
    const parts=collection("Component",(direction,net,x,y,rotation,mirror)=>({
        componentType:"netport",net,x,y,rotation,mirror,component:{uuid:"port-device",name:"Netport-"+direction},symbol:{uuid:"port-symbol"},
        getState_PrimitiveId(){return this.primitiveId;}, getState_ComponentType(){return this.componentType;},
        getState_Net(){return this.net;}, getState_X(){return this.x;}, getState_Y(){return this.y;},
        getState_Rotation(){return this.rotation;}, getState_Mirror(){return this.mirror;},
        getState_Component(){return this.component;}, getState_Symbol(){return this.symbol;}
    }));
    eda.sch_PrimitiveComponent.createNetPort=eda.sch_PrimitiveComponent.create;
    eda.sch_PrimitiveComponent.getAll=async type=>type?parts.filter(p=>p.componentType===type):parts;
    eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId=async()=>pins;
    const rectangles=collection("Rectangle",(topLeftX,topLeftY,width,height,cornerRadius,rotation)=>
        ({topLeftX,topLeftY,width,height,cornerRadius,rotation,bindSchematicPageUuid:null}));
    const circles=collection("Circle",(centerX,centerY,radius)=>({centerX,centerY,radius}));
    const polygons=collection("Polygon",line=>({line}));
    const attributes=p=>[["NET",p.net],["Device",p.component.uuid],["Symbol",p.symbol.uuid]].map(([key,value])=>({
        primitiveId:p.primitiveId+"."+key,parentPrimitiveId:p.primitiveId,key,value
    }));
    eda.sch_PrimitiveAttribute={getAll:async id=>attributes(parts.find(p=>p.primitiveId===id))};
    const snapshot=()=>{
        const rows=[];
        const add=(type,id,data)=>rows.push({type,id,data});
        add("CANVAS","canvas",{});
        for(const p of parts){
            add("COMPONENT",p.primitiveId,{x:p.x,y:-p.y,rotation:p.rotation,isMirror:p.mirror});
            if(p.componentType==="netport") for(const a of attributes(p))
                add("ATTR",a.primitiveId,{parentId:p.primitiveId,key:a.key,value:a.value});
        }
        for(const r of rectangles) add("RECT",r.primitiveId,{dotX1:r.topLeftX,dotY1:-r.topLeftY,
            dotX2:r.topLeftX+r.width,dotY2:-r.topLeftY+r.height,rotation:r.rotation});
        for(const c of circles) add("CIRCLE",c.primitiveId,{centerX:c.centerX,centerY:-c.centerY,radius:c.radius});
        for(const p of polygons) add("POLY",p.primitiveId,{dots:p.line.map((v,i)=>i%2?-v:v)});
        for(const w of wires){
            const id=w.primitiveId;
            add("WIRE",id,{dots:[]});
            add("ATTR",id+".net",{parentId:id,key:"NET",value:w.net});
            for(let i=0;i<w.line.length;i+=4){
                const [x,y,u,v]=w.line.slice(i,i+4);
                add("LINE",id+"."+i,{lineGroup:id,startX:x,startY:-y,endX:u,endY:-v});
            }
        }
        return '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"s"}|\n'+
            changeRows([...rows,...extra]).map(({type,id,data,header})=>
                JSON.stringify({type,id,...header})+"||"+JSON.stringify(data)).join("|\n");
    };
    eda.sys_FileManager={getDocumentSource:async()=>snapshot()};
    const {inspectDrawing:inspect,applyDrawing:apply,verifyDrawing:readback}=bind(eda,{uuid:"s"});
    const verify=(d,id,before,scene)=>readback(d,id,before,snapshot(),scene);
    const execute=async d=>{
        const {before,issue}=await inspect(d);
        assert.equal(issue,undefined);
        const {id,scene}=await apply(d,before,matches);
        assert.equal(await verify(d,id,before,scene),true);
        return id;
    };
    return {inspect,apply,verify,execute,writes,wires,pins,parts,rectangles,extra,eda,
        setSource:fn=>{changeRows=fn;}};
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

test("port direction must be witnessed by the native device and its source UUID at the original exposed wire end",async()=>{
    for(const direction of ["IN","OUT","BI"]){
        const h=host();
        await h.execute(path);
        await h.execute({...port,direction});
    }
    for(const fault of [
        h=>{h.parts[0].component.name="Netport-OUT";},
        h=>{delete h.parts[0].component.name;h.parts[0].direction="IN";},
        h=>{h.parts[0].getState_Component=()=>({name:"Netport-IN",uuid:"foreign"});},
        h=>{h.wires.length=0;},
        h=>{h.wires[0].primitiveId="different";},
        h=>{h.wires[0].net="OTHER";},
        h=>{h.wires[0].line[0]=5;},
        h=>{h.setSource(rows=>rows.map(r=>r.id==="Component1.Device"?{...r,data:{...r.data,value:"foreign"}}:r));},
        h=>{h.setSource(rows=>rows.map(r=>r.id==="Component1.NET"?{...r,data:{...r.data,value:"OTHER"}}:r));},
        h=>{h.eda.sch_PrimitiveWire.getAll=async()=>[];},
        h=>{h.setSource(rows=>rows.filter(r=>r.type!=="WIRE"));},
        h=>{h.wires.push({primitiveId:"other",net:"OTHER",line:[0,-6,0,6]});}
    ]){
        const h=host();await h.execute(path);
        const {before}=await h.inspect(port),{id,scene}=await h.apply(port,before,matches);
        fault(h);
        assert.equal(await h.verify(port,id,before,scene),false);
        assert.equal(h.writes.length,2);
    }
    const h=host();await h.execute(path);
    const {before}=await h.inspect(port);
    h.setSource(rows=>rows.filter(r=>r.type!=="WIRE"));
    assert.equal(await h.apply(port,before,matches),null);
    assert.equal(h.writes.length,1);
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

test("a scoped port getter cannot delete a conflicting source component or locked child",async()=>{
    for(const alter of [
        (h,id)=>h.extra.push({type:"ATTR",id:"part-designator",data:{parentId:id,key:"Designator",value:"U1"}}),
        (h,id)=>h.setSource(rows=>rows.map(r=>r.id===id?{...r,data:{...r.data,locked:true}}:r)),
        (h,id)=>h.setSource(rows=>rows.map(r=>r.id===id+".NET"?{...r,data:{...r.data,groupId:"locked-group"}}:r)),
        (h,id)=>h.setSource(rows=>rows.map(r=>r.id===id+".Device"?{...r,data:{...r.data,value:"wrong-device"}}:r)),
        (h,id)=>h.extra.push({type:"ATTR",id:"other",data:{parentId:id+".Symbol",key:"nested",value:"data"}}),
        (h,id)=>{h.parts[0].getState_ComponentType=()=>"part";},
        h=>{h.eda.sch_PrimitiveComponent.getAll=async type=>type==="netport"?[]:h.parts;},
        (h,id)=>{h.eda.sch_PrimitiveComponent.getAll=async()=>[{...h.parts[0],componentType:"netflag"}];}
    ]){
        const h=host();await h.execute(path);
        const id=await h.execute(port),d={kind:"remove_net_port",id},count=h.writes.length;
        const {before}=await h.inspect(d);
        assert.ok(before);
        alter(h,id);
        assert.equal((await h.inspect(d)).issue,"drawing_conflict");
        assert.equal(await h.apply(d,before,matches),null);
        assert.equal(h.writes.length,count);
    }
});

test("graphic removal refuses a different source type, owned shapes, source page links and changed geometry",async()=>{
    const h=host(),id=await h.execute({kind:"add_rectangle",x:4,y:6,width:10,height:8});
    const d={kind:"remove_rectangle",id},{before}=await h.inspect(d);
    for(const patch of [{type:"CIRCLE"},{data:{lineGroup:"electrical"}},{data:{partId:"unit"}},
        {data:{bindSchematicPageUuid:"child"}},{data:{dotX2:18}},{data:{isLocked:true}}]){
        h.setSource(rows=>rows.map(r=>r.id===id?{...r,...patch,data:{...r.data,...patch.data}}:r));
        assert.equal((await h.inspect(d)).issue,"drawing_conflict");
        assert.equal(await h.apply(d,before,matches),null);
    }
    assert.equal(h.writes.length,1);
});

test("a missing getter cannot verify deletion when owner, orphan, or unrelated source changes remain",async()=>{
    for(const failure of ["owner","orphan","unrelated","header"]){
        const h=host();await h.execute(path);
        const id=await h.execute(port),d={kind:"remove_net_port",id},{before}=await h.inspect(d);
        const receipt=await h.apply(d,before,matches);
        assert.equal(await h.verify(d,id,before,receipt.scene),true);
        if(failure==="owner")h.extra.push({type:"COMPONENT",id,data:{x:0,y:0,rotation:0,isMirror:false}});
        if(failure==="orphan")h.extra.push({type:"ATTR",id:id+".NET",data:{parentId:id,key:"NET",value:"N"}});
        if(failure==="unrelated")h.wires[0].net="another";
        if(failure==="header")h.setSource(rows=>rows.map(r=>r.type==="CANVAS"?{...r,header:{ticket:54}}:r));
        assert.equal(await h.verify(d,id,before,receipt.scene),false,failure);
    }
});
