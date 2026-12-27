"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
function script(entry) {
    const files=["page","source_guard","page_evidence","drawing","connected","components","replace_part",entry];
    if(entry==="apply") files.unshift("page_commit");
    return new AsyncFunction("eda","req","uuid","friendlyName","version","confirmSaveBinding",files.map(load).join("\n"));
}
const preview=script("prepare"), apply=script("apply");
const row=(type,id,data)=>({type,id,data});
function component(id,x,y,rotation=0,mirror=false) {
    return row("COMPONENT",id,{partId:"local-unit",x,y:-y,rotation,isMirror:mirror});
}
function doc(rows) {
    const head='{"type":"DOCHEAD"}||{"uuid":"sheet","docType":"SCH_PAGE"}';
    return [head,...rows.map(({type,id,data},i)=>
        JSON.stringify({type,id,ticket:i+1})+"||"+JSON.stringify(data))].join("|\n");
}

const move={kind:"move_connected_part",id:"U",x:0,y:4,rotation:90,
    wires:[{id:"a",net:"BUSY",points:[[0,6],[10,6],[10,0]]}]};
const rename={kind:"rename_net",net:"BUSY",new_net:"READY",wire_ids:["a","b"]};
const vertex=(id,x,y)=>({primitiveId:id,pinNumber:"1",x,y,noConnected:false});
const device=(id,x,y=0)=>({primitiveId:id,componentType:"part",x,y,rotation:0,mirror:false});
const run=(id,line,net="BUSY")=>({primitiveId:id,net,line});
function fixture(edit=move){
    const devices=[device("U",0),device("V",12)];
    const pins={U:[vertex("A",2,0)],V:[vertex("B",10,0)]};
    const wires=[run("a",[2,0,10,0])], calls=[];
    if(edit.kind==="rename_net") wires.push(run("b",[17,0,21,0]));
    const pages=[{uuid:"sheet",parentSchematicUuid:"schematic"}];
    const f={calls,devices,pins,wires,pages,extra:[],tab:"tab"};
    const snapshot=()=>{
        const rows=devices.map(c=>component(c.primitiveId,c.x,c.y,c.rotation,c.mirror));
        for(const w of wires){
            const id=w.primitiveId;
            rows.push(row("WIRE",id,{}),row("ATTR","net."+id,{key:"NET",parentId:id,value:w.net}));
            for(let i=0;i<w.line.length;i+=4){
                const [x,y,u,v]=w.line.slice(i,i+4);
                rows.push(row("LINE",id+"_"+i,{lineGroup:id,startX:x,startY:-y,endX:u,endY:-v}));
            }
        }
        rows.push(...f.extra);
        f.alterSource?.(rows);
        return doc(rows);
    };
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:"sheet",parentProjectUuid:"project",tabId:f.tab})},
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"})},
        dmt_Schematic:{
            getCurrentSchematicPageInfo:async()=>({uuid:"sheet",name:"A",parentSchematicUuid:"schematic"}),
            getAllSchematicPagesInfo:async()=>pages
        },
        sys_FileManager:{getDocumentSource:async()=>snapshot()},
        sch_Document:{save:async()=>{calls.push("save"); f.onSave?.();return true;}},
        sch_PrimitiveComponent:{
            getAll:async()=>devices,
            getAllPinsByPrimitiveId:async id=>pins[id],
            modify:async(id,opts)=>{
                calls.push(id);
                const part=devices.find(p=>p.primitiveId===id);
                Object.assign(part,opts);
                if(id==="U" && "x" in opts) Object.assign(pins.U[0],{x:0,y:6});
                f.onPart?.();
                return part;
            }
        },
        sch_PrimitiveWire:{
            create:async(points,net)=>{
                calls.push("create");
                const wire=run("created",points.flat(),net);
                wires.push(wire);
                f.onCreate?.();
                return wire;
            },
            getAll:async()=>wires,
            modify:async(id,opts)=>{
                calls.push(id);
                const w=wires.find(w=>w.primitiveId===id);
                if(opts.line) {
                    w.line=opts.line.flat();
                    w.net=opts.net??"";
                }
                if(opts.net) w.net=opts.net;
                if(f.onWire) return f.onWire(w);
                return w;
            }
        }
    };
    f.eda=eda;
    const change={kind:"drawing",edit};
    const invoke=(fn,input)=>fn(eda,{input},"project","Demo","v",
        async token=>token?.fixture===true);
    f.inspect=()=>invoke(preview,{change,page_id:"sheet"});
    f.plan=async(save=false)=>{
        const v=await f.inspect();
        assert.equal(v.issue,undefined);
        assert.equal(v.tab,"tab");
        return {page_id:"sheet",change,save,guard:v.guard,save_binding:save?{fixture:true}:null,tab:v.tab,version:"v",
            expires:Math.floor(Date.now()/1000)+60,drawing_before:v.before};
    };
    f.apply=input=>invoke(apply,input);
    return f;
}

test("volatile native page headers do not hide a real edit or block a verified group",async()=>{
    const f=fixture(),files=f.eda.sys_FileManager,read=files.getDocumentSource;
    let n=0;
    files.getDocumentSource=async()=> (await read()).replace('"docType":',
        '"updateTime":'+(++n)+',"client":"c'+n+'","version":'+n+',"docType":');
    const plan=await f.plan(),result=await f.apply(plan);
    assert.equal(result.state,"verified");
    assert.equal(result.confirmed_steps,2);
    const same=new Function("page",load("source_guard")+"\nreturn samePageSource;")({uuid:"sheet"});
    const raw=await files.getDocumentSource();
    assert.equal(same(raw,await files.getDocumentSource()),true);
    for(const other of [raw.replace('"sheet"','"neighbor"'),raw.replace('"docType":','"other":true,"docType":'),
        raw.replace('"ticket":1','"ticket":10'),raw+' ',raw.replace('"SCH_PAGE"','"PCB"')])
        assert.equal(same(raw,other),false);
});

