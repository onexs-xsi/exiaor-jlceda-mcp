"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
function script(entry) {
    const files=["page","source_guard","page_evidence","drawing","connected","artwork","components","replace_part",entry];
    if(entry==="apply") files.unshift("page_commit");
    return new AsyncFunction("eda","req","uuid","friendlyName","version","confirmSaveBinding",files.map(load).join("\n"));
}
const preview=script("prepare"), apply=script("apply");
const row=(type,id,data)=>({type,id,data});
function doc(rows) {
    const head='{"type":"DOCHEAD"}||{"uuid":"sheet","docType":"SCH_PAGE"}';
    return [head,...rows.map(({type,id,data},i)=>
        JSON.stringify({type,id,ticket:i+1})+"||"+JSON.stringify(data))].join("|\n");
}

const labels={kind:"adjust_annotations",items:[
    {parent_id:"U",key:"Designator",x:30,y:10,rotation:90},
    {parent_id:"w",key:"NET",key_visible:true,value_visible:false}
]};
const graphics={kind:"update_graphics",items:[
    {shape:"text",id:"t",x:5,y:3,rotation:90},
    {shape:"rectangle",id:"r",x:20,y:5,width:8,height:10},
    {shape:"circle",id:"c",x:4,y:2,radius:3},
    {shape:"polygon",id:"p",points:[[1,3],[2,4],[3,3]]}
]};
function art(edit=labels){
    const calls=[], rows=[
        row("COMPONENT","U",{x:1,y:-2,rotation:0}),
        row("WIRE","w",{}),
        row("LINE","segment",{lineGroup:"w",startX:1,startY:0,endX:4,endY:0}),
        row("ATTR","a",{parentId:"U",key:"Designator",value:"R1",x:4,y:-1,
            rotation:0,keyVisible:false,valueVisible:true,fontSize:12}),
        row("ATTR","n",{parentId:"w",key:"NET",value:"OK",x:1,y:0,
            rotation:0,keyVisible:false,valueVisible:true}),
        row("TEXT","t",{x:1,y:2,value:"电源",rotation:0,fontSize:11,locked:false}),
        row("RECT","r",{dotX1:1,dotY1:-10,dotX2:5,dotY2:3,rotation:0}),
        row("CIRCLE","c",{centerX:3,centerY:0,radius:2}),
        row("POLY","p",{dots:[0,0,2,-1,4,0]}),
        row("ARC","a1",{startX:1,startY:0,referX:2,referY:-1,endX:3,endY:0})
    ];
    const attrs=[
        {primitiveId:"a",parentPrimitiveId:"U",key:"Designator",value:"R1",x:4,y:1,
            rotation:0,keyVisible:false,valueVisible:true},
        {primitiveId:"n",parentPrimitiveId:"w",key:"NET",value:"OK",x:1,y:0,
            rotation:0,keyVisible:false,valueVisible:true}
    ];
    const shapes={
        Text:{primitiveId:"t",content:"电源",x:1,y:-2,rotation:0,fontSize:11},
        Arc:{primitiveId:"a1",startX:1,startY:0,referenceX:2,referenceY:1,endX:3,endY:0},
        Rectangle:{primitiveId:"r",topLeftX:1,topLeftY:10,width:4,height:13,
            cornerRadius:0,rotation:0,bindSchematicPageUuid:null},
        Circle:{primitiveId:"c",centerX:3,centerY:0,radius:2},
        Polygon:{primitiveId:"p",line:[0,0,2,1,4,0]}
    };
    const at=id=>rows.find(r=>r.id===id).data;
    const f={calls,rows,attrs,shapes,at,owner:{primitiveId:"U",componentType:"part",designator:"R1"}};
    const api=(kind,get)=>({
        get,
        modify:async(id,patch)=>{
            const p=await get(id), d=at(id);
            calls.push([id,patch]);
            if(f.mutatePatch) patch.x=90;
            Object.assign(p,patch);
            if(!f.stale){
                switch(kind){
                    case "Text": Object.assign(d,{x:p.x,y:-p.y,rotation:p.rotation,value:p.content,
                        fontSize:p.fontSize,fontWeight:p.bold,italic:p.italic,underline:p.underLine}); break;
                    case "Arc": Object.assign(d,{startX:p.startX,startY:-p.startY,referX:p.referenceX,
                        referY:-p.referenceY,endX:p.endX,endY:-p.endY}); break;
                    case "Attribute": Object.assign(d,{x:p.x,y:-p.y,rotation:p.rotation,
                        keyVisible:p.keyVisible,valueVisible:p.valueVisible}); break;
                    case "Circle": Object.assign(d,{centerX:p.centerX,centerY:-p.centerY,radius:p.radius}); break;
                    case "Rectangle": Object.assign(d,{dotX1:p.topLeftX,dotY1:-p.topLeftY,
                        dotX2:p.topLeftX+p.width,dotY2:-p.topLeftY+p.height}); break;
                    case "Polygon": d.dots=p.line.map((v,i)=>i%2?-v:v); break;
                }
            }
            if(f.after) return f.after(p,d);
            return p;
        }
    });
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:"sheet",parentProjectUuid:"project",tabId:"tab"})},
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"sheet",name:"A",parentSchematicUuid:"schematic"})},
        sys_FileManager:{getDocumentSource:async()=>doc(rows)},
        sch_Document:{save:async()=>{calls.push(["save"]); return true;}},
        sch_PrimitiveComponent:{get:async()=>f.owner},
        sch_PrimitiveWire:{get:async()=>({primitiveId:"w",net:"OK"})},
        sch_PrimitiveAttribute:{
            ...api("Attribute",async id=>attrs.find(p=>p.primitiveId===id)),
            getAll:async id=>attrs.filter(p=>p.parentPrimitiveId===id)
        }
    };
    for(const [kind,p] of Object.entries(shapes))
        eda["sch_Primitive"+kind]=api(kind,async id=>p.primitiveId===id?p:null);
    f.eda=eda;
    const change={kind:"drawing",edit};
    const invoke=(fn,input)=>fn(eda,{input},"project","Demo","v",
        async token=>token?.fixture===true);
    f.inspect=()=>invoke(preview,{change,page_id:"sheet"});
    f.plan=async(save=false)=>{
        const v=await f.inspect();
        assert.equal(v.issue,undefined);
        return {change,save,page_id:"sheet",guard:v.guard,save_binding:save?{fixture:true}:null,drawing_before:v.before,
            tab:v.tab,version:"v",expires:Math.floor(Date.now()/1000)+60};
    };
    f.apply=p=>invoke(apply,p);
    return f;
}

