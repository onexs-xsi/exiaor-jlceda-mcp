const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const {join}=require("node:path");
const code=["source_guard","page_commit","components","drawing","connected","replace_part"].map(s=>fs.readFileSync(join(__dirname,"../editor",s+".js"),"utf8")).join("\n");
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
    const neighbor={...current,primitiveId:"other",uniqueId:"two",designator:"R2",x:40,
        component:{uuid:"remote"}};
    const remote=[{primitiveId:"p3",pinNumber:"1",x:40,y:20,noConnected:false},
        {primitiveId:"p4",pinNumber:"2",x:40,y:40,noConnected:false}];
    const devices=[current,neighbor];
    pins.forEach((p,i)=>p.primitiveId="p"+i);
    const counters={save:0,replace:0};
    const wires=[{primitiveId:"test",line:[10,20,40,20],net:"V"}];
    const config={};
    const symbol={uuid:"s",libraryUuid:"system",name:"R"};
    let reads=0;
    const source=()=>{
        const rows=[];
        const row=(type,id,data)=>rows.push({type,id,data});
        for(const p of devices){
            const id=p.primitiveId;
            row("COMPONENT",id,{x:p.x,y:-p.y,rotation:p.rotation,isMirror:p.mirror});
            row("ATTR",id+".name",{parentId:id,key:"Designator",value:p.designator});
            row("ATTR",id+".uid",{parentId:id,key:"Unique ID",value:p.uniqueId});
            row("ATTR",id+".device",{parentId:id,key:"Device",value:p.component.uuid});
        }
        for(const w of wires){
            const id=w.primitiveId;
            row("WIRE",id,{dots:[]});
            row("ATTR",id+".label",{parentId:id,key:"NET",value:w.net,valueVisible:true});
            row("ATTR",id+".empty",{parentId:id,key:"NET",value:"",valueVisible:true});
            for(let i=0;i<w.line.length;i+=4){
                const [x,y,u,v]=w.line.slice(i,i+4);
                row("LINE",id+"."+i,{lineGroup:id,startX:x,startY:-y,endX:u,endY:-v});
            }
        }
        row("TEXT","note",{value:"unrelated document text",size:config.other?11:10});
        config.adjust?.(rows);
        return '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"A"}|\n'+
            rows.map(({type,id,data})=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|").join("\n");
    };
    const eda={
        dmt_Schematic:{getAllSchematicPagesInfo:async()=>[page,...(config.extraPages??[])],
            getAllSchematicsInfo:async()=>[{uuid:"sch",name:"Top",parentProjectUuid:"project"}]},
        sys_FileManager:{getDocumentSource:async()=>source()},
        sch_PrimitiveWire:{getAll:async()=>wires},
        sch_PrimitiveComponent:{get:async id=>devices.find(p=>p.primitiveId===id),
            getAll:async()=>devices,
            getAllPinsByPrimitiveId:async id=>id===current.primitiveId?pins:remote},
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
                    config.afterReplace?.();
                }
                return {ok:true,value:{primitiveId:current.primitiveId,designator:"R1"}};
            }
        },
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>device,search:async(...args)=>config.search?config.search(...args):[device]},
        lib_Symbol:{get:async()=>symbol,getGeometry:async()=>{
            const geometry={uuid:"s",pins:[{pinId:"a",pinNumber:"1",x:-10,y:0},{pinId:"b",pinNumber:"2",x:10,y:0}]};
            config.geometry?.(geometry,++reads);
            return geometry;
        }},
        lib_Footprint:{get:async()=>({name:"0603"})},
        sch_Document:{save:async()=>{counters.save++;if(config.changed)config.other=true;
            config.afterSave?.();
            return !config.unsaved;}}
    };
    return {...bind(eda,page,"project",f=>f()),eda,counters,config,pins,current,wires,device,symbol,remote,neighbor,devices};
}
const yes=async()=>true;
function multiPage(){
    const ctx=fixture(),{eda,config,current}=ctx,checked=[];
    config.extraPages=[{uuid:"B",name:"Two",parentSchematicUuid:"sch"},{uuid:"C",name:"Three",parentSchematicUuid:"other"}];
    current.component.libraryUuid="project-library";
    current.symbol={uuid:"placed-symbol",libraryUuid:"project-library",name:"R"};
    const oldDevice={uuid:current.component.uuid,libraryUuid:"project-library",subPartNames:["U"],
        association:{symbol:{uuid:"placed-symbol",libraryUuid:"project-library"}}};
    const oldSymbol={...current.symbol,subPartNames:["U"]};
    const readDevice=eda.lib_Device.get,readSymbol=eda.lib_Symbol.get,readSource=eda.sch_SourcePrimitiveComponent.get;
    eda.lib_LibrariesList.getProjectLibraryUuid=async()=>"project-library";
    eda.lib_Device.get=async(id,lib)=>lib==="project-library"&&id===oldDevice.uuid?oldDevice:readDevice(id,lib);
    eda.lib_Symbol.get=async(id,lib)=>lib==="project-library"&&id===oldSymbol.uuid?oldSymbol:readSymbol(id,lib);
    eda.sch_SourcePrimitiveComponent.get=async q=>{
        if(q.primitiveId!=null) return readSource(q);
        checked.push(q);
        assert.deepEqual(q,{projectId:"project",schematicName:"Top",pageName:"Two",designator:"R1"});
        return config.sibling??{ok:false,error:{code:"PRIMITIVE_NOT_FOUND"}};
    };
    return {...ctx,oldDevice,oldSymbol,checked};
}

