const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const load=file=>readFileSync(join(__dirname,"../editor",file+".js"),"utf8");
const body=[...["page","source_guard","page_evidence","drawing"].map(load),
    "const modulePartChecks=eda=>{",load("components"),"return {inspectPart,verifyPart};};",load("assemble")].join("\n");
const run=new (async()=>{}).constructor("eda","req","uuid",body);

function fixture(count=2){
    const current={uuid:"page",parentProjectUuid:"project",tabId:"tab",documentType:1};
    const ref={uuid:"catalog",libraryUuid:"system"};
    const device={...ref,name:"demo",subPartNames:["A","B"],
        property:{supplierId:"C123",manufacturer:"example",manufacturerId:"R1"},
        association:{symbol:{...ref,uuid:"symbol"},footprint:{...ref,uuid:"footprint"}}};
    const parts=["L","R"].map((alias,i)=>({
        alias,id:i<count?"p"+i:null,
        change:{kind:"add_part",device_id:ref.uuid,expected_part:"C123",sub_part:"A",
            x:10+i*30,y:20+i*10,rotation:90,mirror:false}
    }));
    const rows=parts.slice(0,count).map(({change,id})=>({
        primitiveId:id,componentType:"part",component:{...ref,uuid:"local",name:"demo"},
        subPartName:"A",supplierId:"C123",designator:"R"+(Number(id.slice(1))+1),uniqueId:"u-"+id,
        symbol:{uuid:"page-symbol",name:"resistor"},footprint:{uuid:"page-footprint",name:"0603"},
        manufacturer:"example",manufacturerId:"R1",x:change.x,y:change.y,rotation:90,mirror:false
    }));
    // Pin primitive IDs may be local to each component.
    const pins=new Map(["p0","p1"].map((id,i)=>[id,[
        {pinNumber:"1",primitiveId:"a",x:10+i*30,y:20+i*10,noConnected:false},
        {pinNumber:"2",primitiveId:"b",x:10+i*30,y:15+i*20,noConnected:false}
    ]]));
    const wire={id:null,net:"N",from:{alias:"L",pin_number:"1"},to:{alias:"R",pin_number:"1"},via:[[40,20]]};
    const input={page_id:"page",parts,wires:[wire]};
    const wires=[];
    let reads=0;
    const cfg={};
    const snapshot=()=>{
        const raw=[];
        const record=(type,id,data)=>raw.push(JSON.stringify({type,id,ticket:raw.length+1})+"||"+JSON.stringify(data)+"|");
        record("CANVAS","canvas",{originX:0,originY:0});
        for(const r of cfg.sourceParts??rows) record("COMPONENT",r.primitiveId,
            {x:r.x,y:-r.y,rotation:r.rotation,isMirror:r.mirror,partId:"unit"});
        for(let i=0;i<count;i++){
            const id="p"+i;
            const attrs=cfg.attrs?.[id]??[["Device","local"],["Symbol","page-symbol"],
                ["Unique ID","u-"+id],["Designator","R"+(i+1)],["Footprint",""]];
            for(const [n,[key,value]] of attrs.entries())
                record("ATTR",id+"-a"+n,{parentId:id,key,value});
        }
        for(const w of cfg.sourceWires??wires) {
            record("WIRE",w.primitiveId,{zIndex:1});
            for(let i=0;i<w.line.length;i+=4) {
                const [startX,startY,endX,endY]=w.line.slice(i,i+4);
                record("LINE",w.primitiveId+"l"+i,{lineGroup:w.primitiveId,startX,startY:-startY,endX,endY:-endY});
            }
            record("ATTR",w.primitiveId+"n",{parentId:w.primitiveId,key:"NET",value:w.net});
        }
        if(reads && cfg.changed) record("TEXT","extra",{x:100,y:100,value:"changed"});
        return raw.join("\n");
    };
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>current},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"page",name:"sheet",parentSchematicUuid:"sch"})},
        sys_FileManager:{getDocumentSource:async()=>{
            const value=snapshot();
            const head={uuid:"page",docType:"SCH_PAGE",updateTime:++reads};
            if(reads===2 && cfg.switchTab) current.tabId="elsewhere";
            return '{"type":"DOCHEAD"}||'+JSON.stringify(head)+"|\n"+value;
        }},
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>device},
        lib_Symbol:{get:async()=>({name:"resistor"}),getGeometry:async()=>({
            uuid:"symbol",subPartName:"A",pins:[{pinNumber:"1"},{pinNumber:"2"}]})},
        lib_Footprint:{get:async()=>({name:"0603"})},
        sch_PrimitiveComponent:{getAll:async()=>rows,getAllPinsByPrimitiveId:async id=>pins.get(id)},
        sch_PrimitiveWire:{getAll:async()=>wires}
    };
    return {parts,rows,device,pins,wires,wire,input,cfg,eda,current,go:()=>run(eda,{input},"project")};
}