test("quarter turn and translation bind part, local pin ID, endpoints, net and new segments",async()=>{
    for(const mirror of [false,true]){
        const f=fixture();
        f.devices[0].mirror=mirror;
        if(mirror) f.devices[0].x=4;
        const plan=await f.plan();
        const route=plan.drawing_before.routes[0];
        assert.deepEqual(route.new_pin,[0,6]);
        assert.deepEqual(route.fixed_end,[10,0]);
        assert.equal(route.moving_pin_id,"A");
        assert.deepEqual(f.calls,[]);
        const r=await f.apply(plan);
        assert.equal(r.state,"verified");
        assert.equal(r.saved,false);
        assert.equal(r.confirmed_steps,2);
        assert.deepEqual(f.calls,["U","a"]);
        assert.deepEqual(f.wires[0].line,[0,6,10,6,10,6,10,0]);
    }
});
test("moving a part permits native display renumbering only on its witnessed pair",async()=>{
    for(const drift of ["order","reversed","linked","neighbor"]){
        const f=fixture();
        f.extra.push(row("ATTR","link",{key:"Relevance",parentId:"a",value:"[]",zIndex:0}),
            row("TEXT","note",{zIndex:8}));
        let z=2;
        f.alterSource=rows=>{rows.find(r=>r.id==="net.a").data.zIndex=z;};
        const plan=await f.plan();
        f.onPart=()=>{
            z=5;
            f.extra[0].data.zIndex=drift==="reversed"?6:4;
            if(drift==="linked") f.extra[0].data.value='["other"]';
            if(drift==="neighbor") f.extra[1].data.zIndex=9;
        };
        const r=await f.apply(plan);
        assert.equal(r.state,drift==="order"?"verified":"unknown");
        assert.deepEqual(f.calls,drift==="order"?["U","a"]:["U"]);
    }
});
test("a plan retains the opposite endpoint, all actual pin contacts and every incident wire",async()=>{
    const rejected=[
        f=>f.pins.U.push(vertex("C",2,0)),
        f=>f.pins.V.push(vertex("D",5,6)),
        f=>f.pins.V.push(vertex("E",5,0)),
        f=>f.pins.V.push(vertex("F",0,6)),
        f=>f.pins.U[0].noConnected=true,
        f=>f.wires[0].line.push(6,0,6,2),
        f=>f.wires[0].line.push(14,0,16,0),
        f=>f.wires.push(run("other",[9,3,12,3])),
        f=>f.wires.push(run("other",[0,5,0,8])),
        f=>f.wires.push(run("other",[1,6,5,6])),
        f=>f.wires.push(run("other",[9,0,12,0])),
        f=>f.devices.push({...device("port",7,6),componentType:"netport"}),
        f=>{ f.pins.U.push(vertex("C",-2,0));f.wires.push(run("side",[-2,0,-8,0])); },
        f=>f.wires[0].net="other",
    ];
    for(const alter of rejected){
        const f=fixture();
        alter(f);
        assert.equal((await f.inspect()).issue,"connection_conflict",String(alter));
        assert.deepEqual(f.calls,[]);
    }
    for(const points of [[[0,6],[9,6],[9,0]],[[1,6],[10,6],[10,0]]]){
        const f=fixture({...move,wires:[{...move.wires[0],points}]});
        assert.equal((await f.inspect()).issue,"connection_conflict");
    }
});
test("a diagonal neighbor must reach the moving pin, not just enclose it in its bounding box",async()=>{
    const f=fixture();
    // U's original terminal is (2,0). This diagonal crosses y=0 at x=1,
    // to the left of the original wire. The proposed route is clear as well.
    f.wires.push(run("diagonal",[-1,-2,3,2],"OTHER"));
    assert.equal((await f.inspect()).issue,undefined);
    f.wires[1].line=[0,-2,4,2];
    assert.equal((await f.inspect()).issue,"connection_conflict");
    assert.deepEqual(f.calls,[]);
});
test("preview reconciles getter and serialized geometry, identity, label and hidden wires",async()=>{
    for(const alter of [
        rows=>rows[0].data.x++,
        rows=>rows.find(r=>r.type==="LINE").data.endY++,
        rows=>rows.find(r=>r.type==="ATTR").data.value="stale",
        rows=>rows.push(row("WIRE","hidden",{})),
        rows=>rows.find(row=>row.type==="WIRE").data.locked=true,
        rows=>rows.find(row=>row.type==="LINE").data.groupId="hidden",
        rows=>rows.push(row("NO_CONNECT","flag",{x:2,y:0})),
        rows=>rows.push(row("LINE","hidden",{lineGroup:"absent"})),
        rows=>rows.push(row("ATTR","extra",{key:"Device",parentId:"U",value:"different"}))
    ]){
        const f=fixture();
        f.alterSource=alter;
        assert.equal((await f.inspect()).issue,"connection_unavailable");
    }
    const f=fixture();
    f.wires[0].line=[10,0,7,0,2,0,7,0];
    f.alterSource=rows=>{
        rows.find(r=>r.type==="WIRE").data.dots=[[2,0,7,0,10,0]];
        for(let i=rows.length-1;i>=0;i--) if(rows[i].type==="LINE") rows.splice(i,1);
    };
    assert.equal((await f.inspect()).issue,undefined);
});
test("pin getter drift and tampered preconditions reject before native dispatch",async()=>{
    for(const alter of [
        (f,p)=>p.drawing_before.routes[0].new_pin[0]++,
        (f,p)=>p.expires=1,
        f=>f.pins.U[0].primitiveId="swapped",
        f=>f.devices[0].x++,
        f=>f.tab="changed"
    ]){
        const f=fixture(), p=await f.plan(true);
        alter(f,p);
        assert.equal((await f.apply(p)).state,"rejected");
        assert.deepEqual(f.calls,[]);
    }
});
test("a native auto-route, wrong pin transform, tab switch or parallel edit stops before wire or save",async()=>{
    for(const after of [
        f=>f.wires[0].line=[0,6,30,6],
        f=>f.pins.U[0].y--,
        f=>f.pins.U[0].primitiveId="regenerated",
        f=>f.devices[1].x--,
        f=>f.extra.push(row("TEXT","added",{content:"unexpected"})),
        f=>f.tab="other"
    ]){
        const f=fixture(), p=await f.plan(true);
        f.onPart=()=>after(f);
        assert.equal((await f.apply(p)).state,"unknown");
        assert.deepEqual(f.calls,["U"]);
    }
});
test("a complete scoped rename reads back each explicit group and then saves exactly once",async()=>{
    const f=fixture(rename);
    const p=await f.plan(true);
    assert.deepEqual(p.drawing_before.wires.map(w=>w.id),rename.wire_ids);
    const r=await f.apply(p);
    assert.equal(r.state,"verified");
    assert.equal(r.saved,true);
    assert.equal(r.confirmed_steps,2);
    assert.deepEqual(f.calls,["a","b","save"]);
    assert.deepEqual(f.wires.map(w=>w.net),["READY","READY"]);
});
test("a subset, merge, ambiguous name, port, junction or second sibling is never treated as the complete net",async()=>{
    for(const change of [
        f=>f.wires.push(run("c",[0,7,10,7])),
        f=>f.wires.push(run("c",[0,7,10,7],"ready")),
        f=>f.wires.push(run("c",[0,7,10,7],"busy")),
        f=>f.wires.push(run("c",[6,0,6,3],"other")),
        f=>f.devices.push({...device("port",50),componentType:"netport"}),
        f=>f.pages.push({uuid:"other",parentSchematicUuid:"schematic"}),
        f=>f.wires[0].net="missing"
    ]){
        const f=fixture(rename);
        change(f);
        assert.equal((await f.inspect()).issue,"net_scope",String(change));
        assert.deepEqual(f.calls,[]);
    }
});
test("refuse stale page inventory and stop at the first uncertain step, even on an acknowledged getter",async()=>{
    const stale=fixture(rename), q=await stale.plan();
    stale.pages.push({uuid:"other",parentSchematicUuid:"schematic"});
    assert.equal((await stale.apply(q)).state,"rejected");
    assert.deepEqual(stale.calls,[]);
    for(const fault of [
        f=>null,
        f=>{throw Error("reply lost");},
        f=>{f.wires[1].net="READY";return f.wires[0];},
        f=>{f.pins.U[0].x++;return f.wires[0];},
        f=>{f.wires[0].line=[2,0,9,0];return f.wires[0];},
        f=>{f.alterSource=rows=>rows.find(r=>r.type==="ATTR").data.value="BUSY";return f.wires[0];},
    ]){
        const f=fixture(rename), p=await f.plan(true);
        f.onWire=()=>fault(f);
        const r=await f.apply(p);
        assert.equal(r.state,"unknown");
        assert.equal(r.confirmed_steps,0);
        assert.deepEqual(f.calls,["a"]);
    }
    const f=fixture(rename), p=await f.plan(true);
    f.onSave=()=>f.wires[0].net="other";
    const r=await f.apply(p);
    assert.equal(r.state,"unknown");
    assert.equal(r.saved,true);
    assert.deepEqual(f.calls,["a","b","save"]);
});

const reroute={kind:"reroute_wire",id:"a",net:"BUSY",points:[[2,0],[2,5],[10,5],[10,0]]};
test("reroute accepts reversed endpoints, keeps both observed contacts and only writes the selected wire",async()=>{
    for(const points of [reroute.points,[...reroute.points].reverse()]){
        const f=fixture({...reroute,points}), p=await f.plan();
        assert.deepEqual(p.drawing_before.pins.map(t=>t.pin_id),["A","B"]);
        const r=await f.apply(p);
        assert.equal(r.state,"verified");
        assert.equal(r.confirmed_steps,1);
        assert.deepEqual(f.calls,["a"]);
        assert.equal(f.wires[0].net,reroute.net);
        assert.deepEqual(f.wires[0].line,points.slice(1).flatMap((p,i)=>[...points[i],...p]));
    }
});
test("a reroute cannot disguise a branch, changed net, shifted or added pin contact, other wire, or a no-op",async()=>{
    for(const alter of [
        f=>f.wires[0].line.push(5,0,5,7),
        f=>f.wires[0].net="OTHER",
        f=>f.pins.V[0].x--,
        f=>f.pins.U.push(vertex("C",5,5)),
        f=>f.wires.push(run("z",[6,3,6,7],"OTHER")),
        f=>f.wires.push(run("z",[0,0,2,0])),
        f=>f.devices.push({...device("flag",5,5),componentType:"netflag"})
    ]){
        const f=fixture(reroute);
        alter(f);
        assert.equal((await f.inspect()).issue,"connection_conflict",String(alter));
        assert.deepEqual(f.calls,[]);
    }
    for(const points of [[[2,0],[10,0]],[[2,0],[2,4],[9,4],[9,0]]]){
        const f=fixture({...reroute,points});
        assert.equal((await f.inspect()).issue,"connection_conflict");
    }
    const f=fixture(reroute), p=await f.plan(true);
    f.onWire=w=>{w.net="AUTO";return w;};
    assert.equal((await f.apply(p)).state,"unknown");
    assert.deepEqual(f.calls,["a"]);
});

const refs={kind:"renumber_parts",items:[
    {id:"U",from:"R?",to:"R7"},{id:"V",from:"R3",to:"R8"}
]};
function labels(selected=refs){
    const f=fixture(selected);
    Object.assign(f.devices[0],{designator:"R?",uniqueId:""});
    Object.assign(f.devices[1],{designator:"R3",uniqueId:"serial"});
    f.nameRow=rows=>{
        for(const c of f.devices){
            const id=c.primitiveId;
            rows.push(row("ATTR","d."+id,{parentId:id,key:"Designator",
                value:c.designator==="R?"?null:c.designator,x:c.x,y:1}));
        }
    };
    f.alterSource=items=>f.nameRow(items);
    const attr=c=>({parentPrimitiveId:c.primitiveId,primitiveId:"d."+c.primitiveId,
        key:"Designator",value:c.designator});
    f.eda.sch_PrimitiveAttribute={
        getAll:async id=>f.devices.filter(p=>p.primitiveId===id).map(attr),
        modify:async (key,patch)=>{
            const c=f.devices.find(p=>"d."+p.primitiveId===key);
            assert.deepEqual(Object.keys(patch),["value"]);
            f.calls.push(c.primitiveId);
            c.designator=patch.value;
            f.onPart?.();
            return attr(c);
        }
    };
    delete f.eda.sch_PrimitiveComponent.modify;
    return f;
}
test("explicit reference edits reconcile a local placeholder, preserve the geometry, and verify the batch before save",async()=>{
    const f=labels(), p=await f.plan(true);
    assert.deepEqual(p.drawing_before.items.map(r=>r.from),["R?","R3"]);
    const r=await f.apply(p);
    assert.equal(r.state,"verified");
    assert.deepEqual(f.calls,["U","V","save"]);
    assert.deepEqual(f.devices.map(p=>p.designator),["R7","R8"]);
    assert.deepEqual(f.wires[0].line,[2,0,10,0]);
});
test("case-insensitive collisions, owner mismatch, duplicate labels and stale pages block numbering",async()=>{
    for(const alter of [
        f=>f.eda.sch_PrimitiveAttribute.getAll=async()=>[],
        f=>f.eda.sch_PrimitiveAttribute.getAll=async id=>[{key:"Designator",parentPrimitiveId:id,primitiveId:"fake",value:"R?"}],
        f=>f.devices[0].designator="R4",
        f=>f.devices[1].designator="R7",
        f=>f.pages.push({uuid:"next",parentSchematicUuid:"schematic"}),
        f=>f.extra.push(row("ATTR","attr",{key:"Designator",parentId:"U",value:"R?"})),
        f=>f.alterSource=items=>{f.nameRow(items);items[0].data.locked=true;},
        f=>f.alterSource=items=>{f.nameRow(items);items.find(r=>r.id==="d.V").data.value="R4";},
        f=>{
            f.devices.push({...device("C",32),designator:"r8"});
            f.pins.C=[vertex("A",35,0)];
        }
    ]){
        const f=labels();
        alter(f);
        assert.equal((await f.inspect()).issue,"reference_conflict",String(alter));
        assert.deepEqual(f.calls,[]);
    }
    for(const fault of [
        f=>f.devices[1].designator="R8",
        f=>f.pins.V[0].x++,
        f=>f.devices[0].uniqueId="changed",
        f=>f.wires[0].net="OTHER"
    ]){
        const f=labels(), plan=await f.plan(true);
        f.onPart=()=>fault(f);
        const r=await f.apply(plan);
        assert.equal(r.state,"unknown");
        assert.deepEqual(f.calls,["U"]);
    }
});

