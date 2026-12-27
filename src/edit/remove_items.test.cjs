const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8");
const call=entry=>new ((async()=>{}).constructor)("eda","req","uuid","friendlyName","version","confirmSaveBinding",
    ["page","source_guard","page_commit","drawing","item_evidence","components",entry].map(load).join("\n"));
const preview=call("prepare"),dispatch=call("apply");

function fixture(kind){
    const isPart=kind==="remove_part",id=isPart?"u":"t",calls=[],rows=[];
    const add=(type,id,data)=>rows.push({head:{type,id,ticket:rows.length+1},data});
    add("CANVAS","canvas",{});add("TEXT","t",{x:3,y:-4,value:"note",rotation:0});
    add("COMPONENT","u",{partId:"A",x:1,y:-2,rotation:0,isMirror:false});
    const attributes=[["Device","device"],["Symbol","sym"],["Unique ID","uid"],["Designator","U1"],["Tolerance","1%"]]
        .map(([key,value],i)=>({primitiveId:"attr"+i,parentPrimitiveId:"u",key,value}));
    attributes.forEach(a=>add("ATTR",a.primitiveId,{parentId:"u",key:a.key,value:a.value}));
    add("WIRE","other",{dots:[]});
    const page={uuid:"p",parentSchematicUuid:"s",name:"Sheet"};
    const active={uuid:"p",parentProjectUuid:"project",documentType:1,tabId:"t1"};
    const text={primitiveId:"t",content:"note",x:3,y:4,rotation:0};
    const part={primitiveId:"u",componentType:"part",uniqueId:"uid",designator:"U1",subPartName:"A",
        component:{uuid:"device"},symbol:{uuid:"sym"},x:1,y:2,rotation:0,mirror:false};
    const f={rows,attributes,part,text,calls};
    let removed=false;
    const del=async key=>{
        assert.equal(key,id);calls.push("delete");removed=true;
        if(!f.stale) for(let i=rows.length-1;i>=0;i--){
            if(rows[i].head.id===key || rows[i].data.parentId===key)rows.splice(i,1);
        }
        f.after?.();return true;
    };
    const eda={dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"})},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>active},dmt_Schematic:{getCurrentSchematicPageInfo:async()=>page},
        sys_FileManager:{getDocumentSource:async()=>['{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"p"}|',
            ...rows.map(r=>JSON.stringify(r.head)+"||"+JSON.stringify(r.data)+"|")].join("\n")},
        sch_PrimitiveText:{get:async()=>text,getAll:async()=>!isPart&&removed?[]:[text],delete:del},
        sch_PrimitiveComponent:{get:async()=>isPart&&removed&&!f.stillPresent?undefined:part,getAll:async()=>isPart&&removed?[]:[part],
            getAllPinsByPrimitiveId:async()=>[],delete:del},
        sch_PrimitiveAttribute:{getAll:async owner=>isPart&&removed&&!f.orphan?[]:attributes.filter(a=>f.includeForeign||a.parentPrimitiveId===owner)},
        sch_Document:{save:async()=>{calls.push("save");return true;}}};
    const change={kind,id},invoke=(fn,input)=>fn(eda,{input},"project","Demo","v",async()=>true);
    f.preview=()=>invoke(preview,{page_id:"p",change});
    f.apply=p=>invoke(dispatch,{page_id:"p",change,tab:p.tab,guard:p.guard,version:"v",expires:Date.now()/1000+60,
        save:true,save_binding:{},part_binding:isPart?{device_id:p.before.device_id,symbol_id:p.before.symbol_id}:null});
    return f;
}

