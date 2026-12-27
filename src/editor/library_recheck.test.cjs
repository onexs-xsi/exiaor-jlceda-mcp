const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto,createHash}=require("node:crypto");
const Async=Object.getPrototypeOf(async()=>{}).constructor;
const inspect=new Async("eda","req","uuid","friendlyName","globalThis",
    ["desktop","source_guard","parts_fields","library_create_scope","library_create_read","library_create_source",
        "library_link_read","library_recheck"].map(x=>readFileSync(join(__dirname,x+".js"),"utf8")).join("\n"));
const hash=name=>createHash("sha256").update(JSON.stringify(name)).digest("hex");
const record=(type,id,body,ticket=1)=>JSON.stringify({type,id,ticket})+"||"+JSON.stringify(body)+"|\n";
const header=(docType,uuid)=>record("DOCHEAD",undefined,{docType,uuid},0);

function fixture(){
    const s={deviceReads:0,onSearch:()=>{},raw:{},items:{},geometry:{},writes:0};
    const q={page_id:"page",library_id:"project",linked:true,expected:{}};
    const eda={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"p",friendlyName:"演示",teamUuid:"team"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({parentProjectUuid:"p",documentType:1,uuid:"page",tabId:"tab"})},
        sys_FileManager:{getDocumentSource:async()=>header("SCH_PAGE","page")+record("META","m",{})},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>"project",getSystemLibraryUuid:async()=>"system"}};
    const setup=(kind,key,name,type)=>{
        const item={uuid:key,name,libraryUuid:type===3?"p":"team",libraryType:type};
        q.expected[kind]={id:type===3?null:key,name_sha256:hash(name)};
        s.items[kind]=[item];
        const worker={search:async(_,lib)=>{
            assert.equal(lib,"project");
            s.onSearch(kind);
            return s.items[kind];
        },get:async(id,lib)=>{
            assert.equal(lib,"project");
            if(type===3){
                s.deviceReads++;
                if(s.detailFailed)throw Error("No detail");
                return undefined;
            }
            return s.items[kind].find(x=>x.uuid===id);
        },getGeometry:async()=>s.geometry[kind],getDocumentSource:async()=>s.raw[kind],
        create:()=>{s.writes++;},updateDocumentSource:()=>{s.writes++;}};
        eda["lib_"+kind[0].toUpperCase()+kind.slice(1)]=worker;
        s.raw[kind]=header(kind.toUpperCase(),key)+record("META","m",{title:name});
        return item;
    };
    const sym=setup("symbol","sym","双端符号",2),fp=setup("footprint","fp","双焊盘",4);
    Object.assign(sym,{type:2,subPartNames:[]});
    s.raw.symbol+=record("PART","unit",{})+record("PIN","x",{partId:"unit"})+
        record("ATTR","n",{parentId:"x",key:"Pin Number",value:"01"});
    s.raw.footprint+=record("PAD","y",{num:"01",padType:"NORMAL"});
    s.geometry.symbol={uuid:"sym",pins:[{pinId:"x",pinNumber:"01",x:-30,y:10}]};
    s.geometry.footprint={uuid:"fp",pads:[{padId:"y",padNumber:"01",x:0,y:0,type:"NORMAL"}]};
    const link=item=>({uuid:item.uuid,libraryUuid:"p",name:item.name});
    s.device=setup("device","d","演示器件",3);
    Object.assign(s.device,{symbol:link(sym),footprint:link(fp),symbolUuid:sym.uuid,footprintUuid:fp.uuid,
        otherProperty:{Designator:"U?",Symbol:sym.uuid,Footprint:fp.uuid,"Supplier Part":"",
            "Add into BOM":"yes","Convert to PCB":"yes",other:"private"}});
    s.q=q;
    s.read=()=>inspect(eda,{input:structuredClone(q)},"p","演示",{crypto:webcrypto});
    return s;
}

