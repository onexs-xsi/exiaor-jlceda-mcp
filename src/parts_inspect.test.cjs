const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const script=name=>new Async("eda","req",["parts_fields","parts_public",name].map(file=>
    readFileSync(join(__dirname,"editor",file+".js"),"utf8")).join("\n"));
const inspect=script("parts_inspect"),search=script("parts_search");

function fixture(){
    const ref=uuid=>({uuid,libraryUuid:"system"});
    const attributes={"Supplier Part":"C25804",Value:"10kΩ",Rated:0,Enabled:false};
    const item={...ref("device"),name:"电阻",subPartNames:["A","B"],
        association:{symbol:ref("symbol"),footprint:ref("footprint")},
        property:{supplierId:"C25804",otherProperty:attributes}};
    const symbol={uuid:"symbol",subPartName:"B",pins:[{pinNumber:"01"}]};
    const footprint={uuid:"footprint",pads:[{padNumber:"01"}]};
    const hits=async()=>[{...ref("device"),name:item.name,otherProperty:attributes}];
    const eda={lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>item,getByLcscIds:hits,search:hits},
        lib_Symbol:{getGeometry:async()=>symbol},lib_Footprint:{getGeometry:async()=>footprint}};
    const input={device_id:item.uuid,expected_part:"C25804",sub_part:"B"};
    return {item,attributes,symbol,footprint,input,eda,read:()=>inspect(eda,{input})};
}

test("one side can be inspected when the other has an unexpected identity",async()=>{
    for(const field of ["symbol","footprint"]){
        for(const key of ["uuid","libraryUuid"]){
            const f=fixture();
            f[field][key]="other";
            const r=await f.read();
            assert.equal(r.details[field+"_geometry_status"],"identity_mismatch");
            assert.equal(field==="symbol"?r.pins:r.pads,null);
            assert.equal((field==="symbol"?r.pads:r.pins)[0].number,"01");
        }
    }
    const f=fixture();
    f.item.association.symbolUuid="other";
    const out=await f.read();
    assert.equal(out.details.symbol_geometry_status,"inconsistent");
    assert.equal(out.pins,null);
});

test("B needs a unique selection and matching geometry when multiple units exist",async()=>{
    const f=fixture();
    delete f.input.sub_part;
    const options=await f.read();
    assert.deepEqual(options.details.sub_parts,["A","B"]);
    assert.equal(options.details.symbol_geometry_status,"unit_required");
    assert.equal(options.pins,null);
    f.input.sub_part="B";
    assert.equal((await f.read()).pins[0].number,"01");
    for(const unit of ["A",undefined,null,""]){
        f.symbol.subPartName=unit;
        const out=await f.read();
        assert.equal(out.details.symbol_geometry_status,"unit_unresolved");
        assert.equal(out.pins,null);
        assert.equal(out.pads.length,1);
    }
    f.item.subPartNames=["B","B"];
    assert.equal((await f.read()).issue,"unknown_sub_part");
    f.item.subPartNames=["B"];
    delete f.input.sub_part;
    delete f.symbol.subPartName;
    assert.equal((await f.read()).pins[0].number,"01");
    f.symbol.subPartName="A";
    assert.equal((await f.read()).pins,null);
});

test("only restricted datasheet declarations are exposed, never a duplicate raw attribute",async()=>{
    const f=fixture();
    Object.assign(f.attributes,{"API_key":"private","3D Model Transform":"private",
        "3D Model Title":"file:///private",Preview:"data:model;base64,private",Folder:"..\\private",
        "Data Sheet":"private",Datasheet:"https://datasheet.lcsc.com/example.pdf"});
    const r=await f.read();
    assert.equal(r.details.datasheet,f.attributes.Datasheet);
    assert.equal(r.details.datasheet_status,"declared_https");
    assert.equal(r.details.datasheet_content_read,false);
    assert.deepEqual(Object.fromEntries(r.attributes.map(a=>[a.key,a.value])),
        {"Supplier Part":"C25804",Value:"10kΩ",Rated:0,Enabled:false});
    assert.doesNotMatch(JSON.stringify(r),/private/);
    for(const url of ["https://lcsc.com/private?key=test","https://other.invalid/private",
        "https://private@lcsc.com/test","file:///private","data:text/plain,private"]){
        f.attributes.Datasheet=url;
        const out=await f.read();
        assert.equal(out.details.datasheet,null);
        assert.equal(out.details.datasheet_status,"omitted");
        assert.doesNotMatch(JSON.stringify(out),/private/);
    }
});

test("code and keyword searches keep scalar specs and pagination but exclude embedded values",async()=>{
    const f=fixture();
    Object.assign(f.attributes,{Preview:"data:text/plain,private",Spec:"https://example.invalid/private",
        Source:"..\\private",Nested:{name:"private"}});
    for(const codes of [[],["C25804","C1"]]){
        const input={codes,attributes:["Value","Rated","Enabled","Preview","Spec","Source","Nested"],
            query:codes.length?null:"0402",page:codes.length?1:2,page_size:codes.length?10:1};
        const out=await search(f.eda,{input});
        assert.equal(out.items[0].part,"C25804");
        assert.deepEqual(out.items[0].spec,{Value:"10kΩ",Rated:0,Enabled:false,
            Preview:null,Spec:null,Source:null,Nested:null});
        assert.equal(out.may_have_more,!codes.length);
        assert.deepEqual(out.missing,codes.length?["C1"]:[]);
        assert.doesNotMatch(JSON.stringify(out),/private/);
    }
});
