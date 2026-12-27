const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const read=new Async("eda","req",["parts_fields","parts_binding"].map(file=>
    readFileSync(join(__dirname,"editor",file+".js"),"utf8")).join("\n"));

function fixture(){
    const reads=[];
    const input={library_id:"project",symbol_id:"s",footprint_id:"f",sub_parts:["B","A"]};
    const symbol={uuid:"s",libraryUuid:"project",libraryType:"2",type:2,subPartNames:["A","B"]};
    const footprint={uuid:"f",libraryUuid:"project",libraryType:4};
    let project="project",system="system";
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({itemType:"Project",uuid:"p",friendlyName:"Board"})},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>project,getSystemLibraryUuid:async()=>system},
        lib_Symbol:{
            get:async(...args)=>{reads.push(["symbol",...args]);return symbol;},
            getGeometry:async(id,lib,unit)=>{
                reads.push(["pins",id,lib,unit]);
                return {uuid:id,subPartName:unit,pins:[{pinId:"p",pinNumber:unit==="B"?"02":"1",name:"hidden"}]};
            }
        },
        lib_Footprint:{
            get:async(...args)=>{reads.push(["footprint",...args]);return footprint;},
            getGeometry:async(...args)=>{
                reads.push(["pads",...args]);
                return {uuid:"f",pads:["1","02"].map(n=>({type:"NORMAL",padId:"p"+n,padNumber:n}))};
            }
        }
    };
    return {input,symbol,footprint,eda,reads,run:()=>read(eda,{input,project:"Board",project_id:"p"}),change:id=>{project=id;},alias:()=>{system=project;}};
}

test("project worker reads exact IDs twice, accepting foreign metadata only in the requested geometry scope",async()=>{
    const f=fixture();
    f.symbol.libraryUuid=f.footprint.libraryUuid="owner_a";
    assert.equal((await f.run()).issue,"asset_identity_mismatch");
    f.input.scope="project_geometry";
    f.reads.length=0;
    const result=await f.run();
    assert.deepEqual(result.metadata_owners,["owner_a","owner_a"]);
    assert.equal(result.scope,"project_geometry");
    assert.equal(result.observation_count,2);
    assert.deepEqual(result.geometry_owner_reported,[false,false,false]);
    assert.deepEqual(result.items.map(x=>x.number),["1","02","1","02"]);
    const round=[["symbol","s","project"],["footprint","f","project"],
        ["pins","s","project","A"],["pins","s","project","B"],["pads","f","project"]];
    assert.deepEqual(f.reads,[...round,...round]);
});

test("project worker refuses missing or conflicting ID/type/owner and an unrelated current project",async()=>{
    for(const [key,field,value] of [["symbol","libraryType",undefined],["symbol","type",undefined],["symbol","uuid",undefined],
        ["footprint","libraryType",2],["footprint","uuid","other"],["footprint","libraryUuid",undefined]]){
        const f=fixture();
        f.input.scope="project_geometry";
        f[key][field]=value;
        assert.ok((await f.run()).issue);
        assert.ok(!f.reads.some(x=>x[0]==="pins"));
    }
    const f=fixture();
    f.input.scope="project_geometry";
    f.change("different");
    f.input.library_id="different";
    assert.equal((await f.run()).issue,"library_unavailable");
    assert.equal(f.reads.length,0);
    f.change("project");
    f.input.library_id="project";
    f.eda.dmt_Project.getCurrentProjectInfo=async()=>({itemType:"Project",uuid:"other",friendlyName:"Board"});
    assert.equal((await f.run()).issue,"library_unavailable");
    assert.equal(f.reads.length,0);
    for(const field of [{uuid:"other"},{libraryUuid:"owner_a"},{libraryType:2}]){
        const g=fixture();
        g.input.scope="project_geometry";
        g.footprint.libraryUuid="owner_a";
        g.eda.lib_Footprint.getGeometry=async()=>({uuid:"f",pads:[],...field});
        assert.equal((await g.run()).issue,"asset_identity_mismatch");
    }
});

test("unequal terminal observations, metadata owners, unit declarations or reported geometry owner do not return a page",async()=>{
    for(const field of ["number","owner","geometry_owner","unit_order"]){
        const f=fixture();
        f.input.scope="project_geometry";
        f.symbol.libraryUuid="owner_a";
        const original=f.eda.lib_Footprint.getGeometry;
        let pass=0;
        f.eda.lib_Footprint.getGeometry=async(...args)=>{
            const g=await original(...args);
            if(++pass===1){
                if(field==="owner") f.symbol.libraryUuid="owner_b";
                if(field==="unit_order") f.symbol.subPartNames.reverse();
            }else{
                if(field==="geometry_owner") g.libraryUuid="project";
                if(field==="number") g.pads[0].padNumber="changed";
            }
            return g;
        };
        assert.deepEqual(await f.run(),{issue:"binding_changed"},field);
    }
});

