const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const load=name=>readFileSync(join(__dirname,"editor",name+".js"),"utf8");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const inspect=new Async("eda","req","uuid",["page","source_guard","parts_instance"].map(load).join("\n"));

function fixture(){
    const tab={parentProjectUuid:"project-id",uuid:"sheet",documentType:1,tabId:"tab"};
    const page={uuid:"sheet",name:"电源",parentSchematicUuid:"sch"};
    const part={primitiveId:"u",componentType:"part",uniqueId:"U",designator:"U1",subPartName:"A",
        x:10,y:12,rotation:90,mirror:true,component:{uuid:"dev",libraryUuid:"origin"},
        symbol:{uuid:"sym",libraryUuid:"origin"},footprint:{uuid:"fp",libraryUuid:"origin"}};
    const attrs=[["Device","dev"],["Symbol","sym"],["Footprint","fp"],["Unique ID","U"],
        ["Designator","U1"],["Value","量值||说明"],["3D Model","hidden"]];
    const line=(type,id,v)=>JSON.stringify({type,id})+"||"+JSON.stringify(v)+"|";
    const source=()=>[
        line("DOCHEAD",null,{uuid:"sheet",docType:"SCH_PAGE"}),
        line("COMPONENT","u",{x:10,y:-12,rotation:90,isMirror:true}),
        ...attrs.map(([key,value],i)=>line("ATTR","a"+i,{parentId:"u",key,value}))
    ].join("\n");
    const calls=[];
    const device={uuid:"dev",libraryUuid:"project",subPartNames:["A","B"],
        association:{symbol:{uuid:"sym",libraryUuid:"project"},footprint:{uuid:"default",libraryUuid:"project"}}};
    const symbol={uuid:"sym",subPartName:"A",pins:[{pinId:"p",pinNumber:"01",x:1,y:2}]};
    const footprint={uuid:"fp",pads:[{padId:"a",padNumber:"01",x:40,y:50},{padId:"b",padNumber:""}]};
    const get=data=>async(...args)=>{calls.push(args);return data;};
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>tab},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>page},
        sys_FileManager:{getDocumentSource:async()=>source()},
        sch_PrimitiveComponent:{get:async()=>part,getAllPinsByPrimitiveId:async()=>[
            {primitiveId:"p",pinNumber:"01",x:12,y:13,noConnected:false}]},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>"project"},
        lib_Device:{get:get(device)},lib_Symbol:{getGeometry:get(symbol)},
        lib_Footprint:{get:get({uuid:"fp",libraryUuid:"project"}),getGeometry:get(footprint)}
    };
    return {tab,part,attrs,source,device,symbol,footprint,eda,calls,
        read:()=>inspect(eda,{input:{id:"u",page_id:"sheet"}},"project-id")};
}

test("project lookups stay local despite mixed getter references and a different device default",async()=>{
    const f=fixture();
    const out=await f.read();
    assert.equal(out.references.symbol.reported_library,"non_project");
    assert.equal(out.references.footprint.lookup_id,"fp");
    assert.equal(out.project_device.footprint.id,"default");
    assert.equal(out.symbol_pins[0].number,"01");
    assert.equal(out.pads[1].number_status,"unnumbered");
    assert.equal(out.attributes.find(a=>a.key==="Value").value,"量值||说明");
    assert.ok(!JSON.stringify(out).includes("hidden"));
    assert.deepEqual(f.calls.slice(0,3),[["dev","project"],["sym","project","A"],["fp","project"]]);
    assert.ok(f.calls.every(([,lib])=>lib==="project"));
});

test("missing or ambiguous placement references do not pick a default footprint",async()=>{
    for(const duplicate of [false,true]){
        const f=fixture();
        if(duplicate) f.attrs.push(["Footprint","other"]);
        else {f.attrs.splice(2,1);delete f.part.footprint;}
        const out=await f.read();
        assert.equal(out.pads,null);
        assert.equal(out.references.footprint.status,duplicate?"invalid_reference":"missing_reference");
        assert.ok(f.calls.every(([id])=>id==="dev" || id==="sym"));
    }
});

test("an explicitly empty instance field can inspect the getter's exact project object without claiming source agreement",async()=>{
    const f=fixture();f.attrs[2][1]="";
    const out=await f.read(),ref=out.references.footprint;
    assert.equal(ref.page_attribute.status,"empty");assert.equal(ref.id_agreement,null);
    assert.equal(ref.association_basis,"getter_only");assert.equal(ref.reported_library,"non_project");
    assert.deepEqual(ref.project_item,{id:"fp",library_id:"project"});
    assert.equal(ref.status,"present");assert.equal(out.pads.length,2);
    assert.ok(f.calls.every(([,lib])=>lib==="project"));
    f.attrs.splice(2,1);
    assert.equal((await f.read()).references.footprint.association_basis,"getter_only");
    f.attrs.push(["Footprint","other"]);
    f.eda.lib_Footprint.get=()=>assert.fail("conflicting IDs cannot select an asset");
    const conflict=await f.read();
    assert.equal(conflict.references.footprint.association_basis,"conflicting");
    assert.equal(conflict.references.footprint.status,"identity_mismatch");assert.equal(conflict.pads,null);
});