test("empty and partial prefixes propose one device, and an omitted binding cannot duplicate it",async()=>{
    for(const count of [0,1]){
        const h=fixture(count);
        const result=await h.go();
        assert.equal(result.candidate.device_id,"catalog");
        assert.deepEqual(result.routes,[]);
        assert.equal(result.tab,"tab");
        assert.equal(h.rows.length,count);
    }
    const h=fixture(1);
    h.parts[0].id=null;
    assert.equal((await h.go()).issue,"module_occupied");
    h.rows[0].x=undefined;
    assert.equal((await h.go()).issue,"drawing_unavailable");
});

test("same supplier code at distinct positions works, stale IDs and placement drift stop",async()=>{
    const h=fixture();
    assert.deepEqual((await h.go()).routes,[[
        {component_id:"p0",pin_id:"a",point:[10,20]},
        {component_id:"p1",pin_id:"a",point:[40,30]}
    ]]);
    for(const [key,value] of Object.entries({primitiveId:"another",x:12,rotation:180,mirror:true,
        subPartName:"B",supplierId:"C124",symbol:{name:"other"},component:{...h.rows[0].component,libraryUuid:"other"}})){
        const old=h.rows[0][key];
        h.rows[0][key]=value;
        assert.equal((await h.go()).issue,"module_part",key);
        h.rows[0][key]=old;
    }
    h.pins.get("p0")[0].pinNumber="3";
    assert.equal((await h.go()).issue,"module_part");
});

test("a source-only second occupant cannot confirm an existing placement or authorize the next step",async()=>{
    for(const count of [1,2]){
        const h=fixture(count);
        h.cfg.sourceParts=[...h.rows,{...h.rows[0],primitiveId:"overlaid",rotation:0}];
        for(const wires of [[h.wire],[]]){
            h.input.wires=wires;
            const reply=await h.go();
            assert.equal(reply.issue,"module_source");
            assert.equal(reply.routes,undefined);
            assert.equal(reply.candidate,undefined);
        }
        h.cfg.sourceParts.at(-1).y++; // no longer at the placement origin or on the wire
        assert.equal((await h.go()).issue,undefined);
    }
});

test("ambiguous units or pin numbers fail before the first placement",async()=>{
    const h=fixture(0);
    h.parts[1].change.sub_part=null;
    assert.equal((await h.go()).issue,"unknown_sub_part");
    h.parts[1].change.sub_part="A";
    h.wire.from.pin_number="01";
    assert.equal((await h.go()).issue,"module_pin");
    h.wire.from.pin_number="1";
    h.parts[1].change.sub_part="B";
    assert.equal((await h.go()).issue,"unknown_sub_part");
});

test("terminals require exact native ID and coordinates, with no no-connect flag",async()=>{
    for(const patch of [{noConnected:true},{noConnected:undefined},{x:10.25},{primitiveId:"b"},{primitiveId:""}]){
        const h=fixture();
        Object.assign(h.pins.get("p0")[0],patch);
        assert.equal((await h.go()).issue,"module_pin");
    }
});

test("a known bad terminal blocks the next placement even when the other part is still absent",async()=>{
    for(const via of [[],[[40,20]]]){
        for(const patch of [{noConnected:true},{noConnected:undefined},{x:10.25},{primitiveId:"b"},{primitiveId:""}]){
            const h=fixture(1);
            h.wire.via=via;
            Object.assign(h.pins.get("p0")[0],patch);
            assert.equal((await h.go()).issue,"module_pin");
        }
        const h=fixture(1);
        h.wire.via=via;
        h.pins.get("p0")[1].noConnected=true; // Not used by the template.
        let calls=0;
        const host=h.eda.sch_PrimitiveComponent, getPins=host.getAllPinsByPrimitiveId;
        host.getAllPinsByPrimitiveId=async id=>{ calls++; return getPins(id); };
        assert.ok((await h.go()).candidate);
        assert.equal(calls,1);
    }
});

