const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");

const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const script=name=>readFileSync(join(__dirname,name+".js"),"utf8");
const compile=body=>new AsyncFunction("eda","req","uuid","friendlyName","version","globalThis",
    ["desktop","page","source_guard","page_evidence","drawing","item_evidence",
        "library_create_scope","library_create_read","library_link_read","library_place"].map(script).join("\n")+"\n"+body);
const stamp=compile('q.tab=current.tabId;return readbackHash((await collect(q.tab,created)).added.device,await snapshotAsset("symbol"),await snapshotAsset("footprint"));');
const linkedStamp=compile(`q.tab=current.tabId;
    const observed=await observeLink();
    return {assets_sha256:observed.assets_sha256,readback_sha256:await readbackHash(observed.device,observed.sym,observed.fp)};`);
const preview=compile("return inspectPlacement(false);"),apply=compile(script("library_place_apply"));

const record=(type,id,body)=>JSON.stringify({type,id})+"||"+JSON.stringify(body)+"|\n";
const header=(docType,uuid)=>record("DOCHEAD",undefined,{docType,uuid});
async function fixture(linked=false,page="page"){
    const input={project_id:"demo",library_id:"project",name:"测试单端",page_id:page,
        symbol_id:"sym",footprint_id:"fp",device_id:"device",terminal_count:1,
        x:100.5,y:-80.5,rotation:90,mirror:true};
    if(linked)Object.assign(input,{operation:"link_project_device",symbol_name:"已有符号",footprint_name:"已有封装"});
    const asset=uuid=>({uuid,name:({sym:input.symbol_name,fp:input.footprint_name})[uuid]??input.name,libraryUuid:"demo"});
    const device={...asset("device"),symbol:asset("sym"),footprint:asset("fp"),
        otherProperty:{Designator:"U?","Add into BOM":"yes","Convert to PCB":"yes"}};
    const sym={...asset("sym"),type:2,subPartNames:[]},fp=asset("fp");
    const pin={pinId:"pin1",pinNumber:"01",pinName:"A",direction:"Undefined",x:-30,y:10,rotation:180,length:10};
    const pad={padId:"pad1",padNumber:"01",x:0,y:0,width:12,height:20};
    const raw={sym:header("SYMBOL","sym")+record("RECT","body1",{dotX1:-20,dotY1:-20,dotX2:20,dotY2:20})+
        record("ATTR","a1",{key:"Pin Number",parentId:"pin1",value:"01"}),
        fp:header("FOOTPRINT","fp")+record("PAD","pad1",{num:"01"})};
    if(linked){
        Object.assign(sym,{libraryUuid:"team",libraryType:"2",subPartNames:["A"]});
        Object.assign(fp,{libraryUuid:"team",libraryType:"4"});
        Object.assign(pin,{pinId:"nativePin",x:-30.5});
        Object.assign(pad,{padId:"nativePad",type:"NORMAL",x:12.75});
        const prefix=(type,row)=>header(type,row.uuid)+record("META","m",{title:row.name})+header(type,row.uuid);
        raw.sym=prefix("SYMBOL",sym)+record("PART","section",{})+
            record("PIN",pin.pinId,{partId:"section",x:pin.x,y:-pin.y})+
            record("ATTR","a",{key:"Pin Number",parentId:pin.pinId,value:"01"});
        raw.fp=prefix("FOOTPRINT",fp)+record("PAD",pad.padId,{num:"01",padType:"NORMAL",centerX:pad.x,centerY:pad.y});
    }
    const worker=(row,geometry)=>({
        search:async(key,lib)=>lib==="project"?[row]:[],
        get:async(key,lib)=>lib==="project" && key===row.uuid && row!==device?row:undefined,
        getDocumentSource:async(key,lib)=>lib==="project" && key===row.uuid?raw[key]:null,
        getGeometry:async(key,lib)=>lib==="project" && key===row.uuid?{uuid:key,...geometry}:null
    });
    const s={writes:[],wires:[],pin,pad,device,sym,fp,raw,selector:"project",after:()=>{}};
    const base=header("SCH_PAGE",page)+record("META","meta",{});
    const fields=[["Device","device"],["Symbol","sym"],["Footprint",""],["Unique ID",""],["Designator",null]];
    const pageSource=()=>!s.item?base:base+record("COMPONENT","p",{partId:s.partId,x:100.5,y:80.5,rotation:90,isMirror:true})+
        fields.map(([key,value],i)=>record("ATTR","a"+i,{parentId:"p",key,value})).join("");
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"demo",teamUuid:linked?"team":undefined,friendlyName:"示例"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:page,parentProjectUuid:"demo",tabId:"tab"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:page})},
        sys_FileManager:{getDocumentSource:async()=>pageSource()},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>s.selector,getSystemLibraryUuid:async()=>"system"},
        lib_Symbol:worker(sym,{pins:[pin]}),
        lib_Footprint:worker(fp,{pads:[pad]}),
        lib_Device:worker(device),sch_PrimitiveWire:{getAll:async()=>s.wires},
        sch_PrimitiveAttribute:{getAll:async()=>fields.map(([key,value],i)=>({
            primitiveId:"a"+i,key,value:key==="Footprint"&&s.nativeFootprint?s.nativeFootprint:value??"U?",parentPrimitiveId:"p"}))},
        sch_PrimitiveComponent:{
            getAll:async()=>s.item?[s.item]:[],
            get:async id=>s.item?.primitiveId===id?s.item:null,
            getAllPinsByPrimitiveId:async()=>[s.placedPin],
            create:async(...args)=>{
                s.writes.push(args);
                s.item={primitiveId:"p",componentType:"part",component:asset("device"),symbol:asset("sym"),
                    footprint:asset("fp"),uniqueId:"",designator:"U?",x:100.5,y:-80.5,rotation:90,mirror:true,
                    addIntoBom:true,addIntoPcb:true};
                if(linked)s.item.subPartName="A";
                s.placedPin={primitiveId:"a",pinNumber:"01",x:110.5,y:linked?-111:-110.5,noConnected:false};
                s.after(s,fields);
                return s.item;
            }
        }
    };
    const run=(fn,extra)=>fn(eda,{input:{...input,...extra}},"demo","示例","4",{crypto:webcrypto});
    s.restamp=async()=>Object.assign(input,await run(linkedStamp));
    if(linked)await s.restamp();
    else input.readback_sha256=await run(stamp);
    s.preview=extra=>run(preview,extra);
    s.apply=({pins,guard,tab},extra)=>run(apply,{...extra,guard,pins,tab,version:"4",expires:Date.now()/1000+60});
    return s;
}

