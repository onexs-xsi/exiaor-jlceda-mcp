const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {webcrypto} = require("node:crypto");
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
const script = ["pcb_guard","source_guard","pcb_assembly"].map(name =>
    readFileSync(join(__dirname,"../editor",name+".js"),"utf8")).join("\n");
const execute = new AsyncFunction("eda","req","uuid","globalThis",script);

function fixture() {
    let tab="tab", sourceCount=0, getCount=0;
    const events=[];
    const board={uuid:"board",parentProjectUuid:"project"};
    const component=(id,ref,side=1,include=true)=>({
        getState_PrimitiveId:()=>id,getState_PrimitiveType:()=>"Component",
        getState_Designator:()=>ref,getState_Layer:()=>side,getState_AddIntoBom:()=>include
    });
    const state={rows:[["COMPONENT","p",{layerId:1}],["ATTR","a",{parentId:"p",key:"Designator",value:"R1"}]],
        objects:[component("p","R1")],afterBom:()=>{},onRead:()=>{},onList:()=>{}};
    const source=()=>{
        state.onRead(++sourceCount);
        return [[{type:"DOCHEAD"},{docType:"PCB",uuid:"board",updateTime:sourceCount}],
            ...state.rows.map(([type,id,d])=>[{type,id},d])].map(([h,b])=>
                JSON.stringify(h)+"||"+JSON.stringify(b)+"|").join("\n");
    };
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...board,tabId:tab,documentType:3})},
        dmt_Pcb:{getCurrentPcbInfo:async()=>board},
        sys_FileManager:{getDocumentSource:async()=>source()},
        pcb_PrimitiveComponent:{getAll:async()=>{state.onList(++getCount);return state.objects;}},
        pcb_ManufactureData:{
            getBomFile:async(...args)=>{events.push(args);state.afterBom();return new Blob(["Designator,Qty\nR1,1"]);},
            getPickAndPlaceFile:async(...args)=>{events.push(args);return new Blob(["Designator,X,Y\nR1,0,0"]);}
        }
    };
    return {state,events,component,switchTab:()=>{tab="other";},
        run:(extra={})=>execute(eda,{input:{pcb_id:"board",max_bytes:1024,native_bom:true,native_placement:true,...extra}},
            "project",{crypto:webcrypto})};
}

test("same active board, independent component evidence, and original native in-memory tables",async()=>{
    const f=fixture(), r=await f.run();
    assert.deepEqual(r.parts,[{id:"p",designator:"R1",side:"top",in_bom:true,evidence:"id_and_designator"}]);
    assert.equal(r.pcb.id,"board");
    assert.match(r.revision,/^[0-9a-f]{64}$/);
    assert.equal(Buffer.from(r.bom,"base64").toString(),"Designator,Qty\nR1,1");
    assert.deepEqual(f.events,[["materials","csv"],["placement","csv","mm"]]);
});

test("getter omissions, label collisions, and layer disagreements are explicit",async()=>{
    const f=fixture();
    f.state.rows.push(["COMPONENT","s",{layerId:1}],["ATTR","s-label",{parentId:"s",key:"Designator",value:"S1"}],
        ["ATTR","duplicate",{parentId:"p",key:"Designator",value:"R1"}]);
    f.state.objects=[f.component("p","R1",2),f.component("g","G1")];
    const r=await f.run({native_bom:false,native_placement:false});
    assert.deepEqual(r.parts.map(v=>[v.id,v.designator,v.side,v.evidence]),[
        ["g",null,null,"getter_only"],["p",null,null,"designator_unverified"],["s",null,null,"source_only"]]);
    assert.equal(r.bom,null);assert.equal(r.placement,null);assert.deepEqual(f.events,[]);
});

test("tab changes prevent the second file request; changing board or getter evidence rejects the capture",async()=>{
    const changedTab=fixture();
    changedTab.state.afterBom=changedTab.switchTab;
    assert.equal((await changedTab.run()).issue,"pcb_changed");
    assert.deepEqual(changedTab.events,[["materials","csv"]]);
    const changedSource=fixture();
    changedSource.state.onRead=n=>{if(n===3) changedSource.state.rows.push(["TEXT","t",{text:"changed"}]);};
    assert.equal((await changedSource.run()).issue,"assembly_source");
    const changedGetter=fixture();
    changedGetter.state.onList=n=>{if(n===2) changedGetter.state.objects=[changedGetter.component("p","R1",1,false)];};
    assert.equal((await changedGetter.run()).issue,"assembly_inventory");
});

test("a confirmed empty designator stays distinct from an unavailable getter",async()=>{
    const f=fixture();
    f.state.rows=[["COMPONENT","a",{layerId:1}],["COMPONENT","b",{layerId:1}]];
    const a=f.component("a",undefined), b=f.component("b",undefined);
    delete b.getState_Designator;
    f.state.objects=[a,b];
    const r=await f.run({native_bom:false,native_placement:false});
    assert.deepEqual(r.parts.map(p=>p.evidence),["unassigned_designator","designator_unverified"]);
});