test("a matching candidate and the observed links do not supply a missing operation ID",async()=>{
    const s=fixture();
    const r=await s.read();
    assert.deepEqual(r.items.map(i=>i.identity),["matched","matched","name_only"]);
    assert.equal(r.items[2].id,"d");
    assert.equal(r.association,"consistent");
    assert.equal(r.device_evidence,"project_search");
    assert.equal(r.mapping[0].number,"01");
    assert.equal(s.deviceReads,2);
    assert.doesNotMatch(JSON.stringify(r),/private/);
    s.detailFailed=true;
    const listOnly=await s.read();
    assert.equal(listOnly.device_evidence,"project_search");
    assert.equal(listOnly.association,"consistent");
    delete s.device.otherProperty.Symbol;
    assert.equal((await s.read()).association,"unavailable");
    s.device.otherProperty.Symbol="sym";
    s.device.symbol.uuid="other";
    assert.equal((await s.read()).association,"conflict");
    s.items.device=[];
    const incomplete=await s.read();
    assert.equal(incomplete.items[2].identity,"not_found");
    assert.equal(incomplete.assets_sha256,r.assets_sha256);
    assert.equal(s.writes,0);
});

test("ID drift, ambiguous names and a foreign owner do not produce a positive association",async()=>{
    const s=fixture();
    s.q.expected.device.id="old";
    assert.equal((await s.read()).items[2].identity,"id_changed");
    s.items.device.push({...s.device,uuid:"old",name:"更名"});
    assert.equal((await s.read()).items[2].identity,"name_reused");
    s.items.device[0].name="更名二";
    assert.equal((await s.read()).items[2].identity,"renamed");
    s.items.device.forEach(d=>d.name="演示器件");
    assert.equal((await s.read()).items[2].identity,"ambiguous");
    s.items.device=[{...s.device,uuid:"old",libraryUuid:"other"}];
    const r=await s.read();
    assert.equal(r.items[2].identity,"owner_mismatch");
    assert.equal(r.items[2].id,null);
    assert.equal(r.association,"unavailable");
    assert.equal(s.deviceReads,0);
    assert.equal(s.writes,0);
});

test("an interrupted new symbol with an empty native template is not a zero-pin definition",async()=>{
    const s=fixture();
    s.q.linked=false;
    s.items.device=[];
    s.items.footprint=[];
    s.raw.symbol=header("SYMBOL","sym")+record("META","m",{title:"双端符号"})+record("PART","unit",{});
    s.geometry.symbol=null;
    const r=await s.read();
    assert.equal(r.items[0].source,"empty_template");
    assert.equal(r.items[0].terminals,null);
    assert.equal(r.items[1].identity,"not_found");
    assert.equal(r.mapping,undefined);
    assert.equal(s.writes,0);
});

test("when selected evidence changes during the observation no mixed result is returned",async()=>{
    const s=fixture();
    let calls=0;
    s.onSearch=kind=>{if(kind==="symbol" && ++calls===2)s.geometry.footprint.pads[0].x++;};
    assert.deepEqual(await s.read(),{issue:"observation_changed"});
    assert.equal(s.writes,0);
});

test("interrupted binding compares generated layout even without a device",async()=>{
    const s=fixture(),name="单端";
    s.q.linked=false;
    s.items.device=[];
    const pin={number:"01",name:"A",direction:"Undefined",pin_x:-30,pin_y:10,pin_rotation:180,length:10,
        pad_x:0,pad_y:5,pad_width:20,pad_height:30};
    const generate=new Async("eda","q","kind","key","raw",
        ["desktop","source_guard","library_create_read","library_create_source"]
            .map(x=>readFileSync(join(__dirname,x+".js"),"utf8")).join("\n")+
            "\nreturn buildDefinition(raw,kind,key).text;");
    for(const kind of ["device","symbol","footprint"]){
        s.q.expected[kind].name_sha256=hash(name);
        if(kind==="device")continue;
        const row=s.items[kind][0];
        row.name=name;
        const raw=header(kind.toUpperCase(),row.uuid)+record("META","m",{title:name})+
            record("CANVAS","c",{originX:0,originY:0},2);
        s.raw[kind]=await generate({},{name,layout:[pin],body_width:40,body_height:40,pin_length:10},kind,row.uuid,raw);
    }
    s.geometry.symbol.pins=[{pinId:"pin1",pinNumber:"01",pinName:"A",x:-30,y:10,rotation:180,
        direction:"Undefined",side:"left",length:10}];
    s.geometry.footprint.pads=[{padId:"pad1",padNumber:"01",x:0,y:5,width:20,height:30,
        shape:"RECT",layerIds:[1],type:"NORMAL",rotation:0}];
    const v=await s.read();
    assert.equal(v.association,"unavailable");
    assert.deepEqual(v.mapping,[pin]);
    assert.equal(v.definition,null);
    assert.equal(s.writes,0);
});
