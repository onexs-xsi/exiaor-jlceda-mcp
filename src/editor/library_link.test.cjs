const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const script=f=>readFileSync(join(__dirname,f+".js"),"utf8");
const common=["desktop","source_guard","library_create_scope","library_create_read","library_link_read","library_link"].map(script).join("\n");
const run=body=>new AsyncFunction("eda","req","uuid","friendlyName","version","globalThis",common+"\n"+body);
const preview=run("return previewLink();"),apply=run(script("library_link_apply"));
const record=(type,id,data)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|\n";
const header=(docType,uuid)=>record("DOCHEAD",undefined,{uuid,docType});
function fixture(){
    const q={library_id:"project",name:"测试器件",designator:"J?",page_id:"page",
        symbol_id:"s",symbol_name:"双端",footprint_id:"f",footprint_name:"双焊盘"};
    const asset=(uuid,name,libraryType)=>({uuid,name,libraryType,libraryUuid:"team"});
    const sym={...asset("s",q.symbol_name,"2"),type:2,subPartNames:["A"]};
    const fp=asset("f",q.footprint_name,"4");
    const s={q,writes:[],selectors:[],sym,fp,devices:[],tab:"active",after:()=>{},symbols:[sym],footprints:[fp]};
    const source=(type,row)=>header(type,row.uuid)+record("META","m",{title:row.name})+header(type,row.uuid);
    const nums=["01","2"];
    s.symRaw=source("SYMBOL",sym)+record("PART","p",{})+nums.map((value,i)=>
        record("PIN","i"+i,{partId:"p"})+record("ATTR","a"+i,{key:"Pin Number",parentId:"i"+i,value})).join("");
    s.fpRaw=source("FOOTPRINT",fp)+nums.map((num,i)=>record("PAD","j"+i,{num,padType:"NORMAL",hole:null})).join("");
    s.pins=nums.map((pinNumber,i)=>({pinId:"i"+i,pinNumber,x:i*20-10,y:0}));
    s.pads=nums.map((padNumber,i)=>({padId:"j"+i,padNumber,x:i*40-20,y:5,type:"NORMAL"})).reverse();
    const worker=(rows,type)=>({
        search:async(_,selector)=>{s.selectors.push(selector);return rows;},
        get:async(id,selector)=>{
            s.selectors.push(selector);
            if(type==="dev" && s.noDetail)throw Error("detail unavailable");
            return type==="dev"?undefined:rows.find(r=>r.uuid===id);
        },
        getGeometry:async(uuid,selector)=>{s.selectors.push(selector);return type==="sym"?{uuid,pins:s.pins}:{uuid,pads:s.pads};},
        getDocumentSource:async(id,selector)=>{s.selectors.push(selector);return type==="sym"?s.symRaw:s.fpRaw;}
    });
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"p",teamUuid:"team",friendlyName:"示例"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:"page",tabId:s.tab,documentType:1,parentProjectUuid:"p"})},
        sys_FileManager:{getDocumentSource:async()=>header("SCH_PAGE","page")+record("META","meta",{})},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>"project",getSystemLibraryUuid:async()=>"system"},
        lib_Symbol:worker(s.symbols,"sym"),lib_Footprint:worker(s.footprints,"fp"),
        lib_Device:{...worker(s.devices,"dev"),create:async(...args)=>{
            const name=args[1],props=args[5];
            s.writes.push(args);
            const row={uuid:"d",libraryUuid:"p",name,symbol:{uuid:"s",libraryUuid:"p",name:q.symbol_name},
                footprint:{uuid:"f",libraryUuid:"p",name:q.footprint_name},symbolUuid:"s",footprintUuid:"f",
                otherProperty:{Designator:props.designator,Symbol:"s",Footprint:"f","Convert to PCB":"yes","Add into BOM":"yes"}};
            s.devices.push(row);
            s.after(row);
            return row.uuid;
        }}
    };
    const call=(fn,input)=>fn(eda,{input},"p","示例","4",{crypto:webcrypto});
    s.preview=()=>call(preview,{...q});
    s.apply=plan=>call(apply,{...q,tab:plan.tab,guard:plan.guard,inventory_sha256:plan.inventory_sha256,
        assets_sha256:plan.assets_sha256,version:"4",expires:Date.now()/1000+60});
    return s;
}