test("display changes retain the exact owner, key, value, font and wire segments",async()=>{
    const f=art(), q=await f.plan(true);
    assert.deepEqual(f.calls,[]);
    assert.equal(q.drawing_before.id,"U");
    assert.deepEqual(q.drawing_before.items.map(r=>r.id),["a","n"]);
    const reply=await f.apply(q);
    assert.equal(reply.state,"verified");
    assert.equal(reply.confirmed_steps,2);
    assert.equal(reply.saved,true);
    assert.deepEqual(f.calls,[
        ["a",{x:30,y:10,rotation:90}],
        ["n",{keyVisible:true,valueVisible:false}],["save"]
    ]);
    assert.equal(f.at("a").key,"Designator");
    assert.equal(f.at("a").value,"R1");
    assert.equal(f.at("a").fontSize,12);
    assert.equal(f.at("a").y,-10);
    assert.equal(f.at("n").value,"OK");
    assert.equal(f.at("segment").endX,4);
});

test("a sparse label update must select one existing unlocked key within the exact parent",async()=>{
    for(const alter of [
        f=>f.attrs[0].parentPrimitiveId="another",
        f=>f.attrs[0].key="Device",
        f=>f.at("a").parentId="missing",
        f=>f.at("a").value="R9",
        f=>f.at("a").locked=true,
        f=>f.at("w").groupId="block",
        f=>f.at("segment").locked=true,
        f=>f.attrs[1].valueVisible=false,
        f=>f.attrs.push({...f.attrs[0],primitiveId:"duplicate"}),
        f=>f.rows.push(row("ATTR","other",{...f.at("a")})),
        f=>f.owner.componentType="netflag",
        f=>f.at("a").y++
    ]){
        const f=art();
        alter(f);
        assert.equal((await f.inspect()).issue,"artwork_conflict",String(alter));
        assert.deepEqual(f.calls,[]);
    }
    const same=art({kind:"adjust_annotations",items:[{parent_id:"w",key:"NET",value_visible:true}]});
    assert.equal((await same.inspect()).issue,"artwork_conflict");
});

