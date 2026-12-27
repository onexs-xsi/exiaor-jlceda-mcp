"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const AsyncFunction=(async()=>{}).constructor;
const run=new AsyncFunction("eda","req","uuid",["page","source_guard","page_evidence","drawing","connected","connection_plan"]
    .map(name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8")).join("\n"));
const terminal=component_id=>({component_id,pin_id:"local",number:"01"});
const pair=(from,to,net)=>({kind:"connect_pins",from:terminal(from),to:terminal(to),net});
const links=[pair("A","B","SIG_A"),pair("C","D","SIG_B")];
function fixture(positions=[[0,5],[30,5],[0,20],[30,20]]){
    const partRows=positions.map(([x,y],i)=>({componentType:"part",primitiveId:String.fromCharCode(65+i),
        x:x-1,y,rotation:0,mirror:false,designator:"U"+(i+1),uniqueId:"unique"+i,
        component:{uuid:"device"},symbol:{uuid:"symbol"},subPartName:"one"}));
    const pins=Object.fromEntries(partRows.map((p,i)=>[p.primitiveId,[{primitiveId:"local",pinNumber:"01",
        x:positions[i][0],y:p.y,noConnected:false}]]));
    const wires=[],pages=[{uuid:"sheet",parentSchematicUuid:"root"}],extra=[],calls=[];
    let tab="tab",readCount=0,afterGet=null;
    const text=(type,id,data)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|";
    const getSource=()=>{
        const rows=[text("DOCHEAD","head",{uuid:"sheet",docType:"SCH_PAGE"})];
        for(const c of partRows)rows.push(text("COMPONENT",c.primitiveId,{x:c.x,y:-c.y,rotation:0,isMirror:false}),
            text("ATTR","D"+c.primitiveId,{parentId:c.primitiveId,key:"Designator",value:c.designator}));
        for(const w of wires){
            rows.push(text("WIRE",w.primitiveId,{}),text("ATTR","n"+w.primitiveId,{parentId:w.primitiveId,key:"NET",value:w.net}));
            for(let i=0;i<w.line.length;i+=4){
                const [x,y,u,v]=w.line.slice(i,i+4);
                rows.push(text("LINE",w.primitiveId+"-"+i,{lineGroup:w.primitiveId,startX:x,startY:-y,endX:u,endY:-v}));
            }
        }
        return rows.concat(extra).join("\n");
    };
    const eda={dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:"sheet",documentType:1,parentProjectUuid:"project",tabId:tab})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>pages[0],getAllSchematicPagesInfo:async()=>pages},
        sys_FileManager:{getDocumentSource:async()=>{if(++readCount===2)afterGet?.();return getSource();}},
        sch_Document:{save:()=>calls.push("save")},sch_PrimitiveWire:{getAll:async()=>wires,create:()=>calls.push("create")},
        sch_PrimitiveComponent:{getAll:async()=>partRows,getAllPinsByPrimitiveId:async id=>pins[id]}};
    return {pins,wires,pages,calls,extra,text,changeTab:()=>{tab="other";},onSecondSource:fn=>{afterGet=fn;},
        inspect:(connections=links,completed_ids=[])=>run(eda,{input:{connections,completed_ids,page_id:"sheet"}},"project")};
}

