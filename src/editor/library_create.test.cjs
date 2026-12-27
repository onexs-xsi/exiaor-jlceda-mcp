const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {webcrypto}=require("node:crypto");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const compile=write=>new AsyncFunction("eda","req","uuid","friendlyName","version","globalThis","setTimeout",
    ["desktop","source_guard","library_create_scope","library_create_read","library_create_source",...(write?["library_create_canvas","library_create_apply"]:[])]
        .map(f=>readFileSync(join(__dirname,f+".js"),"utf8")).join("\n")+
        (write?"":"\nreturn inspectLibrary();"));
const preview=compile(false),apply=compile(true);
const encode=(type,id,body,ticket=1)=>JSON.stringify({type,ticket,id})+"||"+JSON.stringify(body)+"|\n";
const header=(docType,uuid)=>encode("DOCHEAD",undefined,{docType,uuid},0);
const layout=[
    {number:"01",name:"A",direction:"Undefined",pin_x:-30,pin_y:10,pin_rotation:180,length:10,
        pad_x:-20,pad_y:5,pad_width:20,pad_height:30},
    {number:"02",name:"B",direction:"Passive",pin_x:30,pin_y:-10,pin_rotation:0,length:10,
        pad_x:20,pad_y:-5,pad_width:20,pad_height:30}
];

