const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const script=name=>readFileSync(join(__dirname,"..","editor",name),"utf8");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const read=new Async("eda","req","uuid",["page.js","source_guard.js","substitution.js"].map(script).join("\n"));
function fixture(){
    const doc={uuid:"s",parentProjectUuid:"pr",documentType:1,tabId:"tab"};
    const placed={primitiveId:"part",componentType:"part",x:100,y:-50,rotation:90,mirror:true,
        designator:"U1",supplierId:"C1",subPartName:"A",addIntoBom:true,addIntoPcb:false};
    const device={uuid:"dev",libraryUuid:"system",name:"Device",property:{supplierId:"C2",addIntoPcb:true},
        subPartNames:["A"],association:{symbol:{uuid:"sym",libraryUuid:"system",name:"Symbol"},
            footprint:{uuid:"fp",libraryUuid:"system",name:"Package"}}};
    const args={id:"part",device_id:"dev",expected_part:"C2",page_id:"s",view:"summary"};
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"s",name:"Sheet"})},
        sys_FileManager:{getDocumentSource:async()=>'{"type":"DOCHEAD"}||{"uuid":"s","docType":"SCH_PAGE"}|\n{"type":"WIRE"}||{}|'},
        sch_PrimitiveComponent:{get:async()=>placed,getAll:async()=>[placed,{componentType:"part",primitiveId:"other"}],
            getAllPinsByPrimitiveId:async id=>id==="part"?[{primitiveId:"p1",pinNumber:"1",x:100,y:-48,noConnected:true}]:
                [{primitiveId:"p2",pinNumber:"IN",x:104,y:-48}]},
        sch_PrimitiveWire:{getAll:async()=>[{primitiveId:"wire",net:"N",line:[99,-48,100,-48,104,-50,104,-45]}]},
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>device},
        lib_Symbol:{getGeometry:async(id,library,unit)=>{assert.deepEqual([id,library,unit],["sym","system","A"]);
            return {uuid:"sym",subPartName:"A",pins:[{pinId:"new",pinNumber:"1",x:2,y:4}]};}},
        lib_Footprint:{getGeometry:async()=>({uuid:"fp",pads:[{padNumber:"1"}]})}
    };
    return {eda,doc,device,args,run:()=>read(eda,{input:args},"pr")};
}
test("rotate, then mirror, then translate before checking wire and other-pin contacts",async()=>{
    const f=fixture(),data=await f.run();
    assert.deepEqual(data.live[0].local,[2,0]);
    assert.deepEqual(data.proposed[0].at,[104,-48]);
    assert.deepEqual(data.proposed[0].relative,[4,2]);
    assert.equal(data.placed.bom,true);
    assert.equal(data.candidate.pcb,true);
    assert.deepEqual(data.contacts.map(c=>c.kind),["wire_endpoint","wire_segment","other_part_pin"]);
});
test("unselected units and unavailable library references do not invent pin geometry",async()=>{
    const f=fixture();
    f.device.subPartNames=["A","B"];
    let result=await f.run();
    assert.equal(result.proposed,null);
    assert.ok(result.reasons.includes("select_candidate_sub_part"));
    f.args.sub_part="B";
    f.device.association.symbol.libraryUuid="private-library";
    f.eda.lib_Symbol.getGeometry=async()=>assert.fail("wrong library");
    result=await f.run();
    assert.equal(result.proposed,null);
    assert.ok(result.reasons.includes("no_system_symbol_association"));
});
test("metadata-only views omit page-wide geometry calls and mismatched part codes reject",async()=>{
    const f=fixture();
    f.args.view="fields";
    f.eda.sch_PrimitiveWire.getAll=async()=>assert.fail("unused wire query");
    assert.equal((await f.run()).contact_scope,undefined);
    f.args.expected_part="C3";
    assert.equal((await f.run()).issue,"device_changed");
    f.doc.tabId="tab2";
    f.args.page_id="other";
    assert.equal((await f.run()).issue,"page_changed");
});
