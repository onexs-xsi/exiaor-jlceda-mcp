const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const source=["page.js","interfaces.js"].map(name=>readFileSync(join(__dirname,"..","editor",name),"utf8")).join("\n");
const evaluate=new Async("eda","req","uuid",source);
function fixture() {
    const project="pr",sch="sch";
    const parents=[{uuid:sch,name:"Logic",parentProjectUuid:project},{uuid:"other",name:"Other",parentProjectUuid:project}];
    const pages=[{uuid:"a",name:"Alpha",parentSchematicUuid:sch},{uuid:"b",name:"Beta",parentSchematicUuid:sch},
        {uuid:"c",name:"Closed",parentSchematicUuid:sch},{uuid:"d",name:"Unrelated",parentSchematicUuid:"other"}];
    const doc={uuid:"a",tabId:"tab",parentProjectUuid:project,documentType:1};
    const device={libraryUuid:"library",uuid:"device"};
    const makePart=(designator,unit,x,uniqueId)=>({primitiveId:"p1",componentType:"part",component:device,designator,
        uniqueId,subPartName:unit,x,y:10,rotation:0,mirror:false});
    const pa=makePart("U1","A",1,"block1"),pb=makePart("U1","B",2,"block1"),pc={...makePart("U2","A",4,"block1"),primitiveId:"p2"};
    const flag={primitiveId:"n",componentType:"netflag",net:"CLK",x:3,y:0};
    const port={primitiveId:"n",componentType:"netport",net:"CLK",x:4,y:0};
    const here=[pa,flag],all=[...here,pb,pc,port];
    const record=p=>({primitiveId:p.primitiveId,designator:p.designator,x:p.x,y:p.y,rotation:p.rotation,
        mirror:p.mirror,subPartName:p.subPartName,properties:p.uniqueId?{"Unique ID":p.uniqueId,"Value":"Comparator"}:{},
        pins:[{pinId:"b",pinNumber:"2",pinName:"out",x:0,y:2},{pinId:"a",pinNumber:"1",pinName:"in",x:0,y:1}]});
    const sources=new Map([["Alpha",[record(pa),record(flag)]],["Beta",[record(pb),record(pc),record(port)]],
        ["Closed",[{...record(pb),primitiveId:"source-only",designator:"U9"}]]]);
    const calls=[];
    const eda={
        dmt_Schematic:{getAllSchematicsInfo:async()=>parents,getAllSchematicPagesInfo:async()=>pages,
            getCurrentSchematicPageInfo:async()=>pages[0]},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>doc},
        sch_PrimitiveComponent:{getAll:async(kind,cross)=>{assert.equal(kind,undefined);return cross?all:here;}},
        sch_SourcePrimitiveComponent:{get:async options=>{
            calls.push(options);assert.equal(options.projectId,project);assert.equal(options.schematicName,"Logic");
            const found=sources.get(options.pageName).find(r=>options.primitiveId!=null?r.primitiveId===options.primitiveId:r.designator===options.designator);
            return found?{ok:true,value:found}:{ok:false,error:{code:"PRIMITIVE_NOT_FOUND"}};
        }}
    };
    const run=(view,args={})=>evaluate(eda,{input:{page_id:"a",view,limit:20,offset:0,...args}},project);
    return {pages,all,here,calls,eda,run};
}
test("names and designators retain loaded scope, unit evidence and repeated unique IDs",async()=>{
    const f=fixture();
    const names=await f.run("net_names");
    assert.equal(names.parent_page_count,3);
    assert.deepEqual(names.items,[{net:"CLK",ports:1,flags:1,off_page_connectors:0,occurrences:2,active_occurrences:1}]);
    assert.ok(names.inventory_scope.includes("Loaded"));
    assert.ok(names.connectivity.includes("unverified"));
    assert.deepEqual((await f.run("designators",{repeated_only:true})).items.map(r=>r.relation),["possible_multi_unit"]);
    assert.equal((await f.run("aliases")).items[0].relation,"same_unique_id_different_designators");
    f.all.push({...f.all[2],primitiveId:"p3"});
    assert.equal((await f.run("designators",{designator:"U1"})).items[0].relation,"repeated_named_unit");
    assert.equal(f.calls.length,0);
});
test("identical occurrences are never assigned to the active page by ID alone",async()=>{
    const f=fixture();
    f.all.push({...f.here[1]});
    const rows=(await f.run("markers",{id:"n"})).items;
    assert.equal(rows.filter(r=>r.kind==="netflag").length,2);
    assert.ok(rows.every(r=>r.page_id===null));
    assert.ok(rows.some(r=>r.active_membership==="ambiguous_identical_rows"));
    assert.deepEqual((await f.run("pages")).items.map(r=>r.id),["a","b","c"]);
});
test("source addresses each sibling independently even when primitive IDs repeat",async()=>{
    const f=fixture();
    const result=await f.run("source",{id:"p1",offset:1,limit:2});
    assert.deepEqual(f.calls.map(c=>c.pageName),["Beta","Closed"]);
    assert.equal(result.total,3);
    assert.equal(result.items[0].source.unit,"B");
    assert.equal(result.items[0].loaded_correlation,"ordinary_identity_and_placement_agree");
    assert.equal(result.items[1].status,"no_source_match");
    const found=await f.run("source",{designator:"U9",target_page:"Closed"});
    assert.equal(found.items[0].loaded_correlation,"no_loaded_id");
    assert.equal(found.items[0].source.id,"source-only");
});
test("source marker coordinates never supply a verified net; exact component detail is paginated",async()=>{
    const f=fixture();
    const hit=(await f.run("source",{id:"n",target_page:"Beta"})).items[0];
    assert.equal(hit.loaded_correlation,"marker_position_only");
    assert.equal(hit.marker_net_verified,null);
    const pins=await f.run("source_pins",{id:"p1",target_page:"Alpha",limit:1});
    assert.deepEqual(pins.items.map(p=>p.id),["a"]);
    assert.equal(pins.next_offset,1);
    const props=await f.run("source_properties",{target_page:"Beta",designator:"U1",limit:1,offset:1});
    assert.deepEqual(props.items,[{name:"Value",value:"Comparator"}]);
    assert.equal(f.calls.length,3);
});
test("page-only probes paginate deduplicated loaded ordinary IDs and verify the page tree",async()=>{
    const f=fixture();
    const result=await f.run("source",{target_page:"Beta",offset:1,limit:1});
    assert.equal(result.total,2);
    assert.equal(result.items[0].source.id,"p2");
    assert.deepEqual(f.calls.map(c=>c.primitiveId),["p2"]);
    const original=f.eda.sch_SourcePrimitiveComponent.get;
    f.eda.sch_SourcePrimitiveComponent.get=async options=>{
        const response=await original(options);f.pages[1].name="Changed";return response;
    };
    assert.equal((await f.run("source",{target_page:"Beta",id:"p2"})).issue,"tree_changed");
});
test("ambiguous page names reject before any named source lookup",async()=>{
    const f=fixture();
    f.pages[2].name="Beta";
    assert.equal((await f.run("source",{target_page:"Beta",id:"p2"})).issue,"tree_changed");
    assert.deepEqual(f.calls,[]);
});