function fixture(padGeometry=layout){
    const project={uuid:"p",friendlyName:"示例",teamUuid:"team"};
    const query={library_id:"project",page_id:"page",name:"演示器件",designator:"U?",
        body_width:40,body_height:40,pin_length:10};
    const s={writes:[],waits:[],tab:"tab",selector:"project",layerLocked:false,
        onCreate:()=>{},onGet:()=>{},afterWrite:()=>{},sourceBefore:"",changedPin:false,
        items:{symbol:[],footprint:[],device:[]},source:{}};
    const service=(kind,type)=>({
        search:async (key,lib)=>{assert.equal(lib,"project");return s.items[kind];},
        create:async(lib,name,classification,links,description,props)=>{
            assert.equal(lib,"project");
            assert.deepEqual(classification,[]);
            s.writes.push("create_"+kind);
            const key=kind+"_new";
            const row={uuid:key,name,libraryUuid:"p",libraryType:String(type)};
            if(kind==="device"){
                assert.deepEqual(links,{symbolUuid:"symbol_new",footprintUuid:"footprint_new"});
                assert.deepEqual(props,{designator:"U?",addIntoBom:true,addIntoPcb:true});
                row.symbol={uuid:links.symbolUuid,libraryUuid:"p"};
                row.footprint={uuid:links.footprintUuid,libraryUuid:"p"};
                row.otherProperty={"Designator":props.designator,"Add into BOM":"yes","Convert to PCB":"yes"};
            }else{
                if(type===2){
                    assert.equal(links,2);
                    Object.assign(row,{subPartNames:[],type:2});
                }
                s.source[key]=header(kind.toUpperCase(),key)+encode("META","META",{title:name})+
                    encode("CANVAS","CANVAS",{originX:0,originY:0},2)+
                    (type===4?encode("LAYER",'["LAYER",1]',{layerType:"TOP",locked:s.layerLocked,use:true},3):
                        encode("PART","unit1",{title:name+".1",Footprints:[]},3)+s.sourceBefore);
            }
            s.items[kind].push(row);
            s.onCreate(kind,row);
            return key;
        },
        get:async(key,lib)=>{
            assert.equal(lib,"project");
            if(type===3)return undefined;
            const row=s.items[kind].find(r=>r.uuid===key);
            s.onGet(kind,row);
            return row;
        },
        getDocumentSource:async(key,lib)=>{assert.equal(lib,"project");return s.source[key];},
        getGeometry:async(key,lib)=>{
            assert.equal(lib,"project");
            if(type===2)return {uuid:key,pins:layout.map((t,i)=>({pinId:"a"+i,pinNumber:t.number,pinName:t.name,
                x:t.pin_x,y:s.changedPin?0:t.pin_y,rotation:t.pin_rotation,
                side:i?"right":"left",length:t.length,direction:t.direction}))};
            if(s.delayedPads){s.delayedPads--;return {uuid:key,pads:[]};}
            return {uuid:key,pads:padGeometry.map((t,i)=>({padId:"p"+i,padNumber:t.number,layerIds:[1],
                x:t.pad_x,y:t.pad_y,rotation:0,width:t.pad_width,height:t.pad_height,type:"NORMAL",shape:"RECT"}))};
        }
    });
    const save=async kind=>{
        assert.equal(kind,s.focus?.kind);
        s.saved=(s.saved??[]).concat(kind);
        if(s.onSave)return s.onSave(kind);
        return !s.failSave;
    };
    const eda={
        dmt_Project:{getCurrentProjectInfo:async()=>project},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>s.focus??({parentProjectUuid:"p",uuid:"page",documentType:1,tabId:s.tab})},
        dmt_EditorControl:{
            getSplitScreenIdByTabId:async()=>"active",
            openLibraryDocument:async(lib,type,key)=>{
                assert.equal(lib,"project");
                if(s.refuseOpen)return undefined;
                s.focus={parentLibraryUuid:"team",uuid:key,documentType:Number(type),tabId:key+"@p",kind:type==="2"?"symbol":"footprint"};
                s.canvas=s.source[key].replace('"docType":"FOOTPRINT"','"docType":"PCB"');
                if(!s.canvas.includes('"CANVAS"'))s.canvas+="\n"+encode("CANVAS","CANVAS",{originX:0,originY:0},4);
                const single=s.canvas.trim().split("\n").filter(Boolean).filter((line,i)=>!i||!line.includes('"DOCHEAD"'));
                s.canvas=single.map(line=>line.endsWith("|")?line:line+"|").join("\n");
                if(type==="4"&&!s.canvas.includes('"type":"LAYER"')){
                    s.canvas+="\n"+encode("LAYER",'["LAYER",1]',{layerType:"TOP",locked:false,use:true},5)+
                        encode("RULE_TEMPLATE","template",{name:"default"},6);
                }
                return key;
            },
            getDocumentReadyState:async tab=>s.focus?.tabId===tab?"ready":"notLoaded",
            activateDocument:async tab=>{assert.equal(tab,s.tab);if(s.refuseRestore)return false;s.focus=null;return true;}
        },
        sys_FileManager:{
            getDocumentSource:async()=>s.focus?s.canvas:header("SCH_PAGE","page")+encode("META","META",{}),
            setDocumentSource:async raw=>{
                const {kind,uuid}=s.focus;
                s.writes.push("write_"+kind);
                if(kind==="footprint"){
                    raw=raw.replaceAll('"relativeAngle":0','"relativeAngle":null')+"|\n"+
                        encode("NET",JSON.stringify(["NET",s.namedNet??""]),{netType:null,isPositiveNet:false},29).slice(0,-2);
                }
                s.canvas=raw;
                s.source[uuid]=raw.replace('"type":"PART"','"type":"PART","firstTicket":1')
                    .replace('"docType":"PCB"','"docType":"FOOTPRINT"')+
                    (kind==="footprint"?"|\n"+encode("PANELIZE","PANELIZE",{on:false,row:1,column:1},11):"");
                s.afterWrite(kind);
                return !s.failWrite;
            }
        },
        sch_Document:{save:()=>save("symbol")},pcb_Document:{save:()=>save("footprint")},
        lib_LibrariesList:{getProjectLibraryUuid:async()=>s.selector,getSystemLibraryUuid:async()=>"system"},
        lib_Symbol:service("symbol",2),lib_Footprint:service("footprint",4),lib_Device:service("device",3)
    };
    eda.lib_Footprint.openInEditor=(key,lib,split)=>eda.dmt_EditorControl.openLibraryDocument(lib,"4",key,split);
    const run=(fn,input)=>fn(eda,{input},"p","示例","4",{crypto:webcrypto},
        (done,delay)=>{s.waits.push(delay);queueMicrotask(done);});
    s.project=project;
    s.preview=extra=>run(preview,{...query,...extra});
    s.apply=async (prior,extra={})=>{
        const {guard,tab,inventory_sha256}=prior??await s.preview();
        return run(apply,{...query,layout,guard,tab,inventory_sha256,expires:Date.now()/1000+60,version:"4",...extra});
    };
    return s;
}