test("bound wires need the exact net, segment set and endpoint ownership",async()=>{
    const h=fixture();
    const row={primitiveId:"w",net:"N",line:[40,30,40,20,40,20,10,20]};
    h.wires.push(row);
    assert.equal((await h.go()).issue,"module_wire");
    h.wire.id="w";
    assert.equal((await h.go()).routes.length,1);
    for(const patch of [{net:"M"},{primitiveId:"other"},{line:[10,20,40,20]},
        {line:[...row.line,40,20,50,20]},{line:[10,20,10,30,10,30,40,30]}]){
        h.wires[0]={...row,...patch};
        assert.equal((await h.go()).issue,"module_wire");
    }
    h.wires[0]=row;
    h.pins.get("p0")[1].x=20;
    h.pins.get("p0")[1].y=20;
    assert.equal((await h.go()).issue,"module_wire");
    h.pins.get("p0")[1].y=15;
    h.wires.push({primitiveId:"branch",net:"N",line:[15,20,15,40]});
    assert.equal((await h.go()).issue,"module_wire");
});

test("a page change or tab switch invalidates the entire observation",async()=>{
    for(const trigger of ["changed","switchTab"]){
        const h=fixture();
        h.cfg[trigger]=true;
        assert.equal((await h.go()).issue,"page_changed");
    }
    for(const when of [1,2]) {
        const h=fixture(),original=h.eda.sys_FileManager.getDocumentSource;
        let calls=0;
        h.eda.sys_FileManager.getDocumentSource=async()=>{
            const raw=await original();
            return ++calls===when?raw.replace('"uuid":"page"','"uuid":"sibling"'):raw;
        };
        assert.equal((await h.go()).issue,"page_changed");
    }
});

test("a switch onto the sibling during inventory, verification, pins or wire reads blocks even completion",async()=>{
    for (const [object,method,call] of [["sch_PrimitiveComponent","getAll",1],["lib_Symbol","getGeometry",1],
        ["sch_PrimitiveComponent","getAllPinsByPrimitiveId",1],["sch_PrimitiveWire","getAll",1]]) {
        const h=fixture(),host=h.eda[object],original=host[method].bind(host);
        let n=0;
        host[method]=async(...args)=>{
            if(++n===call) Object.assign(h.current,{uuid:"sibling",tabId:"second"});
            return original(...args);
        };
        // A reader that only rechecks the tab around the final source could miss the trip.
        const source=h.eda.sys_FileManager.getDocumentSource;
        h.eda.sys_FileManager.getDocumentSource=async()=>{
            Object.assign(h.current,{uuid:"page",tabId:"tab"});
            return source();
        };
        const reply=await h.go();
        assert.equal(reply.issue,"page_changed",object+"."+method);
        assert.equal(reply.routes,undefined);
    }
});

test("matching getter IDs and pose cannot complete against a different active-page source",async()=>{
    for(const patch of [{primitiveId:"other"},{x:11},{rotation:0},{mirror:true}]){
        const h=fixture();
        h.input.wires=[];
        h.cfg.sourceParts=[{...h.rows[0],...patch},h.rows[1]];
        assert.equal((await h.go()).issue,"module_source");
    }
    const omitted=fixture(0);
    omitted.cfg.sourceParts=[{primitiveId:"already",x:10,y:20,rotation:0,mirror:false}];
    assert.equal((await omitted.go()).issue,"module_source");
    for(const patch of [null,{primitiveId:"other"},{net:"other"},{line:[10,20,40,20]}]) {
        const h=fixture(),w={primitiveId:"w",net:"N",line:[10,20,40,20,40,20,40,30]};
        h.wire.id="w";
        h.wires.push(w);
        h.cfg.sourceWires=patch?[{...w,...patch}]:[];
        assert.equal((await h.go()).issue,"module_source");
    }
});

