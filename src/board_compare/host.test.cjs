const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const build=(...files)=>new AsyncFunction("req","uuid","eda","globalThis",
    files.map(f=>readFileSync(join(__dirname,"../editor",f+".js"),"utf8")).join("\n"));
const capture=build("page","source_guard","board_compare_common","../board_compare/footprints","board_footprint_definition","board_parent_inventory","board_capture_schematic");
const compare=build("pcb_guard","source_guard","pcb_source","pcb_netlist","board_compare_common","../board_compare/footprints","board_footprint_definition","board_compare_pcb");
const input={board_id:"b",schematic_id:"s",page_id:"pg"};
const scope={crypto:webcrypto,TextEncoder};
test("only a uniquely identified loaded schematic instance supplies a scoped footprint reference",async()=>{
    const {e}=scene();
    const p={componentType:"part",designator:"U1",uniqueId:"id",footprint:{libraryUuid:"system",uuid:"fp",name:"not retained"}};
    e.sch_PrimitiveComponent.getAll=()=>[p];
    const r=await capture({input},"project",e,scope);
    const placed=r.observation.parts[0];
    assert.deepEqual(placed.footprint,{library_id:"system",id:"fp"});assert.equal(placed.uid_in_netlist,true);
    assert.doesNotMatch(JSON.stringify(placed),/not retained/);
    e.sch_PrimitiveComponent.getAll=()=>[];
    assert.equal((await capture({input},"project",e,scope)).observation.parts[0].footprint,undefined);
    e.sch_PrimitiveComponent.getAll=()=>[p];
    e.sch_Netlist.getNetlist=()=>JSON.stringify({projectId:"project",components:{one:{props:{Designator:"U1"},pinInfoMap:{}}}});
    const derived=(await capture({input},"project",e,scope)).observation.parts[0];
    assert.equal(derived.unique_id,"id");assert.equal(derived.uid_in_netlist,false);
    assert.equal(derived.footprint,undefined);
});
test("PCB reference collection retains only scoped IDs and detects a changed association",async()=>{
    const {e}=scene(true),q={input:{...input,pcb_id:"pcb",include_footprints:true}},part=e.pcb_PrimitiveComponent.getAll()[0];
    e.pcb_PrimitiveComponent.getAll=()=>[part];
    part.getState_Footprint=()=>({libraryUuid:"project-library",uuid:"local",name:"private extra"});
    const r=await compare(q,"project",e,scope);
    assert.deepEqual(r.observation.parts[0].footprint,{library_id:"project-library",id:"local"});
    assert.doesNotMatch(JSON.stringify(r),/private extra/);
    let i=0;part.getState_Footprint=()=>({libraryUuid:"lib",uuid:String(++i)});
    assert.equal((await compare(q,"project",e,scope)).issue,"board_changed");
});
test("a project clone can be corroborated only by exact local asset and library UUID, without looking up external libraries",async()=>{
    const {e}=scene(true),q={input:{...input,pcb_id:"pcb",include_footprints:true}},p=e.pcb_PrimitiveComponent.getAll()[0],requested=[];
    e.pcb_PrimitiveComponent.getAll=()=>[p];
    e.lib_LibrariesList={getProjectLibraryUuid:()=>"project-lib"};
    e.lib_Footprint={get:(id,lib)=>{requested.push([id,lib]);return {uuid:id,libraryUuid:lib};}};
    p.getState_Footprint=()=>({libraryUuid:"external",uuid:"cloned-id"});
    let r=await compare(q,"project",e,scope);
    assert.equal(r.observation.parts[0].footprint.project_reference_verified,undefined);
    assert.deepEqual(requested,[]);
    p.getState_Footprint=()=>({libraryUuid:"project-lib",uuid:"cloned-id"});
    r=await compare(q,"project",e,scope);
    assert.equal(r.observation.parts[0].footprint.project_reference_verified,true);
    assert.deepEqual(requested,[["cloned-id","project-lib"],["cloned-id","project-lib"]]);
    e.lib_Footprint.get=()=>({uuid:"wrong",libraryUuid:"project-lib"});
    r=await compare(q,"project",e,scope);
    assert.equal(r.observation.parts[0].footprint.project_reference_verified,undefined);
});
const header=(type,id,data)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|";
test("optional project definition reads require raw UID, unique placement/footprint and the current board library",async()=>{
    const {e}=scene(true),part=e.pcb_PrimitiveComponent.getAll()[0],requested=[];
    e.pcb_PrimitiveComponent.getAll=()=>[part];
    part.getState_Footprint=()=>({uuid:"fp",libraryUuid:"project"});
    e.dmt_Project={getCurrentProjectInfo:()=>({uuid:"project",teamUuid:"owner"})};
    e.lib_LibrariesList={getProjectLibraryUuid:()=>"project"};
    e.lib_Footprint={get:id=>({uuid:id,libraryUuid:"owner",libraryType:4}),
        getDocumentSource:(id,lib)=>{
            requested.push([id,lib]);
            return header("DOCHEAD","h",{uuid:id,docType:"FOOTPRINT"})+"\n"+header("PAD","p",{num:"1"});
        }};
    const probe=async(enabled,uid="id",fp="fp",extra=[])=>{
        e.sys_FileManager.getDocumentSource=()=>[header("DOCHEAD","h",{uuid:"pcb",docType:"PCB"}),
            header("COMPONENT","c",{attrs:{"Unique ID":uid}}),header("ATTR","r",{parentId:"c",key:"Designator",value:"U1"}),
            header("ATTR","f",{parentId:"c",key:"Footprint",value:fp}),...extra].join("\n");
        const r=await compare({input:{...input,pcb_id:"pcb",include_footprints:true,check_project_footprints:enabled}},"project",e,scope);
        assert.equal(r.observation?.project_definitions_requested,enabled);
        return r.observation.parts[0].footprint.project_definition_sha256;
    };
    assert.equal(await probe(false),undefined);
    assert.equal(await probe(true,"other"),undefined);
    assert.equal(await probe(true,"id","other"),undefined);
    assert.equal(await probe(true,"id","fp",[header("ATTR","g",{parentId:"c",key:"Footprint",value:"fp"})]),undefined);
    assert.deepEqual(requested,[]);
    assert.match(await probe(true),/^[0-9a-f]{64}$/);
    assert.deepEqual(requested,[["fp","project"],["fp","project"]]);
});
test("the project marker captures only typed exact metadata twice, without reading another library or geometry",async()=>{
    const {e}=scene(true),q={input:{...input,pcb_id:"pcb",include_footprints:true}};
    const p=e.pcb_PrimitiveComponent.getAll()[0],calls=[];
    e.pcb_PrimitiveComponent.getAll=()=>[p];
    p.getState_Footprint=()=>({libraryUuid:"project",uuid:"fp"});
    e.lib_LibrariesList={getProjectLibraryUuid:()=>"project"};
    let next=()=>({uuid:"fp",libraryType:"4",libraryUuid:"owner-a",name:"unneeded"});
    let geometryReads=0;
    e.lib_Footprint={get:(id,lib)=>{calls.push([id,lib]);return next();},
        getGeometry:()=>{geometryReads++;}};
    let result=await compare(q,"project",e,scope);
    assert.deepEqual(result.observation.parts[0].footprint,{library_id:"project",id:"fp",project_metadata_owner:{reported_id:"owner-a"}});
    assert.deepEqual(calls,[["fp","project"],["fp","project"]]);
    assert.doesNotMatch(JSON.stringify(result),/unneeded/);
    for(const delta of [{uuid:"other"},{libraryType:2},{libraryType:undefined},{libraryUuid:" bad "}]) {
        next=()=>({uuid:"fp",libraryType:4,libraryUuid:"owner-a",...delta});
        result=await compare(q,"project",e,scope);
        assert.ok(!Object.hasOwn(result.observation.parts[0].footprint,"project_metadata_owner"));
    }
    let round=0;
    next=()=>({uuid:"fp",libraryType:4,libraryUuid:++round===1?"owner-a":"owner-b"});
    assert.equal((await compare(q,"project",e,scope)).issue,"board_changed");
    assert.equal(geometryReads,0);
});
const schPart=(designator,uid)=>({props:{Designator:designator,"Unique ID":uid},pinInfoMap:{p:{number:"01",net:"电源"}}});
function scene(pcb=false){
    const doc={uuid:pcb?"pcb":"pg",tabId:"tab",documentType:pcb?3:1,parentProjectUuid:"project"};
    const sch={uuid:"s",parentBoardName:"Board",parentProjectUuid:"project"};
    const board={name:"Board",uuid:"b",parentProjectUuid:"project"};
    const p={uuid:"pcb",name:"PCB",parentBoardName:"Board",parentProjectUuid:"project"};
    const pg={uuid:"pg",parentSchematicUuid:"s"};
    const e={dmt_SelectControl:{getCurrentDocumentInfo:()=>doc},dmt_Board:{getAllBoardsInfo:()=>[board]},
        dmt_Pcb:{getCurrentPcbInfo:()=>p,getAllPcbsInfo:()=>[p]},dmt_Schematic:{getAllSchematicsInfo:()=>[sch],
            getAllSchematicPagesInfo:()=>[pg],getCurrentSchematicPageInfo:()=>pg},
        sys_FileManager:{getDocumentSource:()=>header("DOCHEAD","head",{uuid:doc.uuid,docType:pcb?"PCB":"SCH_PAGE"})+"\n"+
            (pcb?header("COMPONENT","c",{}):header("TEXT","comment",{}))},
        sch_PrimitiveComponent:{getAll:()=>[{componentType:"part",designator:"U1",uniqueId:"id"}]},
        sch_Netlist:{getNetlist:()=>JSON.stringify({projectId:"project",components:{c:schPart("U1","id")}})},
        pcb_Net:{getNetlist:()=>"*PADS-PCB*\n*PART*\nU1 package\n*NET*\n*SIGNAL* 电源\nU1.01\n*END*"},
        pcb_PrimitiveComponent:{getAll:()=>[{getState_PrimitiveId:()=>"c",getState_Designator:()=>"U1",
            getState_UniqueId:()=>"id",getAllPins:()=>[{getState_ParentComponentPrimitiveId:()=>"c",getState_PadNumber:()=>"01",
                getState_Net:()=>"电源",getState_Hole:()=>null,getState_Layer:()=>1,getState_Metallization:()=>false}]}]}};
    return {e,board,doc,sch};
}
test("capture bounds raw data, cross-checks project and never includes source in result",async()=>{
    const {e}=scene();
    const r=await capture({input},"project",e,scope);
    assert.equal(r.observation.parts[0].pins[0].number,"01");
    assert.equal(r.observation.scope,"project_or_parent_netlist");
    assert.doesNotMatch(JSON.stringify(r),/DOCHEAD|pinInfoMap|comment/);
    e.sch_Netlist.getNetlist=()=>JSON.stringify({projectId:"elsewhere",components:{}});
    assert.equal((await capture({input},"project",e,scope)).issue,"board_observation_unavailable");
});
test("other schematic data without positively matched parent identity is omitted",async()=>{
    const {e,sch}=scene();
    e.dmt_Schematic.getAllSchematicsInfo=()=>[sch,{...sch,uuid:"s2"}];
    e.sch_Netlist.getNetlist=()=>JSON.stringify({projectId:"project",schematicId:"s",components:{a:schPart("U1","id"),b:schPart("X8","other-id")}});
    const r=await capture({input},"project",e,scope);
    assert.equal(r.observation.scope,"loaded_parent_uid_subset");
    assert.equal(r.observation.omitted,1);
    assert.equal(r.footprint_codes,"R");
    assert.doesNotMatch(JSON.stringify(r),/X8|other-id/);
});
test("capture separates netlist identity, loaded instance and footprint diagnostics without disclosing lookup names",async()=>{
    const {e}=scene();
    const loaded=(designator,uniqueId)=>({componentType:"part",designator,uniqueId});
    const parts=[{...loaded("U1","a"),footprint:{libraryUuid:"lib",uuid:"fp"}},
        loaded("U2","derived"),loaded("U3","wrong"),loaded("U4","d"),loaded("U4","d"),
        {...loaded("U6","f"),get footprint(){throw Error("private detail");}},loaded("other-reference","g")];
    const components={seven:schPart("U7","g"),two:schPart("U2"),five:schPart("U5","e"),
        three:schPart("U3","c"),six:schPart("U6","f"),four:schPart("U4","d"),one:schPart("U1","a")};
    e.sch_Netlist.getNetlist=()=>JSON.stringify({projectId:"project",components});
    e.sch_PrimitiveComponent.getAll=()=>parts;
    const r=await capture({input},"project",e,scope);
    const codes={U1:"O",U2:"U",U3:"C",U4:"A",U5:"N",U6:"R",U7:"C"};
    assert.equal(r.footprint_codes,r.observation.parts.map(p=>codes[p.designator]).join(""));
    assert.ok(!Object.hasOwn(r.observation,"footprint_codes"));
    assert.doesNotMatch(JSON.stringify(r),/other-reference|private detail|wrong/);
});
test("a changed diagnosis alone does not modify the original capture projection",async()=>{
    const {e}=scene();
    e.sch_PrimitiveComponent.getAll=()=>[];
    const initial=await capture({input},"project",e,scope);
    assert.equal(initial.footprint_codes,"N");
    let reads=0;
    e.sch_PrimitiveComponent.getAll=()=>++reads===1?[]:[{componentType:"part",designator:"U1",uniqueId:"id"}];
    const changed=await capture({input},"project",e,scope);
    assert.equal(reads,2);
    assert.deepEqual(initial.observation,changed.observation);
    assert.ok(!Object.hasOwn(changed,"footprint_codes"));
});
test("independent PCB declarations and placed pads preserve leading zeroes",async()=>{
    const {e}=scene(true);
    const r=await compare({input:{...input,pcb_id:"pcb"}},"project",e,scope);
    assert.equal(r.observation.pads_part_table,true);
    assert.deepEqual(r.observation.parts[0].pins.map(p=>[p.kind,p.number]).sort(),[["pads_terminal","01"],["physical_pad","01"]]);
});
test("the native PowerPCB clock may advance without changing pin membership",async()=>{
    const {e}=scene(true),query={input:{...input,pcb_id:"pcb"}};
    let seconds=0;
    const pads=()=>["!PADS-POWERPCB-V9.0-MILS-CP936! Created by EasyEDA Pro V4.1.140",
        "*REMARK* Example -- 2025-07-01 11:23:0"+seconds++,"*REMARK*","",
        "*PART*       ITEMS","U1       symbol","*NET*","*SIGNAL* 电源","U1.01","*END*     OF ASCII OUTPUT FILE"].join("\r\n");
    e.pcb_Net.getNetlist=pads;
    const first=await compare(query,"project",e,scope);
    assert.equal(first.observation.pads_part_table,true);
    assert.equal(first.observation.parts[0].pins.find(p=>p.kind==="pads_terminal").number,"01");
    assert.doesNotMatch(JSON.stringify(first),/REMARK|Example|revision_input/);
    e.pcb_Net.getNetlist=()=>pads().replace("U1.01",seconds%2?"U1.02":"U1.01");
    assert.equal((await compare(query,"project",e,scope)).issue,"board_changed");
    const raw=pads();
    for(const invalid of [raw.replace("OF ASCII OUTPUT FILE","PARTIAL"),raw+"\nU1.02",
        raw.replace("*NET*","*REMARK*"),raw.replace("ITEMS","ITEMS U2"),
        raw.replace("*SIGNAL* 电源","*REMARK* ignored")]){
        e.pcb_Net.getNetlist=()=>invalid;
        assert.equal((await compare(query,"project",e,scope)).issue,"pcb_netlist_format");
    }
});
test("same raw netlist on another board or changed netlist on second sample is rejected",async()=>{
    const {e,board}=scene(true),query={input:{...input,pcb_id:"pcb"}};
    e.dmt_Board.getAllBoardsInfo=()=>[board,{...board,uuid:"other"}];
    assert.equal((await compare(query,"project",e,scope)).issue,"board_membership");
    e.dmt_Board.getAllBoardsInfo=()=>[board];
    let n=0;e.pcb_Net.getNetlist=()=>"*PADS-PCB*\n*NET*\n*SIGNAL* N"+n+++"\nU1.01\n*END*";
    assert.equal((await compare(query,"project",e,scope)).issue,"board_changed");
});
test("a page switch, altered source or duplicate netlist field cannot produce a capture",async()=>{
    const one=scene();
    one.e.sch_Netlist.getNetlist=()=>{
        one.doc.tabId="another-tab";
        return JSON.stringify({projectId:"project",components:{}});
    };
    assert.equal((await capture({input},"project",one.e,scope)).issue,"page_changed");
    const two=scene(),source=two.e.sys_FileManager.getDocumentSource;
    let n=0;
    two.e.sys_FileManager.getDocumentSource=()=>source()+"\n"+header("TEXT","changed",{x:n++});
    assert.equal((await capture({input},"project",two.e,scope)).issue,"board_changed");
    const three=scene();
    three.e.sch_Netlist.getNetlist=()=>'{"projectId":"project","components":{"c":{},"c":{}}}';
    assert.equal((await capture({input},"project",three.e,scope)).issue,"board_observation_unavailable");
});
test("unassigned non-plated board holes and ambiguous PADS members remain separate",async()=>{
    const {e}=scene(true),source=e.sys_FileManager.getDocumentSource;
    e.sys_FileManager.getDocumentSource=()=>source()+"\n"+header("PAD","mount",{
        layerId:12,plated:false,num:"",netName:"",hole:{holeType:"ROUND",height:12,width:12}
    });
    e.pcb_Net.getNetlist=()=>"*PADS-PCB*\n*PART*\nU1 package\nU2 package\n*NET*\n*SIGNAL* N\nU1.left.1 U2.2\n*END*";
    const r=await compare({input:{...input,pcb_id:"pcb"}},"project",e,scope);
    assert.deepEqual(r.observation.detached.map(x=>x.reason).sort(),[
        "opaque_terminal","pads_part_without_placement","unnumbered_board_hole","unplaced_terminal_owner"
    ]);
});
test("a source designator contradicting the placement getter prevents PADS terminal attachment",async()=>{
    const {e}=scene(true),source=e.sys_FileManager.getDocumentSource;
    e.sys_FileManager.getDocumentSource=()=>source()+"\n"+header("ATTR","ref",{
        key:"Designator",parentId:"c",value:"U8"
    });
    const r=await compare({input:{...input,pcb_id:"pcb"}},"project",e,scope);
    assert.equal(r.observation.parts[0].identity_conflict,true);
    assert.deepEqual(r.observation.parts[0].pins.map(p=>p.kind),["physical_pad"]);
    assert.equal(r.observation.detached[0].reason,"ambiguous_terminal_owner");
});

