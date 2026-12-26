const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const code=["desktop","page","source_guard","drawing","connected","replace_part","recheck_part"]
    .map(name=>readFileSync(join(__dirname,name+".js"),"utf8")).join("\n");
const query=new AsyncFunction("eda","req","uuid","friendlyName",code);

function fixture(){
    const page={uuid:"page",name:"Page",parentSchematicUuid:"sch"};
    const current={uuid:"page",documentType:1,tabId:"tab",parentProjectUuid:"project"};
    const item={primitiveId:"new",componentType:"part",uniqueId:"uid",designator:"R1",
        component:{uuid:"placed",name:"device",libraryUuid:"system"},symbol:{name:"symbol"},
        footprint:{name:"0603"},supplierId:"C456",addIntoBom:true,addIntoPcb:true,
        subPartName:"A",x:0,y:20,rotation:0,mirror:false};
    const pins=[{primitiveId:"p",pinNumber:"01",x:10,y:20,noConnected:false}];
    const wire={primitiveId:"w",line:[10,20,30,20],net:"signal"};
    const source=[
        ["DOCHEAD",null,{uuid:"page",docType:"SCH_PAGE"}],
        ["COMPONENT","new",{x:0,y:-20,rotation:0,isMirror:false}],
        ["ATTR","a",{parentId:"new",key:"Designator",value:"R1"}],
        ["ATTR","b",{parentId:"new",key:"Unique ID",value:"uid"}],
        ["WIRE","w",{dots:[]}],
        ["LINE","l",{lineGroup:"w",startX:10,startY:-20,endX:30,endY:-20}],
        ["ATTR","n",{parentId:"w",key:"NET",value:"signal",valueVisible:true}]
    ].map(([type,id,data])=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|").join("\n");
    const input={id:"new",tab_id:"tab",page_id:"page",include_revision:true};
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>current},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>page,
            getAllSchematicPagesInfo:async()=>[page],
            getAllSchematicsInfo:async()=>[{uuid:"sch",name:"Top",parentProjectUuid:"project"}]},
        sys_FileManager:{getDocumentSource:async()=>source},
        sch_PrimitiveWire:{getAll:async()=>[wire]},
        sch_PrimitiveComponent:{get:async()=>item,getAll:async()=>[item],getAllPinsByPrimitiveId:async()=>pins},
        sch_SourcePrimitiveComponent:{get:async()=>({ok:true,value:{...item,pins,
            properties:{"Unique ID":"uid",Device:"placed","Supplier Part":"C456",
                "Add into BOM":"yes","Convert to PCB":"yes",private:"not returned"}}})}
    };
    return {read:()=>query(eda,{input},"project","Demo"),input,source,eda,wire};
}

test("replacement observation uses only current page getters and scopes contact evidence",async()=>{
    const f=fixture();
    const r=await f.read();
    assert.equal(r.revision_source,f.source);
    assert.deepEqual(r.instance.pins,[["01",10,20]]);
    assert.deepEqual(r.contacts,[["01","w","signal",10,20,30,20]]);
    assert.equal(r.routes[0].pins[0].component_id,"new");
    assert.ok(!JSON.stringify(r).includes("not returned"));
    f.wire.line=[10,20,50,20];
    const gap=await f.read();
    assert.equal(gap.instance.part,"C456");
    assert.equal(gap.contacts,null);
    assert.equal(gap.routes,null);
});

test("a different tab or a changing source cannot supply verified replacement observations",async()=>{
    const f=fixture();
    f.input.tab_id="other";
    assert.equal((await f.read()).issue,"page_changed");
    f.input.tab_id="tab";
    let n=0;
    f.eda.sys_FileManager.getDocumentSource=async()=>n++===0?f.source:f.source+"\n";
    assert.equal((await f.read()).issue,"revision_changed");
});
