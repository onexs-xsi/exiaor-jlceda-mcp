const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const build=(...files)=>new AsyncFunction("req","uuid","eda","globalThis",
    files.map(f=>readFileSync(join(__dirname,"../editor",f+".js"),"utf8")).join("\n"));
const capture=build("page","source_guard","board_compare_common","board_capture_schematic");
const compare=build("pcb_guard","source_guard","pcb_source","pcb_netlist","board_compare_common","board_compare_pcb");
const input={board_id:"b",schematic_id:"s",page_id:"pg"};
const scope={crypto:webcrypto,TextEncoder};
const header=(type,id,data)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|";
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
    assert.doesNotMatch(JSON.stringify(r),/X8|other-id/);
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
