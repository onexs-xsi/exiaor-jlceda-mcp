const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const load = new Function("eda", readFileSync(join(__dirname, "../editor/components.js"), "utf8") +
    "\nreturn {inspectPart,applyPart,verifyPart};");
function fixture() {
    const ref = {uuid:"catalog",libraryUuid:"system"};
    const device = {...ref, name:"demo", subPartNames:["A","B"],
        property:{supplierId:"C123",manufacturer:"example",manufacturerId:"R1"},
        association:{symbol:{...ref,uuid:"symbol"},footprint:{...ref,uuid:"footprint"}}};
    const item = {primitiveId:"p",componentType:"part",component:{...ref,uuid:"local",name:device.name},
        subPartName:"B",supplierId:"C123",symbol:{name:"resistor"},footprint:{name:"0603"},
        manufacturer:"example",manufacturerId:"R1",x:10,y:20,rotation:90,mirror:false};
    const pins=[{pinNumber:"2"},{pinNumber:"1"}];
    const geometry={uuid:"symbol",subPartName:"B",pins};
    const symbol={...device.association.symbol,name:"resistor"};
    const footprint={...device.association.footprint,name:"0603"};
    let writes=0;
    const api=load({
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>device},
        lib_Symbol:{get:async()=>symbol,getGeometry:async()=>geometry},
        lib_Footprint:{get:async()=>footprint},
        sch_PrimitiveComponent:{
            create:async(...args)=>{
                assert.deepEqual(args,[ref,10,20,"B",270,false]);
                ++writes;
                return item;
            },
            getAll:async()=>[item],
            getAllPinsByPrimitiveId:async()=>pins
        }
    });
    const change={kind:"add_part",device_id:ref.uuid,expected_part:"C123",
        sub_part:"B",x:10,y:20,rotation:90,mirror:false};
    return {...api,change,item,pins,device,geometry,symbol,footprint,writes:()=>writes};
}

test("only native creation consumes the inverse of the observed page rotation",async()=>{
    for(const [requested,sent] of [[0,0],[90,270],[180,180],[270,90]])for(const mirror of [false,true]){
        const {item,change,pins,device}=fixture();
        const calls=[];
        const {applyPart,verifyPart}=load({sch_PrimitiveComponent:{
            create:async(ref,x,y,unit,angle,flip)=>{
                calls.push(["create",angle,flip]);
                Object.assign(item,{rotation:(360-angle)%360,mirror:flip});
                return item;
            },
            modify:async(id,patch)=>{calls.push(["modify",patch.rotation]);Object.assign(item,patch);return item;},
            getAll:async()=>[item],getAllPinsByPrimitiveId:async()=>pins
        }});
        const before={library_id:"system",name:device.name,symbol:"resistor",footprint:"0603",pin_numbers:["1","2"],unit:"B"};
        const q={...change,rotation:requested,mirror};
        const id=await applyPart(q,before);
        assert.equal(await verifyPart(q,id,before),true);
        assert.equal(q.rotation,requested);
        const turn=(requested+90)%360;
        await applyPart({kind:"update_part",id,rotation:turn,properties:{}},before);
        assert.deepEqual(calls,[["create",sent,mirror],["modify",turn]]);
        assert.equal(item.rotation,turn);
        assert.equal(await verifyPart(q,id,before),false);
    }
});

test("placement accepts document-local IDs only with matching part and pins",async()=>{
    const {inspectPart,applyPart,verifyPart,change,item,pins,writes}=fixture();
    const {before}=await inspectPart(change);
    assert.equal(writes(),0);
    assert.equal(before.device_id,"catalog");
    assert.deepEqual(before.pin_numbers,["1","2"]);
    const id=await applyPart(change,before);
    assert.equal(writes(),1);
    assert.notEqual(item.component.uuid,before.device_id);
    pins.reverse();
    assert.equal(await verifyPart(change,id,before),true);
    assert.equal(await verifyPart(change,"foreign",before),false);
    for(const [key,value] of Object.entries({supplierId:"C124",manufacturerId:"R2",
        symbol:{name:"other"},footprint:{name:"0805"},manufacturer:"different",subPartName:"A",
        rotation:0,mirror:true,x:15,component:{...item.component,libraryUuid:"foreign"}})){
        const old=item[key];
        item[key]=value;
        assert.equal(await verifyPart(change,id,before),false,key);
        item[key]=old;
    }
    pins.pop();
    assert.equal(await verifyPart(change,id,before),false);
});