test("typed text and ordinary part removals save only the witnessed source diff",async()=>{
    for(const kind of ["remove_part","remove_text"]) for(const outcome of ["clean","collateral","stale"]){
        const f=fixture(kind),plan=await f.preview();
        assert.ok(plan.before);
        f.stale=outcome==="stale";
        if(outcome!=="clean")f.after=()=>{f.rows.splice(f.rows.findIndex(r=>r.head.id==="other"),1);};
        const result=await f.apply(plan);
        assert.equal(result.state,outcome==="clean"?"verified":"unknown");
        assert.deepEqual(f.calls,outcome==="clean"?["delete","save"]:["delete"]);
    }
});
test("newly placed parts can have an explicit blank Unique ID in all four observations",async()=>{
    const fresh=()=>{
        const f=fixture("remove_part");
        f.part.uniqueId="";
        f.attributes[2].value="";
        f.rows.find(r=>r.head.id==="attr2").data.value="";
        return f;
    };
    const ok=fresh(), verified=await ok.preview();
    assert.equal(verified.before.unique_id,"");
    assert.equal((await ok.apply(verified)).state,"verified");
    assert.deepEqual(ok.calls,["delete","save"]);
    for(const alter of [
        f=>{delete f.part.uniqueId;},
        f=>{delete f.attributes[2].value;},
        f=>{f.attributes[2].value="temporary";},
        f=>{f.rows.find(r=>r.head.id==="attr2").data.value=null;},
        f=>{f.part.uniqueId=f.attributes[2].value=f.rows.find(r=>r.head.id==="attr2").data.value=" ";},
        f=>{f.part.designator="";f.rows.find(r=>r.head.id==="attr3").data.value="";},
        f=>{f.rows.find(r=>r.head.id==="attr2").data.key="Different";},
    ]){
        const f=fresh(), plan=await f.preview();
        alter(f);
        assert.ok((await f.preview()).issue);
        assert.equal((await f.apply(plan)).state,"rejected");
        assert.deepEqual(f.calls,[]);
    }
});

test("a direct identity attribute cannot disagree with the component even for a numbered part",async()=>{
    for(const index of [0,1,2,3]){
        for(const value of ["different",null,undefined]){
            const f=fixture("remove_part"),plan=await f.preview();
            if(value===undefined)delete f.attributes[index].value;
            else f.attributes[index].value=value;
            assert.equal((await f.preview()).issue,"item_source_conflict");
            assert.equal((await f.apply(plan)).state,"rejected");
            assert.deepEqual(f.calls,[]);
        }
    }
});

test("unmodified placement reconciles inherited designator and one virtual default PCB layer",async()=>{
    function pending(){
        const f=fixture("remove_part");
        f.part.uniqueId=f.attributes[2].value=f.rows.find(r=>r.head.id==="attr2").data.value="";
        f.part.designator=f.attributes[3].value="R?";
        f.rows.find(r=>r.head.id==="attr3").data.value=null;
        f.part.otherProperty={"PCB Layer":"Default"};
        f.attributes.push({primitiveId:"virtual",parentPrimitiveId:"u",key:"PCB Layer",value:"Default",
            x:null,y:0,rotation:null,valueVisible:null,keyVisible:null});
        return f;
    }
    const inherited=pending();
    inherited.part.designator=inherited.attributes[3].value="J?";
    inherited.part.footprint={uuid:"fp"};
    inherited.rows.push({head:{type:"ATTR",id:"fp-attr",ticket:inherited.rows.length+1},
        data:{parentId:"u",key:"Footprint",value:null}});
    inherited.attributes.push({primitiveId:"fp-attr",parentPrimitiveId:"u",key:"Footprint",value:"fp"});
    assert.equal((await inherited.apply(await inherited.preview())).state,"verified");
    assert.deepEqual(inherited.calls,["delete","save"]);
    for(const outcome of ["ok","stillPresent","orphan"]){
        const f=pending(),plan=await f.preview();
        assert.equal(plan.before.designator,"R?");
        f[outcome]=true;
        const result=await f.apply(plan);
        assert.equal(result.state,outcome==="ok"?"verified":"unknown");
        assert.deepEqual(f.calls,outcome==="ok"?["delete","save"]:["delete"]);
    }
    for(const alter of [
        f=>{f.attributes[0].value="another-device";},
        f=>{f.attributes[1].value="another-symbol";},
        f=>{delete f.attributes[3].value;},
        f=>{f.attributes[3].value="C?";},
        f=>{f.part.designator=f.attributes[3].value="R10";},
        f=>{delete f.rows.find(r=>r.head.id==="attr3").data.value;},
        f=>{f.part.uniqueId=f.attributes[2].value=f.rows.find(r=>r.head.id==="attr2").data.value="uid";},
        f=>{f.attributes.at(-1).key="Other";},
        f=>{f.attributes.at(-1).x=0;},
        f=>{f.attributes.at(-1).valueVisible=true;},
        f=>{f.attributes.at(-1).parentPrimitiveId="x";f.includeForeign=true;},
        f=>{f.attributes.at(-1).primitiveId="other";},
        f=>{f.attributes.at(-1).value="Top";},
        f=>{f.rows.at(-1).data.parentId="virtual";},
        f=>{f.part.otherProperty["PCB Layer"]="Bottom";},
        f=>{f.attributes.push({...f.attributes.at(-1)});},
        f=>{f.attributes[4]=f.attributes[3];}
    ]){
        const f=pending(),plan=await f.preview();
        alter(f);
        assert.equal((await f.preview()).issue,"item_source_conflict");
        assert.equal((await f.apply(plan)).state,"rejected");
        assert.deepEqual(f.calls,[]);
    }
});

