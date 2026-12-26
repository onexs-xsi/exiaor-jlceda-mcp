const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const load = new Function("eda", readFileSync(join(__dirname, "../editor/components.js"), "utf8") +
    "\nreturn {inspectPart,applyPart,verifyPart};");
function fixture() {
    const ref = {uuid:"catalog",libraryUuid:"system"};
    const device = {...ref, name:"demo", subPartNames:["A","B"],
        property:{supplierId:"C123",manufacturer:"example",manufacturerId:"R1"},
        association:{symbol:{...ref,uuid:"symbol"},footprint:{...ref,uuid:"footprint"}}};
    const item = {primitiveId:"p",componentType:"part",component:{...ref,uuid:"local",name:device.name},
        subPartName:"B",supplierId:"C123",symbol:{name:"resistor"},footprint:{name:"0603"},
        manufacturer:"example",manufacturerId:"R1",x:10,y:20,rotation:90,mirror:false};
    const pins=[{pinNumber:"2"},{pinNumber:"1"}];
    const geometry={uuid:"symbol",subPartName:"B",pins};
    const symbol={...device.association.symbol,name:"resistor"};
    const footprint={...device.association.footprint,name:"0603"};
    let writes=0;
    const api=load({
        lib_LibrariesList:{getSystemLibraryUuid:async()=>"system"},
        lib_Device:{get:async()=>device},
        lib_Symbol:{get:async()=>symbol,getGeometry:async()=>geometry},
        lib_Footprint:{get:async()=>footprint},
        sch_PrimitiveComponent:{
            create:async(...args)=>{
                assert.deepEqual(args,[ref,10,20,"B",270,false]);
                ++writes;
                return item;
            },
            getAll:async()=>[item],
            getAllPinsByPrimitiveId:async()=>pins
        }
    });
    const change={kind:"add_part",device_id:ref.uuid,expected_part:"C123",
        sub_part:"B",x:10,y:20,rotation:90,mirror:false};
    return {...api,change,item,pins,device,geometry,symbol,footprint,writes:()=>writes};
}

test("only native creation consumes the inverse of the observed page rotation",async()=>{
    for(const [requested,sent] of [[0,0],[90,270],[180,180],[270,90]])for(const mirror of [false,true]){
        const {item,change,pins,device}=fixture();
        const calls=[];
        const {applyPart,verifyPart}=load({sch_PrimitiveComponent:{
            create:async(ref,x,y,unit,angle,flip)=>{
                calls.push(["create",angle,flip]);
                Object.assign(item,{rotation:(360-angle)%360,mirror:flip});
                return item;
            },
            modify:async(id,patch)=>{calls.push(["modify",patch.rotation]);Object.assign(item,patch);return item;},
            getAll:async()=>[item],getAllPinsByPrimitiveId:async()=>pins
        }});
        const before={library_id:"system",name:device.name,symbol:"resistor",footprint:"0603",pin_numbers:["1","2"],unit:"B"};
        const q={...change,rotation:requested,mirror};
        const id=await applyPart(q,before);
        assert.equal(await verifyPart(q,id,before),true);
        assert.equal(q.rotation,requested);
        const turn=(requested+90)%360;
        await applyPart({kind:"update_part",id,rotation:turn,properties:{}},before);
        assert.deepEqual(calls,[["create",sent,mirror],["modify",turn]]);
        assert.equal(item.rotation,turn);
        assert.equal(await verifyPart(q,id,before),false);
    }
});