test("place from a project search hit without a supplier code, preserving half steps and pending annotation",async()=>{
    const s=await fixture(),plan=await s.preview();
    assert.deepEqual(s.writes,[]);
    assert.deepEqual(plan.definition,["U?",null,40,40]);
    assert.deepEqual(plan.pins,[{number:"01",x:110.5,y:-110.5}]);
    const r=await s.apply(plan);
    assert.equal(r.state,"verified");
    assert.equal(r.footprint_source,"empty");
    assert.equal(r.unique_id,"");
    assert.equal(r.designator,"U?");
    assert.deepEqual(s.writes,[[s.device,100.5,-80.5,undefined,270,true,true,true]]);
});

test("empty reference owners require stable unit, exact raw and attribute evidence",async()=>{
    for(const change of [null,s=>s.partId="different",s=>s.item.symbol.libraryUuid="other",
        s=>s.item.component.name="other",s=>s.nativeFootprint="other",s=>s.raw.fp+=record("TEXT","extra",{})]){
        const s=await fixture(true);
        s.raw.sym=s.raw.sym.replace('{"type":"PART","id":"section"}||{}','{"type":"PART","id":"section"}||{"title":"A"}');
        const stampNow=await s.restamp();
        assert.ok(stampNow.readback_sha256);
        s.after=(f,fields)=>{
            for(const r of [f.item.component,f.item.symbol,f.item.footprint])r.libraryUuid="";
            f.item.subPartName=f.partId="section";
            fields[2][1]=null;
            f.nativeFootprint="fp";
            f.raw.fp=f.raw.fp.replace('{"type":"DOCHEAD"}','{"type":"DOCHEAD","ticket":5}');
            if(change)change(f);
        };
        const result=await s.apply(await s.preview());
        assert.equal(result.state,change?"unknown":"verified");
        assert.equal(s.writes.length,1);
        if(!change){
            assert.equal(result.reference_evidence,"project_attributes");
            assert.notEqual(result.readback_sha256,result.post_library_sha256);
        }
    }
});

