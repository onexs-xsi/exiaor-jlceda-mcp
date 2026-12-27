const test=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
const inspect=new AsyncFunction("eda","uuid","q","tree","body","doc","parts","same",
    ["source_guard","board_compare_common","board_parent_inventory"]
        .map(name=>readFileSync(join(__dirname,name+".js"),"utf8")).join("\n")+
    "\nreturn boardParentInventory(q,tree,body,doc,parts,same);");

function fixture(count=2){
    const q={project_id:"p",board_id:"b",schematic_id:"s",page_id:"pg"};
    const tree={board_name:"B",schematic_count:2,sibling_pages:["pg"]};
    const selected={uuid:"pg",parentSchematicUuid:"s"};
    const pages=[selected,{uuid:"other",parentSchematicUuid:"s2"}];
    const parents=[{uuid:"s",parentProjectUuid:"p",parentBoardName:"B",page:[selected]},
        {uuid:"s2",parentProjectUuid:"p",parentBoardName:"B2"}];
    const raw=[],live=[],parts=[],doc={projectId:"p",components:{}};
    const fields=new Map(),pins=new Map();
    const record=(type,id,data)=>raw.push([{type,id},data]);
    for(let i=0;i<count;i++){
        const id="part"+i,uid="uid"+i,ref="R"+(i+1);
        const c={componentType:"part",primitiveId:id,x:100+i,y:-5,uniqueId:uid,designator:ref,
            component:{uuid:"device"},symbol:{uuid:"sym"},footprint:{libraryUuid:"system",uuid:"fp"},
            addIntoPcb:true,getState_UniqueId:()=>uid,getState_Designator:()=>ref,getState_AddIntoPcb:()=>true};
        live.push(c);
        record("COMPONENT",id,{x:c.x,y:5});
        const props={"Unique ID":uid,Designator:ref,Device:"device",Symbol:"sym",Footprint:null};
        if(i)props["Convert to PCB"]="yes";
        for(const [key,value] of Object.entries(props))record("ATTR",id+key,{parentId:id,key,value});
        fields.set(id,["Footprint","Convert to PCB"].map((key,k)=>({parentPrimitiveId:id,key,value:k?"yes":"fp"})));
        pins.set(id,[{pinNumber:"2"},{pinNumber:"01"}]);
        const pinInfoMap={one:{number:"01",net:"A"},two:{number:"2",net:"B"}};
        doc.components["native"+i]={props:{Designator:ref,"Unique ID":uid},pinInfoMap};
        parts.push({unique_id:uid,designator:ref,identity_conflict:false,pins_known:true,uid_in_netlist:true,
            footprint:{library_id:"system",id:"fp"},pins:Object.values(pinInfoMap).map(p=>({...p}))});
    }
    for(const kind of ["netflag","sheet"]){
        live.push({primitiveId:kind,componentType:kind});
        record("COMPONENT",kind,{});
    }
    const calls=[],eda={
        dmt_Schematic:{getAllSchematicsInfo:()=>parents,getAllSchematicPagesInfo:()=>pages,
            getCurrentSchematicPageInfo:()=>selected},
        sch_PrimitiveComponent:{getAll:(filter,all)=>{
            calls.push([filter,all]);
            return live;
        },getAllPinsByPrimitiveId:id=>pins.get(id)},
        sch_PrimitiveAttribute:{getAll:id=>fields.get(id)}
    };
    const source=()=>raw.map(([head,row])=>JSON.stringify(head)+"||"+JSON.stringify(row)+"|").join("\n");
    const run=(same=()=>true)=>inspect(eda,"p",q,tree,source(),doc,parts,same);
    return {q,tree,parents,pages,raw,live,parts,doc,fields,pins,calls,eda,run};
}

test("one active sheet closes the inventory despite an unrelated board and no netlist parent hint",async()=>{
    const x=fixture(49);
    x.parts.reverse();
    assert.equal(await x.run(),true);
    assert.deepEqual(x.calls,[[undefined,false]]);
    delete x.parents[0].page;
    assert.equal(await x.run(),true);
    x.doc.schematicId="s";
    assert.equal(await x.run(),true);
});

test("an extra board parent, sibling, explicit identity conflict or missing source keeps subset evidence",async()=>{
    for(const change of [
        x=>x.parents[1].parentBoardName="B",
        x=>x.pages[1].parentSchematicUuid="s",
        x=>x.parents[0].page=[x.pages[1]],
        x=>x.doc.schematicId="s2",
        x=>x.q.project_id="another",
        x=>x.eda.dmt_Schematic.getCurrentSchematicPageInfo=()=>x.pages[1],
        x=>x.raw.pop(),
        x=>x.live.pop(),
        x=>x.live[1].primitiveId=x.live[0].primitiveId,
        x=>x.raw.push(x.raw[0]),
        x=>x.raw.push([{type:"ATTR",id:"dup"},{parentId:"part0",key:"Designator",value:"R1"}]),
        x=>x.raw[0][1].y*=-1,
        x=>{x.raw[0][1].y=null;x.live[0].y=0;},
        x=>x.live[0].componentType="block_symbol",
        x=>x.live.at(-1).componentType="unknown"
    ]){
        const x=fixture();
        change(x);
        assert.equal(await x.run(),false,String(change));
    }
});

test("raw UID, placed reference, footprint and conversion attributes require independent agreement",async()=>{
    for(const change of [
        x=>x.live[0].getState_UniqueId=()=>"other",
        x=>x.live[0].symbol.uuid="other",
        x=>x.live[0].designator="R2",
        x=>x.doc.components.native1.props["Unique ID"]="uid0",
        x=>x.doc.components.native1.props.Designator="R1",
        x=>x.doc.components.extra=x.doc.components.native0,
        x=>x.parts[0].uid_in_netlist=false,
        x=>x.parts[0].footprint.library_id="different",
        x=>x.raw.find(([,d])=>d.key==="Footprint")[1].value="other",
        x=>x.raw.find(([,d])=>d.key==="Convert to PCB")[1].value="no",
        x=>x.fields.get("part0")[0].parentPrimitiveId="part1",
        x=>x.pins.get("part0")[0].parentPrimitiveId="part1",
        x=>x.fields.get("part0")[0].value="other",
        x=>x.fields.get("part0")[1].value="no",
        x=>x.fields.get("part0").push(x.fields.get("part0")[0]),
        x=>x.live[0].addIntoPcb=false,
    ]){
        const x=fixture();
        change(x);
        assert.equal(await x.run(),false,String(change));
    }
});

test("literal pin numbers survive order differences but not missing, duplicate or normalized pins",async()=>{
    for(const pins of [[],[{pinNumber:1},{pinNumber:"2"}],[{pinNumber:"01"},{pinNumber:"01"}],
        [{pinNumber:"01"},{pinNumber:"2"},{}]]){
        const x=fixture();
        x.pins.set("part0",pins);
        assert.equal(await x.run(),false);
    }
    const x=fixture();
    x.doc.components.native0.pinInfoMap.one.number="1";
    assert.equal(await x.run(),false);
});

test("bounded batches stop on a changed page or a failed read",async()=>{
    const x=fixture(17);
    let reads=0;
    const api=x.eda.sch_PrimitiveComponent;
    api.getAllPinsByPrimitiveId=id=>{reads++;return x.pins.get(id);};
    assert.equal(await x.run(()=>reads===0),false);
    assert.equal(reads,8);
    api.getAllPinsByPrimitiveId=async()=>{throw Error("unavailable");};
    assert.equal(await x.run(),false);
});
