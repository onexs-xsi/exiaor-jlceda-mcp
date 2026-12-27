const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const read=new Async("eda","req",["parts_fields","parts_library"].map(file=>
    readFileSync(join(__dirname,"editor",file+".js"),"utf8")).join("\n"));

function fixture(type="device",library="project"){
    const calls=[];
    const list={
        getProjectLibraryUuid:async()=>"project",getSystemLibraryUuid:async()=>"system",
        getAllLibrariesList(){calls.push("forbidden");},
        getPersonalLibraryUuid(){calls.push("forbidden");}
    };
    const item={uuid:"obj",libraryUuid:library,name:"示例",description:"hidden",
        ascription:"hidden",lastModifiedBy:"hidden",classification:["hidden"],
        otherProperty:{"Supplier Part":"C12",note:"hidden"},subPartNames:[]};
    const geometry={uuid:"obj",pins:[],pads:[]};
    const api={
        async get(...args){calls.push(["get",...args]);return item;},
        async search(...args){calls.push(["search",...args]);return [item];},
        async getGeometry(...args){calls.push(["getGeometry",...args]);return geometry;}
    };
    const key={device:"lib_Device",symbol:"lib_Symbol",footprint:"lib_Footprint",model:"lib_3DModel"}[type];
    const project={itemType:"Project",uuid:"proj",friendlyName:"演示",teamUuid:"team"};
    const eda={lib_LibrariesList:list,[key]:api,dmt_Project:{getCurrentProjectInfo:async()=>project}};
    const run=(overrides={},binding={})=>read(eda,{project:"演示",project_id:"proj",...binding,input:{
        op:"get",asset_type:type,library_id:library,id:"obj",view:"summary",offset:0,limit:20,...overrides
    }});
    return {list,item,geometry,api,calls,run,project};
}

test("only the two scoped library roles can be listed or queried",async()=>{
    const f=fixture();
    const list=await f.run({op:"libraries"});
    assert.deepEqual(list.items,[
        {role:"project",library_id:"project",status:"available"},
        {role:"system",library_id:"system",status:"available"}
    ]);
    for(const op of ["search","get"]){
        assert.equal((await f.run({op,library_id:"personal"})).issue,"library_unavailable");
    }
    f.list.getSystemLibraryUuid=async()=>"project";
    assert.ok((await f.run({op:"libraries"})).items.every(r=>r.library_id===null && r.status==="ambiguous"));
    assert.equal((await f.run()).issue,"library_unavailable");
    f.list.getProjectLibraryUuid=async()=>{throw Error("hidden");};
    f.list.getSystemLibraryUuid=async()=>undefined;
    assert.ok((await f.run({op:"libraries"})).items.every(r=>r.status==="unavailable"));
    assert.deepEqual(f.calls,[]);
});

test("keyword search keeps the native argument order and never exposes unrelated fields",async()=>{
    for(const type of ["device","symbol","footprint","model"]){
        const f=fixture(type,"system");
        const out=await f.run({op:"search",query:"接头",page:2,page_size:7});
        const args=["search","接头","system",undefined];
        if(type==="device" || type==="symbol") args.push(undefined);
        assert.deepEqual(f.calls,[[...args,7,2]]);
        assert.equal(out.items[0].id,"obj");
        assert.equal(out.role,"system");
        assert.equal(out.asset_type,type);
        assert.doesNotMatch(JSON.stringify(out),/hidden/);
    }
});

test("a mixed, duplicated, oversized or failed page is not an empty successful search",async()=>{
    const f=fixture();
    const search=()=>f.run({op:"search",query:"x",page:1,page_size:2});
    for(const row of [{...f.item,libraryUuid:"hidden"},{...f.item,libraryUuid:null},f.item,null]){
        f.api.search=async()=>[f.item,row];
        assert.deepEqual(await search(),{issue:"asset_identity_mismatch"});
    }
    f.api.search=async()=>[f.item,f.item,f.item];
    assert.deepEqual(await search(),{issue:"library_query_failed"});
    f.api.search=async()=>{throw Error("hidden");};
    assert.deepEqual(await search(),{issue:"library_query_failed"});
    f.api.search=async()=>[];
    assert.deepEqual((await search()).items,[]);
});