const nc={kind:"set_no_connect",component_id:"U",pin_id:"A",number:"01",marked:true};
function flagFixture(edit=nc){
    const f=fixture(edit), p=f.pins.U[0];
    f.wires.length=0;
    Object.assign(p,{pinNumber:"01",noConnected:!edit.marked});
    f.handle={
        getState_PrimitiveId:()=>p.primitiveId,
        getState_PinNumber:()=>p.pinNumber,
        getState_X:()=>p.x,
        getState_Y:()=>p.y,
        getState_NoConnected:()=>p.noConnected,
        setState_NoConnected(){throw Error("unexpected synchronous setter");},
        toAsync(){
            f.staged++;
            return {...this,isAsync:()=>true,setState_NoConnected(value){this.pending=value;return this;}};
        },
        async done(){
            f.calls.push("pin");
            if(f.onPin){
                const result=f.onPin(p,this.pending);
                if(result!==p) return result;
            } else p.noConnected=this.pending;
            return this;
        }
    };
    f.staged=0;
    f.owner={getState_PrimitiveId:()=>"U",getState_ComponentType:()=>"part",
        getAllPins:async()=>[f.handle]};
    f.eda.sch_PrimitiveComponent.get=async id=>id==="U"?f.owner:undefined;
    f.alterSource=rows=>{
        if(p.noConnected) rows.push(row("NO_CONNECT","nc",{parentId:"U",pinId:"A",pinNumber:"01",x:p.x,y:-p.y}));
        f.alterMarker?.(rows);
    };
    return f;
}
test("only a qualified live pin object can set or clear a no-connect mark",async()=>{
    for(const marked of [true,false]){
        const f=flagFixture({...nc,marked}), prior=await f.plan();
        assert.deepEqual(f.calls,[]);
        assert.equal(prior.drawing_before.pin.no_connect,!marked);
        assert.equal(f.staged,0);
        if(!marked) f.owner={primitiveId:"U",componentType:"part",getAllPins:f.owner.getAllPins};
        assert.equal(f.pins.U[0].setState_NoConnected,undefined);
        const r=await f.apply(prior);
        assert.equal(r.state,"verified");
        assert.equal(r.id,"U");
        assert.equal(f.pins.U[0].noConnected,marked);
        assert.equal(f.staged,1);
        assert.equal(f.pins.U[0].pinNumber,"01");
        assert.deepEqual(f.calls,["pin"]);
    }
});
test("a pin-owned NO_CONNECT attribute requires the exact pin, value and location",async()=>{
    for(const v of [null,{parentId:"U"},{x:3},{y:1},{value:"no"},{locked:true}]){
        const f=flagFixture();
        f.alterMarker=rows=>{
            const marker=rows.find(r=>r.type==="NO_CONNECT");
            if(marker) Object.assign(marker,{type:"ATTR",data:{parentId:"A",
                key:"NO_CONNECT",x:2,y:0,value:"yes",zIndex:7,...v}});
        };
        const r=await f.apply(await f.plan());
        assert.equal(r.state,v?"unknown":"verified");
        assert.deepEqual(f.calls,["pin"]);
    }
});
test("clearing a placed pin retains its native attribute with value no",async()=>{
    for(const drift of ["none","id","value"]){
        const f=flagFixture({...nc,marked:false});
        f.alterSource=rows=>{
            const yes=f.pins.U[0].noConnected;
            rows.push(row("ATTR",!yes && drift==="id"?"other":"nc",{parentId:"A",key:"NO_CONNECT",
                x:2,y:0,value:yes || drift==="value"?"yes":"no",zIndex:7}));
        };
        const r=await f.apply(await f.plan());
        assert.equal(r.state,drift==="none"?"verified":"unknown");
        assert.deepEqual(f.calls,["pin"]);
    }
});
test("a connected, ambiguous, guessed or immutable pin cannot be marked or cleared",async()=>{
    for(const alter of [
        f=>f.pins.U[0].pinNumber="1",
        f=>f.pins.U[0].noConnected=true,
        f=>f.handle.setState_NoConnected=null,
        f=>f.handle.toAsync=null,
        f=>f.owner.getAllPins=async()=>[f.handle,f.handle],
        f=>f.owner.getState_PrimitiveId=()=>"V",
        f=>f.owner.getState_ComponentType=()=>"netflag",
        f=>f.handle.getState_PrimitiveId=()=>"B",
        f=>f.handle.getState_PinNumber=()=>"1",
        f=>f.handle.getState_X=()=>3,
        f=>f.handle.getState_Y=()=>0.5,
        f=>f.handle.getState_NoConnected=()=>true,
        f=>f.pins.U.push({...vertex("D",3,0),pinNumber:"01"}),
        f=>f.pins.V[0].x=2,
        f=>f.wires.push(run("covered",[1,0,8,0])),
        f=>f.wires.push(run("diagonal",[1,-1,5,3])),
        f=>f.extra.push(row("NO_CONNECT","other",{parentId:"V",pinId:"B"}))
    ]){
        const f=flagFixture();
        alter(f);
        assert.equal((await f.inspect()).issue,"pin_flag_conflict",String(alter));
        assert.deepEqual(f.calls,[]);
    }
    const f=flagFixture({...nc,marked:false});
    f.alterMarker=rows=>rows.find(r=>r.type==="NO_CONNECT").data.pinId="another";
    assert.equal((await f.inspect()).issue,"pin_flag_conflict");
});
test("the placed pin remains exact across staging, acknowledgement and independent readback",async()=>{
    for(const stage of [
        h=>({...h,isAsync:()=>false}),
        h=>({...h,isAsync:()=>true,getState_PrimitiveId:()=>"other"}),
        h=>({...h,isAsync:()=>true,getState_PinNumber:()=>"01 "}),
        h=>({...h,isAsync:()=>true,getState_X:()=>99})
    ]){
        const f=flagFixture(), q=await f.plan(true);
        f.handle.toAsync=()=>stage(f.handle);
        assert.equal((await f.apply(q)).state,"unknown");
        assert.deepEqual(f.calls,[]);
    }
    const f=flagFixture(), q=await f.plan(true);
    f.onPin=(pin,marked)=>{
        pin.noConnected=marked;
        return {getState_PrimitiveId:()=>"other"};
    };
    assert.equal((await f.apply(q)).state,"unknown");
    assert.deepEqual(f.calls,["pin"]);
});
test("a synthetic getter flag without its source record or with a renumbered pin never authorizes a save",async()=>{
    for(const fault of [
        f=>f.handle.getState_NoConnected=()=>false,
        f=>f.owner.getAllPins=async()=>[],
        f=>f.alterMarker=rows=>rows.pop(),
        f=>f.alterMarker=rows=>rows.find(r=>r.type==="NO_CONNECT").data.y=1,
        f=>f.pins.U[0].pinNumber="1",
        f=>f.pins.V[0].noConnected=true,
        f=>f.pins.V[0].x--
    ]){
        const f=flagFixture(), p=await f.plan(true);
        f.onPin=(pin,next)=>{pin.noConnected=next;fault(f);return pin;};
        const r=await f.apply(p);
        assert.equal(r.state,"unknown");
        assert.deepEqual(f.calls,["pin"]);
    }
});

const branch={kind:"branch_wire",id:"a",net:"BUSY",points:[[5,0],[5,4],[8,4]],
    pin:{component_id:"W",pin_id:"C"}};
function tap(edit=branch){
    const f=fixture(edit);
    f.devices.push(device("W",9,4));
    f.pins.W=[vertex("C",8,4)];
    return f;
}
test("one guarded tee keeps both original terminals and stops on lost branch evidence",async()=>{
    const f=tap(),p=await f.plan();
    assert.deepEqual(p.drawing_before.tap,[5,0]);
    assert.equal(p.drawing_before.pins.length,2);
    assert.equal((await f.apply(p)).state,"verified");
    assert.deepEqual(f.calls,["a"]);
    const spans=[[2,0,5,0],[5,0,5,4],[5,0,10,0],[5,4,8,4]].sort();
    assert.deepEqual(f.wires[0].line,spans.flat());
    const g=tap();
    g.onWire=w=>{w.line.splice(0,4);return w;};
    assert.equal((await g.apply(await g.plan(true))).state,"unknown");
    assert.deepEqual(g.calls,["a"]);
});
test("multiple tees split the original run in geometric order, with one native write",async()=>{
    const extra={points:[[3,0],[3,-4]],pin:{component_id:"Z",pin_id:"D"}};
    const f=tap({...branch,additional_branches:[extra]});
    f.devices.push(device("Z",3,-5));
    f.pins.Z=[vertex("D",3,-4)];
    const plan=await f.plan(true);
    assert.equal(plan.drawing_before.additional_branches[0].new_contact.component_id,"Z");
    assert.equal((await f.apply(plan)).state,"verified");
    assert.deepEqual(f.calls,["a","save"]);
    assert.deepEqual(f.wires[0].line,[[2,0,3,0],[3,-4,3,0],[3,0,5,0],[5,0,5,4],[5,0,10,0],[5,4,8,4]].sort().flat());
    for(const points of [[[3,0],[3,2],[7,2]],[[5,0],[5,-4]],[[5,2],[9,2]]]){
        const g=tap({...branch,additional_branches:[{...extra,points}]});
        g.devices.push(device("Z",12,-3));
        g.pins.Z=[vertex("D",...points.at(-1))];
        assert.ok((await g.inspect()).issue);
        assert.deepEqual(g.calls,[]);
    }
});
test("tee rejects unverified endpoints, collisions, another page and stale pin evidence",async()=>{
    for(const alter of [
        f=>f.pins.W[0].noConnected=true, f=>f.pins.W[0].x=7,
        f=>f.extra.push(row("ATTR","nc",{parentId:"C",key:"NO_CONNECT",value:"yes",x:8,y:-4})),
        f=>f.pins.W.push(vertex("D",5,2)), f=>f.wires.push(run("b",[3,3,6,3],"OTHER")),
        f=>f.wires.push(run("b",[30,0,31,0],"busy")), f=>f.pages.push({...f.pages[0],uuid:"s2"}),
        f=>f.wires[0].line=[2,0,5,0,5,0,10,0]
    ]){
        const f=tap();alter(f);
        assert.ok((await f.inspect()).issue);
        assert.deepEqual(f.calls,[]);
    }
    const f=tap(),q=await f.plan();
    f.pins.W[0].noConnected=true;
    assert.equal((await f.apply(q)).state,"rejected");
    assert.deepEqual(f.calls,[]);
});
const extension={kind:"extend_wire",id:"a",net:"BUSY",points:[[8,0],[10,0]],
    pin:{component_id:"V",pin_id:"B"}};