test("catalog mismatches, missing geometry and ambiguous units fail before editing",async()=>{
    const {inspectPart,change,device,pins,writes}=fixture();
    for(const sub_part of [undefined,"C"]){
        assert.equal((await inspectPart({...change,sub_part})).issue,"unknown_sub_part");
    }
    assert.equal((await inspectPart({...change,expected_part:"C456"})).issue,"device_changed");
    pins.length=0;
    assert.equal((await inspectPart(change)).issue,"missing_symbol");
    device.libraryUuid="foreign";
    assert.equal((await inspectPart(change)).issue,"device_missing");
    assert.equal(writes(),0);
});

test("a lookup for B cannot use another unit, object or library with the same pins",async()=>{
    for(const mutate of [
        f=>f.geometry.subPartName="A", f=>delete f.geometry.subPartName,
        f=>f.geometry.subPartName=null, f=>f.device.subPartNames.push("B"),
        f=>f.geometry.uuid="other", f=>f.geometry.libraryUuid="other",
        f=>f.symbol.uuid="other", f=>f.symbol.libraryUuid="other",
        f=>f.symbol.subPartNames=["A","C"], f=>f.symbol.subPartNames=["B","B"],
        f=>f.geometry.pins.push(null),
        f=>f.footprint.uuid="other", f=>f.footprint.libraryUuid="other",
        f=>f.device.association.symbolUuid="other", f=>f.device.association.footprintUuid="other"
    ]){
        const f=fixture();
        mutate(f);
        const out=await f.inspectPart(f.change);
        assert.ok(["unknown_sub_part","missing_symbol"].includes(out.issue));
        assert.equal(out.before,undefined);
        assert.equal(f.writes(),0);
    }
});

test("the single default unit may lack returned metadata, but an explicit mismatch blocks placement",async()=>{
    const f=fixture();
    delete f.change.sub_part;
    f.device.subPartNames=["B"];
    delete f.geometry.uuid;
    for(const unit of [undefined,null,"","B"]){
        f.geometry.subPartName=unit;
        assert.equal((await f.inspectPart(f.change)).before.unit,"B");
    }
    f.geometry.subPartName="A";
    assert.equal((await f.inspectPart(f.change)).issue,"unknown_sub_part");
});

test("a partial custom attribute edit also works with a replacing host",async()=>{
    const item={primitiveId:"r",componentType:"part",name:"R",component:{uuid:"dev"},
        supplierId:"C100",otherProperty:{Owner:"unchanged",Value:"1k"}};
    const change={kind:"update_part",id:"r",properties:{Value:"2k"}};
    const api=load({sch_PrimitiveComponent:{
        get:async()=>item,getAll:async()=>[item],getAllPinsByPrimitiveId:async()=>[],
        modify:async(id,patch)=>Object.assign(item,patch)
    }});
    const observed=await api.inspectPart(change);
    assert.deepEqual(observed.before.properties,{Value:"1k"});
    const before={...observed.before,retained:observed.retained};
    const id=await api.applyPart(change,before);
    assert.deepEqual(item.otherProperty,{Owner:"unchanged",Value:"2k"});
    assert.ok(await api.verifyPart(change,id,before));
    delete item.otherProperty.Owner;
    assert.ok(!await api.verifyPart(change,id,before));
});