test("placement accepts document-local IDs only with matching part and pins",async()=>{
    const {inspectPart,applyPart,verifyPart,change,item,pins,writes}=fixture();
    const {before}=await inspectPart(change);
    assert.equal(writes(),0);
    assert.equal(before.device_id,"catalog");
    assert.deepEqual(before.pin_numbers,["1","2"]);
    const id=await applyPart(change,before);
    assert.equal(writes(),1);
    assert.notEqual(item.component.uuid,before.device_id);
    pins.reverse();
    assert.equal(await verifyPart(change,id,before),true);
    assert.equal(await verifyPart(change,"foreign",before),false);
    for(const [key,value] of Object.entries({supplierId:"C124",manufacturerId:"R2",
        symbol:{name:"other"},footprint:{name:"0805"},manufacturer:"different",subPartName:"A",
        rotation:0,mirror:true,x:15,component:{...item.component,libraryUuid:"foreign"}})){
        const old=item[key];
        item[key]=value;
        assert.equal(await verifyPart(change,id,before),false,key);
        item[key]=old;
    }
    pins.pop();
    assert.equal(await verifyPart(change,id,before),false);
});

test("catalog mismatches, missing geometry and ambiguous units fail before editing",async()=>{
    const {inspectPart,change,device,pins,writes}=fixture();
    for(const sub_part of [undefined,"C"]){
        assert.equal((await inspectPart({...change,sub_part})).issue,"unknown_sub_part");
    }
    assert.equal((await inspectPart({...change,expected_part:"C456"})).issue,"device_changed");
    pins.length=0;
    assert.equal((await inspectPart(change)).issue,"missing_symbol");
    device.libraryUuid="foreign";
    assert.equal((await inspectPart(change)).issue,"device_missing");
    assert.equal(writes(),0);
});

test("a lookup for B cannot use another unit, object or library with the same pins",async()=>{
    for(const mutate of [
        f=>f.geometry.subPartName="A", f=>delete f.geometry.subPartName,
        f=>f.geometry.subPartName=null, f=>f.device.subPartNames.push("B"),
        f=>f.geometry.uuid="other", f=>f.geometry.libraryUuid="other",
        f=>f.symbol.uuid="other", f=>f.symbol.libraryUuid="other",
        f=>f.symbol.subPartNames=["A","C"], f=>f.symbol.subPartNames=["B","B"],
        f=>f.geometry.pins.push(null),
        f=>f.footprint.uuid="other", f=>f.footprint.libraryUuid="other",
        f=>f.device.association.symbolUuid="other", f=>f.device.association.footprintUuid="other"
    ]){
        const f=fixture();
        mutate(f);
        const out=await f.inspectPart(f.change);
        assert.ok(["unknown_sub_part","missing_symbol"].includes(out.issue));
        assert.equal(out.before,undefined);
        assert.equal(f.writes(),0);
    }
});

test("the single default unit may lack returned metadata, but an explicit mismatch blocks placement",async()=>{
    const f=fixture();
    delete f.change.sub_part;
    f.device.subPartNames=["B"];
    delete f.geometry.uuid;
    for(const unit of [undefined,null,"","B"]){
        f.geometry.subPartName=unit;
        assert.equal((await f.inspectPart(f.change)).before.unit,"B");
    }
    f.geometry.subPartName="A";
    assert.equal((await f.inspectPart(f.change)).issue,"unknown_sub_part");
});

test("a partial custom attribute edit also works with a replacing host",async()=>{
    const item={primitiveId:"r",componentType:"part",name:"R",component:{uuid:"dev"},
        supplierId:"C100",otherProperty:{Owner:"unchanged",Value:"1k"}};
    const change={kind:"update_part",id:"r",properties:{Value:"2k"}};
    const api=load({sch_PrimitiveComponent:{
        get:async()=>item,getAll:async()=>[item],getAllPinsByPrimitiveId:async()=>[],
        modify:async(id,patch)=>Object.assign(item,patch)
    }});
    const observed=await api.inspectPart(change);
    assert.deepEqual(observed.before.properties,{Value:"1k"});
    const before={...observed.before,retained:observed.retained};
    const id=await api.applyPart(change,before);
    assert.deepEqual(item.otherProperty,{Owner:"unchanged",Value:"2k"});
    assert.ok(await api.verifyPart(change,id,before));
    delete item.otherProperty.Owner;
    assert.ok(!await api.verifyPart(change,id,before));
});