function openWire(edit=extension){
    const f=fixture(edit);
    f.wires[0].line=[2,0,8,0];
    return f;
}
test("a declared wire extension can terminate at one exact open pin or stay free after a turn",async()=>{
    const f=openWire(), p=await f.plan();
    assert.deepEqual(p.drawing_before.free_end,[8,0]);
    assert.equal(p.drawing_before.new_contact.pin_id,"B");
    assert.equal((await f.apply(p)).state,"verified");
    assert.deepEqual(f.calls,["a"]);
    assert.deepEqual(f.wires[0].line,[2,0,10,0]);
    const g=openWire({...extension,pin:null,points:[[8,0],[8,6]]});
    const q=await g.plan();
    assert.equal(q.drawing_before.new_contact,null);
    assert.equal((await g.apply(q)).state,"verified");
    assert.deepEqual(g.wires[0].line,[2,0,8,0,8,0,8,6]);
    assert.equal(g.wires[0].net,"BUSY");
});
test("an extension never joins by coincidence, backtracks, taps a middle or accepts a hidden terminal",async()=>{
    for(const edit of [
        {...extension,pin:null},
        {...extension,pin:{component_id:"V",pin_id:"A"}},
        {...extension,points:[[3,0],[10,0]]},
        {...extension,points:[[8,0],[5,0]]},
        {...extension,pin:null,points:[[2,0],[2,6]]},
        {...extension,pin:null,points:[[8,0],[8,4],[4,4],[4,-1]]},
        {...extension,pin:null,points:[[8,0],[13,0]]}
    ]){
        const f=openWire(edit);
        assert.equal((await f.inspect()).issue,"connection_conflict",JSON.stringify(edit));
        assert.deepEqual(f.calls,[]);
    }
    for(const change of [
        f=>f.pins.V[0].noConnected=true,
        f=>f.wires.push(run("b",[9,-1,9,1])),
        f=>f.pins.V.push(vertex("Z",10,0)),
        f=>f.pins.V.push(vertex("Z",9,0)),
        f=>f.wires[0].line.push(4,0,4,5)
    ]){
        const f=openWire();
        change(f);
        assert.equal((await f.inspect()).issue,"connection_conflict",String(change));
        assert.deepEqual(f.calls,[]);
    }
    const f=openWire(), q=await f.plan(true);
    f.onWire=w=>{w.primitiveId="regenerated";return w;};
    assert.equal((await f.apply(q)).state,"unknown");
    assert.deepEqual(f.calls,["a"]);
});

const marker={kind:"move_net_marker",id:"mark",wire_id:"a",net:"BUSY",
    x:20,y:0,rotation:90,mirror:true};
function markerPage(edit=marker,type="netport"){
    const f=fixture(edit);
    f.wires[0].line=[16,0,20,0];
    const port={...device("mark",16),componentType:type,net:"BUSY",symbol:{uuid:"sym"}};
    f.devices.push(port);
    f.extra.push(row("ATTR","net.mark",{key:"NET",parentId:"mark",value:"BUSY"}));
    f.port=port;
    return f;
}
test("turns preserve observed marker type and placement identity on the original isolated net",async()=>{
    for(const type of ["netport","netflag"]){
        const f=markerPage(marker,type), q=await f.plan();
        assert.equal(q.drawing_before.marker.id,"mark");
        assert.equal(q.drawing_before.wire_id,"a");
        assert.equal(q.drawing_before.marker.type,type);
        const r=await f.apply(q);
        assert.equal(r.state,"verified");
        assert.equal(r.confirmed_steps,1);
        assert.deepEqual(f.calls,["mark"]);
        assert.deepEqual([f.port.x,f.port.y,f.port.rotation,f.port.mirror],[20,0,90,true]);
        assert.equal(f.port.net,marker.net);
        assert.deepEqual(f.wires[0].line,[16,0,20,0]);
    }
    const f=markerPage({...marker,x:16,mirror:false});
    assert.equal((await f.apply(await f.plan(true))).state,"verified");
    assert.deepEqual(f.calls,["mark","save"]);
});
test("markers cannot select a different net, hidden owner or occupied endpoint",async()=>{
    for(const edit of [
        {...marker,x:17},{...marker,x:22},{...marker,wire_id:"other"},{...marker,net:"N"},
        {...marker,x:16,rotation:0,mirror:false}
    ]){
        const f=markerPage(edit);
        assert.equal((await f.inspect()).issue,"connection_conflict");
        assert.deepEqual(f.calls,[]);
    }
    for(const alter of [
        f=>f.port.componentType="busport",
        f=>f.port.net="OTHER",
        f=>f.extra.length=0,
        f=>f.wires.push(run("side",[20,0,20,3])),
        f=>f.pins.V[0].x=20,
        f=>f.devices.push({...device("other",20),componentType:"netport"}),
        f=>f.devices.push({...device("other",16),componentType:"netflag"}),
        f=>f.alterSource=rows=>rows.find(r=>r.id==="mark").data.locked=true
    ]){
        const f=markerPage();
        alter(f);
        assert.ok((await f.inspect()).issue,String(alter));
        assert.deepEqual(f.calls,[]);
    }
});
test("a native alias, symbol replacement, changed neighbor or omitted rotation stops the marker edit before save",async()=>{
    for(const fault of [
        f=>f.port.symbol.uuid="different",
        f=>f.port.componentType="netflag",
        f=>f.port.net="OTHER",
        f=>f.port.rotation=0,
        f=>f.wires[0].line=[16,0,19,0],
        f=>f.extra[0].data.value="AUTO",
        f=>f.pins.V[0].noConnected=true
    ]){
        const f=markerPage(), p=await f.plan(true);
        f.onPart=()=>fault(f);
        const result=await f.apply(p);
        assert.equal(result.state,"unknown",String(fault));
        assert.deepEqual(f.calls,["mark"]);
    }
});

const link={kind:"connect_pins",from:{component_id:"U",number:"1",pin_id:"A"},
    to:{component_id:"V",number:"1"},net:"FILTER_OUT"};
function emptyPair(options={}){
    const f=fixture({...link,...options});
    f.wires.length=0;
    return f;
}

test("a stale getter cannot authorize a route to a pin with a contradictory native mark",async()=>{
    const mark={parentId:"A",key:"NO_CONNECT",value:"no",x:2,y:0,pinNumber:"1"};
    for(const fault of [{value:"yes"},{value:null},{x:20},{pinId:"B"},{pinNumber:"01"}]){
        const f=emptyPair();
        f.extra.push(row("ATTR","nc",{...mark,...fault}));
        assert.equal((await f.inspect()).issue,"pin_route_conflict");
        assert.deepEqual(f.calls,[]);
    }
    const f=emptyPair();
    f.extra.push(row("ATTR","nc",mark));
    const plan=await f.plan(true);
    f.onCreate=()=>{mark.value="yes";};
    assert.equal((await f.apply(plan)).state,"unknown");
    assert.deepEqual(f.calls,["create"]);
});