test("new singleton assets keep native coordinates and project-search association evidence",async()=>{
    const s=fixture();
    s.items.symbol.push({uuid:"old",name:"已用",libraryUuid:"another"});
    const plan=await s.preview();
    assert.deepEqual(s.writes,[]);
    const result=await s.apply(plan);
    assert.deepEqual(s.writes,["create_symbol","write_symbol","create_footprint","write_footprint","create_device"]);
    assert.deepEqual(s.saved,["symbol","footprint"]);
    assert.equal(s.focus,null);
    assert.equal(result.state,"verified");
    assert.ok(!Object.hasOwn(result,"failure_step"));
    assert.match(result.readback_sha256,/^[0-9a-f]{64}$/);
    assert.equal(result.device_evidence,"project_search");
    assert.deepEqual(result.layout,layout);
    const body=(key,type)=>s.source[key].trim().split("\n").map(line=>line.replace(/\|$/,"").split("||").map(x=>JSON.parse(x)))
        .filter(([h])=>h.type===type).map(([,v])=>v);
    assert.deepEqual(body(result.symbol_id,"PIN").map(p=>[p.x,p.y,p.rotation]),[[-30,-10,0],[30,10,180]]);
    assert.deepEqual(body(result.footprint_id,"PAD").map(p=>[p.num,p.centerY]),[["01",5],["02",-5]]);
    assert.equal((await s.preview()).issue,"library_conflict");
});

test("fractional mil SMD coordinates must survive both source and geometry readback",async()=>{
    const pads=layout.map((t,i)=>({...t,pad_x:i?9.843:-9.842,pad_y:i?12.796:-12.795,
        pad_width:15.001,pad_height:25.591}));
    const s=fixture(pads);
    const result=await s.apply(null,{layout:pads});
    assert.equal(result.state,"verified");
    assert.deepEqual(result.layout,pads);
    const rows=s.source[result.footprint_id].trim().split("\n")
        .filter(line=>line.includes('"type":"PAD"'))
        .map(line=>JSON.parse(line.replace(/\|$/,"").split("||")[1]));
    assert.deepEqual(rows.map(p=>[p.centerX,p.centerY,p.defaultPad.width,p.defaultPad.height]),
        [[-9.842,-12.795,15.001,25.591],[9.843,12.796,15.001,25.591]]);
    const changed=fixture([{...pads[0],pad_width:15},pads[1]]);
    const stopped=await changed.apply(null,{layout:pads});
    assert.equal(stopped.state,"unknown");
    assert.equal(stopped.phase,"verify_footprint");
    assert.equal(stopped.failure_step,"project_geometry");
    assert.ok(!changed.writes.includes("create_device"));
});

test("foreign selector, expired approval or changed inventory cannot create anything",async()=>{
    for(const change of [s=>s.selector="system",s=>s.tab="other",
        s=>s.items.device.push({name:"other",uuid:"peer",libraryUuid:"p"}),()=>{}]){
        const s=fixture(),plan=await s.preview();
        const changed=change(s);
        const r=await s.apply(plan,changed===undefined?{expires:0}:{});
        assert.equal(r.state,"rejected");
        assert.deepEqual(s.writes,[]);
    }
});

test("ambiguous new owner or nonempty symbol never receives source updates",async()=>{
    for(const alter of [s=>s.onCreate=(_,item)=>item.libraryUuid="foreign",
        s=>s.sourceBefore=encode("PIN","existing",{x:5,y:1},3),
        s=>s.onGet=()=>s.tab="other"]){
        const s=fixture();
        alter(s);
        const r=await s.apply();
        assert.equal(r.state,"unknown");
        assert.equal(r.symbol_id,"symbol_new");
        assert.deepEqual(s.writes,["create_symbol"]);
    }
});