test("native properties keep the original page arguments and never fall back to a keyword or project scan",async()=>{
    const query={op:"search",page:3,page_size:4,properties:{part_number:"ABC",supplier_id:"C1",
        symbol_name:"S",footprint_name:"0603",value:null}};
    const f=fixture("device","system");
    f.api.searchByProperties=async(...args)=>{f.calls.push(args);return [f.item];};
    const out=await f.run(query);
    assert.equal(out.items[0].id,"obj");
    assert.deepEqual(f.calls,[[{partNumber:"ABC",supplierId:"C1",symbolName:"S",footprintName:"0603"},
        "system",undefined,undefined,4,3]]);
    delete f.api.searchByProperties;
    assert.equal((await f.run(query)).issue,"library_query_failed");
    assert.equal(f.calls.length,1);
    for(const other of [fixture(),fixture("symbol","system")]){
        assert.equal((await other.run(query)).issue,"system_properties_required");
        assert.deepEqual(other.calls,[]);
    }
});

test("unscoped property hits are resolved by exact system device ID and supplier code",async()=>{
    const f=fixture("device","system");
    const query={op:"search",page:1,page_size:5,properties:{supplier_id:"C12"}};
    const row={...f.item,libraryUuid:undefined,name:"do not trust"};
    f.api.searchByProperties=async()=>[row];
    let answers=[f.item];
    f.api.getByLcscIds=async (...args)=>{f.calls.push(args);return answers;};
    const [hit]=(await f.run(query)).items;
    assert.equal(hit.name,f.item.name);
    assert.deepEqual(f.calls,[[["C12"],"system",true]]);
    for(const invalid of [[],[f.item,f.item],[{...f.item,uuid:"other"}],
        [{...f.item,libraryUuid:"project"}],[{...f.item,otherProperty:{"Supplier Part":"C123"}}]]){
        answers=invalid;
        assert.deepEqual(await f.run(query),{issue:"asset_identity_mismatch"});
    }
    row.libraryUuid="project";
    assert.deepEqual(await f.run(query),{issue:"asset_identity_mismatch"});
    row.libraryUuid=undefined;
    row.otherProperty={};
    assert.equal((await f.run(query)).items[0].name,f.item.name);
    assert.deepEqual(f.calls.at(-1),["get","obj","system"]);
});

test("only same-library declarations carry an ID, with no attempts to follow a link",async()=>{
    const f=fixture();
    f.item.property={supplierId:"C1",manufacturer:"示例",manufacturerId:"R1",otherProperty:{payload:"hidden"}};
    f.item.association={
        symbol:{libraryUuid:"project",uuid:"s1"},symbolUuid:"s1",
        footprint:{libraryUuid:"third",uuid:"hidden"}
    };
    const out=await f.run();
    assert.deepEqual(out.items[0].symbol,{status:"declared",id:"s1"});
    assert.deepEqual(out.items[0].footprint,{status:"outside_scope"});
    assert.equal(out.items[0].part,"C1");
    assert.doesNotMatch(JSON.stringify(out),/hidden|third/);
    assert.deepEqual(f.calls,[["get","obj","project"]]);
    f.item.association.symbolUuid="different";
    delete f.item.association.footprint.libraryUuid;
    const [links]=(await f.run()).items;
    assert.deepEqual(links.symbol,{status:"inconsistent"});
    assert.deepEqual(links.footprint,{status:"unqualified"});
});

