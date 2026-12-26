const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {join}=require("node:path");
const code=["source_guard","page_commit","components","drawing","replace_part"].map(s=>fs.readFileSync(join(__dirname,"../editor",s+".js"),"utf8")).join("\n");
const bind=new Function("eda","page","uuid","setTimeout",code+"\nreturn {inspectReplacement,replacePart}");
const change={kind:"replace_part",id:"r",current_part:"C100",device_id:"target",expected_part:"C200"};
function fixture() {
    const page={name:"One",uuid:"A",parentSchematicUuid:"sch"};
    const pins=[{pinNumber:"1",x:10,y:20,noConnected:false},{pinNumber:"2",x:10,y:40,noConnected:false}];
    const device={uuid:"target",name:"Resistor",libraryUuid:"system",subPartNames:["U"],
        association:{symbol:{uuid:"s",libraryUuid:"system"},footprint:{uuid:"f",libraryUuid:"system"}},
        property:{supplierId:"C200"}};
    const current={primitiveId:"r",componentType:"part",designator:"R1",uniqueId:"one",
        supplierId:"C100",component:{uuid:"local1",name:"Original",libraryUuid:"system"},
        footprint:{name:"0603"},symbol:{name:"R"},subPartName:"U",addIntoBom:true,
        addIntoPcb:true,x:10,y:30,mirror:true,rotation:90};
    const counters={save:0,replace:0};
    const wires=[{primitiveId:"test",line:[10,20,40,20],net:"V"}];
    const config={};
    const eda={
        dmt_Schematic:{getAllSchematicPagesInfo:async()=>[page],getAllSchematicsInfo:async()=>[{uuid:"sch",name:"Top",parentProjectUuid:"project"}]},
        sys_FileManager:{getDocumentSource:async()=>
            '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"A"}|\n'+JSON.stringify([current,wires,config.other])},
        sch_PrimitiveWire:{getAll:async()=>wires},
        sch_PrimitiveComponent:{get:async()=>current,getAll:async()=>[current],getAllPinsByPrimitiveId:async()=>pins},
        sch_SourcePrimitiveComponent:{
            get:async()=>({ok:true,value:{...current,pins,properties:{"Unique ID":"one",Device:current.component.uuid,
                "Add into BOM":"yes","Convert to PCB":"yes","Supplier Part":current.supplierId}}}),
            replace:async input=>{
                assert.deepEqual(input,{projectId:"project",pageName:"One",schematicName:"Top",
                    primitiveId:"r",libraryUuid:"system",name:"Resistor"});
                counters.replace++;
                if(config.refused) return {ok:false,error:{code:"REPLACE_REJECTED"}};
                if(!config.stale) {
                    current.component={uuid:"local2",libraryUuid:"system",name:"Resistor"};
                    current.supplierId="C200";
                    if(config.lostContact) wires.length=0;
                }
                return {ok:true,value:{primitiveId:"r",designator:"R1"}};
            }
        },
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>device,search:async()=>[device]},
        lib_Symbol:{get:async()=>({name:"R"}),getGeometry:async()=>({pins:[{pinNumber:"1",x:-10,y:0},{pinNumber:"2",x:10,y:0}]})},
        lib_Footprint:{get:async()=>({name:"0603"})},
        sch_Document:{save:async()=>{counters.save++;if(config.changed)config.other=true;return !config.unsaved;}}
    };
    return {...bind(eda,page,"project",f=>f()),counters,config,pins,current,wires,device};
}
const yes=async()=>true;
test("source replacement preserves unique identity, placement, pin numbers and contacts",async()=>{
    const ctx=fixture();
    const {before}=await ctx.inspectReplacement(change);
    assert.equal(before.contacts.length,1);
    assert.equal(before.instance.part,"C100");
    assert.equal(before.candidate.part,"C200");
    assert.equal((await ctx.replacePart(change,JSON.parse(JSON.stringify(before)),yes)).state,"verified");
    assert.deepEqual(ctx.counters,{save:1,replace:1});
});
test("a changed contact, tab, pin or supplier code blocks replacement",async()=>{
    const ctx=fixture();
    const {before}=await ctx.inspectReplacement(change);
    assert.equal((await ctx.replacePart(change,before,async()=>false)).state,"rejected");
    ctx.wires.length=0;
    assert.equal((await ctx.replacePart(change,before,yes)).state,"rejected");
    ctx.pins[1].x=30;
    assert.equal((await ctx.inspectReplacement(change)).issue,"replacement_geometry");
    ctx.pins[1].noConnected=true;
    assert.equal((await ctx.inspectReplacement(change)).issue,"replacement_conflict");
    ctx.pins[1].noConnected=false;
    ctx.device.property.supplierId="C201";
    assert.equal((await ctx.inspectReplacement(change)).issue,"device_changed");
    assert.deepEqual(ctx.counters,{save:0,replace:0});
});
test("host decline, stale views and lost wires cannot be saved or cause a retry",async()=>{
    for(const [flag,state] of [["refused","rejected"],["stale","unknown"],["lostContact","unknown"],["unsaved","save_failed"]]){
        const ctx=fixture();
        ctx.config[flag]=true;
        const {before}=await ctx.inspectReplacement(change);
        const result=await ctx.replacePart(change,before,yes);
        assert.equal(result.state,state,flag);
        assert.deepEqual(ctx.counters,{replace:1,save:flag==="unsaved"?1:0});
    }
});

test("a post-save change does not become a verified replacement",async()=>{
    const ctx=fixture();
    ctx.config.changed=true;
    const {before}=await ctx.inspectReplacement(change);
    const result=await ctx.replacePart(change,before,yes);
    assert.equal(result.state,"unknown");
    assert.equal(result.phase,"after_save");
    assert.ok(result.saved && result.source_accepted && !result.verified);
    assert.deepEqual(ctx.counters,{replace:1,save:1});
});
