"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const source=["page","netlist"].map(name=>readFileSync(join(__dirname,"../editor",name+".js"),"utf8")).join("\n");
const run=new AsyncFunction("eda","req","uuid",source);

async function project(raw,lastTab="t") {
    let reads=0;
    const eda={
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({uuid:"sheet",parentProjectUuid:"project",documentType:1,tabId:reads++?lastTab:"t"})},
        dmt_Schematic:{getCurrentSchematicPageInfo:async()=>({uuid:"sheet",parentSchematicUuid:"sch",name:"例"})},
        sch_Netlist:{getNetlist:async()=>typeof raw==="string"?raw:JSON.stringify(raw)}
    };
    return run(eda,{input:{page_id:"sheet"}},"project");
}
const list=components=>({projectId:"project",version:"2",components});
test("保留缺位号的物料与明确空图，逐条区分空网、未知网和无效条目",async()=>{
    const result=await project(list({
        a:{props:{"Supplier Part":"C1","Add into BOM":"yes"},pinInfoMap:null},
        b:{props:{Designator:"",Name:"安装孔"},pinInfoMap:{}},
        c:{props:{Designator:"U1"},pinInfoMap:{
            one:{number:"01",net:"A"},two:{number:"2",net:""},three:{number:"3"},
            four:{number:"4",net:null},five:{number:"5",net:" \t "},six:{net:"A",name:"端口"},
            badType:{number:"7",net:17},bad:null,empty:{},notAPin:[],
        }},
        d:{props:{Designator:"R1","Add into BOM":"yes"},pinInfoMap:[]},
        e:{props:{Designator:"R2","Add into BOM":"yes"}}
    }));
    assert.equal(result.page.id,"sheet");
    const [a,b,c,d,e]=result.components;
    assert.equal(a.designator,null);
    assert.equal(a.supplier_part,"C1");
    assert.equal(a.bom,"yes");
    assert.equal(a.pins,null);
    assert.equal(b.designator,"");
    assert.deepEqual(b.pins,[]);
    assert.equal(c.invalid_pin_entries,3);
    assert.deepEqual(c.pins.map(p=>[p.entry,p.number,p.net]),[
        ["one","01","A"],["two","2",""],["three","3",null],["four","4",null],
        ["five","5",null],["six",null,"A"],["badType","7",null]
    ]);
    for(const row of [d,e]) {
        assert.equal(row.pins,null);
        assert.equal(row.bom,"yes");
    }
});
test("无效集合与跨工程或换标签的回应不暴露物料记录",async()=>{
    for(const raw of ["{",null,{...list([])},{...list(null)}]) {
        const result=await project(raw);
        assert.equal(result.issue,"invalid_netlist");
        assert.equal(result.components,undefined);
    }
    assert.equal((await project({...list({}),projectId:"other"})).issue,"project_changed");
    assert.deepEqual(await project(list({}),"other-tab"),{issue:"page_changed"});
});
