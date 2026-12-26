const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const read = name => readFileSync(join(__dirname,"..","editor",name),"utf8");
const Async = Object.getPrototypeOf(async () => {}).constructor;
const run = new Async("eda","req","uuid",[read("pcb_guard.js"),read("source_guard.js"),read("pcb_audit.js")].join("\n"));
const object = data => Object.fromEntries(Object.entries(data).map(([k,v])=>["getState_"+k,()=>v]));
function host(){
    const doc={uuid:"b",documentType:3,parentProjectUuid:"p",tabId:"t"};
    const line=layer=>object({PrimitiveId:"line-"+layer,Layer:layer,StartX:-2,StartY:0,EndX:3,EndY:0,LineWidth:1,Net:"A"});
    const poly=path=>object({PrimitiveId:"path",Layer:11,Polygon:{getSource:()=>path}});
    return {
        sys_FileManager:{getDocumentSource:async()=>'{"type":"DOCHEAD"}||{"uuid":"b","docType":"PCB"}|\n{"type":"CANVAS"}||{}|'},
        dmt_SelectControl:{getCurrentDocumentInfo:async()=>({...doc})},
        dmt_Pcb:{getCurrentPcbInfo:async()=>({uuid:"b",parentProjectUuid:"p",name:"Board"})},
        pcb_Layer:{getAllLayers:async()=>[{id:1,type:"SIGNAL",layerStatus:1},{id:2,type:"SIGNAL",layerStatus:2},{id:15,type:"SIGNAL",layerStatus:0}]},
        pcb_PrimitiveLine:{getAll:async()=>[line(1),line(11),line(15),line(3)]},
        pcb_PrimitivePad:{getAll:async()=>[
            object({Hole:["ROUND",4],Layer:12,HoleOffsetX:0,HoleOffsetY:0,X:0,Y:5,PrimitiveId:"hole",Net:""}),
            object({Hole:["SLOT",2,4],Layer:12})]},
        pcb_PrimitiveVia:{getAll:async()=>[object({ViaType:1})]},
        pcb_PrimitivePolyline:{getAll:async()=>[poly([0,0,"L",0,5,5,5]),poly([0,0,"ARC",90,5,5])]},
        pcb_PrimitiveArc:{getAllPrimitiveId:async()=>["arc"]},
        pcb_PrimitiveComponent:{getAllPrimitiveId:async()=>[]},
        pcb_PrimitiveFill:{getAll:async layer=>{assert.equal(layer,12);return [];}},
        pcb_PrimitivePour:{getAllPrimitiveId:async()=>["pour"]}
    };
}
test("native projection reports excluded layers and unsupported hole and outline geometry", async()=>{
    const data=await run(host(),{input:{pcb_id:"b",max_inputs:100}},"p");
    assert.deepEqual(data.active_layers,[1,2]);
    assert.equal(data.items.length,1);
    assert.equal(data.drills.length,1);
    assert.equal(data.edges.length,3);
    for (const key of ["unsupported_vias","excluded_pad_holes","skipped_outline_paths","tracks_on_unavailable_layers"])
        assert.equal(data.coverage[key],1);
});
test("round multilayer cutouts enter distances and unmodeled slots, planes and footprint coverage stay explicit",async()=>{
    const h=host();
    h.pcb_PrimitiveComponent.getAllPrimitiveId=async()=>["connector"];
    h.pcb_PrimitiveFill.getAll=async()=>[
        object({PrimitiveId:"circle",Layer:12,ComplexPolygon:{getSource:()=>[["CIRCLE",2,7,8]]}}),
        object({PrimitiveId:"slot",Layer:12,ComplexPolygon:{getSource:()=>["R",0,0,3,5,0,1]}})];
    h.pcb_Layer.getAllLayers=async()=>[{id:1,type:"SIGNAL",layerStatus:1},{id:15,type:"PLANE",layerStatus:1}];
    const data=await run(h,{input:{max_inputs:100}},"p");
    assert.deepEqual(data.active_layers,[1]);
    assert.deepEqual(data.coverage.excluded_plane_or_unknown_layers,[15]);
    assert.equal(data.coverage.footprint_embedded_slot_inventory,"unknown");
    assert.equal(data.coverage.excluded_slot_regions,1);
    assert.deepEqual(data.drills.find(x=>x.id==="circle"),
        {id:"circle",net:"",kind:"round_slot_region",at:[2,7],diameter:16});
});
test("rectangle primitive paths use the native center and preserve a rotated rectangle's dimensions",async()=>{
    const h=host();
    h.pcb_PrimitiveLine.getAll=async()=>[];
    h.pcb_PrimitivePolyline.getAll=async()=>[object({PrimitiveId:"outline",Layer:11,Polygon:{
        getSource:()=>["R",0,0,10,4,90,0],getCenter:async()=>({x:4,y:8})}})];
    const data=await run(h,{input:{max_inputs:100}},"p");
    assert.deepEqual(data.edges.map(e=>e.a),[[2,3],[6,3],[6,13],[2,13]]);
});
test("size and changed tab return no partial data", async()=>{
    const limited=await run(host(),{input:{max_inputs:1}},"p");
    assert.equal(limited.issue,"audit_size");
    assert.equal(limited.items,undefined);
    const h=host();
    h.pcb_PrimitiveArc.getAllPrimitiveId=async()=>{
        h.dmt_SelectControl.getCurrentDocumentInfo=async()=>({documentType:1,uuid:"sheet",tabId:"other",parentProjectUuid:"p"});
        return [];
    };
    assert.deepEqual(await run(h,{input:{max_inputs:100}},"p"),{issue:"pcb_changed"});
    const changing=host(), original=await changing.sys_FileManager.getDocumentSource();
    let reads=0;
    changing.sys_FileManager.getDocumentSource=async()=>reads++===0?original:original.replace("CANVAS","LINE");
    const changed=await run(changing,{input:{max_inputs:100}},"p");
    assert.equal(changed.issue,"audit_changed");
    assert.equal(changed.items,undefined);
});