test("a multi-page replacement checks the exact old library unit and named sources without opening a sibling",async()=>{
    const ctx=multiPage(),{before}=await ctx.inspectReplacement(change);
    assert.deepEqual(before.sibling_pages,["B"]);
    const result=await ctx.replacePart(change,before,yes);
    assert.equal(result.state,"verified");
    assert.deepEqual(ctx.counters,{save:1,replace:1});
    assert.ok(ctx.checked.length>=3);
});
test("unloaded sibling units, unresolved sources and conflicting loaded UIDs cannot authorize a replacement",async()=>{
    for(const [reason,mutate] of [
        ["replacement_original_units",c=>{c.oldDevice.subPartNames=["U","B"];}],
        ["replacement_original_units",c=>{c.oldSymbol.subPartNames=["U","B"];}],
        ["replacement_original_units",c=>{delete c.oldSymbol.subPartNames;}],
        ["replacement_original_units",c=>{c.oldDevice.association.symbol.uuid="unrelated";}],
        ["replacement_original_units",c=>{c.current.component.libraryUuid="personal";}],
        ["replacement_sibling_scope",c=>{c.config.sibling={ok:true,value:{primitiveId:"b",designator:"R1",subPartName:"B"}};}],
        ["replacement_sibling_scope",c=>{c.config.sibling={ok:false,error:{code:"PAGE_NOT_FOUND"}};}],
        ["replacement_sibling_scope",c=>{const all=c.eda.sch_PrimitiveComponent.getAll;
            c.eda.sch_PrimitiveComponent.getAll=async(type,loaded)=>loaded?
                [...c.devices,{...c.current,primitiveId:"sibling",designator:"R3"}]:all();}]
    ]){
        const ctx=multiPage(),{before}=await ctx.inspectReplacement(change);
        mutate(ctx);
        assert.equal((await ctx.inspectReplacement(change)).issue,reason);
        assert.equal((await ctx.replacePart(change,before,yes)).state,"rejected");
        assert.deepEqual(ctx.counters,{save:0,replace:0});
    }
});
test("a sibling found after native replacement prevents save and dispatch remains single-use",async()=>{
    const ctx=multiPage(),{before}=await ctx.inspectReplacement(change);
    ctx.config.afterReplace=()=>{ctx.config.sibling={ok:true,value:{primitiveId:"b",designator:"R1"}};};
    const result=await ctx.replacePart(change,before,yes);
    assert.equal(result.state,"unknown");
    assert.deepEqual(ctx.counters,{save:0,replace:1});
});
test("source replacement preserves unique identity, placement, pin numbers and contacts",async()=>{
    const ctx=fixture();
    const {before}=await ctx.inspectReplacement(change);
    assert.equal(before.contacts.length,1);
    assert.equal(before.instance.part,"C100");
    assert.equal(before.candidate.part,"C200");
    assert.equal((await ctx.replacePart(change,JSON.parse(JSON.stringify(before)),yes)).state,"verified");
    assert.deepEqual(ctx.counters,{save:1,replace:1});
});
test("replacement checks beyond a full first search page and repeats the lookup at dispatch",async()=>{
    const ctx=fixture(),seen=[];
    let more=[];
    const first=[ctx.device,...Array.from({length:29},(_,i)=>({...ctx.device,uuid:"a"+i,name:"other"+i}))];
    ctx.config.search=async(name,lib,category,unit,size,page)=>{
        assert.equal(name,ctx.device.name);
        assert.equal(lib,"system");
        assert.equal(size,30);
        seen.push(page);
        return page===1?first:more;
    };
    const {before}=await ctx.inspectReplacement(change);
    assert.ok(before);
    assert.deepEqual(seen,[1,2]);
    more=[{...ctx.device,uuid:"other-exact-match"}];
    assert.equal((await ctx.replacePart(change,before,yes)).state,"rejected");
    assert.deepEqual(seen,[1,2,1,2]);
    more=first;
    assert.equal((await ctx.inspectReplacement(change)).issue,"replacement_conflict");
    assert.deepEqual(ctx.counters,{save:0,replace:0});
});
test("native replacement cannot select a unit or follow a contradictory exact-name hit",async()=>{
    for(const mutate of [
        ctx=>{ctx.device.subPartNames=["U","V"];},
        ctx=>{ctx.symbol.subPartNames=["U","V"];},
        ctx=>{ctx.symbol.subPartNames=["V"];},
        ctx=>{ctx.config.search=async()=>[{...ctx.device,subPartNames:["U","V"]}];},
        ctx=>{ctx.config.search=async()=>[{...ctx.device,otherProperty:{"Supplier Part":"C999"}}];},
        ctx=>{ctx.config.extraPages=[{uuid:"A",name:"Other",parentSchematicUuid:"sch"}];}
    ]){
        const ctx=fixture();
        ctx.config.geometry=g=>{g.subPartName="U";};
        const {before}=await ctx.inspectReplacement(change);
        assert.ok(before);
        mutate(ctx);
        assert.equal((await ctx.replacePart(change,before,yes)).state,"rejected");
        assert.deepEqual(ctx.counters,{save:0,replace:0});
    }
});
test("a default unit needs no echoed name, but an explicit target cannot change during replacement",async()=>{
    const plain=fixture();
    delete plain.device.subPartNames;
    plain.config.search=async()=>[{uuid:"target",name:"Resistor",libraryUuid:"system"}];
    plain.config.geometry=g=>{g.subPartName=null;};
    assert.ok((await plain.inspectReplacement(change)).before);
    const ctx=fixture();
    const {before}=await ctx.inspectReplacement(change);
    ctx.config.afterReplace=()=>{ctx.current.subPartName="V";};
    const result=await ctx.replacePart(change,before,yes);
    assert.equal(result.state,"unknown");
    assert.equal(result.source_accepted,true);
    assert.deepEqual(ctx.counters,{replace:1,save:0});
});
test("both candidate lookups must agree on numbered pins before projection",async()=>{
    for(const changeGeometry of [
        (g,i)=>{if(i===2) g.subPartName="V";},
        (g,i)=>{if(i===2) g.libraryUuid="different";},
        (g,i)=>{if(i===2) g.uuid="different";},
        (g,i)=>{if(i===1) g.pins[0].pinNumber="01";},
        g=>{g.pins[0].y=null;},
        g=>{g.pins[0].y="0";},
        g=>{g.pins[0].pinId="b";},
        g=>{g.pins[0].pinNumber=["1"];}
    ]){
        const ctx=fixture();
        ctx.config.geometry=changeGeometry;
        assert.ok((await ctx.inspectReplacement(change)).issue);
        assert.deepEqual(ctx.counters,{save:0,replace:0});
    }
});
test("a shared identity, locked child or stacked terminal blocks even an unwired replacement",async()=>{
    for(const mutate of [
        ctx=>{ctx.neighbor.uniqueId=ctx.current.uniqueId;},
        ctx=>{ctx.neighbor.designator=ctx.current.designator;},
        ctx=>{ctx.config.adjust=rows=>{rows.find(r=>r.id==="r.uid").data.locked=true;};},
        ctx=>{ctx.remote[1].x=10;},
        ctx=>{ctx.pins[1].y=20;ctx.config.geometry=g=>{g.pins[1].x=-10;};}
    ]){
        const ctx=fixture();
        ctx.wires.length=0;
        assert.ok((await ctx.inspectReplacement(change)).before);
        mutate(ctx);
        assert.equal((await ctx.inspectReplacement(change)).issue,"replacement_conflict");
        assert.deepEqual(ctx.counters,{save:0,replace:0});
    }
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

function elbow() {
    const ctx=fixture();
    ctx.wires[0].line=[10,20,30,20,30,20,30,30,30,30,40,30];
    ctx.remote[0].y=30;
    return ctx;
}

test("the whole bent wire, its label and the remote pin are reviewed without unrelated records",async()=>{
    const ctx=elbow();
    const {before}=await ctx.inspectReplacement(change);
    const [route]=before.routes;
    assert.equal(route.wire_id,"test");
    assert.equal(route.label.id,"test.label");
    assert.equal(route.label.empty_siblings,1);
    assert.equal(route.segments.length,3);
    assert.deepEqual(route.ends,[{x:10,y:20},{x:40,y:30}]);
    assert.equal(route.pins.find(p=>p.component_id==="other").pin_id,"p3");
    assert.ok(!JSON.stringify(before).includes("unrelated document text"));
    ctx.remote[0].primitiveId="new-terminal";
    assert.equal((await ctx.replacePart(change,before,yes)).state,"rejected");
    assert.deepEqual(ctx.counters,{replace:0,save:0});
});

test("replacement may regenerate local IDs while the remote terminal remains fixed",async()=>{
    const ctx=elbow();
    ctx.config.afterReplace=()=>{
        ctx.current.primitiveId="new-id";
        for(const p of ctx.pins) p.primitiveId+=".new";
    };
    const {before}=await ctx.inspectReplacement(change);
    assert.equal((await ctx.replacePart(change,before,yes)).state,"verified");
    assert.deepEqual(ctx.counters,{replace:1,save:1});
});

test("an unchanged first segment cannot hide remote or unrelated changes",async()=>{
    for(const modify of [
        ctx=>{ctx.wires[0].line[10]=50;},
        ctx=>{ctx.remote[0].x++;},
        ctx=>{ctx.remote[0].primitiveId="different";},
        ctx=>{ctx.remote[0].noConnected=true;},
        ctx=>{ctx.neighbor.uniqueId="drift";},
        ctx=>{ctx.wires[1].net="other";},
        ctx=>{ctx.config.adjust=rows=>{rows.find(r=>r.id==="test.empty").data.x=99;};},
        ctx=>{ctx.config.adjust=rows=>{rows.find(r=>r.id==="test.label").data.valueVisible=false;};}
    ]){
        const ctx=elbow();
        ctx.wires.push({primitiveId:"elsewhere",line:[-20,0,0,0],net:"N"});
        const {before}=await ctx.inspectReplacement(change);
        ctx.config.afterReplace=()=>modify(ctx);
        const result=await ctx.replacePart(change,before,yes);
        assert.equal(result.state,"unknown");
        assert.equal(result.source_accepted,true);
        assert.deepEqual(ctx.counters,{replace:1,save:0});
    }
});

test("ambiguous terminals, inconsistent source lines and duplicate active names block dispatch",async()=>{
    for(const modify of [
        ctx=>{ctx.remote[1].y=20;},
        ctx=>{ctx.remote[0].x=30;},
        ctx=>{ctx.config.adjust=rows=>{rows.find(r=>r.type==="LINE").data.endX=44;};},
        ctx=>{ctx.config.adjust=rows=>{rows.find(r=>r.id==="test.empty").data.value="V";};}
    ]){
        const ctx=fixture();
        modify(ctx);
        assert.equal((await ctx.inspectReplacement(change)).issue,"replacement_conflict");
        assert.deepEqual(ctx.counters,{replace:0,save:0});
    }
});

test("the remote pin must still agree with the unchanged source after saving",async()=>{
    const ctx=fixture();
    ctx.config.afterSave=()=>{ctx.remote[0].pinNumber="99";};
    const {before}=await ctx.inspectReplacement(change);
    const result=await ctx.replacePart(change,before,yes);
    assert.equal(result.state,"unknown");
    assert.equal(result.phase,"after_save");
    assert.ok(result.saved && result.source_accepted && !result.verified);
    assert.deepEqual(ctx.counters,{replace:1,save:1});
});

// Integrate the page wrapper with the existing wire, catalog, placement and
// single-part evidence. Only the desktop and save-scope transport are mocked.
const groupedCode=["page","edit_replace_parts","source_guard","page_commit","components","drawing","connected","replace_part"].map(s=>fs.readFileSync(join(__dirname,"../editor",s+".js"),"utf8")).join("\n");;
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const batchCall=new AsyncFunction("eda","req","uuid","friendlyName","version","setTimeout","confirmSaveBinding","saveScene",
    groupedCode+"\nreturn req.commit ? readPage(()=>applyReplacements(query.change),true) : readPage(()=>previewReplacements(query.change));");
function grouped(){
    const ctx=fixture(),{eda,devices,current,neighbor,wires,config,pins,remote,device,counters}=ctx;
    const tail={...neighbor,primitiveId:"last",designator:"R3",uniqueId:"three",x:80,
        component:{uuid:"local3"}};
    devices.push(tail);
    const all=new Map([[current,pins],[neighbor,remote],[tail,remote.map(p=>({...p,x:80,primitiveId:"end"+p.pinNumber}))]]);
    const addressed=id=>devices.find(p=>p.primitiveId===id);
    const sequence=[];
    const plan={kind:"replace_parts",device_id:change.device_id,expected_part:change.expected_part,
        targets:devices.map(p=>({id:p.primitiveId,designator:p.designator,current_part:p.supplierId}))};
    const doc={documentType:1,parentProjectUuid:"project",uuid:"A",tabId:"one"};
    eda.dmt_Project={getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Top"})};
    eda.dmt_SelectControl={getCurrentDocumentInfo:async()=>({...doc})};
    eda.dmt_Schematic.getCurrentSchematicPageInfo=async()=>(await eda.dmt_Schematic.getAllSchematicPagesInfo())[0];
    eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId=async id=>all.get(addressed(id));
    const api=eda.sch_SourcePrimitiveComponent;
    api.get=async ({primitiveId:id})=>{
        const p=addressed(id);
        return p?{ok:true,value:{...p,pins:all.get(p),properties:{
            "Unique ID":p.uniqueId,Device:p.component.uuid,"Supplier Part":p.supplierId,
            "Add into BOM":"yes","Convert to PCB":"yes"}}}:null;
    };
    api.replace=async input=>{
        const p=addressed(input.primitiveId);
        assert.equal(input.name,device.name);
        assert.equal(input.pageName,"One");
        sequence.push(p.designator);
        const step=++counters.replace;
        if(step===config.rejectAt) return {ok:false,error:{code:"REPLACE_REJECTED"}};
        if(step!==config.staleAt){
            p.supplierId=change.expected_part;
            p.component={uuid:"local-after"+step,libraryUuid:"system",name:device.name};
            if(config.regenerate){
                p.primitiveId+=".new";
                all.get(p).forEach(pin=>pin.primitiveId+=".new");
            }
        }
        config.mutate?.(step,p);
        if(step===config.timeoutAt)throw Error("missing asynchronous reply");
        return {ok:true,value:{primitiveId:p.primitiveId,designator:p.designator}};
    };
    const inspect=()=>run();
    const run=preview=>batchCall(eda,{commit:!!preview,input:{
        change:plan,page_id:"A",save:true,tab:"one",version:"V",expires:Date.now()/1000+600,
        replacement:preview?.before,guard:preview?.guard,save_binding:preview?.binding
    }},"project","Top","V",fn=>fn(),async()=>config.authorized!==false,async()=>({summary:{},binding:{}}));
    return {...ctx,plan,inspect,run,doc,sequence,tail};
}
const rowStates=result=>result.replacement_steps.map(s=>s.state);
test("batch replacement binds both sides of a common wire, replaces in order and saves exactly once",async()=>{
    for(const regenerate of [false,true]){
        const ctx=grouped();
        ctx.config.regenerate=regenerate;
        const preview=await ctx.inspect();
        assert.equal(preview.before.targets.length,3);
        assert.deepEqual(preview.before.targets.map(r=>r.instance.designator),["R1","R2","R3"]);
        assert.equal(preview.before.targets[1].routes[0].pins.length,2);
        assert.deepEqual(ctx.counters,{save:0,replace:0});
        const out=await ctx.run(JSON.parse(JSON.stringify(preview)));
        assert.equal(out.state,"verified");
        assert.deepEqual(rowStates(out),["confirmed","confirmed","confirmed"]);
        assert.equal(out.replacement_steps[0].primitive_id,regenerate?"r.new":"r");
        assert.equal(out.confirmed_steps,3);
        assert.deepEqual(ctx.sequence,["R1","R2","R3"]);
        assert.deepEqual(ctx.counters,{save:1,replace:3});
        assert.equal((await ctx.run(preview)).state,"rejected");
        assert.deepEqual(ctx.counters,{save:1,replace:3});
    }
});

test("a stale last item, changed candidate or missing confirmation prevents the first dispatch",async()=>{
    for(const spoil of [
        c=>{c.tail.designator="R7";},
        c=>{c.tail.supplierId="C199";},
        c=>{c.tail.footprint.name="0402";},
        c=>{c.tail.x+=4;},
        c=>{c.config.authorized=false;},
        c=>{c.device.name="changed";},
        c=>{c.wires[0].net="X";},
        c=>{c.plan.targets.reverse();},
        c=>{c.plan.targets[2].id="r";}
    ]){
        const ctx=grouped();
        const preview=await ctx.inspect();
        assert.ok(preview.before);
        spoil(ctx);
        const out=await ctx.run(preview);
        assert.equal(out.state,"rejected");
        assert.equal(out.confirmed_steps,0);
        assert.deepEqual(ctx.counters,{save:0,replace:0});
    }
});

test("a rejected or uncertain native step stops the suffix and never saves or retries",async()=>{
    for(const [option,accepted,state] of [["rejectAt",false,"rejected"],["timeoutAt",null,"unknown"],
        ["staleAt",true,"unknown"]]){
        const ctx=grouped(),preview=await ctx.inspect();
        ctx.config[option]=2;
        const result=await ctx.run(preview);
        assert.equal(result.state,"unknown");
        assert.equal(result.confirmed_steps,1);
        assert.deepEqual(rowStates(result),["confirmed",state,"not_attempted"]);
        assert.equal(result.replacement_steps[1].source_accepted,accepted);
        assert.deepEqual(ctx.counters,{save:0,replace:2});
        assert.deepEqual(ctx.sequence,["R1","R2"]);
    }
});

test("never save a collateral change, shifted terminal or loss of save authority",async()=>{
    for(const drift of [
        c=>{c.config.other=true;},
        c=>{c.wires[0].line[2]++;},
        c=>{c.remote[1].x++;},
        c=>{c.tail.component.uuid="drift";},
        c=>{c.current.addIntoBom=false;},
        c=>{c.config.authorized=false;}
    ]) {
        const ctx=grouped(),preview=await ctx.inspect();
        ctx.config.mutate=()=>drift(ctx);
        const result=await ctx.run(preview);
        assert.equal(result.state,"unknown");
        assert.deepEqual(ctx.counters,{save:0,replace:1});
    }
});

test("verified per-item observations never imply a verified page save",async()=>{
    for(const [saveErr,expected] of [[true,"save_failed"],[false,"unknown"]]){
        const ctx=grouped(),preview=await ctx.inspect();
        ctx.config.unsaved=saveErr;
        ctx.config.afterSave=()=>{ctx.current.supplierId="old-code-restored";};
        const result=await ctx.run(preview);
        assert.equal(result.state,expected);
        assert.equal(result.confirmed_steps,3);
        assert.equal(result.saved,!saveErr);
        assert.deepEqual(ctx.counters,{save:1,replace:3});
    }
});