test("the metadata and geometry lookups carry separate project evidence",async()=>{
    for(const [meta,status] of [[null,"unavailable"],[{uuid:"fp",libraryUuid:"other"},"identity_mismatch"],
        [{uuid:"other",libraryUuid:"project"},"identity_mismatch"],[{uuid:"fp"},"identity_mismatch"]]){
        const f=fixture();f.attrs[2][1]=null;let geometry=0;
        f.eda.lib_Footprint.get=(id,lib)=>{assert.deepEqual([id,lib],["fp","project"]);return meta;};
        f.eda.lib_Footprint.getGeometry=()=>{geometry++;return f.footprint;};
        const r=await f.read();assert.equal(r.references.footprint.status,status);
        assert.equal(geometry,0);assert.equal(r.pads,null);assert.equal(r.references.footprint.project_item,null);
    }
    const f=fixture();f.attrs[2][1]="";f.eda.lib_Footprint.getGeometry=()=>undefined;
    const r=await f.read();assert.equal(r.references.footprint.status,"unavailable");
    assert.deepEqual(r.references.footprint.project_item,{id:"fp",library_id:"project"});assert.equal(r.pads,null);
    let n=0;f.eda.lib_Footprint.get=()=>++n===1?{uuid:"fp",libraryUuid:"project"}:undefined;
    assert.equal((await f.read()).issue,"instance_changed");
});

test("unavailable library, conflicting IDs and implicit first-unit geometry stay observable",async()=>{
    const f=fixture();
    f.part.footprint.uuid="other";
    f.footprint.uuid="stale";
    f.part.subPartName="";
    let out=await f.read();
    assert.equal(out.references.footprint.id_agreement,false);
    assert.equal(out.references.footprint.status,"identity_mismatch");
    assert.equal(out.references.symbol.status,"unit_unresolved");
    assert.equal(out.symbol_pins,null);
    assert.equal(out.pads,null);
    f.calls.length=0;
    f.eda.lib_LibrariesList.getProjectLibraryUuid=async()=>undefined;
    out=await f.read();
    assert.equal(out.references.symbol.status,"project_library_unavailable");
    assert.equal(out.pins.length,1);
    assert.equal(f.calls.length,0);
});

test("source, active tab, geometry and identity drift do not yield a mixed result",async()=>{
    const f=fixture();
    f.part.uniqueId="different";
    assert.equal((await f.read()).issue,"instance_incomplete");
    const g=fixture();
    let reads=0;
    g.eda.sys_FileManager.getDocumentSource=async()=>g.source()+(reads++?"\n":"");
    assert.equal((await g.read()).issue,"instance_changed");
    const h=fixture();
    h.eda.lib_Footprint.getGeometry=async()=>{h.footprint.pads[0].x++;return h.footprint;};
    assert.equal((await h.read()).issue,"instance_changed");
    const i=fixture();
    i.eda.lib_Device.get=async()=>{i.tab.tabId="other";return i.device;};
    assert.equal((await i.read()).issue,"page_changed");
});

test("explicit library conflicts exclude only the affected project geometry",async()=>{
    for(const field of ["symbol","footprint"]){
        const f=fixture();
        f[field].libraryUuid="origin";
        const out=await f.read();
        assert.equal(out.references[field].status,"identity_mismatch");
        assert.equal(field==="symbol"?out.symbol_pins:out.pads,null);
        assert.ok((field==="symbol"?out.pads:out.symbol_pins).length);
        assert.equal(out.pins[0].number,"01");
    }
});

test("a multi-unit device requires an exact unit, while a single unit may omit its echo",async()=>{
    const f=fixture();
    for(const unit of [null,"",undefined,"B"]){
        f.symbol.subPartName=unit;
        assert.equal((await f.read()).references.symbol.status,"unit_unresolved");
    }
    f.symbol.subPartName="A";
    for(const units of [["B"],["B","C"],["A","A"]]){
        f.device.subPartNames=units;
        assert.equal((await f.read()).symbol_pins,null);
    }
    f.device.subPartNames=["A"];
    delete f.symbol.subPartName;
    assert.equal((await f.read()).symbol_pins[0].number,"01");
});