test("a verified wire prefix permits only the remaining isolated path",async()=>{
    const h=fixture();
    h.wire.id="w";
    h.wires.push({primitiveId:"w",net:"N",line:[10,20,40,20,40,20,40,30]});
    const next={id:null,net:"M",from:{alias:"L",pin_number:"2"},to:{alias:"R",pin_number:"2"},
        via:[[0,15],[0,35]]};
    h.input.wires.push(next);
    assert.equal((await h.go()).routes.length,2);
    next.via=[[25,15],[25,35]];
    assert.equal((await h.go()).issue,"module_wire");
    next.via=[[0,15],[0,35]];
    h.wires.push({primitiveId:"other",net:"M",line:[10,15,0,15,0,15,0,35,0,35,40,35]});
    assert.equal((await h.go()).issue,"module_wire");
    next.id="other";
    assert.equal((await h.go()).routes.length,2);
});

test("source-only duplicate, branch and endpoint contact block unbound or bound routes",async()=>{
    const existing={primitiveId:"existing",net:"N",line:[10,20,40,20,40,20,40,30]};
    const h=fixture();
    h.cfg.sourceWires=[existing];
    assert.equal((await h.go()).issue,"module_wire");
    h.wires.push(existing);
    h.wire.id="existing";
    for(const line of [[14,20,14,25],[40,30,41,30]]){
        h.cfg.sourceWires=[existing,{primitiveId:"extra",net:"N",line}];
        assert.equal((await h.go()).issue,"module_wire");
    }
    h.cfg.sourceWires=[existing,{primitiveId:"far",net:"N",line:[99,99,100,99]}];
    assert.equal((await h.go()).routes.length,1);
});

test("wiring capacity includes all still-unplaced devices and excludes frames and no-wire templates",async()=>{
    const h=fixture(1);
    h.wire.via=[]; // No fixed path yet.
    for(let i=0;i<1998;i++)
        h.rows.push({primitiveId:"else"+i,componentType:"part",x:100+i,y:200,rotation:0,mirror:false});
    h.rows.push({primitiveId:"frame",componentType:"sheet",x:0,y:0,rotation:0,mirror:false});
    assert.ok((await h.go()).candidate); // 1,999 ordinary parts plus one pending placement.
    h.rows.push({primitiveId:"extra",componentType:"part",x:11,y:22,rotation:0,mirror:false});
    assert.equal((await h.go()).issue,"drawing_unavailable");
    h.input.wires=[];
    assert.ok((await h.go()).candidate);
});

test("before placing anything, known bends and fixed segments must clear existing page contacts",async()=>{
    for(const channel of ["getter","source"]){
        const h=fixture(0),w={primitiveId:"obstacle",net:"OTHER",line:[12,25,22,25]};
        if(channel==="getter"){h.wires.push(w);h.cfg.sourceWires=[];} else h.cfg.sourceWires=[w];
        for(const via of [[[15,25]],[[15,20],[15,30]]]){
            h.wire.via=via;
            assert.equal((await h.go()).issue,"module_wire");
        }
        h.wire.via=[[24,20],[24,30]];
        assert.ok((await h.go()).candidate);
    }
    const h=fixture(1);
    h.wire.via=[[10,15]]; // An existing pin occupies this fixed bend.
    assert.equal((await h.go()).issue,"module_wire");
});

test("a matching pose cannot certify a bound device with conflicting native identity attributes",async()=>{
    const required=[["Device","local"],["Symbol","page-symbol"],["Unique ID","u-p0"],["Designator","R1"]];
    for(const count of [1,2]){
        const h=fixture(count);
        for(const attrs of [
            ...required.map(([k])=>required.filter(([name])=>name!==k)),
            ...required.map(([k])=>required.map(([name,v])=>[name,name===k?"other":v])),
            [...required,["Device","local"]], [...required,["Supplier Part","C999"]],
            [...required,["Footprint","other-footprint"]]
        ]){
            h.cfg.attrs={p0:attrs};
            assert.equal((await h.go()).issue,"module_source");
        }
        for(const extra of [[],[["Supplier Part",""],["Footprint",""]],
            [["Supplier Part","C123"],["Footprint","page-footprint"]]]){
            h.cfg.attrs={p0:[...required,...extra]};
            assert.equal((await h.go()).issue,undefined);
        }
    }
});