test("reuse existing symbol and footprint by project-worker IDs with separate names and terminal order",async()=>{
    const s=fixture();
    s.symRaw=s.symRaw.slice(0,-2);
    s.fpRaw=s.fpRaw.slice(0,-2);
    const plan=await s.preview();
    assert.deepEqual(s.writes,[]);
    assert.deepEqual(plan.mapping,[{number:"01",pin_x:-10,pin_y:0,pad_x:-20,pad_y:5},
        {number:"2",pin_x:10,pin_y:0,pad_x:20,pad_y:5}]);
    const r=await s.apply(plan);
    assert.equal(r.state,"verified");
    assert.equal(r.device_evidence,"project_search");
    assert.equal(r.assets_sha256,plan.assets_sha256);
    assert.deepEqual(s.writes,[["project",s.q.name,[],{symbolUuid:"s",footprintUuid:"f"},
        undefined,{designator:"J?",addIntoBom:true,addIntoPcb:true}]]);
    assert.deepEqual([...new Set(s.selectors)],["project"]);
    assert.equal((await s.preview()).issue,"device_name_taken");
});

test("rejected detail lookup requires every project inventory reference to agree",async()=>{
    for(const change of [null,d=>delete d.symbol.name,d=>delete d.footprintUuid,
        d=>delete d.otherProperty.Footprint,d=>d.symbol.libraryUuid="other"]){
        const s=fixture();
        s.noDetail=true;
        if(change)s.after=change;
        const result=await s.apply(await s.preview());
        assert.equal(result.state,change?"unknown":"verified");
        if(!change)assert.equal(result.device_evidence,"project_search");
        assert.equal(s.writes.length,1);
    }
});

test("reject ownership, ambiguity, unexpected second document and incomplete terminal evidence",async()=>{
    for(const change of [s=>s.q.library_id="team",s=>s.sym.libraryUuid="foreign",s=>s.sym.subPartNames=["A","B"],
        s=>s.symbols.push({...s.sym,uuid:"alias"}),s=>s.devices.push({uuid:"old",name:s.q.name}),
        s=>s.symRaw=s.symRaw.replace(header("SYMBOL","s")+record("PART","p",{}),header("SYMBOL","wrong")+record("PART","p",{})),
        s=>s.pads.pop(),s=>s.pads.push({padId:"third",padNumber:"3",type:"NORMAL",x:1,y:2}),
        s=>s.pads[0].padId="other",s=>s.pads[0].padNumber="01",s=>s.pads[1].padNumber="1",
        s=>s.pads[1].holeType="ROUND",s=>s.pins[1].pinId=s.pins[0].pinId]){
        const s=fixture();
        change(s);
        assert.ok((await s.preview()).issue);
        assert.deepEqual(s.writes,[]);
    }
});

test("pre-dispatch changes stop the write; post-dispatch changes stay unknown without replay",async()=>{
    for(const change of [s=>s.tab="other",s=>s.pins[0].x++,s=>s.fpRaw+=record("TEXT","new",{})]){
        const s=fixture(),plan=await s.preview();
        change(s);
        assert.equal((await s.apply(plan)).state,"rejected");
        assert.equal(s.writes.length,0);
    }
    for(const change of [(s,d)=>d.footprint.libraryUuid="team",(s,d)=>d.symbol.uuid="other",
        (s,d)=>d.otherProperty.Footprint="changed",s=>s.pads[0].x++,s=>s.symRaw+=record("TEXT","new",{})]){
        const s=fixture();
        s.after=d=>change(s,d);
        const r=await s.apply(await s.preview());
        assert.equal(r.state,"unknown");
        assert.equal(r.device_id,"d");
        assert.equal(s.writes.length,1);
    }
});
