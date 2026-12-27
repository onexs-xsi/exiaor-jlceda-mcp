const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");

const script=(guard,drc)=>new (async()=>{}).constructor("req","uuid","eda","globalThis",
    [guard,"source_guard","projection",drc].map(name=>readFileSync(join(__dirname,
        name==="projection"?"":"../../editor",name+".js"),"utf8")).join("\n"));
const schematic=script("page","drc"),pcb=script("pcb_guard","pcb_drc");
const source=(kind,body)=>JSON.stringify({type:"DOCHEAD"})+"||"+JSON.stringify({docType:kind,uuid:"d"})+"|\n"+body;
const globals={crypto:webcrypto,TextEncoder};
const run=(fn,host,input)=>fn({input:{offset:0,limit:32768,archive:true,...input}},"project",host,globals);
const active=type=>({getCurrentDocumentInfo:async()=>({documentType:type,uuid:"d",tabId:"t",parentProjectUuid:"project"})});

test("schematic archive retains every group in one bracketed check; resolves sheets uniquely and drops names",async()=>{
    const pages=[{uuid:"d",name:"Page A",parentSchematicUuid:"s"},{uuid:"d2",name:"Page B",parentSchematicUuid:"s"}];
    const calls=[];
    const groups=Array.from({length:125},(_,i)=>({rule:"connection",type:"floating",net:undefined,
        primitives:[{primitiveId:"pin-"+i,sheet:"Page B",name:"private-name"}]}));
    const eda={dmt_SelectControl:active(1),dmt_Schematic:{getCurrentSchematicPageInfo:async()=>pages[0],
        getAllSchematicPagesInfo:async()=>pages},sys_FileManager:{getDocumentSource:async()=>source("SCH_PAGE","")},
        sch_Drc:{check:async(strict,panel,details)=>{calls.push([strict,panel,details]);return details?groups:false;}}};
    const r=await run(schematic,eda,{page_id:"d"});
    assert.deepEqual(calls,[[true,false,true],[true,false,false],[true,false,true]]);
    assert.equal(r.items.length,125);
    assert.equal(r.next_offset,null);
    assert.deepEqual(r.items.at(-1),{rule:"connection",native_type:"floating",net:null,objects_complete:true,
        objects:[{id:"pin-124",sheet:"d2",verified:true,object_type:null,net:null}]});
    assert.equal(JSON.stringify(r).includes("private-name"),false);
    pages.push({uuid:"d3",name:"Page B",parentSchematicUuid:"s"});
    assert.equal((await run(schematic,eda,{page_id:"d"})).items[0].objects_complete,false);
    pages.pop();
    groups[0].extra={comment:"do not store"};
    assert.equal((await run(schematic,eda,{page_id:"d"})).items[0].objects_complete,false);
    let n=0;
    eda.dmt_Schematic.getAllSchematicPagesInfo=async()=>[pages[0],{...pages[1],uuid:"flip"+n++}];
    assert.equal((await run(schematic,eda,{page_id:"d"})).items[1].objects[0].verified,false);
});

test("PCB archive cross-checks source IDs, uniqueness, ownership and native type; never serializes full reports",async()=>{
    const record=(type,id,body={})=>JSON.stringify({type,id})+"||"+JSON.stringify(body)+"|";
    const body=[record("VIA","h",{netName:"GND"}),record("LINE","duplicate"),record("LINE","duplicate"),
        record("PAD","child",{parentId:"owner"}),record("POURED","derived"),record("LINE","wire",{netName:""})].join("\n");
    const ids=["h","duplicate","child","derived","human label","wire","h"];
    const rows=ids.map((obj1,i)=>({globalIndex:"private-index-"+i,ruleName:"gap",errorType:"clearance",obj1,
        ...(i===6?{obj1Type:"Pad"}:{}),explanation:"private explanation",position:{x:1,y:2}}));
    const report={state:"failed",failedItems:0,totalCount:rows.length,checkedAt:555,violations:rows};
    const calls=[];
    const eda={dmt_SelectControl:active(3),dmt_Pcb:{getCurrentPcbInfo:async()=>({uuid:"d",parentProjectUuid:"project"})},
        sys_FileManager:{getDocumentSource:async()=>{calls.push("source");return source("PCB",body);}},
        pcb_Drc:{checkDetailed:async()=>{calls.push("refresh");return report;},
            getDrcResult:async()=>{calls.push("readback");return report;}}};
    const r=await run(pcb,eda,{pcb_id:"d",mode:"run"});
    assert.deepEqual(calls,["source","refresh","readback","source"]);
    assert.deepEqual(r.items.map(x=>x.objects_complete),[true,false,false,false,false,true,false]);
    assert.deepEqual(r.items[0].objects,[{id:"h",sheet:null,object_type:"VIA",net:"GND",verified:true}]);
    assert.equal(r.items[5].objects[0].net,"");
    assert.match(r.archive_source_revision,/^[a-f0-9]{64}$/);
    assert.match(r.archive_result_digest,/^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(r).includes("private"),false);
    eda.pcb_Drc.getDrcResult=async()=>({...report,violations:rows.slice().reverse()});
    assert.equal((await run(pcb,eda,{pcb_id:"d",mode:"run"})).issue,"drc_result_changed");
});
