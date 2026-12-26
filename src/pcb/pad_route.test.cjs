const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const AsyncFunction=(async()=>{}).constructor;
const script=["pcb_guard","pcb_source","pcb_pad_route"]
    .map(name=>readFileSync(join(__dirname,"..","editor",name+".js"),"utf8")).join("\n");
const run=new AsyncFunction("req","uuid","eda",script);
const pad=(id,owner,number,x,y)=>({
    getState_PrimitiveId:()=>id,getState_ParentComponentPrimitiveId:()=>owner,
    getState_PadNumber:()=>number,getState_X:()=>x,getState_Y:()=>y,getState_Net:()=>"N",getState_Layer:()=>1
});
function fixture(){
    const doc={documentType:3,parentProjectUuid:"project",uuid:"board",tabId:"t"};
    const pins=[pad("Up1","U","01",1.5,2),pad("Up2","U",2,30,-4)];
    const q={pcb_id:"board",net:"N",layer:1,start_pad:{component_id:"U",pad_id:"Up1"},end_pad:{component_id:"U",pad_id:"Up2"}};
    let reads=0;
    const part={getState_PrimitiveId:()=>"U",getAllPins:async()=>{reads++;return pins;}};
    const api={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc})},
        dmt_Pcb:{getCurrentPcbInfo:async()=>({uuid:"board",parentProjectUuid:"project"})},
        pcb_PrimitiveComponent:{get:async id=>id==="U"?part:null}};
    return {q,api,part,pins,doc,reads:()=>reads,read:()=>run({input:q},"project",api)};
}
test("both coordinates on one instance are read once with full native IDs and exact pad numbers",async()=>{
    const f=fixture(),r=await f.read();
    assert.equal(f.reads(),1);assert.equal(r.pcb.id,"board");assert.equal(r.tab,"t");
    assert.deepEqual(r.start_pad,{...f.q.start_pad,number:"01",at:{x:1.5,y:2}});
    assert.deepEqual(r.end_pad,{...f.q.end_pad,number:"2",at:{x:30,y:-4}});
});
test("a wrong owner, duplicate ID, unknown coordinate, net or layer supplies no coordinates",async()=>{
    const cases=[
        [f=>f.q.start_pad.pad_id="p1","pad_route_id"],
        [f=>f.q.start_pad.component_id="missing","pad_route_owner"],
        [f=>f.pins[0].getState_ParentComponentPrimitiveId=()=>"J","pad_route_id"],
        [f=>f.pins.push(f.pins[0]),"pad_route_id"],
        [f=>f.pins[0].getState_X=()=>Infinity,"pad_route_unavailable"],
        [f=>f.pins[0].getState_PadNumber=()=>"","pad_route_unavailable"],
        [f=>f.q.net="different","pad_route_net"],
        [f=>f.q.layer=2,"pad_route_layer"]
    ];
    for(const [change,issue] of cases){
        const f=fixture();change(f);const r=await f.read();
        assert.equal(r.issue,issue);assert.ok(!r.start_pad&&!r.end_pad);
    }
});
test("a change of PCB or tab while the getter runs discards both centers",async()=>{
    const f=fixture();f.part.getAllPins=async()=>{f.doc.tabId="different";return f.pins;};
    assert.deepEqual(await f.read(),{issue:"pcb_changed"});
});
