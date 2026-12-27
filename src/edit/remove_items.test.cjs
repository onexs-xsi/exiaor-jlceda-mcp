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
        sch_PrimitiveComponent:{get:async()=>part,getAll:async()=>isPart&&removed?[]:[part],
            getAllPinsByPrimitiveId:async()=>[],delete:del},
        sch_PrimitiveAttribute:{getAll:async owner=>attributes.filter(a=>a.parentPrimitiveId===owner)},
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