test("unannotated placements use their page primitive, never the shared designator placeholder",async()=>{
    const h=fixture();
    h.cfg.attrs={};
    for(const p of h.rows){
        p.designator="R?";
        p.uniqueId="";
        h.cfg.attrs[p.primitiveId]=[["Device","local"],["Symbol","page-symbol"],
            ["Designator",null],["Unique ID",""],["Supplier Part",null],["Footprint",null]];
    }
    const valid=await h.go();
    assert.equal(valid.issue,undefined);
    assert.deepEqual(valid.routes[0].map(t=>t.component_id),["p0","p1"]);
    const attrs=h.cfg.attrs.p0;
    for(const [key,value] of [["Unique ID","other"],["Symbol","different"],["Designator","R1"],["Device","different"]]){
        h.cfg.attrs.p0=attrs.map(([k,v])=>[k,key===k?value:v]);
        assert.equal((await h.go()).issue,"module_source");
    }
    h.cfg.attrs.p0=attrs.filter(([k])=>k!=="Designator");
    assert.equal((await h.go()).issue,"module_source");
    h.cfg.attrs.p0=attrs;
    h.rows[0].designator="R4";
    assert.equal((await h.go()).issue,"module_source");
    h.rows[0].designator="R?";
    h.rows[0].uniqueId="new-id";
    assert.equal((await h.go()).issue,"module_source");
});

test("fixed portions include already placed endpoints even while an unrelated placement remains",async()=>{
    for(const via of [[],[[40,20]]]){
        const h=fixture();
        h.parts.push({alias:"later",id:null,change:{...h.parts[0].change,x:70,y:80}});
        h.wire.via=via;
        if(!via.length) h.pins.get("p1")[0].y=20;
        const mine={primitiveId:"conflict",net:"M",line:[20,15,20,25]};
        for(const native of [true,false]){
            h.cfg.sourceWires=native?[mine]:[];
            h.wires.splice(0,h.wires.length,...(native?[]:[mine]));
            assert.equal((await h.go()).issue,"module_wire");
        }
        h.wires.length=0;h.cfg.sourceWires=[];
        const result=await h.go();
        assert.ok(result.candidate);
        assert.deepEqual(result.routes,[]);
        assert.deepEqual(result.known_paths,[{index:0,points:[[10,20],...via,[40,via.length?30:20]]}]);
    }
    const h=fixture(1);
    h.pins.get("p0")[1].x=28;
    h.pins.get("p0")[1].y=20;
    assert.equal((await h.go()).issue,"module_wire");
    h.pins.get("p0")[1].y=15;
    assert.deepEqual((await h.go()).known_paths,[{index:0,points:[[10,20],[40,20]]}]);
    h.pins.get("p0")[0].x=2147483648;
    assert.equal((await h.go()).issue,"module_pin");
});

test("an ordinary source-only third part leaves contacts unknown even if its origin is remote",async()=>{
    const h=fixture(),old=h.eda.sys_FileManager.getDocumentSource;
    h.cfg.sourceParts=[...h.rows,{primitiveId:"third",x:400,y:500,rotation:0,mirror:false}];
    const append=(type,id,data)=>'\n'+JSON.stringify({type,id})+'||'+JSON.stringify(data)+'|';
    const fields=[["Device","device"],["Symbol","symbol"],["Designator","R3"],["Unique ID","u3"]];
    let attrs=fields;
    h.eda.sys_FileManager.getDocumentSource=async()=>await old()+attrs.map(([key,value],i)=>
        append("ATTR","meta"+i,{parentId:"third",key,value})).join("");
    assert.equal((await h.go()).issue,"module_source");
    h.input.wires=[];
    assert.equal((await h.go()).issue,undefined); // placement-only confirmation
    h.input.wires=[h.wire];
    attrs=[["Device","device"],["Symbol","symbol"],["Designator",null],["Unique ID",""]];
    assert.equal((await h.go()).issue,"module_source"); // fresh instance missing from the live list
    attrs=[["Symbol","frame"]];
    assert.equal((await h.go()).issue,undefined); // a frame is not a missing ordinary part
    Object.assign(h.cfg.sourceParts.at(-1),{x:15,y:20});
    assert.equal((await h.go()).issue,"module_source"); // unknown source-only anchor on the line
    h.rows.push({primitiveId:"third",componentType:"sheet",x:15,y:20,rotation:0,mirror:false});
    assert.equal((await h.go()).issue,undefined); // explicitly identified frame
});

test("pin identity is scoped to its native owner even when the host reuses an object",async()=>{
    const h=fixture();
    h.rows.push({...h.rows[1],primitiveId:"third",x:400,y:500});
    h.pins.set("third",[h.pins.get("p0")[0]]);
    assert.equal((await h.go()).issue,"module_wire");
});