test("failed pin, layer or device evidence stops at the affected step and retains IDs",async()=>{
    const pin=fixture();
    pin.changedPin=true;
    assert.equal((await pin.apply()).state,"unknown");
    assert.deepEqual(pin.writes,["create_symbol","write_symbol"]);
    const pad=fixture();
    pad.layerLocked=true;
    assert.equal((await pad.apply()).footprint_id,"footprint_new");
    assert.equal(pad.writes.at(-1),"create_footprint");
    const device=fixture();
    device.onCreate=(kind,row)=>{if(kind==="device")row.footprint.uuid="wrong";};
    const result=await device.apply();
    assert.equal(result.state,"unknown");
    assert.equal(result.failure_step,"device_association");
    assert.equal(result.device_id,"device_new");
    assert.equal(result.verified,false);
});

function continuation(prior,phase,footprint=false){
    const created={symbol_id:"symbol_new",...(footprint?{footprint_id:"footprint_new"}:{})};
    return {layout,inventory_sha256:prior.inventory_sha256,continue_plan_id:"1-"+"a".repeat(64),
        continuation:{phase,created,pending_source:phase.startsWith("inspect_")?phase.slice(8):null}};
}

test("delayed project pad geometry refreshes only the read side",async()=>{
    for(const preSyncReads of [4,5]){
        const s=fixture();
        s.delayedPads=preSyncReads;
        const result=await s.apply();
        const synchronized=preSyncReads===4;
        assert.equal(result.state,synchronized?"verified":"unknown");
        assert.equal(result.failure_step,synchronized?undefined:"project_geometry");
        assert.deepEqual(s.waits,[150,350,700,1000]);
        assert.equal(s.delayedPads,0);
        assert.deepEqual(s.saved,["symbol","footprint"]);
        assert.deepEqual(s.writes,["create_symbol","write_symbol","create_footprint","write_footprint",
            ...(synchronized?["create_device"]:[])]);
    }
});

test("a project worker's team metadata cannot redirect reads or grant device ownership",async()=>{
    for(const bad of [false,true]){
        const s=fixture();
        s.onCreate=(kind,row)=>{
            if(kind!=="device"||bad)row.libraryUuid="team";
            if(kind==="symbol")s.source[row.uuid]=header("SYMBOL",row.uuid)+
                encode("META","META",{title:row.name})+encode("DOCHEAD",undefined,{docType:"SYMBOL",uuid:row.uuid},2)+
                encode("PART","part1",{title:row.name+".1",Footprints:[]},3).slice(0,-2);
            if(kind==="footprint")s.source[row.uuid]=header("FOOTPRINT",row.uuid)+encode("META","META",{title:row.name});
        };
        const r=await s.apply();
        assert.equal(r.state,bad?"unknown":"verified");
        assert.equal((s.source.symbol_new.match(/DOCHEAD/g)||[]).length,1);
        assert.match(s.source.footprint_new,/TOP/);
    }
});

test("resume an inspected blank only once and reject conflicting native headers",async()=>{
    const s=fixture(),prior=await s.preview();
    s.sourceBefore=header("SYMBOL","unrelated");
    assert.equal((await s.apply(prior)).phase,"inspect_symbol");
    const extra=continuation(prior,"inspect_symbol");
    assert.equal((await s.preview(extra)).issue,"library_continuation");
    s.source.symbol_new=header("SYMBOL","symbol_new")+encode("META","META",{title:"演示器件"})+
        encode("PART","unit1",{title:"演示器件.1",Footprints:[]},3);
    const fresh=await s.preview(extra);
    assert.match(fresh.continuation_sha256,/^[a-f0-9]{64}$/);
    const use=()=>s.apply(fresh,{...extra,continuation_sha256:fresh.continuation_sha256});
    const old=s.source.symbol_new;
    s.source.symbol_new+=encode("ATTR","attr",{value:"changed"});
    assert.equal((await use()).state,"rejected");
    assert.deepEqual(s.writes,["create_symbol"]);
    s.source.symbol_new=old;
    assert.equal((await use()).state,"verified");
    assert.deepEqual(s.writes,["create_symbol","write_symbol","create_footprint","write_footprint","create_device"]);
    assert.equal((await use()).state,"rejected");
});