test("ECO binds the exact source owner and local ID, independently of matching logical pin numbers",async()=>{
    const {e}=scene(true),base=e.sys_FileManager.getDocumentSource,part=e.pcb_PrimitiveComponent.getAll()[0];
    const pin=part.getAllPins()[0];pin.getState_PrimitiveId=()=>"cP";
    part.getAllPins=()=>[pin];e.pcb_PrimitiveComponent.getAll=()=>[part];
    const via=id=>({getState_PrimitiveId:()=>id});
    e.pcb_PrimitiveVia={getAll:()=>[via("cV")]};
    const mapping=(owner,number,local,net)=>header("PAD_NET",JSON.stringify(["PAD_NET",owner,number,local]),{padNet:net});
    const viaOnly=mapping("c","V","V","GND"),agrees=mapping("c","01","P","电源");
    const read=async rows=>{
        e.sys_FileManager.getDocumentSource=()=>[base(),...rows].join("\n");
        const r=await compare({input:{...input,pcb_id:"pcb",include_pad_assignments:true}},"project",e,scope);
        assert.equal(r.issue,undefined);
        const pins=r.observation.parts[0].pins;
        assert.deepEqual(pins.map(x=>x.kind).sort(),["pads_terminal","physical_pad"]);
        return pins.find(x=>x.kind==="physical_pad").source_assignment;
    };
    assert.deepEqual(await read([agrees,viaOnly]),{status:"agrees",number:"01",net:"电源"});
    assert.deepEqual(await read([mapping("c","01","P","X")]),{status:"net_conflict",number:"01",net:"X"});
    assert.equal((await read([mapping("c",1,"P","电源")])).status,"number_conflict");
    assert.equal((await read([mapping("c","01","other","电源")])).status,"unverified");
    assert.equal((await read([agrees,agrees])).status,"ambiguous");
    assert.equal((await read([mapping("c","01","P",null)])).status,"unverified");
    e.pcb_PrimitiveVia.getAll=()=>[via("cP")];
    assert.equal((await read([agrees])).status,"ambiguous");
    delete e.pcb_PrimitiveVia;
    assert.equal((await read([agrees])).status,"unverified");
});
