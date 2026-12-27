const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const script=new AsyncFunction("eda","req","uuid","friendlyName","globalThis",
    ["desktop","page","source_guard","drawing","library_create_scope","library_create_read",
        "library_link_read","library_place","placement_check"].map(s=>readFileSync(join(__dirname,s+".js"),"utf8")).join("\n"));
const line=(type,id,row)=>JSON.stringify({type,id})+"||"+JSON.stringify(row)+"|\n";
const head=(docType,uuid)=>line("DOCHEAD",undefined,{uuid,docType});

function fixture(){
    const q={library_id:"project",page_id:"page",tab:"tab",primitive_id:"p",designator_template:"J?",
        x:20.5,y:-10,rotation:90,mirror:false,terminal_count:1,device_id:"d",symbol_id:"s",footprint_id:"f",
        name:"测试端子",readback_sha256:"a".repeat(64)};
    const ref=(uuid,libraryUuid="")=>({uuid,libraryUuid,name:q.name});
    const symbol={...ref("s","team"),type:2,subPartNames:["端子.1"]};
    const fp=ref("f","team");
    const device={...ref("d","demo"),symbol:ref("s","demo"),footprint:ref("f","demo"),
        symbolUuid:"s",footprintUuid:"f",otherProperty:{Designator:"J?",Symbol:"s",Footprint:"f",
            "Add into BOM":"yes","Convert to PCB":"yes"}};
    const fields={Device:"d",Symbol:"s",Footprint:null,"Unique ID":"",Designator:null,
        "Add into BOM":"yes","Convert to PCB":"yes"};
    const raw=head("SYMBOL","s")+line("PART","unit",{title:"端子.1"})+
        line("RECT","body1",{dotX1:-20,dotX2:20,dotY1:-25,dotY2:25})+
        line("PIN","pin1",{partId:"unit"})+line("ATTR","a",{key:"Pin Number",value:"01",parentId:"pin1"});
    const worker=(item,source,geometry)=>({
        search:async(_,lib)=>lib==="project"?[item]:[],
        get:async(id,lib)=>{
            if(item===device)throw Error("detail unavailable");
            return id===item.uuid && lib==="project"?item:null;
        },
        getDocumentSource:async()=>source,
        getGeometry:async()=>({uuid:item.uuid,...geometry})
    });
    const component={primitiveId:"p",componentType:"part",component:ref("d"),symbol:ref("s"),footprint:ref("f"),
        uniqueId:"",designator:"J?",x:20.5,y:-10,rotation:90,mirror:false,addIntoBom:true,addIntoPcb:true,subPartName:"unit"};
    const native={...fields,Designator:"J?",Footprint:"f"};
    const pin={primitiveId:"pin",pinNumber:"01",x:20.5,y:-40};
    const s={component,native,pin,q,partId:"unit",fields};
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"demo",friendlyName:"测试",teamUuid:"team"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:"page",parentProjectUuid:"demo",documentType:1,tabId:"tab"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"page"})},
        sys_FileManager:{getDocumentSource:async()=>head("SCH_PAGE","page")+
            line("COMPONENT","p",{partId:s.partId,x:20.5,y:10,rotation:90,isMirror:false})+
            Object.entries(fields).map(([key,value],i)=>line("ATTR","a"+i,{key,value,parentId:"p"})).join("")},
        sch_PrimitiveComponent:{getAll:async()=>[component],get:async id=>id==="p"?component:null,
            getAllPinsByPrimitiveId:async id=>id==="p"?[pin]:[]},
        sch_PrimitiveAttribute:{getAll:async()=>Object.entries(native).map(([key,value])=>({key,value,parentPrimitiveId:"p"}))},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>"project",getSystemLibraryUuid:async()=>"system"},
        lib_Symbol:worker(symbol,raw,{pins:[{pinNumber:"01",x:-30,y:0}]}),
        lib_Footprint:worker(fp,head("FOOTPRINT","f")+line("PAD","p1",{num:"01"}),{pads:[{padNumber:"01"}]}),
        lib_Device:worker(device)
    };
    return Object.assign(s,{eda,run:()=>script(eda,{input:q},"demo","测试",{crypto:webcrypto})});
}
test("empty owners and pending annotation are explicit, raw PART ID binds the observed project unit",async()=>{
    const f=fixture(),v=await f.run();
    assert.equal(v.instance,"present");
    assert.equal(v.pose_state,"matches");
    assert.equal(v.annotation,"pending");
    assert.equal(v.references.footprint.source,"empty");
    assert.equal(v.references.footprint.attribute,"matches");
    assert.equal(v.references.footprint.owner,"empty");
    assert.equal(v.unit,"part_id");
    assert.deepEqual(v.pins,[{number:"01",x:20.5,y:-40}]);
    assert.deepEqual(v.library.pins,v.pins);
    f.partId="other";
    f.native.Footprint="foreign";
    const changed=await f.run();
    assert.equal(changed.unit,"conflict");
    assert.equal(changed.references.footprint.status,"differs");
});
test("missing library evidence preserves coordinates, does not substitute selected items or another tab",async()=>{
    const f=fixture();
    delete f.q.readback_sha256;
    const v=await f.run();
    assert.equal(v.library,null);
    assert.equal(v.unit,"unknown");
    assert.equal(v.pose_state,"matches");
    assert.equal(v.count,1);
    f.q.primitive_id="not-reported";
    const absent=await f.run();
    assert.equal(absent.instance,"missing");
    assert.equal(absent.pins,null);
    f.q.tab="foreign";
    assert.equal((await f.run()).issue,"placement_changed");
});
test("duplicates and changes within a two-pass read cannot silently match",async()=>{
    const f=fixture();
    const rows=await f.eda.lib_Symbol.search("","project");
    f.eda.lib_Symbol.search=async()=>[...rows,{...rows[0],uuid:"different"}];
    const conflict=await f.run();
    assert.equal(conflict.library_scope,"ambiguous");
    assert.equal(conflict.library,null);
    assert.equal(conflict.pose_state,"matches");
    f.eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId=async()=>[f.pin,f.pin];
    assert.equal((await f.run()).quality,"ambiguous");
    f.eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId=async()=>[{...f.pin,x:++f.pin.x}];
    assert.equal((await f.run()).issue,"placement_changed");
});