test("a dispatched definition must match both source and geometry and is never written twice",async()=>{
    const s=fixture(),prior=await s.preview();
    s.changedPin=true;
    assert.equal((await s.apply(prior)).phase,"verify_symbol");
    const extra=continuation(prior,"verify_symbol");
    assert.equal((await s.preview(extra)).issue,"library_continuation");
    s.changedPin=false;
    const fresh=await s.preview(extra);
    assert.match(fresh.continuation_sha256,/^[a-f0-9]{64}$/);
    assert.equal((await s.apply(fresh,{...extra,continuation_sha256:fresh.continuation_sha256})).state,"verified");
    assert.equal(s.writes.filter(x=>x.startsWith("write_symbol")).length,1);
});

test("no page save and no second creation after a refused open, changed tab or failed definition save",async()=>{
    const denied=fixture();
    denied.refuseOpen=true;
    const refused=await denied.apply();
    assert.equal(refused.phase,"inspect_symbol");
    assert.equal(refused.failure_step,"open_canvas");
    assert.deepEqual(denied.writes,["create_symbol"]);
    const lost=fixture();
    lost.afterWrite=()=>lost.focus.tabId="elsewhere";
    const interrupted=await lost.apply();
    assert.equal(interrupted.state,"unknown");
    assert.equal(interrupted.failure_step,"canvas_source");
    assert.equal(lost.saved,undefined);
    assert.equal(lost.focus.tabId,"elsewhere");
    const fail=fixture();
    fail.failSave=true;
    const failed=await fail.apply();
    assert.equal(failed.state,"unknown");
    assert.equal(failed.failure_step,"save_response");
    assert.deepEqual(fail.saved,["symbol"]);
    assert.deepEqual(fail.writes,["create_symbol","write_symbol"]);
    const wired=fixture();
    wired.namedNet="unrelated";
    assert.equal((await wired.apply()).phase,"verify_footprint");
    assert.deepEqual(wired.saved,["symbol"]);
});

test("a missing write or save acknowledgement never falls through to worker sync or retry",async()=>{
    const write=fixture();
    write.failWrite=true;
    write.refuseRestore=true;
    const rejected=await write.apply();
    assert.equal(rejected.state,"unknown");
    assert.equal(rejected.failure_step,"write_response");
    assert.equal(write.saved,undefined);
    for(const save of [()=>false,()=>undefined,()=>{throw Error("private detail");}]){
        const s=fixture();
        s.onSave=kind=>kind==="symbol"?true:save();
        const result=await s.apply();
        assert.equal(result.state,"unknown");
        assert.equal(result.failure_step,"save_response");
        assert.equal(result.footprint_id,"footprint_new");
        assert.ok(!JSON.stringify(result).includes("private detail"));
        assert.deepEqual(s.waits,[]);
        assert.deepEqual(s.saved,["symbol","footprint"]);
        assert.deepEqual(s.writes,["create_symbol","write_symbol","create_footprint","write_footprint"]);
    }
});

test("the same verification phase identifies canvas, restoration and project-source failures",async()=>{
    for(const expected of ["saved_canvas_source","restore_page","project_source","project_metadata"]){
        const s=fixture();
        s.onSave=kind=>{
            if(kind==="footprint"){
                if(expected==="saved_canvas_source")s.canvas="";
                if(expected==="restore_page")s.refuseRestore=true;
                if(expected==="project_source")s.source.footprint_new=s.source.footprint_new.replace('"centerX":-20','"centerX":-19');
                if(expected==="project_metadata")s.onGet=(k,row)=>{if(k==="footprint")row.libraryUuid="other";};
            }
            return true;
        };
        const result=await s.apply();
        assert.equal(result.phase,"verify_footprint");
        assert.equal(result.state,"unknown");
        assert.equal(result.failure_step,expected);
        assert.deepEqual(s.saved,["symbol","footprint"]);
        assert.equal(s.writes.at(-1),"write_footprint");
    }
});