test("mixed shape batches patch only native geometry and keep unrequested text and style",async()=>{
    const f=art(graphics);
    const q=await f.plan();
    const reply=await f.apply(q);
    assert.equal(reply.state,"verified");
    assert.equal(reply.saved,false);
    assert.deepEqual(f.calls,[
        ["t",{x:5,y:3,rotation:90}],
        ["r",{topLeftX:20,topLeftY:5,width:8,height:10}],
        ["c",{centerX:4,centerY:2,radius:3}],
        ["p",{line:[1,3,2,4,3,3]}]
    ]);
    assert.equal(f.at("t").value,"电源");
    assert.equal(f.at("t").fontSize,11);
    assert.deepEqual(f.at("p").dots,[1,-3,2,-4,3,-3]);
});
test("graphic groups can restyle text and update a three-point arc",async()=>{
    const f=art({kind:"update_graphics",items:[
        {...graphics.items[0],bold:true,italic:false,underline:true,font_size:17},
        {shape:"arc",id:"a1",start:[3,1],reference:[4,2],end:[5,1]}
    ]});
    const result=await f.apply(await f.plan());
    assert.equal(result.state,"verified");
    assert.equal(f.at("t").value,"电源");
    assert.deepEqual(f.calls[0][1],{x:5,y:3,rotation:90,bold:true,italic:false,underLine:true,fontSize:17});
    assert.equal(f.at("a1").referY,-2);
});
test("a standalone arc removal compares native geometry and the remaining page",async()=>{
    const f=art({kind:"remove_arc",id:"a1"});
    const api=f.eda.sch_PrimitiveArc;
    api.getAll=async()=>f.rows.some(r=>r.id==="a1")?[f.shapes.Arc]:[];
    api.delete=async id=>{
        f.calls.push(id);
        f.rows.splice(f.rows.findIndex(r=>r.id===id),1);
        return true;
    };
    const p=await f.plan();
    assert.equal(p.drawing_before.referenceY,1);
    assert.equal((await f.apply(p)).state,"verified");
    assert.deepEqual(f.calls,["a1"]);
    assert.equal(f.at("t").value,"电源");
});
test("a native delete acknowledgment saves only after the exact standalone circle disappears",async()=>{
    for(const outcome of ["clean","source_still_has_target","other_object_changed"]){
        const f=art({kind:"remove_circle",id:"c"}),api=f.eda.sch_PrimitiveCircle;
        // This fixture derives tickets from row positions. Keep every other
        // ticket unchanged when simulating a successful native deletion.
        f.rows.push(f.rows.splice(f.rows.findIndex(r=>r.id==="c"),1)[0]);
        let dispatched=false;
        api.getAll=async()=>dispatched?[]:[f.shapes.Circle];
        api.delete=async id=>{
            dispatched=true;f.calls.push(id);
            if(outcome!=="source_still_has_target") f.rows.pop();
            if(outcome!=="clean") f.at("t").value="other edit";
            return true;
        };
        const result=await f.apply(await f.plan(true));
        assert.equal(result.state,outcome==="clean"?"verified":"unknown",outcome);
        assert.equal(result.saved,outcome==="clean");
        assert.deepEqual(f.calls,outcome==="clean"?["c",["save"]]:["c"]);
    }
});
test("typed text replacement uses the native string, preserving both JSON separators and newlines",async()=>{
    const text='单页 || "A" | \n 供电';
    const f=art({kind:"update_graphics",items:[{...graphics.items[0],text}]});
    const q=await f.plan();
    assert.equal((await f.apply(q)).state,"verified");
    assert.equal(f.at("t").value,text);
});
test("every member must pass before editing the first item, including bound rectangles and graphic-only paths",async()=>{
    for(const change of [
        f=>f.shapes.Rectangle.bindSchematicPageUuid="other",
        f=>f.at("r").locked=true,
        f=>f.at("p").lineGroup="w",
        f=>f.at("t").parentId="U",
        f=>f.at("t").value="getter differs",
        f=>f.at("c").centerY=5,
        f=>f.at("p").dots[0]++,
        f=>f.rows.push(row("WIRE","p",{})),
        f=>f.rows.find(r=>r.id==="p").type="WIRE",
        f=>f.shapes.Polygon.primitiveId="other",
        f=>f.rows.splice(f.rows.findIndex(r=>r.id==="p"),1)
    ]){
        const f=art(graphics);
        change(f);
        assert.equal((await f.inspect()).issue,"artwork_conflict",String(change));
        assert.deepEqual(f.calls,[]);
    }
});
test("a changed binding, stale plan or altered before entry cannot dispatch",async()=>{
    for(const change of [
        (f,p)=>p.drawing_before.items[0].id="n",
        (f,p)=>p.drawing_before.items[0].value="R2",
        f=>f.attrs[1].value="VCC",
        f=>f.at("a").locked=true,
        f=>f.at("a").fontSize=21
    ]){
        const f=art(), p=await f.plan(true);
        change(f,p);
        assert.equal((await f.apply(p)).state,"rejected");
        assert.deepEqual(f.calls,[]);
    }
});
test("loss of source, host identity or style after a step stops the entire batch without save or replay",async()=>{
    for(const fault of [
        (f,p,d)=>{f.at("n").value="unrelated";return p;},
        (f,p,d)=>{d.value="R2";return p;},
        (f,p,d)=>{d.fontSize=25;return p;},
        (f,p,d)=>{f.at("U").rotation=90;return p;},
        (f,p,d)=>{p.valueVisible=false;return p;},
        (f,p,d)=>{d.y=1;return p;},
        ()=>({primitiveId:"different"}),
        ()=>undefined,
        ()=>{throw Error("transport");}
    ]){
        const f=art(), p=await f.plan(true);
        f.after=(a,b)=>fault(f,a,b);
        const v=await f.apply(p);
        assert.equal(v.state,"unknown",String(fault));
        assert.equal(v.confirmed_steps,0);
        assert.deepEqual(f.calls.map(c=>c[0]),["a"]);
    }
    const changed=art(labels), modified=await changed.plan(true);
    changed.mutatePatch=true;
    assert.equal((await changed.apply(modified)).state,"unknown");
    assert.deepEqual(changed.calls.map(c=>c[0]),["a"]);
    const f=art(graphics), p=await f.plan(true);
    f.after=t=>t.primitiveId==="r"?undefined:t;
    const v=await f.apply(p);
    assert.equal(v.state,"unknown");
    assert.equal(v.confirmed_steps,1);
    assert.equal(v.planned_steps,4);
    assert.deepEqual(f.calls.map(c=>c[0]),["t","r"]);
    const stale=art(graphics), input=await stale.plan(true);
    stale.stale=true;
    assert.equal((await stale.apply(input)).state,"unknown");
    assert.deepEqual(stale.calls.map(c=>c[0]),["t"]);
});