function witnessedMarkerPage(d,type){
    const f=markerPage(d,type);
    if(type==="netflag")powerLabels(f);
    else f.eda.sch_PrimitiveAttribute={getAll:async id=>f.extra.filter(r=>r.data.parentId===id).map(r=>
        ({primitiveId:r.id,parentPrimitiveId:id,key:r.data.key,value:r.data.value}))};
    f.eda.sch_PrimitiveComponent.get=async id=>{
        const m=f.devices.find(r=>r.primitiveId===id);
        if(!m)return null;
        return Object.fromEntries(Object.entries({PrimitiveId:m.primitiveId,ComponentType:m.componentType,
            Net:m.net,X:m.x,Y:m.y,Rotation:m.rotation,Mirror:m.mirror}).map(([field,value])=>["getState_"+field,()=>value]));
    };
    return f;
}
test("tee branches keep a separate witnessed marker and stop on net alias, contact or lost witness",async()=>{
    const make=type=>{
        const f=witnessedMarkerPage({...branch,net:"SIG"},type);
        f.wires[0]=run("a",[2,0,10,0],"SIG");
        f.devices.push(device("W",9,4));f.pins.W=[vertex("C",8,4)];
        return f;
    };
    for(const type of ["netport","netflag"]){
        const f=make(type);
        f.wires.push(run("remote-wire",[16,0,20,0],f.port.net));
        assert.equal((await f.apply(await f.plan(true))).state,"verified");
        assert.deepEqual(f.calls,["a","save"]);
    }
    for(const alter of [
        f=>{f.port.net="sig";f.extra[0].data.value="sig";},
        f=>{f.port.x=7;f.port.y=0;},f=>{f.port.x=5;f.port.y=2;},
        f=>{f.extra.push(row("ATTR","alias",{parentId:"mark",key:"Net Alias",value:"X"}));}
    ]){
        const f=make("netport");alter(f);
        assert.equal((await f.inspect()).issue,"connection_conflict");
        assert.deepEqual(f.calls,[]);
    }
    const f=make("netport"),plan=await f.plan(true);
    f.onWire=w=>{f.eda.sch_PrimitiveAttribute.getAll=async()=>[];return w;};
    assert.equal((await f.apply(plan)).state,"unknown");
    assert.deepEqual(f.calls,["a"]);
});
test("a separately witnessed flag or port permits an independent pin route; conflicts stop both single and group planning",async()=>{
    const d={...link,to:{...link.to,pin_id:"B"}};
    const make=type=>witnessedMarkerPage(d,type);
    const group=new AsyncFunction("eda","req","uuid",["page","source_guard","page_evidence","drawing","connected","connection_plan"].map(load).join("\n"));
    const batch=f=>group(f.eda,{input:{page_id:"sheet",connections:[d],completed_ids:[]}},"project");
    for(const type of ["netport","netflag"]){
        const f=make(type);
        assert.equal((await batch(f)).steps[0].status,"pending");
        const plan=await f.plan();
        assert.equal(plan.drawing_before.wire.net,d.net);assert.deepEqual(f.calls,[]);
        assert.equal((await f.apply(plan)).state,"verified");assert.deepEqual(f.calls,["create"]);
    }
    const floating=make("netflag");floating.wires.length=0;
    assert.equal((await batch(floating)).steps[0].status,"pending");
    for(const change of [
        f=>{f.wires.length=0; f.port.net=d.net.toLowerCase();f.extra[0].data.value=f.port.net;},
        f=>{f.wires.length=0;f.port.x=6;},
        f=>f.wires[0].line=[15,0,20,0],
        f=>f.wires.push(run("another",[16,0,16,5],"BUSY")),
        f=>f.wires.push(run("alias",[40,2,44,2],"busy")),
        f=>f.pins.U.push({...vertex("extra",16,0),pinNumber:"3"}),
        f=>{f.devices.push({...f.port,primitiveId:"other-mark"});
            f.extra.push(row("ATTR","net.other-mark",{key:"NET",parentId:"other-mark",value:f.port.net}));},
        f=>f.extra.push(row("ATTR","unsupported",{key:"Net Alias",parentId:"mark",value:"X"})),
        f=>{const original=f.eda.sch_PrimitiveAttribute.getAll;f.eda.sch_PrimitiveAttribute.getAll=async id=>
            [...await original(id),{primitiveId:"stale",parentPrimitiveId:id,key:"Alias",value:"other"}];},
        f=>{const original=f.eda.sch_PrimitiveComponent.get;f.eda.sch_PrimitiveComponent.get=async id=>
            ({...await original(id),getState_X:()=>-15});}
    ]){
        const f=make("netport");change(f);
        assert.equal((await f.inspect()).issue,"pin_route_conflict",String(change));
        assert.equal((await batch(f)).steps[0].reason,"net_marker_present",String(change));
        assert.deepEqual(f.calls,[]);
    }
    const unrelated=make("netport");
    unrelated.pins.U[0].noConnected=true;
    assert.equal((await batch(unrelated)).steps[0].reason,"pin_or_path_unverified");
});

test("connect_pins projects exact placement-local pins and reads back ordinary wire evidence",async()=>{
    const f=emptyPair(), plan=await f.plan(true);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(plan.drawing_before.wire,{kind:"add_wire",net:link.net,
        points:[[2,0],[10,0]],pins:[{component_id:"U",pin_id:"A"},{component_id:"V",pin_id:"B"}]});
    assert.equal(plan.drawing_before.terminals[0].number,"1");
    assert.equal(plan.drawing_before.terminals[1].no_connect,false);
    const status=await f.apply(plan);
    assert.equal(status.id,"created");
    assert.equal(status.state,"verified");
    assert.deepEqual(f.calls,["create","save"]);
    assert.deepEqual(f.wires[0].line,[2,0,10,0]);
});
test("half-grid measured endpoints and generated elbows are kept exactly in page units",async()=>{
    for(const [options,end,via] of [
        [{},[10.5,-0.5],[]],
        [{first_axis:"x"},[10.5,3.5],[[10.5,-0.5]]],
        [{first_axis:"y"},[10.5,3.5],[[2.5,3.5]]]
    ]){
        const f=emptyPair(options);
        Object.assign(f.pins.U[0],{x:2.5,y:-0.5});
        Object.assign(f.pins.V[0],{x:end[0],y:end[1]});
        const plan=await f.plan(true);
        const points=[[2.5,-0.5],...via,end];
        assert.deepEqual(plan.drawing_before.wire.points,points);
        assert.equal((await f.apply(plan)).state,"verified");
        assert.deepEqual(f.wires[0].line,points.slice(1).flatMap((p,i)=>[...points[i],...p]));
        assert.deepEqual(f.calls,["create","save"]);
    }
    for(const x of [-2147483648.5,2147483647.5,10.25]){
        const f=emptyPair();
        f.pins.V[0].x=x;
        assert.equal((await f.inspect()).issue,"pin_route_conflict");
        assert.deepEqual(f.calls,[]);
    }
    const manual=emptyPair({via:[[5.5,0],[5.5,3]]});
    manual.pins.V[0].y=3;
    assert.equal((await manual.inspect()).issue,"pin_route_conflict");
});
test("half-grid drift in a pin, observed bend or source endpoint cannot authorize a save",async()=>{
    const make=()=>{
        const f=emptyPair({first_axis:"x"});
        Object.assign(f.pins.V[0],{x:10.5,y:3.5});
        return f;
    };
    const stale=make(),old=await stale.plan(true);
    stale.pins.V[0].x=10;
    assert.equal((await stale.apply(old)).state,"rejected");
    assert.deepEqual(stale.calls,[]);
    for(const fault of [
        f=>{f.pins.V[0].x=10; f.wires[0].line=[2,0,10,0,10,0,10,3.5];},
        f=>{f.wires[0].line=[2,0,2,3.5,2,3.5,10.5,3.5];},
        f=>{f.alterSource=rows=>{rows.find(r=>r.id==="created_4").data.endY=-3;};}
    ]){
        const f=make(),p=await f.plan(true);
        f.onCreate=()=>fault(f);
        assert.equal((await f.apply(p)).state,"unknown");
        assert.deepEqual(f.calls,["create"]);
    }
    const f=make(),p=await f.plan(true);
    f.onSave=()=>{f.wires[0].line[7]=3;};
    const result=await f.apply(p);
    assert.equal(result.state,"unknown");
    assert.equal(result.phase,"after_save");
    assert.equal(result.saved,true);
    assert.deepEqual(f.calls,["create","save"]);
});
test("a diagonal pair requires an explicit first leg or an exact sequence of absolute bends",async()=>{
    // A detour can cross an unused straight chord. Only actual segments count.
    const detour=[[2,2],[10,2],[10,0],[5,0],[5,-3]];
    for(const [options,via] of [
        [{first_axis:"x"},[[10,0]]],[{first_axis:"y"},[[2,-3]]],
        [{via:[[6,0],[6,-3]]},[[6,0],[6,-3]]],
        [{via:detour},detour]
    ]){
        const f=emptyPair(options);
        f.pins.V[0].y=-3;
        const p=await f.plan();
        assert.deepEqual(p.drawing_before.wire.points,[[2,0],...via,[10,-3]]);
        assert.equal((await f.apply(p)).state,"verified");
    }
    for(const options of [{},{via:[[6,2]]},{via:[[2,0],[10,0]]},
        {via:[[2,2],[8,2],[8,-4],[5,-4],[5,-3]]}]){
        const f=emptyPair(options);
        f.pins.V[0].y=-3;
        assert.equal((await f.inspect()).issue,"pin_route_conflict");
        assert.deepEqual(f.calls,[]);
    }
});
test("new wire can carry one empty Relevance only on that wire",async()=>{
    for(const [owner,values,accepted] of [["created",["[]"],true],["created",["[]","[]"],false],
        ["created",['["U"]'],false],["U",["[]"],false]]){
        const f=emptyPair(), plan=await f.plan(true);
        f.onCreate=()=>values.forEach((value,i)=>f.extra.push(row("ATTR","rel"+i,
            {parentId:owner,key:"Relevance",value,zIndex:3})));
        const result=await f.apply(plan);
        assert.equal(result.verified,accepted);
        assert.equal(f.calls.includes("save"),accepted);
    }
});
test("connect_pins refuses ambiguous numbers, hidden contacts, aliases and existing nets",async()=>{
    for(const fault of [
        f=>f.pins.U.push(vertex("C",4,9)),
        f=>f.pins.U[0].pinNumber="01",
        f=>f.pins.V[0].noConnected=true,
        f=>f.pins.V[0].x=10.25,
        f=>f.pins.U[0].primitiveId="other",
        f=>f.pins.U.push({...vertex("C",2,0),pinNumber:"3"}),
        f=>f.pins.V.push({...vertex("C",5,0),pinNumber:"3"}),
        f=>f.wires.push(run("elsewhere",[20,3,25,3],"filter_out")),
        f=>f.wires.push(run("cross",[5,-2,5,2],"OTHER")),
        f=>f.extra.push(row("ATTR","other",{parentId:"U",key:"NET",value:link.net})),
        f=>f.extra.push(row("NO_CONNECT","flag",{parentId:"U",pinId:"A"})),
        f=>f.pages.push({uuid:"other",parentSchematicUuid:"schematic"})
    ]){
        const f=emptyPair();
        fault(f);
        assert.ok((await f.inspect()).issue,String(fault));
        assert.deepEqual(f.calls,[]);
    }
    const aligned=emptyPair({first_axis:"x"});
    assert.equal((await aligned.inspect()).issue,"pin_route_conflict");
    const occupied=fixture(link);
    assert.equal((await occupied.inspect()).issue,"wire_conflict");
});
test("route proof is required at dispatch and after the native acknowledgement",async()=>{
    for(const fault of [
        (f,p)=>p.drawing_before.wire.points[0][0]++,
        (f,p)=>p.drawing_before.terminals[0].number="99",
        f=>f.pins.U[0].x=3,
        f=>f.pins.V[0].primitiveId="different"
    ]){
        const f=emptyPair(), p=await f.plan(true);
        fault(f,p);
        assert.notEqual((await f.apply(p)).state,"verified");
        assert.deepEqual(f.calls,[]);
    }
    for(const fault of [
        f=>f.pins.U[0].pinNumber="2",
        f=>f.pins.V[0].noConnected=true,
        f=>f.wires[0].net="OTHER",
        f=>f.wires[0].line=[2,0,9,0],
        f=>f.wires.push(run("extra",[12,-2,12,1],"FILTER_OUT")),
        f=>f.extra.push(row("TEXT","unrelated",{value:"drift"}))
    ]){
        const f=emptyPair(), p=await f.plan(true);
        f.onCreate=()=>fault(f);
        assert.equal((await f.apply(p)).state,"unknown",String(fault));
        assert.deepEqual(f.calls,["create"]);
    }
});

