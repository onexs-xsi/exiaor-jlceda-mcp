"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");

const load=name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
function script(entry) {
    const files=["page","source_guard","page_evidence","drawing","components","replace_part",entry];
    if(entry==="apply") files.unshift("page_commit");
    return new AsyncFunction("eda","req","uuid","friendlyName","version",files.map(load).join("\n"));
}
const preview=script("prepare"), apply=script("apply");
const place={kind:"add_part",device_id:"catalog",expected_part:"C123",sub_part:"A",x:8,y:15,rotation:90,mirror:true};
const wire={kind:"drawing",edit:{kind:"add_wire",points:[[2,3],[11,3],[11,9]],net:"POWER",pins:[
    {component_id:"left",pin_id:"a"},{component_id:"right",pin_id:"b"}
]}};
const row=(type,id,data)=>({type,id,data});
function component(id,x,y,rotation=0,mirror=false) {
    return row("COMPONENT",id,{partId:"local-unit",x,y:-y,rotation,isMirror:mirror});
}
function doc(rows) {
    const head='{"type":"DOCHEAD"}||{"uuid":"sheet","docType":"SCH_PAGE"}';
    return [head,...rows.map(({type,id,data},i)=>
        JSON.stringify({type,id,ticket:i+1})+"||"+JSON.stringify(data))].join("|\n");
}

// The getter model and source records are independent. A mutation can appear
// in the getter while the document source omits or misrepresents it.
function fixture(change,fault,initialRows=[]) {
    const components=[], wires=[], pins=new Map();
    const source=[row("CANVAS","canvas",{originX:0,originY:0}),...initialRows];
    let serialize=doc;
    const calls={create:0,save:0};
    if(change===wire) {
        for(const [id,x,y,pin] of [["left",2,3,"a"],["right",11,9,"b"]]) {
            components.push({primitiveId:id,componentType:"part",x,y,mirror:false,rotation:0});
            pins.set(id,[{primitiveId:pin,pinNumber:"1",x,y,noConnected:false}]);
            source.push(component(id,x,y));
        }
    }
    function append(records) {
        if(fault==="stale") return;
        if(typeof fault==="function") {
            const next=fault(records,source);
            if(typeof next==="function") serialize=next;
        }
        source.push(...records);
    }
    const lib={uuid:"catalog",libraryUuid:"system",name:"device",subPartNames:["A"],
        association:{symbol:{uuid:"catalog-symbol",libraryUuid:"system"}},
        property:{supplierId:"C123",manufacturer:"maker",manufacturerId:"model"}};
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({documentType:1,uuid:"sheet",parentProjectUuid:"project",tabId:"tab"})},
        dmt_Project:{getCurrentProjectInfo:async()=>({uuid:"project",friendlyName:"Demo"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"sheet",name:"A",parentSchematicUuid:"schematic"})},
        sys_FileManager:{getDocumentSource:async()=>serialize(source)},
        sch_Document:{save:async()=>{calls.save++;return true;}},
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>lib},
        lib_Symbol:{get:async()=>({name:"symbol"}),getGeometry:async()=>({pins:[{pinNumber:"1"}]})},
        sch_PrimitiveComponent:{
            getAll:async()=>components,
            getAllPinsByPrimitiveId:async id=>pins.get(id),
            create:async(ref,x,y,unit,rotation,mirror)=>{
                assert.deepEqual([ref,x,y,unit,rotation,mirror],[{uuid:"catalog",libraryUuid:"system"},8,15,"A",90,true]);
                const id="placed"+(++calls.create);
                const item={primitiveId:id,componentType:"part",x,y,rotation,mirror,subPartName:unit,
                    component:{uuid:"document-device",libraryUuid:"system",name:"device"},symbol:{name:"symbol"},
                    supplierId:"C123",manufacturer:"maker",manufacturerId:"model"};
                components.push(item);
                pins.set(id,[{primitiveId:"pin",pinNumber:"1",x:7,y:15,noConnected:false}]);
                append([component(id,x,y,rotation,mirror)]);
                return item;
            }
        },
        sch_PrimitiveWire:{
            getAll:async()=>wires,
            create:async(segments,net)=>{
                assert.deepEqual([segments,net],[[[2,3,11,3],[11,3,11,9]],"POWER"]);
                const id="wire"+(++calls.create), item={primitiveId:id,line:segments.flat(),net};
                wires.push(item);
                append([row("WIRE",id,{zIndex:1}),
                    row("LINE","seg-a",{lineGroup:id,startX:11,startY:-9,endX:11,endY:-3}),
                    row("LINE","seg-b",{lineGroup:id,startX:2,startY:-3,endX:11,endY:-3}),
                    row("ATTR","net",{parentId:id,key:"NET",value:"POWER"})]);
                return item;
            }
        }
    };
    const invoke=(fn,input)=>fn(eda,{input},"project","Demo","v");
    async function prepare() {
        const v=await invoke(preview,{change,page_id:"sheet"});
        assert.equal(v.issue,undefined);
        const input={page_id:"sheet",change,save:true,guard:v.guard,tab:v.tab,version:"v",expires:Math.floor(Date.now()/1000)+60};
        if(change===place) input.part_binding=Object.fromEntries(["device_id","part","unit","library_id","symbol_id",
            "footprint_id","pin_numbers","symbol","footprint","model","manufacturer","name"].map(k=>[k,v.before[k]??null]));
        else input.drawing_before=v.before;
        return input;
    }
    return {prepare,dispatch:q=>invoke(apply,q),calls,components,source:()=>serialize(source)};
}