const additions={kind:"add_graphics",items:[
    {shape:"text",x:0,y:4,text:"电流",rotation:90},
    {shape:"circle",x:3,y:1,radius:2},
    {shape:"rectangle",x:6,y:3,width:4,height:5},
    {shape:"polygon",points:[[1,2],[3,3],[3,-2]]}
]};
function creation(){
    const f=art(additions);
    for(const name of ["Text","Circle","Rectangle","Polygon"]){
        const api=f.eda["sch_Primitive"+name];
        const rows=[f.shapes[name]];
        api.getAll=async()=>rows;
        api.get=async id=>rows.find(s=>s.primitiveId===id);
        api.create=async(x,y,a,b)=>{
            const id="id"+(f.calls.length+1), p={primitiveId:id};
            f.calls.push([name,id]);
            let r;
            switch(name){
                case "Text":
                    Object.assign(p,{x,y,content:a,rotation:b});
                    r=row("TEXT",id,{x,y:-y,value:a,rotation:b});
                    break;
                case "Circle":
                    Object.assign(p,{centerX:x,centerY:y,radius:a});
                    r=row("CIRCLE",id,{centerX:x,centerY:-y,radius:a});
                    break;
                case "Rectangle":
                    Object.assign(p,{topLeftX:x,topLeftY:y,width:a,height:b,cornerRadius:0,
                        rotation:0,bindSchematicPageUuid:null});
                    r=row("RECT",id,{dotX1:x,dotY1:-y,dotX2:x+a,dotY2:b-y,rotation:0});
                    break;
                case "Polygon":
                    p.line=[...x];
                    r=row("POLY",id,{dots:x.map((n,i)=>i%2?-n:n)});
                    break;
            }
            rows.push(p);
            f.rows.push(r);
            if(f.created) return f.created(p,r);
            return p;
        };
    }
    return f;
}
test("graphic creation records fresh IDs in request order and reads back all selected shapes",async()=>{
    const f=creation(), p=await f.plan(true);
    assert.deepEqual(f.calls,[]);
    assert.equal(p.drawing_before.planned_steps,4);
    const result=await f.apply(p);
    assert.equal(result.state,"verified");
    assert.equal(result.id,"id1");
    assert.equal(result.confirmed_steps,4);
    assert.deepEqual(result.primitive_ids,["id1","id2","id3","id4"]);
    assert.deepEqual(f.calls.map(([shape])=>shape),["Text","Circle","Rectangle","Polygon","save"]);
});
test("creation checks every API and every reviewed value before the first command",async()=>{
    const f=creation();
    delete f.eda.sch_PrimitivePolygon.create;
    assert.equal((await f.inspect()).issue,"artwork_conflict");
    const g=creation(), plan=await g.plan(true);
    plan.drawing_before=structuredClone(plan.drawing_before);
    plan.drawing_before.items[3].points[2][0]=98;
    assert.equal((await g.apply(plan)).state,"rejected");
    assert.deepEqual(g.calls,[]);
});
test("a reused ID, wrong getter, lost acknowledgement or unrelated edit stops creation before save",async()=>{
    for(const fault of [
        (f,p)=>({primitiveId:"id1"}),
        (f,p)=>undefined,
        (f,p,r)=>{r.data.radius++; return p;},
        (f,p)=>{p.centerX++; return p;},
        (f,p)=>{f.at("id1").value="altered"; return p;},
        (f,p)=>{f.at("t").fontSize++; return p;},
        (f,p)=>{f.rows.push(row("WIRE","unexpected",{})); return p;}
    ]){
        const f=creation(), plan=await f.plan(true);
        f.created=(p,r)=>p.primitiveId==="id2"?fault(f,p,r):p;
        const result=await f.apply(plan);
        assert.equal(result.state,"unknown",String(fault));
        assert.equal(result.confirmed_steps,1);
        assert.deepEqual(result.primitive_ids,["id1"]);
        assert.deepEqual(f.calls.map(c=>c[0]),["Text","Circle"]);
    }
});
