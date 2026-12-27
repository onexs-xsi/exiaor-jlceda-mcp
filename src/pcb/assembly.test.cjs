const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {webcrypto} = require("node:crypto");
const {inflateSync} = require("node:zlib");
const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
const script = ["pcb_guard","source_guard","../export/transfer","pcb_assembly"].map(name =>
    readFileSync(join(__dirname,"../editor",name+".js"),"utf8")).join("\n");
const execute = new AsyncFunction("eda","req","uuid","globalThis","CompressionStream",script);

function fixture() {
    let tab="tab", sourceCount=0, getCount=0;
    const events=[];
    const board={uuid:"board",parentProjectUuid:"project"};
    const component=(id,ref,side=1,include=true)=>({
        getState_PrimitiveId:()=>id,getState_PrimitiveType:()=>"Component",
        getState_Designator:()=>ref,getState_Layer:()=>side,getState_AddIntoBom:()=>include
    });
    const state={rows:[["COMPONENT","p",{layerId:1}],["ATTR","a",{parentId:"p",key:"Designator",value:"R1"}]],
        objects:[component("p","R1")],afterBom:()=>{},onRead:()=>{},onList:()=>{},
        bom:new Blob(["Designator,Qty\nR1,1"]),placement:new Blob(["Designator,X,Y\nR1,0,0"]),
        compression:CompressionStream};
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
            getBomFile:async(...args)=>{events.push(args);state.afterBom();return state.bom;},
            getPickAndPlaceFile:async(...args)=>{events.push(args);return state.placement;}
        }
    };
    return {state,events,component,switchTab:()=>{tab="other";},
        run:(extra={})=>execute(eda,{input:{pcb_id:"board",max_bytes:1024,native_bom:true,native_placement:true,...extra}},
            "project",{crypto:webcrypto},state.compression)};
}

test("same active board, independent component evidence, and original native in-memory tables",async()=>{
    const f=fixture(), r=await f.run();
    assert.deepEqual(r.parts,[{id:"p",designator:"R1",side:"top",in_bom:true,evidence:"id_and_designator"}]);
    assert.equal(r.pcb.id,"board");
    assert.match(r.revision,/^[0-9a-f]{64}$/);
    assert.equal(Buffer.from(r.bom,"base64").toString(),"Designator,Qty\nR1,1");
    assert.deepEqual(f.events,[["materials","csv"],["placement","csv","mm"]]);
});

test("large native tables round-trip together without file metadata or a second board identity",async()=>{
    const f=fixture(), max_bytes=3*1024*1024;
    f.state.rows[1][2].value="电阻1";
    f.state.objects=[f.component("p","电阻1")];
    const small=await f.run({native_bom:false,native_placement:false});
    const {pcb,...expected}=small;
    for (const [key,header] of [["bom","Designator,Qty\n电阻1,1"],["placement","Designator,X,Y\n电阻1,1,2"]]) {
        const data=Buffer.alloc(max_bytes,32);
        data.write(header);
        f.state[key]=Object.assign(new Blob([data]),{path:"synthetic-only/hidden.csv"});
        expected[key]=data.toString("base64");
    }
    const reply=await f.run({max_bytes});
    assert.deepEqual(Object.keys(reply).sort(),["bundle","pcb"]);
    assert.deepEqual(reply.pcb,pcb);
    assert.deepEqual(Object.keys(reply.bundle).sort(),["encoded","size","transfer"]);
    const {encoded,size,transfer}=reply.bundle;
    assert.equal(transfer.method,"zlib_base64");
    assert.ok(Number.isInteger(transfer.crc32));
    const bytes=inflateSync(Buffer.from(encoded,"base64"));
    assert.equal(bytes.length,size);
    assert.ok(size>8*1024*1024);
    assert.deepEqual(JSON.parse(bytes.toString("utf8")),expected);
});

test("compression unavailable never falls back to sending the oversized tables",async()=>{
    const f=fixture(), max_bytes=2*1024*1024;
    f.state.bom=f.state.placement=new Blob([Buffer.alloc(max_bytes)]);
    f.state.compression=undefined;
    const reply=await f.run({max_bytes});
    assert.deepEqual(Object.keys(reply).sort(),["issue","pcb"]);
    assert.equal(reply.issue,"transfer_unavailable");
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