test("exact reads are bound to the selected object, library, type and stable role",async()=>{
    for(const replacement of [{uuid:"other"},{libraryUuid:"other"},{libraryType:"5"}]){
        const f=fixture("symbol");
        Object.assign(f.item,replacement);
        assert.deepEqual(await f.run({view:"pins"}),{issue:"asset_identity_mismatch"});
        assert.equal(f.calls.length,1);
    }
    const f=fixture();
    let reads=0;
    f.list.getProjectLibraryUuid=async()=>reads++?"changed":"project";
    assert.deepEqual(await f.run(),{issue:"library_changed"});
    const g=fixture();
    g.api.get=async()=>undefined;
    g.api.search=async()=>[];
    assert.deepEqual(await g.run(),{issue:"asset_unavailable"});
});

test("project worker is bound to outer project name and UUID, never an input alias",async()=>{
    const f=fixture("symbol");
    const forged={project:"演示",project_id:"proj"};
    for(const binding of [{project_id:undefined},{project_id:"elsewhere"},{project:"同名副本"},{project:null}]){
        assert.deepEqual(await f.run(forged,binding),{issue:"library_changed"});
    }
    assert.deepEqual(f.calls,[]);
    f.item.libraryUuid="team";
    f.api.search=async()=>{f.project.uuid="other";return [f.item];};
    assert.deepEqual(await f.run(),{issue:"library_changed"});
});

test("indirect project owners require the same name, ID and owner in the project inventory",async()=>{
    for(const type of ["symbol","footprint"]){
        const f=fixture(type);
        f.item.libraryUuid="team";
        f.item.libraryType=type==="symbol"?"2":"4";
        f.item.type="2";
        const view=type==="symbol"?"pins":"pads";
        const v=await f.run({view});
        assert.equal(v.identity_evidence,"project_search_and_get");
        assert.deepEqual(f.calls.map(c=>c[0]),["get","search","getGeometry"]);
        assert.ok(f.calls.every(c=>c[2]==="project"));
        assert.doesNotMatch(JSON.stringify(v),/team|hidden/);
        f.geometry.libraryUuid="another";
        assert.equal((await f.run({view})).issue,"asset_identity_mismatch");
        delete f.geometry.libraryUuid;
        for(const rows of [[],[f.item,f.item],[{...f.item,name:"同名副本"}],[{...f.item,libraryUuid:"other"}]]){
            f.api.search=async()=>rows;
            assert.deepEqual(await f.run(),{issue:"asset_identity_mismatch"});
        }
    }
    for(const [type,owner] of [["symbol","system"],["footprint","unknown"],["device","team"]]){
        const f=fixture(type);
        f.item.libraryUuid=owner;
        assert.deepEqual(await f.run(),{issue:"asset_identity_mismatch"});
        assert.deepEqual(await f.run({op:"search",query:"x",page_size:3,page:1}),{issue:"asset_identity_mismatch"});
    }
});

test("a project device can have only one inventory row and no get result",async()=>{
    const f=fixture();
    Object.assign(f.item,{libraryUuid:"proj",symbolUuid:"s",symbol:{uuid:"s",libraryUuid:"proj"},
        footprintUuid:"fp",footprint:{uuid:"fp",libraryUuid:"proj"}});
    const rows=Array.from({length:100},(_,i)=>({...f.item,uuid:"d"+i}));
    f.api.get=async()=>undefined;
    f.api.search=async(...args)=>{
        f.calls.push(args);
        return args.at(-1)===1?rows:[f.item];
    };
    const v=await f.run();
    assert.deepEqual(f.calls,[["","project",undefined,undefined,100,1],["","project",undefined,undefined,100,2]]);
    assert.equal(v.identity_evidence,"project_search");
    f.api.get=async()=>{throw Error("detail unavailable");};
    const unavailable=await f.run();
    assert.equal(unavailable.identity_evidence,"project_search");
    assert.deepEqual(unavailable.items,v.items);
    assert.deepEqual(unavailable.asset,v.asset);
    assert.deepEqual(v.items[0].symbol,{status:"declared",id:"s"});
    assert.deepEqual(v.items[0].footprint,{status:"declared",id:"fp"});
    assert.equal(v.items[0].part,"C12");
    assert.doesNotMatch(JSON.stringify(v),/hidden/);
    f.item.footprint.libraryUuid="team";
    f.item.otherProperty.Symbol="conflict";
    const [mismatch]=(await f.run()).items;
    assert.deepEqual(mismatch.footprint,{status:"outside_scope"});
    assert.deepEqual(mismatch.symbol,{status:"inconsistent"});
    rows[0]=f.item;
    assert.deepEqual(await f.run(),{issue:"asset_identity_mismatch"});
});