const labeledNet={...rename,marker_ids:["mark"]};
function labelNet(edit=labeledNet,type="netport"){
    const f=markerPage(edit,type);
    f.wires[1].line=[30,2,35,2];
    const p=f.port;
    const target={
        getState_PrimitiveId:()=>p.primitiveId,
        getState_ComponentType:()=>p.componentType,
        getState_Net:()=>p.net,
        getState_X:()=>p.x,
        getState_Y:()=>p.y,
        getState_Rotation:()=>p.rotation,
        getState_Mirror:()=>p.mirror,
        toAsync(){
            return {...this,setState_Net(net){this.next=net;return this;}};
        },
        setState_Net(){ throw Error("synchronous mutation"); },
        async done(){
            f.calls.push("mark");
            p.net=this.next;
            f.extra[0].data.value=this.next;
            if(f.afterNet) return f.afterNet(this);
            return this;
        }
    };
    f.nativeMarker=target;
    f.eda.sch_PrimitiveComponent.get=async id=>id==="mark"?target:null;
    return f;
}
test("an undeclared neighbor port on a selected wire is an electrical conflict despite a different net",async()=>{
    const f=markerPage(rename);
    f.wires[1].line=[30,2,35,2];
    f.port.net=f.extra[0].data.value="NEIGHBOR";
    assert.equal((await f.inspect()).issue,"net_scope");
    assert.deepEqual(f.calls,[]);
});
test("an unrelated witnessed port does not block a complete wire-only rename",async()=>{
    const f=markerPage(rename);
    f.wires[1].line=[30,2,35,2];
    f.port.x=40;
    f.port.net=f.extra[0].data.value="NEIGHBOR";
    f.wires.push(run("neighbor",[40,0,44,0],"NEIGHBOR"));
    const p=await f.plan(true);
    assert.deepEqual(p.drawing_before.markers,[]);
    assert.equal((await f.apply(p)).state,"verified");
    assert.deepEqual(f.calls,["a","b","save"]);
    assert.equal(f.port.net,"NEIGHBOR");
});
test("a declared, uniquely bound witnessed marker follows the wire steps before one save",async()=>{
    for(const type of ["netport","netflag"]){
        const f=labelNet(labeledNet,type), p=await f.plan(true);
        assert.deepEqual(f.calls,[]);
        assert.equal(p.drawing_before.markers[0].id,"mark");
        assert.equal(p.drawing_before.markers[0].wire_id,"a");
        const result=await f.apply(p);
        assert.equal(result.state,"verified");
        assert.equal(result.confirmed_steps,3);
        assert.equal(result.planned_steps,3);
        assert.deepEqual(f.calls,["a","b","mark","save"]);
        assert.equal(f.port.net,rename.new_net);
        assert.equal(f.extra[0].data.value,rename.new_net);
    }
});
test("a marker cannot be omitted, selected by alias, reused or renamed through an unsupported patch",async()=>{
    for(const ids of [[],["other"],["mark","other"]]){
        const f=labelNet({...rename,marker_ids:ids});
        assert.ok((await f.inspect()).issue);
        assert.deepEqual(f.calls,[]);
    }
    for(const alter of [
        f=>f.port.net=f.extra[0].data.value="busy",
        f=>f.port.net=f.extra[0].data.value="ready",

        f=>f.port.x=17,
        f=>f.port.x=26,
        f=>f.port.componentType="custom",
        f=>f.extra[0].data.locked=true,
        f=>f.extra.push(row("ATTR","dup",{...f.extra[0].data})),
        f=>f.pins.V[0].x=16,
        f=>delete f.nativeMarker.setState_Net,
        f=>f.nativeMarker.getState_PrimitiveId=()=>"wrong",
        f=>f.nativeMarker.getState_Net=()=>"other",
        f=>f.eda.sch_PrimitiveComponent.get=async()=>undefined
    ]){
        const f=labelNet();
        alter(f);
        assert.ok((await f.inspect()).issue,String(alter));
        assert.deepEqual(f.calls,[]);
    }
});
test("native net propagation and acknowledged setter drift stop the remaining writes",async()=>{
    const f=labelNet(), plan=await f.plan(true);
    f.onWire=w=>{f.port.net=f.extra[0].data.value=rename.new_net;return w;};
    const first=await f.apply(plan);
    assert.equal(first.state,"unknown");
    assert.equal(first.confirmed_steps,0);
    assert.deepEqual(f.calls,["a"]);
    for(const drift of [
        ()=>undefined,
        (g,p)=>{g.port.net="alias";return p;},
        (g,p)=>{g.port.symbol.uuid="other";return p;},
        (g,p)=>{g.wires[1].net="drift";return p;},
        (g,p)=>{g.extra[0].data.keyVisible=true;return p;}
    ]){
        const g=labelNet(), q=await g.plan(true);
        g.afterNet=p=>drift(g,p);
        const r=await g.apply(q);
        assert.equal(r.state,"unknown",String(drift));
        assert.equal(r.confirmed_steps,2);
        assert.deepEqual(g.calls,["a","b","mark"]);
    }
});

function reflected(target=true){
    const f=fixture({...move,rotation:180,mirror:target,
        wires:[{id:"a",net:move.wires[0].net,points:[[2,4],[10,4],[10,0]]}]});
    // With no mirror at 0° a positive local X projects right. With a mirror
    // at 180° it also projects right, after the document transform is applied.
    const part=f.devices[0], ref=uuid=>({uuid,libraryUuid:"system"});
    part.component=ref("device");
    part.symbol=ref("sym");
    f.local=[{pinNumber:"1",x:2,y:0}];
    f.eda.sch_PrimitiveComponent.get=async()=>part;
    f.eda.lib_LibrariesList={getSystemLibraryUuid:async()=>"system"};
    f.eda.lib_Device={get:async()=>({...ref("device"),association:{symbol:ref("sym")}})};
    f.eda.lib_Symbol={getGeometry:async()=>({pins:f.local})};
    f.onPart=()=>Object.assign(f.pins.U[0],{x:2,y:4});
    return f;
}
test("an absolute mirror change needs independently reconciled local geometry for every placed pin",async()=>{
    const f=reflected(), plan=await f.plan();
    assert.deepEqual(f.calls,[]);
    assert.equal(plan.drawing_before.target_mirror,true);
    assert.deepEqual(plan.drawing_before.mirror_evidence.pins[0].local,[2,0]);
    assert.deepEqual(plan.drawing_before.mirror_evidence.pins[0].expected,[2,4]);
    assert.equal((await f.apply(plan)).state,"verified");
    assert.equal(f.devices[0].mirror,true);
    assert.deepEqual(f.calls,["U","a"]);
    for(const mismatch of [
        v=>v.local[0].x++,
        v=>v.local[0].pinNumber="01",
        v=>v.local.push({...v.local[0]}),
        v=>v.devices[0].symbol.libraryUuid="local",
        v=>v.devices[0].subPartName="B",
        v=>delete v.eda.lib_Symbol
    ]){
        const g=reflected();
        mismatch(g);
        assert.ok((await g.inspect()).issue,String(mismatch));
        assert.deepEqual(g.calls,[]);
    }
});
test("stale geometry blocks dispatch, and a missing mirror or changed pin blocks the wire step",async()=>{
    const f=reflected(), p=await f.plan(true);
    f.local[0].x=3;
    assert.equal((await f.apply(p)).state,"rejected");
    assert.deepEqual(f.calls,[]);
    for(const drift of [g=>g.devices[0].mirror=false,g=>g.pins.U[0].x=-2]){
        const g=reflected(), q=await g.plan(true), moved=g.onPart;
        g.onPart=()=>{moved();drift(g);};
        const r=await g.apply(q);
        assert.equal(r.state,"unknown");
        assert.equal(r.confirmed_steps,0);
        assert.deepEqual(g.calls,["U"]);
    }
});

test("mirror checks explicit geometry identity and requires multi-unit evidence even for identical pins",async()=>{
    const sample=(names,placed,reported,extra={})=>{
        const f=reflected(), device=f.eda.lib_Device.get;
        f.devices[0].subPartName=placed;
        f.eda.lib_Device.get=async()=>({...await device(),subPartNames:names});
        f.eda.lib_Symbol.getGeometry=async()=>({uuid:"sym",subPartName:reported,pins:f.local,...extra});
        return f;
    };
    for(const f of [sample(["A"],"A",null),sample(["A"],null,"A"),sample(["A","B"],"B","B")]){
        const plan=await f.plan();
        assert.equal((await f.apply(plan)).state,"verified");
    }
    for(const f of [sample(["A"],"A","B"),sample(["A","B"],"A","B"),sample(["A","B"],"B",null),
        sample(["A","A"],"A","A"),sample(["A","B"],null,"A"),
        sample([],null,null,{uuid:"different"}),sample([],null,null,{libraryUuid:"other"})]){
        assert.ok((await f.inspect()).issue);
        assert.deepEqual(f.calls,[]);
    }
    const f=sample(["A","B"],"A","A"), plan=await f.plan(true);
    f.eda.lib_Symbol.getGeometry=async()=>({uuid:"sym",subPartName:"B",pins:f.local});
    assert.equal((await f.apply(plan)).state,"rejected");
    assert.deepEqual(f.calls,[]);
});