test("all exact units, explicit project ID on every access, no parent metadata or caller order leak",async()=>{
    const f=fixture();
    f.symbol.otherProperty={token:"hidden"};
    const out=await f.run();
    assert.equal(out.role,"project");
    assert.deepEqual(out.sub_parts,["A","B"]);
    assert.deepEqual(out.items.map(x=>[x.unit,x.number]),[[0,"1"],[1,"02"],[null,"1"],[null,"02"]]);
    assert.doesNotMatch(JSON.stringify(out),/hidden|token/);
    assert.deepEqual(f.reads,[["symbol","s","project"],["footprint","f","project"],
        ["pins","s","project","A"],["pins","s","project","B"],["pads","f","project"]]);
});

test("other libraries, type changes, scope collisions, and project drift never become a fallback search",async()=>{
    const f=fixture();
    f.input.library_id="system";
    assert.equal((await f.run()).issue,"library_unavailable");
    f.input.library_id="project";
    f.alias();
    assert.equal((await f.run()).issue,"library_unavailable");
    assert.equal(f.reads.length,0);
    for(const field of ["libraryUuid","uuid","libraryType"]){
        const g=fixture();
        g.footprint[field]="other";
        assert.equal((await g.run()).issue,"asset_identity_mismatch");
        assert.ok(!g.reads.some(row=>row[0]==="pins"));
    }
    const g=fixture();
    g.symbol.type=31;
    assert.equal((await g.run()).issue,"component_symbol_required");
    const h=fixture();
    const geometry=h.eda.lib_Symbol.getGeometry;
    h.eda.lib_Symbol.getGeometry=async(...args)=>{h.change("new");return geometry(...args);};
    assert.deepEqual(await h.run(),{issue:"library_changed"});
    assert.equal(h.reads.filter(row=>row[0]==="pins").length,1);
});

test("explicit set required for every multi-unit read; silent host fallback to first unit rejected",async()=>{
    for(const parts of [undefined,[],["A"],["A","A"],["A","X"]]){
        const f=fixture();
        f.input.sub_parts=parts;
        assert.equal((await f.run()).issue,"unit_unresolved");
        assert.equal(f.reads.length,1);
    }
    const f=fixture();
    f.eda.lib_Symbol.getGeometry=async id=>({uuid:id,pins:[],subPartName:"A"});
    assert.equal((await f.run()).issue,"unit_unresolved");
    const g=fixture();
    g.symbol.subPartNames=["A","A"];
    assert.equal((await g.run()).issue,"unit_unresolved");
    const h=fixture();
    h.symbol.subPartNames=[];
    delete h.input.sub_parts;
    assert.equal((await h.run()).items[0].unit,0);
});

test("reject mismatched geometry and incomplete or oversized data without returning partial rows", async()=>{
    for(const [geometry,issue] of [
        [{uuid:"f",libraryUuid:"other",pads:[]},"asset_identity_mismatch"],
        [{uuid:"other",pads:[]},"asset_identity_mismatch"],
        [{uuid:"f",pads:null},"geometry_unavailable"],
        [{uuid:"f",pads:Array(10001)},"binding_too_large"]
    ]){
        const f=fixture();
        f.eda.lib_Footprint.getGeometry=async()=>geometry;
        assert.deepEqual(await f.run(),{issue});
    }
});

test("do not infer mounting holes from empty numbers or a generic plating flag",async()=>{
    const f=fixture();
    const pad=(n,props)=>({type:"NORMAL",padNumber:n,padId:"p",...props});
    f.eda.lib_Footprint.getGeometry=async()=>({uuid:"f",pads:[
        pad("",{plated:false}),pad("",{plated:false,holeDiameter:1}),
        pad("3",{plated:true,holeDiameter:1}),pad("4",{holeDiameter:1}),
        pad("A",{type:"MARKER"}),pad("B",{type:"TEST"}),pad(" 5"),pad("6/7"),
        pad("8,9"),pad("10-12"),pad(null),pad("13",{type:"new"}),
        pad("",{plated:false,slotSize:{length:2,width:1}}),pad("data:text/plain,hidden")
    ]});
    const result=await f.run();
    const pads=result.items.filter(r=>r.unit===null);
    assert.deepEqual(pads.map(r=>r.role),["pad","mechanical_candidate","pad","unknown",
        "marker","test","pad","pad","pad","pad","pad","unknown","mechanical_candidate","pad"]);
    assert.deepEqual(pads.slice(6,11).map(r=>r.state),["invalid","compound","compound","compound","invalid"]);
    assert.equal(pads[0].state,"unnumbered");
    assert.doesNotMatch(JSON.stringify(result),/hidden/);
});
