const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;

const body=name=>readFileSync(join(__dirname,"../../editor",name+".js"),"utf8");
const head=["pcb_guard","source_guard","pcb_source","pcb_netlist","board_compare_common","../board_compare/footprints","board_footprint_definition"].map(body);
const review=new AsyncFunction("req","uuid","eda","globalThis","friendlyName","version",
    [...head,"const readReviewObservation=async()=>{",body("board_compare_pcb"),"};",body("board_eco_review")].join("\n"));
const row=(type,id,b)=>JSON.stringify({type,id})+"||"+JSON.stringify(b)+"|";
const request={pcb_id:"pcb",board_id:"logical",schematic_id:"sch",page_id:"page",
    include_pad_assignments:true,include_footprints:true};
function fixture(){
    const doc={uuid:"pcb",tabId:"tab",documentType:3,parentProjectUuid:"demo"};
    const tree={parentBoardName:"Demo",parentProjectUuid:"demo"};
    const pcb={...tree,uuid:"pcb",name:"PCB"};
    const x={slot:"R1",version:1,report:"R1",rawUid:"uid",native:"R1",owner:"c",component:"c"};
    const source=()=>[
        row("DOCHEAD","doc",{docType:"PCB",uuid:"pcb",version:x.version++}),
        row("COMPONENT","c",{attrs:{"Unique ID":x.rawUid},locked:x.lock,x:4,y:2}),
        row("ATTR","a",{key:"Designator",parentId:x.owner,value:x.native,locked:x.attrLocked}),
        row("PAD_NET",JSON.stringify(["PAD_NET","c","1","p"]),{padNet:"SIG"}),
        ...(x.extra??[])
    ].join("\n");
    const part=()=>({
        getState_PrimitiveId:()=>x.component,getState_UniqueId:()=>"uid",
        getState_Designator:()=>x.slot,getState_PrimitiveLock:()=>false,
        getAllPins:()=>[{getState_PrimitiveId:()=>"cp",getState_PadNumber:()=>"1",
            getState_ParentComponentPrimitiveId:()=>"c",getState_Net:()=>x.net??"SIG",
            getState_Hole:()=>null,getState_Layer:()=>1,getState_Metallization:()=>false}],

    });
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:()=>doc},
        dmt_Board:{getAllBoardsInfo:()=>[{name:"Demo",uuid:"logical",parentProjectUuid:"demo"}]},
        dmt_Pcb:{getCurrentPcbInfo:()=>pcb,getAllPcbsInfo:()=>[pcb]},
        dmt_Schematic:{getAllSchematicsInfo:()=>[{...tree,uuid:"sch"}],
            getAllSchematicPagesInfo:()=>[{uuid:"page",parentSchematicUuid:"sch"}]},
        dmt_Project:{getCurrentProjectInfo:()=>({uuid:"demo",friendlyName:"demo"})},
        sys_FileManager:{getDocumentSource:source},
        pcb_PrimitiveComponent:{getAll:()=>[part()]},
        pcb_PrimitiveVia:{getAll:()=>[]},
        pcb_Net:{getNetlist:()=>["*PADS-PCB*","*PART*",x.report+" package","*NET*","*SIGNAL* SIG",x.report+".1","*END*"].join("\n")}
    };

    const call=need_source=>review({input:{...request,need_source}},"demo",eda,
        {crypto:webcrypto,TextEncoder},"demo","host");
    return {eda,x,doc,call};
}

test("the projected guard is repeatable across metadata ticks and raw backup never escapes a review", async()=>{
    const {call,x}=fixture();
    const first=await call(false);
    assert.equal(first.issue,undefined);
    assert.equal(first.tab_id,"tab");
    assert.equal(first.parent_count,1);
    assert.equal(first.source,undefined);
    assert.match(first.tree_digest,/^[0-9a-f]{64}$/);
    assert.match(first.guard,/^[0-9a-f]{64}$/);
    const forGuard=await call(true);
    assert.equal(forGuard.guard,first.guard);
    assert.equal(forGuard.revision,first.revision);
    assert.match(forGuard.source,/DOCHEAD/);
    x.slot=x.report=x.native="R9";
    const changed=await call(false);
    assert.notEqual(changed.revision,first.revision);
    assert.notEqual(changed.guard,first.guard);
    assert.equal(changed.tree_digest,first.tree_digest);
    assert.equal(changed.observation.parts[0].designator,"R9");
});
test("a tab change, unsteady source or lost parent is never used as a new projection",async()=>{
    for (const drift of ["tab","source","parent"]){
        const {call,eda,doc,x}=fixture();
        const read=eda.pcb_Net.getNetlist;
        eda.pcb_Net.getNetlist=()=>{
            if(drift==="tab")doc.tabId="elsewhere";
            if(drift==="source")x.extra=[row("TRACK","trace",{layer:1})];
            if(drift==="parent")eda.dmt_Schematic.getAllSchematicsInfo=()=>[];
            return read();
        };
        const denied=await call(true);
        assert.ok(denied.issue);
        assert.equal(denied.source,undefined);
        assert.equal(denied.guard,undefined);
    }
});