function powerLabels(f){
    const id=f.port.primitiveId, val=f.port.net;
    f.extra.splice(0,1,
        row("ATTR","global.mark",{key:"Global Net Name",parentId:id,value:val,valueVisible:false}),
        row("ATTR","name.mark",{key:"Name",parentId:id,value:val,valueVisible:true}));
    f.eda.sch_PrimitiveAttribute={getAll:async owner=>f.extra
        .filter(r=>r.type==="ATTR" && r.data.parentId===owner)
        .map(r=>({primitiveId:r.id,parentPrimitiveId:r.data.parentId,
            key:r.data.key,value:r.data.value,valueVisible:r.data.valueVisible}))};
    return f;
}
function flaggedNet(){
    const f=powerLabels(labelNet(labeledNet,"netflag"));
    f.wires[0].line=[20,6,20,0,20,6,16,6,16,0,16,6];
    f.afterNet=handle=>{
        f.extra[1].data.value=f.port.net;
        return handle;
    };
    return f;
}
test("an explicit netflag may rename only when both visible and hidden names agree before and after",async()=>{
    const f=flaggedNet(), preview=await f.plan(true);
    assert.equal(preview.drawing_before.markers[0].wire_id,"a");
    assert.deepEqual(preview.drawing_before.markers[0].labels,[
        {id:"global.mark",key:"Global Net Name",value_visible:false},
        {id:"name.mark",key:"Name",value_visible:true}
    ]);
    assert.equal((await f.apply(preview)).state,"verified");
    assert.deepEqual(f.calls,["a","b","mark","save"]);
    assert.deepEqual(f.extra.map(r=>r.data.value),[rename.new_net,rename.new_net]);
    for(const bad of [
        g=>g.extra.pop(),
        g=>g.extra[0].data.value="unobserved",
        g=>g.extra[1].data.value=rename.new_net,
        g=>g.extra[1].data.value=" "+rename.net,
        g=>g.extra.push(row("ATTR","alias",{...g.extra[0].data})),
        g=>g.extra.push(row("ATTR","legacy",{...g.extra[0].data,key:"NET"})),
        g=>g.extra.push(row("ATTR","alias.variant",{...g.extra[0].data,key:"Net Alias",value:"foreign"})),
        g=>g.extra[0].data.locked=true,
        g=>g.eda.sch_PrimitiveAttribute.getAll=async()=>[],
        g=>g.wires[0].line.push(20,6,25,6),
        g=>g.wires[0].line.push(18,6,18,10)
    ]){
        const g=flaggedNet();
        bad(g);
        assert.ok((await g.inspect()).issue,String(bad));
        assert.deepEqual(g.calls,[]);
    }
    const drift=flaggedNet(), p=await drift.plan(true);
    drift.afterNet=handle=>handle;
    const r=await drift.apply(p);
    assert.equal(r.state,"unknown");
    assert.equal(r.confirmed_steps,2);
    assert.deepEqual(drift.calls,["a","b","mark"]);
});

const newEnd={...extension,points:[[20,6],[24,6],[24,8]],pin:null};
function dogLeg(edit=newEnd){
    const f=powerLabels(markerPage(edit,"netflag"));
    f.wires[0].line=[20,6,18,6,18,0,16,0,18,6,18,0];
    return f;
}
test("extend a reversed unordered chain from either free end, merging only adjacent collinear runs",async()=>{
    const f=dogLeg(), p=await f.plan(true);
    const path=[[16,0],[18,0],[18,6],[24,6],[24,8]];
    assert.deepEqual(p.drawing_before.expected_points,path);
    assert.equal(p.drawing_before.markers[0].id,"mark");
    let dispatched;
    f.onWire=w=>{
        dispatched=[...w.line];
        // Old and new observations can have a different order and split a
        // straight section. Geometry and the locked opposite endpoint stay fixed.
        w.line=[24,8,24,6,21,6,24,6,18,6,21,6,18,6,18,0,16,0,18,0];
        return w;
    };
    assert.equal((await f.apply(p)).state,"verified");
    assert.deepEqual(dispatched,[16,0,18,0,18,0,18,6,18,6,24,6,24,6,24,8]);
    assert.deepEqual(f.calls,["a","save"]);
    const g=dogLeg({...newEnd,points:[[16,0],[14,0]]});
    g.port.x=20;
    g.port.y=6;
    const v=await g.plan();
    assert.deepEqual(v.drawing_before.expected_points,[[20,6],[18,6],[18,0],[14,0]]);
    assert.equal((await g.apply(v)).state,"verified");
    assert.deepEqual(g.wires[0].line,[20,6,18,6,18,6,18,0,18,0,14,0]);
});
test("a fixed flag may survive a reroute or a wired part move when the opposite end stays fixed",async()=>{
    const f=dogLeg({...reroute,points:[[16,0],[16,6],[20,6]]}), p=await f.plan();
    assert.equal(p.drawing_before.markers[0].net,reroute.net);
    assert.equal((await f.apply(p)).state,"verified");
    const g=dogLeg({...move,wires:[{...move.wires[0],points:[[0,6],[16,6],[16,0]]}]});
    g.wires[0].line=[16,2,16,0,12,2,16,2,2,0,2,2,12,2,2,2];
    const q=await g.plan(true);
    assert.equal(q.drawing_before.routes[0].markers[0].id,"mark");
    assert.deepEqual(q.drawing_before.routes[0].fixed_end,[16,0]);
    assert.equal((await g.apply(q)).state,"verified");
    assert.deepEqual(g.calls,["U","a","save"]);
    assert.deepEqual([g.port.x,g.port.y,g.port.net],[16,0,move.wires[0].net]);
});
test("a wire edit never releases a flag or guesses across an ambiguous path",async()=>{
    for(const alter of [
        f=>f.port.x=18,
        f=>f.port.net="OTHER",
        f=>f.extra[0].data.value="OTHER",
        f=>Object.assign(f.port,{x:20,y:6}),
        f=>f.pins.V[0].x=16,
        f=>f.wires[0].line.push(18,6,22,6),
        f=>f.wires[0].line.push(16,0,14,0),
        f=>f.wires[0].line.push(28,1,28,8),
        f=>f.wires[0].line.push(18,6,18,0),
        f=>f.wires.push(run("neighbor",[22,4,22,10])),
        f=>f.devices.push({...device("other",16),componentType:"netflag"})
    ]){
        const f=dogLeg();
        alter(f);
        assert.ok((await f.inspect()).issue,String(alter));
        assert.deepEqual(f.calls,[]);
    }
    for(const fault of [
        f=>f.port.x++,
        f=>f.extra[0].data.value="drift",
        f=>f.wires[0].line=[16,0,17,0,17,0,17,6,17,6,24,6,24,6,24,8]
    ]){
        const f=dogLeg(), plan=await f.plan(true);
        f.onWire=w=>{fault(f);return w;};
        assert.equal((await f.apply(plan)).state,"unknown",String(fault));
        assert.deepEqual(f.calls,["a"]);
    }
});

function repeatedLabels(f,owner="a",visible=false,count=4){
    for(let i=0;i<count;i++)
        f.extra.push(row("ATTR","empty."+i,{parentId:owner,key:"NET",value:"",
            valueVisible:true,x:4+i,y:-3,rotation:0}));
    f.alterSource=rows=>{
        const attr=rows.find(p=>p.id==="net."+owner);
        attr.data.valueVisible=visible;
    };
    return f;
}
test("one hidden or visible NET value wins regardless of where the empty placeholders occur",async()=>{
    for(const [visible,count] of [[false,4],[true,2],[false,1]]){
        const f=repeatedLabels(fixture(rename),"a",visible,count);
        f.wires[0].line=[2,0,2,2,2,2,10,2,10,2,10,0];
        const snapshot=f.extra.map(r=>JSON.stringify(r));
        const place=f.alterSource;
        f.alterSource=rows=>{
            place(rows);
            const i=rows.findIndex(r=>r.id==="empty.0");
            rows.unshift(rows.splice(i,1)[0]);
        };
        const p=await f.plan(true);
        assert.deepEqual(p.drawing_before.wires[0].net_label,
            {id:"net.a",value_visible:visible,empty_siblings:count});
        assert.equal((await f.apply(p)).state,"verified");
        assert.deepEqual(f.extra.map(r=>JSON.stringify(r)),snapshot);
        assert.deepEqual(f.calls,["a","b","save"]);
    }
});
test("ambiguous active labels block a target and unknown aliases block a rename or new net",async()=>{
    for(const fault of [
        f=>f.extra[0].data.value="other",
        f=>f.extra[0].data.value=rename.net,
        f=>f.extra[0].data.value=null,
        f=>f.extra[0].data.value=" ",
        f=>f.extra[0].data.key="Global Net Name",
        f=>f.extra[0].data.key="NetName",
        f=>f.extra[0].data.key="Name",
        f=>f.wires[0].getState_Net=()=>"different"
    ]){
        const f=repeatedLabels(fixture(rename));
        fault(f);
        assert.ok((await f.inspect()).issue,String(fault));
        assert.deepEqual(f.calls,[]);
    }
    const g=repeatedLabels(dogLeg());
    g.extra.at(-1).data.value=g.wires[0].net;
    assert.ok((await g.inspect()).issue);
    const f=repeatedLabels(fixture(rename),"b",false,1);
    f.wires[1].net="elsewhere";
    f.extra[0].data.value=rename.new_net;
    assert.ok((await f.inspect()).issue);
});
test("a getter acknowledgement cannot excuse edits to empty NET owners, geometry or display flags",async()=>{
    for(const mutate of [
        f=>f.extra[0].data.value=rename.new_net,
        f=>f.extra[1].data.parentId="b",
        f=>f.extra[1].data.x++,
        f=>f.extra[0].data.valueVisible=false,
        f=>f.extra.pop(),
        f=>f.extra[0].id="regenerated"
    ]){
        const f=repeatedLabels(fixture(rename)), p=await f.plan(true);
        f.onWire=w=>{mutate(f);return w;};
        assert.equal((await f.apply(p)).state,"unknown",String(mutate));
        assert.deepEqual(f.calls,["a"]);
    }
    const g=repeatedLabels(dogLeg()), q=await g.plan(true);
    g.onWire=w=>{g.extra[1].data.y--;return w;};
    assert.equal((await g.apply(q)).state,"unknown");
    assert.deepEqual(g.calls,["a"]);
});
test("a flat seven-span placement can have reversed edges and a different source ordering",async()=>{
    const f=repeatedLabels(fixture(reroute),"a",true,2);
    const old=[[2,0],[2,2],[4,2],[4,5],[7,5],[7,3],[10,3],[10,0]];
    f.wires[0].line=[7,3,10,3,2,2,2,0,4,5,7,5,10,0,10,3,2,2,4,2,7,3,7,5,4,2,4,5];
    let path=old;
    f.alterSource=rows=>{
        rows.find(r=>r.id==="a").data.dots=[path.flatMap(([x,y])=>[x,-y])];
        for(let i=rows.length-1;i>=0;i--) if(rows[i].type==="LINE") rows.splice(i,1);
    };
    f.onWire=w=>{path=reroute.points;return w;};
    const preview=await f.plan();
    assert.equal(preview.drawing_before.segments.length,7);
    assert.equal(preview.drawing_before.net_label.empty_siblings,2);
    assert.equal((await f.apply(preview)).state,"verified");
    assert.deepEqual(f.calls,["a"]);
});