test("rebind before dispatch and never attach a pin to an existing wire",async()=>{
    for(const change of [s=>s.selector="system",s=>s.pin.x++,s=>s.device.symbol.libraryUuid="external",
        s=>s.wires.push({line:[100,-110.5,120,-110.5]})]){
        const s=await fixture(),plan=await s.preview();
        change(s);
        assert.equal((await s.apply(plan)).state,"rejected");
        assert.deepEqual(s.writes,[]);
    }
});

test("fresh placement on a second active page requires both previous hashes and linked asset proof",async()=>{
    for(const linked of [false,true]){
        const first=await fixture(linked);
        first.after=f=>{
            f.raw.fp=f.raw.fp.replace('{"type":"DOCHEAD"}','{"type":"DOCHEAD","ticket":5}');
        };
        const receipt=await first.apply(await first.preview());
        assert.equal(receipt.state,"verified");
        assert.notEqual(receipt.readback_sha256,receipt.post_library_sha256);
        const previous={previous_placement_plan_id:"2-"+"a".repeat(64),
            previous_post_library_sha256:receipt.post_library_sha256,
            previous_library_content_sha256:receipt.library_content_sha256};
        if(linked)previous.previous_post_assets_sha256=receipt.post_assets_sha256;
        const second=await fixture(linked,"second");
        second.raw.fp=first.raw.fp;
        assert.equal((await second.preview()).issue,"created_device_changed");
        for(const key of Object.keys(previous).filter(k=>k.endsWith("_sha256"))){
            assert.equal((await second.preview({...previous,[key]:"0".repeat(64)})).issue,"created_device_changed");
        }
        const plan=await second.preview(previous);
        assert.equal(plan.readback_sha256,receipt.post_library_sha256);
        assert.equal(plan.library_content_sha256,receipt.library_content_sha256);
        second.raw.fp=second.raw.fp.replace('"ticket":5','"ticket":6');
        assert.equal((await second.apply(plan,previous)).state,"rejected");
        assert.equal(second.writes.length,0);
        second.raw.fp=first.raw.fp;
        const next=await second.apply(await second.preview(previous),previous);
        assert.equal(next.state,"verified");
        assert.equal(second.writes.length,1);
        assert.equal(next.readback_sha256,receipt.post_library_sha256);
    }
});

test("place the linked device using its existing named unit and local pin geometry, not the pad or a generated rectangle",async()=>{
    const s=await fixture(true),plan=await s.preview();
    assert.deepEqual(plan.definition,["U?",null]);
    assert.deepEqual(plan.layout,[{number:"01",pin_x:-30.5,pin_y:10,pad_x:12.75,pad_y:0}]);
    assert.deepEqual(plan.pins,[{number:"01",x:110.5,y:-111}]);
    const r=await s.apply(plan);
    assert.equal(r.state,"verified");
    assert.deepEqual(s.writes,[[s.device,100.5,-80.5,"A",270,true,true,true]]);
});

test("linked definitions are rebound before dispatch and checked after placement",async()=>{
    for(const change of [s=>s.sym.name="改名",s=>s.fp.libraryUuid="other",s=>s.raw.fp+=record("TEXT","t",{}),
        s=>s.pad.x++,s=>s.pin.pinNumber="1",s=>s.device.symbol.uuid="other",s=>s.device.footprint.libraryUuid="team"]){
        const s=await fixture(true),plan=await s.preview();
        change(s);
        assert.equal((await s.apply(plan)).state,"rejected");
        assert.deepEqual(s.writes,[]);
    }
    for(const change of [s=>s.item.footprint.name=s.device.name,s=>s.placedPin.y+=0.5,s=>s.pad.width++]){
        const s=await fixture(true);
        s.after=change;
        const r=await s.apply(await s.preview());
        assert.equal(r.state,"unknown");
        assert.equal(s.writes.length,1);
    }
});

test("wrong or missing post-dispatch evidence never confirms or retries placement",async()=>{
    for(const change of [s=>s.placedPin.y++,s=>s.placedPin.pinNumber="1",s=>s.pin.length++,
        s=>s.item.component.libraryUuid="foreign",(_,fields)=>fields.splice(3,1),
        (_,fields)=>fields[2][1]="foreign"]){
        const s=await fixture();
        s.after=change;
        const r=await s.apply(await s.preview());
        assert.equal(r.state,"unknown");
        assert.equal(r.primitive_id,"p");
        assert.equal(s.writes.length,1);
    }
});