for(const [label,change,id] of [["add_part",place,"placed1"],["add_wire",wire,"wire1"]]) {
    test(label+" confirms the returned ID and matching serialized fields before saving once",async()=>{
        const h=fixture(change), q=await h.prepare(), initial=h.source();
        const r=await h.dispatch(q);
        assert.equal(r.state,"verified");
        assert.equal(r.verified,true);
        assert.equal(r.saved,true);
        assert.equal(r.id,id);
        assert.notEqual(r.source,initial);
        assert.equal(r.source,h.source());
        assert.deepEqual(h.calls,{create:1,save:1});
    });
    test(label+" getter success with unchanged source is unknown and cannot authorize a save",async()=>{
        const h=fixture(change,"stale"),q=await h.prepare(),initial=h.source();
        const r=await h.dispatch(q);
        assert.equal(h.source(),initial);
        assert.equal(r.state,"unknown");
        assert.equal(r.verified,false);
        assert.deepEqual(h.calls,{create:1,save:0});
    });
}

test("a second prepared placement cannot create over the actual first placement while its source still lags",async()=>{
    const h=fixture(place,"stale"), first=await h.prepare(), second=await h.prepare();
    second.expires=first.expires+1;
    assert.equal(first.guard,second.guard);
    await h.dispatch(first);
    assert.equal(h.components.length,1);
    const r=await h.dispatch(second);
    assert.equal(r.state,"rejected");
    assert.equal(r.applied,false);
    assert.equal(h.components.length,1);
    assert.deepEqual(h.calls,{create:1,save:0});
});
test("a new object with the exact ID still needs the requested pose or wire shape and net",async()=>{
    for(const [change,fault] of [
        [place,rows=>rows[0].data.y=15],[place,rows=>rows[0].data.rotation=0],
        [place,rows=>rows[0].data.isMirror=false],[wire,rows=>rows[1].data.endY=-4],
        [wire,rows=>rows[3].data.value="OTHER"],[wire,rows=>rows[1].data.lineGroup="unrelated"]
    ]) {
        const h=fixture(change,fault),q=await h.prepare(), r=await h.dispatch(q);
        assert.equal(r.state,"unknown");
        assert.equal(r.verified,false);
        assert.deepEqual(h.calls,{create:1,save:0});
    }
});

async function expectUnknown(h) {
    const q=await h.prepare(), before=h.source();
    const r=await h.dispatch(q);
    assert.notEqual(h.source(),before);
    assert.equal(r.state,"unknown");
    assert.equal(r.verified,false);
    assert.deepEqual(h.calls,{create:1,save:0});
}
test("unrelated source edits cannot confirm a missing returned ID",async()=>{
    for(const change of [place,wire]) {
        await expectUnknown(fixture(change,records=>{
            records.splice(0,records.length,row("TEXT","note",{value:"annotation || only"}));
        }));
    }
});
test("a returned ID formerly used by an annotation cannot confirm a new part",async()=>{
    const initial=[row("TEXT","placed1",{value:"previous annotation"})];
    await expectUnknown(fixture(place,(_records,source)=>{
        source.splice(source.findIndex(r=>r.type==="TEXT"),1);
    },initial));
});
test("an unterminated interior record invalidates post-mutation evidence",async()=>{
    await expectUnknown(fixture(place,()=>rows=>doc(rows).replace("|\n","\n")));
});
const netRow=(id,value)=>row("ATTR",id,{parentId:"wire1",key:"NET",value});
test("empty dots, matching repeated NET and empty attributes allow the exact set of LINEs",async()=>{
    const h=fixture(wire,records=>{
        records[0].data.dots=[];
        records.push(netRow("repeat","POWER"),netRow("blank",""),netRow("nil",null));
        records.push(row("TEXT","note",{value:"annotation || unchanged meaning"}));
    });
    const r=await h.dispatch(await h.prepare());
    assert.equal(r.state,"verified");
    assert.equal(r.saved,true);
    assert.deepEqual(h.calls,{create:1,save:1});
});
for(const [label,damage] of [
    ["nonempty mixed dots",rows=>{rows[0].data.dots=[[2,-3,11,-3]];}],
    ["unsupported dots",rows=>{rows[0].data.dots={x:2,y:-3};}],
    ["contradictory NET names",rows=>{rows.push(netRow("other","OTHER"));}],
    ["only empty NET placeholders",rows=>{rows[3].data.value="";rows.push(netRow("nil",null));}],
    ["duplicate source ID",rows=>{rows.push({...rows[1]});}],
    ["duplicate segment with another ID",rows=>{rows.push({...rows[1],id:"repeat-segment"});}],
    ["degenerate extra segment",rows=>{rows.push(row("LINE","zero",{lineGroup:"wire1",startX:2,startY:-3,endX:2,endY:-3}));}]
]) {
    test("wire with "+label+" cannot authorize saving",async()=>expectUnknown(fixture(wire,damage)));
}