test("local pin IDs reused on different components resolve uniquely; an explicitly bound prefix must match the source and the remaining routes",async()=>{
    const f=fixture(),a=await f.inspect();
    assert.deepEqual(a.steps.map(s=>s.status),["pending","pending"]);
    assert.deepEqual(a.steps[0].before.wire.points,[[0,5],[30,5]]);
    f.wires.push({primitiveId:"w",net:"SIG_A",line:[30,5,0,5]});
    assert.equal((await f.inspect()).steps[0].reason,"net_already_observed");
    assert.deepEqual((await f.inspect(links,["w"])).steps.map(s=>s.status),["bound","pending"]);
    assert.equal((await f.inspect(links,["other"])).steps[0].status,"blocked");
    f.extra.push(f.text("ATTR","linked",{key:"Relevance",parentId:"w",value:'["other"]'}));
    assert.equal((await f.inspect(links,["w"])).steps[0].reason,"bound_wire_mismatch");
    f.extra.pop();
    f.wires[0].line=[0,5,29,5];
    assert.equal((await f.inspect(links,["w"])).steps[0].reason,"bound_wire_mismatch");
    assert.deepEqual(f.calls,[]);
});
test("pin-owned flags with a shared local ID block just the affected route",async()=>{
    const f=fixture(), attr={parentId:"local",key:"NO_CONNECT",pinNumber:"01",x:0,y:-5};
    f.extra.push(f.text("ATTR","nc",{...attr,value:"yes"}));
    const states=async()=> (await f.inspect()).steps.map(s=>s.status);
    assert.deepEqual(await states(),["blocked","pending"]);
    f.extra[0]=f.text("ATTR","nc",{...attr,value:"no"});
    assert.deepEqual(await states(),["pending","pending"]);
    f.extra.push(f.text("ATTR","duplicate",{...attr,value:"no"}));
    assert.deepEqual(await states(),["blocked","pending"]);
    assert.deepEqual(f.calls,[]);
});
test("half-grid checklist binds only exact segments and still detects intersections",async()=>{
    const f=fixture([[0.5,-5.5],[30.5,5.5],[0,20],[30,20]]);
    const edits=[{...links[0],first_axis:"y"},links[1]];
    const pending=await f.inspect(edits);
    assert.deepEqual(pending.steps[0].before.wire.points,[[0.5,-5.5],[0.5,5.5],[30.5,5.5]]);
    f.wires.push({primitiveId:"w",net:"SIG_A",line:[0.5,-5.5,0.5,5.5,0.5,5.5,30.5,5.5]});
    assert.deepEqual((await f.inspect(edits,["w"])).steps.map(s=>s.status),["bound","pending"]);
    f.wires[0].line[6]=30;
    assert.equal((await f.inspect(edits,["w"])).steps[0].reason,"bound_wire_mismatch");
    f.wires.length=0;
    f.pins.A[0].x=0.25;
    assert.equal((await f.inspect(edits)).steps[0].reason,"pin_or_path_unverified");
    const cross=fixture([[0.5,5.5],[30,5.5],[15.5,0],[15.5,11]]);
    assert.deepEqual((await cross.inspect()).steps.map(s=>s.reason),["requested_paths_touch","requested_paths_touch"]);
    assert.deepEqual([...f.calls,...cross.calls],[]);
});
test("perpendicular requested paths cross away from all pins; both steps identify each other",async()=>{
    const f=fixture([[0,4],[30,4],[15,-6],[15,11]]);
    const result=await f.inspect();
    assert.deepEqual(result.steps.map(s=>[s.status,s.reason,s.conflicts_with]),[
        ["blocked","requested_paths_touch",[1]],["blocked","requested_paths_touch",[0]]]);
    assert.deepEqual(f.calls,[]);
});
test("an unnumbered sibling pin stays a geometric obstacle without preventing use of another numbered pin",async()=>{
    const f=fixture(),extra={primitiveId:"mount",pinNumber:"",x:100,y:100,noConnected:false};
    f.pins.A.push(extra);
    assert.deepEqual((await f.inspect()).steps.map(r=>r.status),["pending","pending"]);
    // The other net's requested route passes through (15,20).
    Object.assign(extra,{x:15,y:20});
    const r=await f.inspect();
    assert.equal(r.steps[1].reason,"pin_or_path_unverified");
    assert.equal(r.steps[0].status,"pending");
    Object.assign(extra,{x:0,y:5,noConnected:true});
    assert.equal((await f.inspect()).steps[0].reason,"pin_or_path_unverified");
    assert.deepEqual(f.calls,[]);
});
test("explicitly routed bends are checked against existing wires, third pins, no-connects, aliases and missing source records",async()=>{
    const edits=[{...links[0],first_axis:"x"}],f=fixture([[0,5],[25,15],[8,40],[31,41]]);
    assert.deepEqual((await f.inspect(edits)).steps[0].before.wire.points,[[0,5],[25,5],[25,15]]);
    f.wires.push({primitiveId:"neighbor",net:"OTHER",line:[9,3,9,7]});
    assert.equal((await f.inspect(edits)).steps[0].reason,"existing_wire_contact");
    f.wires.pop();
    f.pins.C[0].x=10; f.pins.C[0].y=5;
    assert.equal((await f.inspect(edits)).steps[0].reason,"pin_or_path_unverified");
    f.pins.C[0].y=40; f.pins.A[0].noConnected=true;
    assert.equal((await f.inspect(edits)).steps[0].status,"blocked");
    f.pins.A[0].noConnected=false; f.wires.push({primitiveId:"alias",net:"sig_a",line:[90,0,92,0]});
    assert.equal((await f.inspect(edits)).steps[0].reason,"net_already_observed");
    f.wires.pop(); f.extra.push(f.text("WIRE","source-only",{}));
    assert.equal((await f.inspect(edits)).issue,"connections_unavailable");
    assert.deepEqual(f.calls,[]);
});
test("wrong scope, changing tab and independently changing getter positions cannot produce a stable plan",async()=>{
    const sibling=fixture();
    sibling.pages.push({uuid:"other",parentSchematicUuid:"root"});
    assert.equal((await sibling.inspect()).issue,"connections_unavailable");
    const switched=fixture();switched.onSecondSource(switched.changeTab);
    assert.equal((await switched.inspect()).issue,"page_changed");
    const moved=fixture();moved.onSecondSource(()=>{moved.pins.A[0].x=1;});
    assert.equal((await moved.inspect()).issue,"connections_changed");
    const invalid=fixture();invalid.pins.A[0].pinNumber={number:"01"};
    assert.equal((await invalid.inspect()).issue,"connections_unavailable");
    assert.deepEqual([...sibling.calls,...switched.calls,...moved.calls,...invalid.calls],[]);
});
