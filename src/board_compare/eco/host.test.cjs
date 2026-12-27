const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;

const body=name=>readFileSync(join(__dirname,"../../editor",name+".js"),"utf8");
const head=["pcb_guard","source_guard","pcb_source","pcb_netlist","board_compare_common","../board_compare/footprints",
    "board_footprint_definition"].map(body);
const eco=new AsyncFunction("req","uuid","eda","globalThis","friendlyName","version",
    [...head,"const readEcoObservation=async()=>{",body("board_compare_pcb"),"};",body("board_eco_pad"),body("board_eco")].join("\n"));
const row=(type,id,b)=>JSON.stringify({type,id})+"||"+JSON.stringify(b)+"|";
const request={pcb_id:"pcb",board_id:"logical",schematic_id:"sch",page_id:"page",
    change:{kind:"rename_designator",unique_id:"uid",from:"R1",to:"R9"},
    include_pad_assignments:true,include_footprints:true};
function fixture(input=request){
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
    const call=dispatch=>eco({input:{...input,dispatch}},"demo",eda,{crypto:webcrypto,TextEncoder},"demo","host");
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

function padFixture(){
    const change={kind:"reassign_pad_net",unique_id:"uid",designator:"R1",number:"01",from:"SIG",to:"CLK"};
    const a=fixture({...request,change,check_project_footprints:true}),{eda,x}=a;
    Object.assign(x,{liveNet:"SIG",sourceNet:"SIG",padsNet:"SIG",globalNet:null,localId:"p",number:"01",
        contacts:[],checkContacts:[],names:["SIG","CLK"],package:"package",saves:0,conversions:0});
    const mapping=(n,local,net)=>row("PAD_NET",JSON.stringify(["PAD_NET","c",n,local]),{padNet:net});
    eda.sys_FileManager.getDocumentSource=()=>[
        row("DOCHEAD","doc",{docType:"PCB",uuid:"pcb",version:x.version++}),
        row("COMPONENT","c",{attrs:{"Unique ID":x.rawUid},locked:x.lock,x:4,y:2}),
        row("ATTR","a",{key:"Designator",parentId:x.owner,value:x.native,locked:x.attrLocked}),
        mapping("01",x.localId,x.sourceNet),mapping("1","a","SIG"),mapping("2","b","CLK"),
        ...(x.extra??[])
    ].join("\n");
    const pin=(n,id,net,target=false)=>({
        getState_PrimitiveType:()=>"ComponentPad",
        getState_PrimitiveId:()=>id,getState_ParentComponentPrimitiveId:()=>target?(x.pinOwner??"c"):"c",
        getState_PadNumber:()=>n,getState_Net:net,getState_PrimitiveLock:()=>target?!!x.padLock:false,
        getState_X:()=>target?(x.pinX??4.125):(n==="1"?100:200),getState_Y:()=>-1.25,getState_Pad:()=>["RECT",16,10,0],
        getState_Hole:()=>null,getState_Layer:()=>1,getState_Metallization:()=>false,
        getState_PadType:()=>0,getState_SpecialPad:()=>undefined,getState_HoleOffsetX:()=>0,getState_HoleOffsetY:()=>0,
        ...(target?x.targetGetters:n==="1"?x.neighborGetters:{}),
        async getConnectedPrimitives(centre){x.checkContacts.push(centre);return x.readContacts?.()??x.contacts;},
        toAsync(){
            ++x.conversions;
            let next;
            const handle=x.inPlace?this:{...this};
            if(x.lostAsyncOwner)delete handle.getState_ParentComponentPrimitiveId;
            return Object.assign(handle,{setState_Net(v){x.writes++;next=v;},async done(){
                ++x.done;x.liveNet=next;
                if(!x.staleSource)x.sourceNet=next;
                if(!x.stalePads)x.padsNet=next;
                if(x.after)x.after();
                if(x.transport)throw Error();
                if(x.lostDoneOwner)return {...this,getState_ParentComponentPrimitiveId:()=>undefined};
                return x.freshDone?pin(n,id,net,target):this;
            }});
        }
    });
    const pins=global=>[pin(x.number,global?(x.globalId??"cp"):"cp",
        ()=>global?(x.globalNet??x.liveNet):x.liveNet,true),
        pin("1","ca",()=>"SIG"),pin("2","cb",()=>"CLK")];
    const original=eda.pcb_PrimitiveComponent.getAll;
    const component=()=>({...original()[0],getState_PrimitiveLock:()=>!!x.nativeLock,
        getAllPins:()=>pins(false)});
    eda.pcb_PrimitiveComponent={getAll:()=>[component()],get:()=>{x.atLookup?.();return component();}};
    eda.pcb_PrimitivePad={getAll:()=>pins(true).map((p,i)=>{
        const global={...p,getState_PrimitiveType:()=>"Pad"};
        delete global.getState_ParentComponentPrimitiveId;
        delete global.toAsync;
        if(i===0)Object.assign(global,x.globalGetters);
        return global;
    })};
    eda.pcb_Net={getAllNetsName:()=>x.names,getNetlist:()=>["*PADS-PCB*","*PART*","R1 "+x.package,"*NET*",
        "*SIGNAL* SIG","R1.1"+(x.padsNet==="SIG"?" R1.01":""),
        "*SIGNAL* CLK","R1.2"+(x.padsNet==="CLK"?" R1.01":""),"*END*"].join("\n")};
    eda.pcb_Document={save:()=>{x.saves++;throw Error();}};
    return a;
}

test("single isolated pin retains its exact number, owner, other terminals and both networks",async()=>{
    const a=padFixture(),preview=await a.preview();
    assert.equal(preview.issue,undefined);
    assert.deepEqual([preview.before.pad_id,preview.before.number,preview.before.net,preview.before.contacts,
        preview.before.pad_locked,preview.before.designator],["cp","01","SIG",0,false,"R1"]);
    assert.deepEqual([a.x.writes,a.x.conversions],[0,0]);
    const r=await a.call(a.dispatch(preview));
    assert.deepEqual([r.state,r.pad_id,r.number,r.net,r.contacts,r.saved],["verified","cp","01","CLK",0,false]);
    assert.equal(r.other_evidence,preview.before.other_evidence);
    assert.deepEqual([a.x.writes,a.x.done,a.x.conversions,a.x.saves],[1,1,1,0]);
    assert.ok(a.x.checkContacts.length>=3 && a.x.checkContacts.every(v=>v===false));
});

test("pad source, contacts, locks, PADS, global pad and exact network identities must independently agree",async()=>{
    for(const patch of [{localId:"other"},{pinOwner:"other"},{number:"1"},{padsNet:"CLK"},{sourceNet:"CLK"},
        {contacts:[{}]},{contacts:null},{padLock:true},{nativeLock:true},{attrLocked:true},{globalNet:"CLK"},
        {globalId:"other"},{names:["SIG"]},{names:["SIG","CLK","CLK"]},{names:["SIG","sig","CLK"]},
        {names:["SIG","CLK","clk"]},{names:["sig","CLK"]},{names:["SIG","CLK"," clk "]},
        {extra:[row("PAD_NET",JSON.stringify(["PAD_NET","c","01","other"]),{padNet:"SIG"})]},
        {extra:[row("ATTR","u",{key:"Unique ID",parentId:"c",value:"other"})]}]){
        const a=padFixture();Object.assign(a.x,patch);
        assert.ok((await a.preview()).issue,JSON.stringify(patch));
        assert.equal(a.x.writes,0);
    }
});

test("an ordinary global Pad needs an exact geometry witness when it has no owner accessor",async()=>{
    for(const getters of [{getState_PrimitiveType:()=>"ComponentPad"},{getState_PrimitiveType:()=>"Via"},
        {getState_ParentComponentPrimitiveId:()=>"other"},{getState_ParentComponentPrimitiveId:()=>null},
        {getState_ParentComponentPrimitiveId:undefined},{getState_X:()=>4.1250000001},
        {getState_Y:()=>1.25},{getState_X:()=>NaN},{getState_Layer:()=>2},
        {getState_Pad:()=>["RECT",16,10,1]},{getState_Pad:()=>["OVAL",16,10]},
        {getState_Hole:()=>["ROUND",4]},{getState_Hole:()=>undefined},{getState_PrimitiveLock:()=>true}]){
        const a=padFixture();a.x.globalGetters=getters;
        assert.ok((await a.preview()).issue,Object.keys(getters).join());
        assert.equal(a.x.writes,0);
    }
    const a=padFixture();a.x.globalGetters={getState_PrimitiveType:()=>"ComponentPad",
        getState_ParentComponentPrimitiveId:()=>"c"};
    assert.equal((await a.preview()).issue,undefined);
});

test("only the owner-bound component handle may submit and confirm, in-place or cloned",async()=>{
    for(const inPlace of [false,true]){
        const a=padFixture();Object.assign(a.x,{inPlace,freshDone:!inPlace});
        const r=await a.call(a.dispatch(await a.preview()));
        assert.equal(r.state,"verified");
        assert.deepEqual([a.x.writes,a.x.done],[1,1]);
    }
    for(const [option,state,count] of [["lostAsyncOwner","rejected",0],["lostDoneOwner","unknown",1]]){
        const a=padFixture(),dispatch=a.dispatch(await a.preview());
        a.x[option]=true;
        assert.equal((await a.call(dispatch)).state,state);
        assert.deepEqual([a.x.writes,a.x.done],[count,count]);
    }
});

test("native contact count alone cannot clear a nearby pad on the same copper layer",async()=>{
    const ring={getState_Layer:()=>12,getState_Hole:()=>["ROUND",4,4],getState_Metallization:()=>true};
    for(const [extra,blocked] of [
        [{getState_X:()=>4.125},true],
        [{getState_X:()=>12},true],
        [{getState_X:()=>14.125},true],
        [{getState_X:()=>12,...ring},true],
        [{getState_X:()=>4.125,getState_Layer:()=>2},false],
        [{getState_X:()=>100,getState_Pad:()=>["POLYGON",[]]},false],
        [{getState_X:()=>4.125,getState_Pad:()=>["POLYGON",[]]},true]
    ]){
        const a=padFixture();a.x.neighborGetters=extra;
        assert.equal(Boolean((await a.preview()).issue),blocked);
        assert.equal(a.x.writes,0);
    }
    // A small off-center disk in the bore does not overlap the annular core.
    const a=padFixture();a.x.neighborGetters={...ring,getState_X:()=>5,getState_Pad:()=>["ELLIPSE",40,40],
        getState_Hole:()=>["ROUND",24]};
    assert.equal((await a.preview()).issue,undefined);
});

test("final native lookup detects contact, lock, declared net or document scope changes before dispatch",async()=>{
    for(const fn of [x=>{x.contacts=[{}];},x=>{x.nativeLock=true;},x=>{x.padLock=true;},
        x=>{x.padsNet="CLK";},x=>{x.attrLocked=true;},x=>{x.names=["CLK"];},x=>{x.pinX=10;},
        x=>{x.globalGetters={getState_X:()=>0};},(_,a)=>{a.doc.tabId="other";}]){
        const a=padFixture(),dispatch=a.dispatch(await a.preview());
        a.x.atLookup=()=>fn(a.x,a);
        const r=await a.call(dispatch);
        assert.notEqual(r.accepted,true);
        assert.deepEqual([a.x.writes,a.x.done,a.x.saves],[0,0,0]);
    }
    const a=padFixture(),dispatch=a.dispatch(await a.preview());
    a.x.atLookup=()=>{let passes=0;a.x.readContacts=()=>++passes===1?[]:[{}];};
    assert.equal((await a.call(dispatch)).state,"rejected");
    assert.deepEqual([a.x.writes,a.x.done],[0,0]);
    // The component handle still reports unlocked when the serialized record
    // changes while the last all-contact read is in flight.
    for(const change of [x=>{x.lock=true;},x=>{x.sourceNet="CLK";},
        (_,a)=>{a.eda.dmt_Schematic.getAllSchematicsInfo=()=>[];}]){
        const a=padFixture(),dispatch=a.dispatch(await a.preview());
        a.x.atLookup=()=>{let passes=0;a.x.readContacts=()=>{
            if(++passes===2)change(a.x,a);
            return [];
        };};
        assert.equal((await a.call(dispatch)).state,"rejected");
        assert.deepEqual([a.x.writes,a.x.done],[0,0]);
    }
});

test("partial pad readback or unrelated native PADS changes keep a dispatched result unknown",async()=>{
    for(const patch of [{staleSource:true},{stalePads:true},{transport:true},
        {after(x){x.package="changed-package";}},{after(x){x.contacts=[{}];}},{after(x){x.globalNet="SIG";}},
        {after(x){x.names.push("extra");}},{after(x){x.pinX=10;}},{after(x){x.names.push("clk");}}]){
        const a=padFixture(),dispatch=a.dispatch(await a.preview());
        Object.assign(a.x,patch);
        if(patch.after)a.x.after=()=>patch.after(a.x);
        const r=await a.call(dispatch);
        assert.equal(r.state,"unknown");assert.equal(r.verified,false);assert.equal(r.saved,false);
        assert.deepEqual([a.x.writes,a.x.done,a.x.saves],[1,1,0]);
    }
});
