const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;

const body=name=>readFileSync(join(__dirname,"../../editor",name+".js"),"utf8");
const head=["pcb_guard","source_guard","pcb_source","pcb_netlist","board_compare_common","../board_compare/footprints"].map(body);
const eco=new AsyncFunction("req","uuid","eda","globalThis","friendlyName","version",
    [...head,"const readEcoObservation=async()=>{",body("board_compare_pcb"),"};",body("board_eco")].join("\n"));
const row=(type,id,b)=>JSON.stringify({type,id})+"||"+JSON.stringify(b)+"|";
const request={pcb_id:"pcb",board_id:"logical",schematic_id:"sch",page_id:"page",
    change:{kind:"rename_designator",unique_id:"uid",from:"R1",to:"R9"},
    include_pad_assignments:true,include_footprints:true};
function fixture(){
    const doc={uuid:"pcb",tabId:"tab",documentType:3,parentProjectUuid:"demo"};
    const tree={parentBoardName:"Demo",parentProjectUuid:"demo"};
    const pcb={...tree,uuid:"pcb",name:"PCB"};
    const x={slot:"R1",lock:false,override:false,done:0,writes:0,version:1,
        report:"R1",rawUid:"uid",attrLocked:false,native:"R1",owner:"c",component:"c"};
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
        toAsync(){return this;},
        setState_Designator(value){x.writes++;x.pending=value;return this;},
        async done(){
            ++x.done;
            x.slot=x.pending;
            if(!x.lag)x.native=x.slot;
            if(!x.terminalLag)x.report=x.slot;
            if(x.loseTab)doc.tabId="other";
            if(x.transport)throw Error();
            return this;
        }
    });
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:()=>doc},
        dmt_Board:{getAllBoardsInfo:()=>[{name:"Demo",uuid:"logical",parentProjectUuid:"demo"}]},
        dmt_Pcb:{getCurrentPcbInfo:()=>pcb,getAllPcbsInfo:()=>[pcb]},
        dmt_Schematic:{getAllSchematicsInfo:()=>[{...tree,uuid:"sch"}],
            getAllSchematicPagesInfo:()=>[{uuid:"page",parentSchematicUuid:"sch"}]},
        dmt_Project:{getCurrentProjectInfo:()=>({uuid:"demo",friendlyName:"demo"})},
        sys_FileManager:{getDocumentSource:source},
        pcb_PrimitiveComponent:{getAll:()=>[part()],get:()=>{x.atLookup?.();return part();}},
        pcb_PrimitiveAttribute:{getAll:()=>[{getState_Key:()=>"Designator",getState_ParentPrimitiveId:()=>"c",
            getState_PrimitiveId:()=>"a",getState_Value:()=>x.slot,getState_PrimitiveLock:()=>false}]},
        pcb_PrimitiveVia:{getAll:()=>[]},
        pcb_Net:{getNetlist:()=>["*PADS-PCB*","*PART*",x.report+" package","*NET*","*SIGNAL* SIG",x.report+".1","*END*"].join("\n")}
    };
    const call=dispatch=>eco({input:{...request,dispatch}},"demo",eda,{crypto:webcrypto,TextEncoder},"demo","host");
    const preview=()=>call(undefined);
    const dispatch=r=>({tab_id:r.tab_id,guard:r.guard,expires:Math.trunc(Date.now()/1000)+60,version:"host",
        revision:r.revision,before:Object.fromEntries(Object.entries(r.before).reverse())});
    return {x,preview,dispatch,call,doc,eda};
}

test("preview reads only, apply edits one owner without saving; sorted request fields do not alter scope",async()=>{
    const a=fixture(),preview=await a.preview();
    assert.equal(preview.issue,undefined);
    assert.equal(preview.before.component_id,"c");
    assert.equal(preview.before.attribute_id,"a");
    assert.equal(preview.before.pads,1);
    assert.equal(preview.observation.parts[0].pins.find(p=>p.kind==="physical_pad").source_assignment.status,"agrees");
    assert.equal(a.x.writes,0);
    const reply=await a.call(a.dispatch(preview));
    assert.equal(reply.state,"verified");
    assert.equal(reply.saved,false);
    assert.equal(reply.other_evidence,preview.before.other_evidence);
    assert.match(reply.source,/"value":"R9"/);
    assert.deepEqual([a.x.writes,a.x.done],[1,1]);
});

test("unlocked getter is insufficient when the native UID, source owner, target or lock disagrees",async()=>{
    for(const patch of [{rawUid:"other"},{owner:"elsewhere"},{lock:true},{attrLocked:true},
        {extra:[row("ATTR","other",{key:"Designator",parentId:"elsewhere",value:"r9",locked:false})]}]){
        const a=fixture();
        Object.assign(a.x,patch);
        assert.ok((await a.preview()).issue);
        assert.equal(a.x.writes,0);
    }
});

test("stale guard, wrong tab and expired plans cannot invoke a setter",async()=>{
    for(const which of ["expired","guard","tab","identity","source"]){
        const a=fixture(),q=a.dispatch(await a.preview());
        if(which==="expired")q.expires=1;
        if(which==="guard")q.guard="b".repeat(64);
        if(which==="tab")q.tab_id="other";
        if(which==="identity")q.before.unique_id="other";
        if(which==="source")a.x.extra=[row("LINE","wire",{netName:"SIG"})];
        const r=await a.call(q);
        assert.equal(r.state,"rejected");
        assert.equal(a.x.writes,0);
    }
});

test("lost replies, tab changes, stale source and stale PADS never trigger a second rename",async()=>{
    for(const patch of [{transport:true},{loseTab:true},{lag:true},{terminalLag:true}]){
        const a=fixture(),q=a.dispatch(await a.preview());
        Object.assign(a.x,patch);
        const r=await a.call(q);
        assert.equal(r.state,"unknown");
        assert.equal(r.verified,false);
        assert.deepEqual([a.x.writes,a.x.done],[1,1]);
        assert.equal(Object.hasOwn(r,"source"),false);
    }
});

test("membership drift during the last component lookup prevents the first mutation",async()=>{
    for(const change of ["parent","siblings","page","pcb"]){
        const a=fixture(),q=a.dispatch(await a.preview()),{eda,x}=a;
        let lookups=0;
        x.atLookup=()=>{
            lookups++;
            const d=eda.dmt_Schematic;
            if(change==="parent"){
                const saved=d.getAllSchematicsInfo;
                d.getAllSchematicsInfo=async()=>{
                    const rows=await saved();
                    return [...rows,{...rows[0],uuid:"new-parent"}];
                };
            }
            if(change==="siblings" || change==="page")d.getAllSchematicPagesInfo=()=>[
                {uuid:"extra",parentSchematicUuid:"sch"},
                ...(change==="siblings"?[{uuid:"page",parentSchematicUuid:"sch"}]:[])
            ];
            if(change==="pcb")eda.dmt_Pcb.getAllPcbsInfo=()=>[];
        };
        const reply=await a.call(q);
        assert.equal(lookups,1);
        assert.equal(reply.state,"rejected");
        assert.deepEqual([x.writes,x.done],[0,0]);
    }
});