test("a multi-unit symbol never silently falls back to the first unit",async()=>{
    const f=fixture("symbol");
    f.item.subPartNames=["A","B"];
    assert.deepEqual((await f.run()).items[0].sub_parts,["A","B"]);
    const pins=sub_part=>f.run({view:"pins",sub_part});
    for(const name of [undefined,"unknown"]) assert.deepEqual(await pins(name),{issue:"unit_unresolved"});
    assert.ok(f.calls.every(c=>c[0]==="get"));
    f.geometry.pins=[{pinId:"p",pinName:"/RESET",pinNumber:"01",x:5,y:7,length:2,rotation:90,direction:"IN"}];
    for(const name of [undefined,"A"]){
        f.geometry.subPartName=name;
        assert.deepEqual(await pins("B"),{issue:"unit_unresolved"});
    }
    f.geometry.subPartName="B";
    const out=await pins("B");
    assert.deepEqual(f.calls.at(-1),["getGeometry","obj","project","B"]);
    assert.equal(out.asset.selected_sub_part,"B");
    assert.equal(out.items[0].number,"01");
    assert.equal(out.items[0].name,"/RESET");
    assert.equal(out.items[0].direction,"IN");
    assert.equal(out.items[0].y,7);
    f.item.subPartNames=["A","B","B"];
    assert.deepEqual(await pins("B"),{issue:"unit_unresolved"});
});

test("local pad pages preserve blank numbers and distinguish invalid entries from unavailable geometry",async()=>{
    const f=fixture("footprint","system");
    f.item.model3D={uuid:"m",name:"hidden",libraryUuid:"system"};
    assert.deepEqual((await f.run()).items[0].model_3d,{status:"declared",id:"m"});
    f.geometry.pads=[{padNumber:"01"},{padId:"p2",padNumber:"",x:1,y:0,plated:false,layerIds:[1,2]},
        {padNumber:1.2,x:Infinity}];
    const pads=()=>f.run({view:"pads",offset:1,limit:2});
    const out=await pads();
    assert.deepEqual(f.calls.at(-1),["getGeometry","obj","system"]);
    assert.equal(out.total,3);
    assert.equal(out.items.length,2);
    assert.equal(out.items[0].number_status,"unnumbered");
    assert.equal(out.items[0].plated,false);
    assert.deepEqual(out.items[0].layers,[1,2]);
    assert.equal(out.items[1].number_status,"invalid");
    assert.equal(out.items[1].x,null);
    delete f.geometry.pads;
    assert.deepEqual(await pads(),{issue:"geometry_unavailable"});
    f.geometry.uuid="other";
    assert.deepEqual(await pads(),{issue:"asset_identity_mismatch"});
});

test("model metadata excludes paths, inline data, other properties and contact details",async()=>{
    const f=fixture("model");
    for(const name of ["X"+":\\hidden\\x.step","../hidden/x.step","data:application/hidden,abcdef","https://hidden","hidden@example.invalid","Z".repeat(300)]){
        f.item.name=name;
        const out=await f.run();
        assert.deepEqual(out.asset,{id:"obj",name:null});
        assert.deepEqual(out.items,[out.asset]);
        assert.doesNotMatch(JSON.stringify(out),/hidden/);
    }
    assert.ok(f.calls.every(c=>c[0]==="get"));
});