// Run both page scripts with an isolated project library and a separate
// schematic source. Only the scope acknowledgement is supplied by the fixture.
const placementScript=entry=>{
    const files=["desktop","page","source_guard","page_evidence","drawing","connected","item_evidence",
        "components","replace_part",entry];
    if(entry==="apply")files.unshift("page_commit");
    return new (async()=>{}).constructor("eda","req","uuid","friendlyName","version","globalThis",
        "const saveScene=async()=>({binding:{approved:true}}),confirmSaveBinding=async s=>s?.approved===true;\n"+
        files.map(name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8")).join("\n"));
};
const preparePlacement=placementScript("prepare"), dispatchPlacement=placementScript("apply");
function projectPart(){
    const f={system:"system",library:"project",calls:[],lookups:[]};
    const ref=uuid=>({uuid,libraryUuid:"project"});
    const device={...ref("d"),libraryType:3,name:"Part",subPartNames:["A"],
        association:{symbol:ref("s"),symbolUuid:"s",footprint:ref("f"),footprintUuid:"f"},
        property:{supplierId:"C123",manufacturerId:"PN",otherProperty:{Value:"1k"}}};
    const symbol={...ref("s"),libraryType:"2",type:2,name:"Sym",subPartNames:["A"]};
    const footprint={...ref("f"),libraryType:4,name:"0603"};
    const geometry={uuid:"s",subPartName:"A",pins:[
        {pinId:"a",pinNumber:"01",x:-5,y:0},{pinId:"b",pinNumber:"2",x:5,y:0}
    ]};
    const pads={uuid:"f",pads:geometry.pins.map(p=>({padId:p.pinId,padNumber:p.pinNumber,x:p.x,y:0,type:"NORMAL"}))};
    const placed={primitiveId:"part",componentType:"part",x:50,y:60,rotation:90,mirror:false,
        component:{...ref("d"),name:"Part"},symbol:{...ref("s"),name:"Sym"},footprint:{...ref("f"),name:"0603"},
        subPartName:"A",supplierId:"C123",manufacturerId:"PN"};
    const pins=[{primitiveId:"p1",pinNumber:"01",x:50,y:55,noConnected:false},
        {primitiveId:"p2",pinNumber:"2",x:50,y:65,noConnected:false}];
    const attrs=[["Device","d"],["Symbol","s"],["Supplier Part","C123"],["Footprint","f"]];
    const components=[];
    const record=(type,id,data)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|";
    const read=()=>[record("DOCHEAD","head",{uuid:"sheet",docType:"SCH_PAGE"}),record("CANVAS","canvas",{}),
        ...components.flatMap(()=>[record("COMPONENT","part",{x:50,y:-60,rotation:90,isMirror:false}),
            ...attrs.map(([key,value],i)=>record("ATTR","a"+i,{parentId:"part",key,value}))])].join("\n");
    const lookup=object=>async(id,library)=>{
        f.lookups.push([id,library]);
        return structuredClone(object);
    };
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"Example"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:"sheet",parentProjectUuid:"p",tabId:"tab"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"sheet",parentSchematicUuid:"s"})},
        lib_LibrariesList:{getSystemLibraryUuid:async()=>f.system,getProjectLibraryUuid:async()=>f.library},
        lib_Device:{get:lookup(device)},lib_Symbol:{get:lookup(symbol),getGeometry:lookup(geometry)},
        lib_Footprint:{get:lookup(footprint),getGeometry:lookup(pads)},
        sys_FileManager:{getDocumentSource:async()=>read()},
        sch_Document:{save:async()=>{f.calls.push("save");f.onSave?.();return true;}},
        sch_PrimitiveComponent:{getAll:async()=>components,getAllPinsByPrimitiveId:async()=>pins,
            create:async(...args)=>{
                f.calls.push("create");
                f.created=args;
                components.push(placed);
                f.onCreate?.();
                return placed;
            }}
    };
    const invoke=(fn,input)=>fn(eda,{input},"p","Example","v",{crypto:require("node:crypto").webcrypto,TextEncoder});
    const change={kind:"add_part",device_id:"d",library_id:"project",expected_part:"C123",
        x:50,y:60,rotation:90,mirror:false};
    const inspect=()=>invoke(preparePlacement,{page_id:"sheet",change,save:true});
    const plan=async()=>{
        const v=await inspect();
        assert.equal(v.issue,undefined);
        assert.match(v.before.project_evidence_sha256,/^[a-f0-9]{64}$/);
        return {page_id:"sheet",change,save:true,version:"v",expires:Math.floor(Date.now()/1000)+60,
            save_binding:v.binding,tab:v.tab,guard:v.guard,part_binding:JSON.parse(JSON.stringify(v.before))};
    };
    return Object.assign(f,{device,symbol,footprint,geometry,pads,placed,pins,attrs,change,eda,inspect,plan,
        apply:q=>invoke(dispatchPlacement,q)});
}
test("project placements bind exact IDs, actual pin locations and the observed footprint declaration",async()=>{
    for(const status of ["present","absent","empty"]){
        const f=projectPart();
        if(status==="absent")f.attrs.pop();
        if(status==="empty")f.attrs.at(-1)[1]=null;
        const q=await f.plan();
        assert.deepEqual(f.calls,[]);
        assert.deepEqual(q.part_binding.pin_numbers,["01","2"]);
        const r=await f.apply(q);
        assert.equal(r.state,"verified");
        assert.equal(r.project_footprint_source,status);
        assert.deepEqual(f.calls,["create","save"]);
        assert.deepEqual(f.created,[{uuid:"d",libraryUuid:"project"},50,60,"A",270,false]);
        assert.ok(f.lookups.every(([,library])=>library==="project"));
    }
});
test("a supplied project library cannot fall back, resolve aliases or borrow another asset's geometry",async()=>{
    for(const fault of [
        f=>f.change.library_id=null,f=>f.change.library_id="system",f=>f.change.library_id="foreign",
        f=>f.system="project",f=>f.system=undefined,f=>f.library="other",
        f=>f.eda.dmt_Project.getCurrentProjectInfo=()=>({uuid:"elsewhere",friendlyName:"Example"})
    ]){
        const f=projectPart();fault(f);
        assert.equal((await f.inspect()).issue,"project_library_unavailable",String(fault));
        assert.deepEqual(f.lookups,[]);
    }
    for(const fault of [
        f=>f.device.libraryType=2,f=>f.device.uuid="other",f=>f.device.libraryUuid="external",
        f=>f.device.property.supplierId="C987",f=>f.device.association.symbol.libraryUuid="external",
        f=>f.device.association.symbolUuid="other",f=>delete f.device.association.footprint,
        f=>f.device.association.footprints=[{libraryUuid:"external",uuid:"f"}],
        f=>f.symbol.libraryType=4,f=>f.symbol.type=4,f=>delete f.symbol.libraryUuid,
        f=>f.geometry.libraryUuid="external",f=>f.geometry.uuid="other",f=>f.geometry.subPartName="B",
        f=>f.geometry.pins[0].pinNumber="2",f=>f.geometry.pins[0].x=null,
        f=>f.footprint.libraryUuid="external",f=>f.pads.uuid="other",f=>f.pads.pads.pop()
    ]){
        const f=projectPart();fault(f);
        assert.ok((await f.inspect()).issue,String(fault));
        assert.ok(f.lookups.every(([,library])=>library==="project"));
        assert.deepEqual(f.calls,[]);
    }
});
test("stale project placement metadata rejects dispatch and conflicting readback prevents saving",async()=>{
    for(const fault of [
        f=>f.library="another",f=>f.device.property.otherProperty.Value="2k",
        f=>f.geometry.pins[1].x++,f=>f.pads.pads[0].x++,
        (_,q)=>delete q.part_binding.project_evidence_sha256
    ]){
        const f=projectPart(),q=await f.plan();fault(f,q);
        assert.equal((await f.apply(q)).state,"rejected",String(fault));
        assert.deepEqual(f.calls,[]);
    }
    for(const fault of [
        f=>f.attrs.at(-1)[1]="other",f=>f.attrs.push(["Footprint","f"]),f=>f.attrs[0][1]="other",
        f=>f.placed.component.uuid="local-alias",f=>f.placed.symbol.libraryUuid="external",
        f=>f.placed.component.libraryType="4",f=>f.placed.manufacturer="different",
        f=>{f.attrs.pop();f.placed.footprint.uuid="other";},
        f=>{f.attrs.pop();f.pads.pads[1].x++;},
        f=>f.pins.pop(),f=>f.pins[0].x++,f=>f.pins[0].pinNumber="1"
    ]){
        const f=projectPart(),q=await f.plan();f.onCreate=()=>fault(f);
        const r=await f.apply(q);
        assert.equal(r.state,"unknown",String(fault));
        assert.deepEqual(f.calls,["create"]);
    }
    const f=projectPart(),q=await f.plan();
    f.onSave=()=>f.pins.pop();
    const r=await f.apply(q);
    assert.equal(r.state,"unknown");
    assert.equal(r.phase,"after_save");
    assert.equal(r.saved,true);
    assert.deepEqual(f.calls,["create","save"]);
});