const flagEdit={kind:"add_net_flag",wire_id:"a",net:"BUSY",identification:"Power",x:16,y:4};
const clearFlag={kind:"remove_net_flag",id:"power",wire_id:"a",net:"BUSY"};
const flagNames={Power:"Power-5V",Ground:"Ground-GND",AnalogGround:"Ground-AGND",ProtectGround:"Ground-PGND"};
function powerFlagFixture(edit=flagEdit){
    const f=fixture(edit);
    const api=f.eda.sch_PrimitiveComponent;
    f.wires[0].line=[16,4,20,4];
    f.extra.push(row("ATTR","reference",{parentId:"a",key:"Relevance",value:"[]",zIndex:12}));
    const changeOrder=delta=>{
        f.extra[0].data.zIndex+=delta;
        f.z+=delta;
    };
    f.z=10;
    f.alterSource=rows=>{
        rows.find(r=>r.id==="net.a").data.zIndex=f.z;
        f.mutate?.(rows);
    };
    const attach=(type,net,x,y,angle,mirror)=>{
        const symbol={uuid:"sym",name:flagNames[type]}, component={uuid:"dev",name:flagNames[type]};
        const m={...device("power",x,y),componentType:"netflag",net,name:net,
            rotation:(360-angle)%360,mirror,symbol,component,subPartName:"local-unit"};
        f.flag=m;
        f.devices.push(m);
        const attrs={Symbol:"sym",Device:"dev",Relevance:"[]",Name:net,
            "Global Net Name":net,Description:null,"3D Model":null,
            "3D Model Title":null,"3D Model Transform":null};
        for(const [key,value] of Object.entries(attrs))
            f.extra.push(row("ATTR","flag."+key,{key,value,parentId:m.primitiveId,valueVisible:key==="Name"}));
        changeOrder(-1);
        return m;
    };
    if(edit.kind==="remove_net_flag") attach("Ground","BUSY",16,4,0,false);
    api.createNetFlag=async(...args)=>{
        f.calls.push(args);
        attach(...args);
        f.afterFlag?.();
        return f.flag;
    };
    api.delete=async id=>{
        f.calls.push(["delete",id]);
        f.devices.splice(f.devices.indexOf(f.flag),1);
        f.extra.splice(1);
        changeOrder(1);
        f.afterDelete?.();
        return true;
    };
    api.get=async id=>{
        const m=f.devices.find(p=>p.primitiveId===id);
        if(!m) return undefined;
        const handle={};
        for(const key of ["PrimitiveId","ComponentType","X","Y","Net","Name","Rotation",
            "Mirror","Symbol","Component","SubPartName"])
            handle["getState_"+key]=()=>m[key[0].toLowerCase()+key.slice(1)];
        return handle;
    };
    f.eda.sch_PrimitiveAttribute={getAll:async id=>f.extra.filter(r=>r.data.parentId===id)
        .map(r=>({primitiveId:r.id,parentPrimitiveId:id,key:r.data.key,value:r.data.value??""}))};
    return f;
}

test("the four flag requests use inverse create angles and verify both native symbol names",async()=>{
    for(const [i,identification] of Object.keys(flagNames).entries()){
        const edit={...flagEdit,identification,rotation:i*90,mirror:i%2===1};
        const f=powerFlagFixture(edit), q=await f.plan(true);
        assert.deepEqual(q.drawing_before.endpoint,[16,4]);
        assert.equal(q.drawing_before.identification,identification);
        assert.equal((await f.apply(q)).state,"verified");
        assert.deepEqual(f.calls,[[identification,"BUSY",16,4,[0,270,180,90][i],edit.mirror],"save"]);
    }
    const f=powerFlagFixture(), q=await f.plan();
    assert.equal((await f.apply(q)).state,"verified");
    assert.deepEqual(f.calls,[["Power","BUSY",16,4,0,false]]);
});

test("flag binding requires the declared named, isolated free endpoint",async()=>{
    for(const change of [
        f=>f.wires[0].line=[15,4,20,4],
        f=>f.wires[0].net="different",
        f=>f.wires.push(run("cross",[18,3,18,5])),
        f=>f.pins.U[0]=vertex("A",16,4),
        f=>f.devices.push({...device("port",16,4),componentType:"netport",net:"BUSY"}),
        f=>f.pages.push({...f.pages[0],uuid:"two"}),
        f=>f.extra[0].data.locked=true,
        f=>f.mutate=rows=>{rows.find(r=>r.id==="net.a").data.value="other";}
    ]){
        const f=powerFlagFixture();
        change(f);
        assert.ok((await f.inspect()).issue);
        assert.deepEqual(f.calls,[]);
    }
});

test("an unexpected symbol, neighboring mutation, alias or unilateral z-index change prevents saving",async()=>{
    for(const drift of [
        f=>f.flag.component.name="Ground-GND",
        f=>f.flag.symbol.name="custom",
        f=>f.flag.rotation=90,
        f=>f.flag.mirror=true,
        f=>f.wires[0].net="changed",
        f=>f.pins.U[0].pinNumber="other",
        f=>f.z--,
        f=>{f.z+=2;f.extra[0].data.zIndex+=2;},
        f=>f.extra[0].data.key="alias",
        f=>f.extra[0].data.value="foreign",
        f=>f.extra[2].data.value="wrong device",
        f=>f.extra.push(row("TEXT","extra",{value:"unrelated"})),
        f=>f.extra.push(row("ATTR","alias",{parentId:"power",key:"NET",value:"BUSY"}))
    ]){
        const f=powerFlagFixture(), q=await f.plan(true);
        f.afterFlag=()=>drift(f);
        assert.equal((await f.apply(q)).state,"unknown");
        assert.equal(f.calls.length,1);
    }
});

test("flag cleanup requires a witnessed native owner and exactly its own nine attributes",async()=>{
    const f=powerFlagFixture(clearFlag), q=await f.plan(true);
    assert.equal(q.drawing_before.marker.id,"power");
    assert.equal(q.drawing_before.identification,"Ground");
    assert.equal((await f.apply(q)).state,"verified");
    assert.deepEqual(f.calls,[["delete","power"],"save"]);
    for(const change of [
        g=>g.flag.componentType="netport",
        g=>g.flag.component.name="Power-5V",
        g=>g.flag.subPartName="foreign",
        g=>g.extra.pop(),
        g=>g.extra[2].data.locked=true,
        g=>g.extra[1].data.value="other-symbol",
        g=>g.extra.find(a=>a.data.key==="Description").data.value="",
        g=>g.eda.sch_PrimitiveAttribute.getAll=async()=>[],
        g=>{const list=g.eda.sch_PrimitiveAttribute;const rows=list.getAll;
            list.getAll=async id=>(await rows(id)).map(a=>({...a,parentPrimitiveId:"foreign"}));},
        g=>g.extra.push(row("ATTR","custom",{parentId:"power",key:"private",value:"preserve"}))
    ]){
        const g=powerFlagFixture(clearFlag);
        change(g);
        assert.ok((await g.inspect()).issue);
        assert.deepEqual(g.calls,[]);
    }
});

test("delete acknowledgment cannot hide an orphan, another edit or a stale native result",async()=>{
    for(const drift of [
        f=>f.extra.push(row("ATTR","orphan",{parentId:"power",key:"Name",value:"BUSY"})),
        f=>f.wires.length=0,
        f=>f.eda.sch_PrimitiveAttribute.getAll=async()=>[{primitiveId:"stale"}],
        f=>f.eda.sch_PrimitiveComponent.get=async()=>f.flag
    ]){
        const f=powerFlagFixture(clearFlag), q=await f.plan(true);
        f.afterDelete=()=>drift(f);
        assert.equal((await f.apply(q)).state,"unknown");
        assert.deepEqual(f.calls,[["delete","power"]]);
    }
    const g=powerFlagFixture(), q=await g.plan(true);
    g.onSave=()=>{g.flag.component.name="drift";};
    const receipt=await g.apply(q);
    assert.equal(receipt.phase,"after_save");
    assert.ok(receipt.state==="unknown" && receipt.saved);
});