test("only complete one-based deletion compaction can move later tickets",async()=>{
    for(const kind of ["remove_part","remove_text"]){
        for(const change of ["compaction","shift","bad_origin","name","extra_header","order","body"]){
            const f=fixture(kind);
            if(change==="bad_origin") f.rows[0].head.ticket=9;
            const plan=await f.preview();
            f.after=()=>{
                f.rows.forEach((r,i)=>{r.head.ticket=i+1;});
                const last=f.rows.at(-1);
                if(change==="shift") last.head.ticket+=1;
                if(change==="name") last.head.id="other-new";
                if(change==="extra_header") last.head.extra=0;
                if(change==="order"){
                    [f.rows[0],f.rows[1]]=[f.rows[1],f.rows[0]];
                    f.rows.forEach((r,i)=>{r.head.ticket=i+1;});
                }
                if(change==="body") last.data.note="changed";
            };
            const result=await f.apply(plan),ok=change==="compaction";
            assert.equal(result.state,ok?"verified":"unknown",kind+":"+change);
            assert.deepEqual(f.calls,ok?["delete","save"]:["delete"]);
        }
    }
});

test("unlocked ownership and unique ordinary identity must still agree at dispatch",async()=>{
    for(const alter of [
        f=>{f.rows.find(r=>r.head.id==="attr3").data.locked=true;},
        f=>{f.rows.find(r=>r.head.id==="attr4").data.groupId="frozen";},
        f=>{f.rows.find(r=>r.head.id==="u").data.parentId="another";},
        f=>{f.rows.find(r=>r.head.id==="attr2").data.value="other-uid";},
        f=>{f.rows.find(r=>r.head.id==="attr1").data.key="NET";},
        f=>{f.attributes.pop();},
        f=>{f.attributes[0].parentPrimitiveId="neighbor";},
        f=>{f.attributes[0].isLocked=true;},
        f=>{f.part.componentType="netflag";},
        f=>{f.rows.find(r=>r.head.id==="other").data.parentId="attr4";}
    ]){
        const f=fixture("remove_part"),plan=await f.preview();
        alter(f);
        assert.ok((await f.preview()).issue);
        assert.equal((await f.apply(plan)).state,"rejected");
        assert.deepEqual(f.calls,[]);
    }
    const f=fixture("remove_text"),plan=await f.preview();
    f.rows.find(r=>r.head.id==="t").data.lineGroup="wire";
    assert.equal((await f.preview()).issue,"item_source_conflict");
    assert.equal((await f.apply(plan)).state,"rejected");
    assert.deepEqual(f.calls,[]);
});
